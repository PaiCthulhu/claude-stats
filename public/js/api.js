// Cliente da API local. Erros viram Error com a mensagem do servidor.
async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // corpo vazio ou não-JSON: cai na mensagem genérica abaixo
  }
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status} em ${url}`);
  return body;
}

// account: id da visão escolhida no seletor; null = a conta ativa (o servidor decide).
const withAccount = (url, account) =>
  (account ? `${url}${url.includes('?') ? '&' : '?'}account=${encodeURIComponent(account)}` : url);

export const getSummary = (account) => getJson(withAccount('/api/summary', account));
export const getMonth = (ym, account) => getJson(withAccount(`/api/month?ym=${encodeURIComponent(ym)}`, account));
export const getDay = (date, account) => getJson(withAccount(`/api/day?date=${encodeURIComponent(date)}`, account));
export const getWeek = (key, account) => getJson(withAccount(`/api/week?key=${encodeURIComponent(key)}`, account));
export const getStatus = () => getJson('/api/status');
export const getAccounts = () => getJson('/api/accounts');

// 202 = começou; 409 = já havia uma importação rodando. Os dois levam a acompanhar o status.
export async function postRefresh() {
  const res = await fetch('/api/refresh', { method: 'POST' });
  if (res.status !== 202 && res.status !== 409) throw new Error(`HTTP ${res.status} em /api/refresh`);
  return res.status === 202;
}
export const getTimeline = (gran, range, account) =>
  getJson(withAccount(`/api/timeline?gran=${encodeURIComponent(gran)}&range=${encodeURIComponent(range)}`, account));

// Libera o probe suspenso pelo disjuntor.
export async function postProbeResume() {
  const res = await fetch('/api/probe/resume', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status} em /api/probe/resume`);
}
