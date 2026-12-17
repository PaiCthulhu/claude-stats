// Painel lateral do dia ou da semana. Clicar num dia busca /api/day, numa semana /api/week; Esc ou × fecha.
import { h, fill } from './dom.js';
import { getDay, getWeek } from './api.js';
import {
  formatTokens, formatUSD, periodPct, formatDayLabel, weekTitle, weekSpanText, modelName, estTitle, accountPctRows,
  ALL_PCT_TITLE, ALL_WEEK_PCT_TITLE, cycleText, TOKENS_ALL_TITLE, formatCreditPct, partsWith, extraUsageText,
} from './format.js';
import { TOKEN_NAMES, otherMetric, KEY_SUB_TITLE, tokenLabel } from './tokens.js';

const weight = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 });

// Modelos com peso no limite da assinatura (modelWeights), como 'Fable 5.2 × 3,5'.
const weighted = (models) => models.filter((m) => m.weight !== 1);
const weightText = (m) => `${modelName(m.model)} × ${weight(m.weight)}`;

// Por modelo, na métrica de tokens escolhida (k): o peso do modelo só aparece nos Tokens de Assinatura, que são os que
// ele multiplica.
function modelTable(models, k) {
  if (!models.length) return h('p', { class: 'panel-note' }, 'sem respostas');
  const rows = [...models].sort((a, b) => b[k] - a[k]);
  const top = Math.max(...rows.map((m) => m[k]), 1);
  return h(
    'table',
    {},
    rows.map((m) =>
      h(
        'tr',
        {},
        k === 'sub' && m.weight !== 1
          ? h('td', { title: `${m.model}: cada token vale ${weight(m.weight)} no limite da assinatura` }, weightText(m))
          : h('td', { title: m.model }, modelName(m.model)),
        h('td', { class: 'n' }, formatTokens(m[k])),
        h('td', { class: 'bar-cell' }, h('div', { class: 'mbar', style: `width:${Math.max(1, (m[k] / top) * 100).toFixed(1)}%` })),
      ),
    ),
  );
}

// Por tipo de token. Nos Tokens Totais as quatro parcelas entram brutas; nos de Assinatura, a leitura de cache sai
// com o peso dela e o peso dos modelos fecha a conta.
function typeTable(t, models, k) {
  if (k === 'complete') {
    return h(
      'table',
      {},
      [['saída', t.output], ['escrita de cache', t.cacheCreation], ['entrada', t.input], ['leitura de cache', t.cacheRead]]
        .map(([label, v]) => h('tr', {}, h('td', {}, label), h('td', { class: 'n' }, formatTokens(v)))),
    );
  }
  const cacheLine = t.cacheRead > 0
    ? h(
      'td',
      { class: 'n' },
      `${weight(t.cacheReadWeighted / t.cacheRead)} × ${formatTokens(t.cacheRead)} = ${formatTokens(t.cacheReadWeighted)}`,
    )
    : h('td', { class: 'n' }, '0');
  return h(
    'table',
    {},
    h('tr', {}, h('td', {}, 'saída'), h('td', { class: 'n' }, formatTokens(t.output))),
    h('tr', {}, h('td', {}, 'escrita de cache'), h('td', { class: 'n' }, formatTokens(t.cacheCreation))),
    h('tr', {}, h('td', {}, 'entrada'), h('td', { class: 'n' }, formatTokens(t.input))),
    h('tr', {}, h('td', {}, 'leitura de cache', h('div', { class: 'hint' }, 'peso × bruto = ponderado')), cacheLine),
    // O que o peso dos modelos soma às parcelas acima, para a tabela fechar com os Tokens de Assinatura.
    t.modelExtra > 0
      ? h(
        'tr',
        {},
        h('td', {}, 'peso do modelo', h('div', { class: 'hint' }, weighted(models).map(weightText).join(', '))),
        h('td', { class: 'n' }, `+ ${formatTokens(t.modelExtra)}`),
      )
      : null,
  );
}

// Pares chave/valor ([rótulo, valor] ou null, que é pulado).
function kv(pairs) {
  return h('dl', { class: 'kv' }, pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

const closeButton = (onClose) => h(
  'button',
  { type: 'button', class: 'close', 'aria-label': 'Fechar painel', title: 'Fechar (Esc)', onclick: onClose },
  '×',
);

const panelHead = (title, onClose) => h('div', { class: 'panel-head' }, h('h2', { class: 'panel-title' }, title), closeButton(onClose));

// Unidade do número grande, na métrica k: na API key os Tokens de Assinatura levam o aviso de que não há assinatura;
// na Todas, o de como cada parte desconta o cache.
const unitOf = (kind, k) => (kind === 'all' ? [tokenLabel(k, kind), ', todas as contas'] : tokenLabel(k, kind));

// Corpo comum ao dia e à semana: número grande (na métrica k), pares chave/valor, notas e as tabelas por modelo e por
// tipo. `extra` entra logo abaixo do cabeçalho; `notes` são os avisos depois dos pares.
function renderDetail(el, { title, extra = null, d, k, pairs, unit, notes = [], tail, onClose }) {
  fill(
    el,
    panelHead(title, onClose),
    extra,
    h('div', { class: 'panel-big num' }, formatTokens(d[k])),
    h('div', { class: 'panel-unit' }, unit),
    kv(pairs),
    notes,
    tail,
  );
}

// Todas: uma linha por parte (conta ou API key). Número desconhecido vira '—', nunca 0; a API key nunca tem %.
// Os tokens vão na métrica k; nos de Assinatura, a célula da API key leva o aviso de que ela não tem assinatura (o
// sublinhado pontilhado avisa que há tooltip).
function accountTable(d, planOrder, plans, pctValue, k) {
  const rows = accountPctRows(d.byAccount, planOrder, plans);
  const num = (v, f, title = null) => h('td', { class: title ? 'n has-tip' : 'n', title }, v == null ? '—' : f(v));
  const keyTitle = (a) => (k === 'sub' && a.kind === 'apikey' && a.complete > 0 ? KEY_SUB_TITLE : null);
  return h(
    'table',
    {},
    h(
      'tr',
      {},
      h('th', { scope: 'col' }, 'Conta'),
      h('th', { scope: 'col', class: 'n', title: k === 'sub' ? TOKENS_ALL_TITLE : null }, TOKEN_NAMES[k]),
      h('th', { scope: 'col', class: 'n' }, 'US$'),
      h('th', { scope: 'col', class: 'n', title: rows.some((r) => r.cycle) ? ALL_WEEK_PCT_TITLE : ALL_PCT_TITLE }, '%'),
    ),
    d.byAccount.map((a) => {
      const p = a.kind === 'account' ? rows.find((r) => r.id === a.id) : null;
      return h(
        'tr',
        {},
        h('td', {}, a.label),
        num(a[k], formatTokens, keyTitle(a)),
        num(a.usd, formatUSD),
        h('td', { class: 'n' }, p ? pctValue(p) : '—'),
      );
    }),
  );
}

// Todas, na semana: os tokens e o US$ vão de domingo a sábado, mas o % de cada conta é o do ciclo dela. Diz qual é.
function cycleNotes(d) {
  return accountPctRows(d.byAccount).filter((r) => r.cycle).map((r) => h(
    'p',
    { class: 'panel-note', title: ALL_WEEK_PCT_TITLE },
    `% de ${r.label}: ${cycleText(r.cycle)}.`,
  ));
}

// Aviso de lacuna da Todas: as partes cujo % inclui aumento de antes do período.
function gapNote(d) {
  const gaps = partsWith(d.byAccount, 'pctGap');
  if (!gaps) return null;
  return h(
    'p',
    { class: 'panel-note', title: 'A leitura do % anterior ao período é de antes dele, então o primeiro aumento registrado aqui pode incluir uso de antes.' },
    `O % de ${gaps} inclui aumento de antes do período.`,
  );
}

const detailTables = (d, k, all = false, planOrder = [], plans = null) => [
  all ? h('section', { class: 'sect' }, h('h3', {}, 'Por conta'), accountTable(d, planOrder, plans, (p) => pctValue(p), k), cycleNotes(d)) : null,
  h('section', { class: 'sect' }, h('h3', {}, 'Por modelo'), modelTable(d.byModel, k)),
  h('section', { class: 'sect' }, h('h3', {}, 'Por tipo de token'), typeTable(d.byType, d.byModel, k)),
];

// Par chave/valor da outra métrica de tokens, a que a chave não escolheu, com o aviso da visão (kind) quando há.
const otherPair = (d, k, kind) => [tokenLabel(otherMetric(k), kind), formatTokens(d[otherMetric(k)])];

const pctValue = (pct) => (pct.est ? h('span', { class: 'est', title: estTitle(pct) }, pct.text) : pct.text);

// plans: o plano vigente de cada conta na Todas (accountPlans), para a marca de plano do %; null nas outras visões.
// currentPlan: o plano vigente da visão de conta, para a mesma marca no % dela. k: a métrica de tokens da chave.
function renderDay(el, d, { planOrder, plans = null, currentPlan = null, onClose, kind, k = 'sub' }) {
  const isKey = kind === 'apikey';
  const all = kind === 'all';
  // sub null: só o stats-cache tem dado do dia. Nada de zeros onde o valor é desconhecido.
  const unknown = d.sub == null;
  const pct = periodPct(d, planOrder, currentPlan);
  const cache = d.statCache != null ? ['/stats do cache', formatTokens(d.statCache)] : null;
  const pairs = unknown
    ? [cache]
    : [
      otherPair(d, k, kind),
      ['estatístico', formatTokens(d.stat)],
      cache,
      [isKey ? 'preço da API (cobrado)' : 'a preço de API', formatUSD(d.usd)],
      ['sessões', d.sessions.toLocaleString('pt-BR')],
      ['respostas', d.responses.toLocaleString('pt-BR')],
    ];
  // Sem leitura do % no dia aparece o estimado, com '≈', ou '—' sem estimativa.
  if (all) pairs.push(...accountPctRows(d.byAccount, planOrder, plans).map((r) => [`% ${r.label}`, pctValue(r)]));
  else if (!isKey) pairs.push(['% do limite semanal, somado', pctValue(pct)]);
  else if (d.creditPct !== undefined) pairs.push(['% do crédito', formatCreditPct(d.creditPct)]);

  renderDetail(el, {
    title: formatDayLabel(d.date),
    d,
    k,
    pairs,
    unit: unitOf(kind, k),
    notes: [
      all ? gapNote(d) : null,
      // A marca de lacuna avisa que o primeiro aumento do % vem de antes do dia.
      !isKey && !all && d.pctGap
        ? h(
          'p',
          { class: 'panel-note', title: 'A leitura do % anterior a este dia é de antes dele, então o primeiro aumento registrado aqui pode incluir uso de antes.' },
          'O % inclui aumento de antes do período.',
        )
        : null,
      d.incomplete ? h('div', { class: 'note-inc' }, 'Histórico incompleto: o stats-cache do CLI registra mais uso do que os transcripts.') : null,
      d.extraUsage ? h('div', { class: 'note-xu' }, `${extraUsageText('O uso extra subiu neste dia', d.byAccount)}.`) : null,
    ],
    tail: unknown
      ? h('p', { class: 'panel-note' }, 'Sem transcripts deste dia: só o total do stats-cache é conhecido.')
      : detailTables(d, k, all, planOrder, plans),
    onClose,
  });
}

// A semana de reset (do reset ao reset): os mesmos números da célula do calendário.
function renderWeek(el, key, w, { planOrder, plans = null, currentPlan = null, onClose, kind, isCurrent, k = 'sub' }) {
  const isKey = kind === 'apikey';
  const all = kind === 'all';
  const pct = periodPct(w, planOrder, currentPlan);
  const pairs = [
    otherPair(w, k, kind),
    ['estatístico', formatTokens(w.stat)],
    [isKey ? 'preço da API (cobrado)' : 'a preço de API', formatUSD(w.usd)],
    ['sessões', w.sessions.toLocaleString('pt-BR')],
    ['respostas', w.responses.toLocaleString('pt-BR')],
  ];
  if (all) pairs.push(...accountPctRows(w.byAccount, planOrder, plans).map((r) => [`% ${r.label}`, pctValue(r)]));
  else if (!isKey) pairs.push(['% do limite semanal', pctValue(pct)]);
  else if (w.creditPct !== undefined) pairs.push(['% do crédito', formatCreditPct(w.creditPct)]);

  renderDetail(el, {
    title: weekTitle(key),
    extra: h('p', { class: 'panel-span' }, `${weekSpanText(w.startMs, w.endMs)}${isCurrent ? ' · em curso' : ''}`),
    d: w,
    k,
    pairs,
    unit: unitOf(kind, k),
    notes: [
      all ? gapNote(w) : null,
      w.incomplete ? h('div', { class: 'note-inc' }, 'Histórico incompleto em algum dia da semana: o stats-cache do CLI registra mais uso do que os transcripts.') : null,
      w.extraUsage ? h('div', { class: 'note-xu' }, `${extraUsageText('O uso extra subiu nesta semana', w.byAccount)}.`) : null,
    ],
    tail: detailTables(w, k, all, planOrder, plans),
    onClose,
  });
}

// Controla o painel; devolve { openDay(date), openWeek(key), close(), current(), redraw() }.
// current() é { kind: 'day' | 'week', key } ou null.
// account(): visão escolhida (null = a ativa); kind(): 'account' | 'apikey' | 'all', para os rótulos;
// currentWeek(): key da semana em curso (null se não se sabe), para a marca "em curso";
// plans(): na Todas, o plano vigente de cada conta (accountPlans), para a marca de plano do % de cada uma;
// currentPlan(): nas visões de conta, o plano vigente dela, para a mesma marca;
// tokens(): a métrica da chave do topo, 'sub' ou 'complete'. redraw() redesenha o que está aberto com a métrica atual,
// sem buscar de novo.
export function createDayPanel(el, {
  planOrder = () => [], onClose = () => {}, active = () => true, account = () => null, kind = () => 'account',
  currentWeek = () => null, plans = () => null, currentPlan = () => null, tokens = () => 'sub',
} = {}) {
  let current = null;
  let seq = 0;
  let shown = null; // redesenha o dia ou a semana aberta, com os dados já carregados; null enquanto carrega ou fechado

  const placeholder = () => fill(
    el,
    h('h2', { class: 'panel-title' }, 'Nada selecionado'),
    h('p', { class: 'panel-empty' }, 'Clique num dia ou numa semana do calendário para ver os números.'),
  );
  placeholder();

  function close() {
    seq++;
    current = null;
    shown = null;
    placeholder();
    onClose();
  }

  // Abre dia ou semana: cabeçalho e "carregando…" na hora, o conteúdo quando a busca volta (só a mais recente vale).
  async function load(sel, title, errText, fetchIt, render) {
    current = sel;
    shown = null;
    const mine = ++seq;
    fill(el, panelHead(title, close), h('p', { class: 'panel-empty' }, 'carregando…'));
    try {
      const data = await fetchIt();
      if (mine === seq) {
        shown = () => render(data);
        shown();
      }
    } catch (err) {
      if (mine === seq) fill(el, panelHead(title, close), h('p', { class: 'err' }, `${errText}: ${err.message}`));
    }
  }

  const openDay = (date) => load(
    { kind: 'day', key: date },
    formatDayLabel(date),
    'Não consegui carregar o dia',
    () => getDay(date, account()),
    (d) => renderDay(el, d, {
      planOrder: planOrder(), plans: plans(), currentPlan: currentPlan(), onClose: close, kind: kind(), k: tokens(),
    }),
  );

  const openWeek = (key) => load(
    { kind: 'week', key },
    weekTitle(key),
    'Não consegui carregar a semana',
    () => getWeek(key, account()),
    (w) => renderWeek(el, key, w, {
      planOrder: planOrder(),
      plans: plans(),
      currentPlan: currentPlan(),
      onClose: close,
      kind: kind(),
      isCurrent: key === currentWeek(),
      k: tokens(),
    }),
  );

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current && active()) close();
  });

  return { openDay, openWeek, close, current: () => current, redraw: () => shown?.() };
}
