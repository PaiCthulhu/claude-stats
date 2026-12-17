import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getMeta, setMeta, deleteMeta } from './db.js';

// Disjuntor: o probe suspenso não roda até a liberação manual (POST /api/probe/resume), nem depois de um restart.
// Um por pasta do Claude: a saída estranha de uma não para a leitura da outra.
export const HALT_KEY = 'probeHalted';
export const SIDE_HALT_KEY = 'probeHaltedSide';

// ANTI-OBJETIVO: se este argv chegar alterado ao claude, ele vira mensagem para o modelo e gasta cota.
// Por isso: argv exato, spawn sem shell, nenhum retry em laço.
// Congelado, e o spawn recebe uma cópia: nada no processo consegue alterar o argv que chega ao claude.
// --no-session-persistence: sem ele cada leitura gravaria um transcript em projects/, que a importação contaria.
export const USAGE_ARGS = Object.freeze(['-p', '/usage', '--output-format', 'text', '--no-session-persistence']);

const RE_SESSION = /Current session:\s*(\d+)% used/;
const RE_WEEK = /Current week \(all models\):\s*(\d+)% used/;
const RE_FABLE = /Current week \(Fable\):\s*(\d+)% used/;
const RE_RESET = /resets (.+?) \(/;

// O /usage local às vezes sai sem as linhas de limite (visto em 24/11/2026): o cabeçalho e, logo em seguida, a seção de
// contribuição. Os dois textos são do próprio CLI, então não é o modelo respondendo. Casa só esse começo
// exato: texto antes dele, no meio ou faltando continua armando o disjuntor.
const RE_NO_LIMITS = /^You are currently using your subscription to power your Claude Code usage\r?\n\s*What's contributing to your usage\?\r?\nApproximate · sessions on this machine only · shares overlap\r?\n/;

export const isUsageWithoutLimits = (text) => RE_NO_LIMITS.test(text);

function pctAndReset(text, re) {
  const m = re.exec(text);
  if (!m) return { pct: null, reset: null };
  const line = text.slice(text.lastIndexOf('\n', m.index) + 1).split('\n', 1)[0];
  const r = RE_RESET.exec(line);
  return { pct: Number(m[1]), reset: r ? r[1] : null };
}

export function parseUsage(text) {
  const week = pctAndReset(text, RE_WEEK);
  if (week.pct === null) return null;
  const session = pctAndReset(text, RE_SESSION);
  const fable = pctAndReset(text, RE_FABLE);
  return {
    sessionPct: session.pct,
    weekPct: week.pct,
    weekFablePct: fable.pct,
    sessionReset: session.reset,
    weekReset: week.reset,
  };
}

export function probeEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) continue;
    out[k] = v;
  }
  return out;
}

// Pasta de trabalho do probe: sem hooks, conectores, memória nem plugins do usuário.
export function ensureProbeDir(dir, claudeDir) {
  let userPlugins = {};
  try {
    const user = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
    userPlugins = user?.enabledPlugins ?? {};
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const enabledPlugins = {};
  for (const name of Object.keys(userPlugins)) enabledPlugins[name] = false;
  const settings = {
    disableAllHooks: true,
    disableClaudeAiConnectors: true,
    autoMemoryEnabled: false,
    enabledPlugins,
  };
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(settings, null, 2));
}

export function runProbe({ exe, cwd, timeoutMs, env, spawnFn = spawn }) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let proc;
    try {
      proc = spawnFn(exe, [...USAGE_ARGS], {
        cwd,
        env: probeEnv(env),
        shell: false,
        windowsHide: true,
        // Com stdin em pipe aberto o claude -p espera 3 s ("no stdin data received"); 'ignore' entrega EOF na hora.
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      done({ ok: false, error: `falha ao iniciar: ${err.message}` });
      return;
    }

    const out = [];
    const errChunks = [];
    proc.stdout.on('data', (c) => out.push(c));
    proc.stderr.on('data', (c) => errChunks.push(c));
    proc.on('error', (err) => done({ ok: false, error: `falha no processo: ${err.code ?? ''} ${err.message}`.trim() }));
    proc.on('close', (code) => {
      if (code === 0) {
        done({ ok: true, text: Buffer.concat(out).toString('utf8') });
      } else {
        const stderr = Buffer.concat(errChunks).toString('utf8').slice(0, 300);
        done({ ok: false, error: `código ${code}: ${stderr}` });
      }
    });

    timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // processo já morreu
      }
      done({ ok: false, error: `estourou o tempo limite de ${timeoutMs} ms` });
    }, timeoutMs);
  });
}

// Chave de identidade de uma leitura de conta (readActiveAccount): null se ilegível ou deslogado.
const accountKey = (w) => (w && !w.error ? (w.accountUuid ?? w.email ?? null) : null);

// readAccount() lê a conta ativa (só arquivo); accountIdFor(who) a converte no id da visão. Os dois são opcionais.
// source: origem gravada na amostra ('probe-side' na side, que nunca segue a linha do tempo da conta ativa).
// errorKey: chave da meta onde o erro desta leitura é gravado e limpo (a da side usa a sua, para não sujar a da principal).
// haltKey: chave do disjuntor desta leitura, também separada por pasta.
export async function probeOnce(
  db,
  { exe, cwd, claudeDir, timeoutMs, env, spawnFn, now = Date.now, readAccount, accountIdFor, errorKey = 'lastProbeError', haltKey = HALT_KEY, source = 'probe' },
) {
  const fail = (error) => {
    setMeta(db, errorKey, { t: now(), error });
    return { ok: false, error };
  };
  // Segunda trava, além da dos jobs: suspenso, nada é executado.
  if (getMeta(db, haltKey) !== null) return { ok: false, error: 'leitura do % suspensa pelo disjuntor', halted: true };
  try {
    ensureProbeDir(cwd, claudeDir);
  } catch (err) {
    return fail(`pasta do probe: ${err.message}`);
  }
  const before = readAccount?.();
  const res = await runProbe({ exe, cwd, timeoutMs, env, spawnFn });
  // A conta trocou durante a leitura: não dá para saber de qual conta é o %. Descarta, sem disjuntor e sem erro.
  if (readAccount && accountKey(before) !== accountKey(readAccount())) {
    return { ok: false, discarded: true, error: 'conta trocou durante a leitura' };
  }
  // Código ≠ 0, timeout e erro de spawn seguem o ciclo normal: não suspendem.
  if (!res.ok) return fail(res.error);
  const sample = parseUsage(res.text);
  // Saída local reconhecida, só sem os limites: erro comum, a próxima leitura vem no ciclo normal.
  if (!sample && isUsageWithoutLimits(res.text)) return fail('o /usage veio sem as linhas de limite');
  if (!sample) {
    // Código 0 com saída fora do padrão: pode ser o CLI tratando /usage como prompt, o que gasta cota a cada
    // leitura. Suspende até alguém conferir e liberar.
    const reason = `saída não reconhecida com código 0: ${res.text.slice(0, 200)}`;
    setMeta(db, haltKey, { t: now(), reason });
    return { ...fail(reason), halted: true };
  }

  const t = now();
  const account = accountKey(before) ? (accountIdFor?.(before) ?? null) : null;
  db.prepare(
    `INSERT OR REPLACE INTO usage_samples
       (source, t, session_pct, week_pct, week_fable_pct, extra, session_reset, week_reset, raw, account)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
  ).run(source, t, sample.sessionPct, sample.weekPct, sample.weekFablePct, sample.sessionReset, sample.weekReset, res.text, account);
  if (getMeta(db, errorKey) !== null) deleteMeta(db, errorKey);
  return { ok: true, sample, account, t };
}
