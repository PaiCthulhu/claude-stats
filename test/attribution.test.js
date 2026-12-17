import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, getMeta, setMeta } from '../src/db.js';
import { attribute } from '../src/attribution.js';
import { createContext } from '../src/context.js';
import { appendHistory } from '../src/accountHistory.js';
import { loadAccounts } from '../src/accounts.js';
import { upsertResponse } from '../src/ingest/transcripts.js';
import { readSide } from '../src/sideSessions.js';
import { tmpDir, testCfg, FIXTURE_ACCOUNTS } from './helpers.js';

const SWAP = 1793985718169; // 2026-11-06T14:21:58.169-03:00
const SEED = [
  { t: null, email: 'a@example.com', account: 'a', how: 'seed' },
  { t: SWAP, email: 'b@example.com', account: 'b', how: 'seed' },
];

function setup(history = SEED) {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'stats.db'));
  const historyFile = path.join(dir, 'account-history.jsonl');
  for (const e of history) appendHistory(historyFile, e);
  const cfg = testCfg();
  const ctx = createContext({ cfg, accounts: loadAccounts(FIXTURE_ACCOUNTS), historyFile });
  const resp = (id, ts, sessionId = 's1', auth = null, org = null) =>
    upsertResponse(db, cfg, { id, ts, model: 'claude-opus-5-5', sessionId, usage: { input_tokens: 10, output_tokens: 1 }, auth, org });
  const sample = (source, t, org = null, account = null) =>
    db.prepare('INSERT INTO usage_samples (source, t, week_pct, org, account) VALUES (?, ?, 50, ?, ?)').run(source, t, org, account);
  const row = (id) => ({ ...db.prepare('SELECT account, week FROM responses WHERE id = ?').get(id) });
  const srow = (source, t) => db.prepare('SELECT account FROM usage_samples WHERE source = ? AND t = ?').get(source, t).account;
  return { dir, db, ctx, historyFile, resp, sample, row, srow };
}

// Uma hora antes da troca: na principal está a; na side, b (que entrou lá um dia antes).
const SIDE_T = SWAP - 3_600_000;
const NA_JANELA = [{ from: SIDE_T - 1000, to: SIDE_T + 1000 }];
const ENTROU_B = { t: SIDE_T - 86_400_000, from: null, to: 'b@example.com', loggedOut: false };

function withSide(t, history = [ENTROU_B]) {
  const sideDir = path.join(t.dir, 'side');
  const sessions = path.join(sideDir, 'side-sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const historyFile = path.join(t.dir, 'side-history.jsonl');
  const addHistory = (e) => fs.appendFileSync(historyFile, JSON.stringify(e) + '\n');
  history.forEach(addHistory);
  return {
    addHistory,
    setWindows: (id, windows) => fs.writeFileSync(path.join(sessions, `${id}.json`), JSON.stringify({ windows })),
    drop: (id) => fs.rmSync(path.join(sessions, `${id}.json`)),
    read: () => readSide({ sideDir, historyFile, accounts: t.ctx.accounts }),
  };
}

test('migrate: banco antigo ganha as colunas e abrir de novo não quebra', () => {
  const file = path.join(tmpDir(), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE responses (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, week TEXT NOT NULL,
              day_utc TEXT NOT NULL, model TEXT NOT NULL, session_id TEXT, input INTEGER NOT NULL DEFAULT 0,
              output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
              cache_creation INTEGER NOT NULL DEFAULT 0, cache_1h INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE usage_samples (source TEXT NOT NULL, t INTEGER NOT NULL, session_pct INTEGER, week_pct INTEGER,
              week_fable_pct INTEGER, extra REAL, session_reset TEXT, week_reset TEXT, raw TEXT, PRIMARY KEY (source, t));`);
  old.close();
  openDb(file).close();
  const db = openDb(file);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols('responses').includes('account') && cols('responses').includes('auth'));
  assert.ok(cols('responses').includes('org'));
  assert.ok(cols('files').includes('last_auth') && cols('files').includes('last_org'));
  assert.ok(cols('usage_samples').includes('account') && cols('usage_samples').includes('org'));
  db.close();
});

test('respostas antes e depois da troca vão para a e b, com a semana de cada conta', () => {
  const { db, ctx, resp, row } = setup();
  resp('r1', SWAP - 1000);
  resp('r2', SWAP + 1000, 's2');
  const r = attribute(db, ctx);
  assert.equal(r.full, true);
  assert.deepEqual(row('r1'), { account: 'a', week: '2026-11-02' });
  assert.deepEqual(row('r2'), { account: 'b', week: '2026-11-04' });
});

test('sessão que vira key depois passa para apikey, com a semana de domingo', () => {
  const { db, ctx, resp, row } = setup();
  resp('r1', SWAP + 1000, 'sk');
  attribute(db, ctx);
  assert.equal(row('r1').account, 'b');
  db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  const r = attribute(db, ctx);
  assert.equal(r.full, false);
  assert.deepEqual(row('r1'), { account: 'apikey', week: '2026-11-01' });
});

test('r.auth vence a sessão: OAuth de sessão key fica na conta, key vai para apikey', () => {
  const { db, ctx, resp, row } = setup();
  db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  resp('r1', SWAP + 1000, 'sk', 'oauth');
  resp('r2', SWAP + 2000, 'sk', 'key');
  attribute(db, ctx);
  assert.equal(row('r1').account, 'b');
  assert.equal(row('r2').account, 'apikey');
});

test('resposta em apikey que passa a OAuth volta para a conta no passo incremental', () => {
  const { db, ctx, resp, row } = setup();
  db.prepare("INSERT INTO sessions (session_id, auth) VALUES ('sk', 'key')").run();
  resp('r1', SWAP + 1000, 'sk');
  attribute(db, ctx);
  assert.equal(row('r1').account, 'apikey');
  db.prepare("UPDATE responses SET auth = 'oauth' WHERE id = 'r1'").run();
  const r = attribute(db, ctx);
  assert.equal(r.full, false);
  assert.equal(row('r1').account, 'b');
});

test('amostras: Desktop pelo org (mesmo depois da troca), sem org pela timeline, org desconhecido fica de fora', () => {
  const { db, ctx, sample, srow } = setup();
  setMeta(db, 'desktopOrgV1', true);
  sample('desktop', SWAP + 60_000, 'org-a');
  sample('desktop', SWAP - 60_000);
  sample('desktop', SWAP + 120_000, 'org-x');
  sample('probe', SWAP + 60_000);
  sample('probe', SWAP + 90_000, null, 'a');
  const r = attribute(db, ctx);
  assert.equal(srow('desktop', SWAP + 60_000), 'a');
  assert.equal(srow('desktop', SWAP - 60_000), 'a');
  assert.equal(srow('desktop', SWAP + 120_000), '');
  assert.equal(srow('probe', SWAP + 60_000), 'b');
  assert.equal(srow('probe', SWAP + 90_000), 'a', 'a conta lida pelo probe vale mais que a timeline');
  assert.equal(r.unknownOrgSamples, 1);
});

test('timeline nova refaz a atribuição inteira', () => {
  const { db, ctx, historyFile, resp, row } = setup(SEED.slice(0, 1));
  resp('r1', SWAP + 1000);
  attribute(db, ctx);
  assert.equal(row('r1').account, 'a');
  assert.equal(attribute(db, ctx).full, false);
  appendHistory(historyFile, SEED[1]);
  ctx.reload();
  const r = attribute(db, ctx);
  assert.equal(r.full, true);
  assert.equal(row('r1').account, 'b');
});

test('sem timeline nenhuma, a resposta fica sem conta (string vazia) e não volta ao passo incremental', () => {
  const { db, ctx, resp, row } = setup([]);
  resp('r1', SWAP);
  attribute(db, ctx);
  assert.equal(row('r1').account, '');
  assert.equal(attribute(db, ctx).responses, 0);
});


test('Desktop sem org fica sem conta até a reimportação com org (desktopOrgV1): no boot não infla o % de ninguém', () => {
  const { db, ctx, sample, srow } = setup();
  sample('desktop', SWAP + 60_000);
  attribute(db, ctx);
  assert.equal(srow('desktop', SWAP + 60_000), null);
  setMeta(db, 'desktopOrgV1', true);
  attribute(db, ctx);
  assert.equal(srow('desktop', SWAP + 60_000), 'b');
});

test('amostra da side (probe-side) de conta que saiu do accounts.json não vai para a conta ativa; probe comum segue a timeline', () => {
  const { db, historyFile, sample, srow } = setup();
  const cfg = testCfg();
  const ctxAB = createContext({ cfg, accounts: loadAccounts(FIXTURE_ACCOUNTS), historyFile });
  sample('probe', SWAP - 120_000, null, 'a');
  sample('probe-side', SWAP - 60_000, null, 'b'); // antes da troca a ativa era a; a leitura é da side (b)
  sample('probe', SWAP - 30_000, null, 'b');
  attribute(db, ctxAB);
  assert.equal(srow('probe-side', SWAP - 60_000), 'b');
  // b sai do accounts.json: atribuição completa, b deixa de ser conhecida
  const soA = loadAccounts(FIXTURE_ACCOUNTS).filter((a) => a.id === 'a');
  const ctxA = createContext({ cfg, accounts: soA, historyFile });
  const r = attribute(db, ctxA);
  assert.equal(r.full, true);
  assert.equal(srow('probe-side', SWAP - 60_000), '', 'a side nunca cai na timeline');
  assert.equal(srow('probe', SWAP - 120_000), 'a');
  assert.equal(srow('probe', SWAP - 30_000), 'a', 'probe comum continua pela timeline');
});

test('leitura da statusline fica com a conta do reset numa atribuição completa, e nunca cai na conta ativa', () => {
  const { db, historyFile, sample, srow } = setup();
  const cfg = testCfg();
  sample('statusline', SWAP - 60_000, null, 'b'); // antes da troca a ativa era a
  const r = attribute(db, createContext({ cfg, accounts: loadAccounts(FIXTURE_ACCOUNTS), historyFile }));
  assert.equal(r.full, true);
  assert.equal(srow('statusline', SWAP - 60_000), 'b');
  const soA = loadAccounts(FIXTURE_ACCOUNTS).filter((a) => a.id === 'a');
  attribute(db, createContext({ cfg, accounts: soA, historyFile }));
  assert.equal(srow('statusline', SWAP - 60_000), '');
});

// --- Sessões da side ---

test('resposta em janela da side vai para a conta da side', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', SIDE_T, 's1');
  t.resp('r2', SIDE_T, 'principal');
  attribute(t.db, t.ctx, side.read());
  assert.deepEqual(t.row('r1'), { account: 'b', week: '2026-11-04' });
  assert.deepEqual(t.row('r2'), { account: 'a', week: '2026-11-02' });
});

test('mesma sessão: antes da janela fica na principal, dentro vai para a side', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  t.resp('antes', SIDE_T - 1000 - 121_000, 's1');
  t.resp('dentro', SIDE_T, 's1');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('antes').account, 'a');
  assert.equal(t.row('dentro').account, 'b');
});

test('resposta por API key continua em apikey mesmo dentro da janela', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', SIDE_T, 's1', 'key');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'apikey');
});

test('janela nova reprocessa só a sessão dela', () => {
  const t = setup();
  const side = withSide(t);
  t.resp('r1', SIDE_T, 's1');
  t.resp('r2', SIDE_T, 's2');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'a');
  t.db.prepare("UPDATE responses SET account = 'editada' WHERE id = 'r2'").run();
  side.setWindows('s1', NA_JANELA);
  const r = attribute(t.db, t.ctx, side.read());
  assert.equal(r.full, false);
  assert.equal(r.responses, 1);
  assert.deepEqual(t.row('r1'), { account: 'b', week: '2026-11-04' });
  assert.equal(t.row('r2').account, 'editada');
  assert.deepEqual(getMeta(t.db, 'attrSideKeys'), { s1: `1:${NA_JANELA[0].to}` });
  assert.equal(attribute(t.db, t.ctx, side.read()).responses, 0, 'sem mudança, nada a reprocessar');
});

test('janela que cresce depois da resposta (a statusline grava depois) reprocessa a sessão', () => {
  const t = setup();
  const side = withSide(t);
  const depois = SIDE_T + 1000 + 300_000;
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', depois, 's1');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'a');
  side.setWindows('s1', [{ from: NA_JANELA[0].from, to: depois }]);
  const r = attribute(t.db, t.ctx, side.read());
  assert.equal(r.full, false);
  assert.equal(t.row('r1').account, 'b');
});

test('segunda janela na mesma sessão também reprocessa', () => {
  const t = setup();
  const side = withSide(t);
  const depois = SIDE_T + 1_200_000; // ainda antes da troca da principal
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', depois, 's1');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'a');
  side.setWindows('s1', [...NA_JANELA, { from: depois, to: depois }]);
  assert.equal(attribute(t.db, t.ctx, side.read()).full, false);
  assert.equal(t.row('r1').account, 'b');
});

test('sessão cujo arquivo some volta para a regra normal e sai de attrSideKeys', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  side.setWindows('s2', NA_JANELA);
  t.resp('r1', SIDE_T, 's1');
  t.resp('r2', SIDE_T, 's2');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'b');
  side.drop('s1');
  const r = attribute(t.db, t.ctx, side.read());
  assert.equal(r.full, false);
  assert.equal(r.responses, 1);
  assert.deepEqual(t.row('r1'), { account: 'a', week: '2026-11-02' });
  assert.equal(t.row('r2').account, 'b');
  assert.deepEqual(Object.keys(getMeta(t.db, 'attrSideKeys')), ['s2']);
});

test('mudança no side-history refaz a atribuição inteira', () => {
  const t = setup();
  const side = withSide(t, []);
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', SIDE_T, 's1');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'a', 'sem side-history, segue a principal');
  side.addHistory(ENTROU_B);
  const r = attribute(t.db, t.ctx, side.read());
  assert.equal(r.full, true);
  assert.equal(t.row('r1').account, 'b');
});

test('conta da side fora do accounts.json: a resposta segue a principal', () => {
  const t = setup();
  const side = withSide(t, [{ ...ENTROU_B, to: 'fora@example.com' }]);
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', SIDE_T, 's1');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'a');
});

test('passada completa reconstrói attrSideKeys', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  setMeta(t.db, 'attrSideKeys', { velha: '9:9' });
  assert.equal(attribute(t.db, t.ctx, side.read()).full, true);
  assert.deepEqual(getMeta(t.db, 'attrSideKeys'), { s1: `1:${NA_JANELA[0].to}` });
});

test('attrSideKeys só muda junto com os UPDATEs: erro no meio não perde a sessão', () => {
  const t = setup();
  const side = withSide(t);
  t.resp('r1', SIDE_T, 's1');
  attribute(t.db, t.ctx, side.read());
  side.setWindows('s1', NA_JANELA);
  t.db.exec("CREATE TRIGGER falha BEFORE UPDATE ON responses BEGIN SELECT RAISE(ABORT, 'falhou'); END");
  assert.throws(() => attribute(t.db, t.ctx, side.read()), /falhou/);
  assert.deepEqual(getMeta(t.db, 'attrSideKeys'), {});
  t.db.exec('DROP TRIGGER falha');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'b');
});

test('mais sessões que o limite de variáveis do SQLite não quebra a passada incremental', () => {
  const t = setup();
  const side = withSide(t);
  t.resp('r1', SIDE_T, 's1');
  const base = side.read();
  attribute(t.db, t.ctx, base);
  const windows = new Map(Array.from({ length: 40_000 }, (_, i) => [`s${i}`, NA_JANELA]));
  const r = attribute(t.db, t.ctx, { ...base, windows });
  assert.equal(r.full, false);
  assert.equal(t.row('r1').account, 'b');
});

test('sem side, atribuição igual à de hoje', () => {
  const { db, ctx, resp, row } = setup();
  const views = ctx.views().map((id) => [id, ctx.viewCfg(id).weekReset.weekday, ctx.viewCfg(id).weekReset.time]);
  const orgs = ctx.accounts.map((a) => [a.id, a.match.orgUuid, a.match.accountUuid, a.match.email]);
  const chaveDeHoje = JSON.stringify([ctx.timelineKey(), ctx.cfg.timezone, views, orgs]);
  setMeta(db, 'attrKey', chaveDeHoje);
  resp('r1', SIDE_T, 's1');
  resp('r2', SIDE_T, 's2');
  db.prepare("UPDATE responses SET account = 'editada' WHERE id = 'r2'").run();
  const r = attribute(db, ctx);
  assert.equal(r.full, false, 'atualizar o serviço não dispara passada completa');
  assert.equal(r.responses, 1);
  assert.equal(getMeta(db, 'attrKey'), chaveDeHoje);
  assert.equal(row('r1').account, 'a');
  assert.equal(row('r2').account, 'editada');
  assert.equal(getMeta(db, 'attrSideKeys'), null);
});

test('a side deixa de existir: passada completa, respostas de volta à principal e attrSideKeys apagada', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', SIDE_T, 's1');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'b');
  const r = attribute(t.db, t.ctx, null);
  assert.equal(r.full, true);
  assert.equal(t.row('r1').account, 'a');
  assert.equal(getMeta(t.db, 'attrSideKeys'), null);
});

test('subagente no buraco entre duas janelas da side fica com a conta da org dele', () => {
  const t = setup();
  const side = withSide(t);
  // A statusline não roda enquanto a sessão só espera o subagente: a janela fecha e a seguinte abre 40 min depois.
  side.setWindows('s1', [{ from: SIDE_T - 1000, to: SIDE_T }, { from: SIDE_T + 2_400_000, to: SIDE_T + 2_500_000 }]);
  t.resp('sub', SIDE_T + 1_200_000, 's1', null, 'org-b');
  attribute(t.db, t.ctx, side.read());
  assert.deepEqual(t.row('sub'), { account: 'b', week: '2026-11-04' });
});

test('a org vence a janela: na folga da ponta, a resposta da principal não vai para a side', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  t.resp('r1', SIDE_T - 60_000, 's1', null, 'org-a');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('r1').account, 'a');
});

test('a org vence a linha do tempo: sessão aberta com o login antigo depois da troca', () => {
  const { db, ctx, resp, row } = setup();
  resp('r1', SWAP + 1000, 's1', null, 'org-a');
  attribute(db, ctx);
  assert.equal(row('r1').account, 'a');
});

test('API key vence a org', () => {
  const { db, ctx, resp, row } = setup();
  resp('r1', SWAP + 1000, 's1', 'key', 'org-a');
  attribute(db, ctx);
  assert.equal(row('r1').account, 'apikey');
});

test('org de duas contas do accounts.json não decide: vale a linha do tempo', () => {
  const { db, ctx, resp, row } = setup();
  for (const a of ctx.accounts) a.match.orgUuid = 'org-time';
  resp('r1', SWAP + 1000, 's1', null, 'org-time');
  attribute(db, ctx);
  assert.equal(row('r1').account, 'b');
});

test('org fora do accounts.json segue a janela e a linha do tempo', () => {
  const t = setup();
  const side = withSide(t);
  side.setWindows('s1', NA_JANELA);
  t.resp('naJanela', SIDE_T, 's1', null, 'org-x');
  t.resp('fora', SIDE_T, 's2', null, 'org-x');
  attribute(t.db, t.ctx, side.read());
  assert.equal(t.row('naJanela').account, 'b');
  assert.equal(t.row('fora').account, 'a');
});
