import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createServer } from '../src/server.js';
import { DEFAULT_BRAND, brandHtml, brandIcon } from '../src/brand.js';
import { PROJECT_ROOT } from '../src/config.js';
import { tmpDir, testCfg } from './helpers.js';

const PUBLIC = path.join(PROJECT_ROOT, 'public');
const INDEX = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');

async function withServer(t, brand) {
  const db = openDb(path.join(tmpDir(), 't.db'));
  const server = createServer({ db, cfg: testCfg(), jobs: {}, publicDir: PUBLIC, brand });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.close();
    db.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('brandHtml troca o nome no título e na barra, escapado e sem tratar $ como padrão', () => {
  assert.equal(INDEX.split(DEFAULT_BRAND).length - 1, 2);
  const html = brandHtml(INDEX, "<b>$& d'água</b>");
  assert.ok(!html.includes(DEFAULT_BRAND));
  assert.ok(html.includes('<title>&lt;b&gt;$&amp; d&#39;água&lt;/b&gt;</title>'));
});

test('brandIcon: só o icone.svg que existe', () => {
  const dir = tmpDir();
  assert.equal(brandIcon(null), null);
  assert.equal(brandIcon(dir), null);
  fs.writeFileSync(path.join(dir, 'icone.svg'), '<svg/>');
  assert.equal(brandIcon(dir), path.join(dir, 'icone.svg'));
});

test('sem marca, o servidor entrega o nome e o ícone genéricos', async (t) => {
  const base = await withServer(t, undefined);
  assert.equal(await (await fetch(base)).text(), INDEX);
  assert.equal(await (await fetch(`${base}/icone.svg`)).text(), fs.readFileSync(path.join(PUBLIC, 'icone.svg'), 'utf8'));
});

test('com marca, o servidor entrega o nome e o ícone dela, com o tamanho certo', async (t) => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'icone.svg'), '<svg id="meu"/>');
  const base = await withServer(t, { name: 'Estatísticas do Zé', dir });
  const res = await fetch(base);
  const html = await res.text();
  assert.ok(html.includes('<title>Estatísticas do Zé</title>'));
  assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(html));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const icon = await fetch(`${base}/icone.svg`);
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await icon.text(), '<svg id="meu"/>');
});
