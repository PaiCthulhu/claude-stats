import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, priceFor, PROJECT_ROOT, validateCycle, validateCredits, normalizeCredits } from '../src/config.js';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, FIXTURE_CONFIG } from './helpers.js';

const cfg = loadConfig(FIXTURE_CONFIG);
const RAW = fs.readFileSync(FIXTURE_CONFIG, 'utf8');

// Grava uma cópia do config.json alterada por mutate e devolve o resultado de loadConfig (ou o erro).
function loadMutated(mutate) {
  const dir = tmpDir('claude-stats-cfg-');
  try {
    const c = JSON.parse(RAW);
    mutate(c);
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify(c));
    return loadConfig(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('config.json do projeto passa na validação', () => {
  assert.doesNotThrow(() => loadConfig());
});

test('validação: data inválida no plano cita a chave', () => {
  assert.throws(() => loadMutated((c) => { c.plans[0].to = '2026-13-45T99:00'; }), /plans\[0\]\.to/);
  assert.throws(() => loadMutated((c) => { c.plans[1].from = 'ontem'; }), /plans\[1\]\.from/);
});

test('validação: plano com from >= to e planos sobrepostos', () => {
  assert.throws(
    () => loadMutated((c) => { c.plans[1].to = c.plans[1].from; }),
    /plans\[1\].*from.*to/,
  );
  assert.throws(
    () => loadMutated((c) => { c.plans[1].from = '2026-10-10T00:00:00-03:00'; }),
    /plans\[0\].*plans\[1\].*sobrep/,
  );
});

test('config.json sem plans carrega com plans vazio', () => {
  assert.deepEqual(loadMutated((c) => { delete c.plans; }).plans, []);
});

test('validação: timezone inválido', () => {
  assert.throws(() => loadMutated((c) => { c.timezone = 'Marte/Olympus'; }), /timezone/);
});

test('validação: weekReset fora do formato', () => {
  assert.throws(() => loadMutated((c) => { c.weekReset.weekday = 0; }), /weekReset\.weekday/);
  assert.throws(() => loadMutated((c) => { c.weekReset.time = '8h'; }), /weekReset\.time/);
});

test('validação: números ausentes ou não finitos', () => {
  assert.throws(() => loadMutated((c) => { delete c.probe.timeoutMs; }), /probe\.timeoutMs/);
  assert.throws(() => loadMutated((c) => { c.probe.timeoutMs = 0; }), /probe\.timeoutMs/);
  assert.throws(() => loadMutated((c) => { c.intervals.importMinutes = '15'; }), /intervals\.importMinutes/);
  assert.throws(() => loadMutated((c) => { c.intervals.probeMinutes = -1; }), /intervals\.probeMinutes/);
  assert.throws(() => loadMutated((c) => { c.cacheReadWeight = null; }), /cacheReadWeight/);
  assert.throws(() => loadMutated((c) => { c.modelWeights = { 'claude-fable-5-2': '3' }; }), /modelWeights\.claude-fable-5-2/);
  assert.throws(() => loadMutated((c) => { c.modelWeights = { 'claude-fable-5-2': 0 }; }), /modelWeights\.claude-fable-5-2/);
  assert.throws(() => loadMutated((c) => { c.modelWeights = [3]; }), /modelWeights/);
  assert.doesNotThrow(() => loadMutated((c) => { c.modelWeights = { 'claude-fable-5-2': 3.5 }; }));
  assert.doesNotThrow(() => loadMutated((c) => { delete c.modelWeights; }));
  assert.throws(() => loadMutated((c) => { delete c.pct.minDropToRebase; }), /pct\.minDropToRebase/);
  assert.throws(() => loadMutated((c) => { delete c.pct.estimate; }), /pct\.estimate\.minRise/);
  assert.throws(() => loadMutated((c) => { c.pct.estimate.minRise = 0; }), /pct\.estimate\.minRise/);
  assert.throws(() => loadMutated((c) => { c.pct.estimate.minWindows = 1.5; }), /pct\.estimate\.minWindows/);
  assert.throws(() => loadMutated((c) => { c.pct.estimate.minWindows = 0; }), /pct\.estimate\.minWindows/);
});

test('PROJECT_ROOT é o pai de src/', () => {
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'src', 'config.js')));
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'package.json')));
});

test('priceFor aceita id com sufixo de data', () => {
  assert.equal(priceFor(cfg, 'claude-haiku-4-5-20251001').input, 1);
});

test('priceFor deriva escrita de cache da entrada', () => {
  const p = priceFor(cfg, 'claude-opus-5-5');
  assert.equal(p.cacheWrite5m, 5);
  assert.equal(p.cacheWrite1h, 8);
  assert.equal(p.cacheRead, 0.2);
});

test('priceFor devolve null para modelo desconhecido', () => {
  assert.equal(priceFor(cfg, 'modelo-x'), null);
});

test('planos ganham fromMs/toMs com pontas abertas em infinito', () => {
  assert.equal(cfg.plans[0].toMs, Date.parse('2026-10-17T15:15:00-03:00'));
  assert.equal(cfg.plans[0].fromMs, -Infinity);
  assert.equal(cfg.plans[1].fromMs, Date.parse('2026-10-17T15:15:00-03:00'));
  assert.equal(cfg.plans[1].toMs, Infinity);
});

test('priceFor respeita cacheWrite declarado pelo modelo', () => {
  const c = { prices: { m: { input: 1, output: 2, cacheRead: 0.1, cacheWrite5m: 9 } } };
  const p = priceFor(c, 'm');
  assert.equal(p.cacheWrite5m, 9);
  assert.equal(p.cacheWrite1h, 2);
});

test('validateCycle cita a chave', () => {
  const ok = { day: 18, time: '00:00', timezone: 'UTC' };
  for (const day of [0, 29, 1.5]) assert.throws(() => validateCycle({ ...ok, day }, 'x.cycle', 'n'), /x\.cycle\.day/);
  assert.throws(() => validateCycle({ ...ok, time: '7:00' }, 'x.cycle', 'n'), /x\.cycle\.time/);
  assert.throws(() => validateCycle({ ...ok, timezone: 'Marte/Base' }, 'x.cycle', 'n'), /x\.cycle\.timezone/);
  assert.doesNotThrow(() => validateCycle({ day: 18, time: '00:00' }, 'x.cycle', 'n'));
});

test('validateCredits cita a chave', () => {
  const v = (cr) => validateCredits(Array.isArray(cr) ? normalizeCredits(cr) : cr, 'x.credits', 'n');
  assert.throws(() => v([]), /x\.credits/);
  assert.throws(() => v('nada'), /x\.credits/);
  assert.throws(() => v([{ usd: 0, from: '2026-10-18T00:00:00Z', to: null }]), /x\.credits\[0\]\.usd/);
  assert.throws(() => v([{ usd: '200', from: '2026-10-18T00:00:00Z', to: null }]), /x\.credits\[0\]\.usd/);
  assert.throws(
    () => v([{ usd: 1, from: '2026-10-18T00:00:00Z', to: null }, { usd: 2, from: '2026-11-18T00:00:00Z', to: null }]),
    /x\.credits\[0\] e x\.credits\[1\]/,
  );
  assert.doesNotThrow(() => v([{ usd: 200, from: '2026-10-18T00:00:00Z', to: null }]));
});
