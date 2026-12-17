// Segunda fonte do % semanal, independente do probe: o que as sessões repassam pela statusline (usageDrops.js). Cobre o
// trecho em que o probe está parado, se havia sessão aberta. O arquivo guarda só o último valor, então o que não for
// gravado aqui se perde.
import { dropKind, readDrops, RESET_TOLERANCE_MS } from '../usageDrops.js';
import { sampleKind, scanWindow } from '../metrics.js';
import { weekKey, weekRange } from '../time.js';

// Reset absurdo estouraria o intervalo do Temporal e levaria junto as leituras boas.
const MAX_DATE_MS = Date.UTC(3000, 0, 1);

// A semana que termina no reset citado, na conta dona dele. O arquivo não diz a conta: null se nenhuma bate, ou mais de uma.
function ownerOf(views, resetMs) {
  if (Math.abs(resetMs) > MAX_DATE_MS) return null;
  const owners = views
    .map(({ id, vcfg }) => ({ id, ...weekRange(weekKey(resetMs - 2 * RESET_TOLERANCE_MS, vcfg), vcfg) }))
    .filter((w) => Math.abs(w.endMs - resetMs) <= RESET_TOLERANCE_MS);
  return owners.length === 1 ? owners[0] : null;
}

export function importStatusline(db, ctx, dirs) {
  const views = ctx.accounts.map((a) => ({ id: a.id, vcfg: ctx.viewCfg(a.id) }));
  const minDrop = ctx.cfg.pct.minDropToRebase;
  const weekSoFar = db.prepare(
    `SELECT week_pct AS pct, source, stale FROM usage_samples
      WHERE account = ? AND week_pct IS NOT NULL AND t >= ? AND t <= ? ORDER BY t, source`,
  );
  const taken = db.prepare("SELECT 1 FROM usage_samples WHERE source = 'statusline' AND t = ?");
  const insert = db.prepare(
    "INSERT INTO usage_samples (source, t, week_pct, account, stale) VALUES ('statusline', ?, ?, ?, ?)",
  );
  let samples = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const drops = dirs.flatMap((dir) => readDrops(dir)).filter((d) => d.week).sort((a, b) => a.readAt - b.readAt);
    for (const drop of drops) {
      const { readAt, week } = drop;
      const owner = ownerOf(views, week.resetMs);
      if (!owner || readAt < owner.startMs || readAt >= owner.endMs) continue;
      const reading = { pct: Math.round(week.pct), kind: dropKind(drop) };
      // Entra se conta depois do que a semana teve até ali (scanWindow), e o que entra é um piso válido do % naquela hora.
      // A sessão parada que regrava o % antigo quando a janela de 5h vence fica de fora, mesmo depois de um reset da
      // Anthropic ou de uma troca de plano que zera o %: sem a janela de 5h, a leitura precisa passar do maior da semana
      // inteira, e depois de uma queda não entra mais. Ela vai gravada como stale para a regra valer de novo quando a
      // queda só chegar depois (o Desktop é importado depois da statusline).
      const countsAt = (t) => {
        const before = weekSoFar.all(owner.id, owner.startMs, t)
          .map((r) => ({ pct: r.pct, kind: sampleKind(r.source, r.stale) }));
        return scanWindow([...before, reading], minDrop).counted.at(-1);
      };
      // A chave da tabela é (source, t): leitura de outra conta no mesmo milissegundo vai para o seguinte.
      let t = readAt;
      let counts = countsAt(t);
      while (counts && taken.get(t)) counts = countsAt(++t);
      if (!counts) continue;
      insert.run(t, reading.pct, owner.id, reading.kind === 'stale' ? 1 : null);
      samples++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { samples };
}
