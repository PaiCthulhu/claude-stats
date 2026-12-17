import fs from 'node:fs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDb, getMeta, setMeta } from '../src/db.js';
import { createJobs } from '../src/jobs.js';
import { probeOnce, USAGE_ARGS } from '../src/usageProbe.js';
import { sideAccountAt } from '../src/sideSessions.js';
import { tmpDir, testCfg, fakeSpawn, testCtx } from './helpers.js';

const dirs = [];
afterEach(() => {
  for (const { db, dir } of dirs.splice(0)) {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(overrides = {}) {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 't.db'));
  const calls = { transcripts: 0, statsCache: 0, desktop: 0 };
  const importers = {
    transcripts: async (_db, _cfg, opts) => {
      calls.transcripts++;
      opts.onProgress?.({ filesDone: 1, filesTotal: 2, bytesDone: 5, bytesTotal: 10 });
      await delay(50);
      return { filesTotal: 2, filesRead: 2, bytesRead: 10, responses: 3, malformed: 0, errors: 0, errorSamples: [] };
    },
    authBackfill: () => {}, // as correções de verdade exigem projectsDir real; têm teste próprio
    orgBackfill: () => {},
    statsCache: () => void calls.statsCache++,
    desktop: () => void calls.desktop++,
    ...overrides.importers,
  };
  overrides.seed?.(db);
  // spawnFn: o probe de verdade (probeOnce) com o processo falso, numa pasta temporária.
  const probe = overrides.probe
    ?? (overrides.spawnFn
      ? (pdb, opts) => probeOnce(pdb, { ...opts, cwd: path.join(dir, 'probe'), spawnFn: overrides.spawnFn, now: overrides.now })
      : async () => ({ ok: true }));
  const env = {
    claudeDir: path.join(dir, 'claude'),
    claudeExe: 'x',
    usageProbe: overrides.usageProbe ?? true,
    desktopUsageFile: null,
    // overrides.side: a segunda pasta (e o .claude.json da principal) ficam dentro da pasta temporária.
    ...(overrides.side
      ? {
        claudeSideDir: path.join(dir, 'side'),
        claudeJson: path.join(dir, 'main.claude.json'),
        sideHistory: path.join(dir, 'side-history.jsonl'),
      }
      : {}),
    // overrides.swapHistory: o log do claude-swap, dentro da pasta temporária.
    ...(overrides.swapHistory ? { swapHistory: path.join(dir, 'swap', 'history.jsonl') } : {}),
  };
  const logs = [];
  const jobs = createJobs({ db, cfg: testCfg(), env, importers, probe, logError: (m) => logs.push(m), ...overrides.jobs });
  dirs.push({ db, dir });
  return { db, dir, jobs, calls, logs };
}

test('runImport é single-flight e roda as três etapas', async () => {
  const { db, jobs, calls } = setup();
  assert.equal(jobs.runImport(), 'started');
  assert.equal(jobs.runImport(), 'busy');
  assert.equal(jobs.status().importing, true);
  await jobs.idle();
  assert.equal(jobs.status().importing, false);
  assert.deepEqual(calls, { transcripts: 1, statsCache: 1, desktop: 1 });
  assert.equal(jobs.status().firstImportDone, true);
  assert.equal(getMeta(db, 'firstImportDone'), true);
  assert.equal(jobs.status().lastImportError, null);
  assert.equal(jobs.status().lastImportResult.responses, 3);
});

test('sem USAGE_PROBE, nada chama o claude: nem o ciclo, nem o botão, nem a troca de conta', async () => {
  let calls = 0;
  const { db, jobs } = setup({ usageProbe: false, probe: async () => void calls++ });
  setMeta(db, 'probeHalted', { t: 5, reason: 'de antes' });
  jobs.start();
  await jobs.runProbe();
  assert.equal(jobs.requestProbe(), 'off');
  jobs.refreshAfterSwap();
  await jobs.idle();
  jobs.stop();
  assert.equal(calls, 0);
  const s = jobs.status();
  assert.deepEqual([s.probeOn, s.probeHalted, s.lastProbeAt, s.lastProbeError], [false, null, null, null]);
  assert.equal(getMeta(db, 'probeHalted').t, 5);
});

test('Desktop que lança não esconde a importação principal', async () => {
  const { db, jobs, calls, logs } = setup({
    importers: {
      desktop: () => {
        throw new Error('histórico do Desktop inválido');
      },
    },
  });
  jobs.runImport();
  await jobs.idle();
  const s = jobs.status();
  assert.equal(s.firstImportDone, true);
  assert.equal(getMeta(db, 'firstImportDone'), true);
  assert.equal(s.lastImportError, null);
  assert.ok(s.lastImportAt);
  assert.deepEqual(s.importErrors, { accounts: null, statusline: null, transcripts: null, statsCache: null, desktop: 'histórico do Desktop inválido' });
  assert.equal(calls.statsCache, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Desktop.*inválido/);
});

test('erro nos transcripts não impede o stats-cache nem o Desktop', async () => {
  const { jobs, calls } = setup({
    importers: {
      transcripts: async () => {
        throw new Error('quebrou');
      },
      statsCache: () => {
        throw new Error('cache ruim');
      },
    },
  });
  jobs.runImport();
  await jobs.idle();
  const s = jobs.status();
  assert.equal(s.firstImportDone, false);
  assert.equal(s.lastImportAt, null);
  assert.equal(s.lastImportError, 'quebrou');
  assert.deepEqual(s.importErrors, { accounts: null, statusline: null, transcripts: 'quebrou', statsCache: 'cache ruim', desktop: null });
  assert.equal(calls.desktop, 1);
});

test('erro no importador vira lastImportError e o próximo runImport funciona', async () => {
  let fail = true;
  const { jobs } = setup({
    importers: {
      transcripts: async () => {
        if (fail) throw new Error('quebrou');
        return { errors: 2 };
      },
    },
  });
  assert.equal(jobs.runImport(), 'started');
  await jobs.idle();
  assert.equal(jobs.status().lastImportError, 'quebrou');
  assert.equal(jobs.status().firstImportDone, false);
  fail = false;
  assert.equal(jobs.runImport(), 'started');
  await jobs.idle();
  assert.equal(jobs.status().lastImportError, null);
  assert.equal(jobs.status().firstImportDone, true); // errors > 0 não é falha
});

test('runProbe captura rejeição em lastProbeError', async () => {
  const { jobs } = setup({
    probe: async () => {
      throw new Error('disco cheio');
    },
  });
  await jobs.runProbe();
  assert.match(jobs.status().lastProbeError, /disco cheio/);
  assert.ok(jobs.status().lastProbeAt);
});

test('start roda import e probe no boot; stop limpa os timers', async () => {
  let probes = 0;
  const { jobs, calls } = setup({
    probe: async () => {
      probes++;
      return { ok: true };
    },
  });
  jobs.start();
  await jobs.idle();
  await delay(10);
  assert.equal(calls.transcripts, 1);
  assert.equal(probes, 1);
  jobs.stop();
});

test('disjuntor: código 0 com saída não reconhecida suspende e o próximo runProbe não chama o spawn', async () => {
  const spawnFn = fakeSpawn({ stdout: 'resposta do modelo' });
  const { db, jobs } = setup({ spawnFn });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.ok(getMeta(db, 'probeHalted'));
  assert.match(jobs.status().probeHalted.reason, /não reconhecida/);
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
});

test('disjuntor: código 1 não suspende', async () => {
  const spawnFn = fakeSpawn({ code: 1, stderr: 'rede' });
  const { jobs } = setup({ spawnFn });
  await jobs.runProbe();
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 2);
  assert.equal(jobs.status().probeHalted, null);
});

test('disjuntor: com probeHalted na meta ao criar os jobs, o probe não roda nem no boot', async () => {
  let probes = 0;
  const { jobs } = setup({
    seed: (db) => setMeta(db, 'probeHalted', { t: 1, reason: 'antes do restart' }),
    probe: async () => {
      probes++;
      return { ok: true };
    },
  });
  jobs.start();
  await jobs.idle();
  await jobs.runProbe();
  jobs.stop();
  assert.equal(probes, 0);
  assert.deepEqual(jobs.status().probeHalted, { t: 1, reason: 'antes do restart' });
});

test('disjuntor: resumeProbe limpa a meta e o próximo runProbe chama o spawn', async () => {
  const spawnFn = fakeSpawn({ stdout: 'Current week (all models): 12% used · resets Nov 2, 7:59am (UTC)' });
  const { db, jobs } = setup({ spawnFn, seed: (sdb) => setMeta(sdb, 'probeHalted', { t: 1, reason: 'x' }) });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 0);
  jobs.resumeProbe();
  assert.equal(getMeta(db, 'probeHalted'), null);
  assert.equal(jobs.status().probeHalted, null);
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.equal(jobs.status().lastProbeError, null);
});

test('ciclo com contas: contas → transcripts → correção da auth → correção da org → stats-cache → Desktop → atribuição, e avisos no status', async () => {
  const order = [];
  const ctx = { reload: () => order.push('reload'), activeView: () => 'b' };
  const { jobs } = setup({
    importers: {
      accounts: () => (order.push('contas'), { added: 0, activeId: 'b', warnings: ['aviso x'] }),
      transcripts: async () => (order.push('transcripts'), {}),
      authBackfill: () => order.push('authBackfill'),
      orgBackfill: () => order.push('orgBackfill'),
      statsCache: () => order.push('statsCache'),
      desktop: () => order.push('desktop'),
      attribution: () => (order.push('atribuição'), { unknownOrgSamples: 2 }),
    },
    jobs: { ctx },
  });
  jobs.runImport();
  await jobs.idle();
  assert.deepEqual(order, ['contas', 'reload', 'transcripts', 'authBackfill', 'orgBackfill', 'statsCache', 'desktop', 'atribuição']);
  const s = jobs.status();
  assert.equal(s.activeView, 'b');
  assert.equal(s.accountWarnings[0], 'aviso x');
  assert.match(s.accountWarnings[1], /org desconhecido \(2\)/);
});

test('a importação lê as janelas da side e as passa para a atribuição', async () => {
  const recebido = [];
  const { ctx } = testCtx();
  const { jobs, dir } = setup({
    side: true,
    importers: {
      accounts: () => ({ warnings: [] }),
      attribution: (_db, _ctx, side) => (recebido.push(side), { unknownOrgSamples: 0 }),
    },
    jobs: { ctx },
  });
  jobs.runImport();
  await jobs.idle();
  assert.equal(recebido[0], null, 'sem a pasta de sessões, a atribuição segue sem side');
  fs.mkdirSync(path.join(dir, 'side', 'side-sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'side', 'side-sessions', 's1.json'), JSON.stringify({ windows: [{ from: 1000, to: 2000 }] }));
  fs.writeFileSync(path.join(dir, 'side-history.jsonl'), `${JSON.stringify({ t: 500, from: null, to: 'b@example.com', loggedOut: false })}\n`);
  jobs.runImport();
  await jobs.idle();
  assert.deepEqual(recebido[1].windows.get('s1'), [{ from: 1000, to: 2000 }]);
  assert.equal(sideAccountAt(recebido[1], 's1', 1500), 'b');
});

test('erro no passo de contas não bloqueia os transcripts', async () => {
  const { jobs, calls } = setup({
    importers: { accounts: () => { throw new Error('contas quebrou'); }, attribution: () => ({ unknownOrgSamples: 0 }) },
    jobs: { ctx: { reload() {}, activeView: () => null } },
  });
  jobs.runImport();
  await jobs.idle();
  assert.equal(calls.transcripts, 1);
  assert.match(jobs.status().importErrors.accounts, /contas quebrou/);
  assert.equal(jobs.status().lastImportError, null);
});

test('requestProbe: started, e busy enquanto a leitura roda', async () => {
  let release;
  const { jobs } = setup({ probe: () => new Promise((r) => { release = r; }) });
  assert.equal(jobs.requestProbe(), 'started');
  assert.equal(jobs.requestProbe(), 'busy');
  release({ ok: true });
});

test('status expõe probing enquanto a leitura do % roda', async () => {
  let release;
  const { jobs } = setup({ probe: () => new Promise((r) => { release = r; }) });
  jobs.requestProbe();
  assert.equal(jobs.status().probing, true);
  release({ ok: true });
  await delay(10);
  assert.equal(jobs.status().probing, false);
});

// --- Probe da side ---

const USAGE_OK = [
  'Current session: 5% used - resets Oct 27, 1:19pm (America/Sao_Paulo)',
  'Current week (all models): 12% used - resets Nov 2, 7:59am (America/Sao_Paulo)',
  'Current week (Fable): 0% used - resets Nov 2, 8am (America/Sao_Paulo)',
  '',
].join('\n');
const SAIDA_ESTRANHA = 'Claro! Aqui esta o seu uso';

const claudeJson = (email) => JSON.stringify({ oauthAccount: { emailAddress: email, accountUuid: `uuid-${email}` } });
const sideWarnings = (jobs) => jobs.status().accountWarnings.filter((w) => /side/.test(w));

// Principal logada na conta a; a side, por padrão, na conta b com login completo (credenciais fictícias).
function sideSetup({ spawnFn, sideJson = claudeJson('b@example.com'), creds = { claudeAiOauth: { refreshToken: 'token-ficticio' } } }) {
  let t = 1000;
  const { ctx } = testCtx();
  const r = setup({ side: true, spawnFn, now: () => ++t, jobs: { ctx } });
  const side = path.join(r.dir, 'side');
  fs.mkdirSync(side, { recursive: true });
  fs.writeFileSync(path.join(r.dir, 'main.claude.json'), claudeJson('a@example.com'));
  if (sideJson !== null) fs.writeFileSync(path.join(side, '.claude.json'), sideJson);
  if (creds !== null) fs.writeFileSync(path.join(side, '.credentials.json'), typeof creds === 'string' ? creds : JSON.stringify(creds));
  return { ...r, side };
}

// Processo falso que responde com a opção da vez: opts(n) recebe o número da chamada (0 = principal).
const spawnSequence = (opts) => {
  const calls = [];
  const fn = (...args) => {
    const f = fakeSpawn(opts(calls.length));
    calls.push(f);
    return f(...args);
  };
  fn.calls = calls;
  return fn;
};

test('probe da side roda depois do da principal, com CLAUDE_CONFIG_DIR na side', async () => {
  const spawnFn = fakeSpawn({ stdout: USAGE_OK });
  const { db, jobs, side } = sideSetup({ spawnFn });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 2);
  assert.notEqual(spawnFn.calls[0].opts.env.CLAUDE_CONFIG_DIR, side);
  assert.equal(spawnFn.calls[1].opts.env.CLAUDE_CONFIG_DIR, side);
  assert.deepEqual(spawnFn.calls[0].argv, USAGE_ARGS);
  assert.deepEqual(spawnFn.calls[1].argv, USAGE_ARGS);
  const accounts = db.prepare('SELECT account FROM usage_samples ORDER BY t').all().map((r) => r.account);
  assert.deepEqual(accounts, ['a', 'b']);
  const sources = db.prepare('SELECT source FROM usage_samples ORDER BY t').all().map((r) => r.source);
  assert.deepEqual(sources, ['probe', 'probe-side']);
  assert.deepEqual(sideWarnings(jobs), []);
});

test('CLAUDE_CONFIG_DIR herdado pelo serviço não chega ao probe principal; o da side continua com a pasta dela', async () => {
  // Como depois de um `pm2 restart --update-env` rodado de uma sessão na pasta side.
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = 'pasta-herdada-da-sessao';
  try {
    const spawnFn = fakeSpawn({ stdout: USAGE_OK });
    const { jobs, side } = sideSetup({ spawnFn });
    await jobs.runProbe();
    assert.equal(spawnFn.calls.length, 2);
    assert.equal('CLAUDE_CONFIG_DIR' in spawnFn.calls[0].opts.env, false);
    assert.equal(spawnFn.calls[1].opts.env.CLAUDE_CONFIG_DIR, side);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('side deslogada não inicia processo', async () => {
  const casos = {
    'sem .claude.json': { sideJson: null },
    'sem oauthAccount': { sideJson: '{}' },
    '.claude.json ilegível': { sideJson: '{quebrado' },
    'sem .credentials.json, mesmo com identidade': { creds: null },
    '.credentials.json ilegível': { creds: '{quebrado' },
    'sem claudeAiOauth': { creds: {} },
    'refreshToken ausente': { creds: { claudeAiOauth: { accessToken: 'x' } } },
    'refreshToken vazio': { creds: { claudeAiOauth: { refreshToken: '' } } },
    'refreshToken que não é texto': { creds: { claudeAiOauth: { refreshToken: 42 } } },
  };
  for (const [nome, opts] of Object.entries(casos)) {
    const spawnFn = fakeSpawn({ stdout: USAGE_OK });
    const { jobs, db } = sideSetup({ spawnFn, ...opts });
    await jobs.runProbe();
    assert.equal(spawnFn.calls.length, 1, nome);
    assert.equal(jobs.status().lastProbeError, null, nome);
    assert.equal(jobs.status().probeHalted, null, nome);
    assert.deepEqual(sideWarnings(jobs), [], nome);
    assert.equal(getMeta(db, 'lastSideProbeError'), null, nome);
  }
});

test('conta da side fora do accounts.json não inicia processo', async () => {
  const spawnFn = fakeSpawn({ stdout: USAGE_OK });
  const { jobs } = sideSetup({ spawnFn, sideJson: claudeJson('desconhecida@example.com') });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.equal(jobs.status().lastProbeError, null);
});

test('falha na side vira aviso e não suja o erro da principal', async () => {
  const spawnFn = spawnSequence((n) => (n === 0 ? { stdout: USAGE_OK } : { code: 1, stderr: 'falhou na side' }));
  const { db, jobs } = sideSetup({ spawnFn });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 2);
  const s = jobs.status();
  assert.equal(s.lastProbeError, null);
  assert.ok(s.accountWarnings.some((w) => w.startsWith('conta da side: ') && /falhou na side/.test(w)));
  assert.match(getMeta(db, 'lastSideProbeError').error, /falhou na side/);
  assert.equal(getMeta(db, 'lastProbeError'), null);
});

test('aviso da side some quando a leitura seguinte dá certo', async () => {
  let sideFalha = true;
  const spawnFn = spawnSequence((n) => (n % 2 === 1 && sideFalha ? { code: 1, stderr: 'falhou' } : { stdout: USAGE_OK }));
  const { db, jobs } = sideSetup({ spawnFn });
  await jobs.runProbe();
  assert.equal(sideWarnings(jobs).length, 1);
  sideFalha = false;
  await jobs.runProbe();
  assert.deepEqual(sideWarnings(jobs), []);
  assert.equal(getMeta(db, 'lastSideProbeError'), null);
});

test('saída não reconhecida na side suspende só a side; a principal segue lendo', async () => {
  const spawnFn = spawnSequence((n) => (n === 1 ? { stdout: SAIDA_ESTRANHA } : { stdout: USAGE_OK }));
  const { db, jobs, side } = sideSetup({ spawnFn });
  await jobs.runProbe();
  const s = jobs.status();
  assert.equal(s.probeHalted, null);
  assert.match(s.probeHaltedSide.reason, /não reconhecida/);
  assert.equal(s.lastProbeError, null);
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 3);
  assert.notEqual(spawnFn.calls[2].calls[0].opts.env.CLAUDE_CONFIG_DIR, side);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM usage_samples WHERE source = 'probe'").get().n, 2);
});

test('saída não reconhecida na principal suspende só a principal; a side segue lendo', async () => {
  const spawnFn = spawnSequence((n) => (n === 0 ? { stdout: SAIDA_ESTRANHA } : { stdout: USAGE_OK }));
  const { db, jobs, side } = sideSetup({ spawnFn });
  await jobs.runProbe();
  assert.match(jobs.status().probeHalted.reason, /não reconhecida/);
  assert.equal(jobs.status().probeHaltedSide, null);
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 3);
  assert.equal(spawnFn.calls[2].calls[0].opts.env.CLAUDE_CONFIG_DIR, side);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM usage_samples WHERE source = 'probe-side'").get().n, 2);
});

test('as duas pastas suspensas: cada uma gastou uma leitura, e nada mais roda até a liberação, que solta as duas', async () => {
  let estranha = true;
  const spawnFn = spawnSequence(() => ({ stdout: estranha ? SAIDA_ESTRANHA : USAGE_OK }));
  const { jobs } = sideSetup({ spawnFn });
  await jobs.runProbe();
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 2);
  assert.equal(jobs.requestProbe(), 'halted');
  estranha = false;
  jobs.resumeProbe();
  assert.equal(jobs.status().probeHalted, null);
  assert.equal(jobs.status().probeHaltedSide, null);
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 4);
});

test('principal suspensa não abre a porta para a side deslogada, de conta desconhecida ou com a conta ou a chave da principal', async () => {
  const casos = {
    'deslogada': { creds: null },
    'conta fora do accounts.json': { sideJson: claudeJson('desconhecida@example.com') },
    'mesma conta': { sideJson: claudeJson('a@example.com') },
    'mesma chave': { mainCreds: { claudeAiOauth: { refreshToken: 'token-ficticio' } } },
  };
  for (const [nome, { mainCreds, ...opts }] of Object.entries(casos)) {
    const spawnFn = fakeSpawn({ stdout: USAGE_OK });
    const { db, jobs, dir } = sideSetup({ spawnFn, ...opts });
    if (mainCreds) {
      fs.mkdirSync(path.join(dir, 'claude'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'claude', '.credentials.json'), JSON.stringify(mainCreds));
    }
    setMeta(db, 'probeHalted', { t: 1, reason: 'x' });
    await jobs.runProbe();
    assert.equal(spawnFn.calls.length, 0, nome);
  }
});

test('lastProbeAt não avança quando só a side leu: ele é a hora da leitura da principal', async () => {
  const spawnFn = fakeSpawn({ stdout: USAGE_OK });
  const { db, jobs } = sideSetup({ spawnFn });
  setMeta(db, 'probeHalted', { t: 1, reason: 'x' });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.equal(jobs.status().lastProbeAt, null);
});

test('a importação grava as leituras da statusline das duas pastas', async () => {
  const { db, jobs, dir, side } = sideSetup({ spawnFn: fakeSpawn({ stdout: USAGE_OK }) });
  // Conta a: reset segunda 30/11 08:00 (SP); conta b: quarta 02/12 03:00.
  const write = (folder, pct, reset) => {
    fs.mkdirSync(path.join(folder, 'usage-limits'), { recursive: true });
    const file = path.join(folder, 'usage-limits', 's.json');
    fs.writeFileSync(file, JSON.stringify({ rate_limits: { seven_day: { used_percentage: pct, resets_at: Date.parse(reset) / 1000 } } }));
    const at = new Date('2026-11-27T12:00:00Z');
    fs.utimesSync(file, at, at);
  };
  write(path.join(dir, 'claude'), 9, '2026-11-30T11:00:00Z');
  write(side, 21, '2026-12-02T06:00:00Z');
  jobs.runImport();
  await jobs.idle();
  const rows = db.prepare("SELECT account, week_pct AS pct FROM usage_samples WHERE source = 'statusline' ORDER BY account").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ account: 'a', pct: 9 }, { account: 'b', pct: 21 }]);
  assert.equal(jobs.status().importErrors.statusline, null);
});

test('erro na statusline não impede os transcripts', async () => {
  const { ctx } = testCtx();
  const { jobs, calls } = setup({
    jobs: { ctx },
    importers: { accounts: () => ({ warnings: [] }), attribution: () => ({}), statusline: () => { throw new Error('statusline quebrou'); } },
  });
  jobs.runImport();
  await jobs.idle();
  assert.equal(calls.transcripts, 1);
  assert.equal(jobs.status().importErrors.statusline, 'statusline quebrou');
  assert.equal(jobs.status().lastImportError, null);
});

test('conta da side trocou durante a leitura: amostra descartada, sem aviso nem erro', async () => {
  let sideJsonPath;
  const spawnFn = spawnSequence((n) => {
    if (n === 1) fs.writeFileSync(sideJsonPath, claudeJson('a@example.com'));
    return { stdout: USAGE_OK };
  });
  const { db, jobs, side } = sideSetup({ spawnFn });
  sideJsonPath = path.join(side, '.claude.json');
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_samples').get().n, 1);
  assert.deepEqual(sideWarnings(jobs), []);
  assert.equal(jobs.status().probeHalted, null);
});

test('side na mesma conta da principal não inicia processo e avisa', async () => {
  const spawnFn = fakeSpawn({ stdout: USAGE_OK });
  const { jobs } = sideSetup({ spawnFn, sideJson: claudeJson('a@example.com') });
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.equal(jobs.status().lastProbeError, null);
  assert.deepEqual(sideWarnings(jobs), ['conta da side: mesma conta da principal, leitura pulada']);
});

test('side com a mesma chave da principal (identidade diferente) não inicia processo e avisa', async () => {
  const spawnFn = fakeSpawn({ stdout: USAGE_OK });
  const { jobs, dir } = sideSetup({ spawnFn });
  const mainDir = path.join(dir, 'claude');
  fs.mkdirSync(mainDir, { recursive: true });
  fs.writeFileSync(path.join(mainDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'token-ficticio' } }));
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.equal(jobs.status().lastProbeError, null);
  assert.deepEqual(sideWarnings(jobs), ['conta da side: mesma conta da principal, leitura pulada']);
});

test('mesma chave da principal com a identidade da side fora do accounts.json ou ausente: pula e avisa', async () => {
  const casos = {
    'identidade da side fora do accounts.json': { sideJson: claudeJson('desconhecida@example.com') },
    'mesma conta fora do accounts.json, com a mesma chave': { sideJson: claudeJson('desconhecida@example.com'), mainEmail: 'desconhecida@example.com' },
    'side sem .claude.json': { sideJson: null },
  };
  for (const [nome, { mainEmail, ...opts }] of Object.entries(casos)) {
    const spawnFn = fakeSpawn({ stdout: USAGE_OK });
    const { jobs, dir } = sideSetup({ spawnFn, ...opts });
    if (mainEmail) fs.writeFileSync(path.join(dir, 'main.claude.json'), claudeJson(mainEmail));
    fs.mkdirSync(path.join(dir, 'claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'token-ficticio' } }));
    await jobs.runProbe();
    assert.equal(spawnFn.calls.length, 1, nome);
    assert.deepEqual(sideWarnings(jobs), ['conta da side: mesma conta da principal, leitura pulada'], nome);
    assert.equal(jobs.status().lastProbeError, null, nome);
  }
});

test('mesma conta fora do accounts.json, chaves diferentes: pula e avisa pela identidade; domínios diferentes não colidem', async () => {
  const spawnFn = fakeSpawn({ stdout: USAGE_OK });
  const { jobs, dir } = sideSetup({ spawnFn, sideJson: claudeJson('x@um.example.com') });
  fs.writeFileSync(path.join(dir, 'main.claude.json'), claudeJson('x@um.example.com'));
  await jobs.runProbe();
  assert.equal(spawnFn.calls.length, 1);
  assert.deepEqual(sideWarnings(jobs), ['conta da side: mesma conta da principal, leitura pulada']);
  // Mesma parte local em outro domínio, ambas fora do accounts.json: contas diferentes, nada a pular por identidade.
  const spawn2 = fakeSpawn({ stdout: USAGE_OK });
  const r2 = sideSetup({ spawnFn: spawn2, sideJson: claudeJson('x@outro.example.com') });
  fs.writeFileSync(path.join(r2.dir, 'main.claude.json'), claudeJson('x@um.example.com'));
  await r2.jobs.runProbe();
  assert.deepEqual(sideWarnings(r2.jobs), []);
});

// Vigia falso: guarda o onChange e conta o close.
function fakeWatchSwap() {
  const w = { opts: null, closed: 0 };
  w.watchSwap = (opts) => {
    w.opts = opts;
    return { close: () => void w.closed++ };
  };
  return w;
}

function swapSetup({ probeDelay = 0, ...extra } = {}) {
  const w = fakeWatchSwap();
  let probes = 0;
  const probe = async () => {
    probes++;
    if (probeDelay) await delay(probeDelay);
    return { ok: true };
  };
  const r = setup({ swapHistory: true, probe, jobs: { watchSwap: w.watchSwap }, ...extra });
  return { ...r, w, probes: () => probes };
}

test('troca dispara importação e leitura', async () => {
  const { jobs, calls, w, probes } = swapSetup();
  jobs.start();
  try {
    await jobs.idle();
    await delay(10);
    assert.equal(calls.transcripts, 1);
    assert.equal(probes(), 1);
    w.opts.onChange();
    await jobs.idle();
    await delay(10);
    assert.equal(calls.transcripts, 2);
    assert.equal(probes(), 2);
  } finally {
    jobs.stop();
  }
});

test('troca durante a importação roda de novo depois, uma vez só', async () => {
  const { jobs, calls } = swapSetup();
  assert.equal(jobs.runImport(), 'started');
  jobs.refreshAfterSwap();
  jobs.refreshAfterSwap();
  await jobs.idle();
  await delay(10);
  assert.equal(calls.transcripts, 2);
});

test('troca durante a leitura roda de novo depois, uma vez só', async () => {
  const { jobs, probes } = swapSetup({ probeDelay: 30 });
  jobs.runProbe();
  jobs.refreshAfterSwap();
  jobs.refreshAfterSwap();
  await delay(200);
  assert.equal(probes(), 2);
});

test('troca com o disjuntor ligado não lê o %', async () => {
  const { jobs, calls, probes } = swapSetup({ seed: (db) => setMeta(db, 'probeHalted', { t: 1, reason: 'teste' }) });
  jobs.refreshAfterSwap();
  await jobs.idle();
  await delay(10);
  assert.equal(calls.transcripts, 1);
  assert.equal(probes(), 0);
});

test('sem swapHistory não há vigia', async () => {
  const w = fakeWatchSwap();
  const { jobs } = setup({ jobs: { watchSwap: w.watchSwap } });
  jobs.start();
  try {
    await jobs.idle();
    assert.equal(w.opts, null);
  } finally {
    jobs.stop();
  }
});

test('stop fecha o vigia', async () => {
  const { jobs, w } = swapSetup();
  jobs.start();
  try {
    assert.ok(w.opts);
    assert.equal(w.opts.file.endsWith('history.jsonl'), true);
  } finally {
    jobs.stop();
  }
  assert.equal(w.closed, 1);
  await jobs.idle();
});
