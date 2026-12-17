import fs from 'node:fs';
import path from 'node:path';

// Raiz do projeto a partir deste arquivo, nunca do cwd (o PM2 pode rodar de outro diretório).
export const PROJECT_ROOT = path.dirname(import.meta.dirname);

const toMs = (iso, open) => (iso == null ? open : Date.parse(iso));

// Maior atraso aceito por setTimeout/setInterval; acima disso o Node troca por 1 ms.
const MAX_TIMER_MS = 2 ** 31 - 1;

// Erros de config no boot, citando a chave, em vez de NaN silencioso nas contas.
function validate(cfg, name) {
  const fail = (key, why) => {
    throw new Error(`${name}: ${key} ${why}`);
  };
  const show = (v) => JSON.stringify(v) ?? String(v);
  const finite = (key, v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) fail(key, `precisa ser um número finito (veio ${show(v)})`);
  };
  const positiveMs = (key, v, unitMs) => {
    finite(key, v);
    if (v <= 0) fail(key, `precisa ser maior que 0 (veio ${show(v)})`);
    if (v * unitMs > MAX_TIMER_MS) fail(key, `passa do limite dos timers do Node (${MAX_TIMER_MS} ms)`);
  };

  try {
    if (typeof cfg.timezone !== 'string') throw new TypeError();
    Temporal.Now.instant().toZonedDateTimeISO(cfg.timezone);
  } catch {
    fail('timezone', `não é um fuso IANA válido (veio ${show(cfg.timezone)})`);
  }

  validateWeekReset(cfg.weekReset, 'weekReset', name);

  finite('cacheReadWeight', cfg.cacheReadWeight);
  const weights = cfg.modelWeights ?? {};
  if (typeof weights !== 'object' || Array.isArray(weights)) fail('modelWeights', `precisa ser um objeto modelo → peso (veio ${show(weights)})`);
  for (const [model, v] of Object.entries(weights)) {
    finite(`modelWeights.${model}`, v);
    if (v <= 0) fail(`modelWeights.${model}`, `precisa ser maior que 0 (veio ${show(v)})`);
  }
  finite('pct.minDropToRebase', cfg.pct?.minDropToRebase);
  const est = cfg.pct?.estimate ?? {};
  finite('pct.estimate.minRise', est.minRise);
  if (est.minRise <= 0) fail('pct.estimate.minRise', `precisa ser maior que 0 (veio ${show(est.minRise)})`);
  if (!Number.isInteger(est.minWindows) || est.minWindows < 1) {
    fail('pct.estimate.minWindows', `precisa ser um inteiro maior que 0 (veio ${show(est.minWindows)})`);
  }
  positiveMs('probe.timeoutMs', cfg.probe?.timeoutMs, 1);
  const iv = cfg.intervals ?? {};
  const minuteKeys = new Set(['importMinutes', 'probeMinutes', ...Object.keys(iv).filter((k) => k.endsWith('Minutes'))]);
  for (const k of minuteKeys) positiveMs(`intervals.${k}`, iv[k], 60_000);

  validatePlans(cfg.plans, 'plans', name);
}

const showValue = (v) => JSON.stringify(v) ?? String(v);

// weekReset: { weekday: 1..7 (segunda..domingo), time: 'HH:MM' }. key é o prefixo citado no erro.
export function validateWeekReset(wr, key, name) {
  const fail = (k, why) => {
    throw new Error(`${name}: ${k} ${why}`);
  };
  const w = wr ?? {};
  if (!Number.isInteger(w.weekday) || w.weekday < 1 || w.weekday > 7) {
    fail(`${key}.weekday`, `precisa ser um inteiro de 1 (segunda) a 7 (domingo) (veio ${showValue(w.weekday)})`);
  }
  if (typeof w.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(w.time)) {
    fail(`${key}.time`, `precisa estar no formato HH:MM (veio ${showValue(w.time)})`);
  }
}

// Planos já normalizados (normalizePlans): datas válidas, from < to e sem sobreposição.
export function validatePlans(plans, key, name) {
  const fail = (k, why) => {
    throw new Error(`${name}: ${k} ${why}`);
  };
  plans.forEach((p, i) => {
    if (Number.isNaN(p.fromMs)) fail(`${key}[${i}].from`, `não é uma data válida (veio ${showValue(p.from)})`);
    if (Number.isNaN(p.toMs)) fail(`${key}[${i}].to`, `não é uma data válida (veio ${showValue(p.to)})`);
    if (p.fromMs >= p.toMs) fail(`${key}[${i}]`, `tem from (${showValue(p.from)}) igual ou depois de to (${showValue(p.to)})`);
  });
  for (let i = 0; i < plans.length; i++) {
    for (let j = i + 1; j < plans.length; j++) {
      const a = plans[i];
      const b = plans[j];
      if (a.fromMs < b.toMs && b.fromMs < a.toMs) fail(`${key}[${i}] e ${key}[${j}]`, 'se sobrepõem no tempo');
    }
  }
}

// from/to (ISO ou null = aberto) viram fromMs/toMs; pctContinues vira boolean.
export function normalizePlans(plans) {
  return (plans ?? []).map((p) => ({
    ...p,
    fromMs: toMs(p.from, -Infinity),
    toMs: toMs(p.to, Infinity),
    pctContinues: p.pctContinues === true,
  }));
}

// cycle: { day: 1..28, time: 'HH:MM', timezone? IANA }. Dia 29 a 31 fica de fora: não se sabe o que o Console faz.
export function validateCycle(cycle, key, name) {
  const fail = (k, why) => {
    throw new Error(`${name}: ${k} ${why}`);
  };
  const c = cycle ?? {};
  if (!Number.isInteger(c.day) || c.day < 1 || c.day > 28) {
    fail(`${key}.day`, `precisa ser um inteiro de 1 a 28 (veio ${showValue(c.day)})`);
  }
  if (typeof c.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(c.time)) {
    fail(`${key}.time`, `precisa estar no formato HH:MM (veio ${showValue(c.time)})`);
  }
  if (c.timezone !== undefined) {
    try {
      if (typeof c.timezone !== 'string') throw new TypeError();
      Temporal.Now.instant().toZonedDateTimeISO(c.timezone);
    } catch {
      fail(`${key}.timezone`, `não é um fuso IANA válido (veio ${showValue(c.timezone)})`);
    }
  }
}

// Créditos já normalizados (normalizeCredits): lista não vazia, usd > 0, datas válidas, from < to e sem sobreposição.
export function validateCredits(credits, key, name) {
  const fail = (k, why) => {
    throw new Error(`${name}: ${k} ${why}`);
  };
  if (!Array.isArray(credits) || credits.length === 0) {
    fail(key, `precisa ser uma lista com ao menos um período (veio ${showValue(credits)})`);
  }
  credits.forEach((c, i) => {
    if (typeof c.usd !== 'number' || !Number.isFinite(c.usd) || c.usd <= 0) {
      fail(`${key}[${i}].usd`, `precisa ser um número maior que 0 (veio ${showValue(c.usd)})`);
    }
    if (Number.isNaN(c.fromMs)) fail(`${key}[${i}].from`, `não é uma data válida (veio ${showValue(c.from)})`);
    if (Number.isNaN(c.toMs)) fail(`${key}[${i}].to`, `não é uma data válida (veio ${showValue(c.to)})`);
    if (c.fromMs >= c.toMs) fail(`${key}[${i}]`, `tem from (${showValue(c.from)}) igual ou depois de to (${showValue(c.to)})`);
  });
  for (let i = 0; i < credits.length; i++) {
    for (let j = i + 1; j < credits.length; j++) {
      const a = credits[i];
      const b = credits[j];
      if (a.fromMs < b.toMs && b.fromMs < a.toMs) fail(`${key}[${i}] e ${key}[${j}]`, 'se sobrepõem no tempo');
    }
  }
}

// from/to (ISO ou null = aberto) viram fromMs/toMs. Não-lista passa intacta, para validateCredits recusar.
export function normalizeCredits(credits) {
  if (!Array.isArray(credits)) return credits;
  return credits.map((c) => ({ ...c, fromMs: toMs(c.from, -Infinity), toMs: toMs(c.to, Infinity) }));
}

export function loadConfig(file = path.join(PROJECT_ROOT, 'config.json')) {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.plans = normalizePlans(cfg.plans);
  validate(cfg, path.basename(file));
  return cfg;
}

// Entrada de uma tabela por modelo: o id exato e, depois, o id sem o sufixo de data (-AAAAMMDD).
const byModel = (table, model) => table?.[model] ?? table?.[String(model).replace(/-\d{8}$/, '')];

// Peso do modelo no limite da assinatura (modelWeights): quantas vezes um token dele gasta do limite em relação a um
// token de modelo sem peso. Modelo fora da tabela vale 1.
export const modelWeightFor = (cfg, model) => byModel(cfg.modelWeights, model) ?? 1;

// Preço em US$/MTok, pelo id do modelo.
export function priceFor(cfg, model) {
  const p = byModel(cfg.prices, model);
  if (!p) return null;
  return {
    input: p.input,
    output: p.output,
    cacheRead: p.cacheRead,
    cacheWrite5m: p.cacheWrite5m ?? 1.25 * p.input,
    cacheWrite1h: p.cacheWrite1h ?? 2 * p.input,
  };
}
