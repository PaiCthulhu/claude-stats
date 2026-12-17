import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb, setMeta } from '../src/db.js';
import { createJobs } from '../src/jobs.js';
import { createServer } from '../src/server.js';
import { buildBars, resetLabel } from '../src/usageBars.js';
import { tmpDir, testCtx } from './helpers.js';

// Sábado 21/11/2026, 12:00 em São Paulo. A conta a zera segunda 08:00 e a b, quarta 03:00.
const NOW = Date.parse('2026-11-21T15:00:00Z');
const A_RESET = Date.parse('2026-11-23T11:00:00Z');
const B_RESET = Date.parse('2026-11-25T06:00:00Z');
const seconds = (ms) => ms / 1000;

function setup({ samples = [], drops = [], sideDrops = [] } = {}) {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 't.db'));
  const { ctx } = testCtx({ history: [{ t: null, email: 'a@example.com', account: 'a', how: 'seed' }] });
  const insert = db.prepare(
    `INSERT INTO usage_samples (source, t, session_pct, week_pct, session_reset, week_reset, account, stale)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const s of samples) {
    insert.run(
      s.source ?? 'probe', s.t, s.session ?? null, s.week, s.sessionReset ?? null, s.weekReset ?? null, s.account,
      s.stale ?? null,
    );
  }
  const writeDrops = (folder, list) => {
    fs.mkdirSync(folder);
    list.forEach((d, i) => {
      const file = path.join(folder, `s${i}.json`);
      fs.writeFileSync(file, typeof d.body === 'string' ? d.body : JSON.stringify({ rate_limits: d.limits }));
      const at = new Date(d.at ?? NOW - 60_000);
      fs.utimesSync(file, at, at);
    });
    return folder;
  };
  const dropDir = writeDrops(path.join(dir, 'usage-limits'), drops);
  const sideDir = writeDrops(path.join(dir, 'side-usage-limits'), sideDrops);
  const bars = (codexWindows = [], dirs = [dropDir]) =>
    buildBars({ db, ctx, dropDirs: dirs, codex: { get: () => codexWindows }, now: NOW });
  return { bars, dropDir, sideDir, db, ctx };
}

const account = (body, id) => body.accounts.find((a) => a.id === id);
const win = (acc, kind) => acc.windows.find((w) => w.kind === kind);

test('leitura da statusline vai para a conta dona do reset, mesmo com outra conta ativa', () => {
  const { bars } = setup({
    drops: [{ limits: { seven_day: { used_percentage: 42, resets_at: seconds(B_RESET) } } }],
  });
  const body = bars();
  assert.equal(account(body, 'a').active, true);
  assert.equal(account(body, 'b').active, false);
  assert.equal(win(account(body, 'b'), 'week').pct, 42);
  assert.equal(win(account(body, 'a'), 'week').pct, null);
});

test('reset que não bate com nenhuma conta é ignorado', () => {
  const { bars } = setup({
    drops: [{ limits: { seven_day: { used_percentage: 99, resets_at: seconds(A_RESET + 3_600_000) } } }],
  });
  const body = bars();
  assert.equal(win(account(body, 'a'), 'week').pct, null);
  assert.equal(win(account(body, 'b'), 'week').pct, null);
});

test('sessão parada com valor antigo não baixa o % da mesma janela', () => {
  const { bars } = setup({
    samples: [{ t: NOW - 600_000, week: 67, weekReset: 'Nov 23, 7:59am', account: 'a' }],
    drops: [
      { limits: { seven_day: { used_percentage: 60, resets_at: seconds(A_RESET) } }, at: NOW - 1_000 },
      { limits: { seven_day: { used_percentage: 68.4, resets_at: seconds(A_RESET) } }, at: NOW - 90_000 },
    ],
  });
  const w = win(account(bars(), 'a'), 'week');
  assert.equal(w.pct, 68);
  assert.equal(w.source, 'statusline');
});

// Reset do limite pela Anthropic no meio da janela: o resets_at não muda, só o % cai (visto em 05/12/2026).
const fiveHour = (pct, resetMs) => ({ five_hour: { used_percentage: pct, resets_at: seconds(resetMs) } });
const sevenDay = (pct, resetMs) => ({ seven_day: { used_percentage: pct, resets_at: seconds(resetMs) } });
const resetSamples = [
  { t: NOW - 3 * 3_600_000, week: 100, weekReset: 'Nov 25, 3am', account: 'b' },
  { t: NOW - 1_800_000, week: 1, weekReset: 'Nov 25, 3am', account: 'b' },
];

test('reset do limite no meio da janela: o probe que cai tira as leituras de antes, e a statusline de depois vale', () => {
  const { bars } = setup({
    samples: resetSamples,
    drops: [
      // Sessão que parou antes do reset, com o % de antes.
      { limits: { ...fiveHour(53, NOW - 3_600_000), ...sevenDay(92, B_RESET) }, at: NOW - 4 * 3_600_000 },
      { limits: { ...fiveHour(12, NOW + 3_600_000), ...sevenDay(2, B_RESET) }, at: NOW - 600_000 },
    ],
  });
  const w = win(account(bars(), 'b'), 'week');
  assert.equal(w.pct, 2);
  assert.equal(w.source, 'statusline');
});

test('reset do limite no meio da janela: sessão parada que regrava o % de antes não volta a valer', () => {
  const { bars } = setup({
    samples: resetSamples,
    // A janela de 5h dela venceu: o five_hour some e o arquivo é regravado com o semanal antigo e data nova.
    drops: [{ limits: sevenDay(97, B_RESET), at: NOW - 60_000 }],
  });
  const w = win(account(bars(), 'b'), 'week');
  assert.equal(w.pct, 1);
  assert.equal(w.source, 'probe');
});

test('reset do limite no meio da janela: leitura stale gravada antes de a queda chegar não volta a valer', () => {
  const { bars } = setup({
    samples: [
      { source: 'desktop', t: NOW - 3 * 3_600_000, week: 95, account: 'b' },
      { source: 'desktop', t: NOW - 3_600_000, week: 1, account: 'b' },
      { source: 'statusline', t: NOW - 3_000_000, week: 99, account: 'b', stale: 1 },
    ],
  });
  assert.equal(win(account(bars(), 'b'), 'week').pct, 1);
});

test('regravação sem a janela de 5h com o mesmo % arredondado não muda a hora da leitura', () => {
  const { bars } = setup({
    samples: [{ source: 'statusline', t: NOW - 4 * 3_600_000, week: 92, account: 'b' }],
    drops: [{ limits: sevenDay(92.4, B_RESET), at: NOW - 60_000 }],
  });
  const w = win(account(bars(), 'b'), 'week');
  assert.equal(w.pct, 92);
  assert.equal(w.readAt, NOW - 4 * 3_600_000);
});

test('statusline com o mesmo % do probe e mais nova dá a hora da leitura', () => {
  const { bars } = setup({
    samples: [{ t: NOW - 1_200_000, week: 50, weekReset: 'Nov 25, 3am', account: 'b' }],
    drops: [{ limits: { ...fiveHour(12, NOW + 3_600_000), ...sevenDay(50, B_RESET) }, at: NOW - 300_000 }],
  });
  const w = win(account(bars(), 'b'), 'week');
  assert.equal(w.pct, 50);
  assert.equal(w.source, 'statusline');
  assert.equal(w.readAt, NOW - 300_000);
});

test('queda do probe menor que pct.minDropToRebase é oscilação: a barra fica no maior da janela', () => {
  const { bars } = setup({
    samples: [
      { t: NOW - 3_600_000, week: 60, weekReset: 'Nov 25, 3am', account: 'b' },
      { t: NOW - 600_000, week: 58, weekReset: 'Nov 25, 3am', account: 'b' },
    ],
  });
  const w = win(account(bars(), 'b'), 'week');
  assert.equal(w.pct, 60);
  assert.equal(w.readAt, NOW - 3_600_000);
});

test('sem statusline, a conta usa a última leitura do probe', () => {
  const { bars } = setup({
    samples: [{ t: NOW - 600_000, week: 67, weekReset: 'Nov 23, 7:59am', account: 'a' }],
  });
  const w = win(account(bars(), 'a'), 'week');
  assert.equal(w.pct, 67);
  assert.equal(w.source, 'probe');
  assert.equal(w.readAt, NOW - 600_000);
});

test('reset do /usage arredondado um minuto para baixo aparece com o horário da conta', () => {
  const { bars } = setup({
    samples: [{ t: NOW - 600_000, week: 67, weekReset: 'Nov 23, 7:59am', account: 'a' }],
  });
  const w = win(account(bars(), 'a'), 'week');
  assert.equal(w.resetMs, A_RESET);
  assert.equal(w.resetLabel, 'seg 08:00');
});

test('leitura de uma semana que já virou não aparece como atual', () => {
  const { bars } = setup({
    samples: [{
      t: Date.parse('2026-11-17T20:20:00Z'), session: 100, week: 19,
      sessionReset: 'Nov 17, 7:30pm', weekReset: 'Nov 18, 3am', account: 'b',
    }],
  });
  const b = account(bars(), 'b');
  assert.deepEqual(b.windows.map((w) => w.kind), ['week']);
  assert.equal(win(b, 'week').pct, null);
  assert.equal(win(b, 'week').resetMs, B_RESET);
});

test('a janela de 5h aparece enquanto corre e some na conta sem esse limite', () => {
  const fiveHourReset = NOW + 3_600_000;
  const { bars } = setup({
    samples: [{ t: NOW - 600_000, week: 67, weekReset: 'Nov 23, 7:59am', account: 'a' }],
    drops: [{
      limits: {
        five_hour: { used_percentage: 12, resets_at: seconds(fiveHourReset) },
        seven_day: { used_percentage: 30, resets_at: seconds(B_RESET) },
      },
    }],
  });
  const body = bars();
  assert.equal(win(account(body, 'b'), '5h').pct, 12);
  assert.equal(win(account(body, 'b'), '5h').resetMs, fiveHourReset);
  assert.equal(win(account(body, 'a'), '5h'), undefined);
});

test('a sessão de 5h do probe continua na barra quando a leitura mais nova do banco é da statusline', () => {
  const { bars } = setup({
    samples: [
      { t: NOW - 600_000, session: 12, sessionReset: 'Nov 21, 2pm', week: 67, weekReset: 'Nov 23, 8am', account: 'a' },
      { source: 'statusline', t: NOW - 300_000, week: 68, account: 'a' },
    ],
  });
  assert.equal(win(account(bars(), 'a'), '5h').pct, 12);
});

test('arquivo corrompido da statusline não derruba a rota', () => {
  const { bars } = setup({
    drops: [
      { body: '{ meio de uma escr' },
      { limits: { seven_day: { used_percentage: 42, resets_at: seconds(B_RESET) } } },
    ],
  });
  assert.equal(win(account(bars(), 'b'), 'week').pct, 42);
});

test('arquivo de sessão com mais de 8 dias é apagado; o recente fica', () => {
  const { bars, dropDir } = setup({
    drops: [
      { limits: { seven_day: { used_percentage: 1, resets_at: seconds(B_RESET) } }, at: NOW - 9 * 86_400_000 },
      { limits: { seven_day: { used_percentage: 2, resets_at: seconds(B_RESET) } }, at: NOW - 7 * 86_400_000 },
    ],
  });
  bars();
  assert.deepEqual(fs.readdirSync(dropDir), ['s1.json']);
});

test('o Codex entra depois das contas do Claude, com as janelas dele', () => {
  const { bars } = setup();
  const body = bars([{ kind: '5h', pct: 0, resetMs: NOW + 3_600_000, readAt: NOW, source: 'app-server' }]);
  assert.deepEqual(body.accounts.map((a) => a.id), ['a', 'b', 'codex']);
  assert.equal(win(account(body, 'codex'), '5h').source, 'app-server');
});

test('GET /api/bars entrega as barras montadas pelo serviço', async () => {
  const { ctx } = testCtx();
  const server = createServer({
    db: null, cfg: ctx.cfg, ctx, jobs: {}, publicDir: tmpDir(),
    bars: () => ({ t: NOW, accounts: [{ id: 'a', windows: [] }] }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/bars`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { t: NOW, accounts: [{ id: 'a', windows: [] }] });
  } finally {
    server.close();
  }
});

test('GET /api/bars lista os disjuntores armados, sem o motivo, até a liberação', async () => {
  const { bars, db, ctx } = setup();
  const jobs = createJobs({ db, cfg: ctx.cfg, ctx, env: { claudeDir: tmpDir(), desktopUsageFile: null }, logError: () => {} });
  const server = createServer({ db, cfg: ctx.cfg, ctx, jobs, publicDir: tmpDir(), bars });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const halts = async () => (await (await fetch(`${url}/api/bars`)).json()).probeHalts;
  try {
    assert.deepEqual(await halts(), []);
    setMeta(db, 'probeHaltedSide', { t: 2000, reason: 'saída não reconhecida' });
    assert.deepEqual(await halts(), [{ where: 'pasta side', t: 2000 }]);
    setMeta(db, 'probeHalted', { t: 3000, reason: 'saída não reconhecida' });
    assert.deepEqual(await halts(), [{ where: 'pasta principal', t: 3000 }, { where: 'pasta side', t: 2000 }]);
    await fetch(`${url}/api/probe/resume`, { method: 'POST' });
    assert.deepEqual(await halts(), []);
  } finally {
    server.close();
  }
});

test('com a leitura do % desligada, o disjuntor armado de antes não vira aviso', () => {
  const { db, ctx } = setup();
  setMeta(db, 'probeHalted', { t: 3000, reason: 'saída não reconhecida' });
  const halts = (over) => buildBars({ db, ctx, dropDirs: [], codex: { get: () => [] }, now: NOW, ...over }).probeHalts;
  assert.equal(halts({}).length, 1);
  assert.deepEqual(halts({ probeOn: false }), []);
});

test('sem a função das barras, GET /api/bars responde com as listas vazias', async () => {
  const server = createServer({ db: null, cfg: testCtx().ctx.cfg, jobs: {}, publicDir: tmpDir(), now: () => NOW });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/bars`);
    assert.deepEqual(await res.json(), { t: NOW, accounts: [], probeHalts: [] });
  } finally {
    server.close();
  }
});

test('resetLabel mostra só a hora no mesmo dia e o dia da semana nos outros', () => {
  const tz = 'America/Sao_Paulo';
  assert.equal(resetLabel(Date.parse('2026-11-21T20:05:00Z'), NOW, tz), '17:05');
  assert.equal(resetLabel(A_RESET, NOW, tz), 'seg 08:00');
  assert.equal(resetLabel(null, NOW, tz), null);
});

test('leitura gravada na pasta da side entra na conta dona do reset', () => {
  const { bars, sideDir } = setup({ sideDrops: [{ limits: { seven_day: { used_percentage: 33, resets_at: seconds(B_RESET) } } }] });
  assert.equal(win(account(bars([], [sideDir]), 'b'), 'week').pct, 33);
});

test('pasta da side ausente não quebra as barras', () => {
  const { bars, dropDir } = setup();
  assert.doesNotThrow(() => bars([], [dropDir, path.join(dropDir, 'nao-existe')]));
});
