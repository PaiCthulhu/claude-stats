import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readHistory, appendHistory, buildTimeline, accountAt, timelineKey } from '../src/accountHistory.js';
import { loadAccounts, accountIdFor } from '../src/accounts.js';
import { tmpDir, FIXTURE_ACCOUNTS } from './helpers.js';

const accounts = loadAccounts(FIXTURE_ACCOUNTS);
const resolve = (e) => accountIdFor(accounts, e);
const SWAP = 1793985718169; // 2026-11-06T14:21:58.169-03:00

test('appendHistory e readHistory fazem ida e volta, pulando linha malformada', () => {
  const file = path.join(tmpDir(), 'sub', 'account-history.jsonl');
  assert.deepEqual(readHistory(file), []);
  appendHistory(file, { t: null, email: 'a@example.com', account: 'a', how: 'seed' });
  fs.appendFileSync(file, '{lixo\n');
  appendHistory(file, { t: SWAP, email: 'b@example.com', accountUuid: 'uuid-b-0001', account: 'b', how: 'seed' });
  const h = readHistory(file);
  assert.equal(h.length, 2);
  assert.equal(h[0].t, null);
  assert.equal(h[1].accountUuid, 'uuid-b-0001');
});

test('buildTimeline + accountAt: a semeadura real troca de a para b no instante da troca', () => {
  const tl = buildTimeline([
    { t: SWAP, email: 'b@example.com', account: 'b', how: 'seed' },
    { t: null, email: 'a@example.com', account: 'a', how: 'seed' },
  ], resolve);
  assert.deepEqual(tl, [{ fromMs: -Infinity, account: 'a' }, { fromMs: SWAP, account: 'b' }]);
  assert.equal(accountAt(tl, SWAP - 1), 'a');
  assert.equal(accountAt(tl, SWAP), 'b');
  assert.equal(accountAt([], SWAP), null);
});

test('buildTimeline reresolve o id: conta derivada passa à configurada quando entra no accounts.json', () => {
  const entries = [{ t: 100, email: 'b@example.com', account: 'conta-b', how: 'swap' }];
  assert.equal(buildTimeline(entries, resolve)[0].account, 'b');
  assert.equal(buildTimeline(entries, () => null)[0].account, 'conta-b');
});

test('buildTimeline funde entradas seguidas da mesma conta e timelineKey muda com a timeline', () => {
  const tl = buildTimeline([
    { t: null, email: 'a@example.com', how: 'seed' },
    { t: 10, email: 'a@example.com', how: 'detected' },
    { t: 20, email: 'b@example.com', how: 'swap' },
  ], resolve);
  assert.equal(tl.length, 2);
  assert.notEqual(timelineKey(tl), timelineKey(tl.slice(0, 1)));
});
