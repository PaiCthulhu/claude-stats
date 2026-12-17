import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { weekRange, dayRange } from '../src/time.js';
import {
  subscriptionTokens, completeTokens, lineTokens, costUSD, pctIncrements, sumPct, pctGap, hasExtraUsage,
  pctWindows, fitPctRates, estimatePct,
} from '../src/metrics.js';
import { FIXTURE_CONFIG } from './helpers.js';

const cfg = loadConfig(FIXTURE_CONFIG);
const L = (s) => Date.parse(s + '-03:00');
const S = (d, h, weekPct, extra) => ({ t: L(`2026-10-${d}T${h}:00`), weekPct, extra });

test('tokens', () => {
  const u = { input_tokens: 2, output_tokens: 1759, cache_read_input_tokens: 33330, cache_creation_input_tokens: 32788 };
  assert.equal(subscriptionTokens(u, 0.1), 37882);
  assert.equal(completeTokens(u), 67879);
  assert.equal(lineTokens(u), 67879);
  assert.equal(completeTokens({ input_tokens: null, output_tokens: 5 }), 5);
});

test('costUSD', () => {
  const v = costUSD(cfg, 'claude-opus-5-5', { input: 1e6, output: 1e6, cacheRead: 1e6, cacheCreation: 2e6, cache1h: 1e6 });
  assert.ok(Math.abs(v - 37.2) < 1e-9);
  assert.equal(costUSD(cfg, 'modelo-x', { input: 1 }), null);
});

const serie = [
  S('05', '07:00', 80), S('06', '10:00', 10), S('06', '11:00', 15), S('06', '11:10', 14), S('06', '12:00', 16),
  S('11', '12:00', 95), S('11', '13:00', 41), S('11', '14:00', 50), S('12', '09:00', 7),
];

test('pctIncrements e sumPct na semana de 05/10', () => {
  // 14 depois de 15 é oscilação (queda menor que minDropToRebase); 41 depois de 95 é reset e conta inteiro.
  const incs = pctIncrements([...serie].reverse(), cfg);
  assert.deepEqual(incs.map((i) => i.inc), [0, 10, 5, 0, 1, 79, 41, 9, 7]);
  const w = weekRange('2026-10-05', cfg);
  assert.deepEqual(sumPct(incs, w.startMs, w.endMs), { byPlan: { '5x': 145 } });
  const d = dayRange('2026-10-11', cfg.timezone);
  assert.deepEqual(sumPct(incs, d.startMs, d.endMs), { byPlan: { '5x': 129 } });
  const w0 = weekRange('2026-09-28', cfg);
  assert.equal(sumPct(incs, w0.startMs, w0.endMs), null);
  assert.equal(sumPct([], 0, 1), null);
});

test('sumPct: dia sem amostra é null; dia com amostras e sem aumento é 0 por plano', () => {
  const incs = pctIncrements(serie, cfg);
  const d7 = dayRange('2026-10-07', cfg.timezone);
  assert.equal(sumPct(incs, d7.startMs, d7.endMs), null);
  const flat = pctIncrements([S('19', '22:00', 5), S('20', '10:00', 5), S('20', '11:00', 5)], cfg);
  const d20 = dayRange('2026-10-20', cfg.timezone);
  assert.deepEqual(sumPct(flat, d20.startMs, d20.endMs), { byPlan: { '20x': 0 } });
});

test('pctGap: primeira amostra do dia vem depois de uma lacuna', () => {
  // 06/10 18:00 em 10%; nada em 07/10; 08/10 12:00 em 38%: o +28 cobre desde 06/10.
  const incs = pctIncrements([S('06', '18:00', 10), S('08', '12:00', 38), S('08', '13:00', 40)], cfg);
  const d7 = dayRange('2026-10-07', cfg.timezone);
  const d8 = dayRange('2026-10-08', cfg.timezone);
  assert.equal(sumPct(incs, d7.startMs, d7.endMs), null);
  assert.deepEqual(sumPct(incs, d8.startMs, d8.endMs), { byPlan: { '5x': 30 } });
  assert.equal(pctGap(incs, d8.startMs, d8.endMs), true);
  assert.equal(pctGap(incs, d7.startMs, d7.endMs), false);
});

test('pctGap: primeira amostra sem aumento ou que começa no reset não marca', () => {
  const d6 = dayRange('2026-10-06', cfg.timezone);
  const quiet = pctIncrements([S('05', '23:50', 10), S('06', '00:05', 10), S('06', '12:00', 15)], cfg);
  assert.equal(pctGap(quiet, d6.startMs, d6.endMs), false);
  // Domingo 25/10 23:11 em 30%; a próxima leitura é segunda 26/10 22:38 em 9%, já na semana nova:
  // o aumento conta a partir do reset de 26/10 08:00, que fica dentro do dia.
  const reset = pctIncrements([S('25', '23:11', 30), S('26', '22:38', 9)], cfg);
  const d26 = dayRange('2026-10-26', cfg.timezone);
  assert.deepEqual(sumPct(reset, d26.startMs, d26.endMs), { byPlan: { '20x': 9 } });
  assert.equal(pctGap(reset, d26.startMs, d26.endMs), false);
});

test('reset do limite no meio da semana: a primeira leitura depois dele conta inteira, desde a anterior', () => {
  // Como em 05/12/2026: 100% às 16:50 e 1% às 17:05, na mesma semana.
  const incs = pctIncrements([
    S('25', '20:00', 30), S('26', '09:00', 0), S('27', '16:50', 100), S('27', '17:05', 1), S('27', '17:20', 2),
  ], cfg);
  assert.deepEqual(incs.map((i) => i.inc), [0, 0, 100, 1, 1]);
  assert.equal(incs[3].from, L('2026-10-27T16:50'));
  const w = weekRange('2026-10-26', cfg);
  assert.deepEqual(sumPct(incs, w.startMs, w.endMs), { byPlan: { '20x': 102 } });
  // Sem a leitura das 17:20, os 100 e o 1 de depois do reset somam 101.
  const d = dayRange('2026-10-27', cfg.timezone);
  assert.deepEqual(sumPct(incs.slice(0, 4), d.startMs, d.endMs), { byPlan: { '20x': 101 } });
  // Queda menor que minDropToRebase continua oscilação: 100 → 98 não soma, e a volta a 100 também não.
  const osc = pctIncrements([S('26', '09:00', 0), S('27', '16:50', 100), S('27', '17:05', 98), S('27', '17:20', 100)], cfg);
  assert.deepEqual(osc.map((i) => i.inc), [0, 100, 0, 0]);
});

// Leitura do probe, que traz também a barra semanal do Fable.
const F = (d, h, weekPct, weekFablePct) => ({ ...S(d, h, weekPct), weekFablePct });

test('redefinição do Fable: a queda devolve a parte do Fable e a leitura depois dela não soma', () => {
  // Como em 08/12/2026: probe em 68% (Fable 97%), Desktop em 70%, probe em 20% (Fable 0%), tudo na mesma semana.
  const incs = pctIncrements([
    F('25', '20:00', 30, 10), F('26', '09:00', 0, 0), F('27', '10:58', 68, 97), S('27', '11:10', 70), F('27', '11:13', 20, 0),
    F('27', '11:28', 21, 4),
  ], cfg);
  assert.deepEqual(incs.map((i) => i.inc), [0, 0, 68, 2, 0, 1]);
  const w = weekRange('2026-10-26', cfg);
  assert.deepEqual(sumPct(incs, w.startMs, w.endMs), { byPlan: { '20x': 71 } });
});

test('redefinição do Fable vista primeiro por uma leitura sem a barra do Fable: vale a do probe seguinte', () => {
  const antes = [F('26', '09:00', 0, 0), F('27', '10:58', 68, 97), S('27', '11:10', 20)];
  // Enquanto o probe não lê a barra do Fable de depois, a queda conta como reset.
  assert.deepEqual(pctIncrements(antes, cfg).map((i) => i.inc), [0, 68, 20]);
  assert.deepEqual(pctIncrements([...antes, F('27', '11:13', 20, 0)], cfg).map((i) => i.inc), [0, 68, 0, 0]);
  // A barra do Fable seguiu em 97%: não foi redefinição do Fable.
  assert.deepEqual(pctIncrements([...antes, F('28', '11:13', 20, 97), F('29', '11:13', 21, 97)], cfg).map((i) => i.inc), [0, 68, 20, 0, 1]);
  // A barra do Fable da semana seguinte (segunda 02/11, depois do reset das 08:00) não vale para a queda desta.
  const semanaSeguinte = { t: L('2026-11-02T09:00'), weekPct: 1, weekFablePct: 0 };
  assert.deepEqual(pctIncrements([...antes, semanaSeguinte], cfg).map((i) => i.inc), [0, 68, 20, 1]);
});

test('queda sem a barra do Fable cair, ou maior que a queda dela, é reset e conta inteira', () => {
  // A barra do Fable parada: reset do limite inteiro.
  assert.deepEqual(pctIncrements([F('26', '09:00', 0, 0), F('27', '16:50', 100, 0), F('27', '17:05', 1, 0)], cfg).map((i) => i.inc), [0, 100, 1]);
  // O % geral caiu 54 e a barra do Fable 25: a devolução do Fable não explica a queda.
  assert.deepEqual(pctIncrements([F('26', '09:00', 0, 0), F('27', '12:00', 95, 30), F('28', '13:00', 41, 5)], cfg).map((i) => i.inc), [0, 95, 41]);
  // A barra do Fable de antes é a da semana e do plano correntes: a da semana anterior não vale.
  assert.deepEqual(pctIncrements([F('25', '20:00', 60, 90), S('26', '09:00', 30), F('26', '09:10', 20, 0)], cfg).map((i) => i.inc), [0, 30, 20]);
});

test('amostra sem weekPct é ignorada', () => {
  const incs = pctIncrements([S('06', '10:00', 10), S('06', '11:00', null), S('06', '12:00', 12)], cfg);
  assert.deepEqual(incs.map((i) => i.inc), [0, 2]);
});

test('troca de plano', () => {
  const incs = pctIncrements([
    S('16', '20:00', 85), S('17', '10:00', 90), S('17', '15:00', 100), S('17', '15:20', 0), S('17', '18:00', 3),
  ], cfg);
  const d = dayRange('2026-10-17', cfg.timezone);
  assert.deepEqual(sumPct(incs, d.startMs, d.endMs), { byPlan: { '5x': 15, '20x': 3 } });
});

test('troca de plano rebasea a série: a primeira leitura do plano novo conta inteira', () => {
  // 5x em 20%; a primeira leitura do 20x (troca às 15:15) está em 30%: são 30 do 20x, não +10.
  const incs = pctIncrements([S('16', '20:00', 18), S('17', '10:00', 20), S('17', '16:00', 30), S('17', '17:00', 32)], cfg);
  assert.deepEqual(incs.map((i) => [i.plan, i.inc]), [['5x', 0], ['5x', 2], ['20x', 30], ['20x', 2]]);
  assert.equal(incs[2].from, L('2026-10-17T15:15'));
  const d = dayRange('2026-10-17', cfg.timezone);
  assert.deepEqual(sumPct(incs, d.startMs, d.endMs), { byPlan: { '5x': 2, '20x': 32 } });
  // Sem leitura entre a troca e o dia seguinte: o aumento cobre desde a troca, antes do dia 18.
  const late = pctIncrements([S('17', '10:00', 20), S('18', '10:00', 30)], cfg);
  const d18 = dayRange('2026-10-18', cfg.timezone);
  assert.deepEqual(sumPct(late, d18.startMs, d18.endMs), { byPlan: { '20x': 30 } });
  assert.equal(pctGap(late, d18.startMs, d18.endMs), true);
});

test('uso extra', () => {
  const d = dayRange('2026-10-17', cfg.timezone);
  const a = pctIncrements([S('17', '10:00', 1, 0), S('17', '11:00', 2, 54)], cfg);
  assert.equal(hasExtraUsage(a, d.startMs, d.endMs), true);
  const b = pctIncrements([S('17', '10:00', 1, 0), S('17', '11:00', 2, 0)], cfg);
  assert.equal(hasExtraUsage(b, d.startMs, d.endMs), false);
});

test('uso extra: amostra sem extra no meio não perde a referência', () => {
  const d = dayRange('2026-10-17', cfg.timezone);
  const incs = pctIncrements([S('17', '10:00', 1, 0), S('17', '11:00', 2, null), S('17', '12:00', 3, 54)], cfg);
  assert.equal(hasExtraUsage(incs, d.startMs, d.endMs), true);
});

const ecfg = { ...cfg, pct: { ...cfg.pct, estimate: { minRise: 5, minWindows: 2 } } };

test('pctWindows: janela fecha ao subir minRise pontos e recomeça em queda, uso extra, semana e plano', () => {
  const samples = [
    S('17', '10:00', 90), S('17', '15:00', 96), // 5x
    S('17', '15:20', 0), S('17', '18:00', 6), // troca de plano em 17/10 15:15: recomeça
    S('20', '10:00', 10), S('20', '12:00', 13), S('20', '14:00', 16),
    S('20', '15:00', 15), // queda: recomeça aqui
    S('20', '18:00', 21),
    S('21', '10:00', 30, 5), // primeiro extra conhecido não quebra
    S('21', '12:00', 40, 7), // extra subiu: recomeça aqui
    S('26', '07:00', 50),
    S('26', '09:00', 3), S('26', '12:00', 9), // reset de 26/10 08:00
  ];
  const w = pctWindows([...samples].reverse(), ecfg);
  const t = (d, h) => L(`2026-10-${d}T${h}:00`);
  assert.deepEqual(w, [
    { from: t('17', '10:00'), to: t('17', '15:00'), rise: 6, plan: '5x' },
    { from: t('17', '15:20'), to: t('17', '18:00'), rise: 6, plan: '20x' },
    { from: t('20', '10:00'), to: t('20', '14:00'), rise: 6, plan: '20x' },
    { from: t('20', '15:00'), to: t('20', '18:00'), rise: 6, plan: '20x' },
    { from: t('20', '18:00'), to: t('21', '10:00'), rise: 9, plan: '20x' },
    { from: t('21', '12:00'), to: t('26', '07:00'), rise: 10, plan: '20x' },
    { from: t('26', '09:00'), to: t('26', '12:00'), rise: 6, plan: '20x' },
  ]);
  assert.deepEqual(pctWindows([S('20', '10:00', null), S('20', '11:00', 4)], ecfg), []);
});

test('fitPctRates: Σ aumento ÷ Σ tokens por plano, com mínimo de janelas e erro médio', () => {
  const rates = fitPctRates([
    { plan: '5x', rise: 10, sub: 1000 },
    { plan: '5x', rise: 5, sub: 1000 },
    { plan: '20x', rise: 6, sub: 100 },
    { plan: 'pro', rise: 6, sub: 0 },
    { plan: 'pro', rise: 6, sub: 0 },
  ], 2);
  assert.deepEqual(Object.keys(rates), ['5x']);
  assert.equal(rates['5x'].perToken, 0.0075);
  assert.equal(rates['5x'].windows, 2);
  assert.equal(rates['5x'].err, 0.375);
  assert.deepEqual(fitPctRates([], 1), {});
});

test('estimatePct: tokens vezes a taxa; null se algum plano não tem taxa', () => {
  const rates = { '5x': { perToken: 0.0075 }, '20x': { perToken: 0.001 } };
  assert.deepEqual(estimatePct({ '5x': 2000 }, rates), { byPlan: { '5x': 15 } });
  assert.deepEqual(estimatePct({ '5x': 2000, '20x': 0 }, rates), { byPlan: { '5x': 15, '20x': 0 } });
  assert.equal(estimatePct({ '5x': 2000, pro: 0 }, rates), null);
  assert.equal(estimatePct({}, rates), null);
});

// ---------- contas: planos que não zeram o % e primeira leitura de conta nova ----------

import { loadAccounts } from '../src/accounts.js';
import { FIXTURE_ACCOUNTS } from './helpers.js';

const [ACC_A, ACC_B] = loadAccounts(FIXTURE_ACCOUNTS);
const cfgA = { ...cfg, plans: ACC_A.plans, weekReset: ACC_A.weekReset };
const cfgB = { ...cfg, plans: ACC_B.plans, weekReset: ACC_B.weekReset };
const N = (d, hm, weekPct) => ({ t: L(`2026-${d}T${hm}:00`), weekPct });

test('troca de plano com pctContinues (20x → Ultra) mantém a base: o 74 não conta duas vezes', () => {
  const samples = [N('10-31', '13:50', 73), N('10-31', '14:05', 74), N('10-31', '14:20', 74), N('10-31', '14:35', 75)];
  const incs = pctIncrements(samples, cfgA);
  assert.deepEqual(incs.map((i) => [i.inc, i.plan]), [[0, '20x'], [1, '20x'], [0, 'Ultra'], [1, 'Ultra']]);
  const w = weekRange('2026-10-26', cfgA);
  assert.deepEqual(sumPct(incs, samples[0].t, w.endMs), { byPlan: { '20x': 1, Ultra: 1 } });
});

test('troca de plano sem pctContinues (5x → 20x) continua zerando', () => {
  const incs = pctIncrements([N('10-17', '14:56', 100), N('10-17', '16:11', 0), N('10-17', '16:26', 1)], cfgA);
  assert.deepEqual(incs.map((i) => [i.inc, i.plan]), [[0, '5x'], [0, '20x'], [1, '20x']]);
});

test('primeira leitura de conta cujo plano começou na semana conta inteira desde o início do plano', () => {
  const incs = pctIncrements([N('11-06', '14:34', 1), N('11-06', '15:34', 5)], cfgB);
  assert.equal(incs[0].inc, 1);
  assert.equal(incs[0].from, Date.parse('2026-11-06T09:00:00-03:00'));
  const d = dayRange('2026-11-06', 'America/Sao_Paulo');
  assert.deepEqual(sumPct(incs, d.startMs, d.endMs), { byPlan: { Pro: 5 } });
  const before = dayRange('2026-11-05', 'America/Sao_Paulo');
  assert.equal(sumPct(incs, before.startMs, before.endMs), null);
});

test('série de uma conta só (Desktop da a em 100) não infla; a série misturada com a b inflava', () => {
  const onlyA = [N('11-05', '23:00', 100), N('11-06', '14:42', 100), N('11-06', '14:57', 100), N('11-06', '15:12', 100)];
  const d = dayRange('2026-11-06', 'America/Sao_Paulo');
  assert.deepEqual(sumPct(pctIncrements(onlyA, cfgA), d.startMs, d.endMs), { byPlan: { Ultra: 0 } });
  const mixed = [N('11-06', '14:34', 1), ...onlyA, N('11-06', '14:49', 1), N('11-06', '15:04', 1)].sort((a, b) => a.t - b.t);
  assert.ok(sumPct(pctIncrements(mixed, cfgA), d.startMs, d.endMs).byPlan.Ultra > 100, 'o bug que a separação resolve');
});

test('pctWindows descarta janela em que a conta não estava ativa', () => {
  const samples = [N('11-03', '10:00', 10), N('11-03', '12:00', 20), N('11-03', '14:00', 30)];
  assert.equal(pctWindows(samples, cfgA).length, 2);
  const inactiveFrom = L('2026-11-03T11:00:00');
  const isActive = (from, to) => to <= inactiveFrom;
  assert.equal(pctWindows(samples, cfgA, isActive).length, 0);
});
