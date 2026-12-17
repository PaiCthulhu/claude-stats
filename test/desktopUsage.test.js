import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, getMeta } from '../src/db.js';
import { importDesktopUsage } from '../src/ingest/desktopUsage.js';

function withEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-stats-du-'));
  const db = openDb(path.join(dir, 'stats.db'));
  const file = path.join(dir, 'plan-usage-history.json');
  let n = 0;
  const write = (obj, raw) => {
    fs.writeFileSync(file, raw ?? JSON.stringify(obj));
    n += 1;
    fs.utimesSync(file, new Date(1_700_000_000_000 + n * 10_000), new Date(1_700_000_000_000 + n * 10_000));
  };
  try {
    fn({ db, file, write });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const history = {
  version: 2,
  samples: [
    { t: 1790000000000, org: 'x', u: { fh: 12, sd: 40, xu: 1.5 } },
    { t: 1790000060000, org: 'x', u: { fh: 13, sd: 40, xu: 0 } },
    { t: 1790000120000, org: 'x', u: { fh: 14, sd: 41 } },
  ],
};
const rows = (db) => db.prepare('SELECT * FROM usage_samples ORDER BY t').all().map((r) => ({ ...r }));

test('importa 3 amostras; sem xu fica null; o org é gravado', () => {
  withEnv(({ db, file, write }) => {
    write(history);
    assert.deepEqual(importDesktopUsage(db, file), { samples: 3, skipped: false, skippedSamples: 0 });
    const r = rows(db);
    assert.equal(r.length, 3);
    assert.deepEqual([r[0].source, r[0].t, r[0].session_pct, r[0].week_pct, r[0].extra], ['desktop', 1790000000000, 12, 40, 1.5]);
    assert.equal(r[1].extra, 0);
    assert.equal(r[2].extra, null);
    assert.equal(r[0].org, 'x');
    assert.equal(getMeta(db, 'desktopUsageMtime'), fs.statSync(file).mtimeMs);
  });
});

test('amostra sem t entre duas boas é pulada e contada, sem desfazer o arquivo', () => {
  withEnv(({ db, file, write }) => {
    write({
      version: 2,
      samples: [
        { t: 1790000000000, u: { fh: 1, sd: 10 } },
        { u: { fh: 2, sd: 11 } },
        { t: 1790000120000, u: { fh: 3, sd: 12 } },
      ],
    });
    assert.deepEqual(importDesktopUsage(db, file), { samples: 2, skipped: false, skippedSamples: 1 });
    assert.deepEqual(rows(db).map((r) => r.week_pct), [10, 12]);
    assert.equal(getMeta(db, 'desktopUsageMtime'), fs.statSync(file).mtimeMs);
  });
});

test('t não numérico e amostra sem u também são pulados', () => {
  withEnv(({ db, file, write }) => {
    write({
      version: 2,
      samples: [
        { t: '1790000000000', u: { fh: 1, sd: 10 } },
        { t: 1790000060000 },
        null,
        { t: 1790000120000, u: { fh: 3, sd: 12 } },
      ],
    });
    assert.deepEqual(importDesktopUsage(db, file), { samples: 1, skipped: false, skippedSamples: 3 });
  });
});

test('reimportar com mtime diferente continua com 3 linhas', () => {
  withEnv(({ db, file, write }) => {
    write(history);
    importDesktopUsage(db, file);
    write(history);
    assert.equal(importDesktopUsage(db, file).skipped, false);
    assert.equal(rows(db).length, 3);
  });
});

test('mtime igual pula; null e ausente pulam', () => {
  withEnv(({ db, file, write }) => {
    assert.deepEqual(importDesktopUsage(db, null), { samples: 0, skipped: true });
    assert.deepEqual(importDesktopUsage(db, file), { samples: 0, skipped: true });
    write(history);
    importDesktopUsage(db, file);
    assert.deepEqual(importDesktopUsage(db, file), { samples: 0, skipped: true });
  });
});

test('version diferente de 2 lança citando a versão, sem meta', () => {
  withEnv(({ db, file, write }) => {
    write({ version: 3, samples: [] });
    assert.throws(() => importDesktopUsage(db, file), /3/);
    assert.equal(getMeta(db, 'desktopUsageMtime'), null);
  });
});

test('JSON inválido lança citando o caminho, sem gravar nem atualizar a meta', () => {
  withEnv(({ db, file, write }) => {
    write(null, 'nope{');
    assert.throws(() => importDesktopUsage(db, file), (e) => e.message.includes(file));
    assert.deepEqual(rows(db), []);
    assert.equal(getMeta(db, 'desktopUsageMtime'), null);
  });
});

test('reimportar com org preenche as amostras antigas e zera a conta delas', () => {
  withEnv(({ db, file, write }) => {
    write({ version: 2, samples: history.samples.map(({ org, ...s }) => s) });
    importDesktopUsage(db, file);
    db.prepare("UPDATE usage_samples SET account = 'a'").run();
    write(history);
    assert.equal(importDesktopUsage(db, file).samples, 0);
    const r = rows(db);
    assert.deepEqual(r.map((x) => [x.org, x.account]), [['x', null], ['x', null], ['x', null]]);
  });
});

test('primeira importação depois da migração ignora o atalho do mtime uma vez', () => {
  withEnv(({ db, file, write }) => {
    write({ version: 2, samples: history.samples.map(({ org, ...s }) => s) });
    importDesktopUsage(db, file);
    db.prepare("DELETE FROM meta WHERE key = 'desktopOrgV1'").run();
    fs.writeFileSync(file, JSON.stringify(history));
    const st = fs.statSync(file);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'desktopUsageMtime'").run(JSON.stringify(st.mtimeMs));
    importDesktopUsage(db, file);
    assert.equal(rows(db)[0].org, 'x');
    assert.equal(importDesktopUsage(db, file).skipped, true);
  });
});
