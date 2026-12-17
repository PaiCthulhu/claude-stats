import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { upsertResponse } from '../src/ingest/transcripts.js';
import { weekSummary, month, day, week, timeline } from '../src/aggregate.js';
import { tmpDir, testCfg } from './helpers.js';

const L = (s) => Date.parse(s + '-03:00');
const NOW = L('2026-10-28T12:00:00');
// sub = 100 + 50 + 200 + 0,1 × 1000 = 450; completo = 1350
const U = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 };
// opus-5-5: (100×4 + 50×20 + 1000×0,2 + 200×1,25×4) / 1e6
const USD_U = 0.0026;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

function setup({ seed = true } = {}) {
  const dir = tmpDir('claude-stats-agg-');
  const db = openDb(path.join(dir, 'a.db'));
  const cfg = testCfg();
  const add = (id, iso, sessionId, { model = 'claude-opus-5-5', usage = U, tokens = 1350, auth = null } = {}) => {
    upsertResponse(db, cfg, { id, ts: L(iso), model, sessionId, usage, auth });
    db.prepare('INSERT INTO occurrences (response_id, file, tokens) VALUES (?, ?, ?)').run(id, `${sessionId}.jsonl`, tokens);
  };
  const cache = (dayUtc, model, tokens) =>
    db.prepare('INSERT INTO stats_cache_days (day_utc, model, tokens) VALUES (?, ?, ?)').run(dayUtc, model, tokens);
  const sample = (iso, weekPct, extra = null, source = 'desktop') =>
    db.prepare('INSERT INTO usage_samples (source, t, week_pct, extra) VALUES (?, ?, ?, ?)').run(source, L(iso), weekPct, extra);
  if (seed) {
    add('R1', '2026-10-27T10:00:00', 'a');
    add('R2', '2026-10-21T10:00:00', 'a');
    add('R3', '2026-10-23T10:00:00', 'a');
    add('R4', '2026-10-27T11:00:00', 'k');
    db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('k', 'key')").run();
  }
  const cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { db, cfg, add, cache, sample, cleanup };
}

function withSetup(opts, fn) {
  const t = setup(opts);
  try {
    fn(t);
  } finally {
    t.cleanup();
  }
}

// Amostras da Tarefa 2: troca de plano em 17/10 15:15.
const planChangeSamples = (sample) => {
  sample('2026-10-16T20:00:00', 85);
  sample('2026-10-17T10:00:00', 90);
  sample('2026-10-17T15:00:00', 100);
  sample('2026-10-17T15:20:00', 0);
  sample('2026-10-17T18:00:00', 3);
};

test('r.auth decide chave × assinatura antes da sessão', () => {
  withSetup({}, ({ db, cfg, add }) => {
    add('R5', '2026-10-27T11:30:00', 'k', { auth: 'oauth' });
    const w = weekSummary(db, cfg, NOW);
    assert.equal(w.apiKey.tokens, 1350);
    assert.equal(w.sub, 900);
  });
});

test('weekSummary: tokens, API key e mesmo ponto da semana anterior', () => {
  withSetup({}, ({ db, cfg }) => {
    const w = weekSummary(db, cfg, NOW);
    assert.equal(w.week.key, '2026-10-26');
    assert.equal(w.week.startMs, L('2026-10-26T08:00:00'));
    assert.equal(w.week.endMs, L('2026-11-02T08:00:00'));
    assert.deepEqual(w.week.plans, ['20x']);
    assert.equal(w.week.mixed, false);
    assert.equal(w.sub, 450);
    assert.equal(w.complete, 1350);
    assert.equal(w.stat, 2700);
    assert.equal(w.apiKey.tokens, 1350);
    close(w.usd, USD_U);
    close(w.apiKey.usd, USD_U);
    assert.equal(w.prevSamePoint.sub, 450);
    assert.equal(w.prevSamePoint.complete, 1350);
    assert.deepEqual(w.planOrder, ['5x', '20x']);
    assert.equal(w.currentPlan, '20x');
    assert.equal(w.extraUsage, false);
    assert.deepEqual(w.pct, { last: null, sum: null });
  });
});

test('weekSummary: resposta de API key na semana anterior, antes do corte, fica fora do mesmo ponto', () => {
  withSetup({}, ({ db, cfg, add }) => {
    add('R6', '2026-10-20T10:00:00', 'k');
    assert.equal(weekSummary(db, cfg, NOW).prevSamePoint.sub, 450);
  });
});

test('weekSummary: última leitura e soma do %, com uso extra', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-25T10:00:00', 40, 0);
    sample('2026-10-26T09:00:00', 2, 0, 'probe');
    sample('2026-10-27T09:00:00', 10, 0);
    sample('2026-10-28T11:00:00', 12, 30, 'probe');
    const w = weekSummary(db, cfg, NOW);
    assert.deepEqual(w.pct.last, { value: 12, t: L('2026-10-28T11:00:00'), plan: '20x' });
    assert.deepEqual(w.pct.sum, { byPlan: { '20x': 12 } });
    assert.equal(w.extraUsage, true);
  });
});

test('weekSummary: pctSince é o t da primeira leitura do %, ou null', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    assert.equal(weekSummary(db, cfg, NOW).pctSince, null);
    sample('2026-10-20T10:00:00', 5, null, 'probe');
    sample('2026-09-27T14:55:00', 3);
    assert.equal(weekSummary(db, cfg, NOW).pctSince, L('2026-09-27T14:55:00'));
  });
});

test('weekSummary: semana vazia tem US$ 0 e % sem leitura', () => {
  withSetup({ seed: false }, ({ db, cfg }) => {
    const w = weekSummary(db, cfg, NOW);
    assert.equal(w.sub, 0);
    assert.equal(w.complete, 0);
    assert.equal(w.stat, 0);
    assert.equal(w.usd, 0);
    assert.deepEqual(w.apiKey, { tokens: 0, usd: 0 });
    assert.deepEqual(w.prevSamePoint, { sub: 0, complete: 0 });
    assert.equal(w.pct.last, null);
  });
});

test('US$: modelo sem preço não soma; período só com modelo sem preço vira null', () => {
  withSetup({ seed: false }, ({ db, cfg, add }) => {
    add('X1', '2026-10-27T10:00:00', 'a', { model: 'modelo-sem-preco' });
    assert.equal(weekSummary(db, cfg, NOW).usd, null);
    assert.equal(day(db, cfg, '2026-10-27').usd, null);
    add('X2', '2026-10-27T11:00:00', 'a');
    close(weekSummary(db, cfg, NOW).usd, USD_U);
    const d = day(db, cfg, '2026-10-27');
    close(d.usd, USD_U);
    assert.equal(d.byModel.find((m) => m.model === 'modelo-sem-preco').usd, null);
  });
});

test('month: grade de domingo a sábado, e cada semana de reset na linha em que começa', () => {
  withSetup({}, ({ db, cfg }) => {
    const m = month(db, cfg, '2026-10', NOW);
    assert.equal(m.days.length, 35);
    assert.equal(m.days[0].date, '2026-09-27');
    assert.equal(m.days[0].inMonth, false);
    assert.equal(m.days.at(-1).date, '2026-10-31');
    assert.equal(m.weeks.length, 5);
    assert.deepEqual(m.weeks.map((w) => w.key), ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']);
    assert.equal(m.weeks[0].startMs, L('2026-09-28T08:00:00'));
    // Reset na segunda: a semana começa na 2ª coluna de cada linha.
    m.weeks.forEach((w, i) => assert.equal(m.days[i * 7 + 1].date, w.key));

    const d27 = m.days.find((d) => d.date === '2026-10-27');
    assert.equal(d27.inMonth, true);
    assert.equal(d27.future, false);
    assert.equal(d27.sub, 450);
    assert.equal(d27.complete, 1350);
    assert.equal(d27.stat, 2700);
    close(d27.usd, USD_U);
    assert.equal(d27.statCache, null);
    assert.equal(d27.incomplete, false);

    const d29 = m.days.find((d) => d.date === '2026-10-29');
    assert.equal(d29.future, true);
    assert.equal(d29.sub, 0);
    assert.equal(d29.usd, 0);
    assert.equal(d29.statCache, 0);

    const w19 = m.weeks.find((w) => w.key === '2026-10-19');
    assert.equal(w19.sub, 900);
    assert.equal(w19.stat, 2700);
    const w26 = m.weeks.find((w) => w.key === '2026-10-26');
    assert.equal(w26.sub, 450);
    assert.equal(w26.stat, 2700);

    const w12 = m.weeks.find((w) => w.key === '2026-10-12');
    assert.deepEqual(w12.plans, ['5x', '20x']);
    assert.equal(w12.mixed, true);
    assert.equal(w26.mixed, false);
  });
});

test('month no futuro não lança erro e tudo é 0 ou null', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    planChangeSamples(sample);
    const m = month(db, cfg, '2027-03', NOW);
    assert.equal(m.days.length % 7, 0);
    assert.equal(m.weeks.length, m.days.length / 7);
    const zeroOrNull = (v) => v === 0 || v === null;
    for (const d of m.days) {
      assert.equal(d.future, true);
      for (const k of ['sub', 'complete', 'stat', 'statCache', 'usd']) assert.ok(zeroOrNull(d[k]), `${d.date}.${k}`);
      assert.equal(d.incomplete, false);
      assert.equal(d.extraUsage, false);
    }
    for (const w of m.weeks) {
      for (const k of ['sub', 'complete', 'stat', 'usd', 'pct']) assert.ok(zeroOrNull(w[k]), `${w.key}.${k}`);
      assert.equal(w.extraUsage, false);
    }
  });
});

test('day: API key à parte, sessões, divisão por modelo e por tipo', () => {
  withSetup({}, ({ db, cfg, add }) => {
    add('R5', '2026-10-27T12:00:00', 'b', {
      model: 'claude-sonnet-5-5',
      usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      tokens: 20,
    });
    const d = day(db, cfg, '2026-10-27');
    assert.equal(d.date, '2026-10-27');
    assert.equal(d.sub, 470);
    assert.equal(d.complete, 1370);
    assert.equal(d.stat, 2720);
    assert.equal(d.sessions, 3);
    assert.equal(d.responses, 3);
    assert.equal(d.apiKey.tokens, 1350);
    assert.equal(d.apiKey.responses, 1);
    close(d.apiKey.usd, USD_U);
    assert.deepEqual(d.byModel.map((m) => m.model), ['claude-opus-5-5', 'claude-sonnet-5-5']);
    assert.deepEqual(
      { ...d.byModel[0], usd: undefined },
      { model: 'claude-opus-5-5', sub: 450, weight: 1, complete: 1350, input: 100, output: 50, cacheRead: 1000, cacheCreation: 200, usd: undefined },
    );
    assert.deepEqual(d.byType, { input: 110, output: 60, cacheCreation: 200, cacheRead: 1000, cacheReadWeighted: 100, modelExtra: 0 });
    assert.equal(d.incomplete, false);
    assert.equal(d.extraUsage, false);
    assert.equal(d.pct, null);
  });
});

// Peso do modelo (modelWeights): um token do Fable gasta mais do limite da assinatura que um do Opus.
test('peso do modelo: multiplica os tokens de assinatura do modelo, e não os de API key nem o completo', () => {
  withSetup({}, ({ db, cfg, add }) => {
    cfg.modelWeights = { 'claude-fable-5-2': 3 };
    add('F1', '2026-10-27T12:00:00', 'b', { model: 'claude-fable-5-2' });
    add('F2', '2026-10-27T12:30:00', 'k', { model: 'claude-fable-5-2' });
    const d = day(db, cfg, '2026-10-27');
    // Opus 450 + Fable 3 × 450; a resposta de Fable por API key fica fora do principal.
    assert.equal(d.sub, 1800);
    assert.equal(d.complete, 2700);
    assert.deepEqual(d.byModel.map((m) => [m.model, m.sub, m.weight]), [['claude-fable-5-2', 1350, 3], ['claude-opus-5-5', 450, 1]]);
    assert.deepEqual(d.byType, { input: 200, output: 100, cacheCreation: 400, cacheRead: 2000, cacheReadWeighted: 200, modelExtra: 900 });
    assert.equal(d.apiKey.tokens, 2700);
    assert.equal(week(db, cfg, '2026-10-26', NOW).sub, 1800);
    assert.equal(weekSummary(db, cfg, NOW).sub, 1800);
  });
});

test('peso do modelo: o id com sufixo de data usa o peso do id sem ele', () => {
  withSetup({ seed: false }, ({ db, cfg, add }) => {
    cfg.modelWeights = { 'claude-fable-5-2': 2 };
    add('F1', '2026-10-27T12:00:00', 'b', { model: 'claude-fable-5-2-20261201' });
    assert.equal(day(db, cfg, '2026-10-27').sub, 900);
  });
});

test('day: valores do brief', () => {
  withSetup({}, ({ db, cfg }) => {
    const d = day(db, cfg, '2026-10-27');
    assert.equal(d.byType.cacheReadWeighted, 100);
    assert.equal(d.apiKey.responses, 1);
    assert.equal(d.sessions, 2);
    assert.equal(d.byModel[0].model, 'claude-opus-5-5');
  });
});

test('day: incompleto quando o cache passa da tolerância sobre o estatístico UTC', () => {
  withSetup({}, ({ db, cfg, cache }) => {
    // estatístico UTC de 27/10 = R1 + R4 = 2700; tolerância 2% → limite 2754
    cache('2026-10-27', 'claude-opus-5-5', 2754);
    assert.equal(day(db, cfg, '2026-10-27').incomplete, false);
    assert.equal(day(db, cfg, '2026-10-27').statCache, 2754);
    cache('2026-10-27', 'claude-haiku-5-5', 1);
    assert.equal(day(db, cfg, '2026-10-27').incomplete, true);
  });
  withSetup({}, ({ db, cfg, cache }) => {
    cache('2026-10-27', 'claude-opus-5-5', 999999);
    assert.equal(day(db, cfg, '2026-10-27').incomplete, true);
    const m = month(db, cfg, '2026-10', NOW);
    assert.equal(m.days.find((d) => d.date === '2026-10-27').incomplete, true);
  });
});

test('day: só cache, sem resposta', () => {
  withSetup({}, ({ db, cfg, cache }) => {
    cache('2026-05-06', 'claude-opus-4-7', 80362);
    const d = day(db, cfg, '2026-05-06');
    assert.equal(d.sub, null);
    assert.equal(d.complete, null);
    assert.equal(d.stat, null);
    assert.equal(d.statCache, 80362);
    assert.equal(d.incomplete, true);
    const m = month(db, cfg, '2026-05', NOW);
    const d6 = m.days.find((x) => x.date === '2026-05-06');
    assert.equal(d6.sub, null);
    assert.equal(d6.statCache, 80362);
    assert.equal(d6.incomplete, true);
  });
});

test('dia local sem uso, com cache UTC explicado pela noite anterior, fica 0 e não desconhecido', () => {
  withSetup({}, ({ db, cfg, add, cache }) => {
    // Sábado 24/10 22:00 local = 25/10 01:00 UTC; o /stats grava a data UTC 25/10 com o que o transcript tem.
    add('S1', '2026-10-24T22:00:00', 'a');
    cache('2026-10-25', 'claude-opus-5-5', 1350);
    const d = day(db, cfg, '2026-10-25');
    assert.equal(d.sub, 0);
    assert.equal(d.complete, 0);
    assert.equal(d.stat, 0);
    assert.equal(d.usd, 0);
    assert.equal(d.statCache, 1350);
    assert.equal(d.incomplete, false);
    const p = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW).points.find((x) => x.key === '2026-10-25');
    assert.equal(p.sub, 0);
    assert.equal(p.stat, 0);
    const m = month(db, cfg, '2026-10', NOW).days.find((x) => x.date === '2026-10-25');
    assert.equal(m.sub, 0);
    assert.equal(m.incomplete, false);
  });
});

test('day: % somado com troca de plano', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    planChangeSamples(sample);
    assert.deepEqual(day(db, cfg, '2026-10-17').pct, { byPlan: { '5x': 15, '20x': 3 } });
    // Amostra nova invalida o cache em memória.
    sample('2026-10-17T20:00:00', 10);
    assert.deepEqual(day(db, cfg, '2026-10-17').pct, { byPlan: { '5x': 15, '20x': 10 } });
  });
});

test('day: traz os planos do dia, como a semana, para a marca de plano do painel', () => {
  withSetup({}, ({ db, cfg }) => {
    const d = day(db, cfg, '2026-10-20', NOW);
    assert.deepEqual([d.plans, d.mixed], [['20x'], false]);
    const troca = day(db, cfg, '2026-10-17', NOW);
    assert.deepEqual([troca.plans, troca.mixed], [['5x', '20x'], true]);
  });
});

test('day: % sem leitura é null, sem aumento é 0 e lacuna marca pctGap', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-20T10:00:00', 10);
    sample('2026-10-20T22:00:00', 12);
    // nada em 21/10
    sample('2026-10-22T12:00:00', 30);
    sample('2026-10-22T13:00:00', 30);
    sample('2026-10-23T00:10:00', 30);
    sample('2026-10-23T09:00:00', 30);
    assert.equal(day(db, cfg, '2026-10-21').pct, null);
    assert.equal(day(db, cfg, '2026-10-21').pctGap, false);
    const d22 = day(db, cfg, '2026-10-22');
    assert.deepEqual(d22.pct, { byPlan: { '20x': 18 } });
    assert.equal(d22.pctGap, true);
    const d23 = day(db, cfg, '2026-10-23');
    assert.deepEqual(d23.pct, { byPlan: { '20x': 0 } });
    assert.equal(d23.pctGap, false);
    // Data futura: sem amostra, sem 0% (T7).
    assert.equal(day(db, cfg, '2026-10-29').pct, null);
    const tl = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW);
    assert.equal(tl.points.find((p) => p.key === '2026-10-21').pct, null);
    assert.equal(tl.points.find((p) => p.key === '2026-10-22').pctGap, true);
    assert.equal(tl.points.find((p) => p.key === '2026-10-23').pctGap, false);
  });
});

test('timeline semanal de 3 meses', () => {
  withSetup({}, ({ db, cfg }) => {
    const tl = timeline(db, cfg, { gran: 'week', range: '3m' }, NOW);
    const keys = tl.points.map((p) => p.key);
    for (let i = 1; i < tl.points.length; i++) assert.ok(tl.points[i].startMs > tl.points[i - 1].startMs);
    assert.equal(keys[0], '2026-07-27');
    assert.equal(keys.at(-1), '2026-10-26');
    assert.equal(tl.points.at(-1).label, '26/10');
    assert.equal(tl.points.at(-1).sub, 450);
    assert.equal(tl.points.at(-1).stat, 2700);
    assert.equal(tl.planChanges.length, 1);
    const w12 = tl.points.find((p) => p.key === '2026-10-12');
    assert.deepEqual(w12.plans, ['5x', '20x']);
    assert.equal(w12.mixed, true);
  });
});

test('timeline: rótulos e intervalos por granularidade', () => {
  withSetup({}, ({ db, cfg }) => {
    const d = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW);
    assert.equal(d.points[0].key, '2026-07-28');
    const p27 = d.points.find((p) => p.key === '2026-10-27');
    assert.equal(p27.label, '27/10');
    assert.equal(p27.startMs, L('2026-10-27T00:00:00'));
    assert.equal(p27.sub, 450);
    assert.equal(d.points.at(-1).key, '2026-10-28');

    const m = timeline(db, cfg, { gran: 'month', range: '6m' }, NOW);
    assert.deepEqual(m.points.map((p) => p.key), ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
    assert.equal(m.points.at(-1).label, 'out/26');
    assert.equal(m.points.at(-1).sub, 1350);
    assert.equal(m.points.at(-1).stat, 5400);
    assert.equal(m.points.at(-1).endMs, L('2026-11-01T00:00:00'));
  });
});

test('timeline all: vazio sem dados; começa no primeiro dado, cache incluído', () => {
  withSetup({ seed: false }, ({ db, cfg, cache, add }) => {
    assert.deepEqual(timeline(db, cfg, { gran: 'day', range: 'all' }, NOW).points, []);
    add('R1', '2026-10-27T10:00:00', 'a');
    assert.equal(timeline(db, cfg, { gran: 'day', range: 'all' }, NOW).points[0].key, '2026-10-27');
    cache('2026-10-20', 'claude-opus-5-5', 500);
    const tl = timeline(db, cfg, { gran: 'day', range: 'all' }, NOW);
    assert.equal(tl.points[0].key, '2026-10-20');
    assert.equal(tl.points[0].sub, null);
    assert.equal(tl.points[1].sub, 0);
    assert.equal(tl.points.at(-1).key, '2026-10-28');
    const w = timeline(db, cfg, { gran: 'week', range: 'all' }, NOW);
    assert.deepEqual(w.points.map((p) => p.key), ['2026-10-19', '2026-10-26']);
  });
});

test('timeline: % por período e uso extra', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    planChangeSamples(sample);
    const tl = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW);
    assert.equal(tl.points.find((p) => p.key === '2026-10-16').pct, null);
    assert.deepEqual(tl.points.find((p) => p.key === '2026-10-17').pct, { byPlan: { '5x': 15, '20x': 3 } });
  });
});

test('valor velho da statusline gravado antes de uma leitura mais alta do Desktop não infla a semana nem o topo', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-25T10:00:00', 90); // semana anterior: a de 26/10 fica com cobertura inteira
    sample('2026-10-26T10:00:00', 8);
    // A statusline das 16:05 entrou no banco antes do Desktop das 16:00.
    sample('2026-10-26T16:05:00', 20, null, 'statusline');
    sample('2026-10-26T16:00:00', 40);
    assert.equal(weekSummary(db, cfg, L('2026-10-26T17:00:00')).pct.last.value, 40);
    sample('2026-10-26T18:00:00', 41, null, 'probe');
    const { last, sum } = weekSummary(db, cfg, L('2026-10-26T19:00:00')).pct;
    assert.equal(last.value, 41);
    assert.deepEqual(sum, { byPlan: { '20x': 41 } });
  });
});

test('reset do limite no meio da semana: a statusline de depois da queda do probe volta a contar no % oficial', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-25T10:00:00', 90); // semana anterior: a de 26/10 fica com cobertura inteira
    sample('2026-10-26T10:00:00', 8);
    sample('2026-10-26T12:00:00', 60, null, 'probe');
    sample('2026-10-26T13:00:00', 1, null, 'probe'); // a Anthropic zerou o limite
    sample('2026-10-26T14:00:00', 5, null, 'statusline');
    const { last, sum } = weekSummary(db, cfg, L('2026-10-26T15:00:00')).pct;
    assert.equal(last.value, 5);
    // 8 da primeira leitura, 52 até o reset, o 1 da primeira leitura depois dele (conta inteira) e 4 depois.
    assert.deepEqual(sum, { byPlan: { '20x': 65 } });
  });
});

test('reset do limite no meio da semana: leitura stale da statusline gravada antes de a queda chegar não conta', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-25T10:00:00', 90); // semana anterior: a de 26/10 fica com cobertura inteira
    sample('2026-10-26T10:00:00', 8);
    sample('2026-10-26T12:00:00', 60);
    sample('2026-10-26T13:00:00', 1); // a queda chegou do Desktop depois da regravação abaixo
    db.prepare("INSERT INTO usage_samples (source, t, week_pct, stale) VALUES ('statusline', ?, 59, 1)")
      .run(L('2026-10-26T13:30:00'));
    const { last, sum } = weekSummary(db, cfg, L('2026-10-26T15:00:00')).pct;
    assert.equal(last.value, 1);
    // 8 da primeira leitura, 52 até o reset e o 1 da primeira leitura depois dele; a stale de 59 fica de fora.
    assert.deepEqual(sum, { byPlan: { '20x': 61 } });
  });
});

test('leitura da statusline conta no % oficial, mas não calibra a taxa do estimado', () => {
  withSetup({}, ({ db, cfg, add, sample }) => {
    // Duas janelas de 9 pontos com 450 tokens cada (50 por ponto).
    sample('2026-10-20T08:00:00', 10);
    add('C3', '2026-10-20T09:00:00', 'a');
    sample('2026-10-20T10:00:00', 19);
    sample('2026-10-22T08:00:00', 28);
    // A hora da statusline pode ser mais tarde que a da leitura: 17% já com todos os tokens da janela.
    sample('2026-10-20T09:30:00', 17, null, 'statusline');
    sample('2026-10-22T09:00:00', 34, null, 'statusline'); // sozinha, abriria uma janela de 6 pontos sem token nenhum
    const r = weekSummary(db, cfg, NOW).pctRates['20x'];
    assert.equal(r.windows, 2);
    close(r.tokensPerPct, 50);
    // 28 - 19 do probe, mais os 6 que só a statusline viu.
    assert.deepEqual(day(db, cfg, '2026-10-22', NOW).pct, { byPlan: { '20x': 15 } });
  });
});

test('% estimado: taxa por plano nas janelas, só onde não há leitura, sem API key e sem futuro', () => {
  withSetup({}, ({ db, cfg, add, sample }) => {
    // 5x: duas janelas de 5 pontos com 450 tokens cada (90 tokens por ponto).
    sample('2026-10-16T10:00:00', 50);
    add('C1', '2026-10-16T11:00:00', 'a');
    sample('2026-10-16T12:00:00', 55);
    add('C2', '2026-10-16T13:00:00', 'a');
    sample('2026-10-16T14:00:00', 60);
    // 20x: duas janelas de 9 pontos com 450 tokens cada (50 por ponto); a resposta de API key no meio não conta.
    sample('2026-10-20T08:00:00', 10);
    add('C3', '2026-10-20T09:00:00', 'a');
    add('K1', '2026-10-20T09:30:00', 'k');
    sample('2026-10-20T10:00:00', 19);
    sample('2026-10-22T08:00:00', 28); // a janela cobre R2 (21/10)

    const s = weekSummary(db, cfg, NOW);
    assert.deepEqual(Object.keys(s.pctRates).sort(), ['20x', '5x']);
    close(s.pctRates['20x'].tokensPerPct, 50);
    assert.equal(s.pctRates['20x'].windows, 2);
    close(s.pctRates['20x'].err, 0);
    close(s.pctRates['5x'].tokensPerPct, 90);

    // Dia sem leitura: tokens × taxa. Dia com leitura: só o oficial. Dia futuro: nada.
    const d21 = day(db, cfg, '2026-10-21', NOW);
    assert.equal(d21.pct, null);
    close(d21.pctEst.byPlan['20x'], 9);
    assert.equal(day(db, cfg, '2026-10-20', NOW).pctEst, null);
    assert.equal(day(db, cfg, '2026-10-29', NOW).pctEst, null);
    // Dia sem leitura e sem uso: ≈0%.
    assert.deepEqual(day(db, cfg, '2026-10-24', NOW).pctEst, { byPlan: { '20x': 0 } });

    // Semana que cruza a troca de plano, sem cobertura do %: cada plano com os seus tokens.
    const m = month(db, cfg, '2026-10', NOW);
    const w12 = m.weeks.find((w) => w.key === '2026-10-12');
    assert.equal(w12.pct, null);
    close(w12.pctEst.byPlan['5x'], 10);
    assert.equal(w12.pctEst.byPlan['20x'], 0);
    // Semana lida só até 22/10 (28%): o resto sai de R3 (23/10).
    close(m.weeks.find((w) => w.key === '2026-10-19').pctEst.byPlan['20x'], 37);
    close(m.weeks.find((w) => w.key === '2026-10-26').pctEst.byPlan['20x'], 9);
    assert.equal(month(db, cfg, '2026-11', NOW).weeks.find((w) => w.key === '2026-11-02').pctEst, null);

    const tl = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW);
    close(tl.points.find((p) => p.key === '2026-10-23').pctEst.byPlan['20x'], 9);
    assert.equal(tl.points.find((p) => p.key === '2026-10-22').pctEst, null);
  });
});

// cum de um ponto da linha do tempo diária, no formato compacto 'semana|plano=valor' (≈ = estimado).
const cumOf = (tl, key) => tl.points.find((p) => p.key === key).cum
  .map((c) => `${c.seg}=${Math.round(c.value * 100) / 100}${c.est ? '≈' : ''}`);

test('timeline diária: % acumulado na semana, com dois pontos no dia da troca de plano e no do reset', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-11T20:00:00', 50); // primeira leitura: só fixa a base (semana de 05/10)
    sample('2026-10-12T09:00:00', 2); // semana nova: conta inteira
    sample('2026-10-13T12:00:00', 10);
    sample('2026-10-17T10:00:00', 30);
    sample('2026-10-17T15:00:00', 40);
    sample('2026-10-17T15:20:00', 0); // 20x a partir de 15:15, o % zerou
    sample('2026-10-17T18:00:00', 3);
    sample('2026-10-19T07:00:00', 9); // antes do reset de segunda 08:00: ainda é a semana de 12/10
    sample('2026-10-19T09:00:00', 4);
    const tl = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW);
    // A semana de 05/10 começa antes da primeira leitura: sem cobertura, parte de 0 e é toda estimada.
    assert.deepEqual(cumOf(tl, '2026-10-12'), ['2026-10-05|5x=0≈', '2026-10-12|5x=2']);
    assert.deepEqual(cumOf(tl, '2026-10-13'), ['2026-10-12|5x=10']);
    assert.deepEqual(cumOf(tl, '2026-10-14'), ['2026-10-12|5x=10']); // sem leitura e sem uso: fica
    assert.deepEqual(cumOf(tl, '2026-10-17'), ['2026-10-12|5x=40', '2026-10-12|20x=3']);
    assert.deepEqual(cumOf(tl, '2026-10-18'), ['2026-10-12|20x=3']);
    assert.deepEqual(cumOf(tl, '2026-10-19'), ['2026-10-12|20x=9', '2026-10-19|20x=4']);
    // Só o modo dia tem acumulado.
    assert.equal(timeline(db, cfg, { gran: 'week', range: '3m' }, NOW).points[0].cum, undefined);
  });
});

test('timeline diária: dia sem leitura soma o estimado ao último oficial, e a leitura seguinte corrige', () => {
  withSetup({}, ({ db, add, cfg, sample }) => {
    // Mesmo cenário do teste do % estimado: 20x a 50 tokens por ponto; R2 (21/10) e R3 (23/10) valem ≈9 cada.
    sample('2026-10-16T10:00:00', 50);
    add('C1', '2026-10-16T11:00:00', 'a');
    sample('2026-10-16T12:00:00', 55);
    add('C2', '2026-10-16T13:00:00', 'a');
    sample('2026-10-16T14:00:00', 60);
    sample('2026-10-20T08:00:00', 10);
    add('C3', '2026-10-20T09:00:00', 'a');
    sample('2026-10-20T10:00:00', 19);
    sample('2026-10-22T08:00:00', 28);
    const tl = timeline(db, cfg, { gran: 'day', range: '3m' }, NOW);
    assert.deepEqual(cumOf(tl, '2026-10-20'), ['2026-10-19|20x=19']);
    assert.deepEqual(cumOf(tl, '2026-10-21'), ['2026-10-19|20x=28≈']);
    assert.deepEqual(cumOf(tl, '2026-10-22'), ['2026-10-19|20x=28']);
    assert.deepEqual(cumOf(tl, '2026-10-23'), ['2026-10-19|20x=37≈']);
    assert.deepEqual(cumOf(tl, '2026-10-26'), ['2026-10-19|20x=37≈', '2026-10-26|20x=0']);
    assert.deepEqual(cumOf(tl, '2026-10-27'), ['2026-10-26|20x=9≈']);
  });
});

test('timeline mensal: o % é a média por semana de cada plano, não a soma', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-09-30T12:00:00', 10); // base
    sample('2026-10-02T12:00:00', 30); // 5x +20
    sample('2026-10-09T12:00:00', 40); // semana nova: 5x +40
    planChangeSamples(sample); // 5x +85 (semana nova) +5 +10; 20x +0 +3
    const oct = timeline(db, cfg, { gran: 'month', range: '6m' }, NOW).points.find((p) => p.key === '2026-10');
    const WEEK = 7 * 86400000;
    const change = L('2026-10-17T15:15:00');
    close(oct.pct.byPlan['5x'], 160 / ((change - L('2026-10-01T00:00:00')) / WEEK));
    // 20x ficou ~1,5 semana no mês até agora (NOW); menos de uma semana contaria como uma.
    close(oct.pct.byPlan['20x'], 3 / Math.max(1, (NOW - change) / WEEK));
  });
});

test('% estimado: plano sem janelas suficientes fica sem estimativa', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    sample('2026-10-20T08:00:00', 10);
    sample('2026-10-20T10:00:00', 19);
    assert.deepEqual(weekSummary(db, cfg, NOW).pctRates, {});
    assert.equal(day(db, cfg, '2026-10-23', NOW).pctEst, null);
  });
});

test('parâmetros inválidos lançam erro', () => {
  withSetup({ seed: false }, ({ db, cfg }) => {
    assert.throws(() => timeline(db, cfg, { gran: 'ano', range: '3m' }, NOW), RangeError);
    assert.throws(() => timeline(db, cfg, { gran: 'day', range: '1y' }, NOW), RangeError);
    assert.throws(() => month(db, cfg, '2026-13', NOW), RangeError);
    assert.throws(() => day(db, cfg, 'ontem'), RangeError);
  });
});

// ---------- visões por conta ----------

import { listViews } from '../src/aggregate.js';
import { attribute } from '../src/attribution.js';
import { testCtx, FIXTURE_ACCOUNTS } from './helpers.js';
import { createContext } from '../src/context.js';
import { loadAccounts } from '../src/accounts.js';

const SWAP = 1793985718169; // 2026-11-06T14:21:58.169-03:00
const SEED = [
  { t: null, email: 'a@example.com', account: 'a', how: 'seed' },
  { t: SWAP, email: 'b@example.com', account: 'b', how: 'seed' },
];
const NOW_B = L('2026-11-06T16:00:00');

function withViews(fn) {
  const t = setup({ seed: false });
  const { ctx } = testCtx({ history: SEED, cfg: t.cfg });
  t.add('A1', '2026-11-06T10:00:00', 'sa');
  t.add('B1', '2026-11-06T15:00:00', 'sb');
  t.add('K1', '2026-11-06T15:30:00', 'sk');
  t.db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  const s = (source, iso, weekPct, extra = {}) =>
    t.db.prepare(
      `INSERT INTO usage_samples (source, t, week_pct, org, account, session_pct, session_reset)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(source, L(iso), weekPct, extra.org ?? null, extra.account ?? null, extra.session ?? null, extra.reset ?? null);
  // Desktop da a (Ultra, 100%) intercalado com o probe da b (Pro), como no dia da troca.
  s('desktop', '2026-11-05T23:00:00', 98, { org: 'org-a' });
  s('desktop', '2026-11-06T12:00:00', 100, { org: 'org-a' });
  s('probe', '2026-11-06T14:34:59', 1, { account: 'b', session: 5, reset: 'Nov 6, 7:20pm' });
  s('desktop', '2026-11-06T14:42:00', 100, { org: 'org-a' });
  s('probe', '2026-11-06T15:34:59', 5, { account: 'b', session: 32, reset: 'Nov 6, 7:20pm' });
  s('desktop', '2026-11-06T15:42:00', 100, { org: 'org-a' });
  attribute(t.db, ctx);
  try {
    // s: leitura do % já com a conta, para o teste acrescentar leituras sem refazer a atribuição.
    fn({ ...t, s, ctx, A: ctx.viewCfg('a'), B: ctx.viewCfg('b'), K: ctx.viewCfg('apikey'), T: ctx.viewCfg('todas') });
  } finally {
    t.cleanup();
  }
}

test('visões: cada conta soma só as suas respostas, e as duas somadas dão o total sem visão', () =>
  withViews(({ db, cfg, A, B }) => {
    const dA = day(db, A, '2026-11-06', NOW_B);
    const dB = day(db, B, '2026-11-06', NOW_B);
    const all = day(db, cfg, '2026-11-06', NOW_B);
    assert.equal(dA.sub, 450);
    assert.equal(dB.sub, 450);
    assert.equal(dA.sub + dB.sub, all.sub);
    assert.equal(dA.responses, 1);
  }));

test('visões: Desktop 100 da a e probe 1→5 da b não se misturam', () =>
  withViews(({ db, A, B }) => {
    const a = weekSummary(db, A, NOW_B);
    const b = weekSummary(db, B, NOW_B);
    assert.deepEqual(day(db, A, '2026-11-06', NOW_B).pct, { byPlan: { Ultra: 2 } });
    assert.equal(a.pct.last.value, 100);
    assert.equal(b.pct.last.value, 5);
    assert.deepEqual(b.pct.sum, { byPlan: { Pro: 5 } });
    assert.equal(b.week.key, '2026-11-04');
    assert.deepEqual(b.weekReset, { weekday: 3, time: '03:00' });
    assert.deepEqual(b.view, { id: 'b', kind: 'account' });
    assert.deepEqual(day(db, B, '2026-11-06', NOW_B).pct, { byPlan: { Pro: 5 } });
  }));

test('month: reset na quarta mantém a linha no domingo e põe a semana na coluna da quarta', () =>
  withViews(({ db, B }) => {
    const m = month(db, B, '2026-11', NOW_B);
    assert.equal(m.days[0].date, '2026-11-01');
    assert.equal(m.days.at(-1).date, '2026-12-05');
    assert.equal(m.days.length, 35);
    assert.deepEqual(m.weeks.map((w) => w.key), ['2026-11-04', '2026-11-11', '2026-11-18', '2026-11-25', '2026-12-02']);
    m.weeks.forEach((w, i) => assert.equal(m.days[i * 7 + 3].date, w.key));
    assert.equal(m.weeks[0].startMs, L('2026-11-04T03:00:00'));
    assert.equal(m.weeks[0].sub, 450);
  }));

test('month: reset no domingo põe a semana na primeira coluna', () =>
  withSetup({}, ({ db, cfg }) => {
    const m = month(db, { ...cfg, weekReset: { weekday: 7, time: '00:00' } }, '2026-10', NOW);
    assert.equal(m.days[0].date, '2026-09-27');
    assert.deepEqual(m.weeks.map((w) => w.key), ['2026-09-27', '2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25']);
  }));

test('visões: sessão de 5h aparece na b e some quando o reset passou', () =>
  withViews(({ db, A, B }) => {
    assert.deepEqual(weekSummary(db, B, NOW_B).session, {
      pct: 32, resetMs: L('2026-11-06T19:20:00'), t: L('2026-11-06T15:34:59'),
    });
    assert.equal(weekSummary(db, B, L('2026-11-06T19:21:00')).session, null);
    assert.equal(weekSummary(db, A, NOW_B).session, null);
  }));

test('visões: API key tem tokens e US$, sem %', () =>
  withViews(({ db, K }) => {
    const k = weekSummary(db, K, NOW_B);
    assert.equal(k.apiKey.tokens, 1350);
    assert.equal(k.pct, null);
    assert.equal(k.pctRates, null);
    assert.equal(k.session, null);
    assert.equal(month(db, K, '2026-11', NOW_B).weeks.every((w) => w.pct === null && w.pctEst === null), true);
  }));

test('visões: dia incompleto antigo só fica marcado na conta que estava ativa', () =>
  withViews(({ db, cache, A, B }) => {
    cache('2026-10-01', 'claude-opus-5-5', 1000);
    assert.equal(day(db, A, '2026-10-01', NOW_B).incomplete, true);
    assert.equal(day(db, B, '2026-10-01', NOW_B).incomplete, false);
    assert.equal(day(db, B, '2026-10-01', NOW_B).sub, 0);
  }));

test('listViews: a, b e apikey, com a ativa marcada', () =>
  withViews(({ db, ctx }) => {
    const v = listViews(db, ctx, NOW_B);
    assert.deepEqual(v.map((x) => [x.id, x.label, x.kind, x.plan, x.active]), [
      ['todas', 'Todas as contas', 'all', null, false],
      ['a', 'trabalho', 'account', 'Ultra', false],
      ['b', 'pessoal', 'account', 'Pro', true],
      ['apikey', 'API key', 'apikey', null, false],
    ]);
  }));

test('listViews: sem resposta por API key, a visão apikey não aparece', () => {
  const t = setup({ seed: false });
  const { ctx } = testCtx({ history: SEED, cfg: t.cfg });
  try {
    assert.deepEqual(listViews(t.db, ctx, NOW_B).map((x) => x.id), ['todas', 'a', 'b']);
  } finally {
    t.cleanup();
  }
});

test('listViews: com uma visão só, sem a Todas', () => {
  const t = setup({ seed: false });
  const historyFile = path.join(tmpDir('claude-stats-ctx-'), 'account-history.jsonl');
  const ctx = createContext({ cfg: t.cfg, accounts: loadAccounts(FIXTURE_ACCOUNTS).slice(0, 1), historyFile });
  try {
    assert.deepEqual(listViews(t.db, ctx, NOW_B).map((x) => x.id), ['a']);
  } finally {
    t.cleanup();
  }
});

test('visões: na API key os Tokens de Assinatura descontam a leitura de cache pela razão de preço', () =>
  withViews(({ db, K, T }) => {
    // k = 0,2 ÷ 4 = 0,05: 350 + 0,05 × 1000 = 400, o mesmo número da linha da API key na Todas.
    const w = weekSummary(db, K, NOW_B);
    assert.equal(w.sub, 400);
    assert.equal(w.complete, 1350);
    const d = day(db, K, '2026-11-06', NOW_B);
    assert.equal(d.sub, 400);
    assert.equal(d.byModel[0].sub, 400);
    assert.equal(d.byModel[0].complete, 1350);
    assert.equal(d.byModel[0].weight, 1);
    assert.equal(d.byType.cacheReadWeighted, 50);
    assert.equal(d.byType.modelExtra, 0);
    assert.equal(d.sub, day(db, T, '2026-11-06', NOW_B).byAccount.find((x) => x.id === 'apikey').sub);
  }));

test('visões: na API key o painel do dia não conta as respostas em dobro', () =>
  withViews(({ db, K }) => {
    assert.equal(day(db, K, '2026-11-06', NOW_B).responses, 1);
  }));

test('week: totais, sessões, API key e divisão por modelo da semana de reset', () => {
  withSetup({}, ({ db, cfg }) => {
    const w = week(db, cfg, '2026-10-19', NOW);
    assert.equal(w.key, '2026-10-19');
    assert.equal(w.startMs, L('2026-10-19T08:00:00'));
    assert.equal(w.endMs, L('2026-10-26T08:00:00'));
    assert.equal(w.sub, 900);
    assert.equal(w.complete, 2700);
    assert.equal(w.stat, 2700);
    assert.equal(w.sessions, 1);
    assert.equal(w.responses, 2);
    assert.deepEqual(w.byModel.map((m) => [m.model, m.sub]), [['claude-opus-5-5', 900]]);
    assert.deepEqual(w.byType, { input: 200, output: 100, cacheCreation: 400, cacheRead: 2000, cacheReadWeighted: 200, modelExtra: 0 });
    const w26 = week(db, cfg, '2026-10-26', NOW);
    assert.equal(w26.sub, 450);
    assert.equal(w26.sessions, 2);
    assert.equal(w26.responses, 2);
    assert.equal(w26.apiKey.tokens, 1350);
    assert.equal(w26.apiKey.responses, 1);
  });
});

test('week: a madrugada de segunda antes do reset fica na semana anterior', () => {
  withSetup({}, ({ db, cfg, add }) => {
    add('M1', '2026-10-26T07:00:00', 'a');
    assert.equal(week(db, cfg, '2026-10-19', NOW).sub, 1350);
    assert.equal(week(db, cfg, '2026-10-26', NOW).sub, 450);
  });
});

test('week: bate com a célula da semana no month(), com % e troca de plano', () => {
  withSetup({}, ({ db, cfg, sample }) => {
    // Leitura antes do reset de 12/10, para a semana da troca de plano ter cobertura do %.
    sample('2026-10-12T07:00:00', 80);
    planChangeSamples(sample);
    sample('2026-10-27T09:00:00', 10, 0);
    sample('2026-10-28T11:00:00', 12, 30, 'probe');
    for (const mw of month(db, cfg, '2026-10', NOW).weeks) {
      const w = week(db, cfg, mw.key, NOW);
      for (const k of ['startMs', 'endMs', 'sub', 'complete', 'stat', 'usd', 'pct', 'pctEst', 'plans', 'mixed', 'extraUsage']) {
        assert.deepEqual(w[k], mw[k], `${mw.key}.${k}`);
      }
    }
    assert.ok(Object.keys(week(db, cfg, '2026-10-12', NOW).pct.byPlan).length === 2);
  });
});

test('week: incompleto quando algum dia da semana é incompleto', () => {
  withSetup({}, ({ db, cfg, cache }) => {
    cache('2026-10-21', 'claude-opus-5-5', 999999);
    assert.equal(week(db, cfg, '2026-10-19', NOW).incomplete, true);
    assert.equal(week(db, cfg, '2026-10-26', NOW).incomplete, false);
  });
});

test('week: semana futura tem totais zerados e nenhum %', () => {
  withSetup({}, ({ db, cfg }) => {
    const w = week(db, cfg, '2026-11-02', NOW);
    assert.equal(w.sub, 0);
    assert.equal(w.pct, null);
    assert.equal(w.pctEst, null);
    assert.deepEqual(w.byModel, []);
  });
});

// ---------- semana com leitura parcial ----------

// Conta b calibrada (14 pontos em 900 tokens no Pro) e com a última leitura da semana de 04/11 em 06/11 19h, 15%.
// resp: resposta da b com 450 tokens, que valem 7 pontos.
function withPartial(fn) {
  return withViews((t) => {
    const resp = (id, iso) => {
      t.add(id, iso, 'sb');
      t.db.prepare("UPDATE responses SET account = 'b' WHERE id = ?").run(id);
    };
    resp('B2', '2026-11-06T18:00:00');
    t.s('probe', '2026-11-06T17:00:00', 10, { account: 'b' });
    t.s('probe', '2026-11-06T19:00:00', 15, { account: 'b' });
    fn({ ...t, resp, read: (iso, pct) => t.s('probe', iso, pct, { account: 'b' }) });
  });
}
const AFTER = L('2026-11-19T12:00:00');
const LAST_READ = L('2026-11-06T19:00:00');

test('semana com leitura parcial: o lido mais o estimado do fim, com o oficial à parte', () =>
  withPartial(({ db, resp, B }) => {
    resp('B3', '2026-11-10T10:00:00');
    const w = week(db, B, '2026-11-04', AFTER);
    assert.equal(w.pct, null);
    close(w.pctEst.byPlan.Pro, 22);
    assert.deepEqual(w.pctPartial, { byPlan: { Pro: 15 }, t: LAST_READ });
    const cell = month(db, B, '2026-11', AFTER).weeks.find((x) => x.key === '2026-11-04');
    const point = timeline(db, B, { gran: 'week', range: '3m' }, AFTER).points.find((x) => x.key === '2026-11-04');
    for (const x of [cell, point]) {
      assert.deepEqual([x.pct, x.pctEst, x.pctPartial], [w.pct, w.pctEst, w.pctPartial]);
    }
  }));

test('semana com leitura parcial: a Todas mostra o mesmo que a visão da conta', () =>
  withPartial(({ db, resp, B, T }) => {
    resp('B3', '2026-11-10T10:00:00');
    const w = week(db, B, '2026-11-04', AFTER);
    const of = (x) => x.byAccount[1];
    const all = [
      of(week(db, T, '2026-11-01', AFTER)),
      of(month(db, T, '2026-11', AFTER).weeks.find((x) => x.key === '2026-11-01')),
      of(timeline(db, T, { gran: 'week', range: '3m' }, AFTER).points.find((x) => x.key === '2026-11-01')),
    ];
    for (const x of all) assert.deepEqual([x.pct, x.pctEst, x.pctPartial], [w.pct, w.pctEst, w.pctPartial]);
  }));

test('semana com leitura parcial: sem tokens depois da última leitura, vale o oficial', () =>
  withPartial(({ db, B }) => {
    const w = week(db, B, '2026-11-04', AFTER);
    assert.deepEqual([w.pct, w.pctEst], [{ byPlan: { Pro: 15 } }, null]);
    assert.equal('pctPartial' in w, false);
  }));

test('semana com leitura parcial: leitura na última hora da semana vale como completa', () =>
  withPartial(({ db, resp, read, B }) => {
    read('2026-11-11T02:00:00', 40);
    resp('B3', '2026-11-11T02:30:00');
    assert.deepEqual(week(db, B, '2026-11-04', AFTER).pct, { byPlan: { Pro: 40 } });
  }));

test('semana com leitura parcial: estimativa que não muda o número na tela fica de fora', () =>
  withPartial(({ db, resp, B }) => {
    resp('B3', '2026-11-10T10:00:00');
    const tokens = (n) => db.prepare("UPDATE responses SET input = ?, output = 0, cache_creation = 0, cache_read = 0 WHERE id = 'B3'").run(n);
    tokens(30); // 0,47 ponto
    assert.deepEqual(week(db, B, '2026-11-04', AFTER).pct, { byPlan: { Pro: 15 } });
    tokens(40); // 0,62 ponto
    close(week(db, B, '2026-11-04', AFTER).pctEst.byPlan.Pro, 15 + 40 * 14 / 900);
  }));

test('semana com leitura parcial: a soma para em 100%, e quem já estava em 100% fica oficial', () =>
  withPartial(({ db, resp, read, B }) => {
    resp('B3', '2026-11-10T10:00:00');
    read('2026-11-09T10:00:00', 96);
    close(week(db, B, '2026-11-04', AFTER).pctEst.byPlan.Pro, 100);
    read('2026-11-09T12:00:00', 100);
    assert.deepEqual(week(db, B, '2026-11-04', AFTER).pct, { byPlan: { Pro: 100 } });
  }));

test('semana com leitura parcial: plano sem taxa fica no oficial', () =>
  withViews(({ db, add, A }) => {
    add('A2', '2026-11-07T10:00:00', 'sa');
    db.prepare("UPDATE responses SET account = 'a' WHERE id = 'A2'").run();
    const w = week(db, A, '2026-11-02', AFTER);
    assert.equal(w.pctEst, null);
    assert.equal('pctPartial' in w, false);
  }));

test('semana em curso: só conta como parcial depois de uma hora sem leitura', () =>
  withPartial(({ db, resp, B }) => {
    resp('B3', '2026-11-06T19:20:00');
    assert.deepEqual(week(db, B, '2026-11-04', L('2026-11-06T20:00:00')).pct, { byPlan: { Pro: 15 } });
    close(week(db, B, '2026-11-04', L('2026-11-06T20:01:00')).pctEst.byPlan.Pro, 22);
  }));

test('semana com leitura parcial e troca de plano: cada plano que zera o % tem o seu fim', () =>
  withPartial(({ db, resp, read, B }) => {
    const swap = L('2026-11-07T00:00:00');
    const [pro] = B.plans;
    const V = (extra) => ({ ...B, plans: [{ ...pro, toMs: swap }, { ...pro, name: 'Max', fromMs: swap, ...extra }] });
    resp('B3', '2026-11-06T22:00:00'); // fim do Pro, sem leitura
    read('2026-11-07T10:00:00', 25);
    read('2026-11-11T02:30:00', 30);
    const reset = week(db, V({}), '2026-11-04', AFTER);
    // As leituras deste teste entram na calibração, então o esperado sai da taxa vigente.
    close(reset.pctEst.byPlan.Pro, 15 + 450 / weekSummary(db, B, AFTER).pctRates.Pro.tokensPerPct);
    assert.equal(reset.pctEst.byPlan.Max, 30);
    assert.deepEqual(reset.pctPartial, { byPlan: { Pro: 15, Max: 30 }, t: L('2026-11-11T02:30:00') });
    // Com o % continuando, a leitura de 07/11 já inclui o fim do Pro.
    assert.deepEqual(week(db, V({ pctContinues: true }), '2026-11-04', AFTER).pct, { byPlan: { Pro: 15, Max: 15 } });
  }));

test('semana com leitura parcial: o fim que atravessa uma troca com o % continuando soma os tokens de cada plano', () =>
  withPartial(({ db, resp, B }) => {
    const swap = L('2026-11-08T00:00:00');
    const [pro] = B.plans;
    const V = { ...B, plans: [{ ...pro, toMs: swap }, { ...pro, name: 'Max', fromMs: swap, pctContinues: true }] };
    resp('B3', '2026-11-07T10:00:00');
    resp('B4', '2026-11-09T10:00:00'); // Max, sem taxa: fica de fora
    const w = week(db, V, '2026-11-04', AFTER);
    close(w.pctEst.byPlan.Pro, 22);
    assert.equal('Max' in w.pctEst.byPlan, false);
  }));

test('semana com leitura parcial: o teto de 100% vale para a soma dos trechos', () =>
  withPartial(({ db, resp, read, B }) => {
    const swap = L('2026-11-08T00:00:00');
    const [pro] = B.plans;
    const V = { ...B, plans: [{ ...pro, toMs: swap }, { ...pro, fromMs: swap, pctContinues: true }] };
    read('2026-11-07T09:00:00', 96);
    resp('B3', '2026-11-07T10:00:00');
    resp('B4', '2026-11-09T10:00:00');
    close(week(db, V, '2026-11-04', AFTER).pctEst.byPlan.Pro, 100);
  }));

test('leitura parcial: dia e mês continuam com o % do período', () =>
  withPartial(({ db, resp, B }) => {
    resp('B3', '2026-11-06T22:00:00');
    assert.deepEqual(day(db, B, '2026-11-06', AFTER).pct, { byPlan: { Pro: 15 } });
    const nov = timeline(db, B, { gran: 'month', range: '3m' }, AFTER).points.find((p) => p.key === '2026-11');
    assert.ok(nov.pct.byPlan.Pro > 0);
    assert.equal('pctPartial' in nov, false);
  }));

// ---------- visão Todas ----------

// Como withViews, mas só com as respostas que o teste der: para os casos que mudam a API key da fixture.
function withParts(addResponses, fn) {
  const t = setup({ seed: false });
  const { ctx } = testCtx({ history: SEED, cfg: t.cfg });
  addResponses(t);
  attribute(t.db, ctx);
  try {
    fn({ ...t, ctx, T: ctx.viewCfg('todas') });
  } finally {
    t.cleanup();
  }
}

test('Todas: dia soma as três partes, com a API key descontada pela razão de preço', () =>
  withViews(({ db, T }) => {
    const d = day(db, T, '2026-11-06', NOW_B);
    // A API key entra com k = 0,2 ÷ 4 = 0,05 na leitura de cache: 350 + 0,05 × 1000 = 400.
    assert.equal(d.sub, 1300);
    assert.equal(d.complete, 4050);
    assert.equal(d.stat, 4050);
    close(d.usd, 3 * USD_U);
    assert.equal(d.responses, 3);
    assert.equal(d.sessions, 3);
    assert.equal(d.apiKey.tokens, 1350);
    assert.deepEqual(d.byAccount.map((x) => [x.id, x.label, x.kind, x.sub, x.complete]), [
      ['a', 'trabalho', 'account', 450, 1350],
      ['b', 'pessoal', 'account', 450, 1350],
      ['apikey', 'API key', 'apikey', 400, 1350],
    ]);
    assert.deepEqual(d.byAccount.map((x) => [x.stat, x.responses]), [[1350, 1], [1350, 1], [1350, 1]]);
    close(d.byAccount[2].usd, USD_U);
    assert.equal(d.byModel.length, 1);
    assert.equal(d.byModel[0].sub, 1300);
    assert.equal(d.byModel[0].complete, 4050);
    // 0,1 × 2000 da assinatura + 0,05 × 1000 da API key.
    assert.equal(d.byType.cacheReadWeighted, 250);
  }));

test('Todas: semana de domingo a domingo', () =>
  withViews(({ db, T }) => {
    const w = week(db, T, '2026-11-01', NOW_B);
    assert.equal(w.startMs, L('2026-11-01T00:00:00'));
    assert.equal(w.endMs, L('2026-11-08T00:00:00'));
    assert.equal(w.sub, 1300);
  }));

test('Todas: mês com a semana na coluna de domingo', () =>
  withViews(({ db, T }) => {
    const m = month(db, T, '2026-11', NOW_B);
    assert.deepEqual(m.weeks.map((x) => x.key), ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']);
    m.weeks.forEach((x, i) => assert.equal(m.days[i * 7].date, x.key));
    assert.equal(m.weeks[0].sub, 1300);
    assert.equal(m.days.find((x) => x.date === '2026-11-06').sub, 1300);
    assert.equal(m.weeks[0].byAccount.length, 3);
  }));

test('Todas: segunda 07h da conta a cai na semana dom–sáb, não na semana de reset dela', () =>
  withViews(({ db, add, T }) => {
    add('A2', '2026-11-09T07:00:00', 'sa');
    // Na linha do tempo da fixture a b já é a ativa em 09/11: a resposta vai à mão para a a, cuja semana de reset
    // (segunda 08h, a mesma do cfg global que gravou o week) ainda é a de 02/11.
    db.prepare("UPDATE responses SET account = 'a' WHERE id = 'A2'").run();
    assert.equal(db.prepare("SELECT week FROM responses WHERE id = 'A2'").get().week, '2026-11-02');
    const now = L('2026-11-10T12:00:00');
    assert.equal(month(db, T, '2026-11', now).weeks.find((x) => x.key === '2026-11-08').sub, 450);
    const tl = timeline(db, T, { gran: 'week', range: '3m' }, now);
    assert.equal(tl.points.find((p) => p.key === '2026-11-08').sub, 450);
    assert.equal(tl.points.find((p) => p.key === '2026-11-01').sub, 1300);
  }));

test('Todas: timeline diária sem cum', () =>
  withViews(({ db, T }) => {
    const tl = timeline(db, T, { gran: 'day', range: '3m' }, NOW_B);
    assert.ok(tl.points.length > 0);
    assert.ok(tl.points.every((p) => !('cum' in p)));
  }));

test('Todas: sem resposta de API key, a parte some', () =>
  withParts(({ add }) => {
    add('A1', '2026-11-06T10:00:00', 'sa');
    add('B1', '2026-11-06T15:00:00', 'sb');
  }, ({ db, T }) => {
    assert.deepEqual(day(db, T, '2026-11-06', NOW_B).byAccount.map((x) => x.id), ['a', 'b']);
  }));

test('Todas: modelo da API key sem preço entra com w', () =>
  withParts(({ db, add }) => {
    add('A1', '2026-11-06T10:00:00', 'sa');
    add('B1', '2026-11-06T15:00:00', 'sb');
    add('K1', '2026-11-06T15:30:00', 'sk', { model: 'modelo-sem-preco' });
    db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  }, ({ db, T }) => {
    // Sem preço não há k: 350 + 0,1 × 1000, e não o cache a 100%.
    assert.equal(day(db, T, '2026-11-06', NOW_B).byAccount.find((x) => x.id === 'apikey').sub, 450);
  }));

test('Todas: dia incompleto compara o stats-cache com todas as respostas', () =>
  withViews(({ db, cache, T }) => {
    cache('2026-10-01', 'claude-opus-5-5', 1000);
    const d = day(db, T, '2026-10-01', NOW_B);
    assert.equal(d.incomplete, true);
    // Dia sem resposta e incompleto é desconhecido no total e em cada parte, e sem sub não há ≈0% inventado.
    assert.equal(d.sub, null);
    assert.deepEqual(d.byAccount.map((x) => x.sub), [null, null, null]);
    assert.deepEqual(d.byAccount.map((x) => x.pctEst), [null, null, null]);
  }));

test("Todas: resposta sem conta ('') fica fora das somas", () =>
  withViews(({ db, add, T }) => {
    add('X1', '2026-11-06T11:00:00', 'sx');
    db.prepare("UPDATE responses SET account = '' WHERE id = 'X1'").run();
    const d = day(db, T, '2026-11-06', NOW_B);
    assert.equal(d.sub, 1300);
    assert.equal(d.complete, 4050);
    assert.equal(d.stat, 4050);
    assert.equal(d.responses, 3);
    assert.deepEqual(d.byAccount.map((x) => [x.id, x.sub, x.responses]), [['a', 450, 1], ['b', 450, 1], ['apikey', 400, 1]]);
  }));

test('Todas: preço com entrada 0 não dá k infinito, a API key cai no w', () =>
  withParts(({ db, cfg, add }) => {
    cfg.prices['modelo-gratis'] = { input: 0, output: 0, cacheRead: 0.2 };
    add('A1', '2026-11-06T10:00:00', 'sa');
    add('B1', '2026-11-06T15:00:00', 'sb');
    add('K1', '2026-11-06T15:30:00', 'sk', { model: 'modelo-gratis' });
    db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  }, ({ db, T }) => {
    // 350 + 0,1 × 1000, e não 0,2 ÷ 0.
    assert.equal(day(db, T, '2026-11-06', NOW_B).byAccount.find((x) => x.id === 'apikey').sub, 450);
  }));

test('Todas: % de cada conta no dia é o da visão dela, e a API key não tem %', () =>
  withViews(({ db, A, T }) => {
    const d = day(db, T, '2026-11-06', NOW_B);
    const dA = day(db, A, '2026-11-06', NOW_B);
    assert.deepEqual(d.byAccount[0].pct, dA.pct);
    assert.deepEqual(d.byAccount[0].pct, { byPlan: { Ultra: 2 } });
    assert.deepEqual(d.byAccount[1].pct, { byPlan: { Pro: 5 } });
    assert.equal(d.byAccount[2].pct, null);
    assert.equal(d.byAccount[2].pctEst, null);
    // A leitura das 12h da a cobre o trecho desde 05/11 23h: lacuna, como na visão dela.
    assert.equal(d.byAccount[0].pctGap, dA.pctGap);
    assert.deepEqual(d.byAccount.map((x) => [x.plans, x.mixed, x.pctGap, x.extraUsage]), [
      [['Ultra'], false, true, false],
      [['Pro'], false, false, false],
      [[], false, false, false],
    ]);
    assert.equal(d.pct, null);
    assert.equal(d.pctEst, null);
    assert.equal(d.pctGap, true);
  }));

test('Todas: % estimado de cada conta é o da visão dela, com os tokens dela', () =>
  withViews(({ db, add, s, A, B, T }) => {
    // Duas janelas de calibração do Pro na b: 1→10 sobre B1 e 10→15 sobre B2 (14 pontos em 900 tokens).
    add('B2', '2026-11-06T18:00:00', 'sb');
    add('B3', '2026-11-07T10:00:00', 'sb');
    db.prepare("UPDATE responses SET account = 'b' WHERE id IN ('B2', 'B3')").run();
    s('probe', '2026-11-06T17:00:00', 10, { account: 'b' });
    s('probe', '2026-11-06T19:00:00', 15, { account: 'b' });
    const now = L('2026-11-08T12:00:00');
    const d = day(db, T, '2026-11-07', now);
    // Dia sem leitura da b: os 450 tokens dela × a taxa do Pro.
    assert.deepEqual(d.byAccount[1].pctEst, day(db, B, '2026-11-07', now).pctEst);
    close(d.byAccount[1].pctEst.byPlan.Pro, 450 * 14 / 900);
    // A a não tem taxa do Ultra: sem estimativa, como na visão dela.
    assert.equal(d.byAccount[0].pctEst, null);
    assert.equal(day(db, A, '2026-11-07', now).pctEst, null);
    assert.equal(d.pctEst, null);
  }));

// Leituras da b em três semanas dom–sáb: o ciclo dela vai de quarta 03h a quarta 03h.
function cycleSamples(s) {
  s('probe', '2026-11-08T10:00:00', 20, { account: 'b' });
  s('probe', '2026-11-10T10:00:00', 30, { account: 'b' });
  s('probe', '2026-11-11T10:00:00', 4, { account: 'b' }); // ciclo novo, quarta 11/11 03h
  s('probe', '2026-11-12T10:00:00', 10, { account: 'b' });
  s('probe', '2026-11-17T10:00:00', 25, { account: 'b' }); // já depois do sábado 14/11
}
const CYCLE_11 = { startMs: L('2026-11-11T03:00:00'), endMs: L('2026-11-18T03:00:00') };

test('Todas: na semana, o % de cada conta é o do ciclo que começou nela, inteiro, mesmo passando do sábado', () =>
  withViews(({ db, s, B, T }) => {
    const LATER = L('2026-11-19T12:00:00');
    cycleSamples(s);
    const w = week(db, T, '2026-11-08', LATER);
    const b = w.byAccount[1];
    // 4 + 6 + 15 do ciclo de 11/11; os 25 pontos de 08 e 10/11 são do ciclo anterior.
    assert.deepEqual(b.pct, { byPlan: { Pro: 25 } });
    assert.deepEqual(b.pct, week(db, B, '2026-11-11', LATER).pct);
    assert.deepEqual(b.cycle, CYCLE_11);
    assert.equal(b.pctGap, false);
    assert.equal(w.pct, null, 'nunca somado entre contas');
    // O ciclo anterior fica na semana em que começou (quarta 04/11).
    assert.deepEqual(week(db, T, '2026-11-01', LATER).byAccount[1].pct, { byPlan: { Pro: 30 } });
  }));

test('Todas: calendário e linha do tempo por semana usam o mesmo % do ciclo que o painel', () =>
  withViews(({ db, s, T }) => {
    const LATER = L('2026-11-19T12:00:00');
    cycleSamples(s);
    const cell = month(db, T, '2026-11', LATER).weeks.find((x) => x.key === '2026-11-08').byAccount[1];
    const point = timeline(db, T, { gran: 'week', range: '3m' }, LATER).points.find((x) => x.key === '2026-11-08').byAccount[1];
    for (const b of [cell, point]) {
      assert.deepEqual(b.pct, { byPlan: { Pro: 25 } });
      assert.deepEqual(b.cycle, CYCLE_11);
    }
  }));

test('Todas: semana em que o ciclo da conta ainda não começou fica sem %, com o ciclo dito', () =>
  withViews(({ db, s, T }) => {
    cycleSamples(s);
    const b = week(db, T, '2026-11-08', L('2026-11-10T12:00:00')).byAccount[1];
    assert.equal(b.pct, null);
    assert.equal(b.pctEst, null);
    assert.deepEqual(b.cycle, CYCLE_11);
  }));

test('Todas: o % estimado da semana sai dos tokens do ciclo inteiro; os tokens mostrados seguem de domingo a sábado', () =>
  withViews(({ db, add, s, T }) => {
    // As duas janelas de calibração do Pro: 14 pontos em 900 tokens.
    add('B2', '2026-11-06T18:00:00', 'sb');
    add('B4', '2026-11-12T10:00:00', 'sb'); // no ciclo de 11/11 e na semana dom–sáb
    add('B5', '2026-11-16T10:00:00', 'sb'); // no mesmo ciclo, já na semana seguinte
    add('B6', '2026-11-17T10:00:00', 'sb'); // idem
    add('B7', '2026-11-10T10:00:00', 'sb'); // na semana dom–sáb, mas no ciclo anterior
    db.prepare("UPDATE responses SET account = 'b' WHERE id IN ('B2', 'B4', 'B5', 'B6', 'B7')").run();
    s('probe', '2026-11-06T17:00:00', 10, { account: 'b' });
    s('probe', '2026-11-06T19:00:00', 15, { account: 'b' });
    const b = week(db, T, '2026-11-08', L('2026-11-19T12:00:00')).byAccount[1];
    assert.equal(b.pct, null);
    close(b.pctEst.byPlan.Pro, 1350 * 14 / 900); // B4 + B5 + B6
    assert.equal(b.sub, 900); // B4 + B7
  }));

test('Todas: o uso extra segue a semana de domingo a sábado, e não o ciclo', () =>
  withViews(({ db, s, T }) => {
    cycleSamples(s);
    s('probe', '2026-11-15T10:00:00', 20, { account: 'b' });
    const extra = db.prepare('UPDATE usage_samples SET extra = ? WHERE t = ?');
    extra.run(0, L('2026-11-12T10:00:00'));
    extra.run(5, L('2026-11-15T10:00:00')); // domingo, ainda no ciclo de 11/11
    const LATER = L('2026-11-19T12:00:00');
    assert.equal(week(db, T, '2026-11-08', LATER).byAccount[1].extraUsage, false);
    assert.equal(week(db, T, '2026-11-15', LATER).byAccount[1].extraUsage, true);
  }));

// A Todas com a conta b alterada.
const withB = (T, change) => ({ ...T, parts: T.parts.map((p) => (p.id === 'b' ? { ...p, cfg: { ...p.cfg, ...change(p.cfg) } } : p)) });

test('Todas: conta que zera no domingo 00h tem por ciclo a própria semana', () =>
  withViews(({ db, T }) => {
    const T2 = withB(T, () => ({ weekReset: { weekday: 7, time: '00:00' } }));
    const w = week(db, T2, '2026-11-08', L('2026-11-19T12:00:00'));
    assert.deepEqual(w.byAccount[1].cycle, { startMs: w.startMs, endMs: w.endMs });
  }));

test('Todas: troca de plano antes do ciclo começar não marca a semana como mista', () =>
  withViews(({ db, T }) => {
    const swap = L('2026-11-08T12:00:00'); // domingo, com o ciclo começando na quarta
    const T2 = withB(T, ({ plans: [p] }) => ({ plans: [{ ...p, toMs: swap }, { ...p, name: 'Max', fromMs: swap }] }));
    const LATER = L('2026-11-19T12:00:00');
    const b = week(db, T2, '2026-11-08', LATER).byAccount[1];
    assert.deepEqual([b.plans, b.mixed], [['Max'], false]);
    const before = week(db, T2, '2026-11-01', LATER).byAccount[1]; // ciclo de 04/11 a 11/11
    assert.deepEqual([before.plans, before.mixed], [['Pro', 'Max'], true]);
  }));

test('Todas: no dia e no mês o % continua o do período, sem ciclo', () =>
  withViews(({ db, s, B, T }) => {
    const LATER = L('2026-11-19T12:00:00');
    cycleSamples(s);
    const d = day(db, T, '2026-11-12', LATER).byAccount[1];
    assert.deepEqual(d.pct, { byPlan: { Pro: 6 } });
    assert.equal('cycle' in d, false);
    const of = (v) => timeline(db, v, { gran: 'month', range: '3m' }, LATER).points.find((p) => p.key === '2026-11');
    assert.deepEqual(of(T).byAccount[1].pct, of(B).pct);
    assert.equal('cycle' in of(T).byAccount[1], false);
  }));

test('Todas: topo com cada conta na sua semana', () =>
  withViews(({ db, T }) => {
    const s = weekSummary(db, T, NOW_B);
    assert.equal(s.week.key, '2026-11-01');
    assert.equal(s.sub, 1300);
    assert.equal(s.pct, null);
    assert.equal(s.session, null);
    assert.equal(s.currentPlan, null);
    assert.deepEqual(s.view, { id: 'todas', kind: 'all' });
    assert.deepEqual(s.weekReset, { weekday: 7, time: '00:00' });
    assert.deepEqual(s.accounts.map((x) => [x.id, x.plan, x.pct.last.value]), [['a', 'Ultra', 100], ['b', 'Pro', 5]]);
    assert.deepEqual(Object.keys(s.accounts[0]).sort(),
      ['extraUsage', 'id', 'label', 'pct', 'plan', 'session', 'week', 'weekReset']);
    assert.deepEqual(s.accounts.map((x) => x.label), ['trabalho', 'pessoal']);
    assert.equal(s.accounts[0].week.startMs, L('2026-11-02T08:00:00'));
    assert.equal(s.accounts[1].week.startMs, L('2026-11-04T03:00:00'));
    assert.deepEqual(s.accounts[1].weekReset, { weekday: 3, time: '03:00' });
    assert.equal(s.accounts[1].session.pct, 32);
    assert.equal(s.accounts[0].session, null);
    assert.deepEqual(s.planOrder, ['5x', '20x', 'Ultra', 'Pro']);
    // Primeira leitura de qualquer conta: o Desktop da a em 05/11.
    assert.equal(s.pctSince, L('2026-11-05T23:00:00'));
  }));

test('Todas: a taxa do % estimado do topo é a mesma das visões de conta', () =>
  withViews(({ db, add, s, A, B, T }) => {
    // As duas janelas de calibração do Pro na b, como no teste do estimado: sem elas a taxa é {} em todas as visões.
    add('B2', '2026-11-06T18:00:00', 'sb');
    db.prepare("UPDATE responses SET account = 'b' WHERE id = 'B2'").run();
    s('probe', '2026-11-06T17:00:00', 10, { account: 'b' });
    s('probe', '2026-11-06T19:00:00', 15, { account: 'b' });
    const now = L('2026-11-08T12:00:00');
    const rates = weekSummary(db, T, now).pctRates;
    assert.deepEqual(Object.keys(rates), ['Pro']);
    close(rates.Pro.tokensPerPct, 900 / 14);
    assert.deepEqual(weekSummary(db, A, now).pctRates, rates);
    assert.deepEqual(weekSummary(db, B, now).pctRates, rates);
  }));

test('taxa do % estimado: ajustada uma vez para todas as visões, e não uma vez por visão', () =>
  withViews(({ db, A, B, T }) => {
    const now = L('2026-11-08T12:00:00');
    weekSummary(db, A, now); // ajusta a taxa e guarda a série da a
    // Cada ajuste lê a série do % de cada conta (viewSamples); depois do primeiro, só a série própria da visão é lida.
    const prepare = db.prepare;
    let reads = 0;
    db.prepare = (sql) => {
      if (sql.includes('week_pct AS weekPct')) reads++;
      return prepare.call(db, sql);
    };
    try {
      weekSummary(db, B, now);
      assert.equal(reads, 1, 'só a série da b, para os incrementos dela');
      reads = 0;
      weekSummary(db, T, now);
      assert.equal(reads, 0, 'a Todas reaproveita a taxa e as séries');
    } finally {
      db.prepare = prepare;
    }
  }));

test('Todas: conta desconhecida entra nas somas, com o e-mail de rótulo e sem %', () => {
  const t = setup({ seed: false });
  const Z = L('2026-11-06T15:45:00');
  const history = [...SEED, { t: Z, email: 'z@example.com', accountUuid: 'uuid-z', how: 'detected' }];
  const { ctx } = testCtx({ history, cfg: t.cfg });
  t.add('A1', '2026-11-06T10:00:00', 'sa');
  t.add('B1', '2026-11-06T15:00:00', 'sb');
  t.add('Z1', '2026-11-06T15:50:00', 'sz');
  attribute(t.db, ctx);
  try {
    const T = ctx.viewCfg('todas');
    const d = day(t.db, T, '2026-11-06', NOW_B);
    assert.deepEqual(d.byAccount.map((x) => [x.id, x.label, x.kind, x.sub]), [
      ['a', 'trabalho', 'account', 450],
      ['b', 'pessoal', 'account', 450],
      ['conta-z', 'z@example.com', 'account', 450],
    ]);
    assert.equal(d.sub, 1350);
    const z = d.byAccount[2];
    assert.deepEqual([z.pct, z.pctEst, z.plans, z.mixed, z.pctGap, z.extraUsage], [null, null, [], false, false, false]);
    assert.equal(timeline(t.db, T, { gran: 'week', range: '3m' }, NOW_B).points.at(-1).byAccount[2].sub, 450);
    // No topo só entra conta com plano vigente: a z não tem nenhum.
    assert.deepEqual(weekSummary(t.db, T, NOW_B).accounts.map((x) => x.id), ['a', 'b']);
  } finally {
    t.cleanup();
  }
});

test('Todas: no topo, só entra conta com plano vigente agora', () =>
  withViews(({ db, T }) => {
    // Antes do Pro da b (06/11 09:00) só a a tem plano.
    assert.deepEqual(weekSummary(db, T, L('2026-11-05T12:00:00')).accounts.map((x) => x.id), ['a']);
  }));

test('Todas: timeline mensal com o % médio por semana de cada conta', () =>
  withViews(({ db, s, A, T }) => {
    const nov = (cfg, now) =>
      timeline(db, cfg, { gran: 'month', range: '3m' }, now).points.find((p) => p.key === '2026-11');
    assert.deepEqual(nov(T, NOW_B).byAccount[0].pct, nov(A, NOW_B).pct);
    // Com uma leitura da a antes de novembro o mês fica coberto: 100 pontos de Ultra em ~2,8 semanas até agora.
    s('desktop', '2026-10-30T10:00:00', 90, { account: 'a' });
    const now = L('2026-11-20T12:00:00');
    assert.deepEqual(nov(T, now).byAccount[0].pct, nov(A, now).pct);
    close(nov(T, now).byAccount[0].pct.byPlan.Ultra, 100 / ((now - L('2026-11-01T00:00:00')) / (7 * 86400000)));
  }));

test('Todas: planChanges com o rótulo da conta', () =>
  withViews(({ db, T }) => {
    assert.deepEqual(timeline(db, T, { gran: 'day', range: '3m' }, NOW_B).planChanges, [
      { t: L('2026-10-17T15:15:00'), from: '5x', to: '20x', account: 'trabalho' },
      { t: L('2026-10-31T14:15:00'), from: '20x', to: 'Ultra', account: 'trabalho' },
    ]);
  }));

// ---------- conta api: ciclo e crédito ----------

import { FIXTURE_ACCOUNTS_API } from './helpers.js';

// Ciclo da fixture: dia 18 às 00:00 UTC, que é 17 às 21h local. API_NOW ainda está no ciclo de 18/10 (17/11 23:30
// UTC); API_NEXT já está no de 18/11 (18/11 01:30 UTC).
const API_NOW = L('2026-11-17T20:30:00');
const API_NEXT = L('2026-11-17T22:30:00');
const creditOf = (usd) => (usd / 200) * 100;
const CYCLE_OCT = { startMs: Date.parse('2026-10-18T00:00:00Z'), endMs: Date.parse('2026-11-18T00:00:00Z') };

// Respostas por chave (sessão sk = key) em volta da virada do ciclo: K1 e K3 no ciclo de 18/10, K2 no de 18/11 (as
// duas últimas no mesmo dia local, 17/11). A1 é da conta a.
function withApi(fn, { accountsFile = FIXTURE_ACCOUNTS_API, keys = true, extra = () => {} } = {}) {
  const t = setup({ seed: false });
  const { ctx } = testCtx({ history: SEED, cfg: t.cfg, accountsFile });
  t.add('A1', '2026-11-06T10:00:00', 'sa');
  if (keys) {
    t.add('K1', '2026-10-25T10:00:00', 'sk');
    t.add('K3', '2026-11-17T20:00:00', 'sk');
    t.add('K2', '2026-11-17T22:00:00', 'sk');
    t.db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  }
  extra(t);
  attribute(t.db, ctx);
  try {
    fn({ ...t, ctx, A: ctx.viewCfg('a'), K: ctx.viewCfg('apikey'), T: ctx.viewCfg('todas') });
  } finally {
    t.cleanup();
  }
}

// A fixture com a conta api, trocando só os períodos de crédito.
function apiAccountsWith(credits) {
  const json = JSON.parse(fs.readFileSync(FIXTURE_ACCOUNTS_API, 'utf8'));
  json.accounts.find((a) => a.type === 'api').credits = credits;
  const file = path.join(tmpDir('claude-stats-acc-'), 'accounts.json');
  fs.writeFileSync(file, JSON.stringify(json));
  return file;
}

test('resumo da API: ciclo atual com US$, crédito e %', () =>
  withApi(({ db, K }) => {
    const c = weekSummary(db, K, API_NOW).cycle;
    assert.equal(c.key, '2026-10');
    assert.equal(c.startMs, CYCLE_OCT.startMs);
    assert.equal(c.endMs, CYCLE_OCT.endMs);
    assert.equal(c.credit, 200);
    close(c.usd, 2 * USD_U);
    close(c.pct, creditOf(2 * USD_U));
    assert.deepEqual(Object.keys(c).sort(), ['complete', 'credit', 'endMs', 'key', 'pct', 'prevUsd', 'startMs', 'stat', 'sub', 'usd']);
  }));

test('resumo da API: o ciclo traz completo e estatístico, e a linha api da Todas não', () =>
  withApi(({ db, K, T }) => {
    const c = weekSummary(db, K, API_NOW).cycle;
    assert.equal(typeof c.complete, 'number');
    assert.equal(typeof c.stat, 'number');
    assert.equal(c.complete, 2700);
    assert.equal(c.sub, 800);
    const api = weekSummary(db, T, API_NOW).api;
    assert.ok(api);
    assert.equal('complete' in api, false);
    assert.equal('sub' in api, false);
    assert.equal('stat' in api, false);
  }));

test('resumo da API: depois das 21h do dia 17 já é o ciclo novo', () =>
  withApi(({ db, K }) => {
    const c = weekSummary(db, K, API_NEXT).cycle;
    assert.equal(c.key, '2026-11');
    assert.equal(c.startMs, CYCLE_OCT.endMs);
    close(c.usd, USD_U);
    assert.equal(c.prevUsd, 0);
  }));

test('resumo da API: o ciclo anterior vai até o mesmo ponto, sem passar do fim dele', () =>
  // K0 em 18/10 10:00 UTC, logo no começo do ciclo de 18/10.
  withApi(({ db, K }) => {
    // 2 dias e 15 h depois de 18/11: o mesmo ponto do ciclo de 18/10 pega K0.
    close(weekSummary(db, K, L('2026-11-20T12:00:00')).cycle.prevUsd, USD_U);
    // 30 dias e 23,5 h depois de 18/10: o ciclo de 18/09 tem 30 dias e acaba antes de K0.
    assert.equal(weekSummary(db, K, API_NOW).cycle.prevUsd, 0);
  }, { extra: ({ add }) => add('K0', '2026-10-18T07:00:00', 'sk') }));

test('resumo da API sem conta api: cycle null', () =>
  withApi(({ db, K }) => {
    assert.equal(weekSummary(db, K, API_NOW).cycle, null);
    // Sem conta api, nada de ciclo nem de crédito no calendário, no painel e na linha do tempo.
    const m = month(db, K, '2026-11', API_NEXT);
    assert.ok(m.days.every((d) => !('creditPct' in d) && !('cycleStart' in d)));
    assert.ok(m.weeks.every((w) => !('creditPct' in w)));
    assert.equal('creditPct' in day(db, K, '2026-11-17', API_NEXT), false);
    assert.equal('creditPct' in week(db, K, '2026-11-15', API_NEXT), false);
    const tl = timeline(db, K, { gran: 'month', range: 'all' }, API_NEXT);
    assert.deepEqual(tl.points.map((p) => [p.key, p.label]), [['2026-10', 'out/26'], ['2026-11', 'nov/26']]);
    assert.ok(tl.points.every((p) => !('creditPct' in p)));
  }, { accountsFile: FIXTURE_ACCOUNTS }));

test('com a conta api, as outras visões não ganham ciclo nem crédito', () =>
  withApi(({ db, A, T }) => {
    assert.equal('cycle' in weekSummary(db, A, API_NOW), false);
    assert.equal('cycle' in weekSummary(db, T, API_NOW), false);
    for (const v of [A, T]) {
      const m = month(db, v, '2026-11', API_NEXT);
      assert.ok(m.days.every((d) => !('creditPct' in d) && !('cycleStart' in d)));
      assert.ok(m.weeks.every((w) => !('creditPct' in w)));
      assert.equal('creditPct' in day(db, v, '2026-11-17', API_NEXT), false);
      assert.ok(timeline(db, v, { gran: 'month', range: 'all' }, API_NEXT).points.every((p) => !('creditPct' in p)));
    }
    assert.equal('creditPct' in week(db, A, '2026-11-16', API_NEXT), false);
    assert.equal('creditPct' in week(db, T, '2026-11-15', API_NEXT), false);
  }));

test('calendário da API: % do crédito na semana e no dia, início do ciclo no dia 17', () =>
  withApi(({ db, K }) => {
    const m = month(db, K, '2026-11', API_NEXT);
    const d = (date) => m.days.find((x) => x.date === date);
    assert.equal(d('2026-11-17').cycleStart, true);
    assert.equal(d('2026-11-18').cycleStart, false);
    assert.deepEqual(m.days.filter((x) => x.cycleStart).map((x) => x.date), ['2026-11-17']);
    // O instante exato do início do ciclo vai só no dia que tem a marca.
    assert.equal(d('2026-11-17').cycleStartAt, CYCLE_OCT.endMs);
    assert.deepEqual(m.days.filter((x) => 'cycleStartAt' in x).map((x) => x.date), ['2026-11-17']);
    close(m.weeks.find((w) => w.key === '2026-11-15').creditPct, creditOf(2 * USD_U));
    close(d('2026-11-17').creditPct, creditOf(2 * USD_U));
    assert.equal(d('2026-11-16').creditPct, 0);
    // Dia futuro: tem a marca do ciclo (todo dia da grade tem), mas não o % do crédito; semana futura, % null.
    assert.equal(d('2026-11-20').cycleStart, false);
    assert.equal('creditPct' in d('2026-11-20'), false);
    assert.equal(m.weeks.find((w) => w.key === '2026-11-22').creditPct, null);
    // O painel do dia e o da semana dão o mesmo % da célula.
    close(day(db, K, '2026-11-17', API_NEXT).creditPct, creditOf(2 * USD_U));
    close(week(db, K, '2026-11-15', API_NEXT).creditPct, creditOf(2 * USD_U));
    assert.equal(day(db, K, '2026-11-20', API_NEXT).creditPct, null);
    assert.equal(week(db, K, '2026-11-22', API_NEXT).creditPct, null);
  }));

test('calendário da API: período que começa antes do primeiro crédito fica sem %', () =>
  withApi(({ db, K }) => {
    const m = month(db, K, '2026-10', API_NEXT);
    const d = (date) => m.days.find((x) => x.date === date);
    // 17/10 local começa às 03:00 UTC, antes do crédito (18/10 00:00 UTC), e contém o início do ciclo.
    assert.equal(d('2026-10-17').cycleStart, true);
    assert.equal(d('2026-10-17').creditPct, null);
    assert.equal(d('2026-10-18').creditPct, 0);
    close(d('2026-10-25').creditPct, creditOf(USD_U));
  }));

test('linha do tempo da API: o mês é o ciclo', () =>
  withApi(({ db, K }) => {
    const tl = timeline(db, K, { gran: 'month', range: 'all' }, API_NEXT);
    assert.deepEqual(tl.points.map((p) => p.key), ['2026-10', '2026-11']);
    assert.deepEqual(tl.points.map((p) => p.label), ['18/out', '18/nov']);
    close(tl.points[0].usd, 2 * USD_U);
    close(tl.points[1].usd, USD_U);
    assert.equal(tl.points[0].startMs, CYCLE_OCT.startMs);
    assert.equal(tl.points[0].endMs, CYCLE_OCT.endMs);
    assert.equal(tl.points[1].endMs, Date.parse('2026-12-18T00:00:00Z'));
    assert.deepEqual(tl.points.map((p) => [p.complete, p.stat]), [[2700, 2700], [1350, 1350]]);
    close(tl.points[0].creditPct, creditOf(2 * USD_U));
    close(tl.points[1].creditPct, creditOf(USD_U));
    // Antes da virada, o último ponto é o ciclo de 18/10.
    assert.deepEqual(timeline(db, K, { gran: 'month', range: 'all' }, API_NOW).points.map((p) => p.key), ['2026-10']);
    // Semana e dia não mudam: domingo a sábado e dia local.
    assert.equal(timeline(db, K, { gran: 'week', range: 'all' }, API_NEXT).points.at(-1).key, '2026-11-15');
  }));

test('Todas: linha da API no topo', () => {
  withApi(({ db, T }) => {
    const api = weekSummary(db, T, API_NOW).api;
    assert.deepEqual(Object.keys(api).sort(), ['credit', 'endMs', 'label', 'pct', 'startMs', 'usd']);
    assert.equal(api.label, 'API - Teste');
    assert.equal(api.credit, 200);
    assert.equal(api.startMs, CYCLE_OCT.startMs);
    assert.equal(api.endMs, CYCLE_OCT.endMs);
    close(api.usd, 2 * USD_U);
    close(api.pct, creditOf(2 * USD_U));
  });
  withApi(({ db, T }) => {
    assert.equal(weekSummary(db, T, API_NOW).api, null);
  }, { accountsFile: FIXTURE_ACCOUNTS });
});

test('ciclo sem crédito vigente: pct null e sem linha na Todas', () =>
  withApi(({ db, K, T }) => {
    const c = weekSummary(db, K, API_NOW).cycle;
    assert.equal(c.credit, null);
    assert.equal(c.pct, null);
    close(c.usd, 2 * USD_U);
    assert.equal(weekSummary(db, T, API_NOW).api, null);
    assert.equal(month(db, K, '2026-11', API_NEXT).weeks.find((w) => w.key === '2026-11-15').creditPct, null);
  }, { accountsFile: apiAccountsWith([{ usd: 200, from: '2027-01-18T00:00:00Z', to: null }]) }));

test('sem resposta por chave, a Todas não tem linha da API', () =>
  withApi(({ db, T }) => {
    assert.equal(weekSummary(db, T, API_NOW).api, null);
  }, { keys: false }));
