import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, BinanceClient, TESTNET_URL } from '../src/binance.js';
import { TestnetBroker } from '../src/brokers.js';
import { DEFAULTS } from '../src/config.js';
import { Engine } from '../src/engine.js';

/** Bursa tiruan yang mengunci aset untuk stop, menjalankan stop sendiri, dan menolak jual aset terkunci. */
class Exchange {
  t = 1e12; p = 100; btc = 0; orders = new Map(); fail = {}; sells = 0;
  supportsStop = true;
  rules = { step: 0.0001, tick: 0.01, minNotional: 5, base: 'BTC', stopMarket: true };
  async prepare() {}
  now() { return this.t; }
  async price() { return this.p; }
  async balance() { return 1000; }
  async klines() { return []; }
  open() { return [...this.orders.values()].filter((o) => o.state === 'open'); }
  move(p) {
    this.p = p;
    for (const o of this.open()) if (p <= o.stopPrice) this.fill(o);
  }
  fill(o) { o.state = 'done'; o.time = this.t; o.fill = { qty: o.qty, quote: o.qty * this.p, fee: 0, price: this.p }; this.btc -= o.qty; this.sells += 1; }
  async order({ side, quote, qty }) {
    if (side === 'buy') { const q = quote / this.p; this.btc += q; return { qty: q, quote, fee: 0, price: this.p }; }
    const locked = this.open().reduce((a, o) => a + o.qty, 0);
    if (qty > this.btc - locked + 1e-9) throw new ApiError('saldo kurang', { code: -2010 });
    this.btc -= qty; this.sells += 1;
    return { qty, quote: qty * this.p, fee: 0, price: this.p };
  }
  async lookup() { return null; }
  async placeStop(g) {
    if (this.fail.place === 'reject') throw new ApiError('ditolak', { code: -1013 });
    if (this.fail.place === 'lost') throw new ApiError('putus', { ambiguous: true });
    this.orders.set(g.clientId, { ...g, state: 'open' });
    if (this.fail.place === 'cut') throw new ApiError('putus', { ambiguous: true });
  }
  async cancelStop(id) {
    if (this.fail.cancel) throw new ApiError('putus', { ambiguous: true });
    const o = this.orders.get(id);
    this.onCancel?.(o);
    if (o?.state === 'open') { o.state = 'done'; o.fill = { qty: 0, quote: 0, fee: 0, price: 0 }; }
  }
  async status(id) { return this.orders.get(id) ?? { state: 'missing' }; }
}
async function hold(cfg = {}, fail = {}) {
  const ex = new Exchange();
  const sent = [];
  const store = { state: { config: { ...DEFAULTS, symbols: ['BTCUSDT'], orderUsdt: 50, mode: 'testnet', feePct: 0, ...cfg } }, list: [], load() { return structuredClone(this.state); }, save(s) { this.state = structuredClone(s); }, addTrade(t) { this.list.push(t); }, trades() { return this.list; } };
  const make = () => new Engine({ store, makeBroker: () => ex, autoTick: false, notify: (m) => sent.push(m) });
  const engine = make();
  await engine.start();
  await engine.tick();
  await engine.enter(engine.state.slots.BTCUSDT, 'uji', ex.t);
  ex.fail = fail;
  return { ex, store, engine, make, sent };
}

test('stop dipasang setelah beli, di harga dan jumlah yang benar', async () => {
  const { ex, engine, sent } = await hold();
  await engine.tick(); await engine.tick();
  assert.deepEqual(ex.open().map((o) => [o.stopPrice, o.qty]), [[92, 0.5]]);
  assert.equal(engine.snapshot().coins[0].position.guard, 92);
  assert.equal(sent.filter((m) => m.includes('terpasang')).length, 1);
});

test('stop terisi saat bot mati: tercatat sekali setelah dibuka lagi, di hari yang benar', async () => {
  const { ex, store, engine, make } = await hold();
  await engine.tick();
  ex.t += 3_600_000; ex.move(91);
  const filledAt = ex.t;
  ex.t += 2 * 86_400_000; ex.p = 120;
  const again = make();
  await again.restore(); await again.tick();
  assert.equal(store.list.length, 1);
  assert.equal(store.list[0].exitReason, 'Stop loss di Binance');
  assert.equal(store.list[0].exitTime, filledAt);
  assert.equal(store.list[0].pnl, -4.5);
  assert.equal(again.state.status, 'running');
  assert.equal(again.state.slots.BTCUSDT.position, null);
  assert.equal(again.state.risk.dayPnl, 0);
  assert.equal(ex.sells, 1);
});

test('keluar biasa membatalkan stop dulu dan tidak meninggalkan order', async () => {
  const { ex, store, engine } = await hold({ takeProfitPct: 3 });
  await engine.tick();
  ex.p = 104; await engine.tick();
  assert.equal(store.list[0].exitReason, 'Take profit');
  assert.equal(ex.open().length, 0);
  assert.ok(Math.abs(ex.btc) < 1e-9);
});

test('stop terisi tepat saat bot mau menjual: tidak terjual dua kali', async () => {
  const { ex, store, engine } = await hold();
  await engine.tick();
  ex.onCancel = (o) => { if (o.state === 'open') { ex.p = 91; ex.fill(o); } };
  await engine.panic(); await engine.tick();
  assert.equal(ex.sells, 1);
  assert.equal(store.list.length, 1);
  assert.equal(engine.state.status, 'stopped');
});

test('pembatalan putus: posisi dan stop tetap tercatat, lalu dicoba lagi', async () => {
  const { ex, store, engine } = await hold();
  await engine.tick();
  ex.fail = { cancel: true };
  await engine.panic(); await assert.rejects(engine.tick());
  assert.ok(engine.state.slots.BTCUSDT.position && engine.state.slots.BTCUSDT.guard);
  assert.equal(ex.sells, 0);
  ex.fail = {};
  await engine.tick();
  assert.equal(store.list.length, 1);
  assert.equal(ex.open().length, 0);
});

test('pemasangan putus tetapi sampai: tidak dipasang dua kali', async () => {
  const { ex, engine } = await hold({}, { place: 'cut' });
  await assert.rejects(engine.tick());
  ex.fail = {};
  await engine.tick(); await engine.tick();
  assert.equal(ex.orders.size, 1);
  assert.equal(engine.snapshot().coins[0].position.guard, 92);
});

test('pemasangan hilang: dipasang ulang setelah masa tunggu', async () => {
  const { ex, engine } = await hold({}, { place: 'lost' });
  await assert.rejects(engine.tick());
  ex.fail = {};
  await engine.tick();
  assert.equal(ex.open().length, 0);
  ex.t += 11_000; await engine.tick();
  assert.equal(ex.open().length, 1);
});

test('pemasangan ditolak: diperingatkan sekali, bot tetap menjaga stop', async () => {
  const { ex, store, engine, sent } = await hold({}, { place: 'reject' });
  await engine.tick(); ex.t += 31_000; await engine.tick();
  assert.equal(sent.filter((m) => m.includes('PERINGATAN')).length, 1);
  assert.equal(engine.snapshot().coins[0].position.guard, null);
  ex.p = 91; await engine.tick();
  assert.equal(store.list[0].exitReason, 'Stop loss');
});

test('trailing stop menggeser order di Binance, selalu hanya satu yang aktif', async () => {
  const { ex, store, engine } = await hold({ trailingPct: 5 });
  await engine.tick();
  assert.equal(ex.open()[0].stopPrice, 95);
  ex.p = 120; await engine.tick();
  assert.deepEqual(ex.open().map((o) => o.stopPrice), [114]);
  ex.move(113); await engine.tick();
  assert.equal(store.list[0].exitReason, 'Trailing stop di Binance');
  assert.ok(store.list[0].pnl > 0);
});

test('hapus catatan posisi juga membatalkan stop', async () => {
  const { ex, engine } = await hold();
  await engine.tick(); await engine.stop();
  ex.fail = { cancel: true };
  await assert.rejects(engine.forgetPosition('BTCUSDT'), /Coba lagi/);
  assert.ok(engine.state.slots.BTCUSDT.guard);
  ex.fail = {};
  await engine.forgetPosition('BTCUSDT');
  assert.equal(ex.open().length, 0);
  assert.equal(engine.state.slots.BTCUSDT.guard, null);
});

test('format permintaan stop ke Binance', async () => {
  const seen = [];
  const replies = [{}, { code: -2011, msg: 'Unknown order sent.' }, { status: 'FILLED', executedQty: '0.5', cummulativeQuoteQty: '46', orderId: 9, updateTime: 5 }, [{ commission: '0.046', commissionAsset: 'USDT' }]];
  const fetchFn = async (url, o) => { seen.push([o.method, new URL(url)]); const b = replies.shift(); return new Response(JSON.stringify(b), { status: b.code ? 400 : 200 }); };
  const b = new TestnetBroker({ ...DEFAULTS, symbol: 'BTCUSDT' }, {}, new BinanceClient(TESTNET_URL, { key: 'k', secret: 's', fetchFn }));
  b.rules = { step: 0.00001, tick: 0.01, base: 'BTC', stopMarket: true };
  await b.placeStop({ clientId: 'stop-1', qty: 0.5, stopPrice: 46123.4 });
  const q = Object.fromEntries(seen[0][1].searchParams);
  assert.deepEqual([q.type, q.side, q.quantity, q.stopPrice, q.newClientOrderId], ['STOP_LOSS', 'SELL', '0.50000', '46123.40', 'stop-1']);
  await b.cancelStop('stop-1');
  assert.equal(seen[1][0], 'DELETE');
  assert.deepEqual(await b.status('stop-1', 'sell'), { state: 'done', time: 5, fill: { qty: 0.5, quote: 46, fee: 0.046, price: 92 } });
  assert.ok(seen.every(([, u]) => u.host === 'testnet.binance.vision'));
});
