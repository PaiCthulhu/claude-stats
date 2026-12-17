import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { DEFAULT_BRAND } from './brand.js';
import { PROJECT_ROOT } from './config.js';

const REQUIRED = ['PORT', 'CLAUDE_DIR'];

export function loadEnv({ file = path.join(PROJECT_ROOT, '.env'), env = process.env } = {}) {
  let fromFile = {};
  try {
    fromFile = parseEnv(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err; // arquivo inexistente não é erro
  }
  const get = (name) => {
    const v = env[name] ?? fromFile[name];
    return v === undefined || v === '' ? undefined : v;
  };

  for (const name of REQUIRED) {
    if (get(name) === undefined) throw new Error(`Variável obrigatória ausente: ${name}`);
  }
  // A leitura do % roda o claude sozinha, então só liga a pedido (README, "Leitura do % do limite").
  const probe = get('USAGE_PROBE') ?? 'off';
  if (probe !== 'on' && probe !== 'off') throw new Error(`USAGE_PROBE inválida: ${probe} (use on ou off)`);
  if (probe === 'on' && get('CLAUDE_EXE') === undefined) {
    throw new Error('Variável obrigatória ausente: CLAUDE_EXE (USAGE_PROBE=on precisa dela)');
  }
  const port = Number(get('PORT'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT inválida: ${get('PORT')}`);
  }

  // Segunda pasta do Claude Code (a conta fora de uso): CLAUDE_SIDE_DIR, ou a irmã <CLAUDE_DIR>-side se existir.
  // A barra final sai antes: `.claude/-side` seria uma pasta dentro da principal.
  const sideSibling = `${get('CLAUDE_DIR').replace(/[\\/]+$/, '')}-side`;
  const claudeSideDir = get('CLAUDE_SIDE_DIR') ?? (fs.existsSync(sideSibling) ? sideSibling : null);
  // Log do claude-swap: CLAUDE_SWAP_HISTORY, ou o padrão dele se a pasta existir. Sem a pasta, quem não usa o
  // claude-swap não ganha um vigia que só loga erro.
  const swapDir = get('LOCALAPPDATA') ? path.join(get('LOCALAPPDATA'), 'claude-swap') : null;
  const swapHistory = get('CLAUDE_SWAP_HISTORY')
    ?? (swapDir && fs.existsSync(swapDir) ? path.join(swapDir, 'history.jsonl') : null);

  return {
    host: get('HOST') ?? '127.0.0.1',
    port,
    claudeDir: get('CLAUDE_DIR'),
    claudeSideDir,
    claudeExe: get('CLAUDE_EXE') ?? null,
    usageProbe: probe === 'on',
    desktopUsageFile: get('DESKTOP_USAGE_FILE') ?? null,
    // Conta ativa do Claude Code (oauthAccount) e log de trocas do claude-swap.
    claudeJson: get('CLAUDE_JSON') ?? path.join(path.dirname(get('CLAUDE_DIR')), '.claude.json'),
    swapHistory,
    // Qual conta esteve na side e quando: o claude-swap grava ao lado do log de trocas.
    sideHistory: swapHistory ? path.join(path.dirname(swapHistory), 'side-history.jsonl') : null,
    // Limites do Codex: sem CODEX_EXE, as barras usam só os logs de sessão de CODEX_HOME.
    codexExe: get('CODEX_EXE') ?? null,
    codexHome: get('CODEX_HOME') ?? path.join(os.homedir(), '.codex'),
    // Marca desta instalação (brand.js). BRAND_DIR relativo é resolvido contra a raiz do projeto.
    brandName: get('BRAND_NAME') ?? DEFAULT_BRAND,
    brandDir: get('BRAND_DIR') ? path.resolve(PROJECT_ROOT, get('BRAND_DIR')) : null,
    dbPath: path.resolve(PROJECT_ROOT, get('DB_PATH') ?? path.join('data', 'claude-stats.db')),
  };
}
