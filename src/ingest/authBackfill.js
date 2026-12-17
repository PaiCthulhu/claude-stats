import fs from 'node:fs';
import path from 'node:path';
import { getMeta, setMeta, deleteMeta } from '../db.js';
import { extract } from './transcripts.js';
import { readLines } from './lineReader.js';

export const AUTH_BACKFILL_KEY = 'authPerResponseV1';

// Correção única do banco anterior à classificação por resposta: as respostas de sessões marcadas como `key`
// ganham a auth que os arquivos delas dizem (uma sessão pode misturar chave e OAuth). Só mexe em auth ainda nula.
// Se um arquivo falhar por outro motivo que não ENOENT, a marca não é gravada e a próxima importação tenta de novo.
export async function backfillAuth(db, { projectsDir, readLinesFn = readLines }) {
  if (getMeta(db, AUTH_BACKFILL_KEY) === true) return { ran: false, files: 0, responses: 0 };
  // Pasta de transcripts inacessível: todo arquivo daria ENOENT e a correção única se marcaria como feita sem fazer nada.
  try {
    if (!fs.statSync(projectsDir).isDirectory()) throw Object.assign(new Error('não é diretório'), { code: 'ENOTDIR' });
  } catch (err) {
    throw new Error(`projectsDir inacessível: ${projectsDir} (${err.code ?? err.message})`);
  }
  const files = db
    .prepare(
      `SELECT DISTINCT o.file FROM occurrences o
       JOIN responses r ON r.id = o.response_id
       JOIN sessions s ON s.session_id = r.session_id
       WHERE s.auth = 'key'`,
    )
    .all()
    .map((row) => row.file);
  const set = db.prepare('UPDATE responses SET auth = ? WHERE id = ? AND auth IS NULL');
  let done = 0;
  let updated = 0;
  for (const file of files) {
    let ex;
    try {
      ex = await extract(path.join(projectsDir, file), 0, readLinesFn);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    db.exec('BEGIN');
    try {
      for (const e of ex.events) {
        if (e.auth) updated += Number(set.run(e.auth, e.id).changes);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    done++;
  }
  setMeta(db, AUTH_BACKFILL_KEY, true);
  deleteMeta(db, 'attrKey'); // força a reatribuição completa
  return { ran: true, files: done, responses: updated };
}
