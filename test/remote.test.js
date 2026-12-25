import test from 'node:test';
import assert from 'node:assert/strict';
import { Remote, statusText } from '../src/remote.js';
import { Telegram } from '../src/telegram.js';

const NOW = 1.8e12;
const me = { id: 42 }, chat = { id: 42, type: 'private' };
let seq = 0;
const msg = (text, over = {}) => ({ update_id: ++seq, message: { from: me, chat, text, date: NOW / 1000 - 1, ...over } });
const tap = (data, over = {}) => ({ update_id: ++seq, callback_query: { id: 'q', from: me, message: { message_id: 5, chat }, data, ...over } });

function setup({ status = 'running', open = ['ETHUSDT'] } = {}) {
  const sent = [], done = [], polls = [];
  let inbox = [];
  const telegram = new Telegram({ TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_CHAT_ID: '42' }, { retryMs: 1, fetchFn: async (url, o) => {
    const method = url.split('/').at(-1), body = JSON.parse(o.body);
    if (method === 'getUpdates') { polls.push(body); return new Response(JSON.stringify({ ok: true, result: inbox })); }
    if (method !== 'answerCallbackQuery') sent.push(body);
    return new Response(JSON.stringify({ ok: true, result: {} }));
  } });
  const engine = {
    state: { status }, log() {},
    snapshot: () => ({ status: engine.state.status, config: { mode: 'testnet' }, risk: { dayPnl: 1, lock: null }, totalPnl: 2, tradeCount: 3, balance: null, error: null,
      coins: open.map((symbol) => ({ symbol, price: 2000, pending: false, position: { price: 1900, stop: 1800, pnl: 0.5 } })) }),
    async start() { done.push('start'); }, async stop() { done.push('stop'); }, async panic() { done.push('panic'); },
  };
  const remote = new Remote({ telegram, engine });
  const push = async (at, ...u) => { inbox = u; await remote.poll(() => at); };
  return { remote, engine, sent, done, polls, push };
}
const yes = (sent) => sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data;

test('tombol menjalankan perintah; /start hanya menampilkan menu', async () => {
  const { push, done, sent, polls } = setup();
  await push(NOW, msg('/start'));
  assert.deepEqual(done, []);
  assert.ok(sent[0].reply_markup.keyboard);
  await push(NOW, msg('Status'));
  assert.match(sent[1].text, /TESTNET\] Berjalan[\s\S]*ETHUSDT: \+0,50 USDT/);
  await push(NOW, msg('Hentikan'));
  assert.deepEqual(done, ['stop']);
  const last = setup({ status: 'stopped' });
  await last.push(NOW, msg('Mulai bot'));
  assert.deepEqual(last.done, ['start']);
  assert.ok(polls.at(-1).offset > 1); // perintah lama tidak diambil lagi
});

test('orang lain, grup, dan pesan terusan diabaikan tanpa balasan', async () => {
  const { push, done, sent } = setup();
  const other = { id: 99 };
  await push(NOW, msg('Hentikan', { from: other, chat: { id: 99, type: 'private' } }), msg('Hentikan', { chat: { id: -5, type: 'group' } }),
    msg('Hentikan', { from: other }), msg('Hentikan', { forward_origin: {} }));
  await push(NOW, msg('Tutup semua posisi'));
  const data = yes(sent);
  await push(NOW, tap(data, { from: other }), tap(data, { message: { message_id: 5, chat: { id: -5, type: 'group' } } }), tap(data, { message: undefined }));
  assert.deepEqual(done, []);
  assert.equal(sent.length, 1);
});

test('tutup semua butuh konfirmasi, sekali pakai, dan hangus dalam 60 detik', async () => {
  const { push, done, sent } = setup();
  await push(NOW, msg('Tutup semua posisi'));
  assert.deepEqual(done, []);
  const late = yes(sent);
  await push(NOW + 61_000, tap(late));
  assert.match(sent.at(-1).text, /kedaluwarsa/);
  await push(NOW, msg('Tutup semua posisi'));
  const ok = yes(sent);
  await push(NOW, tap('ya:palsu'), tap(ok), tap(ok));
  assert.deepEqual(done, ['panic']);
  await push(NOW, msg('Tutup semua posisi'));
  const cancel = yes(sent);
  await push(NOW, tap(cancel.replace('ya', 'batal')), tap(cancel));
  assert.deepEqual(done, ['panic']);
});

test('perintah lama diabaikan dengan satu penjelasan', async () => {
  const { push, done, sent } = setup();
  const old = { date: NOW / 1000 - 600 };
  await push(NOW, msg('Hentikan', old), msg('Tutup semua posisi', old));
  assert.deepEqual(done, []);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /diabaikan/);
});

test('kegagalan perintah dikabarkan, dan perintah berikutnya tetap jalan', async () => {
  const { push, engine, done, sent } = setup({ status: 'stopped' });
  engine.start = async () => { throw new Error('API key salah'); };
  await push(NOW, msg('Mulai bot'), msg('Status'));
  assert.deepEqual(sent.map((x) => x.text.split('\n')[0]), ['Gagal: API key salah', 'Tembus [TESTNET] Berhenti']);
  assert.deepEqual(done, []);
});

test('kendali mati untuk chat grup, tanpa pengaturan, atau kalau dimatikan', () => {
  const make = (id, enabled) => new Remote({ telegram: new Telegram({ TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_CHAT_ID: id }), engine: {}, enabled }).enabled;
  assert.deepEqual([make('42'), make('-10042'), make(''), make('42', false)], [true, false, false, false]);
});

test('status menyebut gangguan dan kunci risiko', () => {
  const t = statusText({ status: 'running', config: { mode: 'paper' }, coins: [], risk: { dayPnl: -10, lock: { reason: 'Batas rugi harian' } }, error: 'putus', totalPnl: 0, tradeCount: 0, balance: 5 });
  assert.match(t, /GANGGUAN: putus\nEntry dikunci: Batas rugi harian/);
});

test('status menampilkan jarak hanya saat bot mencari entry', () => {
  const base = { config: { mode: 'paper', tzOffsetMin: 420 }, risk: { dayPnl: 0, lock: null }, error: null, totalPnl: 0, tradeCount: 0, balance: 5, nextCheck: Date.UTC(2026, 0, 1, 16),
    coins: [{ symbol: 'A', signal: { buyPct: 2.345 } }, { symbol: 'B', signal: { buyPct: -1 } }] };
  assert.match(statusText({ ...base, status: 'running' }), /A: perlu naik 2,3[45]%\nB: sudah di atas batas.*\nDicek lagi pukul 23\.00/);
  assert.doesNotMatch(statusText({ ...base, status: 'draining' }), /perlu naik/);
});
