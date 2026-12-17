// Formatação pt-BR dos números da interface. ESM puro, sem DOM (testável com node --test).
const DASH = '—';
const MINUS = '−';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const UNITS = [[1e9, 'bi'], [1e6, 'mi'], [1e3, 'mil']];

function fmtNum(v) {
  const digits = v < 10 ? 1 : 0;
  return v.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

// Reescala depois de arredondar: 999,6 mil vira 1 mi, nunca '1.000 mil'.
export function formatTokens(n) {
  if (!isNum(n)) return DASH;
  for (let i = 0; i < UNITS.length; i++) {
    const [size, unit] = UNITS[i];
    if (n < size) continue;
    const v = n / size;
    const rounded = Number(v < 10 ? v.toFixed(1) : v.toFixed(0));
    if (rounded >= 1000 && i > 0) return fmtNum(rounded / 1000) + ' ' + UNITS[i - 1][1];
    return fmtNum(v) + ' ' + unit;
  }
  return String(Math.round(n));
}

export function formatUSD(x) {
  if (!isNum(x)) return DASH;
  if (Math.round(x * 100) >= 10000) return `US$ ${Math.round(x).toLocaleString('pt-BR')}`;
  return `US$ ${x.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const pct0 = (v) => `${Math.round(v).toLocaleString('pt-BR')}%`;

// pct: { byPlan: { '5x': n, '20x': n } } | null. planOrder vem de /api/summary.
export function formatPct(pct, planOrder = []) {
  if (!pct || !pct.byPlan) return DASH;
  const names = Object.keys(pct.byPlan);
  if (!names.length) return '0%';
  const rank = (p) => {
    const i = planOrder.indexOf(p);
    return i < 0 ? planOrder.length : i;
  };
  names.sort((a, b) => rank(a) - rank(b));
  if (names.length === 1) return pct0(pct.byPlan[names[0]]);
  return names.map((p) => `${p}: ${pct0(pct.byPlan[p])}`).join(' · ');
}

// % do crédito de API: inteiro; o que é quase nada (>0 e <0,5) vira '<1%', para não ler como zero.
export function formatCreditPct(v) {
  if (!isNum(v)) return DASH;
  if (v > 0 && v < 0.5) return '<1%';
  return pct0(v);
}

export const PCT_EST_TITLE = 'estimado pelos Tokens de Assinatura: não há leitura do % neste período';

// O % oficial quando há leitura; senão o estimado (pctEst das rotas), com '≈'. est diz qual dos dois saiu.
export function pctOrEst(pct, pctEst, planOrder = []) {
  if (pct || !pctEst?.byPlan) return { text: formatPct(pct, planOrder), est: false };
  return { text: `≈${formatPct(pctEst, planOrder)}`, est: true };
}

export const ALL_PCT_TITLE = 'quanto o % de cada conta subiu no período; não é a posição no limite da semana dela';
export const ALL_WEEK_PCT_TITLE = '% de cada conta no ciclo (de reset a reset) que começou nesta semana, inteiro, mesmo quando ele passa do sábado';

// Visão Todas: o plano vigente de cada conta, { id: plano }, tirado das contas do topo (summary.accounts, que só traz as
// que têm plano agora). Conta fora dele não tem plano vigente.
export const accountPlans = (summary) => Object.fromEntries((summary?.accounts ?? []).map((a) => [a.id, a.plan ?? null]));

// Semana com leitura parcial (pctPartial das rotas): o que foi lido e até quando. Vira o título do ≈ dela.
export const partialText = ({ byPlan, t }, planOrder = []) => `leitura oficial: ${formatPct({ byPlan }, planOrder)}, a última em `
  + `${formatEdge(t)}; o trecho sem leitura é estimado pelos Tokens de Assinatura`;

// O % de um período, { text, est }, com title só na semana com leitura parcial: nos outros ≈ vale o PCT_EST_TITLE.
const periodValue = (p, planOrder) => ({
  ...pctOrEst(p.pct, p.pctEst, planOrder),
  ...(p.pctPartial ? { title: partialText(p.pctPartial, planOrder) } : {}),
});

// Junta a marca de plano ao %; o '—' não leva marca.
const withMark = (p, mark) => ({ ...p, text: mark && p.text !== DASH ? `${p.text} ${mark}` : p.text });

// Título do ≈ de um valor do periodPct ou do accountPctRows.
export const estTitle = (v) => v.title ?? PCT_EST_TITLE;

// O % de um período (oficial, ou ≈ estimado, ou '—') com a marca de plano do weekMark: '(misto)' no período que cruza
// uma troca de plano, e o plano entre parênteses no de um plano só que não é currentPlan, o vigente da conta. É a
// convenção de toda tela com % de conta: calendário, painel e tabela da linha do tempo, na visão da conta e na Todas.
export function periodPct(period, planOrder = [], currentPlan = null) {
  return withMark(periodValue(period, planOrder), weekMark(period, currentPlan));
}

// Visão Todas: uma linha de % por conta com plano (a API key nunca tem %), pelo periodPct com o plano vigente de cada
// conta (current, de accountPlans). Sem current, só o '(misto)'. Nunca soma entre contas.
export function accountPctRows(byAccount, planOrder = [], current = null) {
  return (byAccount ?? [])
    .filter((a) => a.kind === 'account' && a.plans?.length > 0)
    .map((a) => ({
      id: a.id,
      label: a.label,
      ...(a.cycle ? { cycle: a.cycle } : {}),
      ...(current
        ? periodPct(a, planOrder, current[a.id] ?? null)
        : withMark(periodValue(a, planOrder), a.mixed ? '(misto)' : '')),
    }));
}

// Visão Todas: os rótulos das partes com a marca flag no período ('extraUsage', 'pctGap'), na ordem delas e separados
// por vírgula ('trabalho, pessoal'); null quando nenhuma tem. Diz de quem é o uso extra ou a lacuna do período.
export function partsWith(byAccount, flag) {
  const labels = (byAccount ?? []).filter((a) => a[flag]).map((a) => a.label);
  return labels.length ? labels.join(', ') : null;
}

// Texto do uso extra de um período. Na Todas (com byAccount) leva as partes que tiveram: 'uso extra (trabalho)'; nas
// outras visões, ou sem parte marcada, fica como veio.
export function extraUsageText(text, byAccount) {
  const who = partsWith(byAccount, 'extraUsage');
  return who ? `${text} (${who})` : text;
}

// Tokens de Assinatura da Todas: o rótulo do topo e a coluna de tokens do painel "Por conta" explicam o desconto do
// cache de cada parte.
export const TOKENS_ALL_TITLE = 'Cada parte desconta a leitura de cache pelo preço dela no limite de quem paga: '
  + 'nas contas, com o peso w; na API key, com a razão de preço do modelo. A API key não tem assinatura: '
  + 'os Tokens de Assinatura dela são uma estimativa equivalente.';

export function weekMark(week, currentPlan) {
  if (week.mixed) return '(misto)';
  if (week.plans?.length === 1 && week.plans[0] !== currentPlan) return `(${week.plans[0]})`;
  return '';
}

export function formatDelta(cur, prev) {
  if (!isNum(cur) || !isNum(prev) || prev === 0) return DASH;
  const p = Math.round(((cur - prev) / prev) * 100);
  if (p > 0) return `+${p}%`;
  if (p < 0) return `${MINUS}${-p}%`;
  return '0%';
}

// 'claude-opus-5-5' → 'Opus 5.5'; sufixo de data (8 dígitos) é descartado.
export function modelName(id) {
  if (!id) return DASH;
  const parts = String(id).replace(/^claude-/, '').split('-').filter((p) => !/^\d{8}$/.test(p));
  const [name, ...ver] = parts;
  if (!name || !/^[a-z]+$/i.test(name) || ver.some((v) => !/^\d+$/.test(v))) return String(id);
  return ver.length ? `${name[0].toUpperCase()}${name.slice(1)} ${ver.join('.')}` : `${name[0].toUpperCase()}${name.slice(1)}`;
}

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// 'AAAA-MM-DD' → 'Qui, 22/10' (sem fuso: a data já é civil).
export function formatDayLabel(date) {
  const [y, m, d] = date.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS[wd]}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
}

export function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

// 'AAAA-MM-DD' do reset → 'Semana de 09/11 a 16/11' (do dia do reset ao seguinte; data civil, sem fuso).
export function weekTitle(key) {
  const [y, m, d] = key.split('-').map(Number);
  const fim = new Date(Date.UTC(y, m - 1, d + 7));
  const dm = (dd, mm) => `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}`;
  return `Semana de ${dm(d, m)} a ${dm(fim.getUTCDate(), fim.getUTCMonth() + 1)}`;
}

const WD_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const p2 = (v) => String(v).padStart(2, '0');

// Hora local do navegador (mesma máquina do servidor): '09:35'.
export function formatClock(ms) {
  const d = new Date(ms);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

// 'seg 26/10 08h' (ou 'seg 26/10 08:30' se houver minutos).
export function formatEdge(ms) {
  const d = new Date(ms);
  const hour = d.getMinutes() === 0 ? `${p2(d.getHours())}h` : formatClock(ms);
  return `${WD_SHORT[d.getDay()]} ${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${hour}`;
}

// 'de seg 09/11 08h até seg 16/11 08h': o intervalo exato da semana, de reset a reset.
export function weekSpanText(startMs, endMs) {
  return `de ${formatEdge(startMs)} até ${formatEdge(endMs)}`;
}

// Todas, na semana: o ciclo a que o % da conta se refere ('ciclo de seg 23/11 08h até seg 30/11 08h, em curso').
export function cycleText({ startMs, endMs }, nowMs = Date.now()) {
  const state = startMs > nowMs ? ', ainda não começou' : endMs > nowMs ? ', em curso' : '';
  return `ciclo ${weekSpanText(startMs, endMs)}${state}`;
}

// Hora se for hoje, senão 'dd/mm hh:mm'.
export function formatWhen(ms, nowMs = Date.now()) {
  const d = new Date(ms);
  const n = new Date(nowMs);
  const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return same ? formatClock(ms) : `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${formatClock(ms)}`;
}

// Marca '*' da tabela de detalhes: período em andamento, ou dia sem transcripts (só o stats-cache tem o total).
// Dia passado sem uso (0) não é incompleto.
export function periodMark(p, gran, nowMs = Date.now()) {
  if (p.endMs > nowMs) return { text: ' *', title: 'período em andamento' };
  if (gran === 'day' && p.sub === null) {
    return { text: ' *', title: 'dia incompleto: sem transcripts, só o total do stats-cache é conhecido' };
  }
  return null;
}

// Nota do rodapé sobre o início do % (pctSince de /api/summary). A data vem dos dados, nunca do HTML.
export function pctSinceText(ms) {
  if (!isNum(ms)) return 'Ainda não há leitura do %.';
  const d = new Date(ms);
  return `Não há % oficial antes de ${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}.`;
}

// Linhas da tabela de calibração do rodapé (pctRates de /api/summary): quantos tokens fazem 1% em cada plano, em
// quantas janelas e com que erro médio, já formatados. Do menor plano para o maior: menos tokens por 1% primeiro, com
// desempate pelo nome. Sem taxas, lista vazia.
export function pctRateRows(rates) {
  return Object.keys(rates ?? {})
    .sort((a, b) => rates[a].tokensPerPct - rates[b].tokensPerPct || a.localeCompare(b, 'pt-BR'))
    .map((plan) => {
      const r = rates[plan];
      return {
        plan,
        perPct: formatTokens(r.tokensPerPct),
        windows: r.windows.toLocaleString('pt-BR'),
        err: pct0(r.err * 100),
      };
    });
}

// Data civil local (do navegador, a mesma máquina do servidor) no formato das rotas: 'AAAA-MM-DD'.
export function localDateKey(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

const WEEKDAY_NAME = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

// % acumulado na semana no fim do dia (modo dia da linha do tempo): '41%'. No dia da troca de plano, os dois planos
// ('Max 75% → Ultra 21%'); no do reset, o fim da semana que acabou e o começo da nova ('98% → ≈3%').
export function cumText(p) {
  const cs = (p?.cum ?? []).filter((c) => Number.isFinite(c.value));
  if (!cs.length) return '—';
  const named = new Set(cs.map((c) => c.plan)).size > 1;
  return cs
    .map((c) => `${named ? `${c.plan} ` : ''}${c.est ? '≈' : ''}${Math.round(c.value).toLocaleString('pt-BR')}%`)
    .join(' → ');
}

// Instante do reset semanal: 'segunda 08h' (com minutos: 'domingo 08:30').
export function resetAtText(wr) {
  if (!wr) return '';
  const [hh, mm] = wr.time.split(':');
  return `${WEEKDAY_NAME[wr.weekday - 1]} ${mm === '00' ? `${hh}h` : wr.time}`;
}

// Janela da semana da visão: 'segunda 08h a segunda 08h'.
export function weekResetText(wr) {
  if (!wr) return '';
  const at = resetAtText(wr);
  return `${at} a ${at}`;
}

// Leitura da sessão de 5h, ao lado do medidor dela no topo: '32% · zera 19:20' (sem horário quando a leitura não traz o
// reset). O rótulo "sessão de 5h" fica na própria faixa.
export function sessionText(session) {
  if (!session) return null;
  const base = `${Math.round(session.pct).toLocaleString('pt-BR')}%`;
  return session.resetMs != null ? `${base} · zera ${formatClock(session.resetMs)}` : base;
}
