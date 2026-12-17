import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createCodexSource, normalizeCodexLimits, readCodexAppServer, readCodexLogs } from '../src/codexLimits.js';
import { tmpDir } from './helpers.js';

const NOW = Date.parse('2026-11-21T15:00:00Z');
const IN_1H = NOW / 1000 + 3600;
const IN_3D = NOW / 1000 + 3 * 86_400;

const appServerLimits = {
  limitId: 'codex',
  primary: { usedPercent: 4, windowDurationMins: 300, resetsAt: IN_1H },
  secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: IN_3D },
  credits: { hasCredits: false, unlimited: false, balance: '0' },
  planType: 'plus',
};

// Responde como o app-server real: initialize, depois account/rateLimits/read, uma mensagem JSON por linha.
function fakeAppServer({ result = { rateLimits: appServerLimits, accountId: 'nao-pode-vazar' }, error = null, silent = false } = {}) {
  const calls = [];
  const fn = (exe, argv, opts) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = 0;
    proc.kill = () => {
      proc.killed++;
    };
    const received = [];
    proc.stdin = {
      write(line) {
        const m = JSON.parse(line);
        received.push(m);
        if (silent) return;
        if (m.method === 'initialize') setImmediate(() => proc.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: m.id, result: {} })}\n`)));
        if (m.method === 'account/rateLimits/read') {
          const reply = error ? { id: m.id, error } : { id: m.id, result };
          setImmediate(() => proc.stdout.emit('data', Buffer.from(`${JSON.stringify(reply)}\n`)));
        }
      },
    };
    calls.push({ exe, argv, opts, proc, received });
    return proc;
  };
  fn.calls = calls;
  return fn;
}

test('normaliza o formato do app-server e o dos logs para as mesmas janelas', () => {
  const want = [
    { kind: '5h', pct: 4, resetMs: IN_1H * 1000, readAt: NOW, source: 's' },
    { kind: 'week', pct: 16, resetMs: IN_3D * 1000, readAt: NOW, source: 's' },
  ];
  assert.deepEqual(normalizeCodexLimits(appServerLimits, NOW, 's', NOW), want);
  const fromLog = {
    limit_id: 'codex',
    primary: { used_percent: 4.0, window_minutes: 300, resets_at: IN_1H },
    secondary: { used_percent: 16.0, window_minutes: 10080, resets_at: IN_3D },
  };
  assert.deepEqual(normalizeCodexLimits(fromLog, NOW, 's', NOW), want);
});

test('janela que já zerou sai da lista', () => {
  const raw = { ...appServerLimits, primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: NOW / 1000 - 1 } };
  assert.deepEqual(normalizeCodexLimits(raw, NOW, 's', NOW).map((w) => w.kind), ['week']);
});

test('app-server: só inicializa e lê os limites, sem abrir conversa, e encerra o processo', async () => {
  const spawnFn = fakeAppServer();
  const raw = await readCodexAppServer({ exe: 'codex.exe', spawnFn, timeoutMs: 1000 });
  assert.equal(raw.primary.usedPercent, 4);
  assert.equal(raw.accountId, undefined);
  const [call] = spawnFn.calls;
  assert.deepEqual(call.argv, ['app-server']);
  assert.equal(call.opts.shell, false);
  assert.deepEqual(call.received.map((m) => m.method), ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.equal(call.proc.killed, 1);
});

test('app-server: erro na resposta rejeita e encerra o processo', async () => {
  const spawnFn = fakeAppServer({ error: { code: -32000, message: 'sem login' } });
  await assert.rejects(readCodexAppServer({ exe: 'codex.exe', spawnFn, timeoutMs: 1000 }), /sem login/);
  assert.equal(spawnFn.calls[0].proc.killed, 1);
});

test('app-server: sem resposta, estoura o prazo e encerra o processo', async () => {
  const spawnFn = fakeAppServer({ silent: true });
  await assert.rejects(readCodexAppServer({ exe: 'codex.exe', spawnFn, timeoutMs: 20 }), /prazo/);
  assert.equal(spawnFn.calls[0].proc.killed, 1);
});

function writeRollout(home, day, name, lines, mtimeMs) {
  const dir = path.join(home, 'sessions', '2026', '11', day);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
}

const tokenCount = (pct) => ({
  type: 'event_msg',
  payload: {
    type: 'token_count',
    rate_limits: {
      limit_id: 'codex',
      primary: { used_percent: pct, window_minutes: 300, resets_at: IN_1H },
      secondary: { used_percent: 16, window_minutes: 10080, resets_at: IN_3D },
    },
  },
});

test('logs: pega a última leitura do arquivo mais novo', () => {
  const home = tmpDir();
  writeRollout(home, '20', 'rollout-a.jsonl', [tokenCount(50)], NOW - 86_400_000);
  writeRollout(home, '21', 'rollout-b.jsonl', [tokenCount(5), { type: 'event_msg', payload: { type: 'other' } }, tokenCount(7), 'linha quebrada'], NOW - 60_000);
  const windows = readCodexLogs(home, NOW);
  assert.equal(windows[0].pct, 7);
  assert.equal(windows[0].readAt, NOW - 60_000);
  assert.equal(windows[0].source, 'logs');
});

test('logs: arquivo novo sem limites cai para o anterior; sem pasta devolve vazio', () => {
  const home = tmpDir();
  writeRollout(home, '20', 'rollout-a.jsonl', [tokenCount(50)], NOW - 86_400_000);
  writeRollout(home, '21', 'rollout-b.jsonl', [{ type: 'session_meta' }], NOW - 60_000);
  assert.equal(readCodexLogs(home, NOW)[0].pct, 50);
  assert.deepEqual(readCodexLogs(path.join(home, 'nao-existe'), NOW), []);
});

const tick = () => new Promise((r) => setImmediate(r));

test('fonte do Codex: não relê dentro do prazo do cache e não abre duas leituras juntas', async () => {
  let t = NOW;
  let reads = 0;
  const source = createCodexSource({ exe: 'codex.exe', home: tmpDir(), ttlMs: 1000, now: () => t, read: async () => (reads++, appServerLimits) });
  source.get();
  source.get();
  await tick();
  assert.equal(reads, 1);
  assert.equal(source.get()[0].source, 'app-server');
  t += 999;
  source.get();
  await tick();
  assert.equal(reads, 1);
  t += 1;
  source.get();
  await tick();
  assert.equal(reads, 2);
});

test('fonte do Codex: a primeira leitura começa ao criar a fonte, sem esperar a primeira pergunta', async () => {
  const home = tmpDir();
  writeRollout(home, '21', 'rollout-b.jsonl', [tokenCount(50)], NOW - 60_000);
  let reads = 0;
  const source = createCodexSource({ exe: 'codex.exe', home, ttlMs: 1000, now: () => NOW, read: async () => (reads++, appServerLimits) });
  await tick();
  assert.equal(reads, 1);
  const first = source.get();
  assert.equal(first[0].source, 'app-server');
  assert.equal(first[0].pct, 4);
});

test('fonte do Codex: com o app-server falhando, usa os logs e espera o prazo para tentar de novo', async () => {
  const home = tmpDir();
  writeRollout(home, '21', 'rollout-b.jsonl', [tokenCount(7)], NOW - 60_000);
  let reads = 0;
  const source = createCodexSource({
    exe: 'codex.exe', home, ttlMs: 1000, now: () => NOW,
    read: async () => {
      reads++;
      throw new Error('experimental mudou');
    },
  });
  source.get();
  await tick();
  assert.equal(source.get()[0].source, 'logs');
  await tick();
  assert.equal(reads, 1);
});

test('fonte do Codex: sem executável configurado, nunca chama o app-server', async () => {
  const home = tmpDir();
  writeRollout(home, '21', 'rollout-b.jsonl', [tokenCount(7)], NOW - 60_000);
  let reads = 0;
  const source = createCodexSource({ exe: null, home, now: () => NOW, read: async () => (reads++, appServerLimits) });
  assert.equal(source.get()[0].source, 'logs');
  await tick();
  assert.equal(reads, 0);
});
