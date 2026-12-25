import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/binance.js';
import { DEFAULTS } from '../src/config.js';
import { Engine, migrate } from '../src/engine.js';

const COINS = ['AAUSDT', 'BBUSDT', 'CCUSDT'];
async function setup(cfg = {}) {
  const m = { t: 1e12, p: Object.fromEntries(COINS.map((c) => [c, 100])), cash: 1000, down: new Set(), orders: [] };
  const makeBroker = ({ symbol }) => ({
    rules: { step: 0.0001, minNotional: 5, base: symbol.slice(0, 2) },
    async prepare() {}, now: () => m.t, async balance() { return m.cash; }, async klines() { return []; }, async lookup() { return null; },
    async price() { if (m.down.has(symbol)) throw new ApiError('putus', { ambiguous: true }); return m.p[symbol]; },
    async order({ side, quote, qty }) {
      m.orders.push(`${side} ${symbol}`);
      const price = m.p[symbol];
      const f = side === 'buy' ? { qty: quote / price, quote, fee: 0, price } : { qty, quote: qty * price, fee: 0, price };
      m.cash += side === 'buy' ? -quote : f.quote;
      return f;
    },
  });
  const sent = [];
  const store = { state: { config: { ...DEFAULTS, symbols: COINS, orderUsdt: 50, feePct: 0, ...cfg } }, list: [], load() { return structuredClone(this.state); }, save(s) { this.state = structuredClone(s); }, addTrade(t) { this.list.push(t); }, trades() { return this.list; } };
  const engine = new Engine({ store, makeBroker, autoTick: false, notify: (x) => sent.push(x) });
  await engine.start(); await engine.tick();
  const buy = async (...list) => { for (const c of list) await engine.enter(engine.state.slots[c], 'uji', m.t); };
  return { m, engine, store, sent, buy };
}

test('setiap koin punya posisi sendiri; stop loss satu koin tidak menutup yang lain', async () => {
  const { m, engine, store, buy } = await setup();
  await buy(...COINS);
  m.p.BBUSDT = 91; await engine.tick();
  assert.deepEqual(store.list.map((t) => t.symbol), ['BBUSDT']);
  assert.ok(engine.state.slots.AAUSDT.position && engine.state.slots.CCUSDT.position && !engine.state.slots.BBUSDT.position);
  assert.ok(engine.state.slots.BBUSDT.cooldownUntil > m.t);
  assert.equal(engine.state.slots.AAUSDT.cooldownUntil, 0);
});

test('batas rugi harian gabungan menutup semua posisi walau belum ada yang kena stop loss', async () => {
  const { m, engine, store, buy } = await setup({ maxDailyLoss: 10 });
  await buy(...COINS);
  for (const c of COINS) m.p[c] = 93.4; // masing-masing -3,3 USDT, gabungan -9,9
  await engine.tick();
  assert.equal(store.list.length, 0);
  for (const c of COINS) m.p[c] = 93; // gabungan -10,5
  await engine.tick();
  assert.deepEqual(store.list.map((t) => t.exitReason), Array(3).fill('Batas rugi harian'));
  await buy('AAUSDT');
  assert.equal(engine.state.slots.AAUSDT.position, null);
});

test('satu koin gangguan: koin lain tetap dijaga, gangguannya tetap dilaporkan', async () => {
  const { m, engine, store, buy } = await setup();
  await buy(...COINS);
  m.down.add('AAUSDT'); m.p.CCUSDT = 90;
  await assert.rejects(engine.tick(), (e) => e.partial && /AAUSDT/.test(e.message));
  assert.deepEqual(store.list.map((t) => t.symbol), ['CCUSDT']);
  assert.ok(engine.state.slots.AAUSDT.position);
});

test('stop darurat menutup semua; koin yang gagal dicoba lagi sebelum bot berhenti', async () => {
  const { m, engine, store, buy } = await setup();
  await buy(...COINS);
  m.down.add('BBUSDT');
  await engine.panic(); await assert.rejects(engine.tick());
  assert.equal(store.list.length, 2);
  assert.equal(engine.state.status, 'draining');
  m.down.clear(); await engine.tick();
  assert.equal(store.list.length, 3);
  assert.equal(engine.state.status, 'stopped');
});

test('saldo dibagi bersama', async () => {
  const { m, buy } = await setup();
  m.cash = 120;
  await buy(...COINS);
  assert.deepEqual(m.orders, ['buy AAUSDT', 'buy BBUSDT']);
});

test('data versi satu koin dipindahkan tanpa kehilangan posisi', () => {
  const position = { symbol: 'ETHUSDT', qty: 1 };
  const out = migrate({ status: 'running', config: { symbol: 'ETHUSDT', orderUsdt: 50 }, position, pending: null, guard: { clientId: 'x' }, cooldownUntil: 5, risk: {} });
  assert.deepEqual(out.config, { symbols: ['ETHUSDT'], orderUsdt: 50 });
  assert.deepEqual(out.slots.ETHUSDT, { symbol: 'ETHUSDT', position, pending: null, guard: { clientId: 'x' }, cooldownUntil: 5 });
  assert.ok(!('position' in out));
  assert.equal(migrate(out), out);
});
