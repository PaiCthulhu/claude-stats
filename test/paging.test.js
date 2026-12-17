import test from 'node:test';
import assert from 'node:assert/strict';
import { pageSizeFrom, pageOf, pageKeeping, DEFAULT_PAGE_SIZE } from '../public/js/paging.js';

test('pageSizeFrom: só os tamanhos da lista; o resto cai no padrão', () => {
  assert.equal(pageSizeFrom('60'), 60);
  assert.equal(pageSizeFrom(15), 15);
  assert.equal(pageSizeFrom('45'), DEFAULT_PAGE_SIZE);
  assert.equal(pageSizeFrom(null), DEFAULT_PAGE_SIZE);
  assert.equal(pageSizeFrom('abc'), DEFAULT_PAGE_SIZE);
});

test('pageOf: fatia da página, última página parcial e página fora do intervalo', () => {
  assert.deepEqual(pageOf(92, 1, 30), { page: 1, pages: 4, start: 0, end: 30 });
  assert.deepEqual(pageOf(92, 4, 30), { page: 4, pages: 4, start: 90, end: 92 });
  assert.deepEqual(pageOf(92, 9, 30), { page: 4, pages: 4, start: 90, end: 92 });
  assert.deepEqual(pageOf(92, 0, 30), { page: 1, pages: 4, start: 0, end: 30 });
  assert.deepEqual(pageOf(92, NaN, 30), { page: 1, pages: 4, start: 0, end: 30 });
  assert.deepEqual(pageOf(30, 1, 30), { page: 1, pages: 1, start: 0, end: 30 });
  assert.deepEqual(pageOf(0, 3, 15), { page: 1, pages: 1, start: 0, end: 0 });
});

test('pageKeeping: o primeiro item visível continua na página nova', () => {
  assert.equal(pageKeeping(60, 15), 5); // itens 61–75
  assert.equal(pageKeeping(60, 90), 1);
  assert.equal(pageKeeping(0, 60), 1);
  assert.equal(pageKeeping(45, 30), 2); // itens 31–60 contêm o 46
});
