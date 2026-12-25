import test from 'node:test';
import assert from 'node:assert/strict';
import { Telegram } from '../src/telegram.js';

const env = { TELEGRAM_BOT_TOKEN: '123:RAHASIA', TELEGRAM_CHAT_ID: '42' };
const reply = (status, body) => new Response(JSON.stringify(body), { status });

test('pesan terkirim berurutan dan gangguan sementara dicoba lagi', async () => {
  const got = [];
  let n = 0;
  const t = new Telegram(env, { retryMs: 1, fetchFn: async (url, o) => {
    n += 1;
    if (n === 1) throw new Error('jaringan');
    if (n === 2) return reply(429, { ok: false, parameters: { retry_after: 0 } });
    got.push(JSON.parse(o.body));
    return reply(200, { ok: true, result: {} });
  } });
  t.notify('satu'); t.notify('dua');
  await t.sending;
  assert.deepEqual(got, [{ chat_id: '42', text: 'satu' }, { chat_id: '42', text: 'dua' }]);
  assert.equal(t.error, null);
});

test('token salah: tidak diulang, dan token tidak bocor di pesan error', async () => {
  let n = 0;
  const t = new Telegram(env, { fetchFn: async () => { n += 1; return reply(401, { ok: false, description: 'Unauthorized' }); } });
  t.notify('x');
  await t.sending;
  assert.equal(n, 1);
  assert.equal(t.error, 'Token bot Telegram salah');
  assert.ok(!JSON.stringify(t.status()).includes('RAHASIA'));
});

test('tanpa pengaturan: diam, dan tes manual menjelaskan apa yang kurang', async () => {
  const t = new Telegram({}, { fetchFn: () => assert.fail('tidak boleh mengirim') });
  t.notify('x');
  assert.equal(t.sending, null);
  await assert.rejects(t.send('x'), /belum diisi/);
});

test('daftar chat diringkas tanpa duplikat', async () => {
  const chat = { id: 7, first_name: 'Budi' };
  const t = new Telegram(env, { fetchFn: async () => reply(200, { ok: true, result: [{ message: { chat } }, { message: { chat } }, {}] }) });
  assert.deepEqual(await t.recentChats(), [{ id: '7', name: 'Budi', username: null }]);
});

test('chat ID yang bukan angka ditolak dengan penjelasan', async () => {
  const t = new Telegram({ ...env, TELEGRAM_CHAT_ID: 'https://web.telegram.org/a/' }, { fetchFn: () => assert.fail('tidak boleh mengirim') });
  assert.equal(t.configured, false);
  await assert.rejects(t.send('x'), /harus berupa angka/);
  assert.equal(new Telegram({ ...env, TELEGRAM_CHAT_ID: '-10012' }).configured, true);
});
