// Limites do Codex. A fonte é o `codex app-server` (account/rateLimits/read), que responde sem chamar modelo. Como ele é
// experimental, o rate_limits gravado nos logs de sessão (<CODEX_HOME>/sessions) fica de reserva.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KIND_BY_MINUTES = { 300: '5h', 10080: 'week' };
const LOG_TAIL_BYTES = 512 * 1024;
const LOG_MAX_FILES = 5;
const DEFAULT_TTL_MS = 5 * 60_000;
const APP_SERVER_TIMEOUT_MS = 10_000;

// O app-server usa camelCase e os logs, snake_case. Janela que já zerou não é leitura atual.
export function normalizeCodexLimits(raw, readAt, source, nowMs) {
  const out = [];
  for (const w of [raw?.primary, raw?.secondary]) {
    if (!w) continue;
    const kind = KIND_BY_MINUTES[w.windowDurationMins ?? w.window_minutes];
    const pct = w.usedPercent ?? w.used_percent;
    const resetSeconds = w.resetsAt ?? w.resets_at;
    if (!kind || !Number.isFinite(pct) || !Number.isFinite(resetSeconds)) continue;
    const resetMs = resetSeconds * 1000;
    if (resetMs > nowMs) out.push({ kind, pct, resetMs, readAt, source });
  }
  return out;
}

// Devolve só o bloco de limites: o resto da resposta traz o id da conta, que não sai daqui.
export function readCodexAppServer({ exe, spawnFn = spawn, timeoutMs = APP_SERVER_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    let proc = null;
    let timer = null;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        proc?.kill();
      } catch {
        // processo já morreu
      }
      fn(value);
    };
    const fail = (message) => finish(reject, new Error(`codex app-server: ${message}`));

    try {
      proc = spawnFn(exe, ['app-server'], { cwd: os.tmpdir(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      fail(err.message);
      return;
    }
    const send = (message) => proc.stdin.write(`${JSON.stringify(message)}\n`);

    let buffer = '';
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id === 1) {
          send({ method: 'initialized' });
          send({ method: 'account/rateLimits/read', id: 2 });
        } else if (message.id === 2) {
          if (message.error) fail(message.error.message ?? 'erro sem mensagem');
          else finish(resolve, message.result?.rateLimitsByLimitId?.codex ?? message.result?.rateLimits ?? null);
        }
      }
    });
    proc.stderr.on('data', () => {});
    proc.stdin.on?.('error', (err) => fail(err.message));
    proc.on('error', (err) => fail(err.message));
    proc.on('close', (code) => fail(`encerrou antes de responder (código ${code})`));
    timer = setTimeout(() => fail(`estourou o prazo de ${timeoutMs} ms`), timeoutMs);

    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'usage-reader', title: 'usage-reader', version: '0.0.0' } } });
  });
}

const namesDescending = (dir) => {
  try {
    return fs.readdirSync(dir).sort().reverse();
  } catch {
    return [];
  }
};

// Os arquivos mais recentes de sessions/AAAA/MM/DD, do mais novo para o mais velho.
function recentRollouts(home) {
  const root = path.join(home, 'sessions');
  const files = [];
  for (const year of namesDescending(root)) {
    for (const month of namesDescending(path.join(root, year))) {
      for (const day of namesDescending(path.join(root, year, month))) {
        const dir = path.join(root, year, month, day);
        for (const name of namesDescending(dir)) {
          if (!name.endsWith('.jsonl')) continue;
          const file = path.join(dir, name);
          try {
            files.push({ file, mtimeMs: Math.trunc(fs.statSync(file).mtimeMs) });
          } catch {
            // arquivo sumiu entre a listagem e o stat
          }
        }
        if (files.length >= LOG_MAX_FILES) return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, LOG_MAX_FILES);
      }
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function lastLimitsIn(file) {
  const fd = fs.openSync(file, 'r');
  let text;
  try {
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    text = buffer.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"rate_limits"')) continue;
    try {
      const limits = JSON.parse(lines[i])?.payload?.rate_limits;
      if (limits && (limits.limit_id == null || limits.limit_id === 'codex')) return limits;
    } catch {
      // primeira linha cortada pela leitura do fim do arquivo, ou linha em escrita
    }
  }
  return null;
}

export function readCodexLogs(home, nowMs) {
  for (const { file, mtimeMs } of recentRollouts(home)) {
    try {
      const limits = lastLimitsIn(file);
      if (limits) return normalizeCodexLimits(limits, mtimeMs, 'logs', nowMs);
    } catch {
      // arquivo ilegível: tenta o anterior
    }
  }
  return [];
}

// Lê uma vez ao subir e depois sob demanda, em segundo plano e no máximo uma vez por ttl: com o herdr fechado, o
// serviço não fica chamando o Codex.
export function createCodexSource({
  exe,
  home,
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now,
  read = () => readCodexAppServer({ exe }),
}) {
  let last = null;
  let lastTryAt = -Infinity;
  let busy = false;

  function refresh() {
    busy = true;
    lastTryAt = now();
    Promise.resolve()
      .then(read)
      .then(
        (raw) => {
          last = raw ? { raw, t: now() } : null;
        },
        () => {
          last = null;
        },
      )
      .finally(() => {
        busy = false;
      });
  }

  // Sem isto, a primeira resposta depois de um restart sairia dos logs, que podem estar horas atrás.
  if (exe) refresh();

  return {
    get() {
      if (exe && !busy && now() - lastTryAt >= ttlMs) refresh();
      const fromServer = last ? normalizeCodexLimits(last.raw, last.t, 'app-server', now()) : [];
      return fromServer.length ? fromServer : readCodexLogs(home, now());
    },
  };
}
