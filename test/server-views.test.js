import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createServer } from '../src/server.js';
import { tmpDir, testCtx } from './helpers.js';

const SWAP = 1793985718169;
let server, base, dir, db, calls;

before(async () => {
  dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'public'));
  db = openDb(path.join(dir, 't.db'));
  const { ctx } = testCtx({
    history: [
      { t: null, email: 'a@example.com', account: 'a', how: 'seed' },
      { t: SWAP, email: 'b@example.com', account: 'b', how: 'seed' },
    ],
  });
  calls = { import: 0, probe: 0 };
  const jobs = {
    status: () => ({ importing: false, firstImportDone: true }),
    runImport: () => (calls.import++, 'busy'),
    requestProbe: () => (calls.probe++, 'started'),
  };
  server = createServer({ db, cfg: ctx.cfg, ctx, jobs, publicDir: path.join(dir, 'public'), now: () => SWAP + 3_600_000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sem ?account a API usa a conta ativa; com ?account usa a pedida', async () => {
  const active = await (await fetch(`${base}/api/summary`)).json();
  assert.deepEqual(active.view, { id: 'b', kind: 'account' });
  const a = await (await fetch(`${base}/api/summary?account=a`)).json();
  assert.deepEqual(a.weekReset, { weekday: 1, time: '08:00' });
  for (const p of ['month?ym=2026-11', 'day?date=2026-11-06', 'timeline?gran=day&range=3m']) {
    assert.equal((await fetch(`${base}/api/${p}&account=a`)).status, 200, p);
  }
});

test('?account desconhecido é 400', async () => {
  const res = await fetch(`${base}/api/summary?account=zzz`);
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /conta desconhecida/);
  assert.equal((await fetch(`${base}/api/day?date=2026-11-06&account=zzz`)).status, 400);
});

test('/api/week valida o key pelo reset da visão pedida', async () => {
  assert.equal((await fetch(`${base}/api/week?key=2026-11-02&account=a`)).status, 200);
  assert.equal((await fetch(`${base}/api/week?key=2026-11-04&account=b`)).status, 200);
  assert.equal((await fetch(`${base}/api/week?key=2026-11-02&account=b`)).status, 400);
  assert.equal((await fetch(`${base}/api/week?key=2026-11-02&account=zzz`)).status, 400);
});

test('GET /api/accounts lista as visões com a ativa marcada', async () => {
  const v = await (await fetch(`${base}/api/accounts`)).json();
  assert.deepEqual(v.map((x) => [x.id, x.active]), [['todas', false], ['a', false], ['b', true]]);
});

test('?account=todas responde nas rotas', async () => {
  const s = await (await fetch(`${base}/api/summary?account=todas`)).json();
  assert.deepEqual(s.view, { id: 'todas', kind: 'all' });
  for (const p of ['month?ym=2026-11', 'day?date=2026-11-06', 'timeline?gran=week&range=3m']) {
    assert.equal((await fetch(`${base}/api/${p}&account=todas`)).status, 200, p);
  }
  assert.equal((await fetch(`${base}/api/week?key=2026-11-01&account=todas`)).status, 200);
  assert.equal((await fetch(`${base}/api/week?key=2026-11-02&account=todas`)).status, 400);
});

test('POST /api/refresh dispara importação e leitura do %; 202 se algum começou', async () => {
  const res = await fetch(`${base}/api/refresh`, { method: 'POST' });
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { started: false, probe: 'started' });
  assert.deepEqual(calls, { import: 1, probe: 1 });
});
