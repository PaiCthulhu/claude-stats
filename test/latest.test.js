import test from 'node:test';
import assert from 'node:assert/strict';
import { createLatest } from '../public/js/latest.js';

// Trocar de conta rápido (A → B): a resposta de A que chega depois não pode desenhar por cima de B.
test('createLatest: só a carga mais recente continua valendo', () => {
  const latest = createLatest();
  const a = latest.begin();
  assert.equal(a(), true);
  const b = latest.begin();
  assert.equal(a(), false);
  assert.equal(b(), true);
});
