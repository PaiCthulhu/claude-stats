import { priceFor } from './config.js';
import { planAt, weekKey, weekRange, weekStartMs } from './time.js';

const n = (v) => v ?? 0;

// Tokens que contam para a cota: leitura de cache com peso w.
export function subscriptionTokens(u, w) {
  return n(u.input_tokens) + n(u.output_tokens) + n(u.cache_creation_input_tokens) + w * n(u.cache_read_input_tokens);
}

export function completeTokens(u) {
  return n(u.input_tokens) + n(u.output_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens);
}

export function lineTokens(u) {
  return completeTokens(u);
}

// Os campos são contagens de tokens; o preço é por milhão.
export function costUSD(cfg, model, { input, output, cacheRead, cacheCreation, cache1h }) {
  const p = priceFor(cfg, model);
  if (!p) return null;
  const w1h = n(cache1h);
  const w5m = n(cacheCreation) - w1h;
  return (
    (n(input) * p.input +
      n(output) * p.output +
      n(cacheRead) * p.cacheRead +
      w5m * p.cacheWrite5m +
      w1h * p.cacheWrite1h) /
    1e6
  );
}

// Plano vigente em tsMs (objeto, com fromMs/pctContinues) e o início dele (-Infinity se não tem início).
const planObjAt = (tsMs, cfg) => cfg.plans.find((p) => p.fromMs <= tsMs && tsMs < p.toMs) ?? null;
const planStartMs = (tsMs, cfg) => planObjAt(tsMs, cfg)?.fromMs ?? -Infinity;

// Quais leituras do % de uma janela contam, em ordem de hora. O kind de cada uma diz quanto vale a hora dela:
// - 'server' (probe, Desktop): hora exata e valor do servidor. Sempre conta. A que cai minDrop pontos ou mais abaixo do
//   maior do trecho abre um trecho novo: é o reset da Anthropic no meio da janela, que derruba o % sem mudar o fim dela.
// - 'fresh' (statusline gravada numa resposta): conta se passa do maior do trecho.
// - 'stale' (statusline que pode ser a regravação de uma sessão parada, com um % antigo e data nova): conta só se passa
//   do maior da janela inteira, que um valor antigo nunca passa. Depois de uma queda, não conta mais: a data dela pode
//   ser de depois da queda com um valor lido antes, que o banco nunca viu e que por isso pode passar do maior.
// start é o índice da leitura que abriu o trecho atual (0 se nenhuma abriu).
export function scanWindow(readings, minDrop) {
  let seg = null;
  let all = null;
  let start = 0;
  const counted = readings.map((r, i) => {
    let counts;
    if (r.kind === 'server') {
      counts = true;
      if (seg != null && r.pct <= seg - minDrop) {
        seg = null;
        start = i;
      }
    } else if (r.kind === 'fresh') {
      counts = seg == null || r.pct > seg;
    } else {
      counts = start === 0 && (all == null || r.pct > all);
    }
    if (counts) {
      seg = Math.max(seg ?? r.pct, r.pct);
      all = Math.max(all ?? r.pct, r.pct);
    }
    return counts;
  });
  return { counted, start };
}

// kind de uma amostra do banco para o scanWindow. A da statusline guarda o que o arquivo dizia (coluna stale); a gravada
// antes dessa coluna entra como 'fresh', porque a importação já decidiu com o arquivo na mão.
export const sampleKind = (source, stale) => {
  if (source !== 'statusline') return 'server';
  return stale ? 'stale' : 'fresh';
};

// Tira da série (ordenada por t) a leitura da statusline que não conta (scanWindow): a de sessão parada, que repete um
// valor antigo. A importação já filtra assim, mas só com o que está no banco na hora; uma leitura anterior que chega
// depois (Desktop, reatribuição de conta) muda a resposta, por isso a regra vale de novo aqui.
export function dropStaleStatusline(samples, cfg) {
  if (!samples.some((s) => s.source === 'statusline')) return samples;
  const out = [];
  let week = [];
  const flush = () => {
    const readings = week.map((s) => ({ pct: s.weekPct, kind: sampleKind(s.source, s.stale) }));
    const { counted } = scanWindow(readings, cfg.pct.minDropToRebase);
    out.push(...week.filter((_, i) => counted[i]));
    week = [];
  };
  let endMs = -Infinity;
  for (const s of samples) {
    if (s.t >= endMs) {
      flush();
      ({ endMs } = weekRange(weekKey(s.t, cfg), cfg));
    }
    week.push(s);
  }
  flush();
  return out;
}

// Barra semanal do Fable na leitura i ou, quando ela não traz a barra (Desktop, statusline), na primeira leitura
// seguinte da mesma semana que traz. null se nenhuma traz.
function fableFrom(sorted, i, cfg) {
  const week = weekStartMs(sorted[i].t, cfg);
  for (let j = i; j < sorted.length && weekStartMs(sorted[j].t, cfg) === week; j++) {
    if (sorted[j].weekFablePct != null) return sorted[j].weekFablePct;
  }
  return null;
}

// A queda do % geral foi uma redefinição do Fable? Ela zera a barra do Fable e devolve ao % geral só a parte do Fable:
// o resto do uso da semana continua valendo, então a leitura depois dela não é uso novo. Vale quando a barra do Fable
// caiu junto e a queda do % geral não passa da queda dela (1 ponto da barra do Fable vale menos que 1 do % geral).
// Queda maior que isso, ou sem a barra do Fable, é o reset do limite inteiro.
function isFableRefund(drop, fableBefore, fableAfter, minDrop) {
  if (fableBefore == null || fableAfter == null) return false;
  const fableDrop = fableBefore - fableAfter;
  return fableDrop >= minDrop && drop <= fableDrop + minDrop;
}

export function pctIncrements(samples, cfg) {
  const minDrop = cfg.pct.minDropToRebase;
  const sorted = samples.filter((s) => s.weekPct != null).sort((a, b) => a.t - b.t);
  const out = [];
  let baseline = null;
  let prevT = null;
  let prevPlan = null;
  let prevExtra = null;
  // Última leitura da barra do Fable no trecho atual (semana e plano).
  let fable = null;
  for (const [i, s] of sorted.entries()) {
    const p = planObjAt(s.t, cfg);
    const plan = p?.name ?? null;
    let inc;
    // Início do trecho que o aumento cobre: a leitura anterior ou, quando a série recomeça, o reset.
    let from = prevT;
    if (baseline == null) {
      // Primeira leitura da série. Se o plano começou nesta mesma semana (conta nova, plano que zera o %), o %
      // partiu de 0 no início do plano e a leitura conta inteira; senão ela só fixa a base.
      const startedThisWeek = p && Number.isFinite(p.fromMs) && !p.pctContinues && weekStartMs(s.t, cfg) <= p.fromMs;
      inc = startedThisWeek ? s.weekPct : 0;
      baseline = s.weekPct;
      from = startedThisWeek ? p.fromMs : s.t;
    } else if (weekStartMs(s.t, cfg) !== weekStartMs(prevT, cfg) || (plan !== prevPlan && !p?.pctContinues)) {
      // Virada de semana ou troca de plano: o % recomeçou do zero, então a leitura conta inteira.
      inc = s.weekPct;
      baseline = s.weekPct;
      from = Math.max(weekStartMs(s.t, cfg), planStartMs(s.t, cfg));
      fable = null;
    } else if (s.weekPct >= baseline) {
      inc = s.weekPct - baseline;
      baseline = s.weekPct;
    } else if (baseline - s.weekPct >= minDrop) {
      // Queda no meio da semana. Redefinição do Fable: o % desceu só a parte do Fable, e a leitura fixa a base nova sem
      // somar (o uso desde a leitura anterior, que não dá para separar da devolução, fica de fora). Senão é o reset do
      // limite inteiro: o % recomeçou do zero e a leitura conta inteira, como o uso desde a anterior.
      inc = isFableRefund(baseline - s.weekPct, fable, fableFrom(sorted, i, cfg), minDrop) ? 0 : s.weekPct;
      baseline = s.weekPct;
    } else {
      inc = 0;
    }
    if (s.weekFablePct != null) fable = s.weekFablePct;
    const extraInc = s.extra != null && prevExtra != null ? Math.max(0, s.extra - prevExtra) : 0;
    out.push({ t: s.t, inc, plan, extraInc, from, ...(out.length === 0 && from < s.t ? { planStart: true } : {}) });
    prevT = s.t;
    prevPlan = plan;
    if (s.extra != null) prevExtra = s.extra;
  }
  return out;
}

// null quando o período começa antes da primeira amostra (sem cobertura completa) ou quando nenhuma amostra cai
// nele: sem leitura não há como dizer 0%. Cada plano com amostra no período entra, mesmo sem aumento (0).
export function sumPct(increments, startMs, endMs) {
  // Cobertura: desde a primeira leitura. Quando ela conta inteira desde o início do plano (conta nova), antes dele não
  // havia uso nenhum: qualquer período que termine depois do início está coberto.
  if (!increments.length) return null;
  const first = increments[0];
  if (first.planStart ? endMs <= first.from : startMs < first.from) return null;
  const byPlan = {};
  let any = false;
  for (const i of increments) {
    if (i.t < startMs || i.t >= endMs) continue;
    byPlan[i.plan] = (byPlan[i.plan] ?? 0) + i.inc;
    any = true;
  }
  return any ? { byPlan } : null;
}

// % acumulado de um plano na semana até endMs: a soma dos aumentos dele desde o início da semana e o instante da
// última leitura que entrou (null se nenhuma). null quando a semana começa antes da primeira leitura, como no sumPct.
export function weekCumPct(increments, weekStartMs, endMs, plan) {
  if (!increments.length) return null;
  const first = increments[0];
  if (first.planStart ? endMs <= first.from : weekStartMs < first.from) return null;
  let value = 0;
  let lastT = null;
  for (const i of increments) {
    if (i.t < weekStartMs || i.t >= endMs || i.plan !== plan) continue;
    value += i.inc;
    lastT = i.t;
  }
  return { value, lastT };
}

// O primeiro aumento do período cobre um trecho que começou antes dele (a leitura anterior, ou o reset, fica antes
// de startMs): parte desse aumento pode ter sido consumida antes do período.
export function pctGap(increments, startMs, endMs) {
  const first = increments.find((i) => i.t >= startMs && i.t < endMs);
  return first != null && first.inc > 0 && first.from < startMs;
}

export function hasExtraUsage(increments, startMs, endMs) {
  return increments.some((i) => i.t >= startMs && i.t < endMs && i.extraInc > 0);
}

// Da última leitura ao fim da semana, menos que isto é o intervalo normal entre leituras, e o oficial vale como completo.
const UNREAD_MIN_MS = 3_600_000;

// Fins sem leitura da semana [startMs, endMs). Dentro da semana o % é um contador, e um buraco no meio se corrige na
// leitura seguinte: só se perde o que vem depois da última. Cada plano que zera o % tem o seu fim; o que continua o do
// anterior (pctContinues) forma um trecho só com ele. room é o que falta para 100%, a partir daí o uso é extra.
export function unreadTails(samples, cfg, startMs, endMs) {
  const runs = [];
  for (const p of cfg.plans) {
    const piece = { plan: p.name, from: Math.max(startMs, p.fromMs), to: Math.min(endMs, p.toMs) };
    if (piece.from >= piece.to) continue;
    if (p.pctContinues && runs.at(-1)?.at(-1).to === piece.from) runs.at(-1).push(piece);
    else runs.push([piece]);
  }
  return runs.flatMap((pieces) => {
    const end = pieces.at(-1).to;
    const last = samples.findLast((s) => s.t >= pieces[0].from && s.t < end);
    const from = last?.t ?? pieces[0].from;
    if (end - from <= UNREAD_MIN_MS) return [];
    return [{
      room: Math.max(0, 100 - (last?.weekPct ?? 0)),
      pieces: pieces.filter((p) => p.to > from).map((p) => ({ ...p, from: Math.max(p.from, from) })),
    }];
  });
}

// ---------- % estimado ----------

// Janelas de calibração: trechos entre duas leituras em que o % subiu pelo menos pct.estimate.minRise pontos. A janela
// recomeça na virada da semana, na troca de plano, quando o % cai e quando o uso extra sobe, porque aí o aumento do %
// deixa de medir o uso do trecho.
//
// isActive(from, to): a conta estava ativa no Claude Code o trecho todo? Janela que não estava é descartada, porque o %
// subiu (claude.ai, celular) sem os tokens daqui, e isso inflaria a taxa.
export function pctWindows(samples, cfg, isActive = () => true) {
  const minRise = cfg.pct.estimate.minRise;
  const sorted = samples.filter((s) => s.weekPct != null).sort((a, b) => a.t - b.t);
  const out = [];
  let start = null;
  let prev = null;
  let lastExtra = null;
  for (const s of sorted) {
    const broke = start == null
      || weekStartMs(s.t, cfg) !== weekStartMs(start.t, cfg)
      || planAt(s.t, cfg) !== planAt(start.t, cfg)
      || s.weekPct < prev.weekPct
      || (s.extra != null && lastExtra != null && s.extra > lastExtra);
    if (s.extra != null) lastExtra = s.extra;
    prev = s;
    if (broke) {
      start = s;
    } else if (s.weekPct - start.weekPct >= minRise) {
      if (isActive(start.t, s.t)) out.push({ from: start.t, to: s.t, rise: s.weekPct - start.weekPct, plan: planAt(s.t, cfg) });
      start = s;
    }
  }
  return out;
}

// Taxa por plano, em pontos de % por token de assinatura: Σ aumento ÷ Σ tokens das janelas (cada janela com seu sub).
// Plano com menos de minWindows janelas fica sem taxa. err é o erro médio relativo da taxa nas próprias janelas.
export function fitPctRates(windows, minWindows) {
  const byPlan = {};
  for (const w of windows) (byPlan[w.plan] ??= []).push(w);
  const out = {};
  for (const [plan, ws] of Object.entries(byPlan)) {
    const tokens = ws.reduce((s, w) => s + w.sub, 0);
    if (ws.length < minWindows || !(tokens > 0)) continue;
    const perToken = ws.reduce((s, w) => s + w.rise, 0) / tokens;
    const err = ws.reduce((s, w) => s + Math.abs(perToken * w.sub - w.rise) / w.rise, 0) / ws.length;
    out[plan] = { perToken, windows: ws.length, err };
  }
  return out;
}

// subByPlan: { plano: tokens de assinatura }. null quando algum plano não tem taxa: estimar só uma parte enganaria.
export function estimatePct(subByPlan, rates) {
  const names = Object.keys(subByPlan);
  if (!names.length || names.some((p) => !rates[p])) return null;
  return { byPlan: Object.fromEntries(names.map((p) => [p, subByPlan[p] * rates[p].perToken])) };
}
