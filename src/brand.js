// Nome e ícones que a tela mostra. O repositório só traz os genéricos; a marca de cada instalação vem do .env
// (BRAND_NAME e BRAND_DIR) e fica fora do git.
import fs from 'node:fs';
import path from 'node:path';

// O mesmo texto está no public/index.html: é por ele que o servidor acha onde pôr o BRAND_NAME.
export const DEFAULT_BRAND = 'claudio-stats';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function brandHtml(html, name = DEFAULT_BRAND) {
  const safe = name.replace(/[&<>"']/g, (c) => ENTITIES[c]);
  return html.replaceAll(DEFAULT_BRAND, () => safe);
}

// O icone.svg do BRAND_DIR, ou null quando não há um: aí vale o genérico de public/.
export function brandIcon(dir) {
  if (!dir) return null;
  const file = path.join(dir, 'icone.svg');
  return fs.existsSync(file) ? file : null;
}
