// Funções puras de tempo. Tudo em ms UTC; o fuso e o reset semanal vêm da config.

const zdtOf = (tsMs, tz) => Temporal.Instant.fromEpochMilliseconds(tsMs).toZonedDateTimeISO(tz);

export function dayKey(tsMs, tz) {
  return zdtOf(tsMs, tz).toPlainDate().toString();
}

export function utcDayKey(tsMs) {
  return dayKey(tsMs, 'UTC');
}

export function monthKey(tsMs, tz) {
  const d = zdtOf(tsMs, tz);
  return `${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}`;
}

const resetAt = (plainDate, cfg) =>
  plainDate.toZonedDateTime({
    timeZone: cfg.timezone,
    plainTime: Temporal.PlainTime.from(cfg.weekReset.time),
  });

// Último instante de reset <= tsMs.
export function weekStartMs(tsMs, cfg) {
  const date = zdtOf(tsMs, cfg.timezone).toPlainDate();
  const back = (date.dayOfWeek - cfg.weekReset.weekday + 7) % 7;
  let cand = resetAt(date.subtract({ days: back }), cfg);
  if (cand.epochMilliseconds > tsMs) cand = resetAt(date.subtract({ days: back + 7 }), cfg);
  return cand.epochMilliseconds;
}

export function weekKey(tsMs, cfg) {
  return dayKey(weekStartMs(tsMs, cfg), cfg.timezone);
}

// weekKey é a data local do dia do reset.
export function weekRange(key, cfg) {
  const d = Temporal.PlainDate.from(key);
  return {
    startMs: resetAt(d, cfg).epochMilliseconds,
    endMs: resetAt(d.add({ days: 7 }), cfg).epochMilliseconds,
  };
}

// A key de uma semana de reset é a data do dia do reset; supõe key já validada como data.
export function isWeekKey(key, cfg) {
  return Temporal.PlainDate.from(key).dayOfWeek === cfg.weekReset.weekday;
}

export function dayRange(key, tz) {
  const d = Temporal.PlainDate.from(key);
  return {
    startMs: d.toZonedDateTime(tz).epochMilliseconds,
    endMs: d.add({ days: 1 }).toZonedDateTime(tz).epochMilliseconds,
  };
}

export function monthRange(key, tz) {
  const d = Temporal.PlainYearMonth.from(key).toPlainDate({ day: 1 });
  return {
    startMs: d.toZonedDateTime(tz).epochMilliseconds,
    endMs: d.add({ months: 1 }).toZonedDateTime(tz).epochMilliseconds,
  };
}

// Ciclo de crédito mensal: { day: 1..28, time: 'HH:MM', timezone }. A chave é o ano-mês da data de início, no fuso.
const cycleAt = (ym, cycle) =>
  ym.toPlainDate({ day: cycle.day }).toZonedDateTime({
    timeZone: cycle.timezone,
    plainTime: Temporal.PlainTime.from(cycle.time),
  });

// Último instante de início de ciclo <= tsMs.
export function cycleStartMs(tsMs, cycle) {
  const ym = zdtOf(tsMs, cycle.timezone).toPlainDate().toPlainYearMonth();
  let cand = cycleAt(ym, cycle);
  if (cand.epochMilliseconds > tsMs) cand = cycleAt(ym.subtract({ months: 1 }), cycle);
  return cand.epochMilliseconds;
}

export function cycleKey(tsMs, cycle) {
  return monthKey(cycleStartMs(tsMs, cycle), cycle.timezone);
}

export function cycleRange(key, cycle) {
  const ym = Temporal.PlainYearMonth.from(key);
  return {
    startMs: cycleAt(ym, cycle).epochMilliseconds,
    endMs: cycleAt(ym.add({ months: 1 }), cycle).epochMilliseconds,
  };
}

export function nextCycleKey(key) {
  return Temporal.PlainYearMonth.from(key).add({ months: 1 }).toString();
}

// credits já normalizados (normalizeCredits): usd do período que contém tsMs, ou null.
export function creditAt(tsMs, credits) {
  const c = (credits ?? []).find((x) => x.fromMs <= tsMs && tsMs < x.toMs);
  return c ? c.usd : null;
}

export function planAt(tsMs, cfg) {
  const p = cfg.plans.find((x) => x.fromMs <= tsMs && tsMs < x.toMs);
  return p ? p.name : null;
}

export function plansInRange(startMs, endMs, cfg) {
  return cfg.plans.filter((p) => p.fromMs < endMs && p.toMs > startMs).map((p) => p.name);
}

export function planChanges(cfg) {
  const out = [];
  for (let i = 1; i < cfg.plans.length; i++) {
    out.push({ t: cfg.plans[i].fromMs, from: cfg.plans[i - 1].name, to: cfg.plans[i].name });
  }
  return out;
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RESET_RE = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2})(?::(\d{2}))?(am|pm)$/;

// Horário de reset do texto do /usage ("Nov 6, 7:20pm", "Nov 9, 8am"), no fuso tz. O texto não traz o ano: vale o
// do refMs (a leitura), e uma data que cairia mais de 30 dias antes dele passa para o ano seguinte.
export function parseResetText(text, refMs, tz) {
  const m = RESET_RE.exec(String(text ?? '').trim());
  if (!m) return null;
  const month = MONTH_ABBR.indexOf(m[1]) + 1;
  if (!month) return null;
  const hour = (Number(m[3]) % 12) + (m[5] === 'pm' ? 12 : 0);
  const at = (year) =>
    Temporal.ZonedDateTime.from({ timeZone: tz, year, month, day: Number(m[2]), hour, minute: Number(m[4] ?? 0) })
      .epochMilliseconds;
  try {
    const year = zdtOf(refMs, tz).year;
    const ms = at(year);
    return ms < refMs - 30 * 86_400_000 ? at(year + 1) : ms;
  } catch {
    return null;
  }
}
