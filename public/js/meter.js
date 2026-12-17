// Medidor horizontal (trilha + preenchimento): o mesmo desenho no topo, na sessão de 5h e na coluna da semana do
// calendário. As contas são funções puras (testáveis com node --test); só meter() mexe com DOM.
import { h } from './dom.js';

// A partir deste % o preenchimento fica no vermelho de erro: o limite está perto.
export const HOT_PCT = 90;

// Fração de [startMs, endMs) que já passou em nowMs, limitada a 0–1.
export function elapsedFraction(startMs, endMs, nowMs = Date.now()) {
  if (!(endMs > startMs)) return 0;
  return Math.min(1, Math.max(0, (nowMs - startMs) / (endMs - startMs)));
}

// Largura do preenchimento (0–100) e se ele já passou do limiar de alerta. Valor desconhecido não preenche nada.
export function meterFill(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return { width: 0, hot: false };
  return { width: Math.min(100, Math.max(0, value)), hot: value >= HOT_PCT };
}

// value: % usado (null = sem leitura, só a trilha); now: fração decorrida, desenha o traço do "agora";
// size: '' (topo), 'thin' (sessão de 5h) ou 'mini' (coluna da semana); est: preenchimento esmaecido (% estimado);
// label: nome acessível. Sem label, ou sem valor, o medidor é decorativo e o número fica no texto ao lado.
export function meter({ value = null, now = null, size = '', est = false, label = null } = {}) {
  const known = typeof value === 'number' && Number.isFinite(value);
  const { width, hot } = meterFill(value);
  const a11y = label && known
    ? {
      role: 'meter',
      'aria-label': label,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(width)),
      'aria-valuetext': `${Math.round(value).toLocaleString('pt-BR')}%`,
    }
    : { 'aria-hidden': 'true' };
  return h(
    'div',
    { class: size ? `meter ${size}` : 'meter', ...a11y },
    width > 0
      ? h('div', { class: `meter-fill${hot ? ' hot' : ''}${est ? ' est' : ''}`, style: `width:${width.toFixed(1)}%` })
      : null,
    now != null ? h('div', { class: 'meter-now', style: `left:${(now * 100).toFixed(2)}%` }) : null,
  );
}
