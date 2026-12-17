// Monta o mod `barras-uso` numa pasta. Quem chama é o herdr-setup, pelo herdr/setup.json: ele passa uma pasta vazia e
// instala o resultado. Aqui só se copia herdr/mod/barras-uso/ e se junta o que é da máquina e sai do .env, por isso fora
// do git: a URL do serviço, no config.json, e os ícones dos produtos que existirem no BRAND_DIR.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';

const ROOT = path.dirname(import.meta.dirname);
const ICONS = ['claude', 'codex'];

function readEnvFile() {
  try {
    return parseEnv(fs.readFileSync(path.join(ROOT, '.env'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return {};
  }
}

function serviceUrl(fromFile) {
  const port = Number(process.env.PORT ?? fromFile.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT inválida ou ausente no .env: ${process.env.PORT ?? fromFile.PORT}`);
  }
  const host = process.env.HOST ?? fromFile.HOST ?? '127.0.0.1';
  return `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
}

// Copia <BRAND_DIR>/<produto>.svg para icones/ e devolve os nomes copiados.
function copyIcons(fromFile, destino) {
  const dir = process.env.BRAND_DIR ?? fromFile.BRAND_DIR;
  if (!dir) return [];
  const from = (name) => path.join(path.resolve(ROOT, dir), `${name}.svg`);
  const found = ICONS.filter((name) => fs.existsSync(from(name)));
  for (const name of found) fs.cpSync(from(name), path.join(destino, 'icones', `${name}.svg`));
  return found;
}

try {
  const { values } = parseArgs({ options: { destino: { type: 'string' } } });
  if (!values.destino) throw new Error('faltou --destino <pasta>');
  const fromFile = readEnvFile();
  const url = serviceUrl(fromFile);
  fs.cpSync(path.join(ROOT, 'herdr', 'mod', 'barras-uso'), values.destino, { recursive: true });
  fs.writeFileSync(path.join(values.destino, 'config.json'), `${JSON.stringify({ url, icons: copyIcons(fromFile, values.destino) }, null, 2)}\n`);
} catch (err) {
  console.error(`erro: ${err.message}`);
  process.exit(1);
}
