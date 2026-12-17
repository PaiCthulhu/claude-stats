import test from 'node:test';
import assert from 'node:assert/strict';
import { viewLabel } from '../public/js/account-select.js';

test('viewLabel: rótulo · plano, a ativa marcada, e "API key"', () => {
  assert.equal(viewLabel({ id: 'b', label: 'pessoal', kind: 'account', plan: 'Pro', active: true }), 'pessoal · Pro (ativa)');
  assert.equal(viewLabel({ id: 'a', label: 'trabalho', kind: 'account', plan: 'Ultra', active: false }), 'trabalho · Ultra');
  assert.equal(viewLabel({ id: 'conta-z', label: 'z@example.com', kind: 'account', plan: null, active: false }), 'z@example.com');
  assert.equal(viewLabel({ id: 'apikey', label: 'API key', kind: 'apikey', plan: null, active: false }), 'API key');
  assert.equal(viewLabel({ id: 'apikey', label: 'API - Teste', kind: 'apikey', plan: null, active: false }), 'API - Teste');
  assert.equal(viewLabel({ id: 'todas', label: 'Todas as contas', kind: 'all', plan: null, active: false }), 'Todas as contas');
  // A visão Todas nunca leva plano nem marca de ativa, mesmo que o servidor mande.
  assert.equal(viewLabel({ id: 'todas', label: 'Todas as contas', kind: 'all', plan: 'Pro', active: true }), 'Todas as contas');
});
