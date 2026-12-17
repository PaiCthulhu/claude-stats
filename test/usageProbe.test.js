import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, getMeta, setMeta } from '../src/db.js';
import { USAGE_ARGS, parseUsage, probeEnv, ensureProbeDir, runProbe, probeOnce, HALT_KEY } from '../src/usageProbe.js';
import { fakeSpawn } from './helpers.js';

const FIXTURE = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 5% used � resets Oct 27, 1:19pm (America/Sao_Paulo)',
  'Current week (all models): 12% used � resets Nov 2, 7:59am (America/Sao_Paulo)',
  'Current week (Fable): 0% used � resets Nov 2, 8am (America/Sao_Paulo)',
  '',
].join('\n');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('parseUsage lê o fixture', () => {
  assert.deepEqual(parseUsage(FIXTURE), {
    sessionPct: 5,
    weekPct: 12,
    weekFablePct: 0,
    sessionReset: 'Oct 27, 1:19pm',
    weekReset: 'Nov 2, 7:59am',
  });
});

test('parseUsage sem a linha semanal devolve null; opcionais viram null', () => {
  assert.equal(parseUsage('Error: not logged in'), null);
  const r = parseUsage('Current week (all models): 7% used · resets Nov 2, 7:59am (UTC)');
  assert.deepEqual(r, {
    sessionPct: null,
    weekPct: 7,
    weekFablePct: null,
    sessionReset: null,
    weekReset: 'Nov 2, 7:59am',
  });
});

test('probeEnv tira CLAUDECODE e CLAUDE_CODE_*, mantém o resto', () => {
  const out = probeEnv({
    CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'x',
    CLAUDE_CODE_FOO: 'y',
    CLAUDE_CONFIG_DIR: 'd',
    PATH: 'p',
  });
  assert.deepEqual(out, { CLAUDE_CONFIG_DIR: 'd', PATH: 'p' });
});

test('runProbe: argv exato, sem shell, stdio fixo e env limpo', async () => {
  const spawnFn = fakeSpawn({ stdout: FIXTURE });
  const env = { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: 'cfg', PATH: 'p' };
  const r = await runProbe({ exe: 'claude-exe', cwd: 'wd', timeoutMs: 1000, env, spawnFn });
  assert.deepEqual(r, { ok: true, text: FIXTURE });
  assert.equal(spawnFn.calls.length, 1);
  const { exe, argv, opts } = spawnFn.calls[0];
  assert.equal(exe, 'claude-exe');
  assert.deepEqual(argv, USAGE_ARGS);
  assert.deepEqual(argv, ['-p', '/usage', '--output-format', 'text', '--no-session-persistence']);
  assert.equal(opts.shell, false);
  assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(opts.cwd, 'wd');
  assert.equal(opts.env.CLAUDECODE, undefined);
  assert.equal(opts.env.CLAUDE_CODE_ENTRYPOINT, undefined);
  assert.equal(opts.env.CLAUDE_CONFIG_DIR, 'cfg');
  assert.equal(opts.env.PATH, 'p');
});

test('USAGE_ARGS é imutável e o spawn recebe uma cópia', async () => {
  assert.equal(Object.isFrozen(USAGE_ARGS), true);
  assert.throws(() => USAGE_ARGS.push('oi'), TypeError);
  const spawnFn = fakeSpawn({ stdout: FIXTURE });
  await runProbe({ exe: 'x', cwd: 'y', timeoutMs: 1000, env: {}, spawnFn });
  const { argv } = spawnFn.calls[0];
  assert.notEqual(argv, USAGE_ARGS);
  assert.deepEqual(argv, ['-p', '/usage', '--output-format', 'text', '--no-session-persistence']);
});

test('runProbe decodifica UTF-8 com caractere multibyte cortado entre chunks', async () => {
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => {};
    setImmediate(() => {
      const b = Buffer.from('a·b', 'utf8'); // o ponto médio ocupa 2 bytes
      proc.stdout.emit('data', b.subarray(0, 2));
      proc.stdout.emit('data', b.subarray(2));
      proc.emit('close', 0);
    });
    return proc;
  };
  const r = await runProbe({ exe: 'x', cwd: 'y', timeoutMs: 1000, env: {}, spawnFn });
  assert.equal(r.text, 'a·b');
});

test('runProbe: código diferente de 0 vira erro com código e stderr', async () => {
  const r = await runProbe({
    exe: 'x', cwd: 'y', timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ code: 1, stderr: 'boom' }),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /1/);
  assert.match(r.error, /boom/);
});

test('runProbe: erro do processo (ENOENT) não lança', async () => {
  const err = Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' });
  const r = await runProbe({ exe: 'x', cwd: 'y', timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ error: err }) });
  assert.equal(r.ok, false);
  assert.match(r.error, /ENOENT/);
});

test('runProbe: timeout mata o processo e resolve com erro de tempo', async () => {
  const spawnFn = fakeSpawn({ never: true });
  const r = await runProbe({ exe: 'x', cwd: 'y', timeoutMs: 50, env: {}, spawnFn });
  assert.equal(r.ok, false);
  assert.match(r.error, /tempo/);
  assert.equal(spawnFn.calls[0].proc.killed, 1);
});

test('ensureProbeDir desliga hooks e todos os plugins do usuário', () => {
  const dir = tmp('probe-dir-');
  const claudeDir = tmp('probe-claude-');
  try {
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'a@b': true } }));
    ensureProbeDir(dir, claudeDir);
    const s = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(s.enabledPlugins, { 'a@b': false });
    assert.equal(s.disableAllHooks, true);
    assert.equal(s.disableClaudeAiConnectors, true);
    assert.equal(s.autoMemoryEnabled, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test('ensureProbeDir sem settings.json do usuário deixa enabledPlugins vazio', () => {
  const dir = tmp('probe-dir-');
  const claudeDir = tmp('probe-claude-');
  try {
    ensureProbeDir(dir, claudeDir);
    const s = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(s.enabledPlugins, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

async function withProbeEnv(fn) {
  const root = tmp('probe-once-');
  const db = openDb(path.join(root, 'db', 'stats.db'));
  try {
    await fn({ db, cwd: path.join(root, 'cwd'), claudeDir: path.join(root, 'claude') });
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('probeOnce com sucesso grava uma amostra probe e limpa o erro', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    setMeta(db, 'lastProbeError', { t: 1, error: 'velho' });
    const spawnFn = fakeSpawn({ stdout: FIXTURE });
    const r = await probeOnce(db, { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn, now: () => 12345 });
    assert.equal(r.ok, true);
    assert.equal(r.sample.weekPct, 12);
    const rows = db.prepare('SELECT * FROM usage_samples').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'probe');
    assert.equal(rows[0].t, 12345);
    assert.equal(rows[0].session_pct, 5);
    assert.equal(rows[0].week_pct, 12);
    assert.equal(rows[0].week_fable_pct, 0);
    assert.equal(rows[0].session_reset, 'Oct 27, 1:19pm');
    assert.equal(rows[0].week_reset, 'Nov 2, 7:59am');
    assert.equal(rows[0].raw, FIXTURE);
    assert.equal(getMeta(db, 'lastProbeError'), null);
  }));

test('probeOnce com código 1 chama o spawn uma vez, não grava amostra e registra o erro', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const spawnFn = fakeSpawn({ code: 1, stderr: 'falhou' });
    const r = await probeOnce(db, { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn, now: () => 99 });
    assert.equal(r.ok, false);
    assert.equal(spawnFn.calls.length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_samples').get().n, 0);
    const e = getMeta(db, 'lastProbeError');
    assert.equal(e.t, 99);
    assert.match(e.error, /falhou/);
  }));

test('probeOnce com saída que não casa registra erro de parse', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const spawnFn = fakeSpawn({ stdout: 'Error: not logged in' });
    const r = await probeOnce(db, { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn, now: () => 7 });
    assert.equal(r.ok, false);
    assert.equal(spawnFn.calls.length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_samples').get().n, 0);
    assert.equal(getMeta(db, 'lastProbeError').t, 7);
  }));

test('disjuntor: código 0 com saída não reconhecida grava probeHalted', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const spawnFn = fakeSpawn({ stdout: 'Claro! Aqui está o seu uso…' });
    const r = await probeOnce(db, { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn, now: () => 42 });
    assert.equal(r.ok, false);
    assert.equal(r.halted, true);
    const h = getMeta(db, 'probeHalted');
    assert.equal(h.t, 42);
    assert.match(h.reason, /não reconhecida/);
    assert.match(h.reason, /Aqui está/);
  }));

// Saída real de 24/11/2026: o /usage local rodou, mas sem as linhas de limite.
const NO_LIMITS = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  "What's contributing to your usage?",
  'Approximate · sessions on this machine only · shares overlap',
  '',
  'Last 24h · 2719 requests · 21 sessions',
  '',
].join('\n');

test('disjuntor: /usage local sem as linhas de limite é erro comum, não suspende', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const r = await probeOnce(db, {
      exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ stdout: NO_LIMITS }), now: () => 8,
    });
    assert.equal(r.ok, false);
    assert.ok(!r.halted);
    assert.equal(getMeta(db, HALT_KEY), null);
    assert.equal(getMeta(db, 'lastProbeError').t, 8);
    assert.match(r.error, /sem as linhas de limite/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_samples').get().n, 0);
  }));

test('disjuntor: só o começo exato da saída local escapa; cortado, com texto antes, no meio ou trocado, suspende', async () => {
  const [head, , title] = NO_LIMITS.split('\n');
  const outs = [
    head,
    `Claro! Aqui está:\n${NO_LIMITS}`,
    NO_LIMITS.replace(title, `Weekly limit: 8%\n\n${title}`),
    NO_LIMITS.replace(head, 'You are using the API'),
  ];
  for (const stdout of outs) {
    await withProbeEnv(async ({ db, cwd, claudeDir }) => {
      const r = await probeOnce(db, { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ stdout }) });
      assert.equal(r.halted, true, stdout);
      assert.notEqual(getMeta(db, HALT_KEY), null, stdout);
    });
  }
});

test('disjuntor: código 1 não suspende', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const r = await probeOnce(db, {
      exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ code: 1, stdout: 'qualquer coisa' }),
    });
    assert.equal(r.ok, false);
    assert.ok(!r.halted);
    assert.equal(getMeta(db, 'probeHalted'), null);
  }));

test('disjuntor: com probeHalted gravado, probeOnce não chama o spawn', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    setMeta(db, 'probeHalted', { t: 1, reason: 'teste' });
    const spawnFn = fakeSpawn({ stdout: FIXTURE });
    const r = await probeOnce(db, { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn });
    assert.equal(r.ok, false);
    assert.equal(r.halted, true);
    assert.equal(spawnFn.calls.length, 0);
  }));

test('probeOnce: conta trocada durante a leitura descarta a amostra sem acionar o disjuntor', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const seq = [{ email: 'a@example.com', accountUuid: 'ua' }, { email: 'b@example.com', accountUuid: 'ub' }];
    const readAccount = () => seq.shift();
    const r = await probeOnce(db, {
      exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ stdout: FIXTURE }), now: () => 5,
      readAccount, accountIdFor: () => 'a',
    });
    assert.equal(r.ok, false);
    assert.equal(r.discarded, true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_samples').get().n, 0);
    assert.equal(getMeta(db, HALT_KEY), null);
    assert.equal(getMeta(db, 'lastProbeError'), null);
  }));

test('probeOnce: conta estável grava o id dela na amostra', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    const who = { email: 'b@example.com', accountUuid: 'ub' };
    const r = await probeOnce(db, {
      exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, spawnFn: fakeSpawn({ stdout: FIXTURE }), now: () => 6,
      readAccount: () => who, accountIdFor: (w) => (w.accountUuid === 'ub' ? 'b' : null),
    });
    assert.equal(r.ok, true);
    assert.equal(db.prepare('SELECT account FROM usage_samples').get().account, 'b');
  }));

test('probeOnce com errorKey grava e limpa o erro nessa chave, sem tocar em lastProbeError', () =>
  withProbeEnv(async ({ db, cwd, claudeDir }) => {
    setMeta(db, 'lastProbeError', { t: 1, error: 'da principal' });
    const base = { exe: 'x', cwd, claudeDir, timeoutMs: 1000, env: {}, now: () => 5, errorKey: 'lastSideProbeError' };
    const r = await probeOnce(db, { ...base, spawnFn: fakeSpawn({ code: 1, stderr: 'falhou' }) });
    assert.equal(r.ok, false);
    assert.match(getMeta(db, 'lastSideProbeError').error, /falhou/);
    assert.equal(getMeta(db, 'lastProbeError').error, 'da principal');
    const ok = await probeOnce(db, { ...base, now: () => 6, spawnFn: fakeSpawn({ stdout: FIXTURE }) });
    assert.equal(ok.ok, true);
    assert.equal(getMeta(db, 'lastSideProbeError'), null);
    assert.equal(getMeta(db, 'lastProbeError').error, 'da principal');
  }));
