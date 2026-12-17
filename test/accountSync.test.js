import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readActiveAccount, readSwapLog, syncAccounts } from '../src/accountSync.js';
import { readHistory, appendHistory } from '../src/accountHistory.js';
import { loadAccounts } from '../src/accounts.js';
import { tmpDir, FIXTURE_ACCOUNTS } from './helpers.js';

const accounts = loadAccounts(FIXTURE_ACCOUNTS);
const NOW = Date.parse('2026-11-06T18:00:00Z');
const TRUNCATED = '{"oauthAccount": {"emailAddress": "b@';

function setup({ oauth, swaps, history }) {
  const dir = tmpDir();
  const f = {
    historyFile: path.join(dir, 'data', 'account-history.jsonl'),
    swapLogFile: path.join(dir, 'swap', 'history.jsonl'),
    claudeJsonPath: path.join(dir, '.claude.json'),
  };
  if (oauth !== undefined) {
    const text = typeof oauth === 'string' ? oauth : JSON.stringify({ oauthAccount: oauth, numStartups: 1 });
    fs.writeFileSync(f.claudeJsonPath, text);
  }
  if (swaps) {
    fs.mkdirSync(path.dirname(f.swapLogFile), { recursive: true });
    const lines = swaps.map((s) => (typeof s === 'string' ? s : JSON.stringify(s)));
    fs.writeFileSync(f.swapLogFile, lines.join('\n') + '\n');
  }
  for (const e of history ?? []) appendHistory(f.historyFile, e);
  return { ...f, accounts, now: NOW };
}

const OAUTH_B = {
  emailAddress: 'b@example.com', accountUuid: 'uuid-b-0001', organizationUuid: 'org-b',
  organizationRateLimitTier: 'default_claude_ai', organizationType: 'claude_pro',
};
const OAUTH_A = {
  emailAddress: 'a@example.com', accountUuid: 'uuid-a-0001', organizationUuid: 'org-a',
  organizationRateLimitTier: 'default_claude_max_20x', organizationType: 'claude_max',
};
const SEED_A = { t: null, email: 'a@example.com', account: 'a', how: 'seed' };

test('readActiveAccount: lê o oauthAccount; sem ele é null; JSON truncado e arquivo ausente são erro', () => {
  const s = setup({ oauth: OAUTH_B });
  assert.deepEqual(readActiveAccount(s.claudeJsonPath), {
    email: 'b@example.com', accountUuid: 'uuid-b-0001', orgUuid: 'org-b', tier: 'default_claude_ai', orgType: 'claude_pro',
  });
  assert.equal(readActiveAccount(setup({ oauth: null }).claudeJsonPath), null);
  assert.ok(readActiveAccount(setup({ oauth: TRUNCATED }).claudeJsonPath).error);
  assert.ok(readActiveAccount(path.join(tmpDir(), 'nao-existe.json')).error);
});

test('readSwapLog pula linha malformada e conta', () => {
  const s = setup({ swaps: [{ t: 1, from: null, to: 'a@example.com' }, '{lixo', { t: 2, from: 'a@example.com', to: 'b@example.com' }] });
  const r = readSwapLog(s.swapLogFile);
  assert.equal(r.entries.length, 2);
  assert.equal(r.skipped, 1);
  assert.deepEqual(readSwapLog(path.join(tmpDir(), 'nada.jsonl')), { entries: [], skipped: 0 });
});

test('syncAccounts copia só as trocas novas do claude-swap, com o horário exato', () => {
  const s = setup({
    oauth: OAUTH_B,
    history: [SEED_A, { t: 100, email: 'b@example.com', account: 'b', how: 'swap' }],
    swaps: [
      { t: 100, from: 'a@example.com', to: 'b@example.com', loggedOut: false },
      { t: 200, from: 'b@example.com', to: 'a@example.com', loggedOut: false },
      { t: 300, from: 'a@example.com', to: 'b@example.com', loggedOut: false },
    ],
  });
  const r = syncAccounts(s);
  assert.equal(r.added, 2);
  assert.equal(r.activeId, 'b');
  const h = readHistory(s.historyFile);
  assert.deepEqual(h.slice(2).map((e) => [e.t, e.account, e.how]), [[200, 'a', 'swap'], [300, 'b', 'swap']]);
  assert.equal(syncAccounts(s).added, 0, 'a segunda passada não duplica');
});

test('syncAccounts: log com linha ilegível processa o resto e avisa', () => {
  const s = setup({ oauth: OAUTH_B, history: [SEED_A], swaps: ['{lixo', { t: 300, from: 'a@example.com', to: 'b@example.com' }] });
  const r = syncAccounts(s);
  assert.equal(r.added, 1);
  assert.ok(r.warnings.some((w) => /ilegíve/.test(w)));
});

test('syncAccounts: .claude.json no meio de uma escrita não registra troca', () => {
  const s = setup({ oauth: TRUNCATED, history: [SEED_A] });
  const r = syncAccounts(s);
  assert.equal(r.added, 0);
  assert.equal(readHistory(s.historyFile).length, 1);
  assert.ok(r.warnings.some((w) => /não deu para ler/.test(w)));
});

test('syncAccounts: troca sem log vira detected com t = agora', () => {
  const s = setup({ oauth: OAUTH_B, history: [SEED_A] });
  const r = syncAccounts(s);
  assert.equal(r.added, 1);
  const last = readHistory(s.historyFile).at(-1);
  assert.deepEqual([last.t, last.account, last.how, last.accountUuid], [NOW, 'b', 'detected', 'uuid-b-0001']);
  assert.ok(r.warnings.some((w) => /horário aproximado/.test(w)));
});

test('syncAccounts: histórico vazio começa com t null (a primeira conta herda o passado)', () => {
  const s = setup({ oauth: OAUTH_A });
  syncAccounts(s);
  const h = readHistory(s.historyFile);
  assert.deepEqual([h.length, h[0].t, h[0].account], [1, null, 'a']);
});

test('syncAccounts: mesma conta não grava nada; logout só avisa', () => {
  assert.equal(syncAccounts(setup({ oauth: OAUTH_A, history: [SEED_A] })).added, 0);
  const r = syncAccounts(setup({ oauth: null, history: [SEED_A] }));
  assert.equal(r.added, 0);
  assert.ok(r.warnings.some((w) => /deslogado/.test(w)));
});

test('syncAccounts avisa tier divergente, org divergente, conta nova e uuid faltando', () => {
  const tier = syncAccounts(setup({ oauth: { ...OAUTH_B, organizationRateLimitTier: 'default_claude_max_5x' }, history: [SEED_A] }));
  assert.ok(tier.warnings.some((w) => /plano mudou/.test(w)));
  const org = syncAccounts(setup({ oauth: { ...OAUTH_B, organizationUuid: 'org-x' }, history: [SEED_A] }));
  assert.ok(org.warnings.some((w) => /org/.test(w)));
  const nova = syncAccounts(setup({ oauth: { ...OAUTH_B, emailAddress: 'z@example.com', accountUuid: 'uuid-z', organizationUuid: 'org-z' }, history: [SEED_A] }));
  assert.equal(nova.activeId, 'conta-z');
  assert.ok(nova.warnings.some((w) => /conta nova/.test(w)));
  const semUuid = syncAccounts(setup({ oauth: OAUTH_A, history: [SEED_A] }));
  assert.ok(semUuid.warnings.some((w) => /accountUuid/.test(w)));
});

import { weekResetWarning } from '../src/accountSync.js';
import { createContext } from '../src/context.js';
import { testCfg } from './helpers.js';

test('weekResetWarning: "Nov 9, 7:59am" bate com a segunda 08:00 da a; "Nov 10, 8am" não', () => {
  const ctx = createContext({ cfg: testCfg(), accounts, historyFile: path.join(tmpDir(), 'h.jsonl') });
  const t = Date.parse('2026-11-06T13:00:00-03:00');
  assert.equal(weekResetWarning(ctx.viewCfg('a'), 'Nov 9, 7:59am', t), null);
  assert.equal(weekResetWarning(ctx.viewCfg('a'), 'Nov 9, 8am', t), null);
  assert.match(weekResetWarning(ctx.viewCfg('a'), 'Nov 10, 8am', t), /reset semanal/);
  assert.equal(weekResetWarning(ctx.viewCfg('b'), 'Nov 11, 3am', t), null);
  assert.equal(weekResetWarning(ctx.viewCfg('a'), null, t), null);
});

test('syncAccounts: histórico vazio com log do claude-swap: o from da troca mais antiga herda o passado', () => {
  const s = setup({ oauth: OAUTH_B, swaps: [{ t: 500, from: 'a@example.com', to: 'b@example.com', loggedOut: false }] });
  syncAccounts(s);
  const h = readHistory(s.historyFile);
  assert.deepEqual(h.map((e) => [e.t, e.account]), [[null, 'a'], [500, 'b']]);
});
