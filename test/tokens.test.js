import test from 'node:test';
import assert from 'node:assert/strict';
import { TOKEN_NAMES, otherMetric, tokensFromSearch, tokensParam, withTokens } from '../public/js/tokens.js';
import { withParams } from '../public/js/tab-url.js';

test('tokensFromSearch: ?tokens=totais é Tokens Totais; o resto é Assinatura', () => {
  assert.equal(tokensFromSearch(''), 'sub');
  assert.equal(tokensFromSearch('?tokens=totais&conta=b'), 'complete');
  assert.equal(tokensFromSearch('?tokens=assinatura'), 'sub');
  assert.equal(tokensFromSearch('?tokens=xyz'), 'sub');
});

test('tokensParam: o padrão não vai para a URL', () => {
  assert.equal(tokensParam('sub'), null);
  assert.equal(tokensParam('complete'), 'totais');
  assert.equal(withParams('?conta=b', { tokens: tokensParam('complete') }), '?conta=b&tokens=totais');
  assert.equal(withParams('?conta=b&tokens=totais', { tokens: tokensParam('sub') }), '?conta=b');
});

test('nomes fixos e a outra métrica', () => {
  assert.deepEqual(TOKEN_NAMES, { sub: 'Tokens de Assinatura', complete: 'Tokens Totais' });
  assert.equal(otherMetric('sub'), 'complete');
  assert.equal(otherMetric('complete'), 'sub');
});

test('withTokens: o Voltar do navegador leva a escolha da chave para a entrada restaurada', () => {
  // Entrada de antes da troca, sem ?tokens: a chave em Totais continua e a URL passa a dizer isso.
  assert.equal(withTokens('?ym=2026-11', 'complete'), '?ym=2026-11&tokens=totais');
  assert.equal(withTokens('?ym=2026-11&tokens=totais', 'sub'), '?ym=2026-11');
  assert.equal(withTokens('?ym=2026-11&tokens=totais', 'complete'), '?ym=2026-11&tokens=totais');
});
