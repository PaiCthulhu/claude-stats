// Contexto das visões: as contas do accounts.json, a linha do tempo e o cfg de cada visão. O cfg de visão é o cfg
// global com plans/weekReset da conta, mais view/viewKind/timeline/rateViews; aggregate.js e metrics.js o recebem no
// lugar do cfg global. Os caches de aggregate.js dependem da identidade do cfg (e a taxa, da do rateViews), por isso
// cada cfg de visão é memoizado até a linha do tempo mudar.
import { readHistory, buildTimeline, timelineKey } from './accountHistory.js';
import { accountIdFor, APIKEY_VIEW, ALL_VIEW } from './accounts.js';

// Semana de domingo a sábado: a da visão Todas e da visão API key (que não tem reset semanal próprio).
export const SUNDAY_RESET = { weekday: 7, time: '00:00' };

export function createContext({ cfg, accounts, api = null, historyFile }) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  let entries = [];
  let memo = new Map();
  let rateViews = null; // a lista de cfgs das contas, uma só por geração do memo (ver sharedRateViews)
  // A conta api sem timezone no ciclo herda o fuso do config.json.
  const apiAccount = api ? { ...api, cycle: { ...api.cycle, timezone: api.cycle.timezone ?? cfg.timezone } } : null;
  const ctx = { cfg, accounts, api: apiAccount, historyFile, timeline: [] };

  function build(id) {
    if (id === ALL_VIEW) {
      // Todas as contas e a API key: a semana é a de domingo, sem plano próprio. As partes são os cfgs memoizados.
      const parts = ctx.views().map((x) => ({
        id: x,
        label: ctx.labelOf(x),
        kind: x === APIKEY_VIEW ? 'apikey' : 'account',
        cfg: ctx.viewCfg(x),
      }));
      return {
        ...cfg,
        plans: [],
        weekReset: SUNDAY_RESET,
        view: id,
        viewKind: 'all',
        timeline: ctx.timeline,
        parts,
        rateViews: sharedRateViews(),
      };
    }
    const acc = byId.get(id);
    if (id === APIKEY_VIEW) {
      return {
        ...cfg,
        plans: [],
        weekReset: SUNDAY_RESET,
        view: id,
        viewKind: 'apikey',
        timeline: ctx.timeline,
        api: ctx.api,
      };
    }
    return {
      ...cfg,
      plans: acc ? acc.plans : [],
      weekReset: acc ? acc.weekReset : cfg.weekReset,
      view: id,
      viewKind: 'account',
      timeline: ctx.timeline,
    };
  }

  ctx.reload = () => {
    entries = readHistory(historyFile);
    const timeline = buildTimeline(entries, (e) => accountIdFor(accounts, e));
    if (timelineKey(timeline) !== timelineKey(ctx.timeline) || memo.size === 0) {
      ctx.timeline = timeline;
      memo = new Map();
      rateViews = null;
    }
  };

  // Contas configuradas, depois as desconhecidas que aparecem na linha do tempo, e por fim a visão API key.
  ctx.views = () => {
    const ids = accounts.map((a) => a.id);
    for (const s of ctx.timeline) if (!ids.includes(s.account)) ids.push(s.account);
    return [...ids, APIKEY_VIEW];
  };

  ctx.viewCfg = (id) => {
    let v = memo.get(id);
    if (!v) {
      v = build(id);
      memo.set(id, v);
      if (v.viewKind === 'account') v.rateViews = sharedRateViews();
    }
    return v;
  };

  // A taxa do % estimado junta as janelas de todas as contas, cada uma com o próprio cfg. Toda visão de conta e a Todas
  // recebem a mesma lista (o mesmo array), e o cache da taxa em aggregate.js é por ela: a taxa sai uma vez, não uma vez
  // por visão. O array entra no lugar antes de ser preenchido, porque o viewCfg de cada conta volta a pedi-lo.
  function sharedRateViews() {
    if (!rateViews) {
      rateViews = [];
      rateViews.push(...ctx.views().filter((x) => x !== APIKEY_VIEW).map((x) => ctx.viewCfg(x)));
    }
    return rateViews;
  }

  ctx.activeView = () => ctx.timeline.at(-1)?.account ?? accounts[0]?.id ?? APIKEY_VIEW;
  ctx.timelineKey = () => timelineKey(ctx.timeline);
  ctx.accountById = (id) => byId.get(id) ?? null;

  // Rótulo para a tela: o label do accounts.json, "API key", ou o e-mail visto por último para a conta desconhecida.
  ctx.labelOf = (id) => {
    if (id === ALL_VIEW) return 'Todas as contas';
    if (id === APIKEY_VIEW) return ctx.api?.label ?? 'API key';
    const acc = byId.get(id);
    if (acc) return acc.label;
    const seen = entries.filter((e) => accountIdFor(accounts, e) === id && e.email).at(-1);
    return seen?.email ?? id;
  };

  ctx.reload();
  return ctx;
}
