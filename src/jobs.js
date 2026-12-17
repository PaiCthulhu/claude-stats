import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from './config.js';
import { getMeta, setMeta, deleteMeta } from './db.js';
import { importTranscripts } from './ingest/transcripts.js';
import { backfillAuth } from './ingest/authBackfill.js';
import { backfillOrg } from './ingest/orgBackfill.js';
import { importStatsCache } from './ingest/statsCache.js';
import { importDesktopUsage } from './ingest/desktopUsage.js';
import { importStatusline } from './ingest/statuslineLimits.js';
import { probeOnce, HALT_KEY, SIDE_HALT_KEY } from './usageProbe.js';
import { syncAccounts, readActiveAccount, weekResetWarning } from './accountSync.js';
import { accountIdFor } from './accounts.js';
import { attribute } from './attribution.js';
import { readSide } from './sideSessions.js';
import { watchSwapLog } from './swapWatch.js';
import { dropDirsOf } from './usageDrops.js';

const DEFAULT_IMPORTERS = {
  transcripts: importTranscripts,
  authBackfill: backfillAuth,
  orgBackfill: backfillOrg,
  statsCache: importStatsCache,
  desktop: importDesktopUsage,
  accounts: syncAccounts,
  attribution: attribute,
  statusline: importStatusline,
};

// refreshToken da pasta, só em memória (nunca guardado, logado nem devolvido); null se ausente, vazio ou ilegível.
// Sem login na side o claude -p /usage sairia fora do padrão e ligaria o disjuntor dela.
function readRefreshToken(dir) {
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8'));
    const token = creds?.claudeAiOauth?.refreshToken;
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

// Ambiente do probe principal, sem CLAUDE_CONFIG_DIR. O serviço herda essa variável quando é reiniciado de dentro de
// uma sessão do Claude Code numa outra pasta (`pm2 restart --update-env`), e com ela o probe leria a conta dessa pasta
// e a gravaria como a do .claude.json principal. CLAUDECODE e CLAUDE_CODE_* o probeEnv do usageProbe já tira.
function mainProbeEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'CLAUDE_CONFIG_DIR'));
}

const SAME_ACCOUNT_WARNING ='conta da side: mesma conta da principal, leitura pulada';

const msg = (err) => (err instanceof Error ? err.message : String(err));

// ctx (context.js) é opcional: sem ele, nada de contas (o comportamento de antes das contas).
export function createJobs({ db, cfg, ctx = null, env, importers = {}, probe = probeOnce, watchSwap = watchSwapLog, logError = console.error }) {
  const imp = { ...DEFAULT_IMPORTERS, ...importers };
  const projectsDir = path.join(env.claudeDir, 'projects');
  const probeDir = path.join(PROJECT_ROOT, 'data', 'probe');
  // USAGE_PROBE=on. Sem o sim explícito, nada aqui inicia o claude.
  const probeOn = env.usageProbe === true;

  let importing = false;
  let probing = false;
  let current = null;
  let progress = null;
  let lastImportAt = null;
  let lastImportError = null; // só o dos transcripts, a fonte principal
  let importErrors = { accounts: null, statusline: null, transcripts: null, statsCache: null, desktop: null };
  let lastImportResult = null;
  let lastProbeAt = null;
  let lastProbeError = null;
  let syncWarnings = [];
  let attrWarnings = [];
  let probeWarning = null;
  let sideWarning = null;
  let timers = [];
  let swapWatcher = null;
  // Troca que chegou com a importação ou a leitura em curso: roda de novo uma vez, quando a corrente termina.
  let importAgain = false;
  let probeAgain = false;

  // Um try por fonte: contas, stats-cache e Desktop são opcionais e não podem esconder os transcripts.
  async function step(label, fn) {
    try {
      await fn();
      return null;
    } catch (err) {
      const m = msg(err);
      logError(`[stats] importação (${label}) falhou: ${m}`);
      return m;
    }
  }

  async function doImport() {
    try {
      const errors = {
        // Antes dos transcripts: as respostas novas deste ciclo já são atribuídas com a troca registrada.
        accounts: ctx
          ? await step('contas', () => {
            const r = imp.accounts({
              historyFile: ctx.historyFile,
              swapLogFile: env.swapHistory ?? null,
              claudeJsonPath: env.claudeJson,
              accounts: ctx.accounts,
            });
            syncWarnings = r?.warnings ?? [];
            ctx.reload();
          })
          : null,
        // Antes dos transcripts, que podem demorar: os arquivos guardam só o último valor e as barras apagam os velhos.
        statusline: ctx ? await step('statusline', () => imp.statusline(db, ctx, dropDirsOf(env))) : null,
        transcripts: await step('transcripts', async () => {
          const result = await imp.transcripts(db, cfg, {
            projectsDir,
            onProgress: (p) => {
              progress = p;
            },
          });
          lastImportResult = result ?? null;
          lastImportAt = Date.now();
          if (getMeta(db, 'firstImportDone') !== true) setMeta(db, 'firstImportDone', true);
        }),
      };
      // Correções únicas do banco antigo, depois das respostas novas; o erro só vai para o log e a próxima importação tenta de novo.
      await step('correção da autenticação', () => imp.authBackfill(db, { projectsDir }));
      await step('correção da org', () => imp.orgBackfill(db, { projectsDir }));
      errors.statsCache = await step('stats-cache', () => imp.statsCache(db, path.join(env.claudeDir, 'stats-cache.json')));
      errors.desktop = await step('Desktop', () => imp.desktop(db, env.desktopUsageFile ?? null));
      if (ctx) {
        const attrError = await step('atribuição', () => {
          const side = readSide({ sideDir: env.claudeSideDir, historyFile: env.sideHistory, accounts: ctx.accounts });
          const r = imp.attribution(db, ctx, side);
          attrWarnings = r?.unknownOrgSamples ? [`leituras do Desktop de org desconhecido (${r.unknownOrgSamples})`] : [];
        });
        if (attrError) errors.accounts ??= attrError;
      }
      importErrors = errors;
      lastImportError = errors.transcripts;
    } finally {
      importing = false;
      progress = null;
      if (importAgain) {
        importAgain = false;
        runImport();
      }
    }
  }

  function runImport() {
    if (importing) return 'busy';
    importing = true;
    progress = null;
    current = doImport();
    return 'started';
  }

  // Lido da meta a cada vez: o estado sobrevive ao restart e só a liberação manual o limpa.
  const probeHalted = () => getMeta(db, HALT_KEY);
  const sideHalted = () => getMeta(db, SIDE_HALT_KEY);
  // Nenhuma pasta para ler: a principal suspensa e a side suspensa ou inexistente.
  const allHalted = () => probeHalted() !== null && (!(env.claudeSideDir && ctx) || sideHalted() !== null);

  // Probe da conta da side: mesmo argv, só muda a pasta do Claude (CLAUDE_CONFIG_DIR) e a chave de erro.
  // Deslogada, ilegível ou fora do accounts.json: nem inicia o processo.
  async function runSideProbe() {
    const side = env.claudeSideDir;
    if (!side || !ctx || sideHalted() !== null) return;
    const sideJson = path.join(side, '.claude.json');
    const who = readActiveAccount(sideJson);
    const sideToken = readRefreshToken(side);
    if (!sideToken) {
      sideWarning = null;
      return;
    }
    // Mesma chave ou mesma conta nas duas pastas (um /login manual na side faz isso): o probe poderia renovar o token,
    // e como o refreshToken rotaciona, mataria a cópia da principal. A chave vem antes de tudo, mesmo com a identidade
    // da side ausente ou fora do accounts.json.
    if (sideToken === readRefreshToken(env.claudeDir)) {
      sideWarning = SAME_ACCOUNT_WARNING;
      return;
    }
    if (!who || who.error) {
      sideWarning = null;
      return;
    }
    // Identidade: accountUuid ?? e-mail. O id derivado (conta-<parte local do e-mail>) colidiria entre domínios.
    const main = env.claudeJson ? readActiveAccount(env.claudeJson) : null;
    const identity = (w) => (w && !w.error ? (w.accountUuid ?? w.email ?? null) : null);
    if (identity(main) && identity(main) === identity(who)) {
      sideWarning = SAME_ACCOUNT_WARNING;
      return;
    }
    const id = accountIdFor(ctx.accounts, who);
    if (!ctx.accounts.some((a) => a.id === id)) {
      sideWarning = null;
      return;
    }
    try {
      const res = await probe(db, {
        exe: env.claudeExe,
        cwd: probeDir,
        claudeDir: side,
        timeoutMs: cfg.probe.timeoutMs,
        env: { ...process.env, CLAUDE_CONFIG_DIR: side },
        readAccount: () => readActiveAccount(sideJson),
        accountIdFor: (w) => accountIdFor(ctx.accounts, w),
        errorKey: 'lastSideProbeError',
        haltKey: SIDE_HALT_KEY,
        source: 'probe-side',
      });
      // Descartada (a conta da side trocou no meio) não é erro: a próxima vem no ciclo normal.
      const error = res?.ok || res?.discarded ? null : (res?.error ?? 'falha desconhecida');
      sideWarning = error ? `conta da side: ${error}` : null;
      if (res?.halted) logError(`[stats] leitura do % da side suspensa: ${error}`);
    } catch (err) {
      sideWarning = `conta da side: ${msg(err)}`;
      logError(`[stats] probe da side falhou: ${msg(err)}`);
    }
  }

  async function runProbe() {
    if (!probeOn || probing || allHalted()) return;
    probing = true;
    try {
      if (probeHalted() === null) await runMainProbe();
      await runSideProbe();
    } finally {
      probing = false;
      if (probeAgain) {
        probeAgain = false;
        requestProbe(); // o disjuntor continua mandando
      }
    }
  }

  async function runMainProbe() {
    try {
      try {
        const res = await probe(db, {
          exe: env.claudeExe,
          cwd: probeDir,
          claudeDir: env.claudeDir,
          timeoutMs: cfg.probe.timeoutMs,
          env: mainProbeEnv(),
          ...(ctx && env.claudeJson
            ? { readAccount: () => readActiveAccount(env.claudeJson), accountIdFor: (w) => accountIdFor(ctx.accounts, w) }
            : {}),
        });
        // Leitura descartada (a conta trocou no meio) não é erro: a próxima vem no ciclo normal.
        lastProbeError = res?.ok || res?.discarded ? null : (res?.error ?? 'falha desconhecida');
        if (res?.halted) logError(`[stats] leitura do % suspensa: ${lastProbeError}`);
        if (ctx && res?.ok && res.account) {
          probeWarning = weekResetWarning(ctx.viewCfg(res.account), res.sample?.weekReset, res.t ?? Date.now());
        }
      } catch (err) {
        lastProbeError = msg(err);
        logError(`[stats] probe falhou: ${lastProbeError}`);
      }
    } finally {
      lastProbeAt = Date.now();
    }
  }

  // Leitura do % pedida pelo botão "atualizar agora".
  function requestProbe() {
    if (!probeOn) return 'off';
    if (probing) return 'busy';
    if (allHalted()) return 'halted';
    runProbe();
    return 'started';
  }

  // Mesma rotina do POST /api/refresh, mais a regra de rodar de novo uma vez se já havia uma em curso.
  function refreshAfterSwap() {
    if (runImport() === 'busy') importAgain = true;
    if (requestProbe() === 'busy') probeAgain = true;
  }

  function status() {
    return {
      importing,
      firstImportDone: getMeta(db, 'firstImportDone') === true,
      progress,
      lastImportAt,
      lastImportError,
      importErrors,
      lastImportResult,
      lastProbeAt,
      lastProbeError,
      probeOn,
      // Desligada, um disjuntor armado de antes não é aviso para ninguém; ele volta a valer se a leitura for ligada.
      probeHalted: probeOn ? probeHalted() : null,
      probeHaltedSide: probeOn ? sideHalted() : null,
      probing,
      activeView: ctx ? ctx.activeView() : null,
      accountWarnings: [...syncWarnings, ...attrWarnings, ...(probeWarning ? [probeWarning] : []), ...(sideWarning ? [sideWarning] : [])],
    };
  }

  // Liberação manual dos disjuntores das duas pastas. A próxima leitura acontece no ciclo normal.
  function resumeProbe() {
    deleteMeta(db, HALT_KEY);
    deleteMeta(db, SIDE_HALT_KEY);
  }

  function start() {
    runImport();
    runProbe();
    timers.push(setInterval(runImport, cfg.intervals.importMinutes * 60_000));
    if (probeOn) timers.push(setInterval(runProbe, cfg.intervals.probeMinutes * 60_000));
    if (env.swapHistory && !swapWatcher) {
      swapWatcher = watchSwap({ file: env.swapHistory, onChange: refreshAfterSwap, logError });
    }
  }

  function stop() {
    for (const t of timers) clearInterval(t);
    timers = [];
    swapWatcher?.close();
    swapWatcher = null;
  }

  // Espera a importação em curso terminar (usado nos testes).
  const idle = async () => {
    let c;
    do {
      c = current;
      await c;
    } while (c !== current); // uma importação repetida por troca troca o `current`
  };

  return { status, runImport, runProbe, requestProbe, resumeProbe, refreshAfterSwap, start, stop, idle };
}
