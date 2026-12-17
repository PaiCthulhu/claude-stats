// Cobre os números enquanto o histórico ainda está sendo importado pela primeira vez.
import { h, clear } from './dom.js';

const mb = (b) => `${(b / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} MB`;

export function showImportOverlay(el, status) {
  const p = status.progress ?? {};
  const byBytes = p.bytesTotal > 0;
  const frac = byBytes ? p.bytesDone / p.bytesTotal : p.filesTotal > 0 ? p.filesDone / p.filesTotal : null;
  const pct = frac == null ? null : Math.min(100, Math.max(0, frac * 100));

  const detail = [];
  if (p.filesTotal > 0) detail.push(`${(p.filesDone ?? 0).toLocaleString('pt-BR')} de ${p.filesTotal.toLocaleString('pt-BR')} arquivos`);
  if (byBytes) detail.push(`${mb(p.bytesDone)} de ${mb(p.bytesTotal)}`);

  el.hidden = false;
  clear(el).append(
    h(
      'div',
      { class: 'ov-box', role: 'status' },
      h('div', { class: 'ov-title' }, 'Importando histórico…'),
      h(
        'div',
        { class: 'ov-track' },
        h('div', { class: `ov-fill${pct == null ? ' indet' : ''}`, style: pct == null ? null : `width:${pct.toFixed(1)}%` }),
      ),
      h('div', { class: 'muted' }, [pct == null ? 'preparando' : `${pct.toFixed(0)}%`, ...detail].join(' · ')),
      status.lastImportError ? h('div', { class: 'err' }, `Último erro: ${status.lastImportError}`) : null,
    ),
  );
}

export function hideImportOverlay(el) {
  el.hidden = true;
  clear(el);
}
