// Abas acessíveis (WAI-ARIA): botões role=tab dentro de um tablist, painéis role=tabpanel.
// O markup fica no HTML; aqui entram só o estado e o teclado.
export function setupTabs(list, { onChange }) {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const keyOf = (t) => t.dataset.tab;
  const panelOf = (t) => document.getElementById(t.getAttribute('aria-controls'));

  function select(key, { focus = false } = {}) {
    for (const t of tabs) {
      const on = keyOf(t) === key;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      panelOf(t).hidden = !on;
      if (on && focus) t.focus();
    }
  }

  for (const t of tabs) t.addEventListener('click', () => onChange(keyOf(t)));
  list.addEventListener('keydown', (e) => {
    const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    let next = null;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next == null) return;
    e.preventDefault();
    onChange(keyOf(tabs[next]), { focus: true });
  });

  return { select };
}
