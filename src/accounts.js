// Contas claude.ai definidas em accounts.json (fora do git): identidade, reset semanal e planos de cada uma.
import fs from 'node:fs';
import path from 'node:path';
import { normalizePlans, validatePlans, validateWeekReset, normalizeCredits, validateCredits, validateCycle } from './config.js';

// Ids que o sistema usa por conta própria: respostas por API key e as contas desconhecidas.
export const APIKEY_VIEW = 'apikey';
// Visão que soma todas as contas e a API key; também não pode ser id de conta.
export const ALL_VIEW = 'todas';
export const UNKNOWN_PREFIX = 'conta-';

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : null);

// Lê o accounts.json e devolve { name, fail, entries: [{ a, i, key, type }] }; null se o arquivo não existe.
// type: 'subscription' (ausente) ou 'api'; qualquer outro valor é erro.
function readEntries(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const name = path.basename(file);
  const fail = (key, why) => {
    throw new Error(`${name}: ${key} ${why}`);
  };
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${name}: JSON inválido (${err.message})`);
  }
  if (!Array.isArray(data?.accounts)) fail('accounts', 'precisa ser uma lista');
  let apiAt = -1;
  const entries = data.accounts.map((a, i) => {
    const key = `accounts[${i}]`;
    const type = a?.type ?? 'subscription';
    if (type !== 'subscription' && type !== 'api') {
      fail(`${key}.type`, `precisa ser "subscription" ou "api" (veio ${JSON.stringify(a?.type)})`);
    }
    if (type === 'api') {
      if (apiAt >= 0) fail(`${key}.type`, `"api" repetido (já em accounts[${apiAt}])`);
      apiAt = i;
    }
    return { a, key, type };
  });
  return { name, fail, entries };
}

// Só as contas de assinatura; a entrada do tipo api sai por loadApiAccount.
export function loadAccounts(file) {
  const read = readEntries(file);
  if (!read) return [];
  const { name, fail, entries } = read;
  const seen = new Set();
  return entries.filter((e) => e.type === 'subscription').map(({ a, key }) => {
    if (typeof a?.id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(a.id)) {
      fail(`${key}.id`, `precisa ser um nome simples (letras, números, - e _) (veio ${JSON.stringify(a?.id)})`);
    }
    if (a.id === APIKEY_VIEW || a.id === ALL_VIEW || a.id.startsWith(UNKNOWN_PREFIX)) {
      fail(`${key}.id`, `"${a.id}" é reservado`);
    }
    if (seen.has(a.id)) fail(`${key}.id`, `"${a.id}" repetido`);
    seen.add(a.id);
    const match = a.match ?? {};
    if (!match.email && !match.accountUuid) fail(`${key}.match`, 'precisa de email ou accountUuid');
    validateWeekReset(a.weekReset, `${key}.weekReset`, name);
    const plans = normalizePlans(a.plans);
    validatePlans(plans, `${key}.plans`, name);
    return {
      id: a.id,
      label: typeof a.label === 'string' && a.label ? a.label : a.id,
      match: { email: lower(match.email), orgUuid: match.orgUuid ?? null, accountUuid: match.accountUuid ?? null },
      weekReset: { weekday: a.weekReset.weekday, time: a.weekReset.time },
      plans,
    };
  });
}

// A conta de API (créditos pré-pagos e ciclo de cobrança), ou null se o accounts.json não tem entrada "api".
// timezone fica null quando ausente: quem monta o contexto preenche com o fuso do config.json.
export function loadApiAccount(file) {
  const read = readEntries(file);
  const hit = read?.entries.find((e) => e.type === 'api');
  if (!hit) return null;
  const { a, key } = hit;
  validateCycle(a.cycle, `${key}.cycle`, read.name);
  const credits = normalizeCredits(a.credits);
  validateCredits(credits, `${key}.credits`, read.name);
  return {
    label: typeof a.label === 'string' && a.label ? a.label : 'API key',
    cycle: { day: a.cycle.day, time: a.cycle.time, timezone: a.cycle.timezone ?? null },
    credits,
  };
}

// who: { email, accountUuid, orgUuid } (qualquer um pode faltar). Casa por accountUuid, e-mail e org, nessa ordem.
// Conta fora do accounts.json, mas com accountUuid, ganha um id derivado estável: conta-<8 primeiros do uuid>.
export function accountIdFor(accounts, who) {
  if (!who) return null;
  const email = lower(who.email);
  const hit = (who.accountUuid && accounts.find((a) => a.match.accountUuid === who.accountUuid))
    || (email && accounts.find((a) => a.match.email === email))
    || (who.orgUuid && accounts.find((a) => a.match.orgUuid === who.orgUuid));
  if (hit) return hit.id;
  // Fora do accounts.json: id derivado estável. Vem da parte local do e-mail, porque o log do claude-swap só traz
  // e-mail e a mesma conta precisa ter um id só; sem e-mail, dos 8 primeiros caracteres do accountUuid.
  if (email) return UNKNOWN_PREFIX + email.split('@')[0].replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (who.accountUuid) return UNKNOWN_PREFIX + String(who.accountUuid).slice(0, 8);
  return null;
}
