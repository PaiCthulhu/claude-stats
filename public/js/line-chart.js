// Gráfico de linhas em SVG (string). ESM puro, sem DOM. Todo texto vindo dos dados é escapado.
import { formatTokens } from './format.js';

const M = { l: 62, r: 50, t: 14, b: 30 };

// Largura do desenho. Em contêiner estreito o gráfico não encolhe: mantém um mínimo legível e cresce com o
// número de períodos (8 px por período), para rolar na horizontal em vez de reduzir o texto.
export const MIN_CHART_WIDTH = 560;
const PX_PER_POINT = 8;
export function chartWidth(containerWidth, n) {
  const w = Math.round(containerWidth || 1100);
  if (w >= MIN_CHART_WIDTH) return w;
  return Math.max(MIN_CHART_WIDTH, n * PX_PER_POINT + M.l + M.r);
}

export const esc = (s) => String(s)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const f = (n) => n.toFixed(1);

// Visão Todas: a parte da conta id no ponto (em byAccount), ou undefined.
export const partOf = (p, id) => p.byAccount?.find((x) => x.id === id);

// Valor de uma série num ponto. O % (oficial ou estimado) é o do plano do ponto; período misto, ou sem o valor, não
// tem. Com account (visão Todas), o valor é o da parte dessa conta em byAccount, pela mesma regra; sem a parte, null.
export function pointValue(p, key, account = null) {
  if (account != null) {
    const part = partOf(p, account);
    return part ? pointValue(part, key) : null;
  }
  if (key !== 'pct' && key !== 'pctEst') return isNum(p[key]) ? p[key] : null;
  const pct = p[key];
  if (!pct?.byPlan || p.mixed) return null;
  const names = Object.keys(pct.byPlan);
  const v = pct.byPlan[p.plans?.[0]] ?? pct.byPlan[names[0]];
  return isNum(v) ? v : null;
}

// Teto "redondo" (1, 2, 2,5, 5 × 10^k) e passo da escala.
function niceScale(max) {
  if (!(max > 0)) return { max: 1, step: 0.25 };
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return { max: Math.ceil(max / step) * step, step };
}

// Escala própria do %: passo de 10, 20, 25 ou 50 (× 10^k), umas 5 divisões, para os rótulos saírem redondos.
const PCT_STEPS = [10, 20, 25, 50];
function pctScale(max) {
  if (!(max > 0)) return { max: 100, step: 25 };
  const raw = max / 5;
  for (let k = 1; ; k *= 10) {
    const step = PCT_STEPS.map((m) => m * k).find((s) => s >= raw);
    if (step) return { max: Math.ceil(max / step) * step, step };
  }
}

// Valor da série s no ponto p (a parte da conta, se a série tiver account).
const valueOf = (p, s, key = s.key) => pointValue(p, key, s.account);

// Série com bridge (o % estimado) também passa pelo valor da série-ponte nos vizinhos dos seus pontos, para o trecho
// estimado encostar no oficial dos dois lados. Entre dois pontos de ponte seguidos a caneta levanta.
function path(points, s, xs, y) {
  const own = (i) => valueOf(points[i], s);
  let d = '';
  let pen = false;
  let prevBridge = false;
  points.forEach((p, i) => {
    let v = own(i);
    const bridge = v == null && !!s.bridge;
    if (bridge && ((i > 0 && own(i - 1) != null) || (i + 1 < points.length && own(i + 1) != null))) {
      v = valueOf(p, s, s.bridge);
    }
    if (v == null) { pen = false; return; }
    d += `${pen && !(bridge && prevBridge) ? 'L' : 'M'}${f(xs[i])} ${f(y(v))} `;
    pen = true;
    prevBridge = bridge;
  });
  return d.trim();
}

// ---------- modo dia ----------
// daily = { official, est }: os interruptores do % oficial e do estimado. No modo dia o % não é uma série comum: vira
// colunas com o % de cada dia e uma linha com o % acumulado na semana (point.cum, do servidor).
// Na visão Todas, daily.accounts lista as contas (ids de byAccount): uma coluna por conta, sem linha de acumulado.
// daily.colors (opcional) dá a cor de cada uma (acct-<cor>, na posição dela em accounts); sem ele, a cor é a posição.

const BAR_FILL = 0.7; // fração da faixa ocupada pela coluna
const BAR_GAP = 2; // vão entre as colunas de contas vizinhas, quando a coluna é larga o bastante
const LABEL_MIN_H = 14;
const LABEL_CHAR_W = 6; // largura aproximada de um caractere do rótulo (10 px)
const AXIS_CHAR_W = 7.5; // idem, para o texto de 13 px (eixo, troca de plano), com folga
const PLAN_ROW_H = 14; // altura de cada linha de rótulos de troca de plano (texto de 13 px)
const PLAN_LABEL_GAP = 6; // vão mínimo entre dois rótulos de troca de plano na mesma linha

// Blocos da coluna do dia: o % oficial ou, sem leitura, o estimado; dia misto empilha um bloco por plano, na ordem
// em que os planos vigoraram.
function dayBars(p, daily) {
  const src = p.pct?.byPlan ? { byPlan: p.pct.byPlan, est: false } : p.pctEst?.byPlan ? { byPlan: p.pctEst.byPlan, est: true } : null;
  if (!src || !(src.est ? daily.est : daily.official)) return [];
  const plans = p.plans ?? [];
  const order = [...plans.filter((n) => n in src.byPlan), ...Object.keys(src.byPlan).filter((n) => !plans.includes(n))];
  return order.map((name, k) => ({ name, k, v: src.byPlan[name], est: src.est })).filter((b) => isNum(b.v) && b.v > 0);
}

// Colunas da visão Todas: uma por conta (k = posição em daily.accounts), lado a lado e cada uma a partir da base, nunca
// empilhadas entre si, porque % de contas diferentes não se somam. Dentro da coluna de uma conta valem os blocos do
// dayBars, sobre a parte dela: o oficial ou, sem leitura, o estimado; no dia em que a conta mistura planos, um bloco
// por plano dela, empilhados como na visão da conta.
function accountBars(p, daily) {
  return daily.accounts.map((id, k) => {
    const part = partOf(p, id);
    return { k, color: daily.colors?.[k] ?? k, blocks: part ? dayBars(part, daily) : [] };
  });
}
const stackOf = (blocks) => blocks.reduce((a, b) => a + b.v, 0);

// Se alguma coluna do modo dia empilha mais de um plano com leitura (dia de troca de plano, cada plano num tom k<n>):
// a legenda só mostra os tons quando eles aparecem. A coluna estimada não tem tom, só o contorno de cada plano (o .est
// do CSS vence o .k<n>). Na Todas, a coluna de cada conta; nas visões de conta, a do próprio ponto.
export function hasPlanTones(points, daily) {
  if (!daily) return false;
  const columns = (p) => (daily.accounts ? accountBars(p, daily).map((c) => c.blocks) : [dayBars(p, daily)]);
  return points.some((p) => columns(p).some((blocks) => blocks.length > 1 && !blocks[0].est));
}

const cumAll = (p) => (p.cum ?? []).filter((c) => isNum(c.value));
const cumShown = (c, daily) => (c.est ? daily.est : daily.official);

export function buildLineChart({
  points, series, width = 900, height = 340, planChanges = [], daily = null, leftFormat = formatTokens,
}) {
  const n = points.length;
  const ph = height - M.t - M.b;
  const byAccount = !!daily?.accounts;
  // Altura de cada período no modo dia: a pilha de planos ou, na Todas, a coluna mais alta. Na Todas não há acumulado.
  const dayTop = (p) => (byAccount
    ? Math.max(0, ...accountBars(p, daily).map((c) => stackOf(c.blocks)))
    : stackOf(dayBars(p, daily)));
  const cumOf = (p) => (byAccount ? [] : cumAll(p));

  const dayMax = daily
    ? Math.max(0, ...points.flatMap((p) => [
      dayTop(p),
      ...cumOf(p).filter((c) => cumShown(c, daily)).map((c) => c.value),
    ]))
    : 0;
  const dayData = dayMax > 0 || (!!daily && points.some((p) => cumOf(p).some((c) => cumShown(c, daily))));
  const maxOf = (axis) => Math.max(axis === 'right' ? dayMax : 0, ...series.filter((s) => s.axis === axis)
    .flatMap((s) => points.map((p) => Math.max(valueOf(p, s) ?? 0, s.bridge ? valueOf(p, s, s.bridge) ?? 0 : 0))));
  const hasData = (axis) => (axis === 'right' && dayData)
    || series.some((s) => s.axis === axis && points.some((p) => valueOf(p, s) != null));
  const scales = {
    left: niceScale(maxOf('left')),
    right: pctScale(maxOf('right')),
  };
  const scaleOf = (s) => (s.axis === 'own'
    ? niceScale(Math.max(0, ...points.map((p) => valueOf(p, s) ?? 0)))
    : scales[s.axis]);
  const yFor = (s) => { const sc = scaleOf(s); return (v) => M.t + ph - (v / sc.max) * ph; };

  // grade e eixos: a grade segue o eixo esquerdo (ou o direito, se só ele tiver dados)
  const leftAxis = hasData('left') || !hasData('right');
  const g = scales[leftAxis ? 'left' : 'right'];
  const ticks = [];
  for (let v = 0; v <= g.max + g.step / 1000; v += g.step) ticks.push(v);
  const leftLabels = leftAxis ? ticks.map((v) => String(leftFormat(v))) : [];
  // Margem esquerda: a de sempre com os tokens; outro formato (US$ na visão Todas) a alarga até caber o rótulo mais
  // longo, para o texto ancorado nela não sair do desenho.
  const ml = leftFormat === formatTokens || !leftLabels.length
    ? M.l
    : Math.max(M.l, Math.ceil(Math.max(...leftLabels.map((t) => t.length)) * AXIS_CHAR_W) + 10);
  const pw = width - ml - M.r;
  // Cada período é uma faixa e o ponto fica no centro dela, para a coluna do modo dia caber inteira.
  const dx = n ? pw / n : pw;
  const xs = points.map((_, i) => ml + dx * (i + 0.5));

  const out = [];
  // data-dx vai com 4 casas: a linha do cursor soma dx a cada período, e o arredondamento de 1 casa acumulava
  // alguns pixels de desvio nos últimos pontos de um gráfico longo.
  out.push(`<svg class="lc" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Linha do tempo de uso" data-n="${n}" data-x0="${f(xs[0] ?? ml + pw / 2)}" data-dx="${dx.toFixed(4)}" data-w="${width}">`);

  const gy = (v) => M.t + ph - (v / g.max) * ph;
  for (const v of ticks) {
    out.push(`<line class="grid" x1="${ml}" x2="${width - M.r}" y1="${f(gy(v))}" y2="${f(gy(v))}"/>`);
  }
  if (leftAxis) {
    out.push('<g class="axis-left">');
    ticks.forEach((v, i) => out.push(`<text x="${ml - 6}" y="${f(gy(v) + 4)}" text-anchor="end">${esc(leftLabels[i])}</text>`));
    out.push('</g>');
  }
  // Rótulos do % nos ticks da própria escala; não precisam coincidir com a grade da esquerda.
  if (hasData('right')) {
    out.push('<g class="axis-right">');
    const rs = scales.right;
    const ry = (v) => M.t + ph - (v / rs.max) * ph;
    for (let v = 0; v <= rs.max + rs.step / 1000; v += rs.step) {
      out.push(`<text x="${width - M.r + 6}" y="${f(ry(v) + 4)}" text-anchor="start">${esc(`${Math.round(v).toLocaleString('pt-BR')}%`)}</text>`);
    }
    out.push('</g>');
  }

  // rótulos do eixo x, ~8 no máximo
  const every = Math.max(1, Math.ceil(n / 8));
  out.push('<g class="axis-x">');
  points.forEach((p, i) => {
    if (i % every === 0) out.push(`<text x="${f(xs[i])}" y="${height - 10}" text-anchor="middle">${esc(p.label)}</text>`);
  });
  out.push('</g>');

  // modo dia: colunas atrás de tudo, com o rótulo no meio do bloco quando cabe na altura e na largura (no topo ele
  // bateria no ponto da linha acumulada, que costuma ficar ali)
  if (daily) {
    const ry = (v) => M.t + ph - (v / scales.right.max) * ph;
    const bw = Math.max(1, dx * BAR_FILL);
    const label = (cx, top, h, w, b) => {
      const txt = `${b.est ? '≈' : ''}${Math.round(b.v)}%`;
      if (h >= LABEL_MIN_H && w >= txt.length * LABEL_CHAR_W + 4) {
        out.push(`<text class="bar-label" x="${f(cx)}" y="${f(top + h / 2 + 3.5)}" text-anchor="middle">${esc(txt)}</text>`);
      }
    };
    points.forEach((p, i) => {
      if (byAccount) {
        // Visão Todas: a faixa da coluna dividida entre as contas, lado a lado, cada coluna a partir da base. A pilha de
        // planos de uma conta ganha os tons k<n> só quando tem mais de um bloco.
        const cw = bw / Math.max(1, daily.accounts.length);
        const gap = cw > 3 * BAR_GAP ? BAR_GAP : 0;
        for (const col of accountBars(p, daily)) {
          const x = xs[i] - bw / 2 + col.k * cw;
          const tone = col.blocks.length > 1;
          let base = 0;
          for (const b of col.blocks) {
            const top = ry(base + b.v);
            const h = ry(base) - top;
            out.push(`<rect class="bar acct-${col.color}${tone ? ` k${b.k % 3}` : ''}${b.est ? ' est' : ''}" x="${f(x + gap / 2)}" y="${f(top)}" width="${f(cw - gap)}" height="${f(h)}"/>`);
            label(x + cw / 2, top, h, cw - gap, b);
            base += b.v;
          }
        }
        return;
      }
      let base = 0;
      for (const b of dayBars(p, daily)) {
        const top = ry(base + b.v);
        const h = ry(base) - top;
        out.push(`<rect class="bar k${b.k % 3}${b.est ? ' est' : ''}" x="${f(xs[i] - bw / 2)}" y="${f(top)}" width="${f(bw)}" height="${f(h)}"/>`);
        label(xs[i], top, h, bw, b);
        base += b.v;
      }
    });
  }

  // marcador da troca de plano, posicionado pelo tempo dentro da faixa do período; na Todas, com o rótulo da conta
  const marks = planChanges.flatMap((c) => {
    const i = points.findIndex((p) => c.t >= p.startMs && c.t < p.endMs);
    if (i < 0) return [];
    const p = points[i];
    const x = Math.min(width - M.r, Math.max(ml, xs[i] - dx / 2 + ((c.t - p.startMs) / (p.endMs - p.startMs)) * dx));
    const text = c.account ? `${c.account}: ${c.from} → ${c.to}` : `${c.from} → ${c.to}`;
    // O rótulo passa para a esquerda da linha quando não cabe à direita (70 px dão para "5x → 20x").
    const room = c.account ? text.length * AXIS_CHAR_W : 70;
    const anchor = x > width - M.r - room ? 'end' : 'start';
    const tx = anchor === 'end' ? x - 4 : x + 4;
    const w = text.length * AXIS_CHAR_W;
    return [{ x, text, anchor, tx, account: !!c.account, left: anchor === 'end' ? tx - w : tx, right: anchor === 'end' ? tx : tx + w }];
  });
  // Na Todas os rótulos são longos e trocas de contas diferentes caem perto umas das outras: da esquerda para a direita,
  // cada rótulo vai para a primeira linha em que não encosta no último rótulo dela (ends guarda a borda direita de cada
  // linha). Nas visões de conta fica tudo na primeira linha, como sempre.
  const rowOf = new Map();
  const ends = [];
  for (const m of marks.filter((mk) => mk.account).sort((a, b) => a.left - b.left)) {
    let row = ends.findIndex((e) => m.left >= e + PLAN_LABEL_GAP);
    if (row < 0) row = ends.length;
    ends[row] = m.right;
    rowOf.set(m, row);
  }
  for (const m of marks) {
    const y = M.t + 10 + (rowOf.get(m) ?? 0) * PLAN_ROW_H;
    out.push(`<line class="plan-change" x1="${f(m.x)}" x2="${f(m.x)}" y1="${M.t}" y2="${M.t + ph}"/>`);
    out.push(`<text class="plan-label" x="${f(m.tx)}" y="${y}" text-anchor="${m.anchor}">${esc(m.text)}</text>`);
  }

  // linhas: as finas primeiro, para a principal ficar por cima
  const ordered = [...series].sort((a, b) => Number(!!b.thin) - Number(!!a.thin));
  for (const s of ordered) {
    const y = yFor(s);
    const cls = `${s.className}${s.thin ? ' thin' : ''}`;
    out.push(`<path class="${esc(cls)}" d="${path(points, s, xs, y)}" fill="none"/>`);
    if (!s.thin) {
      points.forEach((p, i) => {
        const v = valueOf(p, s);
        if (v != null) out.push(`<circle class="dot ${esc(s.className)}" r="2.5" cx="${f(xs[i])}" cy="${f(y(v))}"/>`);
      });
    }
  }

  // modo dia: linha do % acumulado. Cada trecho (semana|plano) liga os seus pontos; o par que encosta num ponto
  // estimado é tracejado. No dia da troca de plano ou do reset, o trecho que acaba e o que começa têm ponto na mesma
  // coluna.
  if (daily) {
    const ry = (v) => M.t + ph - (v / scales.right.max) * ph;
    const last = new Map();
    let solid = '';
    let dashed = '';
    const dots = [];
    points.forEach((p, i) => {
      for (const c of cumOf(p)) {
        const cur = { x: xs[i], y: ry(c.value), est: c.est };
        const prev = last.get(c.seg);
        if (prev) {
          const seg = `M${f(prev.x)} ${f(prev.y)} L${f(cur.x)} ${f(cur.y)} `;
          if (prev.est || cur.est) { if (daily.est) dashed += seg; } else if (daily.official) solid += seg;
        }
        last.set(c.seg, cur);
        if (cumShown(c, daily)) dots.push(cur);
      }
    });
    if (solid) out.push(`<path class="cum ln-pct" d="${solid.trim()}" fill="none"/>`);
    if (dashed) out.push(`<path class="cum ln-est" d="${dashed.trim()}" fill="none"/>`);
    for (const d of dots) out.push(`<circle class="dot cum ${d.est ? 'ln-est' : 'ln-pct'}" r="2.5" cx="${f(d.x)}" cy="${f(d.y)}"/>`);
  }

  // uso extra: anel sobre a primeira série de destaque. Na Todas (séries com account), sobre a linha de cada conta,
  // onde a parte dela teve uso extra no período.
  const perAccount = series.filter((s) => !s.thin && s.account != null);
  const ringed = perAccount.length ? perAccount : series.filter((s) => !s.thin).slice(0, 1);
  for (const s of ringed) {
    const y = yFor(s);
    points.forEach((p, i) => {
      const xu = s.account != null ? partOf(p, s.account)?.extraUsage : p.extraUsage;
      const v = valueOf(p, s);
      if (xu && v != null) out.push(`<circle class="xu-mark" r="5" cx="${f(xs[i])}" cy="${f(y(v))}"/>`);
    });
  }

  out.push(`<line class="hover-line" x1="0" x2="0" y1="${M.t}" y2="${M.t + ph}"/>`);
  out.push('</svg>');
  return out.join('\n');
}
