import fs from 'node:fs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDb, getMeta, setMeta } from '../src/db.js';
import { upsertResponse } from '../src/ingest/transcripts.js';
import { readLines } from '../src/ingest/lineReader.js';
import { backfillAuth, AUTH_BACKFILL_KEY } from '../src/ingest/authBackfill.js';
import { tmpDir, testCfg, assistantLine, apiRequestLine } from './helpers.js';

const dirs = [];
afterEach(() => {
  for (const { db, dir } of dirs.splice(0)) {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const usage = { input_tokens: 1, output_tokens: 1 };

// Banco "antigo": respostas sem auth, sessões preenchidas à mão e o transcript de cada uma em projectsDir.
function setup(sessions) {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 't.db'));
  dirs.push({ db, dir });
  const projectsDir = path.join(dir, 'projects');
  fs.mkdirSync(path.join(projectsDir, 'p'), { recursive: true });
  const cfg = testCfg();
  for (const [sid, { auth, lines, responses }] of Object.entries(sessions)) {
    db.prepare('INSERT INTO sessions (session_id, auth) VALUES (?, ?)').run(sid, auth);
    const rel = `p/${sid}.jsonl`;
    if (lines) fs.writeFileSync(path.join(projectsDir, rel), lines.join('\n') + '\n');
    for (const id of responses) {
      upsertResponse(db, cfg, { id, ts: Date.parse('2026-10-27T12:00:00Z'), model: 'claude-opus-5-5', sessionId: sid, usage });
      db.prepare('INSERT INTO occurrences (response_id, file, tokens) VALUES (?, ?, ?)').run(id, rel, 2);
    }
  }
  setMeta(db, 'attrKey', 'x');
  return { db, projectsDir };
}

const authOf = (db, id) => db.prepare('SELECT auth FROM responses WHERE id = ?').get(id).auth;

const skLines = (sid = 'sk') => [
  apiRequestLine({ sessionId: sid, oauth: false, id: 'q1' }),
  assistantLine({ id: 'm1', sessionId: sid, usage, requestRef: 'q1' }),
  apiRequestLine({ sessionId: sid, oauth: true, id: 'q2' }),
  assistantLine({ id: 'm2', sessionId: sid, usage, requestRef: 'q2' }),
];

test('preenche a auth das respostas de sessão key a partir dos arquivos delas', async () => {
  const { db, projectsDir } = setup({ sk: { auth: 'key', lines: skLines(), responses: ['m1', 'm2'] } });
  const r = await backfillAuth(db, { projectsDir });
  assert.deepEqual(r, { ran: true, files: 1, responses: 2 });
  assert.equal(authOf(db, 'm1'), 'key');
  assert.equal(authOf(db, 'm2'), 'oauth');
  assert.equal(getMeta(db, AUTH_BACKFILL_KEY), true);
  assert.equal(getMeta(db, 'attrKey'), null);
});

test('só relê arquivos de sessão key', async () => {
  const { db, projectsDir } = setup({
    sk: { auth: 'key', lines: skLines(), responses: ['m1', 'm2'] },
    so: {
      auth: 'oauth',
      lines: [apiRequestLine({ sessionId: 'so', oauth: false, id: 'q9' }), assistantLine({ id: 'm9', sessionId: 'so', usage, requestRef: 'q9' })],
      responses: ['m9'],
    },
  });
  const lidos = [];
  const readLinesFn = (abs, off) => (lidos.push(path.basename(abs)), readLines(abs, off));
  await backfillAuth(db, { projectsDir, readLinesFn });
  assert.deepEqual(lidos, ['sk.jsonl']);
  assert.equal(authOf(db, 'm9'), null);
});

test('roda uma vez só', async () => {
  const { db, projectsDir } = setup({ sk: { auth: 'key', lines: skLines(), responses: ['m1', 'm2'] } });
  await backfillAuth(db, { projectsDir });
  let chamadas = 0;
  const readLinesFn = (abs, off) => (chamadas++, readLines(abs, off));
  const r = await backfillAuth(db, { projectsDir, readLinesFn });
  assert.deepEqual(r, { ran: false, files: 0, responses: 0 });
  assert.equal(chamadas, 0);
});

test('arquivo que sumiu é pulado e a marca é gravada', async () => {
  const { db, projectsDir } = setup({ sk: { auth: 'key', lines: null, responses: ['m1'] } });
  const r = await backfillAuth(db, { projectsDir });
  assert.deepEqual(r, { ran: true, files: 0, responses: 0 });
  assert.equal(getMeta(db, AUTH_BACKFILL_KEY), true);
});

test('não sobrescreve auth já gravada', async () => {
  const { db, projectsDir } = setup({ sk: { auth: 'key', lines: skLines(), responses: ['m1', 'm2'] } });
  db.prepare("UPDATE responses SET auth = 'oauth' WHERE id = 'm1'").run();
  await backfillAuth(db, { projectsDir });
  assert.equal(authOf(db, 'm1'), 'oauth');
});

test('projectsDir inexistente: rejeita e não grava a marca, a próxima importação tenta de novo', async () => {
  const { db, projectsDir } = setup({ sk: { auth: 'key', lines: skLines(), responses: ['m1', 'm2'] } });
  await assert.rejects(backfillAuth(db, { projectsDir: path.join(projectsDir, 'nao-existe') }), /projectsDir inacessível/);
  assert.equal(getMeta(db, AUTH_BACKFILL_KEY), null);
  assert.equal(authOf(db, 'm1'), null);
});

test('erro de leitura que não é ENOENT se propaga e deixa a marca sem gravar', async () => {
  const { db, projectsDir } = setup({ sk: { auth: 'key', lines: skLines(), responses: ['m1', 'm2'] } });
  const readLinesFn = () => {
    throw new Error('disco falhou');
  };
  await assert.rejects(backfillAuth(db, { projectsDir, readLinesFn }), /disco falhou/);
  assert.equal(getMeta(db, AUTH_BACKFILL_KEY), null);
});
