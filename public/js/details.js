// Aba da linha do tempo (gráfico de linha) e tabela por período.
import { getTimeline } from './api.js';
import { withParams } from './tab-url.js';
import {
  buildLineChart, chartWidth, partOf, hasPlanTones,
} from './line-chart.js';
import {
  formatTokens, formatUSD, periodPct, periodMark, cumText, estTitle, accountPctRows, accountPlans, ALL_PCT_TITLE,
  ALL_WEEK_PCT_TITLE, cycleText,
  partsWith, extraUsageText,
} from './format.js';
import { h, clear, fill } from './dom.js';
import { PAGE_SIZES, DEFAULT_PAGE_SIZE, pageSizeFrom, pageOf, pageKeeping } from './paging.js';
import { visiblePoints } from './periods.js';
import { TOKEN_NAMES } from './tokens.js';

const $ = (id) => document.getElementById(id);
const GRANS = [['day', 'dia'], ['week', 'semana'], ['month', 'mês']];
const RANGES = [['3m', '3 meses'], ['6m', '6 meses'], ['all', 'tudo']];
// Linhas que dá pra ligar e desligar; a dos tokens (na métrica da chave do topo) fica sempre. O % oficial e o estimado
// vêm ligados por padrão.
const LINES = [
  ['pct', '% oficial', 'ln-pct'],
  ['est', '% estimado', 'ln-est'],
  ['stat', 'estatístico', 'ln-stat'],
  ['usd', 'US$', 'ln-usd'],
];
const THIN = new Set(['stat', 'usd']);
const DEFAULT_LINES = 'pct,est';
// Visão Todas: no lugar das linhas, uma métrica de cada vez, com uma linha por conta (?show=, omitido no padrão).
// "tokens" segue a chave do topo (Tokens de Assinatura ou Tokens Totais).
const SHOWS = [['tokens', 'tokens'], ['stat', 'estatístico'], ['usd', 'US$'], ['pct', '%']];
const DEFAULT_SHOW = 'tokens';

const pick = (v, list, def) => (list.some(([k]) => k === v) ? v : def);
const isLine = (k) => LINES.some(([l]) => l === k);
// Preenchido por initTimeline, a partir da URL no momento da primeira abertura da aba.
const state = {
  gran: 'week', range: '3m', lines: new Set(DEFAULT_LINES.split(',')), show: DEFAULT_SHOW, summary: null, data: null,
  rows: DEFAULT_PAGE_SIZE, page: 1, expanded: false,
  hideEmpty: true, // períodos sem uso ficam de fora; ?empty=show mostra todos
};

// Leitura da URL da aba: granularidade, período, linhas, métrica da Todas, linhas por página e o filtro dos vazios.
// Valor desconhecido (inclusive o "completo" de antes da chave do topo) cai no padrão.
export function timelineQuery(search) {
  const q = new URLSearchParams(search);
  return {
    gran: pick(q.get('gran'), GRANS, 'week'),
    range: pick(q.get('range'), RANGES, '3m'),
    lines: new Set((q.get('lines') ?? DEFAULT_LINES).split(',').filter(isLine)),
    show: pick(q.get('show'), SHOWS, DEFAULT_SHOW),
    rows: pageSizeFrom(q.get('rows')),
    hideEmpty: q.get('empty') !== 'show',
  };
}

const isAll = () => state.summary?.view?.kind === 'all';
// Métrica de tokens da chave do topo: 'sub' (Tokens de Assinatura) ou 'complete' (Tokens Totais).
const tokens = () => state.tokens?.() ?? 'sub';
// Chave do ponto para a métrica da Todas: "tokens" é o campo da chave do topo.
const showKey = () => (state.show === 'tokens' ? tokens() : state.show);
const planOrder = () => state.summary?.planOrder ?? [];
// Linhas de % por conta de um ponto da Todas, com o plano entre parênteses quando não é o vigente da conta.
const pctRows = (p) => accountPctRows(p.byAccount, planOrder(), accountPlans(state.summary));

// Partes da Todas (contas e API key), na ordem do servidor, tiradas do primeiro ponto que as traz. A posição de cada
// uma dá a cor (acct-<i>), a mesma em qualquer métrica: a cor segue a conta.
function parts() {
  const first = state.data?.points?.find((p) => p.byAccount)?.byAccount ?? [];
  return first.map((a, i) => ({ id: a.id, label: a.label, kind: a.kind, i }));
}
// Com %, só as contas com plano em algum ponto; a API key nunca tem %.
const pctParts = () => parts().filter((a) => a.kind === 'account'
  && (state.data?.points ?? []).some((p) => partOf(p, a.id)?.plans?.length > 0));

// Pontos do gráfico e da tabela: os do servidor, sem os períodos vazios quando o filtro está ligado.
const shown = () => visiblePoints(state.data?.points ?? [], state.hideEmpty);
// Altura do gráfico: fora do modo expandido, metade da janela, entre 340 e 620 px; expandido, a que sobra na tela,
// nunca menos que o mínimo.
const MIN_CHART_HEIGHT = 340;
const chartHeight = () => Math.round(Math.min(620, Math.max(MIN_CHART_HEIGHT, window.innerHeight * 0.5)));
let drawnWidth = 0; // largura do #chart no último desenho, para o ResizeObserver só redesenhar quando ela muda
let chartToEnd = 0; // gráfico que rola: quanto falta, em px, para a borda direita visível chegar ao fim

function showError(msg) {
  const el = $('error');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}

function syncUrl() {
  const lines = LINES.filter(([k]) => state.lines.has(k)).map(([k]) => k).join(',');
  const patch = {
    gran: state.gran,
    range: state.range,
    lines: lines === DEFAULT_LINES ? null : lines,
    // Só a Todas lê o show; as outras visões ignoram, como a Todas ignora o lines.
    show: state.show === DEFAULT_SHOW ? null : state.show,
    rows: state.rows === DEFAULT_PAGE_SIZE ? null : state.rows,
    empty: state.hideEmpty ? null : 'show',
  };
  history.replaceState(null, '', withParams(location.search, patch));
}

function seg(el, list, current, onPick) {
  clear(el).append(...list.map(([k, label]) => h('button', {
    type: 'button', class: `seg-btn${k === current ? ' on' : ''}`, 'aria-pressed': k === current ? 'true' : 'false',
    onclick: () => onPick(k),
  }, label)));
}

function drawControls() {
  // Outra granularidade ou outro período é outra lista: a tabela volta para a primeira página.
  // Na API com ciclo de crédito, o "mês" da linha do tempo é o ciclo.
  const grans = state.summary?.view?.kind === 'apikey' && state.summary.cycle
    ? GRANS.map(([k, label]) => [k, k === 'month' ? 'ciclo' : label])
    : GRANS;
  seg($('gran'), grans, state.gran, (k) => { state.gran = k; state.page = 1; syncUrl(); load(); });
  seg($('range'), RANGES, state.range, (k) => { state.range = k; state.page = 1; syncUrl(); load(); });
  fill(
    $('filters'),
    h(
      'label',
      { class: 'tgl', title: 'Períodos sem tokens, sem aumento do % e sem uso extra (ex.: antes de a conta existir)' },
      h('input', {
        type: 'checkbox',
        role: 'switch',
        class: 'tgl-input',
        checked: state.hideEmpty,
        onchange: (e) => { state.hideEmpty = e.target.checked; state.page = 1; syncUrl(); drawTable(); drawChart(); },
      }),
      h('span', { class: 'tgl-track', 'aria-hidden': 'true' }),
      'ocultar períodos sem uso',
    ),
  );
  // Na Todas o grupo é o seletor da métrica, não interruptores de linhas: o nome dele acompanha.
  $('lines').setAttribute('aria-label', isAll() ? 'Métrica do gráfico' : 'Linhas do gráfico');
  if (isAll()) {
    drawShow();
    return;
  }
  fill(
    $('lines'),
    h('span', { class: 'muted' }, 'linhas:'),
    ...LINES.map(([key, label, cls]) => h(
      'label',
      { class: 'tgl' },
      h('input', {
        type: 'checkbox',
        role: 'switch',
        class: 'tgl-input',
        checked: state.lines.has(key),
        onchange: (e) => { if (e.target.checked) state.lines.add(key); else state.lines.delete(key); syncUrl(); drawChart(); },
      }),
      h('span', { class: 'tgl-track', 'aria-hidden': 'true' }),
      h('span', { class: `sw ${cls}${THIN.has(key) ? ' thin' : ''}` }),
      label,
    )),
  );
}

// Visão Todas: no grupo das linhas (#lines, que já é o grupo "Métrica do gráfico"), o seletor da métrica, uma por vez;
// a tabela não muda com ele. A classe show deixa o CSS ajustá-lo à largura do celular.
function drawShow() {
  const group = h('div', { class: 'seg show' });
  seg(group, SHOWS, state.show, (k) => { state.show = k; syncUrl(); drawShow(); drawChart(); });
  fill($('lines'), h('span', { class: 'muted' }, 'mostrar:'), group);
}

const gran = () => state.data?.gran ?? state.gran;

// Modo dia: o % não é série comum, vira colunas (% do dia) e a linha do acumulado na semana (line-chart.js, daily).
function dailyOpts() {
  if (gran() !== 'day') return null;
  if (isAll()) {
    // Todas com %: uma coluna por conta com plano (as de pctParts, como a legenda), lado a lado, sem acumulado. Cada
    // uma leva a cor da posição dela nas partes, a mesma das outras métricas.
    if (state.show !== 'pct') return null;
    const accounts = pctParts();
    return accounts.length
      ? { official: true, est: true, accounts: accounts.map((a) => a.id), colors: accounts.map((a) => a.i) }
      : null;
  }
  const d = { official: state.lines.has('pct'), est: state.lines.has('est') };
  return d.official || d.est ? d : null;
}

// Todas: uma linha por parte na métrica escolhida. Com %, só as contas com plano, no eixo da direita, cada uma com o
// oficial e o estimado (tracejado, encostando no oficial); no modo dia o % vira colunas (dailyOpts).
function allSeries() {
  const k = showKey();
  if (k !== 'pct') return parts().map((a) => ({ key: k, account: a.id, axis: 'left', label: a.label, className: `acct-${a.i}` }));
  if (gran() === 'day') return [];
  return pctParts().flatMap((a) => [
    { key: 'pct', account: a.id, axis: 'right', label: a.label, className: `acct-${a.i}` },
    { key: 'pctEst', account: a.id, axis: 'right', label: `${a.label} (≈)`, className: `acct-${a.i} est`, bridge: 'pct' },
  ]);
}

function activeSeries() {
  if (isAll()) return allSeries();
  const s = [{ key: tokens(), axis: 'left', label: TOKEN_NAMES[tokens()], className: 'ln-sub' }];
  const day = gran() === 'day';
  const month = gran() === 'month';
  for (const [key, label, cls] of LINES) {
    if (!state.lines.has(key)) continue;
    if (key === 'pct') {
      if (!day) s.push({ key, axis: 'right', label: month ? '% oficial, média por semana' : '% oficial do limite semanal', className: cls });
    } else if (key === 'est') {
      if (!day) s.push({ key: 'pctEst', axis: 'right', label: '% estimado pelos Tokens de Assinatura (≈)', className: cls, bridge: 'pct' });
    } else {
      s.push({ key, axis: key === 'usd' ? 'own' : 'left', label: key === 'usd' ? 'US$ (escala própria)' : label, className: cls, thin: true });
    }
  }
  return s;
}

function drawLegend(series, daily, points) {
  const lg = (cls, label) => h('span', { class: 'lg' }, h('span', { class: cls }), label);
  if (isAll()) {
    // Uma entrada por parte (linha ou, no modo dia, coluna), na cor dela; o estimado é um só para todas. No modo dia o
    // estimado é a coluna só com o contorno, e o dia em que uma conta troca de plano empilha os planos dela, um tom
    // por plano: essa entrada só aparece quando há um dia assim no gráfico.
    const pct = state.show === 'pct';
    fill(
      $('legend'),
      ...(pct ? pctParts() : parts()).map((a) => lg(`${daily ? 'bar-sw' : 'sw'} acct-${a.i}`, a.label)),
      pct ? (daily ? lg('bar-sw est-sw', '≈ estimado (só o contorno)') : lg('sw ln-est', '≈ estimado (tracejado)')) : null,
      hasPlanTones(points, daily) ? lg('bar-sw tones', 'dia com troca de plano: um tom por plano') : null,
      daily ? null : lg('xu-sw', 'uso extra'),
      lg('pc-sw', 'troca de plano'),
    );
    return;
  }
  fill(
    $('legend'),
    ...series.map((s) => lg(`sw ${s.className}${s.thin ? ' thin' : ''}`, s.label)),
    daily?.official ? lg('bar-sw', '% do dia') : null,
    daily?.official ? lg('sw ln-pct', '% acumulado na semana') : null,
    daily?.est ? lg('sw ln-est', 'estimado (≈, tracejado)') : null,
    lg('xu-sw', 'uso extra'),
    lg('pc-sw', 'troca de plano'),
  );
}

// Rótulo da coluna do % na tabela e na dica: no mês é a média por semana.
const pctLabel = () => ({ day: '% do dia', month: '% médio/semana' })[gran()] ?? (isAll() ? '% do ciclo' : '%');

const PCT_GAP_TITLE = 'inclui aumento de antes do período: a leitura do % anterior a ele é de antes do início';

// O % do ponto: o oficial, ou o estimado quando não há leitura (est), com a marca de plano: "(misto)", ou o plano
// quando o período é de um plano que não é o vigente da conta, como no calendário e na Todas.
const pctView = (p) => periodPct(p, state.summary?.planOrder ?? [], state.summary?.currentPlan ?? null);

function pctCell(p) {
  const v = pctView(p);
  return v.est ? h('span', { class: 'est', title: estTitle(v) }, v.text) : v.text;
}

// Na semana, o % da Todas é o do ciclo de cada conta; no dia e no mês, o do período.
const allPctTitle = () => (gran() === 'week' ? ALL_WEEK_PCT_TITLE : ALL_PCT_TITLE);

// Todas: o % de cada conta no período, lado a lado ("trabalho 15% · pessoal ≈2%"), nunca somado. O estimado de cada
// conta leva o sublinhado e o tooltip dele, como o pctCell.
function accountPctCell(p) {
  const rows = pctRows(p);
  if (!rows.length) return '—';
  return rows.flatMap((r, i) => [
    i ? ' · ' : null,
    r.cycle ? h('span', { title: cycleText(r.cycle) }, `${r.label} `) : `${r.label} `,
    r.est ? h('span', { class: 'est', title: estTitle(r) }, r.text) : r.text,
  ]);
}

// Dica do cursor na Todas: o nome da métrica, o valor dela em cada parte e, menos no % (que não se soma entre contas),
// o total do período.
function allTip(p) {
  const k = showKey();
  if (k === 'pct') {
    const rows = pctRows(p).map((r) => [r.label, r.est ? `${r.text} (estimado)` : r.text]);
    const gaps = partsWith(p.byAccount, 'pctGap');
    return { caption: pctLabel(), rows, note: gaps ? `o % de ${gaps} inclui aumento de antes do período` : null };
  }
  const fmt = k === 'usd' ? formatUSD : formatTokens;
  const rows = (p.byAccount ?? []).map((a) => [a.label, fmt(a[k])]);
  const caption = state.show === 'tokens' ? TOKEN_NAMES[k] : SHOWS.find(([s]) => s === k)[1];
  return { caption, rows: [...rows, ['Total', fmt(p[k])]], note: null };
}

function bindHover(wrap, points) {
  const svg = wrap.querySelector('svg');
  if (!svg || !points.length) return;
  const W = Number(svg.dataset.w);
  // Cada período é uma faixa de largura dx com o ponto no centro; x0 é o centro da primeira.
  const x0 = Number(svg.dataset.x0);
  const dx = Number(svg.dataset.dx);
  const line = svg.querySelector('.hover-line');
  const tip = $('tip');
  const n = points.length;
  svg.addEventListener('mousemove', (e) => {
    const r = svg.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round((vx - x0) / dx)));
    const p = points[i];
    const x = x0 + dx * i;
    line.setAttribute('x1', x);
    line.setAttribute('x2', x);
    line.classList.add('on');
    const tr = ([k, v]) => h('div', { class: 'tr' }, h('span', null, k), h('span', { class: 'n' }, v));
    if (isAll()) {
      const t = allTip(p);
      fill(
        tip,
        h('strong', null, p.label),
        h('div', { class: 'muted' }, t.caption),
        p.extraUsage ? h('div', { class: 'xu' }, extraUsageText('uso extra no período', p.byAccount)) : null,
        ...t.rows.map(tr),
        t.note ? h('div', { class: 'muted' }, t.note) : null,
      );
    } else {
      const pv = pctView(p);
      const rows = [[TOKEN_NAMES.sub, formatTokens(p.sub)], [TOKEN_NAMES.complete, formatTokens(p.complete)], ['Estatístico', formatTokens(p.stat)],
        ['US$', formatUSD(p.usd)], [pctLabel(), pv.est ? `${pv.text} (estimado)` : pv.text]];
      if (gran() === 'day') rows.push(['% na semana', cumText(p)]);
      fill(
        tip,
        h('strong', null, p.label),
        p.extraUsage ? h('div', { class: 'xu' }, 'uso extra no período') : null,
        ...rows.map(tr),
        p.pctGap ? h('div', { class: 'muted' }, 'o % inclui aumento de antes do período') : null,
      );
    }
    tip.hidden = false;
    const card = tip.parentElement.getBoundingClientRect();
    const px = (x / W) * r.width + (r.left - card.left);
    const left = px + 14 + tip.offsetWidth > card.width ? px - 14 - tip.offsetWidth : px + 14;
    tip.style.left = `${Math.max(4, left)}px`;
    // Perto da borda de baixo (no gráfico expandido, a da tela) a dica vai para cima do cursor.
    const y = e.clientY - card.top;
    tip.style.top = `${y + 12 + tip.offsetHeight > card.height ? Math.max(4, y - 12 - tip.offsetHeight) : y + 12}px`;
  });
  svg.addEventListener('mouseleave', () => {
    line.classList.remove('on');
    tip.hidden = true;
  });
}

function drawChart() {
  if (!state.data) return;
  const { planChanges } = state.data;
  const points = shown();
  const series = activeSeries();
  const daily = dailyOpts();
  drawLegend(series, daily, points);
  const el = $('chart');
  // Mesma largura do último desenho: a posição de agora é a real (o evento de scroll pode nem ter chegado ainda). Se a
  // largura mudou, o navegador pode já ter mexido no scrollLeft, e vale a que a última rolagem guardou.
  if (el.classList.contains('scrolls') && Math.round(el.clientWidth) === drawnWidth) {
    chartToEnd = el.scrollWidth - el.clientWidth - el.scrollLeft;
  }
  const wrap = clear(el);
  drawnWidth = Math.round(wrap.clientWidth);
  if (!points.length) {
    wrap.classList.remove('scrolls');
    chartToEnd = 0;
    const hidden = state.data.points.length > 0;
    wrap.append(h('p', { class: 'muted empty' }, hidden ? 'Nenhum período com uso aqui; os vazios estão ocultos.' : 'Sem dados neste período.'));
    return;
  }
  const width = chartWidth(wrap.clientWidth, points.length);
  // Contêiner estreito: o SVG fica em tamanho real e o #chart rola. A classe entra antes de medir a altura: com ela a
  // barra horizontal já ocupa o seu espaço (overflow-x: scroll), e o gráfico expandido não fica com o pé cortado.
  const scrolls = drawnWidth > 0 && width > drawnWidth;
  wrap.classList.toggle('scrolls', scrolls);
  // Expandido, o gráfico ocupa a altura que sobra na tela (o #chart estica no flex e está vazio aqui).
  const height = state.expanded ? Math.max(MIN_CHART_HEIGHT, Math.round(wrap.clientHeight)) : chartHeight();
  // Único ponto onde se aceita markup: a string vem de buildLineChart, que escapa todo texto dos dados.
  // Na Todas, US$ é a métrica do eixo esquerdo (nas outras visões ele tem escala própria, sem rótulos).
  const leftFormat = isAll() && state.show === 'usd' ? formatUSD : formatTokens;
  wrap.insertAdjacentHTML('beforeend', buildLineChart({ points, series, width, height, planChanges, daily, leftFormat }));
  if (scrolls) {
    wrap.querySelector('svg').style.width = `${width}px`;
    // Abre no período mais recente; num redesenho, volta à distância do fim que a última rolagem deixou.
    wrap.scrollLeft = wrap.scrollWidth - wrap.clientWidth - chartToEnd;
  } else {
    chartToEnd = 0;
  }
  bindHover(wrap, points);
}

function setExpanded(on) {
  state.expanded = on;
  $('chart-area').classList.toggle('expanded', on);
  document.body.classList.toggle('chart-expanded', on);
  const b = $('expand');
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.textContent = on ? '⤡ recolher' : '⤢ expandir';
  b.title = on ? 'Recolher o gráfico (Esc)' : 'Expandir o gráfico';
  drawChart();
}

// A tabela e o pager são refeitos; o foco volta para o mesmo controle do pager (ou para o select, se o botão ficou
// desabilitado), para o teclado não cair no começo da página.
function redrawTable() {
  const was = document.activeElement?.closest('#pager') ? document.activeElement : null;
  const aria = was?.getAttribute('aria-label');
  drawTable();
  if (!was) return;
  const b = aria ? $('pager').querySelector(`button[aria-label="${aria}"]`) : null;
  (b && !b.disabled ? b : $('pager').querySelector('select'))?.focus();
}

function goPage(page) {
  state.page = page;
  redrawTable();
}

function drawPager(pg, total) {
  const nav = (label, aria, page) => h('button', {
    type: 'button', class: 'arw', 'aria-label': aria, disabled: page < 1 || page > pg.pages || page === pg.page,
    onclick: () => goPage(page),
  }, label);
  fill(
    $('pager'),
    nav('«', 'Primeira página', 1),
    nav('‹', 'Página anterior', pg.page - 1),
    h('span', { class: 'pager-pos' }, total ? `${pg.start + 1}–${pg.end} de ${total}` : '0 de 0'),
    nav('›', 'Próxima página', pg.page + 1),
    nav('»', 'Última página', pg.pages),
    h(
      'label',
      { class: 'pager-size muted' },
      h(
        'select',
        {
          onchange: (e) => {
            state.page = pageKeeping(pg.start, Number(e.target.value));
            state.rows = pageSizeFrom(e.target.value);
            syncUrl();
            redrawTable();
          },
        },
        ...PAGE_SIZES.map((n) => h('option', { value: n, selected: n === state.rows }, n)),
      ),
      ' por página',
    ),
  );
}

function drawTable() {
  const t = clear($('table'));
  // Mais recente primeiro; a página guardada é ajustada se a lista encolheu.
  const all = [...shown()].reverse();
  const pg = pageOf(all.length, state.page, state.rows);
  state.page = pg.page;
  drawPager(pg, all.length);
  const nowMs = Date.now();
  const todas = isAll();
  // Na Todas não há "% na semana": o acumulado só tem sentido dentro do reset de cada conta.
  const day = gran() === 'day' && !todas;
  const mark = (p) => {
    const m = periodMark(p, state.data.gran, nowMs);
    return m ? h('span', { class: 'muted', title: m.title }, m.text) : null;
  };
  const pctHead = pctLabel();
  t.append(
    h('thead', null, h('tr', null, ...['Período', TOKEN_NAMES.sub, TOKEN_NAMES.complete, 'Estatístico', 'US$', pctHead, ...(day ? ['% na semana'] : [])]
      .map((c, i) => h('th', { scope: 'col', class: i ? 'n' : '', title: todas && c === pctHead ? allPctTitle() : null }, c)))),
    h('tbody', null, ...all.slice(pg.start, pg.end).map((p) => h(
      'tr',
      null,
      h(
        'td',
        null,
        p.label,
        p.extraUsage ? h('span', { class: 'mark xu', title: extraUsageText('uso extra', p.byAccount) }) : null,
        mark(p),
      ),
      h('td', { class: 'n' }, formatTokens(p.sub)),
      h('td', { class: 'n' }, formatTokens(p.complete)),
      h('td', { class: 'n' }, formatTokens(p.stat)),
      h('td', { class: 'n' }, formatUSD(p.usd)),
      h(
        'td',
        { class: 'n' },
        todas ? accountPctCell(p) : pctCell(p),
        p.pctGap ? h('span', { class: 'pct-gap', title: PCT_GAP_TITLE }, ' ←') : null,
      ),
      day ? h('td', { class: 'n' }, cumText(p)) : null,
    ))),
  );
}

let seq = 0;
async function load() {
  const my = ++seq;
  const gran = state.gran;
  drawControls();
  try {
    const data = await getTimeline(gran, state.range, state.account?.());
    if (my !== seq) return;
    state.data = { ...data, gran }; // a granularidade dos pontos, para a marca da tabela
    showError(null);
    // A tabela primeiro: na tela larga ela fica ao lado do gráfico, e a largura dela decide a que sobra para ele.
    drawTable();
    drawChart();
  } catch (err) {
    if (my === seq) showError(`Não consegui carregar a linha do tempo: ${err.message}`);
  }
}

let rz;
let started = false;

// Inicializa a aba com o resumo já carregado por quem chama. Devolve:
//   load(summary?) busca a linha do tempo de novo (e troca o resumo, se vier um);
//   redraw() redesenha o gráfico, porque com a aba escondida clientWidth é 0, e porque a chave do topo mudou.
// tokens(): a métrica da chave do topo, 'sub' ou 'complete'.
export function initTimeline({ summary, account = () => null, tokens: metric = () => 'sub' }) {
  state.summary = summary;
  state.account = account;
  state.tokens = metric;
  if (!started) {
    started = true;
    Object.assign(state, timelineQuery(location.search));
    $('expand').addEventListener('click', () => setExpanded(!state.expanded));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.expanded) setExpanded(false);
    });
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(drawChart, 150);
    });
    // A posição da rolagem é guardada a cada rolagem, não só lida na hora de redesenhar: quando a largura muda (girar a
    // tela, recolher o expandido), o navegador já mexeu no scrollLeft antes do redesenho e a posição lida ali se perdeu.
    // Só vale rolagem na largura do último desenho: com outra, o redesenho está pendente (e o evento pode ser atrasado).
    $('chart').addEventListener('scroll', (e) => {
      const c = e.currentTarget;
      if (c.classList.contains('scrolls') && Math.round(c.clientWidth) === drawnWidth) {
        chartToEnd = c.scrollWidth - c.clientWidth - c.scrollLeft;
      }
    }, { passive: true });
    // Na tela larga a tabela divide a linha com o gráfico: trocar de página ou de granularidade muda a largura dela, e
    // a do gráfico, sem a janela mudar. O SVG é desenhado na largura medida, então redesenha quando ela muda (com a
    // aba escondida a largura é 0 e não há o que desenhar).
    new ResizeObserver(() => {
      const w = Math.round($('chart').clientWidth);
      if (!w || w === drawnWidth) return;
      clearTimeout(rz);
      rz = setTimeout(drawChart, 100);
    }).observe($('chart'));
  }
  return {
    load: (next) => {
      if (next) state.summary = next;
      return load();
    },
    redraw: drawChart,
  };
}
