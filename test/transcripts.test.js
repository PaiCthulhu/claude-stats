import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { importTranscripts, listTranscripts } from '../src/ingest/transcripts.js';
import { readLines } from '../src/ingest/lineReader.js';
import { tmpDir, testCfg, assistantLine, apiRequestLine, credentialOrgLine } from './helpers.js';

const U = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 };

function setup() {
  const dir = tmpDir();
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  const db = openDb(path.join(dir, 'db', 's.db'));
  const cfg = testCfg();
  const write = (rel, lines) => {
    const p = path.join(projects, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, lines.map((l) => l + '\n').join(''));
    return p;
  };
  const run = () => importTranscripts(db, cfg, { projectsDir: projects });
  const cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, projects, db, cfg, write, run, cleanup };
}

const count = (db, sql) => db.prepare(sql).get().n;

test('dedup: 3 linhas com o mesmo id geram 1 resposta e 405 tokens', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [1, 2, 3].map(() => assistantLine({ id: 'm1', usage: U })));
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 1);
    assert.equal(t.db.prepare('SELECT input FROM responses').get().input, 10);
    assert.equal(t.db.prepare('SELECT tokens FROM occurrences').get().tokens, 405);
  } finally {
    t.cleanup();
  }
});

test('mesma resposta em dois arquivos: 1 resposta, 2 ocorrências', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    t.write('p/sub/agent-x.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 1);
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM occurrences'), 2);
  } finally {
    t.cleanup();
  }
});

test('linha parcial: offset fica nas linhas completas e completa depois', async () => {
  const t = setup();
  try {
    const l1 = assistantLine({ id: 'm1', usage: U });
    const l2 = assistantLine({ id: 'm2', usage: U });
    const l3 = assistantLine({ id: 'm3', usage: U });
    const p = t.write('p/a.jsonl', [l1, l2]);
    fs.appendFileSync(p, l3.slice(0, 40));
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 2);
    assert.equal(t.db.prepare('SELECT offset FROM files').get().offset, Buffer.byteLength(l1 + '\n' + l2 + '\n'));
    fs.appendFileSync(p, l3.slice(40) + '\n');
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 3);
    assert.equal(count(t.db, 'SELECT SUM(tokens) n FROM occurrences'), 3 * 135);
  } finally {
    t.cleanup();
  }
});

test('reprocessar do zero não altera totais', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U }), assistantLine({ id: 'm1', usage: U }), assistantLine({ id: 'm2', usage: U })]);
    await t.run();
    const snap = () => [count(t.db, 'SELECT SUM(tokens) n FROM occurrences'), count(t.db, 'SELECT COUNT(*) n FROM responses')];
    const before = snap();
    t.db.exec('DELETE FROM files');
    await t.run();
    assert.deepEqual(snap(), before);
  } finally {
    t.cleanup();
  }
});

test('arquivo apagado: resposta fica e missing = 1', async () => {
  const t = setup();
  try {
    const p = t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    fs.rmSync(p);
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 1);
    assert.equal(t.db.prepare('SELECT missing FROM files').get().missing, 1);
  } finally {
    t.cleanup();
  }
});

test('arquivo sem mudança é pulado', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    const r1 = await t.run();
    const r2 = await t.run();
    assert.equal(r1.filesRead, 1);
    assert.equal(r2.filesRead, 0);
    assert.equal(r2.filesTotal, 1);
  } finally {
    t.cleanup();
  }
});

test('synthetic e superseded são ignorados', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', model: '<synthetic>', usage: U })]);
    t.write('p/x.superseded-123.jsonl', [assistantLine({ id: 'm2', usage: U })]);
    assert.deepEqual(listTranscripts(t.projects).map((f) => f.rel), ['p/a.jsonl']);
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 0);
  } finally {
    t.cleanup();
  }
});

test('JSON quebrado no meio conta como malformed', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U }), '{"type":"assistant",', assistantLine({ id: 'm2', usage: U })]);
    const r = await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 2);
    assert.equal(r.malformed, 1);
  } finally {
    t.cleanup();
  }
});

test('a importação não grava mais a tabela sessions', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      apiRequestLine({ sessionId: 's2', oauth: false }),
      apiRequestLine({ sessionId: 's2', oauth: true }),
      apiRequestLine({ sessionId: 's3', oauth: true }),
    ]);
    await t.run();
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM sessions'), 0);
  } finally {
    t.cleanup();
  }
});

const ref = (db, id) => db.prepare('SELECT auth FROM responses WHERE id = ?').get(id).auth;

test('auth por resposta: sessão mista fica com chave e OAuth em cada resposta', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      apiRequestLine({ sessionId: 's1', oauth: false, id: 'q1' }),
      assistantLine({ id: 'm1', usage: U, requestRef: 'q1' }),
      apiRequestLine({ sessionId: 's1', oauth: true, id: 'q2' }),
      assistantLine({ id: 'm2', usage: U, requestRef: 'q2' }),
    ]);
    await t.run();
    assert.equal(ref(t.db, 'm1'), 'key');
    assert.equal(ref(t.db, 'm2'), 'oauth');
  } finally {
    t.cleanup();
  }
});

test('requestRef sem api-request no arquivo usa a última api-request lida', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      apiRequestLine({ sessionId: 's1', oauth: false, id: 'q1' }),
      assistantLine({ id: 'm1', usage: U, requestRef: 'zzz' }),
    ]);
    await t.run();
    assert.equal(ref(t.db, 'm1'), 'key');
  } finally {
    t.cleanup();
  }
});

test('sem requestRef vale a última api-request; antes de qualquer uma, NULL', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      assistantLine({ id: 'm0', usage: U }),
      apiRequestLine({ sessionId: 's1', oauth: true, id: 'q1' }),
      assistantLine({ id: 'm1', usage: U }),
    ]);
    await t.run();
    assert.equal(ref(t.db, 'm0'), null);
    assert.equal(ref(t.db, 'm1'), 'oauth');
  } finally {
    t.cleanup();
  }
});

test('a api-request lida na importação anterior vale para a resposta do trecho novo', async () => {
  const t = setup();
  try {
    const p = t.write('p/a.jsonl', [apiRequestLine({ sessionId: 's1', oauth: false, id: 'q1' })]);
    await t.run();
    fs.appendFileSync(p, assistantLine({ id: 'm1', usage: U, requestRef: 'q1' }) + '\n');
    await t.run();
    assert.equal(ref(t.db, 'm1'), 'key');
    assert.equal(t.db.prepare('SELECT last_auth FROM files').get().last_auth, 'key');
  } finally {
    t.cleanup();
  }
});

test('resposta repetida não perde a auth para NULL', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      apiRequestLine({ sessionId: 's1', oauth: false, id: 'q1' }),
      assistantLine({ id: 'm1', usage: U, requestRef: 'q1' }),
    ]);
    t.write('p/sub/agent-x.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    assert.equal(ref(t.db, 'm1'), 'key');
  } finally {
    t.cleanup();
  }
});

const orgOf = (db, id) => db.prepare('SELECT org FROM responses WHERE id = ?').get(id).org;

test('a resposta fica com a org da última credential_org antes dela; antes de qualquer uma, NULL', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      assistantLine({ id: 'm0', usage: U }),
      credentialOrgLine({ org: 'org-a' }),
      assistantLine({ id: 'm1', usage: U }),
      credentialOrgLine({ org: 'org-b' }),
      assistantLine({ id: 'm2', usage: U }),
    ]);
    await t.run();
    assert.equal(orgOf(t.db, 'm0'), null);
    assert.equal(orgOf(t.db, 'm1'), 'org-a');
    assert.equal(orgOf(t.db, 'm2'), 'org-b');
  } finally {
    t.cleanup();
  }
});

test('a credential_org lida na importação anterior vale para a resposta do trecho novo', async () => {
  const t = setup();
  try {
    const p = t.write('p/a.jsonl', [credentialOrgLine({ org: 'org-a' })]);
    await t.run();
    fs.appendFileSync(p, assistantLine({ id: 'm1', usage: U }) + '\n');
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), 'org-a');
  } finally {
    t.cleanup();
  }
});

test('terceiro trecho herda a org da troca feita no segundo', async () => {
  const t = setup();
  try {
    const p = t.write('p/a.jsonl', [credentialOrgLine({ org: 'org-a' }), assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    fs.appendFileSync(p, credentialOrgLine({ org: 'org-b' }) + '\n');
    await t.run();
    fs.appendFileSync(p, assistantLine({ id: 'm2', usage: U }) + '\n');
    await t.run();
    assert.equal(orgOf(t.db, 'm2'), 'org-b');
  } finally {
    t.cleanup();
  }
});

test('arquivo reescrito não herda a org do conteúdo antigo', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [credentialOrgLine({ org: 'org-a' }), assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    t.write('p/a.jsonl', [assistantLine({ id: 'm2', usage: U })]);
    await t.run();
    assert.equal(orgOf(t.db, 'm2'), null);
  } finally {
    t.cleanup();
  }
});

test('org que não é texto é ignorada e não derruba a importação', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [credentialOrgLine({ org: { id: 1 } }), assistantLine({ id: 'm1', usage: U })]);
    t.write('p/b.jsonl', [credentialOrgLine({ org: 'org-b' }), assistantLine({ id: 'm2', usage: U })]);
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), null);
    assert.equal(orgOf(t.db, 'm2'), 'org-b');
  } finally {
    t.cleanup();
  }
});

test('a org que chega depois, por outro arquivo, entra e a conta volta a ser atribuída', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    t.db.exec("UPDATE responses SET account = 'a'");
    t.write('p/b.jsonl', [credentialOrgLine({ org: 'org-b' }), assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), 'org-b');
    assert.equal(t.db.prepare('SELECT account FROM responses').get().account, null);
  } finally {
    t.cleanup();
  }
});

test('a primeira org vale: cópia da resposta sob outra org não a troca nem mexe na conta', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [credentialOrgLine({ org: 'org-a' }), assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    t.db.exec("UPDATE responses SET account = 'a'");
    t.write('p/b.jsonl', [credentialOrgLine({ org: 'org-b' }), assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), 'org-a');
    assert.equal(t.db.prepare('SELECT account FROM responses').get().account, 'a');
  } finally {
    t.cleanup();
  }
});

test('a org é de cada arquivo: a do subagente não vale para o da sessão', async () => {
  const t = setup();
  try {
    t.write('p/s1/subagents/agent-x.jsonl', [credentialOrgLine({ org: 'org-b' }), assistantLine({ id: 'm1', usage: U })]);
    t.write('p/s1.jsonl', [assistantLine({ id: 'm2', usage: U })]);
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), 'org-b');
    assert.equal(orgOf(t.db, 'm2'), null);
  } finally {
    t.cleanup();
  }
});

test('credential_org citada no texto ou sem a org não muda a org do arquivo', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      credentialOrgLine({ org: 'org-a' }),
      JSON.stringify({ type: 'user', message: { content: credentialOrgLine({ org: 'org-x' }) } }),
      JSON.stringify({ type: 'user', toolUseResult: { type: 'credential_org', organizationUuid: 'org-y' } }),
      credentialOrgLine({ org: undefined }),
      assistantLine({ id: 'm1', usage: U }),
    ]);
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), 'org-a');
  } finally {
    t.cleanup();
  }
});

test('resposta repetida em arquivo sem credential_org não perde a org', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [credentialOrgLine({ org: 'org-a' }), assistantLine({ id: 'm1', usage: U })]);
    t.write('p/sub/agent-x.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    assert.equal(orgOf(t.db, 'm1'), 'org-a');
  } finally {
    t.cleanup();
  }
});

test('buckets de dia, dia UTC e semana', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', ts: '2026-10-27T01:30:00Z', usage: U })]);
    await t.run();
    const r = t.db.prepare('SELECT day, day_utc, week FROM responses').get();
    assert.equal(r.day, '2026-10-26');
    assert.equal(r.day_utc, '2026-10-27');
    assert.equal(r.week, '2026-10-26');
  } finally {
    t.cleanup();
  }
});

test('upsert guarda o MAX campo a campo e o ts da primeira inserção', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [
      assistantLine({ id: 'm1', ts: '2026-10-27T12:00:00Z', usage: { ...U, output_tokens: 1 } }),
      assistantLine({ id: 'm1', ts: '2026-10-27T13:00:00Z', usage: { ...U, output_tokens: 9, cache_creation: { ephemeral_1h_input_tokens: 7 } } }),
    ]);
    await t.run();
    const r = t.db.prepare('SELECT * FROM responses').get();
    assert.equal(r.output, 9);
    assert.equal(r.cache_1h, 7);
    assert.equal(r.ts, Date.parse('2026-10-27T12:00:00Z'));
  } finally {
    t.cleanup();
  }
});

test('arquivo que reaparece idêntico volta a missing = 0', async () => {
  const t = setup();
  try {
    const p = t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    const content = fs.readFileSync(p);
    const mtime = fs.statSync(p).mtime;
    await t.run();
    fs.rmSync(p);
    await t.run();
    assert.equal(t.db.prepare('SELECT missing FROM files').get().missing, 1);
    fs.writeFileSync(p, content);
    fs.utimesSync(p, mtime, mtime);
    await t.run();
    assert.equal(t.db.prepare('SELECT missing FROM files').get().missing, 0);
  } finally {
    t.cleanup();
  }
});

test('erro de leitura num arquivo não trava os demais', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    t.write('p/b.jsonl', [assistantLine({ id: 'm2', usage: U })]);
    t.write('p/c.jsonl', [assistantLine({ id: 'm3', usage: U })]);
    const readLinesFn = (abs, off) => {
      if (abs.endsWith('b.jsonl')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return readLines(abs, off);
    };
    const r = await importTranscripts(t.db, t.cfg, { projectsDir: t.projects, readLinesFn });
    assert.equal(r.errors, 1);
    assert.deepEqual(r.errorSamples, [{ path: 'p/b.jsonl', code: 'EBUSY' }]);
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM responses'), 2);
    assert.equal(count(t.db, "SELECT COUNT(*) n FROM files WHERE path = 'p/b.jsonl'"), 0);
  } finally {
    t.cleanup();
  }
});

test('projectsDir inexistente lança e não marca nada como missing', async () => {
  const t = setup();
  try {
    t.write('p/a.jsonl', [assistantLine({ id: 'm1', usage: U })]);
    await t.run();
    const gone = path.join(t.dir, 'nao-existe');
    await assert.rejects(importTranscripts(t.db, t.cfg, { projectsDir: gone }), /nao-existe/);
    assert.equal(count(t.db, 'SELECT COUNT(*) n FROM files WHERE missing = 1'), 0);
  } finally {
    t.cleanup();
  }
});
