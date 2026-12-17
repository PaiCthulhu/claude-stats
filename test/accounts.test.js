import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadAccounts, loadApiAccount, accountIdFor } from '../src/accounts.js';
import { tmpDir, FIXTURE_ACCOUNTS, FIXTURE_ACCOUNTS_API } from './helpers.js';

const RAW = fs.readFileSync(FIXTURE_ACCOUNTS, 'utf8');
const accounts = loadAccounts(FIXTURE_ACCOUNTS);

function loadMutated(mutate, loader = loadAccounts, raw = RAW) {
  const dir = tmpDir('claude-stats-acc-');
  try {
    const c = JSON.parse(raw);
    mutate(c);
    const file = path.join(dir, 'accounts.json');
    fs.writeFileSync(file, JSON.stringify(c));
    return loader(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a fixture carrega 2 contas com os planos normalizados', () => {
  assert.equal(accounts.length, 2);
  const [a, b] = accounts;
  assert.equal(a.id, 'a');
  assert.equal(a.label, 'trabalho');
  assert.deepEqual(a.plans.map((p) => p.name), ['5x', '20x', 'Ultra']);
  assert.equal(a.plans[2].pctContinues, true);
  assert.equal(a.plans[0].pctContinues, false);
  assert.equal(a.plans[0].fromMs, -Infinity);
  assert.equal(a.plans[2].fromMs, Date.parse('2026-10-31T14:15:00-03:00'));
  assert.equal(a.plans[2].toMs, Infinity);
  assert.deepEqual(b.weekReset, { weekday: 3, time: '03:00' });
  assert.equal(b.match.accountUuid, 'uuid-b-0001');
});

test('accounts.json ausente vira lista vazia', () => {
  assert.deepEqual(loadAccounts(path.join(tmpDir(), 'nao-existe.json')), []);
});

test('planos sobrepostos citam a conta e o plano', () => {
  assert.throws(
    () => loadMutated((c) => { c.accounts[0].plans[1].from = '2026-10-10T00:00:00-03:00'; }),
    /accounts\[0\]\.plans\[0\] e accounts\[0\]\.plans\[1\].*sobrep/,
  );
});

test('weekReset inválido cita a chave da conta', () => {
  assert.throws(() => loadMutated((c) => { c.accounts[1].weekReset.time = '3h'; }), /accounts\[1\]\.weekReset\.time/);
});

test('id ausente, repetido ou reservado é erro', () => {
  assert.throws(() => loadMutated((c) => { delete c.accounts[0].id; }), /accounts\[0\]\.id/);
  assert.throws(() => loadMutated((c) => { c.accounts[1].id = 'a'; }), /accounts\[1\]\.id.*repetido/);
  assert.throws(() => loadMutated((c) => { c.accounts[1].id = 'apikey'; }), /accounts\[1\]\.id.*reservado/);
  assert.throws(() => loadMutated((c) => { c.accounts[1].id = 'todas'; }), /accounts\[1\]\.id.*reservado/);
  assert.throws(() => loadMutated((c) => { c.accounts[1].id = 'conta-x'; }), /accounts\[1\]\.id.*reservado/);
});

test('accountIdFor casa por uuid, e-mail (sem caixa) e org; desconhecido vira conta-<parte local do e-mail>', () => {
  assert.equal(accountIdFor(accounts, { accountUuid: 'uuid-b-0001' }), 'b');
  assert.equal(accountIdFor(accounts, { email: 'A@Example.com' }), 'a');
  assert.equal(accountIdFor(accounts, { orgUuid: 'org-b' }), 'b');
  // O log do claude-swap só traz e-mail: o id derivado sai dele, para a mesma conta ter um id só.
  assert.equal(accountIdFor(accounts, { email: 'Ze.Silva@example.com', accountUuid: '1234abcd-ffff-0000' }), 'conta-ze-silva');
  assert.equal(accountIdFor(accounts, { email: 'ze.silva@example.com' }), 'conta-ze-silva');
  assert.equal(accountIdFor(accounts, { accountUuid: '1234abcd-ffff' }), 'conta-1234abcd');
  assert.equal(accountIdFor(accounts, {}), null);
  assert.equal(accountIdFor(accounts, null), null);
});

test('entrada api: loadAccounts ignora, loadApiAccount normaliza', () => {
  assert.equal(loadAccounts(FIXTURE_ACCOUNTS_API).length, 2);
  const api = loadApiAccount(FIXTURE_ACCOUNTS_API);
  assert.equal(api.label, 'API - Teste');
  assert.deepEqual(api.cycle, { day: 18, time: '00:00', timezone: 'UTC' });
  assert.equal(api.credits[0].fromMs, Date.parse('2026-10-18T00:00:00Z'));
  assert.equal(api.credits[0].toMs, Infinity);
});

test('sem entrada api, loadApiAccount é null', () => {
  assert.equal(loadApiAccount(FIXTURE_ACCOUNTS), null);
});

test('duas entradas api, type desconhecido e cycle inválido citam a chave', () => {
  const RAW_API = fs.readFileSync(FIXTURE_ACCOUNTS_API, 'utf8');
  const both = (mutate) => {
    loadMutated(mutate, loadAccounts, RAW_API);
    return loadMutated(mutate, loadApiAccount, RAW_API);
  };
  assert.throws(() => both((c) => { c.accounts.push({ ...c.accounts[2] }); }), /accounts\[3\]\.type.*repetido/);
  assert.throws(() => both((c) => { c.accounts[0].type = 'foo'; }), /accounts\[0\]\.type/);
  assert.throws(() => both((c) => { c.accounts[2].cycle.day = 0; }), /accounts\[2\]\.cycle\.day/);
});
