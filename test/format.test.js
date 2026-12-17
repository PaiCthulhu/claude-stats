import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTokens, formatUSD, formatPct, weekMark, formatDelta, modelName, pctSinceText, periodMark, pctOrEst, pctRateRows,
  weekResetText, resetAtText, sessionText, cumText, localDateKey, weekTitle, weekSpanText, cycleText, accountPctRows,
  accountPlans, formatCreditPct, partsWith, extraUsageText, periodPct,
} from '../public/js/format.js';

test('formatTokens: bi, mi, mil, inteiro e desconhecido', () => {
  assert.equal(formatTokens(184_000_000), '184 mi');
  assert.equal(formatTokens(8_400_000), '8,4 mi');
  assert.equal(formatTokens(1_900_000_000), '1,9 bi');
  assert.equal(formatTokens(12_000_000_000), '12 bi');
  assert.equal(formatTokens(8_400), '8,4 mil');
  assert.equal(formatTokens(12_000), '12 mil');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(null), '—');
  assert.equal(formatTokens(undefined), '—');
});

test('formatUSD: sem centavos a partir de 100', () => {
  assert.equal(formatUSD(1870), 'US$ 1.870');
  assert.equal(formatUSD(100), 'US$ 100');
  assert.equal(formatUSD(12.345), 'US$ 12,35');
  assert.equal(formatUSD(0), 'US$ 0,00');
  assert.equal(formatUSD(null), '—');
});

test('formatPct: um plano, dois planos e nulo', () => {
  assert.equal(formatPct(null, ['5x', '20x']), '—');
  assert.equal(formatPct({ byPlan: { '20x': 312 } }, ['5x', '20x']), '312%');
  assert.equal(formatPct({ byPlan: { '5x': 180, '20x': 130 } }, ['5x', '20x']), '5x: 180% · 20x: 130%');
  assert.equal(formatPct({ byPlan: { '20x': 130, '5x': 180 } }, ['5x', '20x']), '5x: 180% · 20x: 130%');
});

test('weekMark: misto, plano antigo e plano atual', () => {
  assert.equal(weekMark({ plans: ['5x'], mixed: false }, '20x'), '(5x)');
  assert.equal(weekMark({ plans: ['5x', '20x'], mixed: true }, '20x'), '(misto)');
  assert.equal(weekMark({ plans: ['20x'], mixed: false }, '20x'), '');
});

test('formatDelta: sinal, menos tipográfico e base zero', () => {
  assert.equal(formatDelta(112, 100), '+12%');
  assert.equal(formatDelta(92, 100), '−8%');
  assert.equal(formatDelta(100, 100), '0%');
  assert.equal(formatDelta(5, 0), '—');
  assert.equal(formatDelta(5, null), '—');
  assert.equal(formatDelta(null, 5), '—');
});

test('modelName: nome legível a partir do id', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-sonnet-4-6-20251001'), 'Sonnet 4.6');
  assert.equal(modelName('algo-desconhecido'), 'algo-desconhecido');
  assert.equal(modelName(null), '—');
});

test('formatTokens: arredondamento na fronteira sobe de faixa', () => {
  assert.equal(formatTokens(999_600), '1 mi');
  assert.equal(formatTokens(999_600_000), '1 bi');
  assert.equal(formatTokens(999_400), '999 mil');
});

test('formatUSD: arredondamento na fronteira de 100', () => {
  assert.equal(formatUSD(99.996), 'US$ 100');
});

test('pctSinceText: data da primeira leitura do %, ou aviso de que ainda não há', () => {
  // Hora local, para o teste não depender do fuso da máquina.
  assert.equal(pctSinceText(new Date(2026, 8, 27, 14, 55).getTime()), 'Não há % oficial antes de 27/09/2026.');
  assert.equal(pctSinceText(null), 'Ainda não há leitura do %.');
});

test('periodMark: * só no período em andamento ou no dia sem transcripts', () => {
  const now = 1000;
  assert.deepEqual(periodMark({ endMs: 2000, sub: 5, complete: 7 }, 'week', now), { text: ' *', title: 'período em andamento' });
  assert.deepEqual(periodMark({ endMs: 2000, sub: null, complete: null }, 'day', now), { text: ' *', title: 'período em andamento' });
  const inc = periodMark({ endMs: 500, sub: null, complete: null }, 'day', now);
  assert.equal(inc.text, ' *');
  assert.match(inc.title, /incompleto/);
  // Dia passado sem uso (0) e semana fechada não ganham marca.
  assert.equal(periodMark({ endMs: 500, sub: 0, complete: 0 }, 'day', now), null);
  assert.equal(periodMark({ endMs: 500, sub: 10, complete: 12 }, 'week', now), null);
  assert.equal(periodMark({ endMs: 500, sub: 10, complete: 12 }, 'month', now), null);
});

test('formatPct: período coberto sem aumento é 0%, sem cobertura é traço', () => {
  assert.equal(formatPct({ byPlan: {} }, ['5x', '20x']), '0%');
  assert.equal(formatPct(null, ['5x', '20x']), '—');
});

test('pctOrEst: o oficial quando há leitura, senão o estimado com ≈', () => {
  const order = ['5x', '20x'];
  assert.deepEqual(pctOrEst(null, { byPlan: { '5x': 87.5 } }, order), { text: '≈88%', est: true });
  assert.deepEqual(pctOrEst({ byPlan: { '5x': 3 } }, { byPlan: { '5x': 5 } }, order), { text: '3%', est: false });
  assert.deepEqual(pctOrEst({ byPlan: {} }, { byPlan: { '5x': 5 } }, order), { text: '0%', est: false });
  assert.deepEqual(pctOrEst(null, { byPlan: { '20x': 0, '5x': 10 } }, order), { text: '≈5x: 10% · 20x: 0%', est: true });
  assert.deepEqual(pctOrEst(null, null, order), { text: '—', est: false });
});

test('pctRateRows: taxa de cada plano formatada, do menor plano para o maior, ou lista vazia sem taxas', () => {
  const rates = {
    Ultra: { tokensPerPct: 3040000, windows: 35, err: 0.16 },
    '20x': { tokensPerPct: 3011114, windows: 16, err: 0.098 },
    Max: { tokensPerPct: 1610000, windows: 19, err: 0.09 },
    '5x': { tokensPerPct: 1577301, windows: 41, err: 0.085 },
  };
  // Ordem de tokens por 1%, não a da lista de planos da conta.
  assert.deepEqual(pctRateRows(rates).map((r) => r.plan), ['5x', 'Max', '20x', 'Ultra']);
  assert.deepEqual(pctRateRows(rates)[0], { plan: '5x', perPct: '1,6 mi', windows: '41', err: '9%' });
  assert.deepEqual(pctRateRows(rates)[2], { plan: '20x', perPct: '3 mi', windows: '16', err: '10%' });
  // Mesma taxa: desempate pelo nome.
  const tie = { b: { tokensPerPct: 5, windows: 1, err: 0 }, a: { tokensPerPct: 5, windows: 1, err: 0 } };
  assert.deepEqual(pctRateRows(tie).map((r) => r.plan), ['a', 'b']);
  assert.deepEqual(pctRateRows({}), []);
  assert.deepEqual(pctRateRows(undefined), []);
});

test('localDateKey: data civil local em AAAA-MM-DD', () => {
  // Hora local, para o teste não depender do fuso da máquina.
  assert.equal(localDateKey(new Date(2026, 10, 6, 23, 59).getTime()), '2026-11-06');
  assert.equal(localDateKey(new Date(2027, 0, 1, 0, 0).getTime()), '2027-01-01');
});

test('weekResetText: segunda 08h e quarta 03h', () => {
  assert.equal(weekResetText({ weekday: 1, time: '08:00' }), 'segunda 08h a segunda 08h');
  assert.equal(weekResetText({ weekday: 3, time: '03:00' }), 'quarta 03h a quarta 03h');
  assert.equal(weekResetText({ weekday: 7, time: '08:30' }), 'domingo 08:30 a domingo 08:30');
});

test('cumText: % acumulado na semana; a troca de plano mostra os dois planos e o reset os dois valores', () => {
  const c = (seg, value, est = false) => ({ seg, plan: seg.split('|')[1], value, est });
  assert.equal(cumText({ cum: [c('w|Ultra', 41.4)] }), '41%');
  assert.equal(cumText({ cum: [c('w|20x', 75), c('w|Ultra', 21.2)] }), '20x 75% → Ultra 21%');
  assert.equal(cumText({ cum: [c('a|Ultra', 98), c('b|Ultra', 3, true)] }), '98% → ≈3%');
  assert.equal(cumText({ cum: [] }), '—');
  assert.equal(cumText({}), '—');
});

test('resetAtText: o instante do reset, para a legenda do calendário', () => {
  assert.equal(resetAtText({ weekday: 1, time: '08:00' }), 'segunda 08h');
  assert.equal(resetAtText({ weekday: 7, time: '08:30' }), 'domingo 08:30');
  assert.equal(resetAtText(null), '');
});

test('sessionText: % da sessão de 5h, com o horário do reset quando houver', () => {
  const reset = new Date(2026, 10, 6, 19, 20).getTime();
  assert.equal(sessionText({ pct: 32, resetMs: reset, t: reset - 3_600_000 }), '32% · zera 19:20');
  assert.equal(sessionText({ pct: 7, resetMs: null, t: 0 }), '7%');
  assert.equal(sessionText(null), null);
});

test('weekTitle: do dia do reset ao dia do reset seguinte', () => {
  assert.equal(weekTitle('2026-11-09'), 'Semana de 09/11 a 16/11');
  assert.equal(weekTitle('2026-12-28'), 'Semana de 28/12 a 04/01');
});

test('weekSpanText: o intervalo exato, de reset a reset', () => {
  const a = new Date(2026, 10, 9, 8, 0).getTime();
  const b = new Date(2026, 10, 16, 8, 0).getTime();
  assert.equal(weekSpanText(a, b), 'de seg 09/11 08h até seg 16/11 08h');
});

const ALL_PARTS = [
  { id: 'a', label: 'trabalho', kind: 'account', pct: { byPlan: { Ultra: 15 } }, pctEst: null, plans: ['Ultra'], mixed: false },
  { id: 'b', label: 'pessoal', kind: 'account', pct: null, pctEst: { byPlan: { Max: 2 } }, plans: ['Max'], mixed: false },
  { id: 'c', label: 'nova', kind: 'account', pct: null, pctEst: null, plans: [], mixed: false },
  { id: 'apikey', label: 'API key', kind: 'apikey', pct: null, pctEst: null, plans: [], mixed: false },
];

test('accountPctRows: só contas com plano, oficial ou ≈, sem a API key', () => {
  assert.deepEqual(accountPctRows(ALL_PARTS, ['Max', 'Ultra']), [
    { id: 'a', label: 'trabalho', text: '15%', est: false },
    { id: 'b', label: 'pessoal', text: '≈2%', est: true },
  ]);
});

test('accountPctRows: conta com plano e sem leitura nem estimativa é traço; período misto é marcado', () => {
  const sem = [{ id: 'a', label: 'x', kind: 'account', pct: null, pctEst: null, plans: ['Max'], mixed: false }];
  assert.equal(accountPctRows(sem, ['Max'])[0].text, '—');
  const misto = [{ id: 'a', label: 'x', kind: 'account', pct: { byPlan: { '20x': 70, Ultra: 5 } }, pctEst: null, plans: ['20x', 'Ultra'], mixed: true }];
  assert.equal(accountPctRows(misto, ['20x', 'Ultra'])[0].text, '20x: 70% · Ultra: 5% (misto)');
});

test('partsWith: rótulos das partes com a marca pedida, na ordem delas; nenhuma é null', () => {
  const parts = [
    { label: 'trabalho', extraUsage: true, pctGap: false },
    { label: 'pessoal', extraUsage: false, pctGap: true },
    { label: 'API key', extraUsage: true },
  ];
  assert.equal(partsWith(parts, 'extraUsage'), 'trabalho, API key');
  assert.equal(partsWith(parts, 'pctGap'), 'pessoal');
  assert.equal(partsWith(parts, 'outra'), null);
  assert.equal(partsWith(undefined, 'extraUsage'), null);
});

test('extraUsageText: na Todas diz de quem é o uso extra; nas outras visões fica igual', () => {
  const parts = [{ label: 'trabalho', extraUsage: false }, { label: 'pessoal', extraUsage: true }];
  assert.equal(extraUsageText('uso extra no período', parts), 'uso extra no período (pessoal)');
  assert.equal(extraUsageText('uso extra no período', undefined), 'uso extra no período');
  assert.equal(extraUsageText('uso extra', [{ label: 'trabalho', extraUsage: false }]), 'uso extra');
});

test('accountPctRows: a linha da semana leva o ciclo da conta', () => {
  const cycle = { startMs: 1, endMs: 2 };
  const [row] = accountPctRows([{ ...ALL_PARTS[0], cycle }], ['Max', 'Ultra']);
  assert.deepEqual(row.cycle, cycle);
});

test('semana com leitura parcial: o % sai com ≈ e o título diz o que foi lido e até quando', () => {
  const partial = { byPlan: { Ultra: 50 }, t: new Date(2026, 10, 29, 21, 57).getTime() };
  const w = { pct: null, pctEst: { byPlan: { Ultra: 57.4 } }, pctPartial: partial, plans: ['Ultra'], mixed: false };
  const title = 'leitura oficial: 50%, a última em dom 29/11 21:57; o trecho sem leitura é estimado pelos Tokens de Assinatura';
  assert.deepEqual(periodPct(w, ['Ultra'], 'Ultra'), { text: '≈57%', est: true, title });
  assert.deepEqual(accountPctRows([{ ...w, id: 'a', label: 'trabalho', kind: 'account' }], ['Ultra'], { a: 'Ultra' }),
    [{ id: 'a', label: 'trabalho', text: '≈57%', est: true, title }]);
});

test('cycleText: o intervalo do ciclo e se ele está em curso ou nem começou', () => {
  const cycle = { startMs: new Date(2026, 10, 23, 8).getTime(), endMs: new Date(2026, 10, 30, 8).getTime() };
  const at = (d, h) => new Date(2026, 10, d, h).getTime();
  assert.equal(cycleText(cycle, at(30, 8)), 'ciclo de seg 23/11 08h até seg 30/11 08h');
  assert.equal(cycleText(cycle, at(30, 7)), 'ciclo de seg 23/11 08h até seg 30/11 08h, em curso');
  assert.equal(cycleText(cycle, at(22, 12)), 'ciclo de seg 23/11 08h até seg 30/11 08h, ainda não começou');
});

test('accountPctRows: traço não leva marca de misto', () => {
  const misto = [{ id: 'a', label: 'x', kind: 'account', pct: null, pctEst: null, plans: ['20x', 'Ultra'], mixed: true }];
  assert.equal(accountPctRows(misto, ['20x', 'Ultra'])[0].text, '—');
});

test('accountPlans: o plano vigente de cada conta do topo da Todas', () => {
  assert.deepEqual(accountPlans({ accounts: [{ id: 'a', plan: 'Ultra' }, { id: 'b', plan: 'Max' }] }), { a: 'Ultra', b: 'Max' });
  assert.deepEqual(accountPlans({}), {});
  assert.deepEqual(accountPlans(null), {});
});

test('accountPctRows: com os planos vigentes, o período de um plano que não é o atual da conta leva o plano', () => {
  const part = (over) => ({ id: 'a', label: 'trabalho', kind: 'account', pct: { byPlan: { '20x': 103 } }, pctEst: null, plans: ['20x'], mixed: false, ...over });
  const order = ['20x', 'Ultra'];
  assert.equal(accountPctRows([part()], order, { a: 'Ultra' })[0].text, '103% (20x)');
  assert.equal(accountPctRows([part()], order, { a: '20x' })[0].text, '103%');
  // Conta sem plano vigente (fora do topo): qualquer plano do período é "outro", como no weekMark.
  assert.equal(accountPctRows([part()], order, {})[0].text, '103% (20x)');
  // O estimado leva a marca também; o traço não.
  assert.equal(accountPctRows([part({ pct: null, pctEst: { byPlan: { '20x': 4 } } })], order, { a: 'Ultra' })[0].text, '≈4% (20x)');
  assert.equal(accountPctRows([part({ pct: null })], order, { a: 'Ultra' })[0].text, '—');
  // Misto continua "(misto)", com ou sem os planos vigentes.
  const misto = part({ pct: { byPlan: { '20x': 70, Ultra: 5 } }, plans: ['20x', 'Ultra'], mixed: true });
  assert.equal(accountPctRows([misto], order, { a: 'Ultra' })[0].text, '20x: 70% · Ultra: 5% (misto)');
});

test('periodPct: o % do período com a marca de plano, a mesma regra do calendário e da Todas', () => {
  const week = (over) => ({ pct: { byPlan: { '20x': 94 } }, pctEst: null, plans: ['20x'], mixed: false, ...over });
  const order = ['5x', '20x', 'Ultra'];
  // Plano que não é o vigente da conta vai entre parênteses; o vigente não leva marca.
  assert.deepEqual(periodPct(week(), order, 'Ultra'), { text: '94% (20x)', est: false });
  assert.deepEqual(periodPct(week(), order, '20x'), { text: '94%', est: false });
  // Estimado leva a marca também; o traço não.
  assert.deepEqual(periodPct(week({ pct: null, pctEst: { byPlan: { '20x': 4 } } }), order, 'Ultra'), { text: '≈4% (20x)', est: true });
  assert.deepEqual(periodPct(week({ pct: null }), order, 'Ultra'), { text: '—', est: false });
  // Período que cruza a troca de plano: "(misto)", com ou sem plano vigente.
  const misto = week({ pct: { byPlan: { '20x': 74, Ultra: 21 } }, plans: ['20x', 'Ultra'], mixed: true });
  assert.equal(periodPct(misto, order, 'Ultra').text, '20x: 74% · Ultra: 21% (misto)');
  // Visão sem plano (API key, conta desconhecida): nada de marca.
  assert.deepEqual(periodPct(week({ pct: null, plans: [] }), order, null), { text: '—', est: false });
});

test('formatCreditPct: % do crédito da API, inteiro, com < 1% para o que é quase nada', () => {
  assert.equal(formatCreditPct(null), '—');
  assert.equal(formatCreditPct(undefined), '—');
  assert.equal(formatCreditPct(0), '0%');
  assert.equal(formatCreditPct(0.4), '<1%');
  assert.equal(formatCreditPct(19.6), '20%');
  assert.equal(formatCreditPct(100.08), '100%');
});
