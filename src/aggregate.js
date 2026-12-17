// Consultas que alimentam a API. As somas saem em SQL (GROUP BY); o US$ é calculado em JS sobre as somas
// por modelo, sem carregar as respostas uma a uma.
import {
  costUSD, pctIncrements, sumPct, pctGap, hasExtraUsage, pctWindows, fitPctRates, estimatePct, weekCumPct, dropStaleStatusline, unreadTails,
} from './metrics.js';
import {
  dayKey, monthKey, weekKey, weekStartMs, weekRange, dayRange, monthRange, planAt, plansInRange, planChanges,
  parseResetText, cycleStartMs, cycleKey, cycleRange, nextCycleKey, creditAt,
} from './time.js';
import { accountAt, activeThroughout } from './accountHistory.js';
import { APIKEY_VIEW, ALL_VIEW } from './accounts.js';
import { priceFor, modelWeightFor } from './config.js';
import { EFFECTIVE_AUTH } from './db.js';

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const pad = (v) => String(v).padStart(2, '0');

// ---------- visões ----------
// O cfg pode ser o global (sem view: tudo junto, como antes das contas) ou um cfg de visão (context.js), com view,
// viewKind, plans/weekReset da conta e a timeline. Com view, respostas e leituras são filtradas pela coluna account.

// A Todas (cfg.parts) soma as outras visões; o % dela vem por conta.
const isAll = (cfg) => cfg?.viewKind === 'all';

// Partes visíveis da Todas, na ordem do seletor: a API key só entra se tiver resposta, como no seletor. Fora da Todas,
// null. Cada parte vem com as leituras e os incrementos do % dela (samples, incs) e a taxa do % estimado (rates),
// calculados uma vez por consulta e não a cada período. A taxa é a da Todas: o rateViews dela é o mesmo de cada conta (context.js).
function partsOf(db, cfg) {
  if (!isAll(cfg)) return null;
  const rates = pctRates(db, cfg);
  return cfg.parts
    .filter((p) => p.kind !== 'apikey' || hasKeyResponses(db))
    .map((p) => ({ ...p, ...pctSeries(db, p.cfg), rates }));
}

// Restringe a consulta de respostas (alias r) à visão do cfg. A Todas fica com as respostas das visões listadas:
// resposta sem conta ('') fica de fora, para o total continuar igual à soma das visões.
function scoped(cfg, where, params) {
  if (isAll(cfg)) {
    const ids = cfg.parts.map((p) => p.id);
    return [`(${where}) AND r.account IN (${ids.map(() => '?').join(', ')})`, [...params, ...ids]];
  }
  return cfg.view ? [`(${where}) AND r.account = ?`, [...params, cfg.view]] : [where, params];
}

// Visão sem % oficial: a de API key, a de conta sem plano no accounts.json e a Todas.
const noPct = (cfg) => cfg.viewKind === 'apikey' || isAll(cfg) || Boolean(cfg.view && cfg.plans.length === 0);

// O stats-cache é da máquina: a marca de dia incompleto só aparece na conta que estava ativa naquele dia. A Todas vê
// todas as respostas, então compara sempre.
function ownsDay(cfg, key) {
  if (!cfg.view || isAll(cfg)) return true;
  if (cfg.viewKind === 'apikey') return false;
  const { startMs, endMs } = dayRange(key, cfg.timezone);
  return accountAt(cfg.timeline, startMs) === cfg.view || accountAt(cfg.timeline, endMs - 1) === cfg.view;
}

// Caches por banco e por cfg (cada visão tem o seu cfg memoizado em context.js).
function cacheFor(store, db) {
  let m = store.get(db);
  if (!m) store.set(db, (m = new WeakMap()));
  return m;
}

// ---------- % oficial ----------

// exactTime: só as leituras com a hora exata. A da statusline pode ter sido lida antes da hora gravada, então conta no %
// mas não calibra a taxa.
function viewSamples(db, cfg, { exactTime = false } = {}) {
  const sql = `SELECT t, source, week_pct AS weekPct, week_fable_pct AS weekFablePct, extra, stale FROM usage_samples
                WHERE week_pct IS NOT NULL ${exactTime ? "AND source <> 'statusline'" : ''} ${cfg.view ? 'AND account = ?' : ''} ORDER BY t, source`;
  return dropStaleStatusline(db.prepare(sql).all(...(cfg.view ? [cfg.view] : [])), cfg);
}

function samplesKey(db, cfg) {
  const sql = `SELECT COUNT(*) AS n, MAX(t) AS maxT FROM usage_samples ${cfg.view ? 'WHERE account = ?' : ''}`;
  const { n, maxT } = db.prepare(sql).get(...(cfg.view ? [cfg.view] : []));
  return `${n}|${maxT}`;
}

// Leituras e incrementos da visão, refeitos só quando COUNT(*) ou MAX(t) das leituras dela mudam. Desktop, probe e
// statusline da mesma conta formam uma série só, ordenada por t.
const pctCache = new WeakMap();

function pctSeries(db, cfg) {
  if (noPct(cfg)) return { samples: [], incs: [] };
  const key = samplesKey(db, cfg);
  const m = cacheFor(pctCache, db);
  const hit = m.get(cfg);
  if (hit && hit.key === key) return hit;
  const samples = viewSamples(db, cfg);
  const entry = { key, samples, incs: pctIncrements(samples, cfg) };
  m.set(cfg, entry);
  return entry;
}

const increments = (db, cfg) => pctSeries(db, cfg).incs;

// Taxas do % estimado por plano (metrics.fitPctRates), refeitas quando as leituras ou as respostas mudam. Junta as
// janelas de todas as contas (cfg.rateViews), cada uma sobre a própria série e os próprios tokens, e descarta janela
// em que a conta não estava ativa no Claude Code. O cache é por rateViews, que é o mesmo array em toda visão de conta
// e na Todas: o resumo da Todas, que pede a taxa de cada conta e a dela, ajusta uma vez só.
const rateCache = new WeakMap();

function pctRates(db, cfg) {
  const s = db.prepare('SELECT COUNT(*) AS n, MAX(t) AS maxT FROM usage_samples').get();
  const r = db.prepare('SELECT COUNT(*) AS n, MAX(ts) AS maxTs FROM responses').get();
  const key = `${s.n}|${s.maxT}|${r.n}|${r.maxTs}`;
  const m = cacheFor(rateCache, db);
  const owner = cfg.rateViews ?? cfg;
  const hit = m.get(owner);
  if (hit && hit.key === key) return hit.rates;
  const windows = [];
  for (const v of cfg.rateViews ?? [cfg]) {
    const isActive = v.view ? (from, to) => activeThroughout(v.timeline, v.view, from, to) : undefined;
    for (const w of pctWindows(viewSamples(db, v, { exactTime: true }), v, isActive)) windows.push({ ...w, sub: subBetween(db, v, w.from, w.to) });
  }
  const rates = fitPctRates(windows, cfg.pct.estimate.minWindows);
  m.set(owner, { key, rates });
  return rates;
}

// % estimado de um período sem leitura do %: os tokens de assinatura de cada plano vezes a taxa dele. sub é o total
// do período, já calculado; só o período que cruza uma troca de plano consulta os tokens de cada trecho.
function pctEstimate(db, cfg, rates, startMs, endMs, sub) {
  if (sub == null) return null;
  const plans = cfg.plans.filter((p) => p.fromMs < endMs && p.toMs > startMs);
  if (plans.length === 1) return estimatePct({ [plans[0].name]: sub }, rates);
  return estimatePct(
    Object.fromEntries(plans.map((p) => [p.name, subBetween(db, cfg, Math.max(startMs, p.fromMs), Math.min(endMs, p.toMs))])),
    rates,
  );
}

// % de uma semana de reset: { pct } oficial ou, sem leitura, { pctEst }. Quando a leitura parou antes do fim (do reset, ou
// de agora), pctEst é o lido mais o estimado do que falta, e o oficial fica em pctPartial com a hora da última leitura;
// só se isso muda o número na tela. tokens(): os da semana, para a estimativa inteira.
function weekPct(db, cfg, { samples, incs, rates }, startMs, endMs, nowMs, tokens) {
  const pct = sumPct(incs, startMs, endMs);
  if (!pct) return { pct: null, pctEst: pctEstimate(db, cfg, rates, startMs, endMs, tokens()) };
  const byPlan = { ...pct.byPlan };
  for (const tail of unreadTails(samples, cfg, startMs, Math.min(endMs, nowMs))) {
    let { room } = tail;
    for (const p of tail.pieces) {
      if (!rates[p.plan] || room <= 0) continue;
      const add = Math.min(room, subBetween(db, cfg, p.from, p.to) * rates[p.plan].perToken);
      room -= add;
      if (add > 0) byPlan[p.plan] = (byPlan[p.plan] ?? 0) + add;
    }
  }
  const moved = Object.keys(byPlan).some((name) => Math.round(byPlan[name]) !== Math.round(pct.byPlan[name] ?? 0));
  if (!moved) return { pct, pctEst: null };
  const last = samples.findLast((s) => s.t >= startMs && s.t < endMs);
  return { pct: null, pctEst: { byPlan }, pctPartial: { byPlan: pct.byPlan, t: last.t } };
}

// ---------- tokens e US$ ----------

const TOKEN_COLS = ['input', 'output', 'cacheRead', 'cacheCreation', 'cache1h'];

// Linhas por (período, modelo, auth). isKey = 1 para respostas por API key (r.auth, senão a sessão); sem registro conta como assinatura.
// É o único lugar que decide o que é API key; o resto separa as linhas com splitByAuth. perAccount agrupa também por
// conta (a Todas, para os números de cada parte saírem da mesma consulta).
function tokenRows(db, bucket, where, params, perAccount = false) {
  return db
    .prepare(
      `SELECT ${bucket} AS b, r.model AS model, CASE WHEN ${EFFECTIVE_AUTH} = 'key' THEN 1 ELSE 0 END AS isKey,
              ${perAccount ? 'r.account AS account,' : ''}
              COUNT(*) AS n, SUM(r.input) AS input, SUM(r.output) AS output, SUM(r.cache_read) AS cacheRead,
              SUM(r.cache_creation) AS cacheCreation, SUM(r.cache_1h) AS cache1h
         FROM responses r LEFT JOIN sessions s ON s.session_id = r.session_id
        WHERE ${where}
        GROUP BY b, r.model, isKey${perAccount ? ', r.account' : ''}`,
    )
    .all(...params);
}

// Estatístico: ocorrências por linha de todas as respostas, inclusive as de API key.
function statRows(db, bucket, where, params, perAccount = false) {
  return db
    .prepare(
      `SELECT ${bucket} AS b, ${perAccount ? 'r.account AS account,' : ''} SUM(o.tokens) AS stat
         FROM responses r JOIN occurrences o ON o.response_id = r.id
        WHERE ${where}
        GROUP BY b${perAccount ? ', r.account' : ''}`,
    )
    .all(...params);
}

const rowTokens = (r) => r.input + r.output + r.cacheRead + r.cacheCreation;

// Tokens de Assinatura: a leitura de cache entra com o peso w (o k na API key). Única definição da fórmula.
const weightedTokens = (r, w) => r.input + r.output + r.cacheCreation + w * r.cacheRead;

// k da API key: o limite dela é em dólar, então a leitura de cache vale o que custa em relação à entrada
// (cacheRead ÷ input do modelo). Modelo sem preço, ou com preço que não dá a razão (entrada 0, cacheRead faltando),
// fica com o w, para o cache não entrar a 100% nem virar infinito.
function keyReadWeight(cfg, model) {
  const p = priceFor(cfg, model);
  return p && p.input > 0 && Number.isFinite(p.cacheRead) ? p.cacheRead / p.input : cfg.cacheReadWeight;
}

// Peso da leitura de cache numa linha: o w da assinatura (cacheReadWeight, calibrado contra o %); a linha de API key
// fica com o k do modelo, em toda visão. A API key não tem assinatura: os Tokens de Assinatura dela são um equivalente.
const readWeight = (cfg, r) => (r.isKey ? keyReadWeight(cfg, r.model) : cfg.cacheReadWeight);

// Peso do modelo numa linha (modelWeights): é do limite da assinatura, então a linha de API key fica com 1.
const modelWeight = (cfg, r) => (r.isKey ? 1 : modelWeightFor(cfg, r.model));

// Tokens de Assinatura de uma linha (um modelo, um auth): o peso do modelo × os tokens com a leitura de cache pesada.
const subOf = (cfg, r) => modelWeight(cfg, r) * weightedTokens(r, readWeight(cfg, r));

// Na visão API key todas as linhas são de API key e entram também como principais, para a tela mostrá-las sem
// caminho próprio; o bloco apiKey continua preenchido. Na Todas a API key entra na soma: todas as linhas são
// principais, e as de API key vão também para o bloco apiKey.
function splitByAuth(rows, cfg) {
  if (cfg?.viewKind === 'apikey') return { main: rows, key: rows };
  if (isAll(cfg)) return { main: rows, key: rows.filter((r) => r.isKey) };
  const main = [];
  const key = [];
  for (const r of rows) (r.isKey ? key : main).push(r);
  return { main, key };
}

// Modelo sem preço não soma; null só quando há tokens e nenhum modelo com tokens tem preço.
function usdOf(cfg, rows) {
  let total = 0;
  let priced = false;
  let hasTokens = false;
  for (const r of rows) {
    if (rowTokens(r) === 0) continue;
    hasTokens = true;
    const c = costUSD(cfg, r.model, r);
    if (c != null) {
      total += c;
      priced = true;
    }
  }
  if (!hasTokens) return 0;
  return priced ? total : null;
}

function summarize(cfg, rows) {
  const t = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cache1h: 0, responses: 0 };
  for (const r of rows) {
    for (const c of TOKEN_COLS) t[c] += r[c];
    t.responses += r.n;
  }
  return {
    ...t,
    // Os pesos mudam de linha para linha (o do modelo e o k da API key): os Tokens de Assinatura são somados linha a linha.
    sub: rows.reduce((s, r) => s + subOf(cfg, r), 0),
    complete: rowTokens(t),
    usd: usdOf(cfg, rows),
  };
}

const emptyTotals = (cfg) => ({ main: summarize(cfg, []), key: summarize(cfg, []), stat: 0, rows: [] });

// Tokens de assinatura (sem API key) com ts em [fromMs, toMs).
function subBetween(db, cfg, fromMs, toMs) {
  const [where, params] = scoped(cfg, 'r.ts >= ? AND r.ts < ?', [fromMs, toMs]);
  return summarize(cfg, splitByAuth(tokenRows(db, "'w'", where, params), cfg).main).sub;
}

// Map período → { main (assinatura), key (API key), stat, rows (linhas por modelo da assinatura), statBy }. Na Todas,
// main e rows têm também a API key, rows vem separado por conta e statBy é o estatístico de cada conta.
function totalsBy(db, cfg, bucket, whereIn, paramsIn) {
  const [where, params] = scoped(cfg, whereIn, paramsIn);
  const perAccount = isAll(cfg);
  const groups = new Map();
  const get = (b) => {
    let g = groups.get(b);
    if (!g) groups.set(b, (g = { all: [], stat: 0, statBy: new Map() }));
    return g;
  };
  for (const r of tokenRows(db, bucket, where, params, perAccount)) get(r.b).all.push(r);
  for (const r of statRows(db, bucket, where, params, perAccount)) {
    const g = get(r.b);
    g.stat += r.stat ?? 0;
    if (perAccount) g.statBy.set(r.account, r.stat ?? 0);
  }
  const out = new Map();
  for (const [b, g] of groups) {
    const { main, key } = splitByAuth(g.all, cfg);
    out.set(b, { main: summarize(cfg, main), key: summarize(cfg, key), stat: g.stat, rows: main, statBy: g.statBy });
  }
  return out;
}

// % de uma parte da Todas (de partsOf) na janela do período: o mesmo cálculo da visão da conta (sumPct, pctEstimate,
// pctGap, hasExtraUsage sobre os incrementos dela), só que sobre a janela da Todas. sub são os Tokens de Assinatura
// da parte no período, já somados; null (dia desconhecido) não vira estimativa. monthly: ponto mensal, média por semana de cada
// plano da conta. A API key e a conta sem plano não têm %, nem o período futuro.
// weekly: na semana, tudo o que é do % (e os planos, que o marcam) vale no ciclo da conta que começou nela, inteiro,
// devolvido em cycle; o estimado usa os tokens do ciclo, e não os do período. O uso extra segue o período, como os tokens.
function accountPct(db, part, startMs, endMs, sub, { nowMs, monthly = false, weekly = false }) {
  const c = part.cfg;
  // O período tem 7 dias: o ciclo em que ele termina é o único que começa nele.
  const cycle = weekly && !noPct(c) ? weekRange(weekKey(endMs - 1, c), c) : null;
  const w = cycle ?? { startMs, endMs };
  const fields = { ...planFields(w.startMs, w.endMs, c), ...(cycle ? { cycle } : {}) };
  const none = { pct: null, pctEst: null, pctGap: false, extraUsage: false };
  if (noPct(c) || startMs > nowMs) return { ...none, ...fields };
  const { incs } = part;
  const extraUsage = hasExtraUsage(incs, startMs, endMs);
  if (cycle) {
    if (cycle.startMs > nowMs) return { ...none, extraUsage, ...fields };
    const tokens = () => subBetween(db, c, cycle.startMs, cycle.endMs);
    return {
      ...weekPct(db, c, part, cycle.startMs, cycle.endMs, nowMs, tokens),
      pctGap: pctGap(incs, cycle.startMs, cycle.endMs),
      extraUsage,
      ...fields,
    };
  }
  const pct = sumPct(incs, startMs, endMs);
  const pctEst = pct ? null : pctEstimate(db, c, part.rates, startMs, endMs, sub);
  const avg = (v) => (monthly ? perWeek(v, c, startMs, endMs, nowMs) : v);
  return { pct: avg(pct), pctEst: avg(pctEst), pctGap: pctGap(incs, startMs, endMs), extraUsage, ...fields };
}

// byAccount de um período da Todas (parts = partsOf), com os números e o % de cada parte; nas outras visões, nada.
// win: { startMs, endMs, nowMs, monthly, weekly, unknown }. O dia desconhecido (unknown: dayFigures sem números) fica
// desconhecido em cada parte também. O período não tem % próprio: extraUsage e pctGap dele são "alguma parte".
function accountFields(db, cfg, parts, tot, { unknown = false, ...win }) {
  if (!parts) return {};
  const rowsOf = Map.groupBy(tot.rows, (r) => r.account);
  const byAccount = parts.map((p) => {
    const s = summarize(cfg, rowsOf.get(p.id) ?? []);
    const sub = unknown ? null : s.sub;
    return {
      id: p.id,
      label: p.label,
      kind: p.kind,
      sub,
      complete: unknown ? null : s.complete,
      stat: unknown ? null : (tot.statBy?.get(p.id) ?? 0),
      usd: unknown ? null : s.usd,
      responses: s.responses,
      ...accountPct(db, p, win.startMs, win.endMs, sub, win),
    };
  });
  return {
    byAccount,
    extraUsage: byAccount.some((a) => a.extraUsage),
    pctGap: byAccount.some((a) => a.pctGap),
  };
}

// ---------- stats-cache e dia incompleto ----------

function cacheByDay(db, from, to) {
  const rows = db
    .prepare('SELECT day_utc AS d, SUM(tokens) AS tokens FROM stats_cache_days WHERE day_utc BETWEEN ? AND ? GROUP BY day_utc')
    .all(from, to);
  return new Map(rows.map((r) => [r.d, r.tokens]));
}

function statUtcByDay(db, from, to) {
  const rows = db
    .prepare(
      `SELECT r.day_utc AS d, SUM(o.tokens) AS stat
         FROM responses r JOIN occurrences o ON o.response_id = r.id
        WHERE r.day_utc BETWEEN ? AND ?
        GROUP BY r.day_utc`,
    )
    .all(from, to);
  return new Map(rows.map((r) => [r.d, r.stat]));
}

// O cache é por data UTC; compara a data UTC D com a soma das ocorrências de day_utc = D.
// Dia local sem nenhuma resposta e incompleto: transcript apagado, números desconhecidos. Sem resposta mas com o
// cache explicado pelos transcripts (uso da noite anterior caindo na data UTC D) é dia sem uso, e fica 0.
const dayIncomplete = (cfg, statCache, statUtc, owns = true) =>
  owns && statCache != null && statCache > (statUtc ?? 0) * (1 + (cfg.incompleteTolerance ?? 0));

function dayFigures(cfg, tot, statCache, statUtc, owns = true) {
  const incomplete = dayIncomplete(cfg, statCache, statUtc, owns);
  const missing = tot.main.responses + tot.key.responses === 0 && incomplete;
  return {
    sub: missing ? null : tot.main.sub,
    complete: missing ? null : tot.main.complete,
    stat: missing ? null : tot.stat,
    statCache,
    usd: missing ? null : tot.main.usd,
    incomplete,
  };
}

// ---------- períodos ----------

const plainDate = (key) => Temporal.PlainDate.from(key);
const dayLabel = (key) => {
  const d = plainDate(key);
  return `${pad(d.day)}/${pad(d.month)}`;
};
const nextMonth = (key) => Temporal.PlainYearMonth.from(key).add({ months: 1 }).toString();

// Semana nas consultas: bucket e filtro das semanas first…last. r.week é a semana de reset da conta de cada resposta;
// na Todas a semana é de domingo a sábado para todas, então sai de r.day: o bucket é o domingo da semana.
function weekSql(cfg) {
  if (!isAll(cfg)) return { bucket: 'r.week', where: (first, last) => ['r.week BETWEEN ? AND ?', [first, last]] };
  return {
    bucket: "date(r.day, '-6 days', 'weekday 0')",
    where: (first, last) => ['r.day BETWEEN ? AND ?', [first, plainDate(last).add({ days: 6 }).toString()]],
  };
}

// sql(cfg, keys): bucket (expressão sobre r) e filtro dos períodos first…last. keys (os períodos pedidos, em ordem)
// só o CYCLE usa.
const GRAN = {
  day: {
    keyOf: (ms, cfg) => dayKey(ms, cfg.timezone),
    next: (key) => plainDate(key).add({ days: 1 }).toString(),
    range: (key, cfg) => dayRange(key, cfg.timezone),
    label: dayLabel,
    sql: () => ({ bucket: 'r.day', where: (first, last) => ['r.day BETWEEN ? AND ?', [first, last]] }),
  },
  week: {
    keyOf: (ms, cfg) => weekKey(ms, cfg),
    next: (key) => plainDate(key).add({ days: 7 }).toString(),
    range: (key, cfg) => weekRange(key, cfg),
    label: dayLabel,
    sql: weekSql,
  },
  month: {
    keyOf: (ms, cfg) => monthKey(ms, cfg.timezone),
    next: nextMonth,
    range: (key, cfg) => monthRange(key, cfg.timezone),
    label: (key) => {
      const m = Temporal.PlainYearMonth.from(key);
      return `${MONTHS[m.month - 1]}/${pad(m.year % 100)}`;
    },
    sql: () => ({
      bucket: 'substr(r.day, 1, 7)',
      where: (first, last) => ['r.day >= ? AND r.day < ?', [`${first}-01`, `${nextMonth(last)}-01`]],
    }),
  },
};

// "Mês" da linha do tempo na visão API com a conta api: o ciclo de crédito. A chave é a do cycleKey ('2026-10') e o
// rótulo, o dia e o mês do início no fuso do ciclo ('18/out'). O bucket é um CASE sobre r.ts com o fim de cada ciclo
// pedido em literal inteiro (números calculados aqui, não entrada de usuário): assim vale para qualquer fuso do
// ciclo, que não precisa ser o de r.day.
const CYCLE = {
  keyOf: (ms, cfg) => cycleKey(ms, cfg.api.cycle),
  next: nextCycleKey,
  range: (key, cfg) => cycleRange(key, cfg.api.cycle),
  label: (key, cfg) => {
    const { cycle } = cfg.api;
    const d = Temporal.Instant.fromEpochMilliseconds(cycleRange(key, cycle).startMs).toZonedDateTimeISO(cycle.timezone);
    return `${pad(d.day)}/${MONTHS[d.month - 1]}`;
  },
  sql: (cfg, keys) => {
    const ranges = keys.map((key) => ({ key, ...cycleRange(key, cfg.api.cycle) }));
    const cases = ranges.map((c) => `WHEN r.ts < ${c.endMs} THEN '${c.key}'`).join(' ');
    return {
      bucket: `CASE ${cases} END`,
      where: () => ['r.ts >= ? AND r.ts < ?', [ranges[0].startMs, ranges.at(-1).endMs]],
    };
  },
};

const RANGE_MONTHS = { '3m': 3, '6m': 6, all: null };

function planFields(startMs, endMs, cfg) {
  const plans = plansInRange(startMs, endMs, cfg);
  return { plans, mixed: plans.length > 1 };
}

// ---------- ciclo e crédito da conta api ----------
// Só a visão API com a conta api configurada (cfg.api, de context.js) tem ciclo e crédito. Nas outras visões, e na API
// sem a conta api, esses campos não aparecem.
const hasApiAccount = (cfg) => cfg.viewKind === 'apikey' && cfg.api != null;

// % do crédito de um período: US$ dele ÷ crédito vigente no início dele, × 100 (pode passar de 100). null sem crédito
// vigente ou sem US$ (só modelo sem preço).
function creditPct(cfg, startMs, usd) {
  const credit = creditAt(startMs, cfg.api.credits);
  return credit == null || usd == null ? null : (usd / credit) * 100;
}

// creditPct de um período, só na visão API com a conta api; o período futuro fica null, como o %.
const creditFields = (cfg, startMs, usd, future = false) =>
  hasApiAccount(cfg) ? { creditPct: future ? null : creditPct(cfg, startMs, usd) } : {};

// cycleStart do dia local [startMs, endMs): o último início de ciclo até o fim do dia cai dentro dele. Nesse dia,
// cycleStartAt traz o instante exato (ms) do início, para o tooltip.
function cycleStartFields(cfg, startMs, endMs) {
  if (!hasApiAccount(cfg)) return {};
  const at = cycleStartMs(endMs - 1, cfg.api.cycle);
  return at >= startMs ? { cycleStart: true, cycleStartAt: at } : { cycleStart: false };
}

// US$ das respostas da visão com ts em [fromMs, toMs), pelo mesmo caminho das outras somas.
function usdBetween(db, cfg, fromMs, toMs) {
  const [where, params] = scoped(cfg, 'r.ts >= ? AND r.ts < ?', [fromMs, toMs]);
  return summarize(cfg, splitByAuth(tokenRows(db, "'c'", where, params), cfg).main).usd;
}

// Ciclo atual da visão API: US$ dele, crédito vigente no início, % do crédito e o US$ do ciclo anterior do início
// dele até o mesmo deslocamento, sem passar do fim dele (os ciclos vão de 28 a 31 dias). null sem a conta api.
function cycleSummary(db, cfg, nowMs) {
  if (!hasApiAccount(cfg)) return null;
  const { cycle, credits } = cfg.api;
  const key = cycleKey(nowMs, cycle);
  const { startMs, endMs } = cycleRange(key, cycle);
  const usd = usdBetween(db, cfg, startMs, endMs);
  // Tokens do ciclo até agora, pelo mesmo caminho do resumo da semana (de assinatura, totais e estatístico).
  const tot = totalsBy(db, cfg, "'c'", 'r.ts >= ? AND r.ts < ?', [startMs, nowMs]).get('c') ?? emptyTotals(cfg);
  const prevStart = cycleStartMs(startMs - 1, cycle);
  return {
    key,
    startMs,
    endMs,
    credit: creditAt(startMs, credits),
    usd,
    pct: creditPct(cfg, startMs, usd),
    sub: tot.main.sub,
    complete: tot.main.complete,
    stat: tot.stat,
    prevUsd: usdBetween(db, cfg, prevStart, Math.min(startMs, prevStart + (nowMs - startMs))),
  };
}

// ---------- API ----------

export function weekSummary(db, cfg, nowMs) {
  const key = weekKey(nowMs, cfg);
  const { startMs, endMs } = weekRange(key, cfg);
  const ws = weekSql(cfg);
  const tot = totalsBy(db, cfg, ws.bucket, ...ws.where(key, key)).get(key) ?? emptyTotals(cfg);

  // Semana anterior até o mesmo deslocamento desde o reset, pelo mesmo caminho das outras somas.
  const prevStart = weekStartMs(startMs - 1, cfg);
  const [prevWhere, prevParams] = scoped(cfg, 'r.ts >= ? AND r.ts < ?', [prevStart, prevStart + (nowMs - startMs)]);
  const prev = summarize(cfg, splitByAuth(tokenRows(db, "'prev'", prevWhere, prevParams), cfg).main);

  const withPct = !noPct(cfg);
  const { samples, incs } = pctSeries(db, cfg);
  const last = samples.findLast((s) => s.t >= startMs && s.t < endMs && s.t <= nowMs);
  const out = {
    view: { id: cfg.view ?? null, kind: cfg.viewKind ?? 'account' },
    weekReset: cfg.weekReset,
    session: sessionOf(db, cfg, nowMs),
    week: { key, startMs, endMs, ...planFields(startMs, endMs, cfg) },
    sub: tot.main.sub,
    complete: tot.main.complete,
    stat: tot.stat,
    usd: tot.main.usd,
    apiKey: { tokens: tot.key.complete, usd: tot.key.usd },
    pct: withPct ? {
      last: last ? { value: last.weekPct, t: last.t, plan: planAt(last.t, cfg) } : null,
      sum: sumPct(incs, startMs, endMs),
    } : null,
    prevSamePoint: { sub: prev.sub, complete: prev.complete },
    extraUsage: hasExtraUsage(incs, startMs, endMs),
    planOrder: cfg.plans.map((p) => p.name),
    currentPlan: planAt(nowMs, cfg),
    // Primeira leitura do % (Desktop, probe ou statusline): antes dela não há %.
    pctSince: incs.length ? incs[0].t : null,
    pctRates: withPct ? rateFields(pctRates(db, cfg)) : null,
    // Visão API: o ciclo de crédito atual, null sem a conta api.
    ...(cfg.viewKind === 'apikey' ? { cycle: cycleSummary(db, cfg, nowMs) } : {}),
  };
  const parts = partsOf(db, cfg);
  return parts ? { ...out, ...allTop(db, cfg, parts, nowMs) } : out;
}

// Calibração do % estimado, por plano: quantos tokens de assinatura fazem 1%, em quantas janelas, e o erro médio.
const rateFields = (rates) => Object.fromEntries(Object.entries(rates).map(([plan, r]) => [
  plan, { tokensPerPct: 1 / r.perToken, windows: r.windows, err: r.err },
]));

// Faixa do topo da Todas, por cima das somas da semana dom–sáb: cada conta com plano vigente agora vem como o topo da
// visão dela, na própria semana de reset (sai do weekSummary da conta). O uso extra é o de alguma dessas contas;
// planOrder junta os planos das contas, sem repetir; pctSince é a primeira leitura de qualquer conta; a taxa do %
// estimado junta as contas, como em cada visão. api é a linha da API: o ciclo atual da parte API key (o cfg dela traz
// a conta api), só quando a parte existe e o ciclo tem crédito; senão null.
function allTop(db, cfg, parts, nowMs) {
  const accs = parts.filter((p) => p.kind === 'account');
  const accounts = accs
    .filter((p) => planAt(nowMs, p.cfg) != null)
    .map((p) => {
      const s = weekSummary(db, p.cfg, nowMs);
      return {
        id: p.id,
        label: p.label,
        plan: s.currentPlan,
        week: { startMs: s.week.startMs, endMs: s.week.endMs },
        weekReset: s.weekReset,
        pct: s.pct,
        session: s.session,
        extraUsage: s.extraUsage,
      };
    });
  const firsts = accs.map((p) => p.incs[0]?.t).filter((t) => t != null);
  const keyPart = parts.find((p) => p.kind === 'apikey');
  const c = keyPart ? cycleSummary(db, keyPart.cfg, nowMs) : null;
  return {
    accounts,
    api: c?.credit != null
      ? { label: keyPart.label, startMs: c.startMs, endMs: c.endMs, credit: c.credit, usd: c.usd, pct: c.pct }
      : null,
    extraUsage: accounts.some((a) => a.extraUsage),
    planOrder: [...new Set(accs.flatMap((p) => p.cfg.plans.map((x) => x.name)))],
    pctSince: firsts.length ? Math.min(...firsts) : null,
    pctRates: rateFields(pctRates(db, cfg)),
  };
}

// % da sessão de 5h: a última leitura da visão que tem esse limite. Some quando a janela já fechou (o reset do probe
// passou) ou, sem horário de reset (Desktop), quando a leitura tem mais de 5 h. A API key não tem esse limite, e a
// Todas não tem sessão própria (cada conta tem a sua).
const FIVE_HOURS = 5 * 3_600_000;

function sessionOf(db, cfg, nowMs) {
  if (cfg.viewKind === 'apikey' || isAll(cfg)) return null;
  const row = db
    .prepare(
      `SELECT t, session_pct AS pct, session_reset AS reset FROM usage_samples
        WHERE session_pct IS NOT NULL AND t <= ? ${cfg.view ? 'AND account = ?' : ''}
        ORDER BY t DESC LIMIT 1`,
    )
    .get(nowMs, ...(cfg.view ? [cfg.view] : []));
  if (!row) return null;
  const resetMs = row.reset ? parseResetText(row.reset, row.t, cfg.timezone) : null;
  const alive = resetMs != null ? resetMs > nowMs : nowMs - row.t < FIVE_HOURS;
  return alive ? { pct: row.pct, resetMs, t: row.t } : null;
}

// Há alguma resposta por API key (a visão apikey só aparece com ela).
export function hasKeyResponses(db) {
  return db.prepare('SELECT 1 AS x FROM responses WHERE account = ? LIMIT 1').get(APIKEY_VIEW) != null;
}

// Visões para o seletor: as contas (configuradas e desconhecidas da timeline) e a de API key, se houver resposta dela.
// A Todas vai na frente e só existe com duas ou mais visões para somar.
export function listViews(db, ctx, nowMs) {
  const hasKey = hasKeyResponses(db);
  const active = ctx.activeView();
  const views = ctx.views()
    .filter((id) => id !== APIKEY_VIEW || hasKey)
    .map((id) => {
      const v = ctx.viewCfg(id);
      return {
        id,
        label: ctx.labelOf(id),
        kind: v.viewKind,
        plan: v.viewKind === 'apikey' ? null : planAt(nowMs, v),
        active: id === active,
      };
    });
  if (views.length >= 2) {
    views.unshift({ id: ALL_VIEW, label: ctx.labelOf(ALL_VIEW), kind: 'all', plan: null, active: false });
  }
  return views;
}

export function month(db, cfg, ym, nowMs) {
  const ymObj = Temporal.PlainYearMonth.from(ym);
  const first = ymObj.toPlainDate({ day: 1 });
  const last = first.add({ months: 1 }).subtract({ days: 1 });
  // Toda linha vai de domingo a sábado, em qualquer conta, para os calendários se compararem. A semana de reset de
  // cada linha é a que começa nela: a do dia do reset (dayOfWeek 1 = segunda … 7 = domingo, que fica na coluna 0).
  const gridStart = first.subtract({ days: first.dayOfWeek % 7 });
  const gridEnd = last.add({ days: 6 - (last.dayOfWeek % 7) });
  const resetOffset = cfg.weekReset.weekday % 7;
  const gs = gridStart.toString();
  const ge = gridEnd.toString();
  const firstWeek = gridStart.add({ days: resetOffset }).toString();
  const lastWeek = gridEnd.subtract({ days: 6 - resetOffset }).toString();

  const today = dayKey(nowMs, cfg.timezone);
  const series = { ...pctSeries(db, cfg), rates: pctRates(db, cfg) };
  const { incs } = series;
  const parts = partsOf(db, cfg);
  const dayTotals = totalsBy(db, cfg, 'r.day', 'r.day BETWEEN ? AND ?', [gs, ge]);
  const ws = weekSql(cfg);
  const weekTotals = totalsBy(db, cfg, ws.bucket, ...ws.where(firstWeek, lastWeek));
  const cache = cacheByDay(db, gs, ge);
  const statUtc = statUtcByDay(db, gs, ge);

  const days = [];
  for (let d = gridStart; Temporal.PlainDate.compare(d, gridEnd) <= 0; d = d.add({ days: 1 })) {
    const date = d.toString();
    const inMonth = d.year === ymObj.year && d.month === ymObj.month;
    const { startMs, endMs } = dayRange(date, cfg.timezone);
    // Dia futuro: a marca do início do ciclo sim (diz onde o próximo começa), o % do crédito não.
    if (date > today) {
      days.push({
        date, inMonth, future: true,
        sub: 0, complete: 0, stat: 0, statCache: 0, usd: 0, incomplete: false, extraUsage: false,
        ...accountFields(db, cfg, parts, emptyTotals(cfg), { startMs, endMs, nowMs }),
        ...cycleStartFields(cfg, startMs, endMs),
      });
      continue;
    }
    const tot = dayTotals.get(date) ?? emptyTotals(cfg);
    const fig = dayFigures(cfg, tot, cache.get(date) ?? null, statUtc.get(date), ownsDay(cfg, date));
    days.push({
      date, inMonth, future: false, ...fig, extraUsage: hasExtraUsage(incs, startMs, endMs),
      ...accountFields(db, cfg, parts, tot, { startMs, endMs, nowMs, unknown: fig.sub === null }),
      ...creditFields(cfg, startMs, fig.usd),
      ...cycleStartFields(cfg, startMs, endMs),
    });
  }

  const weeks = [];
  for (let d = gridStart; Temporal.PlainDate.compare(d, gridEnd) <= 0; d = d.add({ days: 7 })) {
    const key = d.add({ days: resetOffset }).toString();
    const { startMs, endMs } = weekRange(key, cfg);
    const future = startMs > nowMs;
    const tot = (!future && weekTotals.get(key)) || emptyTotals(cfg);
    weeks.push({
      key, startMs, endMs,
      sub: tot.main.sub,
      complete: tot.main.complete,
      stat: tot.stat,
      usd: tot.main.usd,
      ...(future ? { pct: null, pctEst: null } : weekPct(db, cfg, series, startMs, endMs, nowMs, () => tot.main.sub)),
      ...planFields(startMs, endMs, cfg),
      extraUsage: !future && hasExtraUsage(incs, startMs, endMs),
      ...accountFields(db, cfg, parts, tot, { startMs, endMs, nowMs, weekly: true }),
      ...creditFields(cfg, startMs, tot.main.usd, future),
    });
  }
  return { days, weeks };
}

// Detalhe comum do dia e da semana: filter é o [where, params] do período; tot vazio para período futuro.
function periodDetail(db, cfg, [where, params], startMs, endMs, tot, incs) {
  const [cWhere, cParams] = scoped(cfg, where, params);
  const counts = db
    .prepare(`SELECT COUNT(DISTINCT r.session_id) AS sessions FROM responses r WHERE ${cWhere}`)
    .get(...cParams);
  // Uma linha por modelo: na Todas, o mesmo modelo vem de várias contas e da API key.
  const byModel = [...Map.groupBy(tot.rows, (r) => r.model)]
    .map(([model, rows]) => {
      const s = summarize(cfg, rows);
      return {
        model,
        sub: s.sub,
        // Peso do modelo nos Tokens de Assinatura; na visão API key ele não entra (a linha de API key tem peso 1).
        weight: cfg.viewKind === 'apikey' ? 1 : modelWeightFor(cfg, model),
        complete: s.complete,
        input: s.input,
        output: s.output,
        cacheRead: s.cacheRead,
        cacheCreation: s.cacheCreation,
        usd: costUSD(cfg, model, s),
      };
    })
    .sort((a, b) => b.sub - a.sub || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
  const m = tot.main;
  // O peso do cache é o de cada linha (o k na API key), para a tabela fechar com os Tokens de Assinatura.
  const cacheReadWeighted = tot.rows.reduce((s, r) => s + readWeight(cfg, r) * r.cacheRead, 0);
  return {
    sessions: counts.sessions,
    // Na API key e na Todas, main já tem as respostas de API key.
    responses: cfg.viewKind === 'apikey' || isAll(cfg) ? m.responses : m.responses + tot.key.responses,
    apiKey: { tokens: tot.key.complete, usd: tot.key.usd, responses: tot.key.responses },
    byModel,
    byType: {
      input: m.input,
      output: m.output,
      cacheCreation: m.cacheCreation,
      cacheRead: m.cacheRead,
      cacheReadWeighted,
      // O que o peso dos modelos acrescenta aos Tokens de Assinatura, além das quatro parcelas acima. Sem modelo com
      // peso, 0 (a linha de API key tem peso 1).
      modelExtra: tot.rows.reduce((s, r) => s + (modelWeight(cfg, r) - 1) * weightedTokens(r, readWeight(cfg, r)), 0),
    },
    extraUsage: hasExtraUsage(incs, startMs, endMs),
    pct: sumPct(incs, startMs, endMs),
    pctGap: pctGap(incs, startMs, endMs),
  };
}

export function day(db, cfg, date, nowMs = Date.now()) {
  const d = Temporal.PlainDate.from(date).toString();
  const { startMs, endMs } = dayRange(d, cfg.timezone);
  const filter = ['r.day = ?', [d]];
  const tot = totalsBy(db, cfg, 'r.day', ...filter).get(d) ?? emptyTotals(cfg);
  const fig = dayFigures(cfg, tot, cacheByDay(db, d, d).get(d) ?? null, statUtcByDay(db, d, d).get(d), ownsDay(cfg, d));
  const det = periodDetail(db, cfg, filter, startMs, endMs, tot, increments(db, cfg));
  return {
    date: d,
    ...fig,
    ...det,
    // Os planos do dia, como os da semana: o painel marca o % com o plano quando ele não é o atual da conta.
    ...planFields(startMs, endMs, cfg),
    // Dia futuro não tem estimativa: os tokens 0 dariam um ≈0% que ninguém mediu.
    pctEst: det.pct || startMs > nowMs ? null : pctEstimate(db, cfg, pctRates(db, cfg), startMs, endMs, fig.sub),
    ...accountFields(db, cfg, partsOf(db, cfg), tot, { startMs, endMs, nowMs, unknown: fig.sub === null }),
    ...creditFields(cfg, startMs, fig.usd, startMs > nowMs),
  };
}

// Detalhe de uma semana de reset (key = data do dia do reset; na Todas, o domingo), com os mesmos números da célula
// do calendário.
export function week(db, cfg, key, nowMs = Date.now()) {
  const { startMs, endMs } = weekRange(key, cfg);
  const future = startMs > nowMs;
  const ws = weekSql(cfg);
  const filter = ws.where(key, key);
  const tot = (!future && totalsBy(db, cfg, ws.bucket, ...filter).get(key)) || emptyTotals(cfg);
  const series = { ...pctSeries(db, cfg), rates: pctRates(db, cfg) };
  const det = periodDetail(db, cfg, filter, startMs, endMs, tot, series.incs);

  // Incompleta se algum dia dela é incompleto no calendário (dia futuro não conta).
  const first = Temporal.PlainDate.from(key);
  const last = first.add({ days: 6 }).toString();
  const cache = cacheByDay(db, key, last);
  const statUtc = statUtcByDay(db, key, last);
  const today = dayKey(nowMs, cfg.timezone);
  let incomplete = false;
  for (let d = first; !incomplete && d.toString() <= last; d = d.add({ days: 1 })) {
    const date = d.toString();
    incomplete = date <= today && dayIncomplete(cfg, cache.get(date) ?? null, statUtc.get(date), ownsDay(cfg, date));
  }

  return {
    key, startMs, endMs,
    sub: tot.main.sub,
    complete: tot.main.complete,
    stat: tot.stat,
    usd: tot.main.usd,
    ...det,
    extraUsage: !future && det.extraUsage,
    ...(future ? { pct: null, pctEst: null } : weekPct(db, cfg, series, startMs, endMs, nowMs, () => tot.main.sub)),
    incomplete,
    ...planFields(startMs, endMs, cfg),
    ...accountFields(db, cfg, partsOf(db, cfg), tot, { startMs, endMs, nowMs, weekly: true }),
    ...creditFields(cfg, startMs, tot.main.usd, future),
  };
}

// ---------- linha do tempo: % acumulado (dia) e média por semana (mês) ----------

// Pontos da linha do % acumulado num dia: um por (semana de reset, plano) que o dia toca, em ordem. O dia do reset e o
// da troca de plano têm dois, o fim do trecho anterior e o começo do novo, na mesma coluna. seg identifica a linha
// (semana|plano). Com leitura do plano no trecho, o valor é o oficial; sem leitura, o oficial da última leitura mais o
// estimado pelos tokens desde ela (est). Semana sem cobertura do % parte de 0 e é toda estimada. Sem taxa para estimar
// tokens que existem, o ponto fica de fora e a linha se interrompe.
function cumPoints(db, cfg, incs, rates, startMs, endMs) {
  const out = [];
  const weeks = [...new Set([weekKey(startMs, cfg), weekKey(endMs - 1, cfg)])];
  for (const wk of weeks) {
    const w = weekRange(wk, cfg);
    const a = Math.max(startMs, w.startMs);
    const b = Math.min(endMs, w.endMs);
    for (const p of cfg.plans) {
      const pa = Math.max(a, p.fromMs);
      const pb = Math.min(b, p.toMs);
      if (pa >= pb) continue;
      const seg = `${wk}|${p.name}`;
      const c = weekCumPct(incs, w.startMs, pb, p.name);
      if (c?.lastT != null && c.lastT >= pa) {
        out.push({ seg, plan: p.name, value: c.value, est: false });
        continue;
      }
      const sub = subBetween(db, cfg, c?.lastT ?? Math.max(w.startMs, p.fromMs), pb);
      const add = sub === 0 ? 0 : estimatePct({ [p.name]: sub }, rates)?.byPlan[p.name];
      if (add == null) continue;
      out.push({ seg, plan: p.name, value: (c?.value ?? 0) + add, est: !c || add > 0 });
    }
  }
  return out;
}

const WEEK_MS = 7 * 86_400_000;

// Mês: somar o % das semanas não diz nada (outubro daria 250%). Cada plano vira a média por semana do tempo que ele
// ficou vigente no mês (até agora, no mês em curso); menos de uma semana conta como uma, para um trecho curto não
// virar um número enorme.
function perWeek(pct, cfg, startMs, endMs, nowMs) {
  if (!pct) return pct;
  const weeksOf = (name) => {
    const ms = cfg.plans
      .filter((p) => p.name === name)
      .reduce((acc, p) => acc + Math.max(0, Math.min(endMs, nowMs, p.toMs) - Math.max(startMs, p.fromMs)), 0);
    return Math.max(1, ms / WEEK_MS);
  };
  return { ...pct, byPlan: Object.fromEntries(Object.entries(pct.byPlan).map(([n, v]) => [n, v / weeksOf(n)])) };
}

// Início do range 'all': o primeiro dado, resposta ou dia do stats-cache (tomado como dia local).
function firstDataMs(db, cfg) {
  const [where, params] = scoped(cfg, '1', []);
  const r = db.prepare(`SELECT MIN(r.ts) AS t FROM responses r WHERE ${where}`).get(...params).t;
  const c = db.prepare('SELECT MIN(day_utc) AS d FROM stats_cache_days').get().d;
  const cands = [];
  if (r != null) cands.push(r);
  if (c != null && ownsDay(cfg, c)) cands.push(dayRange(c, cfg.timezone).startMs);
  return cands.length ? Math.min(...cands) : null;
}

export function timeline(db, cfg, { gran, range }, nowMs) {
  if (!Object.hasOwn(GRAN, gran)) throw new RangeError(`granularidade inválida: ${gran}`);
  if (!Object.hasOwn(RANGE_MONTHS, range)) throw new RangeError(`período inválido: ${range}`);
  // Na visão API com a conta api, o "mês" é o ciclo de crédito, e cada ponto dele traz o % do crédito.
  const cycles = gran === 'month' && hasApiAccount(cfg);
  const g = cycles ? CYCLE : GRAN[gran];

  let fromMs;
  if (range === 'all') {
    fromMs = firstDataMs(db, cfg);
  } else {
    fromMs = Temporal.Instant.fromEpochMilliseconds(nowMs)
      .toZonedDateTimeISO(cfg.timezone)
      .subtract({ months: RANGE_MONTHS[range] }).epochMilliseconds;
  }
  const lastKey = g.keyOf(nowMs, cfg);
  const keys = [];
  if (fromMs != null) {
    for (let k = g.keyOf(fromMs, cfg); k <= lastKey; k = g.next(k)) keys.push(k);
  }
  const parts = partsOf(db, cfg);
  const out = { points: [], planChanges: parts ? allPlanChanges(parts) : planChanges(cfg) };
  if (!keys.length) return out;

  const sql = g.sql(cfg, keys);
  const totals = totalsBy(db, cfg, sql.bucket, ...sql.where(keys[0], lastKey));
  // Na granularidade de dia vale a regra do calendário (dayFigures): dia incompleto sem resposta é desconhecido.
  const daily = gran === 'day'
    ? { cache: cacheByDay(db, keys[0], lastKey), statUtc: statUtcByDay(db, keys[0], lastKey) }
    : null;
  const series = { ...pctSeries(db, cfg), rates: pctRates(db, cfg) };
  const { incs, rates } = series;
  const monthly = gran === 'month';
  const weekly = gran === 'week';

  for (const key of keys) {
    const { startMs, endMs } = g.range(key, cfg);
    const tot = totals.get(key) ?? emptyTotals(cfg);
    const fig = daily
      ? dayFigures(cfg, tot, daily.cache.get(key) ?? null, daily.statUtc.get(key), ownsDay(cfg, key))
      : { sub: tot.main.sub, complete: tot.main.complete, stat: tot.stat, usd: tot.main.usd };
    const periodPct = () => {
      const pct = sumPct(incs, startMs, endMs);
      const pctEst = pct ? null : pctEstimate(db, cfg, rates, startMs, endMs, fig.sub);
      const avg = (v) => (monthly ? perWeek(v, cfg, startMs, endMs, nowMs) : v);
      return { pct: avg(pct), pctEst: avg(pctEst) };
    };
    out.points.push({
      key,
      label: g.label(key, cfg),
      startMs,
      endMs,
      sub: fig.sub,
      complete: fig.complete,
      stat: fig.stat,
      usd: fig.usd,
      ...(weekly ? weekPct(db, cfg, series, startMs, endMs, nowMs, () => fig.sub) : periodPct()),
      pctGap: pctGap(incs, startMs, endMs),
      ...planFields(startMs, endMs, cfg),
      extraUsage: hasExtraUsage(incs, startMs, endMs),
      // Sem cum na Todas (noPct): o acumulado só tem sentido dentro do reset de cada conta.
      ...(gran === 'day' && !noPct(cfg) ? { cum: cumPoints(db, cfg, incs, rates, startMs, endMs) } : {}),
      ...accountFields(db, cfg, parts, tot, { startMs, endMs, nowMs, monthly, weekly, unknown: fig.sub === null }),
      ...(cycles ? creditFields(cfg, startMs, fig.usd) : {}),
    });
  }
  return out;
}

// Trocas de plano da Todas: as de cada conta, com o rótulo dela para o marcador dizer de quem é, em ordem de t.
function allPlanChanges(parts) {
  return parts
    .filter((p) => p.kind === 'account')
    .flatMap((p) => planChanges(p.cfg).map((c) => ({ ...c, account: p.label })))
    .sort((a, b) => a.t - b.t);
}
