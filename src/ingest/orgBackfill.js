import fs from 'node:fs';
import path from 'node:path';
import { getMeta, setMeta, deleteMeta } from '../db.js';
import { extract } from './transcripts.js';
import { readLines } from './lineReader.js';

export const ORG_BACKFILL_KEY = 'orgPerResponseV1';

// Só as linhas já importadas: o last_org do arquivo é o ponto de partida do próximo trecho.
async function* upTo(lines, limit) {
  for await (const l of lines) {
    if (l.end > limit) return;
    yield l;
  }
}

// Correção única do banco anterior à org por resposta: relê os arquivos que ainda existem e preenche a org das respostas
// e a última de cada arquivo. Só mexe em org ainda nula. Arquivo que sumiu é pulado. O ilegível não para os outros: a
// correção lança o erro no fim, e a marca fica com a lista do que falhou, que é só o que a próxima importação tenta.
export async function backfillOrg(db, { projectsDir, readLinesFn = readLines }) {
  const pending = getMeta(db, ORG_BACKFILL_KEY);
  if (pending === true) return { ran: false, files: 0, responses: 0 };
  // Pasta de transcripts inacessível: todo arquivo daria ENOENT e a correção única se marcaria como feita sem fazer nada.
  try {
    if (!fs.statSync(projectsDir).isDirectory()) throw Object.assign(new Error('não é diretório'), { code: 'ENOTDIR' });
  } catch (err) {
    throw new Error(`projectsDir inacessível: ${projectsDir} (${err.code ?? err.message})`);
  }
  const files = db
    .prepare(
      `SELECT path, offset FROM files WHERE missing = 0 AND (last_org IS NULL OR path IN
         (SELECT o.file FROM occurrences o JOIN responses r ON r.id = o.response_id WHERE r.org IS NULL))`,
    )
    .all()
    .filter((f) => !pending || pending.includes(f.path));
  const set = db.prepare('UPDATE responses SET org = ? WHERE id = ? AND org IS NULL');
  const setLast = db.prepare('UPDATE files SET last_org = ? WHERE path = ?');
  let done = 0;
  let updated = 0;
  const failed = [];
  let firstError = null;
  for (const f of files) {
    let ex;
    try {
      ex = await extract(path.join(projectsDir, f.path), 0, (abs, from) => upTo(readLinesFn(abs, from), f.offset));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      failed.push(f.path);
      firstError ??= err;
      continue;
    }
    db.exec('BEGIN');
    try {
      for (const e of ex.events) {
        if (e.org) updated += Number(set.run(e.org, e.id).changes);
      }
      setLast.run(ex.lastOrg, f.path);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    done++;
  }
  // Antes da marca: se o processo morrer entre as duas, a correção só roda de novo.
  if (!pending || updated > 0) deleteMeta(db, 'attrKey'); // força a reatribuição completa
  setMeta(db, ORG_BACKFILL_KEY, failed.length ? failed : true);
  if (firstError) throw firstError;
  return { ran: true, files: done, responses: updated };
}
