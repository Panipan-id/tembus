import { INTERVALS } from './config.js';
import { entryBlock, exitLevels, floatingPnl, newRisk, orderSize, recordTrade, rollDay } from './risk.js';
import { WINDOW, candleSignal, dueSignal, parseSchedule } from './strategies.js';

export const MAX_CANDLES = 45_000; // per koin
export const MAX_TOTAL = 120_000;

export async function fetchHistory(client, cfg, days, now = Date.now()) {
  const ms = INTERVALS[cfg.interval];
  const count = Math.ceil((days * 86_400_000) / ms);
  const limit = Math.min(MAX_CANDLES, Math.floor(MAX_TOTAL / cfg.symbols.length));
  if (count > limit) throw new Error(`Rentang terlalu panjang untuk timeframe ${cfg.interval} dengan ${cfg.symbols.length} koin. Maksimal ${Math.floor((limit * ms) / 86_400_000)} hari.`);
  const load = async (symbol) => {
    const out = [];
    let startTime = now - (count + WINDOW) * ms;
    while (startTime < now) {
      const rows = await client.klines(symbol, cfg.interval, { startTime, limit: 1000 });
      out.push(...rows.filter((c) => c.closeTime < now));
      if (rows.length < 1000) break;
      startTime = rows.at(-1).openTime + 1;
    }
    return [symbol, out];
  };
  return Object.fromEntries(await Promise.all(cfg.symbols.map(load)));
}

/**
 * Menjalankan aturan yang sama dengan bot pada data historis. Semua koin berbagi satu modal dan satu batas risiko.
 * Asumsi: sinyal dari candle yang tutup dieksekusi di harga buka berikutnya, dan kalau
 * stop loss serta take profit tersentuh di candle yang sama, stop loss dianggap duluan.
 */
export async function runBacktest(history, cfg, capital = 1000, keepTrades = 50) {
  const ms = INTERVALS[cfg.interval];
  const schedule = parseSchedule(cfg.schedule);
  const fee = cfg.feePct / 100;
  const slip = cfg.slippagePct / 100;
  const coins = Object.entries(history).map(([symbol, candles]) => {
    if (candles.length <= WINDOW + 1) throw new Error(`Data historis ${symbol} tidak cukup untuk backtest`);
    return { symbol, candles, at: new Map(candles.map((c, i) => [c.openTime, i])), position: null, cooldownUntil: 0, last: candles[WINDOW].open };
  });
  const times = [...new Set(coins.flatMap((k) => k.candles.slice(WINDOW).map((c) => c.openTime)))].sort((a, b) => a - b);
  const risk = newRisk();
  const trades = [];
  const equity = [];
  let cash = capital;
  let locks = 0;
  let lockDay = null;
  let fees = 0;

  const floating = (except) => coins.reduce((a, k) => a + (k.position && k !== except ? floatingPnl(k.position, k.last, cfg) : 0), 0);
  const exit = (coin, rawPrice, time, reason) => {
    const { position } = coin;
    const price = rawPrice * (1 - slip);
    const gross = position.qty * price;
    const pnl = gross * (1 - fee) - position.cost;
    cash += gross * (1 - fee);
    fees += gross * fee;
    const wasLocked = Boolean(risk.lock);
    recordTrade(risk, pnl, cfg);
    if (risk.lock && !wasLocked) { locks += 1; lockDay = risk.day; }
    trades.push({ symbol: coin.symbol, entryTime: position.time, entryPrice: position.price, exitTime: time, exitPrice: price, exitReason: reason, cost: position.cost, step: position.step, pnl });
    coin.cooldownUntil = time + cfg.cooldownCandles * ms;
    coin.position = null;
  };

  for (const [n, t] of times.entries()) {
    if (n % 200 === 0) await new Promise(setImmediate); // supaya bot yang sedang jalan tidak tertahan
    rollDay(risk, t, cfg);
    // Di bot asli kunci manual dibuka pengguna; di sini dianggap dibuka hari berikutnya.
    if (risk.lock?.type === 'manual' && risk.day !== lockDay) Object.assign(risk, { lock: null, step: 0, lossStreak: 0 });

    const now = coins.map((k) => ({ k, i: k.at.get(t) })).filter(({ i }) => i >= WINDOW);
    for (const { k, i } of now) {
      const c = k.candles[i];
      k.last = c.open;
      const signal = cfg.strategy === 'signal'
        ? dueSignal(schedule, k.candles[i - 1].openTime, t, cfg.tzOffsetMin)
        : candleSignal(k.candles.slice(i - WINDOW, i), cfg);
      if (k.position) {
        if (cfg.maxHoldCandles && t - k.position.time >= cfg.maxHoldCandles * ms) exit(k, c.open, t, 'Batas waktu posisi');
        else if (signal.action === 'sell') exit(k, c.open, t, signal.reason);
      } else if (signal.action === 'buy' && t >= k.cooldownUntil && !entryBlock(risk, cfg, floating())) {
        const quote = orderSize(risk, cfg);
        if (cash >= quote * 1.005) {
          const price = c.open * (1 + slip);
          k.position = { qty: quote / price, price, cost: quote * (1 + fee), time: t, step: risk.step };
          cash -= k.position.cost;
          fees += quote * fee;
        }
      }
    }
    for (const { k, i } of now) {
      const c = k.candles[i];
      if (k.position) {
        const lv = exitLevels(k.position, risk, cfg);
        if (c.low <= lv.stop) exit(k, Math.min(c.open, lv.stop), c.closeTime, lv.stopReason);
        else if (c.high >= lv.takeProfit) exit(k, Math.max(c.open, lv.takeProfit), c.closeTime, 'Take profit');
        // Puncak baru dipakai mulai candle berikutnya karena urutan harga di dalam candle tidak diketahui.
        else k.position.peak = Math.max(k.position.peak ?? k.position.price, c.high);
      }
      k.last = c.close;
    }
    // Rugi gabungan hanya bisa dinilai di harga tutup; bot asli mengeceknya setiap beberapa detik.
    for (const { k, i } of now) {
      if (k.position && risk.dayPnl + Math.min(0, floating(k)) + floatingPnl(k.position, k.last, cfg) <= -cfg.maxDailyLoss) {
        exit(k, k.last, k.candles[i].closeTime, 'Batas rugi harian');
      }
    }
    equity.push({ t: t + ms - 1, v: cash + coins.reduce((a, k) => a + (k.position ? k.position.qty * k.last * (1 - fee) : 0), 0) });
  }
  for (const k of coins) if (k.position) exit(k, k.last, k.candles.at(-1).closeTime, 'Akhir data');
  equity.at(-1).v = cash;

  let peak = capital;
  let maxDrawdown = 0;
  for (const e of equity) {
    peak = Math.max(peak, e.v);
    maxDrawdown = Math.max(maxDrawdown, peak - e.v);
  }
  trades.sort((a, b) => a.exitTime - b.exitTime);
  const sum = (list) => ({ trades: list.length, wins: list.filter((x) => x.pnl >= 0).length, pnl: list.reduce((a, x) => a + x.pnl, 0) });
  const total = sum(trades);
  const gain = trades.filter((x) => x.pnl >= 0).reduce((a, x) => a + x.pnl, 0);
  const loss = trades.filter((x) => x.pnl < 0).reduce((a, x) => a - x.pnl, 0);
  const yearOf = (x) => new Date(x.exitTime + cfg.tzOffsetMin * 60_000).getUTCFullYear();
  // Pembanding: beli sekali senilai nominal entry lalu didiamkan.
  const hold = (k) => cfg.orderUsdt * ((k.candles.at(-1).close / k.candles[WINDOW].open) * (1 - fee) - (1 + fee));
  const perCoin = coins.map((k) => ({ symbol: k.symbol, ...sum(trades.filter((x) => x.symbol === k.symbol)), holdPnl: hold(k) }));
  const every = Math.ceil(equity.length / 400);
  return {
    capital, from: times[0], to: times.at(-1) + ms - 1,
    trades: total.trades, winRate: total.trades ? (total.wins / total.trades) * 100 : null,
    pnl: cash - capital, fees, maxDrawdown, locks,
    profitFactor: loss ? gain / loss : null,
    holdPnl: perCoin.reduce((a, k) => a + k.holdPnl, 0),
    equity: equity.filter((_, i) => i % every === 0 || i === equity.length - 1),
    coins: perCoin,
    years: [...new Set(trades.map(yearOf))].map((year) => ({ year, ...sum(trades.filter((x) => yearOf(x) === year)) })),
    lastTrades: trades.slice(-keepTrades).reverse(),
  };
}
