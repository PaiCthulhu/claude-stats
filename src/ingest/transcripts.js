import fs from 'node:fs';
import path from 'node:path';
import { dayKey, utcDayKey, weekKey } from '../time.js';
import { lineTokens } from '../metrics.js';
import { readLines } from './lineReader.js';

const ASSISTANT = Buffer.from('"type":"assistant"');
const API_REQUEST = Buffer.from('"type":"api-request"');
const CREDENTIAL_ORG = Buffer.from('"type":"credential_org"');
const OAUTH_BETA = 'oauth-2025-04-20';

export function listTranscripts(projectsDir, errors = []) {
  const out = [];
  const walk = (dir, relDir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code !== 'ENOENT') errors.push({ path: relDir || '.', code: err.code });
      return;
    }
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), rel);
      else if (e.isFile() && e.name.endsWith('.jsonl') && !e.name.includes('.superseded-')) {
        out.push({ rel, abs: path.join(dir, e.name) });
      }
    }
  };
  walk(projectsDir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

export function upsertResponse(db, cfg, { id, ts, model, sessionId, usage, auth = null, org = null }) {
  db.prepare(
    `INSERT INTO responses (id, ts, day, week, day_utc, model, session_id, input, output, cache_read, cache_creation, cache_1h, auth, org)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       input = MAX(input, excluded.input),
       output = MAX(output, excluded.output),
       cache_read = MAX(cache_read, excluded.cache_read),
       cache_creation = MAX(cache_creation, excluded.cache_creation),
       cache_1h = MAX(cache_1h, excluded.cache_1h),
       auth = COALESCE(responses.auth, excluded.auth),
       org = COALESCE(responses.org, excluded.org),
       account = CASE WHEN responses.org IS NULL AND excluded.org IS NOT NULL THEN NULL ELSE responses.account END`,
  ).run(
    id,
    ts,
    dayKey(ts, cfg.timezone),
    weekKey(ts, cfg),
    utcDayKey(ts),
    model,
    sessionId ?? null,
    usage.input_tokens ?? 0,
    usage.output_tokens ?? 0,
    usage.cache_read_input_tokens ?? 0,
    usage.cache_creation_input_tokens ?? 0,
    usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    auth,
    org,
  );
}

// Lê o trecho novo do arquivo e devolve só o que interessa, sem tocar no banco
// (assim a transação do arquivo é síncrona e não segura o banco durante awaits).
// A auth vem da api-request que gerou a resposta (requestRef = id dela); sem ela, vale a última lida no arquivo
// (lastAuth vem do trecho anterior). Antes de qualquer api-request, fica null. A org é a da última credential_org do
// arquivo (lastOrg vem do trecho anterior): o Claude Code a grava no começo de cada arquivo, inclusive o do subagente, e
// quando a conta muda.
export async function extract(abs, startOffset, readLinesFn, lastAuth = null, lastOrg = null) {
  const events = [];
  let offset = startOffset;
  let malformed = 0;
  const reqAuth = new Map(); // id da api-request → auth, só deste trecho
  let last = lastAuth;
  let org = lastOrg;
  for await (const { line, end } of readLinesFn(abs, startOffset)) {
    offset = end;
    const isAssistant = line.includes(ASSISTANT);
    if (!isAssistant && !line.includes(API_REQUEST) && !line.includes(CREDENTIAL_ORG)) continue;
    let o;
    try {
      o = JSON.parse(line.toString('utf8'));
    } catch {
      malformed++;
      continue;
    }
    if (o.type === 'assistant') {
      const m = o.message;
      if (!m?.usage || m.model === '<synthetic>') continue;
      const ts = Date.parse(o.timestamp);
      if (Number.isNaN(ts)) {
        malformed++;
        continue;
      }
      events.push({
        kind: 'response',
        id: m.id ?? 'uuid:' + o.uuid,
        ts,
        model: m.model ?? 'unknown',
        sessionId: o.sessionId,
        usage: m.usage,
        auth: (o.requestRef != null && reqAuth.get(o.requestRef)) || last || null,
        org,
      });
    } else if (o.type === 'api-request') {
      const betas = o.params?.betas;
      const a = Array.isArray(betas) && betas.includes(OAUTH_BETA) ? 'oauth' : 'key';
      if (o.id) reqAuth.set(o.id, a);
      last = a;
    } else if (o.type === 'attachment' && o.attachment?.type === 'credential_org') {
      const u = o.attachment.organizationUuid;
      if (typeof u === 'string' && u) org = u;
    }
  }
  return { events, offset, malformed, lastAuth: last, lastOrg: org };
}

export async function importTranscripts(db, cfg, { projectsDir, onProgress, readLinesFn = readLines } = {}) {
  // Raiz inexistente não pode virar "tudo sumiu".
  try {
    if (!fs.statSync(projectsDir).isDirectory()) throw Object.assign(new Error('não é diretório'), { code: 'ENOTDIR' });
  } catch (err) {
    throw new Error(`projectsDir inacessível: ${projectsDir} (${err.code ?? err.message})`);
  }
  const errorSamples = [];
  let errors = 0;
  const noteError = (p, code) => {
    errors++;
    if (errorSamples.length < 20) errorSamples.push({ path: p, code });
  };
  const listErrors = [];
  const files = listTranscripts(projectsDir, listErrors);
  for (const e of listErrors) noteError(e.path, e.code);
  // Subpasta ilegível: os arquivos registrados dentro dela não podem virar missing.
  const unreadable = listErrors.map((e) => e.path + '/');
  const statFailed = new Set();
  const stats = [];
  let bytesTotal = 0;
  for (const f of files) {
    let st;
    try {
      st = fs.statSync(f.abs, { bigint: true });
    } catch (err) {
      if (err.code !== 'ENOENT') {
        noteError(f.rel, err.code);
        statFailed.add(f.rel);
      }
      continue;
    }
    stats.push({ ...f, size: Number(st.size), mtime: Number(st.mtimeMs), ino: String(st.ino) });
    bytesTotal += Number(st.size);
  }

  const getFile = db.prepare('SELECT ino, size, mtime_ms, offset, last_auth, last_org FROM files WHERE path = ?');
  const delOcc = db.prepare('DELETE FROM occurrences WHERE file = ?');
  const addOcc = db.prepare(
    `INSERT INTO occurrences (response_id, file, tokens) VALUES (?, ?, ?)
     ON CONFLICT(response_id, file) DO UPDATE SET tokens = tokens + excluded.tokens`,
  );
  const touchSeen = db.prepare('UPDATE files SET missing = 0 WHERE path = ? AND missing = 1');
  const putFile = db.prepare(
    `INSERT INTO files (path, ino, size, mtime_ms, offset, last_auth, last_org, missing) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(path) DO UPDATE SET ino = excluded.ino, size = excluded.size, mtime_ms = excluded.mtime_ms,
       offset = excluded.offset, last_auth = excluded.last_auth, last_org = excluded.last_org, missing = 0`,
  );

  const result = { filesTotal: stats.length, filesRead: 0, bytesRead: 0, responses: 0, malformed: 0, errors: 0, errorSamples };
  let filesDone = 0;
  let bytesDone = 0;

  for (const f of stats) {
    const prev = getFile.get(f.rel);
    const unchanged = prev && prev.size === f.size && prev.mtime_ms === f.mtime && prev.ino === f.ino;
    if (unchanged) {
      touchSeen.run(f.rel);
    } else {
      const fromZero = !prev || f.size < prev.offset || prev.ino !== f.ino;
      const start = fromZero ? 0 : prev.offset;
      let ex = null;
      try {
        ex = await extract(f.abs, start, readLinesFn, fromZero ? null : prev.last_auth, fromZero ? null : prev.last_org);
      } catch (err) {
        // ENOENT: sumiu entre a varredura e a leitura (entra como missing na próxima).
        // Outros (EBUSY, EPERM...): pula o arquivo, sem mexer no registro dele.
        if (err.code !== 'ENOENT') noteError(f.rel, err.code ?? String(err.message));
      }
      if (ex) {
        db.exec('BEGIN');
        try {
          if (fromZero) delOcc.run(f.rel);
          for (const e of ex.events) {
            upsertResponse(db, cfg, e);
            addOcc.run(e.id, f.rel, lineTokens(e.usage));
          }
          putFile.run(f.rel, f.ino, f.size, f.mtime, ex.offset, ex.lastAuth, ex.lastOrg);
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        result.filesRead++;
        result.bytesRead += ex.offset - start;
        result.responses += ex.events.length;
        result.malformed += ex.malformed;
      }
    }
    filesDone++;
    bytesDone += f.size;
    onProgress?.({ filesDone, filesTotal: stats.length, bytesDone, bytesTotal });
  }

  // Quem sumiu da varredura vira missing; as respostas ficam.
  result.errors = errors;
  const seen = new Set([...stats.map((f) => f.rel), ...statFailed]);
  const mark = db.prepare('UPDATE files SET missing = 1 WHERE path = ?');
  for (const { path: p } of db.prepare('SELECT path FROM files WHERE missing = 0').all()) {
    if (!seen.has(p) && !unreadable.some((u) => p.startsWith(u))) mark.run(p);
  }
  return result;
}
