// Parte testável do mod: transforma a resposta de GET /api/bars nas linhas que o main.js desenha. Sem import do herdr.

const KIND_SHORT = { '5h': '5h', week: 'sem' };
const KIND_LONG = { '5h': '5h', week: 'semana' };

const levelOf = (pct) => (pct == null ? 'none' : pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok');

function ago(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `há ${hours} h` : `há ${Math.floor(hours / 24)} d`;
}

function tooltip(name, w, now) {
  const parts = [name, `${KIND_LONG[w.kind]} ${w.pct == null ? 'sem leitura' : `${w.pct}%`}`];
  if (w.resetLabel) parts.push(`zera ${w.resetLabel}`);
  if (w.readAt != null) parts.push(`lido ${ago(now - w.readAt)}`);
  return parts.join(' · ');
}

const p2 = (n) => String(n).padStart(2, '0');

function when(ms) {
  const d = new Date(ms);
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

// Aviso do disjuntor: uma linha só, com todas as pastas paradas e a data da que parou primeiro. A data de cada uma fica
// no tooltip.
function haltRow(halts) {
  const folders = halts.map((h) => h.where.replace(/^pasta /, '')).join(' e ');
  return {
    key: 'probe-halt',
    warning: `leitura parada · ${folders}`,
    since: when(Math.min(...halts.map((h) => h.t))),
    level: 'warn',
    tooltip: `Leitura do % parada: ${halts.map((h) => `${h.where} desde ${when(h.t)}`).join(' e ')}. `
      + 'Libere no dashboard, no botão "retomar leitura do %"',
  };
}

// Ícone de cada produto, um arquivo em icones/ (sem a extensão). O mod não traz nenhum: o herdr/preparar.js copia os que
// existirem no BRAND_DIR e o main.js passa a lista deles. Produto sem ícone aparece só com o nome.
const ICONS = { Claude: 'claude', Codex: 'codex' };

// Três formas de linha. A de título ({ key, title, icon }) abre o grupo de um produto com mais de uma conta (Claude):
// toda conta cujo rótulo difere do nome do produto fica sob um título com esse nome. A conta cujo rótulo é o próprio
// produto (Codex) não tem título e leva o ícone na primeira linha. As linhas de barra têm `icon: null` fora desse caso.
// A de aviso ({ key, warning, since, level, tooltip }) só existe com a leitura do % suspensa, logo abaixo do título
// Claude, ou no topo quando ele não existe. Serviço antigo responde sem probeHalts.
export function rowsFrom(body, now, icons = []) {
  const iconOf = (product) => (icons.includes(ICONS[product]) ? ICONS[product] : null);
  const rows = [];
  let group = null;
  for (const acc of body.accounts) {
    const grouped = acc.product !== acc.label;
    if (grouped && group !== acc.product) {
      rows.push({ key: `title-${acc.product}`, title: acc.product, icon: iconOf(acc.product) });
    }
    group = grouped ? acc.product : null;
    const icon = grouped ? null : iconOf(acc.product);
    const full = grouped ? `${acc.product} ${acc.label}` : acc.label;
    const name = acc.product === 'Claude' && acc.active ? `${full} (ativa)` : full;
    if (acc.windows.length === 0) {
      rows.push({
        key: `${acc.id}-none`, account: acc.label, icon, active: acc.active, kind: '', pctText: '—', fill: 0,
        level: 'none', reset: '', tooltip: `${name} · sem leitura`,
      });
      continue;
    }
    acc.windows.forEach((w, i) => {
      rows.push({
        key: `${acc.id}-${w.kind}`,
        account: i === 0 ? acc.label : '',
        icon: i === 0 ? icon : null,
        active: acc.active,
        kind: KIND_SHORT[w.kind],
        pctText: w.pct == null ? '—' : `${w.pct}%`,
        fill: w.pct == null ? 0 : Math.max(0, Math.min(100, w.pct)),
        level: levelOf(w.pct),
        reset: w.resetLabel ?? '',
        tooltip: tooltip(name, w, now),
      });
    });
  }
  const halts = body.probeHalts ?? [];
  if (halts.length > 0) rows.splice(rows.findIndex((r) => r.key === 'title-Claude') + 1, 0, haltRow(halts));
  return rows;
}
