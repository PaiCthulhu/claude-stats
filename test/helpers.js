import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createContext } from '../src/context.js';
import { appendHistory } from '../src/accountHistory.js';
import { loadAccounts, loadApiAccount } from '../src/accounts.js';

// Processo falso para o spawn do probe: emite stdout/stderr e depois 'close' com o código (ou nunca fecha).
export function fakeSpawn({ stdout = '', stderr = '', code = 0, never = false, error = null } = {}) {
  const calls = [];
  const fn = (exe, argv, opts) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = 0;
    proc.kill = () => {
      proc.killed++;
    };
    calls.push({ exe, argv, opts, proc });
    setImmediate(() => {
      if (error) return proc.emit('error', error);
      if (stdout) proc.stdout.emit('data', Buffer.from(stdout, 'utf8'));
      if (stderr) proc.stderr.emit('data', Buffer.from(stderr, 'utf8'));
      if (!never) proc.emit('close', code);
    });
    return proc;
  };
  fn.calls = calls;
  return fn;
}

export function tmpDir(prefix = 'claude-stats-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Cópia congelada do config.json: planos, reset e fuso do config real são da conta de quem instala.
export const FIXTURE_CONFIG = path.join(import.meta.dirname, 'fixtures', 'config.json');

// Duas contas de exemplo: a (5x → 20x → Ultra, segunda 08:00) e b (Pro, quarta 03:00).
export const FIXTURE_ACCOUNTS = path.join(import.meta.dirname, 'fixtures', 'accounts.json');

// As duas contas acima mais uma conta api (ciclo no dia 18, US$ 200 de crédito desde 18/10/2026).
export const FIXTURE_ACCOUNTS_API = path.join(import.meta.dirname, 'fixtures', 'accounts-api.json');

// Config dos testes com os números de ajuste fixos, para os testes não mudarem a cada calibração.
export function testCfg() {
  const cfg = loadConfig(FIXTURE_CONFIG);
  cfg.cacheReadWeight = 0.1;
  cfg.pct.estimate = { minRise: 5, minWindows: 2 };
  return cfg;
}

export function assistantLine({ id, model = 'claude-opus-5-5', ts = '2026-10-27T12:00:00.000Z', sessionId = 's1', usage, requestRef }) {
  return JSON.stringify({
    type: 'assistant',
    timestamp: ts,
    sessionId,
    uuid: `u-${id}`,
    ...(requestRef !== undefined ? { requestRef } : {}),
    message: { id, model, usage },
  });
}

export function apiRequestLine({ sessionId, oauth, id = 'r1' }) {
  const betas = ['claude-code-20250219', ...(oauth ? ['oauth-2025-04-20'] : []), 'interleaved-thinking-2025-05-14'];
  return JSON.stringify({ type: 'api-request', sessionId, id, params: { model: 'claude-opus-5-5', betas } });
}

// A linha que diz a organização da credencial em uso, no começo do arquivo e a cada troca de conta.
export function credentialOrgLine({ org, sessionId = 's1', ts = '2026-10-27T12:00:00.000Z' }) {
  return JSON.stringify({ type: 'attachment', sessionId, timestamp: ts, attachment: { type: 'credential_org', organizationUuid: org } });
}

// Contexto de visões com as contas da fixture e a linha do tempo dada (lista de entradas do account-history.jsonl).
export function testCtx({ history = [], cfg = testCfg(), accountsFile = FIXTURE_ACCOUNTS } = {}) {
  const historyFile = path.join(tmpDir('claude-stats-ctx-'), 'account-history.jsonl');
  for (const e of history) appendHistory(historyFile, e);
  return { historyFile, ctx: createContext({ cfg, accounts: loadAccounts(accountsFile), api: loadApiAccount(accountsFile), historyFile }) };
}
