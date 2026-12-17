// Construção de DOM sem innerHTML: todo texto entra por textContent.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

// Troca o conteúdo de el pelos filhos dados, pulando null/false como o h(). O append nativo
// transformaria null no texto "null".
export function fill(el, ...kids) {
  clear(el).append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
