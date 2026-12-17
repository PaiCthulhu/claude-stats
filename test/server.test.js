import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { openDb, getMeta, setMeta } from '../src/db.js';
import { createServer } from '../src/server.js';
import { createJobs } from '../src/jobs.js';
import { probeOnce } from '../src/usageProbe.js';
import { tmpDir, testCfg, fakeSpawn } from './helpers.js';

let server, base, port, dir, db;
let busy = false;

before(async () => {
  dir = tmpDir();
  const publicDir = path.join(dir, 'public');
  fs.mkdirSync(publicDir);
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<h1>oi</h1>');
  fs.writeFileSync(path.join(publicDir, 'app.js'), 'x');
  fs.writeFileSync(path.join(publicDir, 'blob.xyz'), 'x');
  fs.writeFileSync(path.join(publicDir, 'fonte.woff2'), 'wOF2');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'segredo');
  db = openDb(path.join(dir, 't.db'));
  const jobs = {
    status: () => ({ importing: busy, firstImportDone: true }),
    runImport: () => (busy ? 'busy' : ((busy = true), 'started')),
  };
  server = createServer({ db, cfg: testCfg(), jobs, publicDir, now: () => Date.parse('2026-10-27T15:00:00Z') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  server.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// Caminho cru, sem normalização do cliente.
function raw(p) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: p }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      })
      .on('error', reject);
  });
}

test('bind em 127.0.0.1', () => {
  assert.equal(server.address().address, '127.0.0.1');
});

test('GET /api/status', async () => {
  const res = await fetch(`${base}/api/status`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.equal((await res.json()).firstImportDone, true);
});

test('GET /api/summary e /api/timeline', async () => {
  assert.equal((await fetch(`${base}/api/summary`)).status, 200);
  assert.equal((await fetch(`${base}/api/timeline?gran=day&range=3m`)).status, 200);
  assert.equal((await fetch(`${base}/api/timeline?gran=hour&range=3m`)).status, 400);
  assert.equal((await fetch(`${base}/api/timeline?gran=day&range=1y`)).status, 400);
});

test('month e day validam parâmetros', async () => {
  assert.equal((await fetch(`${base}/api/month?ym=2026-10`)).status, 200);
  const bad = await fetch(`${base}/api/month?ym=2026-13`);
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).error);
  assert.equal((await fetch(`${base}/api/month`)).status, 400);
  assert.equal((await fetch(`${base}/api/day?date=2026-10-27`)).status, 200);
  assert.equal((await fetch(`${base}/api/day?date=2026-02-30`)).status, 400);
  assert.equal((await fetch(`${base}/api/day?date=ontem`)).status, 400);
  assert.equal((await fetch(`${base}/api/week?key=2026-10-26`)).status, 200);
  const badWeek = await fetch(`${base}/api/week?key=2026-10-27`);
  assert.equal(badWeek.status, 400);
  assert.match((await badWeek.json()).error, /key inválido/);
  assert.equal((await fetch(`${base}/api/week?key=2026-02-30`)).status, 400);
  assert.equal((await fetch(`${base}/api/week`)).status, 400);
});

test('estáticos: index, content-type, 404 e traversal', async () => {
  const root = await fetch(`${base}/`);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /text\/html/);
  assert.equal(root.headers.get('cache-control'), 'no-store');
  const js = await fetch(`${base}/app.js`);
  assert.equal(js.headers.get('content-type').split(';')[0], 'text/javascript');
  assert.equal((await fetch(`${base}/blob.xyz`)).headers.get('content-type'), 'application/octet-stream');
  assert.equal((await fetch(`${base}/fonte.woff2`)).headers.get('content-type'), 'font/woff2');
  assert.equal(await raw('/../package.json'), 404);
  assert.equal(await raw('/..%2fsecret.txt'), 404);
  assert.equal(await raw('/%2e%2e/secret.txt'), 404);
  assert.equal((await fetch(`${base}/nada.css`)).status, 404);
  assert.equal((await fetch(`${base}/api/nada`)).status, 404);
});

test('/details antigo redireciona para a aba da linha do tempo', async () => {
  const bare = await fetch(`${base}/details`, { redirect: 'manual' });
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.get('location'), '/?tab=timeline');
  const withQuery = await fetch(`${base}/details?gran=day&range=6m&lines=pct,usd`, { redirect: 'manual' });
  assert.equal(withQuery.status, 302);
  assert.equal(withQuery.headers.get('location'), '/?tab=timeline&gran=day&range=6m&lines=pct,usd');
});

test('POST /api/refresh: 202 e depois 409', async () => {
  const a = await fetch(`${base}/api/refresh`, { method: 'POST' });
  assert.equal(a.status, 202);
  assert.deepEqual(await a.json(), { started: true, probe: null });
  const b = await fetch(`${base}/api/refresh`, { method: 'POST' });
  assert.equal(b.status, 409);
  assert.deepEqual(await b.json(), { started: false, probe: null });
});

test('POST /api/probe/resume limpa probeHalted e o próximo runProbe chama o spawn', async () => {
  const pdir = tmpDir();
  const pdb = openDb(path.join(pdir, 'p.db'));
  setMeta(pdb, 'probeHalted', { t: 5, reason: 'saída não reconhecida com código 0: oi' });
  const spawnFn = fakeSpawn({ stdout: 'Current week (all models): 12% used · resets Nov 2, 7:59am (UTC)' });
  const jobs = createJobs({
    db: pdb,
    cfg: testCfg(),
    env: { claudeDir: path.join(pdir, 'claude'), claudeExe: 'x', usageProbe: true, desktopUsageFile: null },
    probe: (d, opts) => probeOnce(d, { ...opts, cwd: path.join(pdir, 'probe'), spawnFn }),
    logError: () => {},
  });
  const srv = createServer({ db: pdb, cfg: testCfg(), jobs, publicDir: path.join(pdir, 'public') });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await (await fetch(`${url}/api/status`)).json()).probeHalted.t, 5);
    await jobs.runProbe();
    assert.equal(spawnFn.calls.length, 0);
    const res = await fetch(`${url}/api/probe/resume`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(getMeta(pdb, 'probeHalted'), null);
    assert.equal((await (await fetch(`${url}/api/status`)).json()).probeHalted, null);
    await jobs.runProbe();
    assert.equal(spawnFn.calls.length, 1);
    assert.equal((await fetch(`${url}/api/probe/resume`)).status, 404); // só POST
  } finally {
    await new Promise((r) => srv.close(r));
    pdb.close();
    fs.rmSync(pdir, { recursive: true, force: true });
  }
});
