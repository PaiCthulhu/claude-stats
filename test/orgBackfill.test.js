import fs from 'node:fs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDb, getMeta, setMeta } from '../src/db.js';
import { importTranscripts } from '../src/ingest/transcripts.js';
import { readLines } from '../src/ingest/lineReader.js';
import { backfillOrg, ORG_BACKFILL_KEY } from '../src/ingest/orgBackfill.js';
import { tmpDir, testCfg, assistantLine, credentialOrgLine } from './helpers.js';

const dirs = [];
afterEach(() => {
  for (const { db, dir } of dirs.splice(0)) {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const usage = { input_tokens: 1, output_tokens: 1 };
const text = (lines) => lines.map((l) => l + '\n').join('');

// Banco "antigo": os arquivos foram importados antes de existir a coluna org.
async function setup(files) {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 't.db'));
  dirs.push({ db, dir });
  const projectsDir = path.join(dir, 'projects');
  for (const [rel, lines] of Object.entries(files)) {
    const abs = path.join(projectsDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text(lines));
  }
  const cfg = testCfg();
  const run = () => importTranscripts(db, cfg, { projectsDir });
  await run();
  db.exec('UPDATE responses SET org = NULL; UPDATE files SET last_org = NULL;');
  setMeta(db, 'attrKey', 'x');
  return { db, projectsDir, run, abs: (rel) => path.join(projectsDir, rel) };
}

const orgOf = (db, id) => db.prepare('SELECT org FROM responses WHERE id = ?').get(id).org;
const lastOrg = (db, rel) => db.prepare('SELECT last_org FROM files WHERE path = ?').get(rel).last_org;

const A = [
  credentialOrgLine({ org: 'org-a' }),
  assistantLine({ id: 'm1', usage }),
  credentialOrgLine({ org: 'org-b' }),
  assistantLine({ id: 'm2', usage }),
];

test('preenche a org das respostas antigas e força a reatribuição completa', async () => {
  const { db, projectsDir } = await setup({ 'p/a.jsonl': A });
  const r = await backfillOrg(db, { projectsDir });
  assert.deepEqual(r, { ran: true, files: 1, responses: 2 });
  assert.equal(orgOf(db, 'm1'), 'org-a');
  assert.equal(orgOf(db, 'm2'), 'org-b');
  assert.equal(getMeta(db, ORG_BACKFILL_KEY), true);
  assert.equal(getMeta(db, 'attrKey'), null);
});

test('deixa no arquivo a última org lida, e a resposta do próximo trecho a herda', async () => {
  const t = await setup({ 'p/a.jsonl': A });
  await backfillOrg(t.db, { projectsDir: t.projectsDir });
  assert.equal(lastOrg(t.db, 'p/a.jsonl'), 'org-b');
  fs.appendFileSync(t.abs('p/a.jsonl'), text([assistantLine({ id: 'm3', usage })]));
  await t.run();
  assert.equal(orgOf(t.db, 'm3'), 'org-b');
});

test('lê só até o ponto já importado: a troca que veio depois não vale para o trecho no meio', async () => {
  const t = await setup({ 'p/a.jsonl': A });
  fs.appendFileSync(
    t.abs('p/a.jsonl'),
    text([assistantLine({ id: 'm3', usage }), credentialOrgLine({ org: 'org-a' }), assistantLine({ id: 'm4', usage })]),
  );
  await backfillOrg(t.db, { projectsDir: t.projectsDir });
  await t.run();
  assert.equal(orgOf(t.db, 'm3'), 'org-b');
  assert.equal(orgOf(t.db, 'm4'), 'org-a');
});

test('arquivo ainda sem resposta também ganha a última org', async () => {
  const t = await setup({ 'p/a.jsonl': [credentialOrgLine({ org: 'org-b' })] });
  await backfillOrg(t.db, { projectsDir: t.projectsDir });
  fs.appendFileSync(t.abs('p/a.jsonl'), text([assistantLine({ id: 'm1', usage })]));
  await t.run();
  assert.equal(orgOf(t.db, 'm1'), 'org-b');
});

test('não sobrescreve org já gravada', async () => {
  const { db, projectsDir } = await setup({ 'p/a.jsonl': A });
  db.prepare("UPDATE responses SET org = 'org-z' WHERE id = 'm1'").run();
  await backfillOrg(db, { projectsDir });
  assert.equal(orgOf(db, 'm1'), 'org-z');
  assert.equal(orgOf(db, 'm2'), 'org-b');
});

test('não relê arquivo que já tem tudo: a última org e as das respostas', async () => {
  const { db, projectsDir } = await setup({ 'p/a.jsonl': A, 'p/b.jsonl': [assistantLine({ id: 'm9', usage })] });
  db.prepare("UPDATE responses SET org = 'org-z' WHERE id = 'm9'").run();
  db.prepare("UPDATE files SET last_org = 'org-z' WHERE path = 'p/b.jsonl'").run();
  const lidos = [];
  const readLinesFn = (abs, off) => (lidos.push(path.basename(abs)), readLines(abs, off));
  await backfillOrg(db, { projectsDir, readLinesFn });
  assert.deepEqual(lidos, ['a.jsonl']);
});

test('roda uma vez só', async () => {
  const { db, projectsDir } = await setup({ 'p/a.jsonl': A });
  await backfillOrg(db, { projectsDir });
  let chamadas = 0;
  const readLinesFn = (abs, off) => (chamadas++, readLines(abs, off));
  const r = await backfillOrg(db, { projectsDir, readLinesFn });
  assert.deepEqual(r, { ran: false, files: 0, responses: 0 });
  assert.equal(chamadas, 0);
});

test('arquivo que sumiu é pulado e a marca é gravada', async () => {
  const t = await setup({ 'p/a.jsonl': A });
  fs.rmSync(t.abs('p/a.jsonl'));
  const r = await backfillOrg(t.db, { projectsDir: t.projectsDir });
  assert.deepEqual(r, { ran: true, files: 0, responses: 0 });
  assert.equal(getMeta(t.db, ORG_BACKFILL_KEY), true);
});

test('projectsDir inexistente: rejeita e não grava a marca', async () => {
  const { db, projectsDir } = await setup({ 'p/a.jsonl': A });
  await assert.rejects(backfillOrg(db, { projectsDir: path.join(projectsDir, 'nao-existe') }), /projectsDir inacessível/);
  assert.equal(getMeta(db, ORG_BACKFILL_KEY), null);
});

test('arquivo ilegível não para os outros: a correção lança no fim e depois só tenta de novo o que falhou', async () => {
  const { db, projectsDir } = await setup({
    'p/a.jsonl': [credentialOrgLine({ org: 'org-a' }), assistantLine({ id: 'm1', usage })],
    'p/b.jsonl': [credentialOrgLine({ org: 'org-b' }), assistantLine({ id: 'm2', usage })],
  });
  let falha = true;
  const lidos = [];
  const readLinesFn = (abs, off) => {
    lidos.push(path.basename(abs));
    if (falha && abs.endsWith('a.jsonl')) throw Object.assign(new Error('disco falhou'), { code: 'EPERM' });
    return readLines(abs, off);
  };
  await assert.rejects(backfillOrg(db, { projectsDir, readLinesFn }), /disco falhou/);
  assert.deepEqual(lidos, ['a.jsonl', 'b.jsonl']);
  assert.equal(orgOf(db, 'm1'), null);
  assert.equal(orgOf(db, 'm2'), 'org-b');
  assert.equal(getMeta(db, 'attrKey'), null, 'o que deu para corrigir já é reatribuído');

  setMeta(db, 'attrKey', 'x');
  lidos.length = 0;
  await assert.rejects(backfillOrg(db, { projectsDir, readLinesFn }), /disco falhou/);
  assert.deepEqual(lidos, ['a.jsonl']);
  assert.equal(getMeta(db, 'attrKey'), 'x', 'sem nada novo, não refaz a atribuição inteira a cada ciclo');

  falha = false;
  lidos.length = 0;
  assert.deepEqual(await backfillOrg(db, { projectsDir, readLinesFn }), { ran: true, files: 1, responses: 1 });
  assert.deepEqual(lidos, ['a.jsonl']);
  assert.equal(orgOf(db, 'm1'), 'org-a');
  assert.equal(getMeta(db, ORG_BACKFILL_KEY), true);
  assert.equal(getMeta(db, 'attrKey'), null);
});
