// Faixa "Semana atual" do topo e as notas do rodapé sobre o % (início das leituras e calibração do estimado).
import { h, clear, fill } from './dom.js';
import {
  formatTokens, formatUSD, formatCreditPct, formatPct, formatDelta, formatEdge, formatWhen, pctSinceText, pctRateRows, sessionText,
} from './format.js';
import { meter, elapsedFraction } from './meter.js';
import { TOKEN_NAMES, otherMetric, tokenLabel } from './tokens.js';

const isKey = (s) => s?.view?.kind === 'apikey';

// Nome da métrica de tokens da API key: os Tokens de Assinatura dela levam o aviso de que não há assinatura.
const keyName = (m) => tokenLabel(m, 'apikey');
// Par chave/valor da outra métrica de tokens, a que a chave não escolheu, com o aviso da visão (kind) quando há.
const otherPair = (obj, m, kind = 'account') => [tokenLabel(otherMetric(m), kind), formatTokens(obj[otherMetric(m)])];

// Nota do rodapé com o início do %. A visão API key não tem %.
export function renderPctSince(el, s) {
  if (!el) return;
  el.textContent = isKey(s) ? '' : pctSinceText(s?.pctSince);
}

// Tabela "quanto vale 1% em cada plano" do rodapé (pctRates de /api/summary). Some na visão API key.
export function renderPctRates(el, s) {
  if (!el) return;
  el.hidden = isKey(s);
  if (el.hidden) {
    clear(el);
    return;
  }
  const rows = pctRateRows(s?.pctRates);
  const th = (label, n) => h('th', { scope: 'col', class: n ? 'n' : null }, label);
  fill(
    el,
    h('h3', {}, 'Quanto vale 1% em cada plano'),
    rows.length
      ? [
        h('p', {}, 'Onde falta leitura, o % com ≈ é estimado pelos Tokens de Assinatura.'),
        h(
          'div',
          { class: 'table-wrap compact' },
          h(
            'table',
            { class: 'dt' },
            h('thead', {}, h('tr', {}, th('Plano'), th('1% ≈', true), th('Janelas', true), th('Erro médio', true))),
            h('tbody', {}, rows.map((r) => h(
              'tr',
              {},
              h('td', {}, r.plan),
              h('td', { class: 'n' }, r.perPct),
              h('td', { class: 'n' }, r.windows),
              h('td', { class: 'n' }, r.err),
            ))),
          ),
        ),
      ]
      : h('p', {}, 'Ainda não há leituras bastantes para estimar o % onde ele falta.'),
  );
}

// Pares chave/valor ([rótulo, valor] ou null, que é pulado).
function kv(...pairs) {
  return h('dl', { class: 'kv' }, pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

// Número secundário da faixa: número grande, rótulo e os detalhes em pares.
function stat(num, label, ...pairs) {
  return h(
    'div',
    { class: 'week-stat' },
    h('div', { class: 'stat-num num' }, num),
    h('div', { class: 'stat-label' }, label),
    pairs.length ? kv(...pairs) : null,
  );
}

function weekHead(s, plan) {
  const range = `${formatEdge(s.week.startMs)} → ${formatEdge(s.week.endMs)}`;
  return h(
    'div',
    { class: 'week-head' },
    h('h2', {}, 'Semana atual'),
    h('span', { class: 'week-range' }, plan ? `${range} · ${plan}` : range),
  );
}

// Comparação com a semana passada no mesmo ponto, na métrica de tokens escolhida (m).
const vsLastWeek = (s, m) => stat(
  formatDelta(s[m], s.prevSamePoint?.[m]),
  'vs semana passada, no mesmo ponto',
  ['semana passada até aqui', formatTokens(s.prevSamePoint?.[m])],
);

// Pílula de quem já gastou todo o crédito do ciclo.
const spentPill = () => h('span', { class: 'pill out' }, 'esgotado');

// Topo da API com ciclo (s.cycle): o gasto do ciclo de cobrança contra o crédito, no lugar da semana. Ciclo sem crédito
// vigente mostra só o gasto, sem % nem medidor.
function renderApiCycleHeader(el, s, nowMs, m) {
  const c = s.cycle;
  const hasCredit = c.credit != null;
  const spent = hasCredit && c.pct != null && c.pct >= 100;
  const elapsed = elapsedFraction(c.startMs, c.endMs, nowMs);
  const range = `${formatEdge(c.startMs)} → ${formatEdge(c.endMs)}`;
  const hero = h(
    'div',
    { class: 'week-hero' },
    h(
      'div',
      { class: 'hero-read' },
      h('span', { class: 'hero-num num' }, formatUSD(c.usd)),
      h('span', { class: 'hero-unit' }, hasCredit ? `de ${formatUSD(c.credit)}` : 'sem crédito vigente'),
      spent ? spentPill() : null,
    ),
    hasCredit
      ? [
        h(
          'div',
          { class: 'cycle-meter' },
          meter({ value: c.pct, now: elapsed, label: 'Crédito de API usado' }),
          h('span', { class: 'cycle-pct num' }, formatCreditPct(c.pct)),
        ),
        h(
          'div',
          { class: 'week-line', title: 'o traço no medidor marca quanto do ciclo já passou' },
          `${Math.round(elapsed * 100).toLocaleString('pt-BR')}% do ciclo já passou · renova ${formatEdge(c.endMs)}`,
        ),
        spent && c.usd > c.credit
          ? h('div', { class: 'week-line dim' }, `${formatUSD(c.usd - c.credit)} além do crédito`)
          : null,
      ]
      : null,
  );
  fill(
    el,
    h(
      'div',
      { class: 'week-head' },
      h('h2', {}, 'Ciclo atual'),
      h('span', { class: 'week-range' }, hasCredit ? `${range} · crédito ${formatUSD(c.credit)}` : range),
    ),
    h(
      'div',
      { class: 'week-body' },
      hero,
      stat(formatTokens(c[m]), keyName(m), otherPair(c, m, 'apikey'), ['estatístico', formatTokens(c.stat)]),
      stat(
        formatDelta(c.usd, c.prevUsd),
        'vs ciclo passado, no mesmo ponto',
        ['ciclo passado até aqui', formatUSD(c.prevUsd)],
      ),
    ),
  );
}

// Visão API key: tokens e US$ cobrados, sem % nem medidor (não há limite semanal).
function renderApiKeyHeader(el, s, nowMs, m) {
  if (s.cycle) {
    renderApiCycleHeader(el, s, nowMs, m);
    return;
  }
  fill(
    el,
    weekHead(s, null),
    h(
      'div',
      { class: 'week-body' },
      h(
        'div',
        { class: 'week-hero' },
        h(
          'div',
          { class: 'hero-read' },
          h('span', { class: 'hero-num num' }, formatTokens(s[m])),
          h('span', { class: 'hero-unit' }, keyName(m)),
        ),
        kv(otherPair(s, m, 'apikey'), ['estatístico', formatTokens(s.stat)]),
      ),
      vsLastWeek(s, m),
      stat(formatUSD(s.usd), 'preço da API (cobrado)'),
    ),
  );
}

// Uma conta na faixa da Todas: a semana dela (% da última leitura, medidor com o "agora" dela, hora do reset),
// a sessão de 5h e a pílula de uso extra. O % é a posição no limite da própria conta; nunca se soma entre contas.
function accountRow(a, nowMs) {
  const last = a.pct?.last;
  const elapsed = elapsedFraction(a.week.startMs, a.week.endMs, nowMs);
  return h(
    'div',
    { class: 'week-acct' },
    h('div', { class: 'acct-name' }, a.plan ? `${a.label} · ${a.plan}` : a.label),
    h('span', { class: 'acct-pct num' }, last ? `${Math.round(last.value).toLocaleString('pt-BR')}%` : '—'),
    meter({ value: last?.value ?? null, now: elapsed, label: `Limite semanal usado (${a.plan ? `${a.label}, plano ${a.plan}` : a.label})` }),
    h('span', { class: 'acct-reset' }, `zera ${formatEdge(a.week.endMs)}`),
    a.session
      ? h(
        'div',
        { class: 'week-session' },
        h('span', { class: 'sess-label' }, 'sessão de 5h'),
        meter({ value: a.session.pct, size: 'thin', label: `Sessão de 5h usada (${a.label})` }),
        h('span', { class: 'sess-val' }, sessionText(a.session)),
      )
      : null,
    a.extraUsage ? h('div', { class: 'week-flags' }, h('span', { class: 'pill xu' }, 'uso extra nesta semana')) : null,
  );
}

// A conta da API na Todas (s.api), no formato de uma conta: % do crédito, medidor com o traço do ciclo e a renovação.
function apiRow(a, nowMs) {
  const spent = a.pct != null && a.pct >= 100;
  return h(
    'div',
    { class: 'week-acct' },
    h('div', { class: 'acct-name' }, a.label),
    h('span', { class: 'acct-pct num' }, formatCreditPct(a.pct)),
    meter({ value: a.pct, now: elapsedFraction(a.startMs, a.endMs, nowMs), label: `Crédito de API usado (${a.label})` }),
    h('span', { class: 'acct-reset' }, `renova ${formatEdge(a.endMs)}`),
    h(
      'div',
      { class: 'week-session' },
      h('span', { class: 'sess-val' }, `${formatUSD(a.usd)} de ${formatUSD(a.credit)}`),
      spent ? spentPill() : null,
    ),
  );
}

// Visão Todas: uma linha por conta com plano, cada uma na própria semana; à direita, os números somados da semana
// de domingo a sábado (API key incluída).
function renderAllHeader(el, s, nowMs, m) {
  const accounts = s.accounts ?? [];
  fill(
    el,
    weekHead(s, null),
    h(
      'div',
      { class: 'week-body' },
      h(
        'div',
        { class: 'week-hero week-accts' },
        accounts.length
          ? accounts.map((a) => accountRow(a, nowMs))
          : s.api ? null : h('div', { class: 'week-line dim' }, 'Nenhuma conta com plano em vigor.'),
        s.api ? apiRow(s.api, nowMs) : null,
      ),
      stat(
        formatTokens(s[m]),
        h('span', {}, tokenLabel(m, 'all'), ', todas as contas'),
        otherPair(s, m, 'all'),
        ['estatístico', formatTokens(s.stat)],
      ),
      vsLastWeek(s, m),
      stat(formatUSD(s.usd), 'a preço de API; inclui o cobrado da API key'),
    ),
  );
}

// tokens: a métrica da chave do topo, 'sub' (Tokens de Assinatura) ou 'complete' (Tokens Totais).
export function renderHeader(el, s, { tokens = 'sub', nowMs = Date.now() } = {}) {
  const m = tokens;
  el.classList.toggle('apikey', isKey(s));
  if (isKey(s)) {
    renderApiKeyHeader(el, s, nowMs, m);
    return;
  }
  if (s.view?.kind === 'all') {
    renderAllHeader(el, s, nowMs, m);
    return;
  }
  const last = s.pct?.last;
  const plans = s.week.plans ?? [];
  const elapsed = elapsedFraction(s.week.startMs, s.week.endMs, nowMs);

  const hero = h(
    'div',
    { class: 'week-hero' },
    h(
      'div',
      { class: 'hero-read' },
      h('span', { class: 'hero-num num' }, last ? `${Math.round(last.value).toLocaleString('pt-BR')}%` : '—'),
      h('span', { class: 'hero-unit' }, 'do limite semanal'),
    ),
    // Sem leitura na semana fica só a trilha com o traço do "agora": preenchimento zero leria como 0%.
    meter({ value: last?.value ?? null, now: elapsed, label: 'Limite semanal usado' }),
    h(
      'div',
      { class: 'week-line', title: 'o traço no medidor marca quanto da semana já passou' },
      `${Math.round(elapsed * 100).toLocaleString('pt-BR')}% da semana já passou`,
    ),
    h(
      'div',
      { class: 'week-line dim' },
      `soma da semana ${formatPct(s.pct?.sum, s.planOrder)} · `,
      last ? `última leitura ${formatWhen(last.t, nowMs)}` : 'sem leitura nesta semana',
    ),
    s.session
      ? h(
        'div',
        { class: 'week-session' },
        h('span', { class: 'sess-label' }, 'sessão de 5h'),
        meter({ value: s.session.pct, size: 'thin', label: 'Sessão de 5h usada' }),
        h('span', { class: 'sess-val' }, sessionText(s.session)),
      )
      : null,
    s.extraUsage ? h('div', { class: 'week-flags' }, h('span', { class: 'pill xu' }, 'uso extra nesta semana')) : null,
  );

  fill(
    el,
    weekHead(s, plans.length ? `plano ${plans.join(' → ')}` : null),
    h(
      'div',
      { class: 'week-body' },
      hero,
      stat(formatTokens(s[m]), TOKEN_NAMES[m], otherPair(s, m), ['estatístico', formatTokens(s.stat)]),
      vsLastWeek(s, m),
      stat(formatUSD(s.usd), 'a preço de API, só referência'),
    ),
  );
}
