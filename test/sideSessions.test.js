import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSide, sideAccountAt, SIDE_EDGE_MS } from '../src/sideSessions.js';
import { loadAccounts } from '../src/accounts.js';
import { tmpDir, FIXTURE_ACCOUNTS } from './helpers.js';

const T = 1793985718169;
const MIN = 60_000;
const ACCOUNTS = loadAccounts(FIXTURE_ACCOUNTS);
const ENTROU_B = { t: T - 60 * MIN, from: null, to: 'b@example.com', loggedOut: false };

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Pasta da side com as sessões dadas ({ id: conteúdo }; string vai como está) e o side-history (null = sem arquivo).
function setup({ sessions = {}, history = [ENTROU_B] } = {}) {
  const dir = tmpDir();
  dirs.push(dir);
  const sideDir = path.join(dir, 'side');
  const sessionsDir = path.join(sideDir, 'side-sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  for (const [name, body] of Object.entries(sessions)) {
    fs.writeFileSync(path.join(sessionsDir, name), typeof body === 'string' ? body : JSON.stringify(body));
  }
  const historyFile = path.join(dir, 'side-history.jsonl');
  if (typeof history === 'string') fs.writeFileSync(historyFile, history);
  else if (history) fs.writeFileSync(historyFile, history.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { dir, sideDir, sessionsDir, historyFile, read: () => readSide({ sideDir, historyFile, accounts: ACCOUNTS }) };
}

const janela = (from, to) => ({ windows: [{ from, to }] });

test('resposta dentro da janela vai para a conta que estava na side', () => {
  const side = setup({ sessions: { 's1.json': janela(T, T + MIN) } }).read();
  assert.equal(sideAccountAt(side, 's1', T + 1000), 'b');
  assert.equal(sideAccountAt(side, 'outra', T + 1000), null);
  assert.equal(sideAccountAt(side, null, T + 1000), null);
  assert.equal(sideAccountAt(null, 's1', T + 1000), null);
});

test('folga de 2 minutos nas pontas, e nada além', () => {
  assert.equal(SIDE_EDGE_MS, 120_000);
  const to = T + MIN;
  const side = setup({ sessions: { 's1.json': janela(T, to) } }).read();
  assert.equal(sideAccountAt(side, 's1', to + 120_000), 'b');
  assert.equal(sideAccountAt(side, 's1', to + 121_000), null);
  assert.equal(sideAccountAt(side, 's1', T - 120_000), 'b');
  assert.equal(sideAccountAt(side, 's1', T - 121_000), null);
});

test('vale qualquer uma das janelas da sessão, e o intervalo entre elas fica de fora', () => {
  const windows = [{ from: T, to: T + MIN }, { from: T + 30 * MIN, to: T + 31 * MIN }];
  const side = setup({ sessions: { 's1.json': { windows } } }).read();
  assert.equal(sideAccountAt(side, 's1', T + 30 * MIN), 'b');
  assert.equal(sideAccountAt(side, 's1', T + 15 * MIN), null);
});

test('arquivo corrompido é pulado sem derrubar os outros', () => {
  const { sessionsDir, read } = setup({
    sessions: {
      'boa.json': janela(T, T + MIN),
      'quebrado.json': '{quebrado',
      'nulo.json': 'null',
      'sem-lista.json': { windows: 'x' },
      'temporario.json.tmp': janela(T, T + MIN),
      'anotacao.txt': janela(T, T + MIN),
    },
  });
  fs.mkdirSync(path.join(sessionsDir, 'pasta.json'));
  const side = read();
  assert.deepEqual([...side.windows.keys()], ['boa']);
  assert.equal(sideAccountAt(side, 'boa', T), 'b');
});

test('janela inválida é pulada e as boas do mesmo arquivo ficam; sem nenhuma boa, a sessão não entra', () => {
  const windows = [
    { from: T, to: T + MIN },
    { from: T + MIN, to: T },
    { from: '1', to: 2 },
    { from: 1 },
    { from: null, to: 2 },
    null,
    7,
  ];
  const side = setup({
    sessions: { 'mista.json': { windows }, 'vazia.json': { windows: [] }, 'toda-ruim.json': { windows: [{ from: 2, to: 1 }] } },
  }).read();
  assert.deepEqual([...side.windows.keys()], ['mista']);
  assert.deepEqual(side.windows.get('mista'), [{ from: T, to: T + MIN }]);
});

test('pasta ausente devolve null', () => {
  const { dir, sideDir, sessionsDir, historyFile } = setup();
  assert.equal(readSide({ sideDir: null, historyFile, accounts: ACCOUNTS }), null);
  assert.equal(readSide({ sideDir: undefined, historyFile, accounts: undefined }), null);
  assert.equal(readSide({ sideDir: path.join(dir, 'nao-existe'), historyFile, accounts: ACCOUNTS }), null);
  fs.rmSync(sessionsDir, { recursive: true });
  assert.equal(readSide({ sideDir, historyFile, accounts: ACCOUNTS }), null);
});

test('a conta segue o side-history: antes e depois de uma troca', () => {
  const troca = T + 10 * MIN;
  const history = [ENTROU_B, { t: troca, from: 'b@example.com', to: 'a@example.com', loggedOut: false }];
  const side = setup({ sessions: { 's1.json': janela(T, T + 20 * MIN) }, history }).read();
  assert.equal(sideAccountAt(side, 's1', troca - 1), 'b');
  assert.equal(sideAccountAt(side, 's1', troca), 'a');
});

test('antes da primeira entrada do side-history não há conta', () => {
  const side = setup({ sessions: { 's1.json': janela(T - 120 * MIN, T) } }).read();
  assert.equal(sideAccountAt(side, 's1', ENTROU_B.t - 1), null);
  assert.equal(sideAccountAt(side, 's1', ENTROU_B.t), 'b');
});

test('side-history ausente ou corrompido: linha do tempo vazia e nenhuma conta', () => {
  for (const history of [null, 'isso não é json\n{quebrado\n']) {
    const side = setup({ sessions: { 's1.json': janela(T, T + MIN) }, history }).read();
    assert.deepEqual(side.timeline, []);
    assert.equal(sideAccountAt(side, 's1', T), null);
  }
});

test('conta fora do accounts.json dá null e não herda a conta que estava antes', () => {
  const entrou = T + 10 * MIN;
  const history = [ENTROU_B, { t: entrou, from: 'b@example.com', to: 'fora@example.com', loggedOut: false }];
  const side = setup({ sessions: { 's1.json': janela(T, T + 20 * MIN) }, history }).read();
  assert.equal(sideAccountAt(side, 's1', entrou - 1), 'b');
  assert.equal(sideAccountAt(side, 's1', entrou), null);
});

test('a chave acompanha o side-history', () => {
  const { historyFile, read } = setup({ sessions: { 's1.json': janela(T, T + MIN) } });
  const antes = read().key;
  assert.equal(read().key, antes);
  fs.appendFileSync(historyFile, JSON.stringify({ t: T, from: 'b@example.com', to: 'a@example.com', loggedOut: false }) + '\n');
  assert.notEqual(read().key, antes);
});
