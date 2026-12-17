import fs from 'node:fs';
import { getMeta, setMeta } from '../db.js';

const META_KEY = 'desktopUsageMtime';
// Marca que as amostras já foram (re)importadas com o org; antes dela, o atalho do mtime é ignorado uma vez.
const ORG_KEY = 'desktopOrgV1';

// Importa o histórico de % do limite gravado pelo Claude Desktop. O org de cada amostra diz de qual conta ela é.
export function importDesktopUsage(db, file) {
  if (!file) return { samples: 0, skipped: true };
  let st;
  try {
    st = fs.statSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return { samples: 0, skipped: true };
    throw e;
  }
  if (getMeta(db, META_KEY) === st.mtimeMs && getMeta(db, ORG_KEY) === true) return { samples: 0, skipped: true };

  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`histórico do Desktop inválido (${file}): ${e.message}`);
  }
  if (data?.version !== 2) {
    throw new Error(`histórico do Desktop (${file}): versão ${data?.version} não suportada (esperada 2)`);
  }

  const ins = db.prepare(
    `INSERT OR IGNORE INTO usage_samples (source, t, session_pct, week_pct, extra, org) VALUES ('desktop', ?, ?, ?, ?, ?)`,
  );
  // Amostra já importada sem o org (ou com outro): ganha o org e volta para a atribuição.
  const fillOrg = db.prepare(
    `UPDATE usage_samples SET org = ?, account = NULL WHERE source = 'desktop' AND t = ? AND org IS NOT ?`,
  );
  let samples = 0;
  let skippedSamples = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const s of data.samples ?? []) {
      // Amostra malformada é pulada e contada: uma linha ruim não pode desfazer o arquivo inteiro.
      if (!Number.isFinite(s?.t) || s.u == null || typeof s.u !== 'object') {
        skippedSamples += 1;
        continue;
      }
      const org = typeof s.org === 'string' ? s.org : null;
      const r = ins.run(s.t, s.u.fh ?? null, s.u.sd ?? null, s.u.xu ?? null, org);
      samples += Number(r.changes);
      if (!r.changes && org) fillOrg.run(org, s.t, org);
    }
    setMeta(db, META_KEY, st.mtimeMs);
    setMeta(db, ORG_KEY, true);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { samples, skipped: false, skippedSamples };
}
