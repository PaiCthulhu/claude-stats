import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, normalizeCredits } from '../src/config.js';
import {
  parseResetText, dayKey, utcDayKey, monthKey, weekStartMs, weekKey, weekRange, dayRange, monthRange,
  planAt, plansInRange, planChanges, isWeekKey,
  cycleStartMs, cycleKey, cycleRange, nextCycleKey, creditAt,
} from '../src/time.js';
import { FIXTURE_CONFIG } from './helpers.js';

const cfg = loadConfig(FIXTURE_CONFIG);
const L = (s) => Date.parse(s + '-03:00');

test('weekStartMs: antes e no instante do reset', () => {
  assert.equal(weekStartMs(L('2026-11-02T07:59:59'), cfg), L('2026-10-26T08:00:00'));
  assert.equal(weekStartMs(L('2026-11-02T08:00:00'), cfg), L('2026-11-02T08:00:00'));
});

test('weekKey', () => {
  assert.equal(weekKey(L('2026-10-27T10:00:00'), cfg), '2026-10-26');
});

test('dayKey, utcDayKey e monthKey', () => {
  const t = Date.parse('2026-10-27T01:30:00Z');
  assert.equal(dayKey(t, 'America/Sao_Paulo'), '2026-10-26');
  assert.equal(utcDayKey(t), '2026-10-27');
  assert.equal(monthKey(Date.parse('2026-11-01T01:00:00Z'), 'America/Sao_Paulo'), '2026-10');
});

test('ranges de semana, dia e mês', () => {
  assert.deepEqual(weekRange('2026-10-26', cfg), { startMs: L('2026-10-26T08:00:00'), endMs: L('2026-11-02T08:00:00') });
  assert.deepEqual(dayRange('2026-10-27', cfg.timezone), { startMs: L('2026-10-27T00:00:00'), endMs: L('2026-10-28T00:00:00') });
  assert.deepEqual(monthRange('2026-10', cfg.timezone), { startMs: L('2026-10-01T00:00:00'), endMs: L('2026-11-01T00:00:00') });
});

test('planAt, planChanges e plansInRange', () => {
  assert.equal(planAt(L('2026-10-17T15:10:59'), cfg), '5x');
  assert.equal(planAt(L('2026-10-17T15:15:00'), cfg), '20x');
  assert.deepEqual(planChanges(cfg), [{ t: L('2026-10-17T15:15:00'), from: '5x', to: '20x' }]);
  const r = weekRange('2026-10-12', cfg);
  assert.deepEqual(plansInRange(r.startMs, r.endMs, cfg), ['5x', '20x']);
  const r2 = weekRange('2026-10-26', cfg);
  assert.deepEqual(plansInRange(r2.startMs, r2.endMs, cfg), ['20x']);
});

test('parseResetText: "Nov 6, 7:20pm" no fuso do Brasil', () => {
  const ref = Date.parse('2026-11-06T18:34:59Z');
  assert.equal(parseResetText('Nov 6, 7:20pm', ref, 'America/Sao_Paulo'), Date.parse('2026-11-06T22:20:00Z'));
  assert.equal(parseResetText('Nov 9, 8am', ref, 'America/Sao_Paulo'), Date.parse('2026-11-09T11:00:00Z'));
  assert.equal(parseResetText('Nov 11, 3am', ref, 'America/Sao_Paulo'), Date.parse('2026-11-11T06:00:00Z'));
  assert.equal(parseResetText('Nov 9, 12am', ref, 'America/Sao_Paulo'), Date.parse('2026-11-09T03:00:00Z'));
  assert.equal(parseResetText('Nov 9, 12:30pm', ref, 'America/Sao_Paulo'), Date.parse('2026-11-09T15:30:00Z'));
});

test('parseResetText: virada do ano e texto fora do formato', () => {
  const ref = Date.parse('2026-12-30T12:00:00Z');
  assert.equal(parseResetText('Jan 2, 8am', ref, 'America/Sao_Paulo'), Date.parse('2027-01-02T11:00:00Z'));
  assert.equal(parseResetText('lixo', ref, 'America/Sao_Paulo'), null);
  assert.equal(parseResetText(null, ref, 'America/Sao_Paulo'), null);
  assert.equal(parseResetText('Foo 2, 8am', ref, 'America/Sao_Paulo'), null);
});

test('isWeekKey: só o dia da semana do reset', () => {
  assert.equal(isWeekKey('2026-10-26', cfg), true); // segunda; fixture reseta na segunda
  assert.equal(isWeekKey('2026-10-27', cfg), false);
  assert.equal(isWeekKey('2026-11-04', { ...cfg, weekReset: { weekday: 3, time: '03:00' } }), true);
});

const Z = Date.parse;
const U = { day: 18, time: '00:00', timezone: 'UTC' };

test('cycleStartMs: 18/11 00:00 UTC abre o ciclo novo; 1 ms antes é o anterior', () => {
  assert.equal(cycleStartMs(Z('2026-11-18T00:00:00Z'), U), Z('2026-11-18T00:00:00Z'));
  assert.equal(cycleStartMs(Z('2026-11-18T00:00:00Z') - 1, U), Z('2026-10-18T00:00:00Z'));
});

test('cycleKey e cycleRange: o ciclo 2026-10 vai de 18/10 a 18/11 UTC', () => {
  assert.equal(cycleKey(Z('2026-11-02T15:00:00Z'), U), '2026-10');
  assert.deepEqual(cycleRange('2026-10', U), { startMs: Z('2026-10-18T00:00:00Z'), endMs: Z('2026-11-18T00:00:00Z') });
});

test('dia 28: fevereiro e virada do ano', () => {
  const c = { ...U, day: 28 };
  assert.equal(cycleRange('2027-01', c).endMs, Z('2027-02-28T00:00:00Z'));
  assert.equal(cycleKey(Z('2027-02-27T12:00:00Z'), c), '2027-01');
  assert.equal(nextCycleKey('2026-12'), '2027-01');
});

test('ciclo em fuso local', () => {
  const c = { day: 18, time: '00:00', timezone: 'America/Sao_Paulo' };
  assert.equal(cycleRange('2026-11', c).startMs, Z('2026-11-18T00:00:00-03:00'));
});

test('creditAt: crédito vigente; fora dos períodos, null', () => {
  const cr = normalizeCredits([
    { usd: 200, from: '2026-10-18T00:00:00Z', to: '2027-01-18T00:00:00Z' },
    { usd: 300, from: '2027-01-18T00:00:00Z', to: null },
  ]);
  assert.equal(creditAt(Z('2026-11-01T00:00:00Z'), cr), 200);
  assert.equal(creditAt(Z('2027-02-01T00:00:00Z'), cr), 300);
  assert.equal(creditAt(Z('2026-10-01T00:00:00Z'), cr), null);
});
