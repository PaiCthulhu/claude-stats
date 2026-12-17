import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readLines } from '../src/ingest/lineReader.js';
import { tmpDir } from './helpers.js';

async function collect(gen) {
  const out = [];
  for await (const x of gen) out.push(x);
  return out;
}

test('linha de 3 MB entre duas curtas, chunk pequeno', async () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, 'a.jsonl');
    const big = 'x'.repeat(3 * 1024 * 1024);
    fs.writeFileSync(f, `{"a":1}\n${big}\n{"b":2}\n`);
    const lines = await collect(readLines(f, 0, { chunkSize: 65536 }));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].line.toString(), '{"a":1}');
    assert.equal(lines[1].line.length, big.length);
    assert.equal(lines[2].end, fs.statSync(f).size);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bytes finais sem quebra de linha não são entregues', async () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, 'a.jsonl');
    fs.writeFileSync(f, '{"x":1}\n{"a":');
    const lines = await collect(readLines(f, 0));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].end, 8);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('começa do startOffset', async () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, 'a.jsonl');
    fs.writeFileSync(f, 'um\ndois\ntres\n');
    const lines = await collect(readLines(f, 3));
    assert.deepEqual(lines.map((l) => l.line.toString()), ['dois', 'tres']);
    assert.equal(lines[0].end, 8);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
