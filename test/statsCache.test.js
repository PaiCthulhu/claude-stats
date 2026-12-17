import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, getMeta } from '../src/db.js';
import { importStatsCache } from '../src/ingest/statsCache.js';

function withEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-sc-'));
  const db = openDb(path.join(dir, 'stats.db'));
  const file = path.join(dir, 'stats-cache.json');
  let n = 0;
  const write = (obj, raw) => {
    fs.writeFileSync(file, raw ?? JSON.stringify(obj));
    n += 1;
    fs.utimesSync(file, new Date(1_700_000_000_000 + n * 10_000), new Date(1_700_000_000_000 + n * 10_000));
  };
  try {
    fn({ db, file, write });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const fixture = (tokens) => ({
  version: 5,
  dailyModelTokens: [{ date: '2026-05-06', tokensByModel: { 'claude-opus-4-7': tokens } }],
});
const rows = (db) => db.prepare('SELECT day_utc, model, tokens FROM stats_cache_days').all().map((r) => ({ ...r }));

test('importa dailyModelTokens', () => {
  withEnv(({ db, file, write }) => {
    write(fixture(80362));
    assert.deepEqual(importStatsCache(db, file), { days: 1, skipped: false });
    assert.deepEqual(rows(db), [{ day_utc: '2026-05-06', model: 'claude-opus-4-7', tokens: 80362 }]);
    assert.equal(getMeta(db, 'statsCacheMtime'), fs.statSync(file).mtimeMs);
  });
});

test('reimportar mantém o maior valor', () => {
  withEnv(({ db, file, write }) => {
    write(fixture(80362));
    importStatsCache(db, file);
    write(fixture(70000));
    assert.equal(importStatsCache(db, file).skipped, false);
    assert.equal(rows(db)[0].tokens, 80362);
    write(fixture(90000));
    importStatsCache(db, file);
    assert.equal(rows(db)[0].tokens, 90000);
  });
});

test('mtime igual à meta pula', () => {
  withEnv(({ db, file, write }) => {
    write(fixture(1));
    importStatsCache(db, file);
    assert.deepEqual(importStatsCache(db, file), { days: 0, skipped: true });
  });
});

test('arquivo ausente pula sem erro', () => {
  withEnv(({ db, file }) => {
    assert.deepEqual(importStatsCache(db, file), { days: 0, skipped: true });
  });
});

test('JSON inválido lança citando o caminho e não grava nem atualiza a meta', () => {
  withEnv(({ db, file, write }) => {
    write(null, '{ quebrado');
    assert.throws(() => importStatsCache(db, file), (e) => e.message.includes(file));
    assert.deepEqual(rows(db), []);
    assert.equal(getMeta(db, 'statsCacheMtime'), null);
  });
});
