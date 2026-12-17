// Linha do tempo de contas: qual conta claude.ai estava ativa no Claude Code a partir de quando. Fica num arquivo
// append-only fora do banco (data/account-history.jsonl), porque não dá para refazê-la a partir dos transcripts e
// "reimportar do zero" apaga só o banco. Cada linha: { t (ms | null = desde sempre), email, accountUuid, account, how }.
import fs from 'node:fs';
import path from 'node:path';

export function readHistory(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && (e.t === null || Number.isFinite(e.t))) out.push(e);
    } catch {
      // linha malformada: pulada
    }
  }
  return out;
}

export function appendHistory(file, entry) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(entry) + '\n');
}

// resolve(entry) → id da conta pelo accounts.json atual (ou null); o account gravado na linha é só o fallback.
// Entradas seguidas da mesma conta viram um trecho só.
export function buildTimeline(entries, resolve) {
  const sorted = entries
    .map((e, i) => ({ e, i, t: e.t ?? -Infinity }))
    .sort((a, b) => a.t - b.t || a.i - b.i);
  const out = [];
  for (const { e, t } of sorted) {
    const account = resolve(e) ?? e.account ?? null;
    if (!account) continue;
    if (out.length && out.at(-1).account === account) continue;
    out.push({ fromMs: t, account });
  }
  return out;
}

export function accountAt(timeline, ms) {
  let hit = null;
  for (const seg of timeline) {
    if (seg.fromMs > ms) break;
    hit = seg.account;
  }
  return hit;
}

export function timelineKey(timeline) {
  return timeline.map((s) => `${s.fromMs}:${s.account}`).join('|');
}

// A conta id estava ativa o trecho [fromMs, toMs] todo? (nenhuma troca no meio)
export function activeThroughout(timeline, id, fromMs, toMs) {
  if (accountAt(timeline, fromMs) !== id) return false;
  return !timeline.some((s) => s.fromMs > fromMs && s.fromMs <= toMs && s.account !== id);
}
