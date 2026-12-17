// Dados das barras de uso do mod do herdr (GET /api/bars): o % atual de cada conta do Claude e do Codex.
// O Claude vem de duas fontes: a última leitura do banco (probe ou Desktop) e o que as sessões abertas repassam pela
// statusline para <CLAUDE_DIR>/usage-limits/<sessão>.json. Esse JSON não diz a conta, e uma sessão aberta antes de uma
// troca segue reportando a conta antiga. Por isso a leitura vai para a conta cujo reset semanal bate com o dela.
import { probeHalts } from '../public/js/status.js';
import { getMeta } from './db.js';
import { sampleKind, scanWindow } from './metrics.js';
import { dropKind, readDrops, pruneDrops, RESET_TOLERANCE_MS } from './usageDrops.js';
import { parseResetText, weekKey, weekRange, weekStartMs } from './time.js';
import { HALT_KEY, SIDE_HALT_KEY } from './usageProbe.js';

const FIVE_HOURS_MS = 5 * 3_600_000;
const WEEKDAYS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];

export function resetLabel(ms, nowMs, tz) {
  if (ms == null) return null;
  const at = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(tz);
  const today = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(tz).toPlainDate();
  const time = `${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}`;
  return at.toPlainDate().equals(today) ? time : `${WEEKDAYS[at.dayOfWeek - 1]} ${time}`;
}

// As leituras da janela que termina mais tarde, entre as que ainda correm.
function latestWindow(candidates, nowMs) {
  const live = candidates.filter((c) => c.resetMs > nowMs);
  if (live.length === 0) return null;
  const resetMs = Math.max(...live.map((c) => c.resetMs));
  return { resetMs, readings: live.filter((c) => resetMs - c.resetMs <= RESET_TOLERANCE_MS) };
}

// O % atual: o maior entre as leituras que contam desde a última queda do probe (scanWindow). A mais nova nem sempre é
// a que vale, porque uma sessão parada repete um valor antigo. A 'fresh' que não conta não passa do maior, mas no empate
// ela dá a hora mais nova em que o % foi lido.
function current(readings, minDrop) {
  const sorted = readings.toSorted((a, b) => a.readAt - b.readAt);
  const { counted, start } = scanWindow(sorted, minDrop);
  return sorted
    .filter((r, i) => i >= start && (counted[i] || r.kind === 'fresh'))
    .reduce((a, b) => (b.pct > a.pct || (b.pct === a.pct && b.readAt > a.readAt) ? b : a));
}

// O % do arquivo vai arredondado, como no banco e no /usage: uma regravação com 92,4% passaria do 92% gravado.
const dropReading = (w, d, kind) => ({ ...w, pct: Math.round(w.pct), readAt: d.readAt, source: 'statusline', kind });

// history: as leituras da semana da conta no banco. Elas entram quando a janela é a do reset da conta: é nelas que se vê
// a queda do probe e o maior da semana, que a leitura 'stale' da statusline precisa passar.
function weekWindow({ sample, history, drops, vcfg, weekEnd, nowMs, minDrop }) {
  const candidates = drops.filter((d) => d.week).map((d) => dropReading(d.week, d, dropKind(d)));
  if (sample) {
    const parsed = parseResetText(sample.week_reset, sample.t, vcfg.timezone);
    const resetMs = parsed ?? (sample.t >= weekStartMs(nowMs, vcfg) ? weekEnd : null);
    if (resetMs != null) {
      candidates.push({ pct: sample.week_pct, resetMs, readAt: sample.t, source: sample.source, kind: 'server' });
    }
  }
  const window = latestWindow(candidates, nowMs);
  if (!window) return { pct: null, resetMs: weekEnd, readAt: null, source: null };
  if (Math.abs(window.resetMs - weekEnd) > RESET_TOLERANCE_MS) return current(window.readings, minDrop);
  const past = history.map((h) => ({ ...h, resetMs: weekEnd }));
  return { ...current([...past, ...window.readings], minDrop), resetMs: weekEnd };
}

// A janela de 5h só vem no arquivo enquanto corre, então toda leitura dela é 'fresh'.
function sessionWindow({ sample, drops, tz, nowMs, minDrop }) {
  const candidates = drops.filter((d) => d.session).map((d) => dropReading(d.session, d, 'fresh'));
  let withoutReset = null;
  if (sample?.session_pct != null) {
    const resetMs = parseResetText(sample.session_reset, sample.t, tz);
    const reading = { pct: sample.session_pct, resetMs, readAt: sample.t, source: sample.source, kind: 'server' };
    if (resetMs != null) candidates.push(reading);
    else if (nowMs - sample.t < FIVE_HOURS_MS) withoutReset = reading;
  }
  const window = latestWindow(candidates, nowMs);
  return window ? current(window.readings, minDrop) : withoutReset;
}

// Pastas com a leitura do % suspensa pelo disjuntor. Sai da meta a cada pedido, então sobrevive a restart e some na
// liberação. A regra é a do aviso do dashboard; o motivo fica só lá.
function haltedFolders(db) {
  return probeHalts({ probeHalted: getMeta(db, HALT_KEY), probeHaltedSide: getMeta(db, SIDE_HALT_KEY) })
    .map(({ where, t }) => ({ where, t }));
}

// probeOn: a leitura do % está ligada. Desligada, um disjuntor armado de antes não vira aviso.
export function buildBars({ db, ctx, dropDirs, codex, now, probeOn = true }) {
  const tz = ctx.cfg.timezone;
  const show = (kind, w) => ({
    kind,
    pct: w.pct == null ? null : Math.round(w.pct),
    resetMs: w.resetMs,
    resetLabel: resetLabel(w.resetMs, now, tz),
    readAt: w.readAt,
    source: w.source,
  });

  const minDrop = ctx.cfg.pct.minDropToRebase;
  const views = ctx.accounts.map((a) => {
    const vcfg = ctx.viewCfg(a.id);
    const { startMs, endMs } = weekRange(weekKey(now, vcfg), vcfg);
    return { id: a.id, vcfg, weekStart: startMs, weekEnd: endMs, drops: [] };
  });
  for (const dir of dropDirs) pruneDrops(dir, now);
  for (const drop of dropDirs.flatMap((dir) => readDrops(dir))) {
    if (!drop.week) continue;
    const owners = views.filter((v) => Math.abs(v.weekEnd - drop.week.resetMs) <= RESET_TOLERANCE_MS);
    if (owners.length === 1) owners[0].drops.push(drop);
  }

  // A statusline gravada no banco fica de fora: ela já vem dos arquivos, e sem a sessão de 5h esconderia a do probe.
  const latestSample = db.prepare(
    `SELECT source, t, session_pct, week_pct, session_reset, week_reset FROM usage_samples
     WHERE account = ? AND week_pct IS NOT NULL AND source <> 'statusline' ORDER BY t DESC LIMIT 1`,
  );
  // A semana da conta no banco, com a statusline gravada: aqui ela só ajuda a ver o maior da semana.
  const weekHistory = db.prepare(
    `SELECT source, t, week_pct, stale FROM usage_samples
     WHERE account = ? AND week_pct IS NOT NULL AND t >= ? AND t <= ? ORDER BY t`,
  );
  const activeId = ctx.activeView();
  const claude = views.map(({ id, vcfg, weekStart, weekEnd, drops }) => {
    const sample = latestSample.get(id) ?? null;
    const history = weekHistory.all(id, weekStart, now)
      .map((r) => ({ pct: r.week_pct, readAt: r.t, source: r.source, kind: sampleKind(r.source, r.stale) }));
    const session = sessionWindow({ sample, drops, tz, nowMs: now, minDrop });
    const week = weekWindow({ sample, history, drops, vcfg, weekEnd, nowMs: now, minDrop });
    return {
      id,
      product: 'Claude',
      label: ctx.labelOf(id),
      active: id === activeId,
      windows: [...(session ? [show('5h', session)] : []), show('week', week)],
    };
  });
  const codexAccount = {
    id: 'codex',
    product: 'Codex',
    label: 'Codex',
    active: true,
    windows: codex.get().map((w) => show(w.kind, w)),
  };
  return { t: now, accounts: [...claude, codexAccount], probeHalts: probeOn ? haltedFolders(db) : [] };
}
