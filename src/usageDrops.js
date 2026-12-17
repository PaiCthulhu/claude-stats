// O que as sessões abertas repassam pela statusline: <pasta do Claude>/usage-limits/<sessão>.json, um arquivo por sessão
// com o último rate_limits que ela viu. Duas leitoras: as barras do herdr (usageBars.js) e a importação
// (ingest/statuslineLimits.js).
import fs from 'node:fs';
import path from 'node:path';

// O mesmo reset aparece com até um minuto de diferença entre as fontes ("7:59am" e "8am").
export const RESET_TOLERANCE_MS = 90_000;
const DROP_MAX_AGE_MS = 8 * 86_400_000;

// A principal e, se houver, a side.
export const dropDirsOf = (env) =>
  [env.claudeDir, env.claudeSideDir].filter(Boolean).map((dir) => path.join(dir, 'usage-limits'));

function dropWindow(w) {
  if (!Number.isFinite(w?.used_percentage) || !Number.isFinite(w?.resets_at)) return null;
  return { pct: w.used_percentage, resetMs: w.resets_at * 1000 };
}

function dropFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

// readAt é a data do arquivo: quando algum valor dele mudou, e não necessariamente quando o % semanal foi lido.
export function readDrops(dir) {
  const out = [];
  for (const file of dropFiles(dir)) {
    try {
      const { mtimeMs } = fs.statSync(file);
      const limits = JSON.parse(fs.readFileSync(file, 'utf8'))?.rate_limits;
      out.push({ readAt: Math.trunc(mtimeMs), week: dropWindow(limits?.seven_day), session: dropWindow(limits?.five_hour) });
    } catch {
      // arquivo no meio de uma escrita: entra na próxima leitura
    }
  }
  return out;
}

// Quanto vale a data do arquivo para o % semanal (scanWindow em metrics.js). Com a janela de 5h ainda correndo, ele foi
// gravado numa resposta, e a data é a da leitura: 'fresh'. Sem ela, pode ser a regravação de uma sessão parada cuja
// janela de 5h venceu, com o semanal antigo (docs/ferramentas-externas.md): 'stale'. No Ultra a janela de 5h não vem, e
// toda leitura é 'stale'.
export const dropKind = (drop) => (drop.session != null && drop.session.resetMs > drop.readAt ? 'fresh' : 'stale');

// Cada sessão regrava o próprio arquivo. O que passou de uma semana é de sessão encerrada e sai daqui.
export function pruneDrops(dir, nowMs) {
  for (const file of dropFiles(dir)) {
    try {
      if (nowMs - fs.statSync(file).mtimeMs > DROP_MAX_AGE_MS) fs.unlinkSync(file);
    } catch {
      // sumiu no meio ou está em uso: fica para a próxima
    }
  }
}
