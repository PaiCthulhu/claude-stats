import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { importStatusline } from '../src/ingest/statuslineLimits.js';
import { tmpDir, testCtx } from './helpers.js';

// Conta a zera segunda 08:00 e a b, quarta 03:00 (São Paulo).
const A_RESET = Date.parse('2026-11-30T11:00:00Z');
const B_RESET = Date.parse('2026-12-02T06:00:00Z');
const at = (iso) => Date.parse(`${iso}-03:00`);

function setup() {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 't.db'));
  const { ctx } = testCtx({ history: [{ t: null, email: 'a@example.com', account: 'a', how: 'seed' }] });
  const main = path.join(dir, 'usage-limits');
  const side = path.join(dir, 'side-usage-limits');
  fs.mkdirSync(main);
  fs.mkdirSync(side);
  const write = (folder, name, body, t) => {
    const file = path.join(folder, `${name}.json`);
    fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify({ rate_limits: body }));
    fs.utimesSync(file, new Date(t), new Date(t));
  };
  const week = (pct, resetMs) => ({ seven_day: { used_percentage: pct, resets_at: resetMs / 1000 } });
  const probe = (account, t, pct) =>
    db.prepare("INSERT INTO usage_samples (source, t, week_pct, account) VALUES ('probe', ?, ?, ?)").run(t, pct, account);
  const run = (dirs = [main, side]) => importStatusline(db, ctx, dirs);
  const rows = () =>
    db.prepare("SELECT account, t, week_pct AS pct FROM usage_samples WHERE source = 'statusline' ORDER BY t").all().map((r) => ({ ...r }));
  return { db, main, side, write, week, probe, run, rows };
}

test('a leitura vai para a conta dona do reset, com a hora do arquivo, e não para a conta ativa', () => {
  const s = setup();
  s.write(s.side, 's1', s.week(13, B_RESET), at('2026-11-26T21:00:01'));
  s.write(s.main, 's2', s.week(9, A_RESET), at('2026-11-27T13:05:59'));
  s.run();
  assert.deepEqual(s.rows(), [
    { account: 'b', t: at('2026-11-26T21:00:01'), pct: 13 },
    { account: 'a', t: at('2026-11-27T13:05:59'), pct: 9 },
  ]);
});

test('arquivo de uma semana que já virou entra na semana dele', () => {
  const s = setup();
  s.write(s.side, 's1', s.week(70, A_RESET - 7 * 86_400_000), at('2026-11-23T00:19:36'));
  s.run();
  assert.deepEqual(s.rows(), [{ account: 'a', t: at('2026-11-23T00:19:36'), pct: 70 }]);
});

test('reset que não é de nenhuma conta é ignorado', () => {
  const s = setup();
  s.write(s.main, 's1', s.week(99, A_RESET + 3_600_000), at('2026-11-27T10:00:00'));
  s.run();
  assert.deepEqual(s.rows(), []);
});

test('arquivo regravado depois do reset que ele cita é ignorado', () => {
  const s = setup();
  s.write(s.main, 's1', s.week(50, A_RESET), at('2026-11-30T09:43:36'));
  s.run();
  assert.deepEqual(s.rows(), []);
});

test('sessão parada que regrava um valor antigo não entra; só vale o que sobe na semana', () => {
  const s = setup();
  s.write(s.main, 's1', s.week(8, B_RESET), at('2026-11-26T13:58:05'));
  s.write(s.main, 's2', s.week(0, B_RESET), at('2026-11-26T14:50:01'));
  s.write(s.main, 's3', s.week(8, B_RESET), at('2026-11-26T14:51:00'));
  s.write(s.main, 's4', s.week(10, B_RESET), at('2026-11-26T14:54:27'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [8, 10]);
});

test('valor que o probe já tinha passado na semana não entra, nem depois de um ajuste para baixo', () => {
  const s = setup();
  s.probe('a', at('2026-11-26T10:00:00'), 40);
  s.probe('a', at('2026-11-26T11:00:00'), 30);
  s.write(s.main, 's1', s.week(40, A_RESET), at('2026-11-26T12:00:00'));
  s.run();
  assert.deepEqual(s.rows(), []);
});

test('reset do limite no meio da semana: depois da queda do probe, a leitura gravada numa resposta volta a entrar', () => {
  const s = setup();
  s.probe('b', at('2026-11-28T16:50:00'), 100);
  s.probe('b', at('2026-11-28T17:05:00'), 1);
  const t = at('2026-11-28T17:16:00');
  s.write(s.side, 's1', { five_hour: { used_percentage: 12, resets_at: (t + 3_600_000) / 1000 }, ...s.week(2, B_RESET) }, t);
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [2]);
});

test('reset do limite no meio da semana: sessão parada que regrava o % de antes continua fora', () => {
  const s = setup();
  s.probe('b', at('2026-11-28T16:50:00'), 100);
  s.probe('b', at('2026-11-28T17:05:00'), 1);
  // A janela de 5h venceu: o five_hour some e o arquivo é regravado com o semanal antigo e data nova.
  s.write(s.side, 's1', s.week(97, B_RESET), at('2026-11-28T19:20:00'));
  s.run();
  assert.deepEqual(s.rows(), []);
});

test('reset do limite no meio da semana: arquivo com a janela de 5h já vencida na data dele vale como regravação', () => {
  const s = setup();
  s.probe('b', at('2026-11-28T16:50:00'), 100);
  s.probe('b', at('2026-11-28T17:05:00'), 1);
  const t = at('2026-11-28T19:20:00');
  s.write(s.side, 's1', { five_hour: { used_percentage: 40, resets_at: (t - 3_600_000) / 1000 }, ...s.week(50, B_RESET) }, t);
  s.run();
  assert.deepEqual(s.rows(), []);
});

test('reset do limite no meio da semana: regravação de um % de antes que nunca entrou fica fora, mesmo acima do maior', () => {
  const s = setup();
  s.probe('b', at('2026-11-28T16:50:00'), 95);
  s.probe('b', at('2026-11-28T17:05:00'), 1);
  // A sessão leu 99% às 16:58, antes do reset, e o arquivo foi regravado sem a janela de 5h antes da importação.
  s.write(s.side, 's1', s.week(99, B_RESET), at('2026-11-28T17:06:00'));
  s.run();
  assert.deepEqual(s.rows(), []);
});

test('a leitura vai gravada como stale quando o arquivo não tem a janela de 5h correndo', () => {
  const s = setup();
  const t = at('2026-11-26T10:00:00');
  s.write(s.main, 's1', s.week(4, A_RESET), t);
  s.write(s.side, 's2', { five_hour: { used_percentage: 9, resets_at: (t + 3_600_000) / 1000 }, ...s.week(5, B_RESET) }, t + 1);
  s.run();
  const rows = s.db.prepare("SELECT account, stale FROM usage_samples WHERE source = 'statusline' ORDER BY t").all();
  assert.deepEqual(rows.map((r) => [r.account, r.stale]), [['a', 1], ['b', null]]);
});

test('dois resets do limite na mesma semana: a statusline conta a partir da segunda queda', () => {
  const s = setup();
  s.probe('b', at('2026-11-27T10:00:00'), 100);
  s.probe('b', at('2026-11-27T11:00:00'), 1);
  s.probe('b', at('2026-11-28T10:00:00'), 50);
  s.probe('b', at('2026-11-28T11:00:00'), 2);
  const t = at('2026-11-28T11:30:00');
  s.write(s.side, 's1', { five_hour: { used_percentage: 9, resets_at: (t + 3_600_000) / 1000 }, ...s.week(4, B_RESET) }, t);
  s.write(s.side, 's2', s.week(49, B_RESET), at('2026-11-28T11:40:00'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [4]);
});

test('leitura da semana anterior não segura a da semana nova', () => {
  const s = setup();
  s.probe('a', at('2026-11-22T10:00:00'), 71);
  s.write(s.side, 's1', s.week(1, A_RESET), at('2026-11-23T11:10:42'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [1]);
});

test('leitura do probe de depois não impede a da statusline de preencher o buraco', () => {
  const s = setup();
  s.probe('b', at('2026-11-30T09:33:37'), 90);
  s.write(s.main, 's1', s.week(62, B_RESET), at('2026-11-28T17:20:08'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [62]);
});

test('rodar de novo não duplica, e o arquivo regravado com valor maior entra como leitura nova', () => {
  const s = setup();
  s.write(s.side, 's1', s.week(34, A_RESET), at('2026-11-29T07:16:20'));
  s.run();
  s.run();
  assert.equal(s.rows().length, 1);
  s.write(s.side, 's1', s.week(50, A_RESET), at('2026-11-29T22:03:04'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [34, 50]);
});

test('troca de plano que zera o % no meio da semana: leitura sem a janela de 5h só entra se passar do maior da semana, para um valor velho do plano anterior não entrar', () => {
  const s = setup();
  // Conta b: o plano novo começou em 06/11; a semana dela vai de quarta 04/11 a quarta 11/11.
  const reset = Date.parse('2026-11-11T06:00:00Z');
  s.probe('b', at('2026-11-06T08:00:00'), 27);
  s.write(s.main, 's1', s.week(27, reset), at('2026-11-06T09:30:00'));
  s.write(s.main, 's2', s.week(5, reset), at('2026-11-06T10:00:00'));
  s.write(s.main, 's3', s.week(31, reset), at('2026-11-07T10:00:00'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [31]);
});

test('arquivo com reset fora do intervalo de datas é pulado sem perder os outros', () => {
  const s = setup();
  s.write(s.main, 's1', { seven_day: { used_percentage: 5, resets_at: 1e13 } }, at('2026-11-26T10:00:00'));
  s.write(s.main, 's2', s.week(4, A_RESET), at('2026-11-26T11:00:00'));
  s.run();
  assert.deepEqual(s.rows().map((r) => r.pct), [4]);
});

test('duas contas com arquivo no mesmo milissegundo ficam as duas', () => {
  const s = setup();
  const t = at('2026-11-26T13:40:01');
  s.write(s.main, 's1', s.week(5, B_RESET), t);
  s.write(s.side, 's2', s.week(8, A_RESET), t);
  s.run();
  s.run();
  assert.deepEqual(s.rows().map((r) => r.account).sort(), ['a', 'b']);
});

test('a leitura não leva a janela de 5h, e o % vai arredondado', () => {
  const s = setup();
  s.write(s.main, 's1', { five_hour: { used_percentage: 60, resets_at: 1 }, ...s.week(27.6, B_RESET) }, at('2026-11-26T22:41:37'));
  s.run();
  const row = s.db.prepare("SELECT session_pct, week_pct FROM usage_samples WHERE source = 'statusline'").get();
  assert.equal(row.session_pct, null);
  assert.equal(row.week_pct, 28);
});

test('pasta ausente, arquivo corrompido e arquivo sem a janela semanal são pulados', () => {
  const s = setup();
  s.write(s.main, 's1', '{ meio de uma escr', at('2026-11-26T10:00:00'));
  s.write(s.main, 's2', { five_hour: { used_percentage: 3, resets_at: 1 } }, at('2026-11-26T10:00:00'));
  s.write(s.main, 's3', s.week(4, A_RESET), at('2026-11-26T10:00:00'));
  s.run([s.main, path.join(s.main, 'nao-existe')]);
  assert.deepEqual(s.rows().map((r) => r.pct), [4]);
});
