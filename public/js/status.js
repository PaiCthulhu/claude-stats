// Regras da barra de status e do overlay da primeira importação. ESM puro, sem DOM (testável com node --test).

// O overlay sai quando a importação parou e terminou bem ou falhou. Com falha, a tela mostra o erro em vez de
// ficar em "preparando" para sempre.
export function firstImportSettled(s) {
  return !s.importing && (s.firstImportDone === true || Boolean(s.lastImportError));
}

// Fontes opcionais: o erro delas aparece na barra, sem bloquear nada.
const OPTIONAL_SOURCES = [
  ['statsCache', 'erro no stats-cache'],
  ['desktop', 'erro no histórico do Desktop'],
  ['accounts', 'erro ao ler as contas'],
  ['statusline', 'erro nas leituras da statusline'],
];

// Disjuntores armados, um por pasta do Claude: [{ where, t, reason }]. O serviço também importa esta função
// (src/usageBars.js): mudança aqui só chega ao GET /api/bars depois do restart dele.
export function probeHalts(s) {
  return [
    ['pasta principal', s.probeHalted],
    ['pasta side', s.probeHaltedSide],
  ].filter(([, halt]) => halt).map(([where, halt]) => ({ where, ...halt }));
}

// Avisos de erro da barra de status, na ordem em que aparecem: { text, title }.
export function statusErrors(s) {
  const out = [];
  if (s.lastImportError) out.push({ text: 'erro na importação', title: s.lastImportError });
  for (const [key, text] of OPTIONAL_SOURCES) {
    const e = s.importErrors?.[key];
    if (e) out.push({ text, title: e });
  }
  for (const w of s.accountWarnings ?? []) out.push({ text: 'aviso de conta', title: w });
  if (s.lastProbeError) out.push({ text: 'erro ao ler o %', title: s.lastProbeError });
  return out;
}
