import test from 'node:test';
import assert from 'node:assert/strict';
import { firstImportSettled, statusErrors, probeHalts } from '../public/js/status.js';

test('overlay da primeira importação sai quando ela termina bem ou falha', () => {
  assert.equal(firstImportSettled({ importing: true, firstImportDone: false, lastImportError: null }), false);
  assert.equal(firstImportSettled({ importing: false, firstImportDone: false, lastImportError: null }), false);
  assert.equal(firstImportSettled({ importing: false, firstImportDone: true, lastImportError: null }), true);
  assert.equal(firstImportSettled({ importing: false, firstImportDone: false, lastImportError: 'sem acesso' }), true);
  // Falha antiga com uma nova tentativa em curso: espera a tentativa terminar.
  assert.equal(firstImportSettled({ importing: true, firstImportDone: false, lastImportError: 'sem acesso' }), false);
});

test('erros das fontes opcionais aparecem na barra de status', () => {
  const s = {
    lastImportError: null,
    importErrors: { transcripts: null, statsCache: 'cache ruim', desktop: 'versão 3' },
    lastProbeError: 'código 1',
  };
  assert.deepEqual(statusErrors(s), [
    { text: 'erro no stats-cache', title: 'cache ruim' },
    { text: 'erro no histórico do Desktop', title: 'versão 3' },
    { text: 'erro ao ler o %', title: 'código 1' },
  ]);
  assert.deepEqual(statusErrors({ lastImportError: 'quebrou' }), [{ text: 'erro na importação', title: 'quebrou' }]);
  assert.deepEqual(statusErrors({}), []);
});

test('erro na importação da statusline aparece na barra', () => {
  assert.deepEqual(statusErrors({ importErrors: { statusline: 'sem acesso' } }), [
    { text: 'erro nas leituras da statusline', title: 'sem acesso' },
  ]);
});

test('probeHalts: uma entrada por disjuntor armado, com a pasta dele', () => {
  const main = { t: 1, reason: 'm' };
  const side = { t: 2, reason: 's' };
  assert.deepEqual(probeHalts({ probeHalted: null, probeHaltedSide: null }), []);
  assert.deepEqual(probeHalts({}), []);
  assert.deepEqual(probeHalts({ probeHalted: main, probeHaltedSide: side }), [
    { where: 'pasta principal', t: 1, reason: 'm' },
    { where: 'pasta side', t: 2, reason: 's' },
  ]);
  assert.deepEqual(probeHalts({ probeHalted: null, probeHaltedSide: side }), [{ where: 'pasta side', t: 2, reason: 's' }]);
});

test('statusErrors: avisos de conta e erro ao ler as contas', () => {
  const out = statusErrors({ accountWarnings: ['conta nova sem plano em accounts.json: z@example.com'], importErrors: { accounts: 'quebrou' } });
  assert.deepEqual(out, [
    { text: 'erro ao ler as contas', title: 'quebrou' },
    { text: 'aviso de conta', title: 'conta nova sem plano em accounts.json: z@example.com' },
  ]);
});
