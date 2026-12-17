// Chave Tokens de Assinatura / Tokens Totais da barra do topo: os nomes fixos, a escolha na URL (?tokens=totais) e o
// controle. A métrica é o nome do campo que a API devolve: 'sub' (Tokens de Assinatura) ou 'complete' (Tokens Totais).
import { h } from './dom.js';
import { withParams } from './tab-url.js';
import { TOKENS_ALL_TITLE } from './format.js';

export const TOKEN_NAMES = { sub: 'Tokens de Assinatura', complete: 'Tokens Totais' };

export const otherMetric = (metric) => (metric === 'complete' ? 'sub' : 'complete');

// ?tokens=totais escolhe os Tokens Totais; sem ele, ou com outro valor, ficam os de Assinatura.
export const tokensFromSearch = (search) => (new URLSearchParams(search).get('tokens') === 'totais' ? 'complete' : 'sub');

// Valor do ?tokens= para withParams: o padrão (Assinatura) não vai para a URL.
export const tokensParam = (metric) => (metric === 'complete' ? 'totais' : null);

// A query com o ?tokens= da métrica dada. A chave é um modo de leitura, não navegação: no Voltar do navegador ela
// continua como está, e a entrada restaurada da URL passa a dizer isso.
export const withTokens = (search, metric) => withParams(search, { tokens: tokensParam(metric) });

// Tooltip dos Tokens de Assinatura da API key, que não tem assinatura.
export const KEY_SUB_TITLE = 'A API key não tem assinatura: estes Tokens de Assinatura são uma estimativa equivalente, '
  + 'com a leitura de cache pela razão de preço do modelo, para combinar com as contas claude.ai.';

// Rótulo de uma métrica de tokens numa visão (kind: 'account' | 'apikey' | 'all'). Os Tokens de Assinatura da API key
// levam o aviso de que ela não tem assinatura, e os da Todas o de como cada parte desconta o cache (que inclui esse
// aviso); o sublinhado pontilhado diz que há tooltip.
export function tokenLabel(metric, kind) {
  const title = metric !== 'sub' ? null : kind === 'apikey' ? KEY_SUB_TITLE : kind === 'all' ? TOKENS_ALL_TITLE : null;
  return title ? h('span', { class: 'has-tip', title }, TOKEN_NAMES[metric]) : TOKEN_NAMES[metric];
}

const OPTIONS = [['sub', 'de Assinatura'], ['complete', 'Totais']];

// O controle da barra: o rótulo "Tokens" e os dois botões. render(metric) marca o escolhido; clicar no outro chama
// onChange com a métrica nova. Os botões são criados uma vez só e só mudam de estado, para o foco do teclado ficar.
export function createTokenSwitch(el, { onChange }) {
  let current = null;
  const buttons = OPTIONS.map(([k, label]) => h('button', {
    type: 'button',
    class: 'seg-btn',
    'data-metric': k,
    title: TOKEN_NAMES[k],
    onclick: () => {
      if (k !== current) onChange(k);
    },
  }, label));
  el.append(h('span', { 'aria-hidden': 'true' }, 'Tokens'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Tokens' }, buttons));
  return {
    render(metric) {
      current = metric;
      for (const b of buttons) {
        const on = b.dataset.metric === metric;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    },
  };
}
