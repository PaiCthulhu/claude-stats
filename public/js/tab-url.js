// Estado das abas na URL. Funções puras: recebem e devolvem a query string.
export const TABS = [['calendar', 'Calendário'], ['timeline', 'Linha do tempo']];
export const DEFAULT_TAB = 'calendar';

// Aba pedida na query; qualquer valor desconhecido cai no calendário.
export function tabFromSearch(search) {
  const t = new URLSearchParams(search).get('tab');
  return TABS.some(([k]) => k === t) ? t : DEFAULT_TAB;
}

// Aplica o patch sobre a query atual sem apagar o que é de outra aba.
// Valor null/undefined remove o parâmetro; a aba padrão não precisa de ?tab=.
export function withParams(search, patch) {
  const p = new URLSearchParams(search);
  for (const [k, v] of Object.entries(patch)) {
    const drop = v == null || (k === 'tab' && v === DEFAULT_TAB);
    if (drop) p.delete(k);
    else p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '?';
}

// Conta escolhida no seletor (?conta=<id>); null = a conta ativa.
export function accountFromSearch(search) {
  return new URLSearchParams(search).get('conta') || null;
}
