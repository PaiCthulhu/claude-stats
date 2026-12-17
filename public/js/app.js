// Tela principal: junta topo, abas (calendário e linha do tempo), painel do dia, overlay de importação e o botão de atualizar.
import { getSummary, getMonth, getStatus, getAccounts, postRefresh, postProbeResume } from './api.js';
import { createAccountSelect } from './account-select.js';
import { renderHeader, renderPctSince, renderPctRates } from './header.js';
import { renderCalendar, keepSelection } from './calendar.js';
import { createDayPanel } from './day-panel.js';
import { showImportOverlay, hideImportOverlay } from './import-overlay.js';
import { firstImportSettled, statusErrors, probeHalts } from './status.js';
import { formatWhen, weekResetText, localDateKey, accountPlans } from './format.js';
import { h, clear } from './dom.js';
import { setupTabs } from './tabs.js';
import { tabFromSearch, withParams, accountFromSearch } from './tab-url.js';
import { initTimeline } from './details.js';
import { createLatest } from './latest.js';
import { createTokenSwitch, tokensFromSearch, withTokens } from './tokens.js';

const $ = (id) => document.getElementById(id);
const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const now = new Date();
const thisYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
const fromUrl = new URLSearchParams(location.search).get('ym');

const state = {
  ym: YM_RE.test(fromUrl ?? '') ? fromUrl : thisYm,
  tab: tabFromSearch(location.search),
  account: accountFromSearch(location.search), // null = a conta ativa
  tokens: tokensFromSearch(location.search), // 'sub' (Tokens de Assinatura) ou 'complete' (Tokens Totais)
  summary: null,
  month: null,
  selected: null,
};
let timeline = null; // criada na primeira vez que a aba abre
// O painel do dia abre em hoje na primeira carga bem-sucedida, uma vez só: fechado pelo usuário, não reabre sozinho.
let openedToday = false;

const tabs = setupTabs(document.querySelector('[role="tablist"]'), {
  onChange: (key, opts) => switchTab(key, { ...opts, writeUrl: true }),
});

// Mostra a aba. A linha do tempo carrega na primeira abertura; nas seguintes só redesenha,
// porque com a aba escondida o gráfico não tinha largura.
function switchTab(key, { focus = false, writeUrl = false } = {}) {
  state.tab = key;
  tabs.select(key, { focus });
  if (writeUrl) history.replaceState(null, '', withParams(location.search, { tab: key }));
  if (key === 'timeline') ensureTimeline();
}

function ensureTimeline() {
  if (!state.summary) return; // sem resumo ainda: loadAll chama de novo quando chegar
  if (timeline) {
    timeline.redraw();
    return;
  }
  timeline = initTimeline({ summary: state.summary, account: () => state.account, tokens: () => state.tokens });
  timeline.load();
}

const panel = createDayPanel($('day-panel'), {
  active: () => state.tab === 'calendar',
  planOrder: () => state.summary?.planOrder ?? [],
  currentWeek: () => state.summary?.week?.key ?? null,
  account: () => state.account,
  kind: () => state.summary?.view?.kind ?? 'account',
  plans: () => (state.summary?.view?.kind === 'all' ? accountPlans(state.summary) : null),
  currentPlan: () => state.summary?.currentPlan ?? null,
  tokens: () => state.tokens,
  onClose: () => {
    state.selected = null;
    drawCalendar();
  },
});

function showError(msg) {
  const el = $('error');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}

// Troca o mês exibido: guarda na URL (?ym=, com histórico) e carrega o mês.
function goMonth(ym) {
  state.ym = ym;
  history.pushState(null, '', withParams(location.search, { ym: state.ym }));
  loadMonth();
}

function drawCalendar() {
  if (!state.month || !state.summary) return;
  renderCalendar($('calendar'), {
    ym: state.ym,
    month: state.month,
    summary: state.summary,
    selected: state.selected,
    tokens: state.tokens,
    onSelect: (date) => {
      state.selected = { kind: 'day', key: date };
      drawCalendar();
      panel.openDay(date);
    },
    onSelectWeek: (key) => {
      state.selected = { kind: 'week', key, view: state.summary.view.id };
      drawCalendar();
      panel.openWeek(key);
    },
    onNav: (delta) => {
      const [y, m] = state.ym.split('-').map(Number);
      const d = new Date(y, m - 1 + delta, 1);
      goMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    },
    // Seletor de mês do título: pula direto para o mês escolhido (o próprio mês exibido só fecha o seletor).
    onPick: (ym) => {
      if (YM_RE.test(ym) && ym !== state.ym) goMonth(ym);
    },
  });
}

async function loadMonth() {
  try {
    state.month = await getMonth(state.ym, state.account);
    showError(null);
    drawCalendar();
  } catch (err) {
    showError(`Não consegui carregar o mês: ${err.message}`);
  }
}

// Seletor de conta: trocar a visão recarrega tudo e guarda a escolha na URL (?conta=), como as abas.
const accountSelect = createAccountSelect($('account'), {
  onChange: (id) => {
    state.account = id;
    history.replaceState(null, '', withParams(location.search, { conta: id }));
    loadAll();
  },
});

// Chave Tokens de Assinatura / Tokens Totais: vale para todo número de tokens da tela e fica na URL (?tokens=totais).
// Trocar só redesenha com o que já está carregado: os dois números vêm em toda resposta.
const tokenSwitch = createTokenSwitch($('tokens'), {
  onChange: (m) => {
    state.tokens = m;
    history.replaceState(null, '', withTokens(location.search, m));
    tokenSwitch.render(m);
    redrawTokens();
  },
});
tokenSwitch.render(state.tokens);

function redrawTokens() {
  if (state.summary) renderHeader($('kpis'), state.summary, { tokens: state.tokens });
  drawCalendar();
  panel.redraw();
  // Com a aba escondida o gráfico não tem largura: a abertura dela já redesenha (ensureTimeline).
  if (timeline && state.tab === 'timeline') timeline.redraw();
}

async function loadViews() {
  const views = await getAccounts();
  // Conta da URL que não existe mais: volta para a ativa.
  if (state.account && !views.some((v) => v.id === state.account)) {
    state.account = null;
    history.replaceState(null, '', withParams(location.search, { conta: null }));
  }
  accountSelect.render(views, state.account ?? views.find((v) => v.active)?.id ?? null);
}

// Estado de carregamento: os números viram barras pulsando (CSS .loading) e o layout fica. Só aparece depois de 150 ms,
// para a resposta rápida não piscar a tela. O timer é um só: a carga nova reinicia, e só a mais recente desliga.
const main = document.querySelector('main');
let loadingTimer = null;
function setLoading(on) {
  clearTimeout(loadingTimer);
  const apply = (v) => {
    main.classList.toggle('loading', v);
    main.setAttribute('aria-busy', String(v));
  };
  if (on) loadingTimer = setTimeout(() => apply(true), 150);
  else apply(false);
}

const latest = createLatest();

// Parágrafos "Semana de limite" e "Dia civil e semana" do guia do calendário e "Modo dia" do da linha do tempo: na
// Todas a semana vai de domingo a sábado, o % é por conta e não há acumulado, e os textos mudam; nas outras visões
// voltam os originais (guardados antes da primeira troca).
const weekGuide = $('week-guide');
const weekGuideOriginal = weekGuide.cloneNode(true);
const ALL_WEEK_GUIDE = 'Na visão Todas a semana vai de domingo a sábado, igual para todas as contas. O % de cada conta é o do ciclo dela (de reset a reset) que começou naquela semana, inteiro, mesmo quando passa do sábado; os tokens e o US$ são os de domingo a sábado.';
const dayGuide = $('day-guide');
const DAY_GUIDE = dayGuide.textContent;
const ALL_DAY_GUIDE = 'O dia do calendário é civil. Na visão Todas a semana começa no domingo 00h, junto com o dia, então a soma dos dias de uma linha é o total da semana.';
const API_WEEK_GUIDE = 'Na visão da API a semana vai de domingo a sábado e não tem limite.';
const API_CREDIT_GUIDE = ' A célula da semana mostra o % do crédito: o US$ da semana ÷ o crédito do ciclo vigente no início dela.';
const API_DAY_GUIDE = 'O dia do calendário é civil. Na visão da API a semana começa no domingo 00h, junto com o dia, então a soma dos dias de uma linha é o total da semana.';
const dayModeGuide = $('daymode-guide');
const DAYMODE_GUIDE = dayModeGuide.textContent;
const ALL_DAYMODE_GUIDE = 'Com o % escolhido, cada conta tem a sua coluna: o quanto o % dela subiu no dia, lado a lado com as outras e nunca somado. O estimado é a coluna só com o contorno. No dia em que a conta troca de plano, os planos dela se empilham na coluna dela: um tom por plano, ou um contorno por plano no estimado. Não há linha do acumulado, porque cada conta zera na sua própria semana.';

function setGuides(summary) {
  const all = summary.view?.kind === 'all';
  const key = summary.view?.kind === 'apikey';
  dayGuide.textContent = all ? ALL_DAY_GUIDE : key ? API_DAY_GUIDE : DAY_GUIDE;
  dayModeGuide.textContent = all ? ALL_DAYMODE_GUIDE : DAYMODE_GUIDE;
  if (all) {
    weekGuide.textContent = ALL_WEEK_GUIDE;
    return;
  }
  if (key) {
    weekGuide.textContent = summary.cycle ? API_WEEK_GUIDE + API_CREDIT_GUIDE : API_WEEK_GUIDE;
    return;
  }
  weekGuide.replaceChildren(...weekGuideOriginal.cloneNode(true).childNodes);
  weekGuide.querySelector('#week-text').textContent = weekResetText(summary.weekReset);
}

// Devolve true se carregou. Uma carga que ficou para trás (trocou de conta de novo no meio) não desenha nada.
async function loadAll() {
  const current = latest.begin();
  setLoading(true);
  try {
    await loadViews();
    const [summary, month] = await Promise.all([getSummary(state.account), getMonth(state.ym, state.account)]);
    if (!current()) return false;
    state.summary = summary;
    state.month = month;
    // A semana selecionada é de uma visão só: se o resumo novo é de outra (conta trocada, Voltar do navegador,
    // conta ativa mudada por fora), a seleção cai e o painel vai para o vazio. close() redesenha o calendário,
    // já com o resumo e o mês novos.
    const kept = keepSelection(state.selected, summary);
    if (kept !== state.selected) panel.close();
    state.selected = kept;
    showError(null);
    setGuides(summary);
    renderHeader($('kpis'), summary, { tokens: state.tokens });
    renderPctSince($('pct-since'), summary);
    renderPctRates($('pct-rates'), summary);
    if (!openedToday) {
      openedToday = true;
      const today = localDateKey();
      if (state.ym === today.slice(0, 7) && !state.selected) state.selected = { kind: 'day', key: today };
    }
    drawCalendar();
    if (state.selected?.kind === 'week') panel.openWeek(state.selected.key);
    else if (state.selected) panel.openDay(state.selected.key);
    if (timeline) timeline.load(summary);
    else if (state.tab === 'timeline') ensureTimeline();
    return true;
  } catch (err) {
    if (current()) showError(`Não consegui carregar os números: ${err.message}`);
    return false;
  } finally {
    if (current()) setLoading(false);
  }
}

function drawStatus(s) {
  const bits = [];
  if (s.lastImportAt) bits.push(`transcripts: ${formatWhen(s.lastImportAt)}`);
  if (s.lastProbeAt) bits.push(`% lido: ${formatWhen(s.lastProbeAt)}`);
  if (s.probeOn === false) bits.push('leitura do % desligada');
  const el = clear($('status'));
  el.append(bits.join(' · '));
  for (const e of statusErrors(s)) el.append(h('span', { class: 'err', title: e.title }, ` · ${e.text}`));
  drawProbeHalt(s);
}

// Aviso do topo quando o disjuntor de alguma pasta suspendeu a leitura; o botão libera todas de novo.
function drawProbeHalt(s) {
  const el = $('probe-halt');
  const halts = probeHalts(s);
  el.hidden = halts.length === 0;
  if (halts.length === 0) {
    clear(el);
    return;
  }
  const btn = h('button', { type: 'button', class: 'btn' }, 'retomar leitura do %');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await postProbeResume();
      drawStatus(await getStatus());
    } catch (err) {
      btn.disabled = false;
      showError(`Não consegui retomar a leitura do %: ${err.message}`);
    }
  });
  clear(el).append(
    h(
      'div',
      {},
      h('strong', {}, `Leitura do % suspensa: ${halts.map((x) => `${x.where} desde ${formatWhen(x.t)}`).join(', ')}. `),
      'O claude respondeu ao /usage com sucesso, mas num formato que não é o esperado. Se o CLI passou a mandar o ',
      'comando para o modelo, cada leitura gastaria cota, por isso ela parou até você conferir e liberar.',
    ),
    ...halts.map((x) => h('div', { class: 'muted', title: x.reason }, `motivo (${x.where}): ${x.reason}`)),
    btn,
  );
}

// Consulta o status até a condição valer. Erro de rede não interrompe, mas há limites: passado maxMs
// ou maxFails falhas seguidas, lança erro (o chamador reabilita a tela).
async function pollStatus(everyMs, done, onTick, { maxMs = Infinity, maxFails = 30 } = {}) {
  const t0 = Date.now();
  let fails = 0;
  for (;;) {
    try {
      const s = await getStatus();
      fails = 0;
      onTick?.(s);
      if (done(s)) return s;
    } catch (err) {
      fails++;
      showError(`Servidor não respondeu: ${err.message}`);
      if (fails >= maxFails) throw new Error(`servidor sem resposta após ${fails} tentativas`);
    }
    if (Date.now() - t0 > maxMs) throw new Error('tempo esgotado esperando a importação terminar');
    await wait(everyMs);
  }
}

// Devolve o último status visto (ou null).
async function firstImportGate() {
  const first = await getStatus().catch(() => null);
  if (first) drawStatus(first);
  if (!first || first.firstImportDone || firstImportSettled(first)) return first;
  const ov = $('import-overlay');
  let last = first;
  try {
    last = await pollStatus(2000, firstImportSettled, (s) => {
      drawStatus(s);
      if (!firstImportSettled(s)) showImportOverlay(ov, s);
    });
  } catch (err) {
    showError(`Não consegui acompanhar a importação: ${err.message}`);
  }
  hideImportOverlay(ov);
  return last;
}

let refreshing = false;
async function refreshNow() {
  if (refreshing) return;
  refreshing = true;
  const btn = $('refresh');
  btn.disabled = true;
  btn.textContent = 'atualizando…';
  try {
    await postRefresh();
    // Espera a importação e a leitura do % que o botão disparou.
    await pollStatus(1000, (s) => !s.importing && !s.probing, drawStatus, { maxMs: 10 * 60 * 1000, maxFails: 30 });
    await loadAll();
  } catch (err) {
    showError(`Não consegui atualizar: ${err.message}`);
  } finally {
    refreshing = false;
    btn.disabled = false;
    btn.textContent = 'atualizar agora';
  }
}

$('refresh').addEventListener('click', refreshNow);
window.addEventListener('popstate', () => {
  const q = new URLSearchParams(location.search).get('ym');
  state.ym = YM_RE.test(q ?? '') ? q : thisYm;
  // A chave não volta com o histórico: a entrada restaurada ganha a escolha atual (withTokens).
  if (tokensFromSearch(location.search) !== state.tokens) history.replaceState(null, '', withTokens(location.search, state.tokens));
  const account = accountFromSearch(location.search);
  if (account !== state.account) {
    state.account = account;
    loadAll();
  } else {
    loadMonth();
  }
  switchTab(tabFromSearch(location.search));
});

switchTab(state.tab);

const gate = await firstImportGate();
const loaded = await loadAll();
// A primeira importação falhou: a tela abre com o que já está no banco e diz por quê.
if (loaded && gate && !gate.firstImportDone && gate.lastImportError) {
  showError(`A importação dos transcripts falhou: ${gate.lastImportError}. Os números podem estar incompletos; o botão "atualizar agora" tenta de novo.`);
}
