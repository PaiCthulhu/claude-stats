import test from 'node:test';
import assert from 'node:assert/strict';
import { pickerMonths, canGoNextYear, stepFocus, MONTH_ABBR } from '../public/js/month-picker.js';

test('pickerMonths: os 12 meses do ano com o exibido, o atual e os depois de hoje desabilitados', () => {
  const ms = pickerMonths(2026, '2026-09', '2026-11');
  assert.equal(ms.length, 12);
  assert.deepEqual(ms.map((m) => m.label), MONTH_ABBR);
  assert.deepEqual(ms[0], { ym: '2026-01', label: 'Jan', shown: false, current: false, disabled: false });
  assert.deepEqual(ms.filter((m) => m.shown).map((m) => m.ym), ['2026-09']);
  assert.deepEqual(ms.filter((m) => m.current).map((m) => m.ym), ['2026-11']);
  assert.deepEqual(ms.filter((m) => m.disabled).map((m) => m.ym), ['2026-12']);
});

test('pickerMonths: ano passado todo habilitado, ano futuro todo desabilitado', () => {
  assert.ok(pickerMonths(2025, '2026-11', '2026-11').every((m) => !m.disabled && !m.shown && !m.current));
  assert.ok(pickerMonths(2027, '2026-11', '2026-11').every((m) => m.disabled));
});

test('canGoNextYear: a seta do ano para no ano de hoje', () => {
  assert.equal(canGoNextYear(2025, '2026-11'), true);
  assert.equal(canGoNextYear(2026, '2026-11'), false);
  assert.equal(canGoNextYear(2027, '2026-11'), false);
});

test('stepFocus: ±1 na linha e ±3 entre linhas, pulando os desabilitados e parando na borda', () => {
  const off = Array.from({ length: 12 }, (_, i) => i >= 10); // nov e dez desabilitados
  assert.equal(stepFocus(0, 1, off), 1);
  assert.equal(stepFocus(0, -1, off), 0); // borda: fica
  assert.equal(stepFocus(9, 1, off), 9); // só desabilitados à frente: fica
  assert.equal(stepFocus(4, 3, off), 7);
  assert.equal(stepFocus(7, 3, off), 7); // out (10) desabilitado e fora da grade depois: fica
  assert.equal(stepFocus(7, -3, off), 4);
  const holes = [false, true, true, false, false, false, false, false, false, false, false, false];
  assert.equal(stepFocus(0, 1, holes), 3); // pula fev e mar
  assert.equal(stepFocus(3, -1, holes), 0);
});
