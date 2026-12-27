import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Auth } from '../src/auth.js';
import { DEFAULTS } from '../src/config.js';
import { LiveFeed } from '../src/live.js';
import { createApp } from '../src/server.js';

class Socket extends EventTarget {
  constructor(url) { super(); this.url = url; }
  say(s, c) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ data: { s, c } }) })); }
  close() { this.closed = true; this.dispatchEvent(new Event('close')); }
}
const setup = (list = ['BTCUSDT', 'ETHUSDT']) => {
  const sockets = [];
  const coins = { list };
  const feed = new LiveFeed({ symbols: () => coins.list, flushMs: 5, connect: (url) => { const s = new Socket(url); sockets.push(s); return s; } });
  return { feed, sockets, coins };
};

test('satu sambungan dipakai bersama dan ditutup setelah penonton terakhir pergi', async () => {
  const { feed, sockets } = setup();
  const a = [], b = [];
  const offA = feed.watch((x) => a.push(x)), offB = feed.watch((x) => b.push(x));
  assert.equal(sockets.length, 1);
  assert.match(sockets[0].url, /^wss:\/\/data-stream\.binance\.vision\/stream\?streams=btcusdt@miniTicker\/ethusdt@miniTicker$/);
  sockets[0].say('BTCUSDT', '10'); sockets[0].say('BTCUSDT', '11'); sockets[0].say('ETHUSDT', '2');
  await sleep(30);
  assert.deepEqual(a.map((x) => x.prices), [{ BTCUSDT: 11, ETHUSDT: 2 }]);
  assert.equal(b.length, 1);
  offA(); offA();
  assert.ok(!sockets[0].closed);
  offB();
  assert.ok(sockets[0].closed);
  await sleep(20);
  assert.equal(sockets.length, 1); // tidak menyambung lagi tanpa penonton
});

test('ganti daftar koin membuka sambungan baru, data rusak diabaikan', async () => {
  const { feed, sockets, coins } = setup();
  const seen = [];
  const off = feed.watch((x) => seen.push(x));
  sockets[0].dispatchEvent(new MessageEvent('message', { data: 'rusak' }));
  sockets[0].say('BTCUSDT', 'x');
  coins.list = ['SOLUSDT'];
  await sleep(30);
  assert.equal(seen.length, 0);
  assert.equal(sockets.length, 2);
  assert.match(sockets[1].url, /solusdt@miniTicker$/);
  off();
});

test('putus lalu tersambung lagi', async () => {
  const { feed, sockets } = setup();
  const off = feed.watch(() => {});
  sockets[0].close();
  assert.equal(sockets.length, 1);
  await sleep(1100);
  assert.equal(sockets.length, 2);
  off();
});

test('aliran dan riwayat menit butuh login, koin asing ditolak', async (t) => {
  const auth = new Auth(mkdtempSync(join(tmpdir(), 'tembus-live-')));
  const { feed, sockets } = setup();
  const now = Date.now();
  const market = { klines: async () => [{ closeTime: now - 60_000, close: 5 }, { closeTime: now + 60_000, close: 6 }] };
  const app = createApp({ engine: { state: { config: { ...DEFAULTS, symbols: ['BTCUSDT'] } } }, auth, market, live: feed });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const base = `http://127.0.0.1:${app.address().port}/api`;
  for (const path of ['live', 'minutes?symbol=BTCUSDT']) assert.equal((await fetch(`${base}/${path}`)).status, 401);
  assert.equal(sockets.length, 0);
  const headers = { cookie: `bot_session=${await auth.setup('rahasia-panjang')}` };
  assert.equal((await fetch(`${base}/minutes?symbol=DOGEUSDT`, { headers })).status, 400);
  assert.deepEqual((await (await fetch(`${base}/minutes?symbol=BTCUSDT`, { headers })).json()).points, [{ t: now - 60_000, v: 5 }]);
  const stop = new AbortController();
  const res = await fetch(`${base}/live`, { headers, signal: stop.signal });
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  sockets[0].say('BTCUSDT', '7');
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('data:')) text += new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /"prices":\{"BTCUSDT":7\}/);
  stop.abort();
  await sleep(50);
  assert.ok(sockets[0].closed);
});
