import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig, DEFAULTS as SHIPPED } from '../src/config.js';
import { WINDOW, candleSignal, signalLevels, dueSignal, parseSchedule, strategies } from '../src/strategies.js';
import { entryBlock, exitLevels, newRisk, orderSize, recordTrade, rollDay } from '../src/risk.js';
import { floorStep, qtyString } from '../src/binance.js';
import { runBacktest } from '../src/backtest.js';

const DEFAULTS = { ...SHIPPED, orderUsdt: 50, strategy: 'momentum', interval: '15m', trendPeriod: 0, takeProfitPct: 3, stopLossPct: 2, breakoutEntry: 20, breakoutExit: 10 };

test('pengaturan bawaan valid', () => assert.equal(buildConfig({}).strategy, 'breakout'));

const bar = (close, open = close) => ({ open, close, high: Math.max(open, close), low: Math.min(open, close) });
const series = (values) => values.map((v, i) => bar(v, values[i - 1] ?? v));

test('fast mengikuti arah candle', () => {
  assert.equal(strategies.fast([bar(2, 1)]).action, 'buy');
  assert.equal(strategies.fast([bar(1, 2)]).action, 'sell');
  assert.equal(strategies.fast([bar(1, 1)]).action, null);
});

test('momentum beli saat tren naik, jual saat turun, diam saat datar', () => {
  const run = (f) => strategies.momentum(series(Array.from({ length: 60 }, (_, i) => f(i))), DEFAULTS).action;
  assert.equal(run((i) => 100 + i), 'buy');
  assert.equal(run((i) => 200 - i), 'sell');
  assert.equal(run(() => 100), null);
});

test('bounce beli saat memantul dari dasar, jual saat berbalik dari puncak', () => {
  const find = (values) => {
    const s = series(values);
    return s.map((_, i) => strategies.bounce(s.slice(0, i + 1), DEFAULTS).action).filter(Boolean);
  };
  const down = Array.from({ length: 30 }, (_, i) => 200 - i);
  assert.deepEqual(find([...down, 173, 176, 179]), ['buy']);
  assert.deepEqual(find([...down.map((v) => 400 - v), 227, 224, 221]), ['sell']);
});

test('jadwal: validasi dan waktu WIB', () => {
  assert.throws(() => parseSchedule('25:00 BUY'), /baris 1/);
  assert.throws(() => parseSchedule('09:00 BUY\n9:00 SELL'), /jam yang sama/);
  const s = parseSchedule('09:30 buy\n\n14:00 SELL');
  const at = Date.UTC(2026, 0, 5, 2, 30); // 09:30 WIB
  assert.equal(dueSignal(s, at - 1000, at, 420).action, 'buy');
  assert.equal(dueSignal(s, at, at + 1000, 420).action, null);
  const mid = parseSchedule('00:00 BUY');
  const midnight = Date.UTC(2026, 0, 4, 17);
  assert.equal(dueSignal(mid, midnight - 1, midnight, 420).action, 'buy');
});

test('konfigurasi menolak nilai berbahaya', () => {
  assert.throws(() => buildConfig({ mode: 'live' }), /Mode/);
  assert.throws(() => buildConfig({ stopLossPct: 0 }), /Stop loss/);
  assert.throws(() => buildConfig({ stopLossPct: '' }), /Stop loss/);
  assert.throws(() => buildConfig({ interval: 'constructor' }), /Timeframe/);
  assert.throws(() => buildConfig({ strategy: 'signal' }), /jadwal/);
  assert.deepEqual(buildConfig({ symbols: 'ethusdt, btcusdt ETHUSDT', evil: 1 }).symbols, ['ETHUSDT', 'BTCUSDT']);
  assert.throws(() => buildConfig({ symbols: '' }), /1 sampai 5/);
  assert.throws(() => buildConfig({ symbols: 'BTCIDR' }), /berakhiran USDT/);
});

test('kompensasi mati secara bawaan, dan mengunci saat step habis', () => {
  const off = newRisk();
  recordTrade(off, -1, DEFAULTS);
  assert.equal(orderSize(off, DEFAULTS), 50);

  const cfg = { ...DEFAULTS, compEnabled: true, compMultiplier: 2, compMaxStep: 2, maxOrderUsdt: 150, maxDailyLoss: 1000 };
  const r = newRisk();
  recordTrade(r, -1, cfg); assert.equal(orderSize(r, cfg), 100);
  recordTrade(r, -1, cfg); assert.equal(orderSize(r, cfg), 150); // dibatasi nominal maksimal
  assert.equal(r.lock, null);
  recordTrade(r, -1, cfg); assert.equal(r.lock.type, 'manual');
  assert.ok(entryBlock(r, cfg));
  const w = newRisk();
  recordTrade(w, -1, cfg); recordTrade(w, 1, cfg); assert.equal(w.step, 0);
});

test('batas rugi harian mengunci lalu terbuka hari berikutnya', () => {
  const r = newRisk();
  rollDay(r, 0, DEFAULTS);
  recordTrade(r, -10, DEFAULTS);
  assert.equal(r.lock.type, 'daily');
  rollDay(r, 86_400_000, DEFAULTS);
  assert.equal(r.lock, null);
  assert.equal(r.dayPnl, 0);
});

test('stop dipercepat kalau sisa batas harian kecil', () => {
  const p = { price: 100, qty: 0.5, cost: 50 };
  const r = { ...newRisk(), dayPnl: -9.5 };
  assert.equal(exitLevels(p, newRisk(), DEFAULTS).stop, 98);
  const lv = exitLevels(p, r, DEFAULTS);
  assert.ok(lv.stop > 98 && lv.stop < 100.1);
  assert.equal(lv.stopReason, 'Batas rugi harian');
});

test('pembulatan jumlah', () => {
  assert.equal(floorStep(0.00029999, 0.00001), 0.00029);
  assert.equal(floorStep(0.3, 0.1), 0.3);
  assert.equal(qtyString(0.00001, 0.00001), '0.00001');
  assert.equal(floorStep(12.9, 1), 12);
});

test('backtest: PnL cocok hitungan tangan, stop loss didahulukan', async () => {
  const cfg = { ...DEFAULTS, strategy: 'fast', feePct: 0, slippagePct: 0, takeProfitPct: 2, stopLossPct: 2 };
  const ms = 900e3;
  const mk = (o, h, l, c, i) => ({ open: o, high: h, low: l, close: c, openTime: i * ms, closeTime: (i + 1) * ms - 1 });
  const flat = Array.from({ length: WINDOW }, (_, i) => mk(100, 100, 100, 100, i));
  flat[WINDOW - 1] = mk(99, 100, 99, 100, WINDOW - 1);
  const win = await runBacktest({ BTCUSDT: [...flat, mk(100, 103, 99, 102, WINDOW), mk(102, 102, 102, 102, WINDOW + 1)] }, cfg);
  assert.equal(win.trades, 1);
  assert.ok(Math.abs(win.pnl - 1) < 1e-9);
  const both = await runBacktest({ BTCUSDT: [...flat, mk(100, 103, 97, 102, WINDOW), mk(102, 102, 102, 102, WINDOW + 1)] }, cfg);
  assert.ok(Math.abs(both.pnl + 1) < 1e-9);
});

test('breakout: beli di atas harga tertinggi, jual di bawah harga terendah', () => {
  const flat = Array.from({ length: 30 }, () => bar(100));
  const cfg = { ...DEFAULTS, strategy: 'breakout' };
  assert.equal(candleSignal([...flat, bar(101)], cfg).action, 'buy');
  assert.equal(candleSignal([...flat, bar(99)], cfg).action, 'sell');
  assert.equal(candleSignal([...flat, bar(100)], cfg).action, null);
});

test('filter tren menahan beli di bawah EMA, tetapi tidak menahan jual', () => {
  const down = series(Array.from({ length: 60 }, (_, i) => 200 - i));
  const cfg = { ...DEFAULTS, strategy: 'fast', trendPeriod: 50 };
  assert.equal(candleSignal([...down, bar(142, 141)], cfg).action, null);
  assert.equal(candleSignal([...down, bar(142, 141)], { ...cfg, trendPeriod: 0 }).action, 'buy');
  assert.equal(candleSignal([...down, bar(140, 141)], cfg).action, 'sell');
});

test('trailing stop naik mengikuti puncak, take profit 0 berarti mati', () => {
  const cfg = { ...DEFAULTS, trailingPct: 5, takeProfitPct: 0 };
  const lv = exitLevels({ price: 100, qty: 0.5, cost: 50, peak: 120 }, newRisk(), cfg);
  assert.equal(lv.stop, 114);
  assert.equal(lv.stopReason, 'Trailing stop');
  assert.equal(lv.takeProfit, Infinity);
  assert.equal(exitLevels({ price: 100, qty: 0.5, cost: 50, peak: 101 }, newRisk(), cfg).stop, 98);
});

test('backtest gabungan: modal bersama, dan satu koin sama dengan hasil sendiri kalau koin lain diam', async () => {
  const cfg = { ...DEFAULTS, strategy: 'fast', feePct: 0, slippagePct: 0, takeProfitPct: 2, stopLossPct: 2 };
  const mk = (o, h, l, c, i) => ({ open: o, high: h, low: l, close: c, openTime: i * 900e3, closeTime: (i + 1) * 900e3 - 1 });
  const flat = Array.from({ length: WINDOW + 2 }, (_, i) => mk(100, 100, 100, 100, i));
  const up = [...flat];
  up[WINDOW - 1] = mk(99, 100, 99, 100, WINDOW - 1);
  up[WINDOW] = mk(100, 103, 99, 102, WINDOW);
  const r = await runBacktest({ AUSDT: up, BUSDT: flat }, cfg);
  assert.ok(Math.abs(r.pnl - 1) < 1e-9);
  assert.deepEqual(r.coins.map((c) => c.trades), [1, 0]);
  const poor = await runBacktest({ AUSDT: up, BUSDT: up }, cfg, 60); // modal hanya cukup untuk satu entry
  assert.equal(poor.lastTrades.filter((t) => t.entryTime === WINDOW * 900e3).length, 1); // koin kedua menunggu saldo kembali
});

test('rugi posisi lain memakan batas harian, untungnya tidak menambah', () => {
  const p = { price: 100, qty: 0.5, cost: 50 };
  const at = (others) => exitLevels(p, newRisk(), { ...DEFAULTS, feePct: 0 }, others).stop;
  assert.equal(at(0), 98);
  assert.equal(at(-9.5), 99);
  assert.equal(at(50), 98);
  assert.ok(entryBlock(newRisk(), DEFAULTS, -9.99));
});

test('jarak sinyal cocok dengan keputusan strategi di sekitar batasnya', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let trendCases = 0, highCases = 0;
  for (const trendPeriod of [0, 50, 200]) for (const length of [WINDOW, WINDOW, 220]) for (let run = 0; run < 30; run++) {
    const p = { ...DEFAULTS, strategy: 'breakout', breakoutEntry: 40, breakoutExit: 20, trendPeriod };
    let v = 100;
    const drift = (rnd() - 0.6) * 0.8;
    const candles = Array.from({ length }, () => { const open = v; v = Math.max(5, v + drift + (rnd() - 0.5) * 2); return { open, close: v, high: Math.max(open, v) + rnd(), low: Math.min(open, v) - rnd() }; });
    const lv = signalLevels(candles, p);
    const next = (close) => candleSignal([...candles, { open: v, close, high: Math.max(v, close), low: Math.min(v, close) }].slice(-WINDOW), p).action;
    assert.equal(next(lv.buy * 1.0001), 'buy');
    assert.notEqual(next(lv.buy * 0.9999), 'buy');
    assert.equal(next(lv.sell * 0.9999), 'sell');
    assert.notEqual(next(lv.sell * 1.0001), 'sell');
    if (lv.byTrend) trendCases += 1; else highCases += 1;
  }
  assert.ok(trendCases > 5 && highCases > 5, `${trendCases} ${highCases}`); // kedua penahan benar-benar teruji
  assert.equal(signalLevels([], { ...DEFAULTS, strategy: 'breakout' }), null);
  assert.equal(signalLevels([], { ...DEFAULTS, strategy: 'fast' }), null);
});
