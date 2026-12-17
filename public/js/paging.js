// Paginação da tabela da linha do tempo. Funções puras.
export const PAGE_SIZES = [15, 30, 60, 90];
export const DEFAULT_PAGE_SIZE = 30;

// Tamanho da página vindo da URL; valor fora da lista cai no padrão.
export function pageSizeFrom(v) {
  const n = Number(v);
  return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE;
}

// Página page (a partir de 1, limitada às que existem) de total itens: os índices [start, end) e quantas páginas há.
export function pageOf(total, page, size) {
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  return { page: p, pages, start: (p - 1) * size, end: Math.min(total, p * size) };
}

// Página em que o primeiro item da página atual fica depois de trocar o tamanho da página.
export function pageKeeping(start, size) {
  return Math.floor(start / size) + 1;
}
