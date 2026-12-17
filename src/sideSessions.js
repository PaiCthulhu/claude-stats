// Sessões da segunda pasta do Claude Code (a side), para a resposta cujo transcript não diz a conta (sem credential_org):
// quem roda na side grava em <side>/side-sessions/<id>.json os trechos em que a sessão esteve lá, e o side-history.jsonl
// (mesmo formato do log do claude-swap) diz qual conta entrou na side e quando. Dado ruim nunca derruba a importação: é
// pulado, e a resposta segue a regra da pasta principal.
import fs from 'node:fs';
import path from 'node:path';
import { accountAt, buildTimeline, timelineKey } from './accountHistory.js';
import { readSwapLog } from './accountSync.js';
import { accountIdFor } from './accounts.js';

// A statusline grava depois da resposta, então a janela vale com essa folga nas duas pontas.
export const SIDE_EDGE_MS = 120_000;

const isWindow = (w) => Number.isFinite(w?.from) && Number.isFinite(w?.to) && w.to >= w.from;

function readWindows(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'))?.windows;
    return Array.isArray(list) ? list.filter(isWindow).map(({ from, to }) => ({ from, to })) : [];
  } catch {
    return [];
  }
}

// null = sem pasta de sessões. Sessão sem nenhuma janela válida fica de fora do Map.
export function readSide({ sideDir, historyFile, accounts }) {
  if (!sideDir) return null;
  const dir = path.join(sideDir, 'side-sessions');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const windows = new Map();
  for (const name of names) {
    const id = /^(.+)\.json$/.exec(name)?.[1];
    if (!id) continue;
    const list = readWindows(path.join(dir, name));
    if (list.length) windows.set(id, list);
  }
  // Conta fora do accounts.json vira um trecho sem dono, em vez de sair da linha do tempo: se saísse, o horário dela
  // cairia na conta que estava na side antes.
  const known = new Set(accounts.map((a) => a.id));
  const timeline = buildTimeline(readSwapLog(historyFile).entries, (e) => accountIdFor(accounts, { email: e.to }))
    .map((seg) => (known.has(seg.account) ? seg : { ...seg, account: null }));
  return { windows, timeline, key: timelineKey(timeline) };
}

// A conta que estava na side no horário, se a resposta caiu numa janela da sessão; senão null.
export function sideAccountAt(side, sessionId, ts) {
  const inWindow = side?.windows.get(sessionId)?.some((w) => ts >= w.from - SIDE_EDGE_MS && ts <= w.to + SIDE_EDGE_MS);
  return inWindow ? accountAt(side.timeline, ts) : null;
}
