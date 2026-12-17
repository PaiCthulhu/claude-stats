import test from 'node:test';
import assert from 'node:assert/strict';
import { resetColumn, isSelected, keepSelection, heatMax } from '../public/js/calendar.js';

const row = (start) => Array.from({ length: 7 }, (_, i) => ({ date: `2026-11-${String(start + i).padStart(2, '0')}` }));

test('resetColumn: a coluna da linha em que a semana de reset começa', () => {
  assert.equal(resetColumn({ days: row(1), weeks: [{ key: '2026-11-04' }] }), 3);
  assert.equal(resetColumn({ days: row(1), weeks: [{ key: '2026-11-01' }] }), 0);
  assert.equal(resetColumn({ days: [], weeks: [] }), -1);
});

test('isSelected: compara tipo e chave', () => {
  assert.equal(isSelected({ kind: 'week', key: '2026-11-09' }, 'week', '2026-11-09'), true);
  assert.equal(isSelected({ kind: 'day', key: '2026-11-09' }, 'week', '2026-11-09'), false);
  assert.equal(isSelected(null, 'day', '2026-11-09'), false);
});

test('keepSelection: mantém a semana da mesma visão', () => {
  const sel = { kind: 'week', key: '2026-11-09', view: 'trabalho' };
  assert.equal(keepSelection(sel, { view: { id: 'trabalho' } }), sel);
});

test('keepSelection: limpa a semana de outra visão', () => {
  const sel = { kind: 'week', key: '2026-11-09', view: 'trabalho' };
  assert.equal(keepSelection(sel, { view: { id: 'pessoal' } }), null);
});

test('keepSelection: o dia passa intacto', () => {
  const sel = { kind: 'day', key: '2026-11-09' };
  assert.equal(keepSelection(sel, { view: { id: 'pessoal' } }), sel);
});

test('keepSelection: sem seleção continua sem seleção', () => {
  assert.equal(keepSelection(null, { view: { id: 'x' } }), null);
});

test('heatMax: maior dia do mês na métrica escolhida, sem dia de fora, futuro ou desconhecido', () => {
  const days = [
    { inMonth: true, future: false, sub: 10, complete: 300 },
    { inMonth: true, future: false, sub: 40, complete: 100 },
    { inMonth: false, future: false, sub: 99, complete: 999 },
    { inMonth: true, future: true, sub: 0, complete: 0 },
    { inMonth: true, future: false, sub: null, complete: null },
  ];
  assert.equal(heatMax(days, 'sub'), 40);
  assert.equal(heatMax(days, 'complete'), 300);
  assert.equal(heatMax([], 'sub'), 0);
});
