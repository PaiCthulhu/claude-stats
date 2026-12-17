// Seletor de conta (visão) na barra do topo. Com uma visão só, fica escondido.
import { h, clear } from './dom.js';

export function viewLabel(v) {
  if (v.kind === 'apikey') return v.label;
  if (v.kind === 'all') return v.label;
  return `${v.label}${v.plan ? ` · ${v.plan}` : ''}${v.active ? ' (ativa)' : ''}`;
}

export function createAccountSelect(el, { onChange }) {
  const sel = h('select', { 'aria-label': 'Conta' });
  sel.addEventListener('change', () => onChange(sel.value));
  el.append(sel);
  return {
    render(views, selectedId) {
      clear(sel);
      for (const v of views) {
        const o = h('option', { value: v.id }, viewLabel(v));
        o.selected = v.id === selectedId;
        sel.append(o);
      }
      el.hidden = views.length < 2;
    },
  };
}
