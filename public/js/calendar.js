// Calendário do mês: grade de dias + coluna com o total da semana (a célula da semana também abre o painel).
import { h, clear } from './dom.js';
import {
  formatTokens, periodPct, formatMonthLabel, formatDayLabel, resetAtText, localDateKey, weekTitle, estTitle,
  accountPctRows, accountPlans, ALL_WEEK_PCT_TITLE, cycleText, formatCreditPct, formatEdge, extraUsageText,
} from './format.js';
import { meter } from './meter.js';
import { toggleMonthPicker, closeMonthPicker } from './month-picker.js';
import { TOKEN_NAMES } from './tokens.js';

// A seleção do painel é { kind: 'day' | 'week', key }; null sem nada selecionado.
export const isSelected = (selected, kind, key) => selected?.kind === kind && selected.key === key;

// A semana de reset é de uma visão só (outra conta, outras semanas): se o resumo novo é de outra visão, a seleção cai.
// O dia vale em qualquer visão e passa como veio.
export const keepSelection = (selected, summary) =>
  selected?.kind === 'week' && selected.view !== summary?.view?.id ? null : selected;

// Maior dia do mês na métrica de tokens escolhida ('sub' ou 'complete'), a referência da cor: só os dias do mês já
// passados e conhecidos (o desconhecido é null).
export const heatMax = (days, metric) =>
  Math.max(0, ...days.filter((d) => d.inMonth && !d.future && d[metric] != null).map((d) => d[metric]));

// Limiar (fração do máximo do mês) a partir do qual o fundo é forte o bastante para texto branco.
const STRONG = 0.7;

function dayMarks(d) {
  return [
    d.incomplete
      ? h('span', { class: 'mark inc', title: 'histórico incompleto: o stats-cache registra mais uso do que os transcripts' })
      : null,
    d.extraUsage ? h('span', { class: 'mark xu', title: extraUsageText('uso extra subiu neste dia', d.byAccount) }) : null,
  ];
}

function dayCell(d, { max, selected, onSelect, reset, today, all, key, tokens }) {
  const v = d[tokens];
  const known = v != null;
  const ratio = known && max > 0 ? Math.min(1, v / max) : 0;
  const classes = ['day'];
  if (reset) classes.push('rst');
  if (key && d.cycleStart) classes.push('cyc');
  if (!d.inMonth) classes.push('out');
  if (d.future) classes.push('future');
  if (ratio > 0) classes.push('heat');
  if (ratio >= STRONG) classes.push('strong');
  const sel = isSelected(selected, 'day', d.date);
  if (sel) classes.push('sel');
  if (d.date === today) classes.push('today');

  let value = '';
  if (!d.future) value = known ? (v > 0 ? formatTokens(v) : '') : '—';

  const tip = d.future
    ? d.date
    : `${formatDayLabel(d.date)} · ${TOKEN_NAMES.sub} ${formatTokens(d.sub)} · ${TOKEN_NAMES.complete} ${formatTokens(d.complete)} · estatístico ${formatTokens(d.stat)}${key && d.creditPct !== undefined ? ` · ${formatCreditPct(d.creditPct)} do crédito` : ''}${key && d.cycleStartAt != null ? ` · início do ciclo do crédito: ${formatEdge(d.cycleStartAt)}` : ''}`;

  return h(
    'button',
    {
      type: 'button',
      class: classes.join(' '),
      style: ratio > 0 ? `--r:${ratio.toFixed(3)}` : null,
      title: tip,
      disabled: d.future,
      'data-date': d.date,
      'aria-pressed': sel ? 'true' : 'false',
      'aria-current': d.date === today ? 'date' : null,
      onclick: () => onSelect(d.date),
    },
    h('span', { class: 'n' }, Number(d.date.slice(8))),
    h('span', { class: 'v num' }, value),
    h('span', { class: 'marks' }, dayMarks(d)),
  );
}

// Mini medidor do % da semana: só com um plano, porque percentuais de planos diferentes não se somam. O estimado sai
// esmaecido.
function weekMeter(w, est) {
  const src = est ? w.pctEst : w.pct;
  const plans = Object.keys(src?.byPlan ?? {});
  return plans.length === 1 ? meter({ value: src.byPlan[plans[0]], size: 'mini', est }) : null;
}

function weekCell(w, { summary, isCurrent, selected, onSelectWeek, tokens }) {
  const future = w.startMs > Date.now() && !isCurrent;
  const all = summary.view?.kind === 'all';
  const key = summary.view?.kind === 'apikey';
  const credit = key && w.creditPct !== undefined;
  if (future) return h('div', { class: 'wk future' });
  // Visão de conta: o % com a marca de plano (periodPct). A Todas não usa: o % dela é por conta, nas linhas abaixo.
  const pct = periodPct(w, summary.planOrder, summary.currentPlan);
  // Todas: uma linha de % por conta, nunca somada, sem medidor; o plano vai entre parênteses quando não é o vigente da
  // conta. Rótulo e valor em partes separadas: só o rótulo encurta, e o valor desce de linha quando não cabe ao lado
  // (app.css). O tooltip traz a linha inteira.
  const accRows = all
    ? accountPctRows(w.byAccount, summary.planOrder, accountPlans(summary)).map((r) => h(
      'div',
      { class: 'wk-acc', title: `${r.label} ${r.text}${r.cycle ? `\n${cycleText(r.cycle)}` : ''}\n${ALL_WEEK_PCT_TITLE}` },
      h('span', { class: 'wk-acc-label' }, r.label),
      r.est
        ? h('span', { class: 'wk-acc-val est', title: estTitle(r) }, r.text)
        : h('span', { class: 'wk-acc-val' }, r.text),
    ))
    : null;
  const sel = isSelected(selected, 'week', w.key);
  return h(
    'button',
    {
      type: 'button',
      class: `wk${isCurrent ? ' current' : ''}${sel ? ' sel' : ''}`,
      'data-week': w.key,
      'aria-pressed': sel ? 'true' : 'false',
      title: weekTitle(w.key),
      onclick: () => onSelectWeek(w.key),
    },
    h(
      'div',
      { class: 'wk-main' },
      h('span', { class: 'num' }, formatTokens(w[tokens])),
      w.extraUsage ? h('span', { class: 'mark xu', title: extraUsageText('uso extra subiu nesta semana', w.byAccount) }) : null,
      isCurrent ? h('span', { class: 'wk-tag' }, 'em curso') : null,
    ),
    all
      ? h('div', { class: 'wk-sub' }, accRows.length ? accRows : '—')
      : credit
        ? h('div', { class: 'wk-sub' }, `${formatCreditPct(w.creditPct)} do crédito`)
        : h(
          'div',
          { class: 'wk-sub' },
          pct.est ? h('span', { class: 'est', title: estTitle(pct) }, pct.text) : pct.text,
        ),
    all ? null : credit ? meter({ value: w.creditPct, size: 'mini' }) : weekMeter(w, pct.est),
  );
}

// As linhas vão de domingo a sábado em toda conta; a semana de reset de cada linha começa numa coluna fixa, a do
// dia do reset. Devolve o índice dela (-1 sem semanas).
export function resetColumn(month) {
  const key = month.weeks[0]?.key;
  return key ? month.days.slice(0, 7).findIndex((d) => d.date === key) : -1;
}

// O calendário é refeito a cada clique e a cada troca de mês. Devolve o seletor do controle que tinha o foco (dia,
// célula da semana, botão do mês ou, de dentro do seletor de mês, o título), para o foco voltar a ele e o teclado não
// cair no começo da página.
function focusedKey(el) {
  const a = document.activeElement;
  if (!a || !el.contains(a)) return null;
  if (a.closest('.month-pop')) return '[data-nav="month"]';
  if (a.dataset.week) return `[data-week="${a.dataset.week}"]`;
  if (a.dataset.date) return `[data-date="${a.dataset.date}"]`;
  if (a.dataset.nav) return `[data-nav="${a.dataset.nav}"]`;
  return null;
}

// tokens: a métrica da chave do topo, 'sub' (Tokens de Assinatura) ou 'complete' (Tokens Totais).
export function renderCalendar(el, { ym, month, summary, selected, onSelect, onSelectWeek, onNav, onPick = () => {}, tokens = 'sub' }) {
  const max = heatMax(month.days, tokens);
  const all = summary.view?.kind === 'all';
  // Na Todas a semana vai de domingo a sábado para todas as contas: sem coluna de reset.
  // Na API a semana também vai de domingo a sábado: o crédito é por ciclo de cobrança, não há reset semanal.
  const key = summary.view?.kind === 'apikey';
  const rc = all || key ? -1 : resetColumn(month);
  const hasCycle = key && month.days.some((d) => d.cycleStart);
  const resetAt = resetAtText(summary.weekReset);
  const today = localDateKey();
  const refocus = focusedKey(el);
  closeMonthPicker(); // o seletor de mês aberto sai junto com o calendário antigo

  const head = month.days.slice(0, 7).map((d, j) => {
    const label = formatDayLabel(d.date).slice(0, 3).toLowerCase();
    return j === rc
      ? h('div', { class: 'cal-h rst', title: `reset semanal: ${resetAt}` }, `${label} · reset`)
      : h('div', { class: 'cal-h' }, label);
  });
  const grid = h('div', { class: 'cal' }, head, h('div', { class: 'cal-h wk-h' }, 'semana'));

  month.weeks.forEach((w, i) => {
    month.days
      .slice(i * 7, i * 7 + 7)
      .forEach((d, j) => grid.append(dayCell(d, { max, selected, onSelect, reset: j === rc, today, all, key, tokens })));
    grid.append(weekCell(w, { summary, isCurrent: w.key === summary.week.key, selected, onSelectWeek, tokens }));
  });

  const navBtn = (dir, label, glyph) => h(
    'button',
    { type: 'button', class: 'arw nav-btn', 'data-nav': dir, 'aria-label': label, onclick: () => onNav(dir === 'next' ? 1 : -1) },
    glyph,
  );

  // O título do mês abre o seletor para pular direto a outro mês; o painel entra no contêiner dele (posicionado).
  const monthBtn = h(
    'button',
    {
      type: 'button',
      class: 'month-btn',
      'data-nav': 'month',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      'aria-controls': 'month-pop',
      onclick: () => toggleMonthPicker({ anchor: monthAnchor, button: monthBtn, shownYm: ym, onPick }),
    },
    formatMonthLabel(ym),
    h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'),
  );
  const monthAnchor = h('div', { class: 'month-anchor' }, h('h2', { class: 'nav-title' }, monthBtn));

  clear(el).append(
    h(
      'div',
      { class: 'nav' },
      navBtn('prev', 'Mês anterior', '‹'),
      monthAnchor,
      navBtn('next', 'Próximo mês', '›'),
      h(
        'div',
        { class: 'legend' },
        h('span', {}, `cor = ${TOKEN_NAMES[tokens]} do dia${all ? ', todas as contas' : ''} ÷ maior dia do mês`),
        all ? h('span', {}, 'a semana vai de domingo a sábado, igual para todas as contas') : null,
        key ? h('span', {}, 'a semana vai de domingo a sábado') : null,
        hasCycle ? h('span', {}, h('i', { class: 'cyc-key' }), ' início do ciclo do crédito') : null,
        rc >= 0 ? h('span', {}, h('i', { class: 'rst-key' }), ` reset semanal (${resetAt}): a semana começa nessa coluna`) : null,
        h('span', {}, h('i', { class: 'mark inc' }), ' histórico incompleto'),
        h('span', {}, h('i', { class: 'mark xu' }), ' uso extra subiu'),
      ),
    ),
    grid,
  );
  if (refocus) el.querySelector(refocus)?.focus();
}
