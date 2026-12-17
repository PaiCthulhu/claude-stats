// Atribuição: decide a visão de cada resposta e de cada leitura do %. Resposta por API key (auth efetiva) vai para
// 'apikey'; com a org da credencial (credential_org do transcript), para a conta dela; sem org, dentro de uma janela da
// side, para a conta que estava lá (sideSessions.js); as outras, para a conta ativa no horário dela pela linha do tempo.
// A org vem antes da janela porque a janela tem buracos: a statusline que a grava não roda enquanto a sessão só espera
// um subagente. O week da resposta é recalculado com o reset semanal da visão. Leitura do Desktop
// vai pelo org que traz; sem org, pela linha do tempo. Leitura do probe já chega com a conta lida na hora; sem ela,
// linha do tempo. A da side e a da statusline também chegam com a conta, e sem ela ficam sem atribuição.
// '' marca "não deu para atribuir" e só volta ao passo incremental se a janela da sessão mudar; fora
// isso, só ao completo, quando a timeline, as contas ou o fuso mudam.
import { getMeta, setMeta, deleteMeta, EFFECTIVE_AUTH } from './db.js';
import { accountAt } from './accountHistory.js';
import { accountIdFor, APIKEY_VIEW } from './accounts.js';
import { sideAccountAt } from './sideSessions.js';
import { weekKey } from './time.js';

const ATTR_KEY = 'attrKey';
// Fontes que já chegam com a conta da leitura.
const WITH_ACCOUNT = new Set(['probe', 'probe-side', 'statusline']);
// { sessão: "<n>:<último to>" } da última passada. A statusline grava depois da resposta, então a janela costuma chegar
// quando a resposta já foi atribuída: sessão com valor diferente (ou que sumiu das janelas) é reprocessada.
const ATTR_SIDE_KEYS = 'attrSideKeys';

const windowKeys = (side) =>
  new Map([...(side?.windows ?? [])].map(([id, list]) => [id, `${list.length}:${list.at(-1).to}`]));

// { org: conta }. Org de mais de uma conta (dois membros do mesmo time) não decide nada.
function accountsByOrg(accounts) {
  const byOrg = new Map();
  for (const { id, match } of accounts) {
    if (match.orgUuid) byOrg.set(match.orgUuid, byOrg.has(match.orgUuid) ? null : id);
  }
  return byOrg;
}

function keyOf(ctx, side) {
  const views = ctx.views().map((id) => {
    const v = ctx.viewCfg(id);
    return [id, v.weekReset.weekday, v.weekReset.time];
  });
  const orgs = ctx.accounts.map((a) => [a.id, a.match.orgUuid, a.match.accountUuid, a.match.email]);
  const base = [ctx.timelineKey(), ctx.cfg.timezone, views, orgs];
  // Sem side a chave fica como sempre foi, para a atualização não disparar uma passada completa.
  return JSON.stringify(side ? [...base, side.key] : base);
}

export function attribute(db, ctx, side = null) {
  const key = keyOf(ctx, side);
  const full = getMeta(db, ATTR_KEY) !== key;
  const known = new Set(ctx.views());
  const weekOf = (account, ts) => weekKey(ts, account ? ctx.viewCfg(account) : ctx.cfg);

  const byOrg = accountsByOrg(ctx.accounts);
  const sideKeys = windowKeys(side);
  const seen = new Map(Object.entries(getMeta(db, ATTR_SIDE_KEYS) ?? {}));
  const changed = full
    ? []
    : [...new Set([...seen.keys(), ...sideKeys.keys()])].filter((id) => seen.get(id) !== sideKeys.get(id));
  // A lista vai como um JSON só: no primeiro uso pode passar do limite de variáveis do SQLite.
  const bySession = changed.length ? ' OR r.session_id IN (SELECT value FROM json_each(?))' : '';
  const respRows = db
    .prepare(
      `SELECT r.id, r.ts, r.session_id, r.account, r.org, ${EFFECTIVE_AUTH} AS auth FROM responses r LEFT JOIN sessions s ON s.session_id = r.session_id
        WHERE ${full ? '1' : `r.account IS NULL OR ((${EFFECTIVE_AUTH} = 'key') <> (r.account = 'apikey'))${bySession}`}`,
    )
    .all(...(changed.length ? [JSON.stringify(changed)] : []));
  const sampleRows = db
    .prepare(
      `SELECT source, t, org, account FROM usage_samples
        WHERE ${full ? '1' : 'account IS NULL'}`,
    )
    .all();

  // Antes da primeira reimportação do Desktop com org, a amostra sem org pode ser de qualquer conta: pela timeline
  // ela cairia na conta ativa (no boot logo depois de uma troca, inflando o % dela). Fica sem conta até lá.
  const desktopReady = getMeta(db, 'desktopOrgV1') === true;
  const updResp = db.prepare('UPDATE responses SET account = ?, week = ? WHERE id = ?');
  const updSample = db.prepare('UPDATE usage_samples SET account = ? WHERE source = ? AND t = ?');
  let responses = 0;
  let samples = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of respRows) {
      const account = r.auth === 'key'
        ? APIKEY_VIEW
        : (byOrg.get(r.org) ?? sideAccountAt(side, r.session_id, r.ts) ?? accountAt(ctx.timeline, r.ts) ?? '');
      updResp.run(account, weekOf(account, r.ts), r.id);
      responses++;
    }
    for (const s of sampleRows) {
      let account;
      if (WITH_ACCOUNT.has(s.source) && s.account && known.has(s.account)) account = s.account;
      else if (s.org) account = accountIdFor(ctx.accounts, { orgUuid: s.org }) ?? '';
      // A side e a statusline podem não ser da conta ativa: sem conta conhecida nem org, nunca caem na linha do tempo.
      else if (s.source === 'probe-side' || s.source === 'statusline') account = '';
      else if (s.source === 'desktop' && !desktopReady) account = null;
      else account = accountAt(ctx.timeline, s.t) ?? '';
      if (account !== s.account) updSample.run(account, s.source, s.t);
      samples++;
    }
    setMeta(db, ATTR_KEY, key);
    if (side) setMeta(db, ATTR_SIDE_KEYS, Object.fromEntries(sideKeys));
    else deleteMeta(db, ATTR_SIDE_KEYS);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const unknownOrgSamples = db
    .prepare("SELECT COUNT(*) AS n FROM usage_samples WHERE account = '' AND org IS NOT NULL")
    .get().n;
  return { full, responses, samples, unknownOrgSamples };
}
