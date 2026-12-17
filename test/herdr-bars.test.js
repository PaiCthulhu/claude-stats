import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { rowsFrom } from '../herdr/mod/barras-uso/logica.js';
import { tmpDir } from './helpers.js';

const NOW = Date.parse('2026-11-21T15:00:00Z');
const ICONS = ['claude', 'codex'];
const week = (over = {}) => ({
  kind: 'week', pct: 67, resetMs: NOW + 86_400_000, resetLabel: 'seg 08:00', readAt: NOW - 180_000, source: 'probe', ...over,
});
const body = (accounts) => ({ t: NOW, accounts });
const claude = (windows, over = {}) => ({ id: 'trabalho', product: 'Claude', label: 'trabalho', active: true, windows, ...over });
// Só as linhas de barra, sem as de título.
const bars = (b) => rowsFrom(b, NOW).filter((r) => !r.title);

test('o nome da conta aparece só na primeira janela dela', () => {
  const rows = bars(body([claude([{ ...week(), kind: '5h', resetLabel: '17:05' }, week()])]));
  assert.deepEqual(rows.map((r) => [r.account, r.kind]), [['trabalho', '5h'], ['', 'sem']]);
});

test('a cor muda a partir de 70% e de 90%', () => {
  const levelOf = (pct) => bars(body([claude([week({ pct })])]))[0].level;
  assert.deepEqual([69, 70, 89, 90, 100].map(levelOf), ['ok', 'warn', 'warn', 'crit', 'crit']);
});

test('sem leitura mostra traço, barra vazia e o próximo reset', () => {
  const [row] = bars(body([claude([week({ pct: null, readAt: null, source: null })], { label: 'pessoal', active: false })]));
  assert.equal(row.pctText, '—');
  assert.equal(row.fill, 0);
  assert.equal(row.level, 'none');
  assert.equal(row.reset, 'seg 08:00');
  assert.equal(row.tooltip, 'Claude pessoal · semana sem leitura · zera seg 08:00');
});

test('o preenchimento da barra não passa de 100', () => {
  assert.equal(bars(body([claude([week({ pct: 130 })])]))[0].fill, 100);
});

test('o tooltip diz a conta, a janela, o reset e a idade da leitura', () => {
  const [row] = bars(body([claude([week()])]));
  assert.equal(row.tooltip, 'Claude trabalho (ativa) · semana 67% · zera seg 08:00 · lido há 3 min');
});

test('conta sem nenhuma janela ainda ocupa uma linha', () => {
  const rows = bars(body([{ id: 'codex', product: 'Codex', label: 'Codex', active: true, windows: [] }]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].account, 'Codex');
  assert.equal(rows[0].pctText, '—');
  assert.equal(rows[0].tooltip, 'Codex · sem leitura');
});

const codex = (windows) => ({ id: 'codex', product: 'Codex', label: 'Codex', active: true, windows });

test('as contas do Claude ficam sob um título com o ícone; o Codex leva o ícone na própria linha', () => {
  const rows = rowsFrom(body([
    claude([{ ...week(), kind: '5h' }, week()]),
    claude([week()], { id: 'pessoal', label: 'pessoal', active: false }),
    codex([{ ...week(), kind: '5h' }, week()]),
  ]), NOW, ICONS);
  assert.deepEqual(rows.map((r) => [r.title ?? r.account, r.icon]), [
    ['Claude', 'claude'],
    ['trabalho', null], ['', null],
    ['pessoal', null],
    ['Codex', 'codex'], ['', null],
  ]);
  assert.equal(rows[0].key, 'title-Claude');
});

test('o título não se repete e reaparece se o grupo for interrompido', () => {
  const pessoal = claude([week()], { id: 'pessoal', label: 'pessoal' });
  const titles = (accounts) => rowsFrom(body(accounts), NOW).filter((r) => r.title).length;
  assert.equal(titles([claude([week()]), pessoal]), 1);
  assert.equal(titles([claude([week()]), codex([week()]), pessoal]), 2);
  assert.equal(titles([codex([week()])]), 0);
});

test('sem os ícones instalados, os produtos aparecem só com o nome', () => {
  const rows = rowsFrom(body([claude([week()]), codex([week()])]), NOW);
  assert.deepEqual(rows.map((r) => r.icon), [null, null, null]);
  assert.deepEqual(rowsFrom(body([claude([week()]), codex([week()])]), NOW, ['codex']).map((r) => r.icon), [null, null, 'codex']);
});

test('produto sem ícone conhecido aparece sem ícone', () => {
  const rows = rowsFrom(body([
    { id: 'g', product: 'Gemini', label: 'Gemini', active: true, windows: [week()] },
    { id: 'x', product: 'Outro', label: 'conta', active: true, windows: [] },
  ]), NOW, ICONS);
  assert.deepEqual(rows.map((r) => [r.title ?? r.account, r.icon]), [['Gemini', null], ['Outro', null], ['conta', null]]);
});

// Hora local, como o mod mostra: a data é montada com os campos locais.
const SIDE = { where: 'pasta side', t: new Date(2026, 10, 24, 18, 48).getTime() };
const MAIN = { where: 'pasta principal', t: new Date(2026, 10, 25, 9, 3).getTime() };
const withHalts = (probeHalts, accounts = [claude([week()]), codex([week()])]) => ({ ...body(accounts), probeHalts });
const halt = (b) => rowsFrom(b, NOW).find((r) => r.warning);

test('sem disjuntor armado, ou com o serviço antigo, não há aviso', () => {
  assert.equal(halt(withHalts([])), undefined);
  assert.equal(halt(body([claude([week()])])), undefined);
  assert.deepEqual(rowsFrom(withHalts([]), NOW), rowsFrom(body([claude([week()]), codex([week()])]), NOW));
});

test('o aviso do disjuntor diz a pasta, desde quando e onde se libera, na cor de aviso', () => {
  const row = halt(withHalts([SIDE]));
  assert.equal(row.warning, 'leitura parada · side');
  assert.equal(row.since, '24/11 18:48');
  assert.equal(row.level, 'warn');
  assert.equal(row.tooltip, 'Leitura do % parada: pasta side desde 24/11 18:48. Libere no dashboard, no botão "retomar leitura do %"');
});

test('com as duas pastas, o aviso é uma linha só, com a data da que parou primeiro', () => {
  const b = withHalts([MAIN, SIDE]);
  assert.equal(rowsFrom(b, NOW).filter((r) => r.warning).length, 1);
  const row = halt(b);
  assert.equal(row.warning, 'leitura parada · principal e side');
  assert.equal(row.since, '24/11 18:48');
  assert.match(row.tooltip, /pasta principal desde 25\/11 09:03 e pasta side desde 24\/11 18:48/);
});

test('o aviso fica logo abaixo do título Claude', () => {
  const rows = rowsFrom(withHalts([SIDE]), NOW);
  assert.deepEqual(rows.map((r) => r.title ?? r.warning ?? r.account), ['Claude', 'leitura parada · side', 'trabalho', 'Codex']);
});

test('sem título Claude, o aviso vem antes das contas', () => {
  const single = claude([week()], { label: 'Claude' });
  assert.deepEqual(rowsFrom(withHalts([SIDE], [single, codex([week()])]), NOW).map((r) => r.warning ?? r.account), [
    'leitura parada · side', 'Claude', 'Codex',
  ]);
});

const PREPARAR = path.join(import.meta.dirname, '..', 'herdr', 'preparar.js');
const preparar = (destino, env) =>
  spawnSync(process.execPath, [PREPARAR, '--destino', destino], { env: { ...process.env, ...env }, encoding: 'utf8' });

test('preparar monta o mod com a URL do serviço e pode rodar de novo', () => {
  const destino = tmpDir();
  for (let i = 0; i < 2; i++) {
    const r = preparar(destino, { HOST: '0.0.0.0', PORT: '4321', BRAND_DIR: '' });
    assert.equal(r.status, 0, r.stderr);
  }
  assert.ok(fs.existsSync(path.join(destino, 'main.js')));
  assert.ok(!fs.existsSync(path.join(destino, 'icones')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, 'mod.json'), 'utf8')).place, 'none');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destino, 'config.json'), 'utf8')), { url: 'http://127.0.0.1:4321', icons: [] });
});

test('preparar copia os ícones de produto que existem no BRAND_DIR', () => {
  const marca = tmpDir();
  fs.writeFileSync(path.join(marca, 'codex.svg'), '<svg/>');
  fs.writeFileSync(path.join(marca, 'icone.svg'), '<svg/>');
  const destino = tmpDir();
  const r = preparar(destino, { PORT: '4321', BRAND_DIR: marca });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(destino, 'icones')), ['codex.svg']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destino, 'config.json'), 'utf8')).icons, ['codex']);
});

test('preparar recusa porta inválida, explicando no stderr', () => {
  const r = preparar(tmpDir(), { PORT: 'abc' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /PORT/);
});
