import test from 'node:test';
import assert from 'node:assert/strict';
import { tabFromSearch, withParams, accountFromSearch } from '../public/js/tab-url.js';

test('tabFromSearch: padrão é o calendário', () => {
  assert.equal(tabFromSearch(''), 'calendar');
  assert.equal(tabFromSearch('?tab=calendar'), 'calendar');
  assert.equal(tabFromSearch('?tab=timeline'), 'timeline');
  assert.equal(tabFromSearch('?tab=outra&ym=2026-10'), 'calendar');
});

test('withParams: troca de aba preserva os parâmetros da outra', () => {
  assert.equal(withParams('?ym=2026-09&gran=day', { tab: 'timeline' }), '?ym=2026-09&gran=day&tab=timeline');
  assert.equal(withParams('?tab=timeline&ym=2026-09', { tab: 'calendar' }), '?ym=2026-09');
  assert.equal(withParams('?tab=timeline', { tab: 'calendar' }), '?');
});

test('withParams: null remove e valor novo substitui', () => {
  assert.equal(withParams('?tab=timeline&gran=day&lines=pct,usd', { gran: 'week', lines: null }), '?tab=timeline&gran=week');
  assert.equal(withParams('', { ym: '2026-10' }), '?ym=2026-10');
});

test('accountFromSearch lê ?conta e withParams preserva a aba', () => {
  assert.equal(accountFromSearch('?tab=timeline&conta=b'), 'b');
  assert.equal(accountFromSearch('?tab=timeline'), null);
  assert.equal(withParams('?tab=timeline', { conta: 'b' }), '?tab=timeline&conta=b');
  assert.equal(withParams('?tab=timeline&conta=b', { conta: null }), '?tab=timeline');
});
