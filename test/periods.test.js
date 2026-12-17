import test from 'node:test';
import assert from 'node:assert/strict';
import { isEmptyPeriod, visiblePoints } from '../public/js/periods.js';

const base = { sub: 0, complete: 0, stat: 0, usd: 0, pct: null, pctEst: null, extraUsage: false };

test('isEmptyPeriod: sem tokens e sem aumento do % é vazio', () => {
  assert.equal(isEmptyPeriod(base), true);
  assert.equal(isEmptyPeriod({ ...base, pct: { byPlan: { Ultra: 0 } } }), true); // leitura sem aumento
  assert.equal(isEmptyPeriod({ ...base, pctEst: { byPlan: { Pro: 0 } } }), true);
});

test('isEmptyPeriod: qualquer sinal de uso mantém o período', () => {
  assert.equal(isEmptyPeriod({ ...base, sub: 5, complete: 10 }), false);
  assert.equal(isEmptyPeriod({ ...base, stat: 10 }), false);
  assert.equal(isEmptyPeriod({ ...base, pct: { byPlan: { Ultra: 2 } } }), false); // uso em outra máquina
  assert.equal(isEmptyPeriod({ ...base, extraUsage: true }), false);
  assert.equal(isEmptyPeriod({ ...base, sub: null, complete: null }), false); // dia incompleto: o stats-cache viu uso
});

test('visiblePoints: tira os vazios só quando pedido, mantendo a ordem', () => {
  const pts = [{ ...base, key: 'a' }, { ...base, key: 'b', complete: 1 }, { ...base, key: 'c' }, { ...base, key: 'd', stat: 3 }];
  assert.deepEqual(visiblePoints(pts, true).map((p) => p.key), ['b', 'd']);
  assert.equal(visiblePoints(pts, false), pts);
});
