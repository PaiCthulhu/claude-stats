import test from 'node:test';
import assert from 'node:assert/strict';
import { elapsedFraction, meterFill, HOT_PCT } from '../public/js/meter.js';

test('elapsedFraction: quanto da semana já passou, limitado a 0–1', () => {
  assert.equal(elapsedFraction(0, 100, 25), 0.25);
  assert.equal(elapsedFraction(0, 100, -5), 0);
  assert.equal(elapsedFraction(0, 100, 150), 1);
  assert.equal(elapsedFraction(100, 100, 100), 0); // intervalo vazio não divide por zero
});

test('meterFill: largura limitada a 0–100 e alerta a partir do limiar', () => {
  assert.deepEqual(meterFill(6), { width: 6, hot: false });
  assert.deepEqual(meterFill(HOT_PCT), { width: HOT_PCT, hot: true });
  assert.deepEqual(meterFill(112), { width: 100, hot: true });
  assert.deepEqual(meterFill(-3), { width: 0, hot: false });
  assert.deepEqual(meterFill(null), { width: 0, hot: false });
  assert.deepEqual(meterFill(Number.NaN), { width: 0, hot: false });
});
