import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createContext, SUNDAY_RESET } from '../src/context.js';
import { appendHistory } from '../src/accountHistory.js';
import { loadAccounts, loadApiAccount } from '../src/accounts.js';
import { tmpDir, testCfg, testCtx, FIXTURE_ACCOUNTS, FIXTURE_ACCOUNTS_API } from './helpers.js';

const SWAP = 1793985718169;
const SEED = [
  { t: null, email: 'a@example.com', account: 'a', how: 'seed' },
  { t: SWAP, email: 'b@example.com', account: 'b', how: 'seed' },
];

function ctxWith(history) {
  const historyFile = path.join(tmpDir(), 'account-history.jsonl');
  for (const e of history) appendHistory(historyFile, e);
  return { historyFile, ctx: createContext({ cfg: testCfg(), accounts: loadAccounts(FIXTURE_ACCOUNTS), historyFile }) };
}

test('viewCfg traz plans/weekReset da conta, é memoizado e a visão apikey usa a semana de domingo', () => {
  const { ctx } = ctxWith(SEED);
  const b = ctx.viewCfg('b');
  assert.deepEqual(b.weekReset, { weekday: 3, time: '03:00' });
  assert.deepEqual(b.plans.map((p) => p.name), ['Pro']);
  assert.equal(b.view, 'b');
  assert.equal(b.viewKind, 'account');
  assert.equal(ctx.viewCfg('b'), b);
  const k = ctx.viewCfg('apikey');
  assert.equal(k.viewKind, 'apikey');
  assert.deepEqual(k.plans, []);
  assert.deepEqual(k.weekReset, SUNDAY_RESET);
  assert.deepEqual(b.rateViews.map((v) => v.view), ['a', 'b']);
  assert.equal(b.timeline, ctx.timeline);
});

test('views, activeView e reload', () => {
  const { ctx, historyFile } = ctxWith(SEED.slice(0, 1));
  assert.equal(ctx.activeView(), 'a');
  const before = ctx.viewCfg('a');
  appendHistory(historyFile, SEED[1]);
  appendHistory(historyFile, { t: SWAP + 1, email: 'z@example.com', accountUuid: 'uuid-z', how: 'detected' });
  ctx.reload();
  assert.equal(ctx.activeView(), 'conta-z');
  assert.deepEqual(ctx.views(), ['a', 'b', 'conta-z', 'apikey']);
  assert.notEqual(ctx.viewCfg('a'), before, 'timeline nova invalida o cfg memoizado');
  assert.deepEqual(ctx.viewCfg('conta-z').plans, []);
  assert.equal(ctx.labelOf('conta-z'), 'z@example.com');
  assert.equal(ctx.labelOf('b'), 'pessoal');
});

test("viewCfg('todas'): semana de domingo, partes e taxa", () => {
  const { ctx } = ctxWith([{ t: null, email: 'a@example.com', account: 'a', how: 'seed' }]);
  const v = ctx.viewCfg('todas');
  assert.equal(v.viewKind, 'all');
  assert.equal(v.view, 'todas');
  assert.deepEqual(v.weekReset, { weekday: 7, time: '00:00' });
  assert.deepEqual(v.plans, []);
  assert.deepEqual(v.parts.map((p) => [p.id, p.label, p.kind]), [
    ['a', 'trabalho', 'account'], ['b', 'pessoal', 'account'], ['apikey', 'API key', 'apikey'],
  ]);
  assert.equal(v.parts[0].cfg, ctx.viewCfg('a'));
  assert.deepEqual(v.rateViews.map((x) => x.view), ['a', 'b']);
  assert.equal(ctx.viewCfg('todas'), v);
  assert.equal(ctx.labelOf('todas'), 'Todas as contas');
  assert.ok(!ctx.views().includes('todas'));
});

// O cache da taxa do % estimado (aggregate.js) é por rateViews: com a mesma lista em toda visão de conta e na Todas,
// a taxa sai uma vez por mudança de dados, e não uma vez por visão.
test('rateViews: a mesma lista em toda visão de conta e na Todas, refeita quando a timeline muda', () => {
  const { ctx, historyFile } = ctxWith(SEED.slice(0, 1));
  const shared = ctx.viewCfg('b').rateViews;
  assert.deepEqual(shared.map((x) => x.view), ['a', 'b']);
  assert.equal(ctx.viewCfg('a').rateViews, shared);
  assert.equal(ctx.viewCfg('todas').rateViews, shared);
  assert.equal(shared[0], ctx.viewCfg('a'));
  appendHistory(historyFile, { t: SWAP + 1, email: 'z@example.com', accountUuid: 'uuid-z', how: 'detected' });
  ctx.reload();
  const next = ctx.viewCfg('todas').rateViews;
  assert.notEqual(next, shared);
  assert.deepEqual(next.map((x) => x.view), ['a', 'b', 'conta-z']);
  assert.equal(ctx.viewCfg('conta-z').rateViews, next);
  assert.equal(ctx.viewCfg('a').rateViews, next);
});

test('activeView sem timeline cai na primeira conta configurada', () => {
  assert.equal(ctxWith([]).ctx.activeView(), 'a');
});

test('visão apikey: semana de domingo e a conta api', () => {
  const { ctx } = testCtx({ accountsFile: FIXTURE_ACCOUNTS_API });
  const k = ctx.viewCfg('apikey');
  assert.deepEqual(k.weekReset, { weekday: 7, time: '00:00' });
  assert.equal(k.api.cycle.timezone, 'UTC');
  assert.equal(ctx.labelOf('apikey'), 'API - Teste');
  const sem = testCtx().ctx;
  const k2 = sem.viewCfg('apikey');
  assert.equal(k2.api, null);
  assert.equal(sem.labelOf('apikey'), 'API key');
  assert.deepEqual(k2.weekReset, { weekday: 7, time: '00:00' });
});

test('cycle sem timezone herda o fuso do config.json', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'accounts.json');
  const c = JSON.parse(fs.readFileSync(FIXTURE_ACCOUNTS_API, 'utf8'));
  delete c.accounts[2].cycle.timezone;
  fs.writeFileSync(file, JSON.stringify(c));
  const { ctx } = testCtx({ accountsFile: file });
  assert.equal(ctx.api.cycle.timezone, 'America/Sao_Paulo');
});
