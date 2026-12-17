// Seletor de mês do calendário: painel ancorado abaixo do título, com o ano e a grade dos 12 meses. As regras (quais
// meses ficam habilitados, para onde as setas levam o foco) são funções puras, testáveis com node --test; o resto
// mexe com DOM.
import { h, fill } from './dom.js';
import { formatMonthLabel, localDateKey } from './format.js';

export const MONTH_ABBR = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

const ymOf = (year, m) => `${year}-${String(m).padStart(2, '0')}`;

// Os 12 meses do ano no seletor: shown é o mês exibido no calendário, current o mês de hoje, e disabled os que vêm
// depois do mês de hoje (ainda sem dados). shownYm e todayYm no formato 'AAAA-MM'.
export function pickerMonths(year, shownYm, todayYm) {
  return MONTH_ABBR.map((label, i) => {
    const ym = ymOf(year, i + 1);
    return { ym, label, shown: ym === shownYm, current: ym === todayYm, disabled: ym > todayYm };
  });
}

// A seta › do ano só anda até o ano de hoje.
export function canGoNextYear(year, todayYm) {
  return year < Number(todayYm.slice(0, 4));
}

// Índice que recebe o foco ao andar delta casas na grade (±1 na linha, ±3 entre linhas), pulando os desabilitados.
// Sem mês habilitado naquela direção, o foco fica onde está.
export function stepFocus(index, delta, disabled) {
  for (let i = index + delta; i >= 0 && i < disabled.length; i += delta) {
    if (!disabled[i]) return i;
  }
  return index;
}

const KEY_STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };

let open = null; // o seletor aberto: { pop, button, cleanup }

// Fecha o seletor aberto (se houver). focusButton devolve o foco ao título do mês.
export function closeMonthPicker({ focusButton = false } = {}) {
  if (!open) return;
  const { pop, button, cleanup } = open;
  open = null;
  cleanup();
  pop.remove();
  button.setAttribute('aria-expanded', 'false');
  if (focusButton) button.focus();
}

// Abre, ou fecha se já estiver aberto. anchor: contêiner posicionado onde o painel entra; button: o título do mês;
// shownYm: mês exibido; onPick(ym): o mês escolhido, depois de o painel fechar.
export function toggleMonthPicker({ anchor, button, shownYm, onPick }) {
  if (open) {
    closeMonthPicker({ focusButton: true });
    return;
  }
  const todayYm = localDateKey().slice(0, 7);
  let year = Number(shownYm.slice(0, 4));
  const pop = h('div', { class: 'month-pop', id: 'month-pop', role: 'dialog', 'aria-label': 'Escolher mês' });

  const pick = (ym) => {
    closeMonthPicker({ focusButton: true });
    onPick(ym);
  };

  // Redesenha o painel no ano atual do seletor. focus: 'open' (mês exibido, ou o primeiro habilitado), 'prev' ou
  // 'next' (a seta que trocou o ano, enquanto ela estiver habilitada).
  function draw(focus) {
    const months = pickerMonths(year, shownYm, todayYm);
    const yearBtn = (dir, label, glyph, disabled) => h('button', {
      type: 'button',
      class: 'arw',
      'data-dir': dir,
      'aria-label': label,
      disabled,
      onclick: () => {
        year += dir === 'next' ? 1 : -1;
        draw(dir);
      },
    }, glyph);
    const grid = h(
      'div',
      { class: 'mp-grid', role: 'group', 'aria-label': `Meses de ${year}` },
      months.map((m, i) => h('button', {
        type: 'button',
        class: m.current && !m.shown ? 'mp-month current' : 'mp-month',
        'data-i': i,
        'aria-label': formatMonthLabel(m.ym),
        'aria-pressed': m.shown ? 'true' : 'false',
        'aria-current': m.current ? 'date' : null,
        disabled: m.disabled,
        onclick: () => pick(m.ym),
      }, m.label)),
    );
    grid.addEventListener('keydown', (e) => {
      const delta = KEY_STEP[e.key];
      const i = Number(e.target.dataset?.i);
      if (!delta || !Number.isInteger(i)) return;
      e.preventDefault();
      grid.children[stepFocus(i, delta, months.map((m) => m.disabled))].focus();
    });
    fill(
      pop,
      h(
        'div',
        { class: 'mp-head' },
        yearBtn('prev', 'Ano anterior', '‹', false),
        h('span', { class: 'mp-year', 'aria-live': 'polite' }, year),
        yearBtn('next', 'Próximo ano', '›', !canGoNextYear(year, todayYm)),
      ),
      grid,
      shownYm === todayYm
        ? null
        : h('div', { class: 'mp-foot' }, h('button', { type: 'button', class: 'mp-today', onclick: () => pick(todayYm) }, 'Ir para o mês atual')),
    );
    const arrow = focus === 'prev' || focus === 'next' ? pop.querySelector(`[data-dir="${focus}"]`) : null;
    const target = (arrow && !arrow.disabled ? arrow : null)
      ?? grid.querySelector('[aria-pressed="true"]:not(:disabled)')
      ?? grid.querySelector('button:not(:disabled)')
      ?? pop.querySelector('button:not(:disabled)');
    target?.focus();
  }

  // Esc fecha só o seletor: tratado na captura do document, antes do painel do dia (que também escuta Esc) ver a
  // tecla. Com o seletor escondido (a aba trocou), ele só fecha e a tecla segue o caminho normal.
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    const visible = pop.getClientRects().length > 0;
    closeMonthPicker({ focusButton: visible });
    if (!visible) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Clique fora fecha; no título, quem decide é o próprio botão (abre e fecha).
  const onPointer = (e) => {
    if (!pop.contains(e.target) && !button.contains(e.target)) closeMonthPicker();
  };
  // O foco saiu para outro controle (Tab): fecha. relatedTarget nulo é o redesenho do painel ou a janela perdendo o
  // foco, não uma saída.
  const onFocusOut = (e) => {
    const to = e.relatedTarget;
    if (to && !pop.contains(to) && to !== button) closeMonthPicker();
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onPointer, true);
  pop.addEventListener('focusout', onFocusOut);

  open = {
    pop,
    button,
    cleanup: () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    },
  };
  anchor.append(pop);
  button.setAttribute('aria-expanded', 'true');
  draw('open');
}
