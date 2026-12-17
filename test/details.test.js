import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineQuery } from '../public/js/details.js';

test('timelineQuery: "completo" saiu das linhas e do mostrar', () => {
  assert.deepEqual([...timelineQuery('?lines=pct,complete,usd').lines], ['pct', 'usd']);
  assert.equal(timelineQuery('?show=complete').show, 'tokens');
  assert.equal(timelineQuery('?show=sub').show, 'tokens');
  assert.equal(timelineQuery('?show=usd').show, 'usd');
  assert.equal(timelineQuery('').show, 'tokens');
  assert.deepEqual([...timelineQuery('').lines], ['pct', 'est']);
});

test('timelineQuery: o resto da URL como antes', () => {
  const q = timelineQuery('?gran=day&range=all&rows=50&empty=show');
  assert.equal(q.gran, 'day');
  assert.equal(q.range, 'all');
  assert.equal(q.hideEmpty, false);
  assert.equal(timelineQuery('').gran, 'week');
  assert.equal(timelineQuery('?gran=xyz').gran, 'week');
  assert.equal(timelineQuery('').hideEmpty, true);
});
