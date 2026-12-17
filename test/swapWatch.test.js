import path from 'node:path';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { watchSwapLog } from '../src/swapWatch.js';
import { tmpDir } from './helpers.js';

const FILE = path.join('pasta', 'history.jsonl');

// Vigia falso: um EventEmitter com close contado; emit(nome) dispara o callback do fs.watch.
function fakeWatch() {
  const w = new EventEmitter();
  w.closed = 0;
  w.close = () => void w.closed++;
  const f = { w, dir: null, cb: null };
  f.watchFn = (dir, cb) => {
    f.dir = dir;
    f.cb = cb;
    return w;
  };
  f.emit = (name) => f.cb('change', name);
  return f;
}

function setup(extra = {}) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeWatch();
  const logs = [];
  const calls = { n: 0 };
  const watcher = watchSwapLog({
    file: FILE,
    onChange: () => void calls.n++,
    watchFn: f.watchFn,
    logError: (m) => logs.push(m),
    ...extra,
  });
  return { f, logs, calls, watcher };
}

test('dispara uma vez depois de uma rajada', () => {
  const { f, calls, watcher } = setup();
  try {
    assert.equal(f.dir, 'pasta');
    f.emit('history.jsonl');
    mock.timers.tick(3000);
    f.emit('history.jsonl');
    mock.timers.tick(3000);
    f.emit('history.jsonl');
    mock.timers.tick(4999);
    assert.equal(calls.n, 0);
    mock.timers.tick(1);
    assert.equal(calls.n, 1);
    mock.timers.tick(20000);
    assert.equal(calls.n, 1);
  } finally {
    watcher.close();
    mock.timers.reset();
  }
});

test('conta só os arquivos do log', () => {
  const { f, calls, watcher } = setup();
  try {
    f.emit('state.json');
    mock.timers.tick(5000);
    assert.equal(calls.n, 0);
    for (const nome of ['side-history.jsonl', null, 'HISTORY.JSONL']) {
      f.emit(nome);
      mock.timers.tick(5000);
    }
    assert.equal(calls.n, 3);
  } finally {
    watcher.close();
    mock.timers.reset();
  }
});

test('pasta ausente não quebra', () => {
  const logs = [];
  const dir = path.join(tmpDir(), 'nao-existe');
  const w = watchSwapLog({ file: path.join(dir, 'history.jsonl'), onChange() {}, logError: (m) => logs.push(m) });
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes(dir));
  w.close();
  w.close();
});

test('erro do vigia é logado e para', () => {
  const { f, logs, calls } = setup();
  try {
    f.emit('history.jsonl');
    f.w.emit('error', new Error('quebrou'));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /quebrou/);
    assert.equal(f.w.closed, 1);
    mock.timers.tick(10000);
    assert.equal(calls.n, 0);
    f.emit('history.jsonl');
    mock.timers.tick(10000);
    assert.equal(calls.n, 0);
  } finally {
    mock.timers.reset();
  }
});

test('close cancela a espera', () => {
  const { f, calls, watcher } = setup();
  try {
    f.emit('history.jsonl');
    watcher.close();
    mock.timers.tick(10000);
    assert.equal(calls.n, 0);
    assert.equal(f.w.closed, 1);
    assert.doesNotThrow(() => watcher.close());
  } finally {
    mock.timers.reset();
  }
});

test('erro no onChange é logado', () => {
  const { f, logs, watcher } = setup({
    onChange: () => {
      throw new Error('falhou o refresh');
    },
  });
  try {
    f.emit('history.jsonl');
    assert.doesNotThrow(() => mock.timers.tick(5000));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /falhou o refresh/);
  } finally {
    watcher.close();
    mock.timers.reset();
  }
});
