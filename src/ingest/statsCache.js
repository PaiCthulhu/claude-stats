import fs from 'node:fs';
import { getMeta, setMeta } from '../db.js';

const META_KEY = 'statsCacheMtime';

// Importa tokens por dia UTC e modelo do stats-cache.json do CLI. Mantém o maior valor já visto.
export function importStatsCache(db, file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return { days: 0, skipped: true };
    throw e;
  }
  if (getMeta(db, META_KEY) === st.mtimeMs) return { days: 0, skipped: true };

  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`stats-cache inválido (${file}): ${e.message}`);
  }

  const upsert = db.prepare(
    `INSERT INTO stats_cache_days (day_utc, model, tokens) VALUES (?, ?, ?)
     ON CONFLICT (day_utc, model) DO UPDATE SET tokens = MAX(tokens, excluded.tokens)`,
  );
  let days = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const entry of data?.dailyModelTokens ?? []) {
      for (const [model, tokens] of Object.entries(entry.tokensByModel ?? {})) {
        upsert.run(entry.date, model, tokens);
        days += 1;
      }
    }
    setMeta(db, META_KEY, st.mtimeMs);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { days, skipped: false };
}
