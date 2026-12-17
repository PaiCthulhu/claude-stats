import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dayKey, utcDayKey, weekKey } from './time.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, ino TEXT, size INTEGER, mtime_ms INTEGER,
                    offset INTEGER NOT NULL DEFAULT 0, missing INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS responses (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, week TEXT NOT NULL,
                        day_utc TEXT NOT NULL, model TEXT NOT NULL, session_id TEXT,
                        input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
                        cache_read INTEGER NOT NULL DEFAULT 0, cache_creation INTEGER NOT NULL DEFAULT 0,
                        cache_1h INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS responses_day ON responses(day);
CREATE INDEX IF NOT EXISTS responses_week ON responses(week);
CREATE INDEX IF NOT EXISTS responses_ts ON responses(ts);
CREATE INDEX IF NOT EXISTS responses_day_utc ON responses(day_utc);
CREATE TABLE IF NOT EXISTS occurrences (response_id TEXT NOT NULL, file TEXT NOT NULL, tokens INTEGER NOT NULL,
                          PRIMARY KEY (response_id, file));
CREATE TABLE IF NOT EXISTS sessions (session_id TEXT PRIMARY KEY, auth TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stats_cache_days (day_utc TEXT NOT NULL, model TEXT NOT NULL, tokens INTEGER NOT NULL,
                               PRIMARY KEY (day_utc, model));
CREATE TABLE IF NOT EXISTS usage_samples (source TEXT NOT NULL, t INTEGER NOT NULL, session_pct INTEGER, week_pct INTEGER,
                            week_fable_pct INTEGER, extra REAL, session_reset TEXT, week_reset TEXT, raw TEXT,
                            PRIMARY KEY (source, t));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

// Auth efetiva de uma resposta: a dela, senão a da sessão (legado), senão assinatura. Exige os aliases r (responses) e s (sessions).
export const EFFECTIVE_AUTH = "COALESCE(r.auth, s.auth, 'oauth')";

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath, { timeout: 5000 }); // busy_timeout antes de qualquer pragma que pegue lock
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

function addColumn(db, table, column, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

// Colunas acrescentadas depois da primeira versão. Idempotente: roda a cada abertura.
// account = a visão (conta claude.ai, 'apikey', ou '' quando não deu para atribuir); null = ainda não atribuída.
export function migrate(db) {
  addColumn(db, 'responses', 'account', 'TEXT');
  // auth = como a resposta foi paga: 'oauth' (assinatura), 'key' (chave de API) ou NULL (não deu para saber).
  // files.last_auth = a última auth lida no arquivo, para a resposta de um trecho novo herdar a da api-request anterior.
  addColumn(db, 'responses', 'auth', 'TEXT');
  addColumn(db, 'files', 'last_auth', 'TEXT');
  // org = organização da credencial que gerou a resposta (credential_org do transcript), ou NULL. files.last_org = a última
  // lida no arquivo, pelo mesmo motivo do last_auth.
  addColumn(db, 'responses', 'org', 'TEXT');
  addColumn(db, 'files', 'last_org', 'TEXT');
  addColumn(db, 'usage_samples', 'account', 'TEXT');
  addColumn(db, 'usage_samples', 'org', 'TEXT');
  // stale = 1 na leitura da statusline cujo arquivo não tinha a janela de 5h correndo: a data dele pode ser a de uma
  // regravação (scanWindow em metrics.js). NULL nas outras e nas gravadas antes desta coluna.
  addColumn(db, 'usage_samples', 'stale', 'INTEGER');
  db.exec(`CREATE INDEX IF NOT EXISTS responses_account_day ON responses(account, day);
           CREATE INDEX IF NOT EXISTS responses_account_week ON responses(account, week);
           CREATE INDEX IF NOT EXISTS responses_account_ts ON responses(account, ts);
           CREATE INDEX IF NOT EXISTS usage_samples_account_t ON usage_samples(account, t);`);
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : null;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

export function deleteMeta(db, key) {
  db.prepare('DELETE FROM meta WHERE key = ?').run(key);
}

// Recalcula day/week/day_utc se fuso ou reset semanal mudaram. Devolve true se recalculou.
export function ensureBuckets(db, cfg) {
  const key = `${cfg.timezone}|${cfg.weekReset.weekday}|${cfg.weekReset.time}`;
  if (getMeta(db, 'bucketKey') === key) return false;
  const upd = db.prepare('UPDATE responses SET day = ?, week = ?, day_utc = ? WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    // Relê dentro da transação: outra instância pode ter recalculado entre a checagem e o lock.
    if (getMeta(db, 'bucketKey') === key) {
      db.exec('COMMIT');
      return false;
    }
    for (const { id, ts } of db.prepare('SELECT id, ts FROM responses').all()) {
      upd.run(dayKey(ts, cfg.timezone), weekKey(ts, cfg), utcDayKey(ts), id);
    }
    setMeta(db, 'bucketKey', key);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return true;
}
