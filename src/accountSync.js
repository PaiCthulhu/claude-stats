// Registro das trocas de conta, rodado no começo de cada ciclo de importação: copia para a linha do tempo as trocas
// novas do log do claude-swap (horário exato) e confere a conta ativa no .claude.json, que pega o que o log não pega
// (/login manual), com horário aproximado. Só lê arquivos: nunca chama o claude.
import fs from 'node:fs';
import { readHistory, appendHistory, buildTimeline } from './accountHistory.js';
import { accountIdFor, UNKNOWN_PREFIX } from './accounts.js';
import { parseResetText, weekKey, weekRange } from './time.js';

// null = sem oauthAccount (deslogado); { error } = arquivo ilegível ou no meio de uma escrita.
export function readActiveAccount(claudeJsonPath) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
  } catch (err) {
    return { error: err.code ?? err.message };
  }
  const o = data?.oauthAccount;
  if (!o || typeof o !== 'object' || !o.emailAddress) return null;
  return {
    email: String(o.emailAddress).toLowerCase(),
    accountUuid: o.accountUuid ?? null,
    orgUuid: o.organizationUuid ?? null,
    tier: o.organizationRateLimitTier ?? null,
    orgType: o.organizationType ?? null,
  };
}

export function readSwapLog(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { entries: [], skipped: 0 };
  }
  const entries = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (!Number.isFinite(e?.t) || typeof e.to !== 'string') throw new Error('linha fora do formato');
      entries.push(e);
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}

function accountWarnings(accounts, active, id, now) {
  const out = [];
  if (id.startsWith(UNKNOWN_PREFIX)) {
    out.push(`conta nova sem plano em accounts.json: ${active.email}`);
    return out;
  }
  const acc = accounts.find((a) => a.id === id);
  if (!acc) return out;
  const plan = acc.plans.find((p) => p.fromMs <= now && now < p.toMs) ?? null;
  if (plan?.tier && active.tier && plan.tier !== active.tier) {
    out.push(`plano mudou? ${acc.label}: accounts.json diz ${plan.tier}, a conta reporta ${active.tier}`);
  }
  if (acc.match.orgUuid && active.orgUuid && acc.match.orgUuid !== active.orgUuid) {
    out.push(`org da conta ${acc.label} diverge de accounts.json`);
  }
  if (!acc.match.accountUuid && active.accountUuid) {
    out.push(`accounts.json: ${acc.label} sem accountUuid (o atual é ${active.accountUuid})`);
  }
  return out;
}

export function syncAccounts({ historyFile, swapLogFile, claudeJsonPath, accounts, now = Date.now() }) {
  const warnings = [];
  const resolve = (e) => accountIdFor(accounts, e);
  const history = readHistory(historyFile);
  let added = 0;
  const add = (entry) => {
    appendHistory(historyFile, entry);
    history.push(entry);
    added++;
  };

  if (swapLogFile) {
    const log = readSwapLog(swapLogFile);
    if (log.skipped) warnings.push(`log do claude-swap: ${log.skipped} linha(s) ilegíveis`);
    // Instalação nova (histórico vazio) com trocas no log: a conta de antes da troca mais antiga herda o passado.
    // Sem isso, tudo antes da primeira troca ficaria sem conta.
    const oldest = [...log.entries].sort((a, b) => a.t - b.t)[0];
    if (history.length === 0 && oldest) {
      const before = typeof oldest.from === 'string' ? oldest.from.toLowerCase() : null;
      const fallback = readActiveAccount(claudeJsonPath);
      const email = before ?? (fallback && !fallback.error ? fallback.email : null);
      if (email) add({ t: null, email, account: resolve({ email }), how: 'detected' });
    }
    const lastSwap = Math.max(-Infinity, ...history.filter((e) => e.how === 'swap').map((e) => e.t ?? -Infinity));
    for (const s of log.entries.filter((e) => e.t > lastSwap).sort((a, b) => a.t - b.t)) {
      const email = s.to.toLowerCase();
      add({ t: s.t, email, account: resolve({ email }), how: 'swap' });
    }
  }

  const active = readActiveAccount(claudeJsonPath);
  if (active?.error) {
    warnings.push(`não deu para ler .claude.json (${active.error})`);
    return { added, activeId: null, warnings };
  }
  if (!active) {
    warnings.push('Claude Code deslogado (sem oauthAccount)');
    return { added, activeId: null, warnings };
  }
  const activeId = resolve(active);
  const timeline = buildTimeline(history, resolve);
  if (timeline.at(-1)?.account !== activeId) {
    const first = timeline.length === 0;
    add({ t: first ? null : now, email: active.email, accountUuid: active.accountUuid, account: activeId, how: 'detected' });
    if (!first) warnings.push(`troca de conta sem registro do claude-swap: horário aproximado (${active.email})`);
  }
  warnings.push(...accountWarnings(accounts, active, activeId, now));
  return { added, activeId, warnings };
}

// O reset semanal que o probe leu bate com o do accounts.json? Tolerância de 90 s: o /usage alterna "7:59am" e "8am".
export function weekResetWarning(vcfg, text, t) {
  if (!text || vcfg.viewKind !== 'account') return null;
  const parsed = parseResetText(text, t, vcfg.timezone);
  if (parsed == null) return null;
  const expected = weekRange(weekKey(t, vcfg), vcfg).endMs;
  if (Math.abs(parsed - expected) <= 90_000) return null;
  return `reset semanal do probe (${text}) diverge de accounts.json (${vcfg.view})`;
}
