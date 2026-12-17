import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLineChart, chartWidth, pointValue, partOf, hasPlanTones,
} from '../public/js/line-chart.js';

const DAY = 86400000;
const mk = (i, over = {}) => ({
  key: `k${i}`, label: `d${i}`, startMs: i * DAY, endMs: (i + 1) * DAY,
  sub: 10 * (i + 1), complete: 12 * (i + 1), stat: 9 * (i + 1), usd: i + 1,
  pct: { byPlan: { '5x': 5 * (i + 1) } }, plans: ['5x'], mixed: false, extraUsage: false, ...over,
});
const SERIES = [
  { key: 'sub', axis: 'left', label: 'principal', className: 'ln-sub' },
  { key: 'pct', axis: 'right', label: '%', className: 'ln-pct' },
];
const opts = (points, planChanges = [], series = SERIES) => ({ points, series, width: 800, height: 300, planChanges });
const pathD = (svg, cls) => {
  const m = svg.match(new RegExp(`<path class="[^"]*${cls}[^"]*" d="([^"]*)"`));
  return m ? m[1] : null;
};
const count = (s, re) => (s.match(re) ?? []).length;

test('valor null quebra a linha da série em dois comandos M', () => {
  const pts = [10, null, 30, 40].map((v, i) => mk(i, { sub: v }));
  const d = pathD(buildLineChart(opts(pts)), 'ln-sub');
  assert.equal(count(d, /M/g), 2);
});

test('sem null a série tem um só M', () => {
  const pts = [10, 20, 30, 40].map((v, i) => mk(i, { sub: v }));
  assert.equal(count(pathD(buildLineChart(opts(pts)), 'ln-sub'), /M/g), 1);
});

// Cada período é uma faixa com o ponto no centro (para a coluna do dia caber inteira).
test('troca de plano no meio do período 2 fica no centro dele; no começo, na borda esquerda da faixa', () => {
  const pts = [0, 1, 2, 3].map((i) => mk(i));
  const svg = buildLineChart(opts(pts, [{ t: 1 * DAY + DAY / 2, from: '5x', to: '20x' }]));
  const xs = [...svg.matchAll(/<circle class="dot ln-sub"[^>]* cx="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.equal(xs.length, 4);
  const line = svg.match(/<line class="plan-change" x1="([\d.]+)"/);
  assert.ok(line, 'linha vertical presente');
  assert.ok(Math.abs(Number(line[1]) - xs[1]) < 0.2, `${line[1]} ≈ ${xs[1]}`);
  assert.ok(svg.includes('5x → 20x'));
  const start = Number(buildLineChart(opts(pts, [{ t: 2 * DAY, from: '5x', to: '20x' }])).match(/<line class="plan-change" x1="([\d.]+)"/)[1]);
  assert.ok(Math.abs(start - (xs[1] + xs[2]) / 2) < 0.2, `${start} na divisa entre 1 e 2`);
});

test('faixas: o primeiro e o último ponto ficam meia faixa para dentro do plot, e o svg diz onde', () => {
  const pts = [0, 1, 2, 3].map((i) => mk(i));
  const svg = buildLineChart(opts(pts));
  const xs = [...svg.matchAll(/<circle class="dot ln-sub"[^>]* cx="([\d.]+)"/g)].map((m) => Number(m[1]));
  const dx = (800 - 62 - 50) / 4;
  assert.ok(Math.abs(xs[0] - (62 + dx / 2)) < 0.2);
  assert.ok(Math.abs(xs[3] - (800 - 50 - dx / 2)) < 0.2);
  assert.match(svg, new RegExp(`data-x0="${xs[0].toFixed(1)}" data-dx="${dx.toFixed(4)}"`));
});

test('linha do cursor: x0 + dx × i cai no ponto mesmo no fim de um gráfico longo', () => {
  const pts = Array.from({ length: 90 }, (_, i) => mk(i));
  const svg = buildLineChart(opts(pts));
  const xs = [...svg.matchAll(/<circle class="dot ln-sub"[^>]* cx="([\d.]+)"/g)].map((m) => Number(m[1]));
  const x0 = Number(svg.match(/data-x0="([\d.]+)"/)[1]);
  const dx = Number(svg.match(/data-dx="([\d.]+)"/)[1]);
  assert.ok(Math.abs(x0 + dx * 89 - xs[89]) < 0.2);
});

// ---------- modo dia: colunas do % do dia e linha do % acumulado na semana ----------

const DAILY = { official: true, est: true };
const daily = (points, d = DAILY) => buildLineChart({ points, series: SERIES.slice(0, 1), width: 800, height: 300, daily: d });
const bars = (svg) => [...svg.matchAll(/<rect class="(bar[^"]*)" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)]
  .map((m) => ({ cls: m[1], x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) }));
const labels = (svg) => [...svg.matchAll(/<text class="bar-label"[^>]*>([^<]*)</g)].map((m) => m[1]);

test('modo dia: uma coluna por dia com o % dele, e dia misto empilha um bloco por plano na ordem dos planos', () => {
  const pts = [
    mk(0, { pct: { byPlan: { '5x': 20 } } }),
    mk(1, { mixed: true, plans: ['5x', '20x'], pct: { byPlan: { '20x': 10, '5x': 30 } } }),
  ];
  const b = bars(daily(pts));
  assert.equal(b.length, 3);
  assert.ok(b[1].cls.includes('k0') && b[2].cls.includes('k1'), 'tons por plano');
  // O bloco do 5x (30) fica embaixo, o do 20x (10) por cima, encostado.
  assert.ok(Math.abs(b[1].y - (b[2].y + b[2].h)) < 0.2);
  assert.ok(Math.abs(b[1].h - 3 * b[2].h) < 0.5);
});

test('modo dia: dia só estimado vira coluna est; os interruptores escondem cada tipo', () => {
  const pts = [mk(0), mk(1, { pct: null, pctEst: { byPlan: { '5x': 12 } } })];
  assert.deepEqual(bars(daily(pts)).map((b) => b.cls.includes('est')), [false, true]);
  assert.deepEqual(bars(daily(pts, { official: true, est: false })).map((b) => b.cls.includes('est')), [false]);
  assert.deepEqual(bars(daily(pts, { official: false, est: true })).map((b) => b.cls.includes('est')), [true]);
});

test('modo dia: rótulo só onde cabe na altura e na largura', () => {
  const two = [mk(0, { pct: { byPlan: { '5x': 60 } } }), mk(1, { pct: { byPlan: { '5x': 1 } } })];
  assert.deepEqual(labels(daily(two)), ['60%']); // a coluna de 1% é baixa demais
  const many = Array.from({ length: 120 }, (_, i) => mk(i, { pct: { byPlan: { '5x': 60 } } }));
  assert.deepEqual(labels(daily(many)), []); // 120 colunas: estreitas demais
  assert.deepEqual(labels(daily([mk(0, { pct: null, pctEst: { byPlan: { '5x': 60 } } })])), ['≈60%']);
});

test('modo dia: a linha acumulada liga os pontos do mesmo trecho e o dia da troca tem dois pontos na mesma coluna', () => {
  const cum = (...c) => ({ cum: c.map(([seg, value, est = false]) => ({ seg, plan: seg.split('|')[1], value, est })) });
  const pts = [
    mk(0, cum(['w1|20x', 60])),
    mk(1, cum(['w1|20x', 75], ['w1|Ultra', 21])),
    mk(2, cum(['w1|Ultra', 30, true])),
    mk(3, cum(['w1|Ultra', 35])),
  ];
  const svg = daily(pts);
  const dots = [...svg.matchAll(/<circle class="dot cum (ln-pct|ln-est)"[^>]* cx="([\d.]+)" cy="([\d.]+)"/g)]
    .map((m) => ({ cls: m[1], x: Number(m[2]), y: Number(m[3]) }));
  assert.equal(dots.length, 5);
  assert.equal(dots[1].x, dots[2].x, 'os dois pontos do dia da troca ficam na mesma coluna');
  assert.ok(dots[1].y < dots[2].y, '75 fica acima de 21');
  // 20x: 60→75 sólido. Ultra: 21→30 e 30→35 tracejados (encostam no estimado).
  assert.equal(count(pathD(svg, 'cum ln-pct'), /M/g), 1);
  assert.equal(count(pathD(svg, 'cum ln-est'), /M/g), 2);
  assert.equal(dots[3].cls, 'ln-est');
  // Sem o estimado, os trechos tracejados e o ponto estimado somem.
  const off = daily(pts, { official: true, est: false });
  assert.equal(pathD(off, 'cum ln-est'), null);
  assert.equal(count(off, /<circle class="dot cum ln-est"/g), 0);
});

test('modo dia: o eixo do % cobre a pilha mais alta e a linha acumulada, sem NaN', () => {
  const pts = [mk(0, { pct: { byPlan: { '5x': 30 } }, cum: [{ seg: 'w|5x', plan: '5x', value: 110, est: false }] })];
  const svg = daily(pts);
  const g = svg.match(/<g class="axis-right">([\s\S]*?)<\/g>/)[1];
  const top = Math.max(...[...g.matchAll(/>([\d.]+)%</g)].map((m) => Number(m[1])));
  assert.ok(top >= 110, `teto ${top}`);
  assert.doesNotMatch(daily([]), /NaN|Infinity|undefined/);
});

test('troca fora do período visível não gera linha', () => {
  const pts = [0, 1].map((i) => mk(i));
  const svg = buildLineChart(opts(pts, [{ t: 50 * DAY, from: '5x', to: '20x' }]));
  assert.equal(count(svg, /class="plan-change"/g), 0);
});

test('ponto mixed deixa a série pct com 2 trechos', () => {
  const pts = [0, 1, 2, 3, 4].map((i) => mk(i));
  pts[2] = mk(2, { mixed: true, plans: ['5x', '20x'], pct: { byPlan: { '5x': 3, '20x': 4 } } });
  const d = pathD(buildLineChart(opts(pts)), 'ln-pct');
  assert.equal(count(d, /M/g), 2);
});

test('pct null (sem leitura) também quebra a linha', () => {
  const pts = [0, 1, 2, 3, 4].map((i) => mk(i, i === 1 ? { pct: null } : {}));
  assert.equal(count(pathD(buildLineChart(opts(pts)), 'ln-pct'), /M/g), 2);
});

test('texto vindo dos dados é escapado no SVG', () => {
  const pts = [mk(0, { label: '<b>"x"&' }), mk(1)];
  const svg = buildLineChart(opts(pts, [{ t: 0.5 * DAY, from: '<5x>', to: '"20x"' }]));
  assert.ok(!svg.includes('<b>'));
  assert.ok(svg.includes('&lt;b&gt;&quot;x&quot;&amp;'));
  assert.ok(svg.includes('&lt;5x&gt; → &quot;20x&quot;'));
});

test('marcador de uso extra e eixos', () => {
  const pts = [mk(0), mk(1, { extraUsage: true })];
  const svg = buildLineChart(opts(pts));
  assert.equal(count(svg, /class="xu-mark"/g), 1);
  assert.ok(svg.includes('class="axis-left"'));
  assert.ok(svg.includes('class="axis-right"'));
  assert.match(svg, /^<svg /);
});

test('troca de plano no último período fica dentro do viewBox', () => {
  const pts = [0, 1, 2, 3, 4, 5].map((i) => mk(i));
  const svg = buildLineChart(opts(pts, [{ t: 5.9 * DAY, from: '5x', to: '20x' }]));
  const x = Number(svg.match(/<line class="plan-change" x1="([\d.]+)"/)[1]);
  assert.ok(x <= 800 - 50, `x=${x}`);
  const tx = Number(svg.match(/<text class="plan-label" x="([\d.]+)"/)[1]);
  assert.ok(tx > 0 && tx <= 800, `tx=${tx}`);
  assert.ok(x > Number(svg.match(/cx="([\d.]+)"/g).at(-1).match(/[\d.]+/)[0]) - 1, 'perto do último ponto');
});

test('eixo direito: rótulos do % em passos redondos e na altura da própria escala', () => {
  const pcts = [10, 100, 101, 80];
  const pts = pcts.map((v, i) => mk(i, { sub: [100, 3000, 5000, 7000][i], pct: { byPlan: { '5x': v } } }));
  const svg = buildLineChart(opts(pts));
  const g = svg.match(/<g class="axis-right">([\s\S]*?)<\/g>/)[1];
  const labels = [...g.matchAll(/y="([\d.]+)"[^>]*>([\d.]+)%</g)].map((m) => ({ y: Number(m[1]), v: Number(m[2]) }));
  assert.ok(labels.length >= 3, `${labels.length} rótulos`);
  for (const { v } of labels) {
    assert.equal(v % 25, 0, `${v}% não é múltiplo de 25`);
    assert.doesNotMatch(String(v), /[38]$/);
  }
  assert.ok(labels.at(-1).v >= 101, 'o teto cobre o máximo');
  // O ponto de 100% fica na altura do rótulo "100%" (o texto desce 4 px para centralizar).
  const dots = [...svg.matchAll(/<circle class="dot ln-pct"[^>]* cy="([\d.]+)"/g)].map((m) => Number(m[1]));
  const at100 = labels.find((l) => l.v === 100);
  assert.ok(at100, 'há rótulo de 100%');
  assert.ok(Math.abs(dots[1] - (at100.y - 4)) < 0.2, `${dots[1]} vs ${at100.y - 4}`);
});

test('casos degenerados não geram NaN, Infinity nem undefined', () => {
  const cases = {
    vazia: [],
    unico: [mk(0)],
    zeros: [0, 1, 2].map((i) => mk(i, { sub: 0, pct: { byPlan: { '5x': 0 } } })),
    nulos: [0, 1, 2].map((i) => mk(i, { sub: null, pct: null })),
  };
  for (const [nome, pts] of Object.entries(cases)) {
    const svg = buildLineChart(opts(pts, [{ t: 0.5 * DAY, from: '5x', to: '20x' }]));
    assert.match(svg, /^<svg /, nome);
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/, nome);
  }
});

const EST = [...SERIES, { key: 'pctEst', axis: 'right', label: '≈', className: 'ln-est', bridge: 'pct' }];

test('% estimado: pontilhado encosta no oficial dos dois lados e só os pontos estimados ganham bolinha', () => {
  const pts = [0, 1, 2, 3, 4].map((i) => mk(i, i > 0 && i < 4 ? { pct: null, pctEst: { byPlan: { '5x': 7 } } } : {}));
  const svg = buildLineChart(opts(pts, [], EST));
  const d = pathD(svg, 'ln-est');
  assert.equal(count(d, /M/g), 1);
  assert.equal(count(d, /L/g), 4);
  assert.equal(count(svg, /<circle class="dot ln-est"/g), 3);
  // O oficial só tem os pontos 0 e 4, cada um sozinho.
  assert.equal(count(pathD(svg, 'ln-pct'), /M/g), 2);
});

test('% estimado: dois pontos de ponte seguidos não ligam o pontilhado por cima do oficial', () => {
  const est = { pct: null, pctEst: { byPlan: { '5x': 7 } } };
  const pts = [0, 1, 2, 3].map((i) => mk(i, i === 0 || i === 3 ? est : {}));
  const d = pathD(buildLineChart(opts(pts, [], EST)), 'ln-est');
  assert.equal(count(d, /M/g), 2);
  assert.equal(count(d, /L/g), 2);
});

test('% estimado: período misto não tem valor estimado no gráfico', () => {
  const pts = [0, 1, 2].map((i) => mk(i, {
    pct: null, pctEst: { byPlan: { '5x': 3, '20x': 4 } }, ...(i === 1 ? { mixed: true, plans: ['5x', '20x'] } : {}),
  }));
  assert.equal(count(pathD(buildLineChart(opts(pts, [], EST)), 'ln-est'), /M/g), 2);
});

// ---------- visão Todas: uma linha (ou coluna) por conta ----------

test('pointValue: lê a parte pedida em byAccount', () => {
  const p = mk(0, { byAccount: [{ id: 'a', sub: 7, pct: { byPlan: { Ultra: 3 } }, plans: ['Ultra'], mixed: false }] });
  assert.equal(pointValue(p, 'sub', 'a'), 7);
  assert.equal(pointValue(p, 'pct', 'a'), 3);
  assert.equal(pointValue(p, 'sub', 'zzz'), null);
});

test('série por conta: uma linha por parte', () => {
  const part = (id, sub) => ({ id, label: id, kind: 'account', sub, pct: null, plans: [], mixed: false });
  const pts = [0, 1, 2].map((i) => mk(i, { byAccount: [part('a', 5 + i), part('b', 70 - 10 * i)] }));
  const series = [
    { key: 'sub', account: 'a', className: 'acct-0', axis: 'left' },
    { key: 'sub', account: 'b', className: 'acct-1', axis: 'left' },
  ];
  const svg = buildLineChart(opts(pts, [], series));
  const a = svg.match(/<path class="acct-0" d="([^"]*)"/);
  const b = svg.match(/<path class="acct-1" d="([^"]*)"/);
  assert.ok(a && b, 'uma linha por conta');
  assert.notEqual(a[1], b[1]);
  assert.equal(count(a[1], /[ML]/g), 3);
});

test('modo dia por conta: colunas lado a lado, nunca empilhadas', () => {
  const p = mk(0, {
    pct: null,
    byAccount: [
      { id: 'a', pct: { byPlan: { Ultra: 10 } }, plans: ['Ultra'], mixed: false },
      { id: 'b', pct: { byPlan: { Max: 20 } }, plans: ['Max'], mixed: false },
    ],
  });
  const b = bars(daily([p], { official: true, est: true, accounts: ['a', 'b'] }));
  assert.equal(b.length, 2);
  assert.ok(b[0].cls.startsWith('bar acct-0') && b[1].cls.startsWith('bar acct-1'), 'uma cor por conta');
  assert.notEqual(b[0].x, b[1].x);
  assert.ok(Math.abs(b[0].y + b[0].h - (b[1].y + b[1].h)) < 0.2, 'as duas partem da base');
  assert.ok(Math.abs(b[1].h - 2 * b[0].h) < 0.5, 'a altura é o % da conta, sem somar a outra');
});

test('modo dia por conta: a cor de cada coluna vem de daily.colors, sem coluna vazia reservada', () => {
  const p = mk(0, { pct: null, byAccount: [{ id: 'b', pct: { byPlan: { Max: 20 } }, plans: ['Max'], mixed: false }] });
  const one = bars(daily([p], { official: true, est: true, accounts: ['b'], colors: [1] }));
  assert.equal(one.length, 1);
  assert.ok(one[0].cls.startsWith('bar acct-1'), one[0].cls);
  // Uma conta só: a coluna ocupa a faixa inteira (nada reservado para a conta sem plano).
  const two = bars(daily([p], { official: true, est: true, accounts: ['a', 'b'] }));
  assert.ok(one[0].w > 1.9 * two[0].w, `${one[0].w} vs ${two[0].w}`);
});

test('modo dia por conta: o dia em que a conta mistura planos empilha os planos dela na coluna dela', () => {
  const p = mk(0, {
    pct: null,
    byAccount: [
      { id: 'a', pct: { byPlan: { Ultra: 10, '20x': 30 } }, plans: ['20x', 'Ultra'], mixed: true },
      { id: 'b', pct: { byPlan: { Max: 20 } }, plans: ['Max'], mixed: false },
    ],
  });
  const b = bars(daily([p], { official: true, est: true, accounts: ['a', 'b'] }));
  assert.equal(b.length, 3);
  const [a20x, aUltra, bMax] = b;
  assert.ok(a20x.cls.startsWith('bar acct-0') && a20x.cls.includes('k0'), a20x.cls);
  assert.ok(aUltra.cls.startsWith('bar acct-0') && aUltra.cls.includes('k1'), aUltra.cls);
  assert.ok(!bMax.cls.includes(' k'), `coluna de um plano só não ganha tom: ${bMax.cls}`);
  // Os blocos da conta a ficam na coluna dela, um em cima do outro, na ordem dos planos (20x embaixo).
  assert.equal(a20x.x, aUltra.x);
  assert.ok(Math.abs(a20x.y - (aUltra.y + aUltra.h)) < 0.2);
  assert.ok(Math.abs(a20x.h - 3 * aUltra.h) < 0.5);
  // A conta b não se soma à a: começa na base, na coluna ao lado.
  assert.notEqual(bMax.x, a20x.x);
  assert.ok(Math.abs(bMax.y + bMax.h - (a20x.y + a20x.h)) < 0.2);
  // O eixo cobre a pilha da conta a (40), não a soma das contas (60).
  const g = daily([p], { official: true, est: true, accounts: ['a', 'b'] }).match(/<g class="axis-right">([\s\S]*?)<\/g>/)[1];
  const top = Math.max(...[...g.matchAll(/>([\d.]+)%</g)].map((m) => Number(m[1])));
  assert.ok(top >= 40 && top < 60, `teto ${top}`);
});

// Partes com % de um plano só ('Max'): oficial, ou estimado quando o oficial é null.
const maxPart = (id, pct, pctEst = null) => ({
  id, pct: pct == null ? null : { byPlan: { Max: pct } }, pctEst: pctEst == null ? null : { byPlan: { Max: pctEst } },
  plans: ['Max'], mixed: false,
});
const ACCT_PCT = [
  { key: 'pct', account: 'a', axis: 'right', className: 'acct-0' },
  { key: 'pctEst', account: 'a', axis: 'right', className: 'acct-0 est', bridge: 'pct' },
  { key: 'pct', account: 'b', axis: 'right', className: 'acct-1' },
];
const pathOf = (svg, cls) => svg.match(new RegExp(`<path class="${cls}" d="([^"]*)"`))[1];
const ysOf = (d) => [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => Number(m[2]));

test('partOf: a parte da conta no ponto, ou undefined', () => {
  const p = mk(0, { byAccount: [maxPart('a', 1), maxPart('b', 2)] });
  assert.equal(partOf(p, 'b').pct.byPlan.Max, 2);
  assert.equal(partOf(p, 'z'), undefined);
  assert.equal(partOf(mk(0), 'a'), undefined);
});

test('Todas: o estimado de cada conta encosta no oficial dela, não no da outra', () => {
  const pts = [
    mk(0, { byAccount: [maxPart('a', 10), maxPart('b', 40)] }),
    mk(1, { byAccount: [maxPart('a', null, 20), maxPart('b', 50)] }),
    mk(2, { byAccount: [maxPart('a', 30), maxPart('b', 60)] }),
  ];
  const svg = buildLineChart(opts(pts, [], ACCT_PCT));
  const off = ysOf(pathOf(svg, 'acct-0'));
  const est = ysOf(pathOf(svg, 'acct-0 est'));
  assert.equal(off.length, 2, 'o oficial da a se interrompe no ponto sem leitura');
  assert.equal(est.length, 3);
  assert.equal(est[0], off[0]);
  assert.equal(est[2], off[1]);
  assert.ok(!ysOf(pathOf(svg, 'acct-1')).some((y) => est.includes(y)), 'nenhum ponto da ponte cai na linha da b');
  // Só o ponto estimado ganha bolinha vazada.
  assert.equal(count(svg, /<circle class="dot acct-0 est"/g), 1);
});

test('Todas: o eixo do % cobre o maior valor de uma conta, estimado incluído, e não a soma das contas', () => {
  const pts = [
    mk(0, { byAccount: [maxPart('a', 10), maxPart('b', 40)] }),
    mk(1, { byAccount: [maxPart('a', null, 70), maxPart('b', 50)] }),
    mk(2, { byAccount: [maxPart('a', 30), maxPart('b', 60)] }),
  ];
  const g = buildLineChart(opts(pts, [], ACCT_PCT)).match(/<g class="axis-right">([\s\S]*?)<\/g>/)[1];
  const top = Math.max(...[...g.matchAll(/>([\d.]+)%</g)].map((m) => Number(m[1])));
  assert.ok(top >= 70 && top < 120, `teto ${top}`);
});

test('Todas: o anel de uso extra fica na linha da conta que teve, e em nenhuma outra', () => {
  const part = (id, sub, xu) => ({ id, sub, extraUsage: xu, pct: null, plans: [], mixed: false });
  const pts = [0, 1].map((i) => mk(i, { extraUsage: i === 1, byAccount: [part('a', 10, false), part('b', 100, i === 1)] }));
  const series = [
    { key: 'sub', account: 'a', axis: 'left', className: 'acct-0' },
    { key: 'sub', account: 'b', axis: 'left', className: 'acct-1' },
  ];
  const svg = buildLineChart(opts(pts, [], series));
  const at = (re) => [...svg.matchAll(re)].map((m) => `${m[1]},${m[2]}`);
  const rings = at(/<circle class="xu-mark" r="5" cx="([\d.]+)" cy="([\d.]+)"/g);
  assert.deepEqual(rings, [at(/<circle class="dot acct-1" r="2.5" cx="([\d.]+)" cy="([\d.]+)"/g)[1]]);
});

test('hasPlanTones: só quando alguma coluna empilha mais de um plano', () => {
  const mixedA = { id: 'a', pct: { byPlan: { '20x': 30, Ultra: 10 } }, plans: ['20x', 'Ultra'], mixed: true };
  const oneB = maxPart('b', 20);
  const d = { official: true, est: true, accounts: ['a', 'b'] };
  assert.equal(hasPlanTones([mk(0, { byAccount: [oneB] })], d), false);
  assert.equal(hasPlanTones([mk(0, { byAccount: [oneB] }), mk(1, { byAccount: [mixedA, oneB] })], d), true);
  // Misto com um plano zerado é uma coluna de um bloco só, sem tom.
  assert.equal(hasPlanTones([mk(0, { byAccount: [{ ...mixedA, pct: { byPlan: { '20x': 0, Ultra: 10 } } }] })], d), false);
  // Coluna estimada não ganha tom (só o contorno de cada plano): sem a entrada na legenda.
  const estMixed = { ...mixedA, pct: null, pctEst: { byPlan: { '20x': 3, Ultra: 2 } } };
  assert.equal(hasPlanTones([mk(0, { byAccount: [estMixed] })], d), false);
  // Conta fora de daily.accounts não desenha coluna.
  assert.equal(hasPlanTones([mk(0, { byAccount: [mixedA] })], { ...d, accounts: ['b'] }), false);
  // Visão de conta: a pilha do próprio ponto.
  assert.equal(hasPlanTones([mk(0, { pct: { byPlan: { '5x': 3, '20x': 4 } }, plans: ['5x', '20x'], mixed: true })], DAILY), true);
  assert.equal(hasPlanTones([mk(0)], DAILY), false);
  assert.equal(hasPlanTones([mk(0)], null), false);
});

const planLabels = (svg) => [...svg.matchAll(/<text class="plan-label" x="([\d.]+)" y="([\d.]+)" text-anchor="(start|end)">([^<]*)</g)]
  .map((m) => ({ x: Number(m[1]), y: Number(m[2]), anchor: m[3], text: m[4] }));

test('troca de plano na Todas: rótulos de contas diferentes que se encostariam vão para linhas diferentes', () => {
  const pts = [0, 1].map((i) => mk(i));
  const close = [
    { t: 0.4 * DAY, from: '20x', to: 'Ultra', account: 'trabalho' },
    { t: 0.5 * DAY, from: 'Max', to: 'Ultra', account: 'nova' },
    { t: 0.6 * DAY, from: 'Pro', to: 'Max', account: 'pessoal' },
  ];
  const ls = planLabels(buildLineChart(opts(pts, close)));
  assert.equal(ls.length, 3);
  assert.equal(new Set(ls.map((l) => l.y)).size, 3, `ys ${ls.map((l) => l.y)}`);
  assert.equal(Math.min(...ls.map((l) => l.y)), 14 + 10, 'a primeira linha é a de sempre');
  // Longe uma da outra, ficam na mesma linha.
  const far = planLabels(buildLineChart(opts(pts, [{ ...close[0], t: 0.05 * DAY }, { ...close[2], t: 1.9 * DAY }])));
  assert.equal(far.length, 2);
  assert.equal(far[0].y, far[1].y);
});

test('troca de plano nas visões de conta: rótulos ficam na linha de sempre, mesmo perto', () => {
  const pts = [0, 1].map((i) => mk(i));
  const ls = planLabels(buildLineChart(opts(pts, [{ t: 0.4 * DAY, from: '5x', to: '20x' }, { t: 0.45 * DAY, from: '20x', to: 'Ultra' }])));
  assert.deepEqual(ls.map((l) => l.y), [24, 24]);
});

test('leftFormat troca o rótulo do eixo esquerdo', () => {
  const svg = buildLineChart({ ...opts([mk(0), mk(1)]), leftFormat: (v) => `$${v}` });
  const g = svg.match(/<g class="axis-left">([\s\S]*?)<\/g>/)[1];
  assert.match(g, /<text[^>]*>\$/);
});

test('troca de plano de uma conta: o marcador diz de quem é', () => {
  const pts = [0, 1].map((i) => mk(i));
  const svg = buildLineChart(opts(pts, [{ t: 0.5 * DAY, from: 'Max', to: 'Ultra', account: 'trabalho' }]));
  assert.ok(svg.includes('trabalho: Max → Ultra'));
});

test('largura do desenho: tela larga usa a do contêiner; estreita não encolhe e cresce com os períodos', () => {
  assert.equal(chartWidth(1200, 90), 1200);
  assert.equal(chartWidth(0, 90), 1100); // aba escondida: clientWidth 0
  assert.equal(chartWidth(309, 15), 560);
  assert.equal(chartWidth(309, 91), 840); // 91 × 8 + margens 62 + 50
});
