import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, getMeta, setMeta, ensureBuckets } from '../src/db.js';

const cfg = { timezone: 'America/Sao_Paulo', weekReset: { weekday: 1, time: '08:00' } };

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-db-'));
  const db = openDb(path.join(dir, 'sub', 'stats.db'));
  try {
    fn(db);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('openDb cria as 7 tabelas e liga WAL', () => {
  withDb((db) => {
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    assert.deepEqual(names, [
      'files', 'meta', 'occurrences', 'responses', 'sessions', 'stats_cache_days', 'usage_samples',
    ]);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  });
});

test('setMeta/getMeta fazem ida e volta', () => {
  withDb((db) => {
    assert.equal(getMeta(db, 'x'), null);
    setMeta(db, 'k', { a: 1 });
    assert.deepEqual(getMeta(db, 'k'), { a: 1 });
    setMeta(db, 'k', 2);
    assert.equal(getMeta(db, 'k'), 2);
  });
});

test('ensureBuckets recalcula só quando a chave muda', () => {
  withDb((db) => {
    const ts = Date.parse('2026-10-27T01:30:00Z');
    db.prepare("INSERT INTO responses (id, ts, day, week, day_utc, model) VALUES ('r1', ?, 'x', 'x', 'x', 'm')").run(ts);
    assert.equal(ensureBuckets(db, cfg), true);
    const row = db.prepare('SELECT day, week, day_utc FROM responses WHERE id = ?').get('r1');
    assert.equal(row.day, '2026-10-26');
    assert.equal(row.day_utc, '2026-10-27');
    assert.equal(row.week, '2026-10-26');
    assert.equal(ensureBuckets(db, cfg), false);
    // config alterada dispara novo recálculo
    assert.equal(ensureBuckets(db, { ...cfg, timezone: 'UTC' }), true);
    assert.equal(db.prepare('SELECT day FROM responses WHERE id = ?').get('r1').day, '2026-10-27');
  });
});

// As janelas do % estimado consultam por conta e intervalo de ts. Sem índice (account, ts) o SQLite usa
// (account, week) e varre a conta inteira em cada janela: com 200 mil respostas, a troca de conta levava ~5 s.
test('consulta por conta e intervalo de ts usa o índice (account, ts)', () => {
  withDb((db) => {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM responses r WHERE (r.ts >= ? AND r.ts < ?) AND r.account = ?')
      .all(0, 1, 'a')
      .map((r) => r.detail)
      .join(' | ');
    assert.match(plan, /responses_account_ts \(account=\? AND ts>\? AND ts<\?\)/);
  });
});

test('busy_timeout é 5000', () => {
  withDb((db) => {
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  });
});

test('reabrir o arquivo mantém linhas e meta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-db-'));
  const file = path.join(dir, 'stats.db');
  try {
    let db = openDb(file);
    db.prepare("INSERT INTO responses (id, ts, day, week, day_utc, model) VALUES ('r1', 1, 'x', 'x', 'x', 'm')").run();
    setMeta(db, 'k', { a: 1 });
    db.close();
    db = openDb(file);
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM responses').get().n, 1);
      assert.deepEqual(getMeta(db, 'k'), { a: 1 });
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
