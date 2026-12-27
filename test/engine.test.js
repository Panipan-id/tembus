import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ApiError, BinanceClient, MARKET_URL, TESTNET_URL } from '../src/binance.js';
import { TestnetBroker } from '../src/brokers.js';
import { DEFAULTS } from '../src/config.js';
import { Engine } from '../src/engine.js';

const MS = 60_000;
class MemStore {
  constructor(state) { this.state = state; this.list = []; }
  load() { return this.state ? structuredClone(this.state) : null; }
  save(s) { this.state = structuredClone(s); }
  addTrade(t) { this.list.push(t); }
  trades() { return this.list; }
}
class FakeBroker {
  t = 1000 * MS + 1000; p = 100; up = true; sent = []; filled = new Map(); mode = 'ok';
  rules = { step: 0.0001, minNotional: 5, base: 'BTC' };
  async prepare() {}
  now() { return this.t; }
  async price() { return this.p; }
  async balance() { return 1000; }
  async klines(limit) {
    const cur = Math.floor(this.t / MS);
    return Array.from({ length: limit }, (_, i) => {
      const n = cur - limit + 1 + i;
      return { openTime: n * MS, closeTime: (n + 1) * MS - 1, open: this.p, close: this.p + (this.up ? 1 : -1), high: this.p + 1, low: this.p - 1 };
    });
  }
  async order(o) {
    this.sent.push(o);
    if (this.mode === 'lost') throw new ApiError('putus', { ambiguous: true });
    if (this.mode === 'reject') throw new ApiError('ditolak', { code: -2010 });
    const fill = { qty: o.qty ?? o.quote / this.p, quote: o.quote ?? o.qty * this.p, fee: 0, price: this.p };
    this.filled.set(o.clientId, fill);
    if (this.mode === 'filledButCut') throw new ApiError('putus', { ambiguous: true });
    return fill;
  }
  async lookup(o) { return this.filled.get(o.clientId) ?? null; }
}
async function setup(cfg = {}) {
  const sent = [];
  const broker = new FakeBroker();
  const store = new MemStore({ config: { ...DEFAULTS, symbols: ['BTCUSDT'], orderUsdt: 50, strategy: 'fast', interval: '1m', feePct: 0, trendPeriod: 0, takeProfitPct: 3, stopLossPct: 2, ...cfg } });
  const engine = new Engine({ store, makeBroker: () => broker, autoTick: false, notify: (m) => sent.push(m) });
  await engine.start();
  await engine.tick();
  return { broker, store, engine, sent, next: () => { broker.t += MS; return engine.tick(); } };
}

test('tidak entry dari candle lama saat baru dimulai, lalu entry sekali per candle', async () => {
  const { broker, engine, next } = await setup();
  assert.equal(broker.sent.length, 0);
  await next();
  assert.equal(broker.sent.length, 1);
  await engine.tick(); await next();
  assert.equal(broker.sent.length, 1);
});

test('stop loss menjual, mencatat trade, dan menghormati jeda', async () => {
  const { broker, store, engine, next } = await setup();
  await next();
  broker.p = 97.9;
  await engine.tick();
  assert.equal(engine.state.slots.BTCUSDT.position, null);
  assert.equal(store.list[0].exitReason, 'Stop loss');
  assert.ok(Math.abs(store.list[0].pnl + 1.05) < 0.01);
  await next();
  assert.equal(broker.sent.length, 2);
});

test('order terisi tetapi koneksi putus: tidak dibeli dua kali', async () => {
  const { broker, engine, next } = await setup();
  broker.mode = 'filledButCut';
  await assert.rejects(next());
  assert.ok(engine.state.slots.BTCUSDT.pending);
  broker.mode = 'ok';
  await engine.tick();
  assert.equal(broker.sent.length, 1);
  assert.ok(engine.state.slots.BTCUSDT.position);
});

test('order hilang: dibersihkan setelah masa tunggu', async () => {
  const { broker, engine, next } = await setup();
  broker.mode = 'lost';
  await assert.rejects(next());
  await engine.tick();
  assert.ok(engine.state.slots.BTCUSDT.pending);
  broker.t += 11_000;
  await engine.tick();
  assert.equal(engine.state.slots.BTCUSDT.pending, null);
  assert.equal(engine.state.slots.BTCUSDT.position, null);
});

test('jual ditolak: posisi tetap tercatat dan dicoba lagi', async () => {
  const { broker, engine, next } = await setup();
  await next();
  broker.p = 90; broker.mode = 'reject';
  await assert.rejects(engine.tick());
  assert.ok(engine.state.slots.BTCUSDT.position);
  broker.mode = 'ok';
  await engine.tick();
  assert.equal(engine.state.slots.BTCUSDT.position, null);
});

test('berhenti menjaga posisi sampai keluar; stop darurat menjual segera', async () => {
  const a = await setup();
  await a.next(); await a.engine.stop();
  assert.equal(a.engine.state.status, 'draining');
  a.broker.p = 104; await a.engine.tick();
  assert.equal(a.engine.state.status, 'stopped');
  assert.equal(a.store.list[0].exitReason, 'Take profit');
  const b = await setup();
  await b.next(); await b.engine.panic(); await b.engine.tick();
  assert.equal(b.engine.state.status, 'stopped');
  assert.equal(b.store.list[0].exitReason, 'Stop darurat');
});

test('restart menjaga posisi lama tanpa entry baru', async () => {
  const { broker, store, engine, next } = await setup();
  await next(); await engine.stop();
  const again = new Engine({ store, makeBroker: () => broker, autoTick: false });
  await again.restore();
  assert.equal(again.state.status, 'draining');
  broker.p = 97; await again.tick();
  assert.equal(again.state.status, 'stopped');
  assert.equal(store.list.length, 1);
});

test('restart melanjutkan bot yang sedang berjalan, tanpa entry dari candle lama', async () => {
  const { broker, store } = await setup();
  const sent = [];
  broker.t += 10 * MS;
  const again = new Engine({ store, makeBroker: () => broker, autoTick: false, notify: (m) => sent.push(m) });
  await again.restore(); await again.tick();
  assert.equal(again.state.status, 'running');
  assert.match(sent[0], /melanjutkan trading/);
  assert.equal(broker.sent.length, 0);
  broker.t += MS; await again.tick();
  assert.equal(broker.sent.length, 1);
});

test('restart tidak menyalakan bot yang sudah dihentikan', async () => {
  const { broker, store, engine } = await setup();
  await engine.stop();
  const again = new Engine({ store, makeBroker: () => broker, autoTick: false });
  await again.restore();
  assert.equal(again.state.status, 'stopped');
});

test('pengaturan terkunci selama bot berjalan', async () => {
  const { engine } = await setup();
  await assert.rejects(engine.configure({ orderUsdt: 20 }), /Hentikan bot/);
});

test('order testnet: alamat, tanda tangan, dan fee aset dasar benar', async () => {
  let seen;
  const fetchFn = async (url, opt) => {
    seen = { url: new URL(url), opt };
    return new Response(JSON.stringify({ executedQty: '0.001', cummulativeQuoteQty: '50', fills: [{ commission: '0.000001', commissionAsset: 'BTC' }] }));
  };
  const b = new TestnetBroker({ ...DEFAULTS, symbol: 'BTCUSDT' }, {}, new BinanceClient(TESTNET_URL, { key: 'k', secret: 's', fetchFn }));
  b.rules = { step: 0.00001, base: 'BTC' };
  const fill = await b.order({ clientId: 'x', side: 'buy', quote: 50 });
  assert.equal(seen.url.host, 'testnet.binance.vision');
  const [body, sig] = seen.url.search.slice(1).split('&signature=');
  assert.equal(sig, createHmac('sha256', 's').update(body).digest('hex'));
  assert.ok(Math.abs(fill.qty - 0.000999) < 1e-12);
});

test('target profit bisa dinaikkan saat berjalan dan membuka kuncinya, tetapi kunci rugi tidak', async () => {
  const { broker, engine, next } = await setup({ dailyProfitTarget: 1 });
  assert.ok(engine.state.startedAt);
  await next();
  broker.p = 104; await engine.tick();
  assert.equal(engine.state.risk.lock.reason, 'Target profit harian tercapai');
  await assert.rejects(engine.setProfitTarget(1), /lebih besar/);
  await assert.rejects(engine.setProfitTarget(''), /Target profit/);
  await engine.setProfitTarget(20);
  assert.equal(engine.state.risk.lock, null);
  engine.state.risk.dayPnl = -10;
  engine.state.risk.lock = { type: 'daily', reason: 'Batas rugi harian tercapai' };
  await engine.setProfitTarget(30);
  assert.ok(engine.state.risk.lock);
});

test('saldo diperbarui setelah stop darurat walau bot langsung berhenti', async () => {
  const { broker, engine, next } = await setup();
  await next();
  broker.balance = async () => 1234;
  await engine.panic(); await engine.tick();
  assert.equal(engine.state.status, 'stopped');
  assert.equal(engine.snapshot().balance, 1234);
});

test('trailing stop: puncak diingat dan posisi keluar saat harga turun dari puncak', async () => {
  const { broker, store, engine, next } = await setup({ takeProfitPct: 0, trailingPct: 5 });
  await next();
  broker.p = 120; await engine.tick();
  assert.equal(store.state.slots.BTCUSDT.position.peak, 120);
  broker.p = 113; await engine.tick();
  assert.equal(store.list[0].exitReason, 'Trailing stop');
  assert.ok(store.list[0].pnl > 0);
});

test('notifikasi: mulai, beli, jual, kunci, dan ringkasan harian', async () => {
  const { broker, engine, sent, next } = await setup({ maxLossStreak: 1 });
  await next();
  broker.p = 97; await engine.tick();
  assert.deepEqual(sent.map((m) => m.split('\n')[0].split(':')[0]), ['[SIMULASI] Bot mulai', '[SIMULASI] BELI BTCUSDT', '[SIMULASI] JUAL BTCUSDT', '[SIMULASI] Entry dikunci']);
  assert.match(sent[2], /Hasil: -1\.50 USDT/);
  broker.t += 86_400_000; await engine.tick();
  assert.match(sent[4], /Ringkasan .*\nHasil: -1\.50 USDT\nTrade: 1 \(menang 0, kalah 1\)/);
});

test('gangguan dikabarkan sekali, lalu kabar pulih sekali', async () => {
  const { broker, engine, sent, next } = await setup();
  await next();
  const price = broker.price;
  broker.price = async () => { throw new Error('putus'); };
  for (let i = 0; i < 8; i++) await engine.loop();
  broker.price = price;
  await engine.loop(); await engine.loop();
  assert.equal(sent.filter((m) => m.includes('GANGGUAN') && m.includes('posisi terbuka')).length, 1);
  assert.equal(sent.filter((m) => m.includes('pulih')).length, 1);
});

test('Testnet: candle dari pasar asli tanpa API key, harga dan order tetap ke Testnet', async () => {
  const seen = [];
  const fetchFn = async (url, opt) => {
    const u = new URL(url);
    seen.push({ host: u.host, path: u.pathname, signed: u.searchParams.has('signature'), key: opt.headers['X-MBX-APIKEY'] });
    const body = u.pathname.endsWith('klines') ? [[1, '1', '3', '1', '2', '9', 2]]
      : u.pathname.endsWith('price') ? { price: '2' } : { executedQty: '1', cummulativeQuoteQty: '2', fills: [] };
    return new Response(JSON.stringify(body));
  };
  const b = new TestnetBroker({ ...DEFAULTS, symbol: 'BTCUSDT' }, {}, new BinanceClient(TESTNET_URL, { key: 'k', secret: 's', fetchFn }), new BinanceClient(MARKET_URL, { fetchFn }));
  b.rules = { step: 0.00001, base: 'BTC' };
  assert.equal((await b.klines(1))[0].close, 2);
  await b.price();
  await b.order({ clientId: 'x', side: 'buy', quote: 50 });
  assert.deepEqual(seen, [
    { host: 'data-api.binance.vision', path: '/api/v3/klines', signed: false, key: undefined },
    { host: 'testnet.binance.vision', path: '/api/v3/ticker/price', signed: false, key: undefined },
    { host: 'testnet.binance.vision', path: '/api/v3/order', signed: true, key: 'k' },
  ]);
});
