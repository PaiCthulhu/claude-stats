import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BRAND } from '../src/brand.js';
import { loadEnv } from '../src/env.js';
import { PROJECT_ROOT } from '../src/config.js';

const base = { PORT: '7000', CLAUDE_DIR: 'X' };

test('padrões quando só os obrigatórios existem e o arquivo não existe', () => {
  const cfg = loadEnv({ file: path.join(os.tmpdir(), 'nao-existe-claude-stats.env'), env: { ...base } });
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.port, 7000);
  assert.equal(cfg.claudeDir, 'X');
  assert.equal(cfg.claudeExe, null);
  assert.equal(cfg.usageProbe, false);
  assert.equal(cfg.desktopUsageFile, null);
  assert.equal(cfg.dbPath, path.join(PROJECT_ROOT, 'data', 'claude-stats.db'));
  assert.equal(cfg.brandName, DEFAULT_BRAND);
  assert.equal(cfg.brandDir, null);
});

test('BRAND_NAME e BRAND_DIR: a pasta relativa é resolvida contra a raiz do projeto', () => {
  const file = path.join(os.tmpdir(), 'nao-existe-claude-stats.env');
  const cfg = loadEnv({ file, env: { ...base, BRAND_NAME: 'meu-stats', BRAND_DIR: 'data/marca' } });
  assert.equal(cfg.brandName, 'meu-stats');
  assert.equal(cfg.brandDir, path.join(PROJECT_ROOT, 'data', 'marca'));
});

test('variável obrigatória ausente cita o nome dela', () => {
  const env = { ...base };
  delete env.CLAUDE_DIR;
  assert.throws(
    () => loadEnv({ file: path.join(os.tmpdir(), 'nao-existe-claude-stats.env'), env }),
    /CLAUDE_DIR/,
  );
});

test('USAGE_PROBE: só on liga, on exige CLAUDE_EXE e outro valor é erro', () => {
  const file = path.join(os.tmpdir(), 'nao-existe-claude-stats.env');
  const load = (extra) => loadEnv({ file, env: { ...base, ...extra } });
  const on = load({ USAGE_PROBE: 'on', CLAUDE_EXE: 'Y' });
  assert.deepEqual([on.usageProbe, on.claudeExe], [true, 'Y']);
  assert.equal(load({ USAGE_PROBE: 'off', CLAUDE_EXE: 'Y' }).usageProbe, false);
  assert.equal(load({ CLAUDE_EXE: 'Y' }).usageProbe, false);
  assert.throws(() => load({ USAGE_PROBE: 'on' }), /CLAUDE_EXE/);
  assert.throws(() => load({ USAGE_PROBE: 'true', CLAUDE_EXE: 'Y' }), /USAGE_PROBE/);
});

test('env tem precedência sobre o arquivo .env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-env-'));
  try {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, 'PORT=1\nCLAUDE_DIR=A\nCLAUDE_EXE=B\n');
    assert.equal(loadEnv({ file, env: { PORT: '2', CLAUDE_DIR: 'X', CLAUDE_EXE: 'Y' } }).port, 2);
    // o arquivo preenche o que o env não traz
    assert.equal(loadEnv({ file, env: { PORT: '2' } }).claudeExe, 'B');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DB_PATH relativo é resolvido contra a raiz do projeto', () => {
  const cfg = loadEnv({ file: path.join(os.tmpdir(), 'nao-existe-claude-stats.env'), env: { ...base, DB_PATH: 'x/y.db' } });
  assert.equal(cfg.dbPath, path.join(PROJECT_ROOT, 'x', 'y.db'));
});

test('CLAUDE_JSON e CLAUDE_SWAP_HISTORY: padrões e sobrescrita', () => {
  const file = path.join(os.tmpdir(), 'nao-existe-claude-stats.env');
  const la = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-la-'));
  try {
    const d = loadEnv({ file, env: { ...base, CLAUDE_DIR: path.join('C:', 'u', '.claude'), LOCALAPPDATA: la } });
    assert.equal(d.claudeJson, path.join('C:', 'u', '.claude.json'));
    // Sem a pasta do claude-swap não há log a vigiar: quem não usa o claude-swap fica sem ele.
    assert.equal(d.swapHistory, null);
    fs.mkdirSync(path.join(la, 'claude-swap'));
    const s = loadEnv({ file, env: { ...base, LOCALAPPDATA: la } });
    assert.equal(s.swapHistory, path.join(la, 'claude-swap', 'history.jsonl'));
  } finally {
    fs.rmSync(la, { recursive: true, force: true });
  }
  assert.equal(loadEnv({ file, env: { ...base } }).swapHistory, null);
  const o = loadEnv({ file, env: { ...base, CLAUDE_JSON: 'J', CLAUDE_SWAP_HISTORY: 'H' } });
  assert.deepEqual([o.claudeJson, o.swapHistory], ['J', 'H']);
});

test('sideHistory fica na pasta do log do claude-swap, e null sem ele', () => {
  const file = path.join(os.tmpdir(), 'nao-existe-claude-stats.env');
  const swap = path.join('C:', 'la', 'claude-swap', 'history.jsonl');
  const com = loadEnv({ file, env: { ...base, CLAUDE_SWAP_HISTORY: swap } });
  assert.equal(com.sideHistory, path.join('C:', 'la', 'claude-swap', 'side-history.jsonl'));
  assert.equal(loadEnv({ file, env: { ...base } }).sideHistory, null);
});

test('claudeSideDir: variável, irmã existente e ausente', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-env-'));
  const noFile = path.join(root, 'nao-existe.env');
  const main = path.join(root, '.claude');
  try {
    assert.equal(loadEnv({ file: noFile, env: { ...base, CLAUDE_DIR: main } }).claudeSideDir, null);
    fs.mkdirSync(`${main}-side`);
    assert.equal(loadEnv({ file: noFile, env: { ...base, CLAUDE_DIR: main } }).claudeSideDir, `${main}-side`);
    const custom = path.join(root, 'outra');
    assert.equal(loadEnv({ file: noFile, env: { ...base, CLAUDE_DIR: main, CLAUDE_SIDE_DIR: custom } }).claudeSideDir, custom);
    // Barra no fim de CLAUDE_DIR não muda qual é a pasta irmã.
    for (const barra of ['/', '\\', '//']) {
      assert.equal(loadEnv({ file: noFile, env: { ...base, CLAUDE_DIR: `${main}${barra}` } }).claudeSideDir, `${main}-side`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
