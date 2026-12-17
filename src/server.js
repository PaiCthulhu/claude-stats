import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { weekSummary, month, day, week, timeline, listViews } from './aggregate.js';
import { ALL_VIEW } from './accounts.js';
import { brandHtml, brandIcon } from './brand.js';
import { isWeekKey } from './time.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GRANS = new Set(['day', 'week', 'month']);
const RANGES = new Set(['3m', '6m', 'all']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  try {
    Temporal.PlainDate.from(s, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

// ctx (context.js) é opcional: sem ele, a API responde com o cfg global, como antes das contas.
// brand = { name, dir } (brand.js): sem ele, a tela leva o nome e o ícone genéricos.
export function createServer({ db, cfg, ctx = null, jobs, publicDir, bars = null, brand = {}, now = Date.now }) {
  const root = path.resolve(publicDir);

  // ?account=<id> escolhe a visão; sem ele, vale a conta ativa.
  function viewOf(url) {
    if (!ctx) return cfg;
    const id = url.searchParams.get('account') ?? ctx.activeView();
    if (id !== ALL_VIEW && !ctx.views().includes(id)) throw new HttpError(400, 'conta desconhecida');
    return ctx.viewCfg(id);
  }

  function api(req, res, url) {
    const q = url.searchParams;
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /api/status':
        return sendJson(res, 200, jobs.status());
      case 'GET /api/summary':
        return sendJson(res, 200, weekSummary(db, viewOf(url), now()));
      case 'GET /api/month': {
        const ym = q.get('ym') ?? '';
        if (!YM_RE.test(ym)) throw new HttpError(400, 'parâmetro ym inválido (use AAAA-MM)');
        return sendJson(res, 200, month(db, viewOf(url), ym, now()));
      }
      case 'GET /api/day': {
        const date = q.get('date') ?? '';
        if (!validDate(date)) throw new HttpError(400, 'parâmetro date inválido (use AAAA-MM-DD)');
        return sendJson(res, 200, day(db, viewOf(url), date, now()));
      }
      case 'GET /api/week': {
        const key = q.get('key') ?? '';
        const view = viewOf(url);
        if (!validDate(key) || !isWeekKey(key, view)) {
          throw new HttpError(400, 'parâmetro key inválido (use AAAA-MM-DD do dia do reset)');
        }
        return sendJson(res, 200, week(db, view, key, now()));
      }
      case 'GET /api/timeline': {
        const gran = q.get('gran') ?? '';
        const range = q.get('range') ?? '';
        if (!GRANS.has(gran)) throw new HttpError(400, 'parâmetro gran inválido (day|week|month)');
        if (!RANGES.has(range)) throw new HttpError(400, 'parâmetro range inválido (3m|6m|all)');
        return sendJson(res, 200, timeline(db, viewOf(url), { gran, range }, now()));
      }
      case 'GET /api/accounts':
        return sendJson(res, 200, ctx ? listViews(db, ctx, now()) : []);
      case 'GET /api/bars':
        return sendJson(res, 200, bars ? bars() : { t: now(), accounts: [], probeHalts: [] });
      case 'POST /api/refresh': {
        // Importa e lê o % (comando local, não gasta cota). 202 se algum dos dois começou.
        const started = jobs.runImport() === 'started';
        const probe = jobs.requestProbe?.() ?? null;
        return sendJson(res, started || probe === 'started' ? 202 : 409, { started, probe });
      }
      case 'POST /api/probe/resume':
        jobs.resumeProbe();
        return sendJson(res, 200, { resumed: true });
      default:
        throw new HttpError(404, 'rota não encontrada');
    }
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(404, 'não encontrado');
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, 'caminho inválido');
    }
    if (rel === '/') rel = '/index.html';
    else if (rel === '/details') {
      // Rota antiga: a linha do tempo virou aba da página principal.
      const q = url.search.slice(1);
      res.writeHead(302, { Location: `/?tab=timeline${q ? `&${q}` : ''}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (rel.includes('\0')) throw new HttpError(400, 'caminho inválido');

    let file = path.resolve(root, `.${rel}`);
    if (file !== root && !file.startsWith(root + path.sep)) throw new HttpError(404, 'não encontrado');
    if (rel === '/icone.svg') file = brandIcon(brand.dir) ?? file;
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      throw new HttpError(404, 'não encontrado');
    }
    if (!st.isFile()) throw new HttpError(404, 'não encontrado');

    const ext = path.extname(file).toLowerCase();
    const html = ext === '.html' ? Buffer.from(brandHtml(fs.readFileSync(file, 'utf8'), brand.name)) : null;
    const headers = {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Content-Length': html ? html.length : st.size,
    };
    if (html) headers['Cache-Control'] = 'no-store';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    if (html) return res.end(html);
    fs.createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  return http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) api(req, res, url);
      else serveStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}
