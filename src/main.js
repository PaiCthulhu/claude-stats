import path from 'node:path';
import { loadEnv } from './env.js';
import { loadConfig, PROJECT_ROOT } from './config.js';
import { openDb, ensureBuckets, deleteMeta } from './db.js';
import { loadAccounts, loadApiAccount } from './accounts.js';
import { createContext } from './context.js';
import { attribute } from './attribution.js';
import { readSide } from './sideSessions.js';
import { createJobs } from './jobs.js';
import { createServer } from './server.js';
import { createCodexSource } from './codexLimits.js';
import { buildBars } from './usageBars.js';
import { dropDirsOf } from './usageDrops.js';

const env = loadEnv();
const cfg = loadConfig(); // carregado uma vez: o cache do % em aggregate.js depende da identidade do objeto
const accountsFile = path.join(PROJECT_ROOT, 'accounts.json');
const accounts = loadAccounts(accountsFile);
const api = loadApiAccount(accountsFile);
const db = openDb(env.dbPath);
// Semanas recalculadas com o reset global: a atribuição refaz as de cada conta.
if (ensureBuckets(db, cfg)) deleteMeta(db, 'attrKey');
// A linha do tempo de contas fica ao lado do banco, mas fora dele: apagar o banco para reimportar não a perde.
const ctx = createContext({ cfg, accounts, api, historyFile: path.join(path.dirname(env.dbPath), 'account-history.jsonl') });
attribute(db, ctx, readSide({ sideDir: env.claudeSideDir, historyFile: env.sideHistory, accounts: ctx.accounts }));

const jobs = createJobs({ db, cfg, ctx, env });
const codex = createCodexSource({ exe: env.codexExe, home: env.codexHome });
const dropDirs = dropDirsOf(env);
const bars = () => buildBars({ db, ctx, dropDirs, codex, now: Date.now(), probeOn: env.usageProbe });
const brand = { name: env.brandName, dir: env.brandDir };
const server = createServer({ db, cfg, ctx, jobs, bars, brand, publicDir: path.join(PROJECT_ROOT, 'public') });

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`porta ${env.port} já está em uso — outra instância do ${env.brandName} rodando?`);
    process.exit(1);
  }
  throw err;
});

server.listen(env.port, env.host, () => {
  console.log(`${env.brandName} ouvindo em http://${env.host}:${env.port}`);
  jobs.start(); // só depois do listen, para a tela já abrir mostrando "importando"
});

// Nenhum erro de job derruba o processo.
process.on('unhandledRejection', (err) => console.error('[stats] rejeição não tratada:', err));
