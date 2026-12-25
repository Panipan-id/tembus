import { ema, stochastic } from './indicators.js';

/** Jumlah candle yang dilihat strategi. Sama untuk bot dan backtest supaya hasilnya konsisten. */
export const WINDOW = 300;

const none = { action: null, reason: '' };

/** Strategi candle ditambah filter tren: beli hanya kalau harga di atas EMA panjang. */
export function candleSignal(candles, p) {
  const signal = strategies[p.strategy](candles, p);
  if (signal.action !== 'buy' || !p.trendPeriod) return signal;
  if (candles.length < p.trendPeriod) return none;
  const close = candles.map((c) => c.close);
  return close.at(-1) > ema(close, p.trendPeriod).at(-1) ? signal : none;
}

/**
 * Batas harga tutup candle BERIKUTNYA supaya sinyal muncul: beli di atas `buy`, jual di bawah `sell`.
 * Hanya untuk breakout, karena strategi lain tidak punya satu batas harga yang pasti.
 */
export function signalLevels(candles, p) {
  if (p.strategy !== 'breakout' || candles.length < Math.max(p.breakoutEntry, p.breakoutExit, p.trendPeriod - 1)) return null;
  const high = Math.max(...candles.slice(-p.breakoutEntry).map((c) => c.high));
  // Harga tutup baru di atas EMA barunya persis saat ia di atas EMA sebelumnya. Satu candle tertua akan keluar dari jendela.
  const trend = p.trendPeriod ? ema(candles.slice(-(WINDOW - 1)).map((c) => c.close), p.trendPeriod).at(-1) : 0;
  return { buy: Math.max(high, trend), byTrend: trend > high, sell: Math.min(...candles.slice(-p.breakoutExit).map((c) => c.low)) };
}

/** Setiap strategi menerima candle yang SUDAH tutup dan mengembalikan buy, sell, atau null. */
export const strategies = {
  fast(candles) {
    const c = candles.at(-1);
    if (!c) return none;
    if (c.close > c.open) return { action: 'buy', reason: 'Candle tutup naik' };
    if (c.close < c.open) return { action: 'sell', reason: 'Candle tutup turun' };
    return none;
  },

  bounce(candles, p) {
    const { k, d } = stochastic(candles, p.stochPeriod, 3, 3);
    const [k0, k1, d0, d1] = [k.at(-2), k.at(-1), d.at(-2), d.at(-1)];
    if ([k0, k1, d0, d1].some((v) => v == null)) return none;
    if (k0 <= d0 && k1 > d1 && k0 < p.oversold) return { action: 'buy', reason: `Memantul dari jenuh jual (%K ${k1.toFixed(0)})` };
    if (k0 >= d0 && k1 < d1 && k0 > p.overbought) return { action: 'sell', reason: `Berbalik dari jenuh beli (%K ${k1.toFixed(0)})` };
    return none;
  },

  momentum(candles, p) {
    if (candles.length < p.emaSlow + 1 || candles.length < p.rocPeriod + 1) return none;
    const close = candles.map((c) => c.close);
    const fast = ema(close, p.emaFast).at(-1);
    const slow = ema(close, p.emaSlow).at(-1);
    const roc = (close.at(-1) / close.at(-1 - p.rocPeriod) - 1) * 100;
    if (fast > slow && roc >= p.minRoc) return { action: 'buy', reason: `Tren naik, dorongan ${roc.toFixed(2)}%` };
    if (fast < slow) return { action: 'sell', reason: 'Tren berbalik turun' };
    return none;
  },

  breakout(candles, p) {
    if (candles.length <= Math.max(p.breakoutEntry, p.breakoutExit)) return none;
    const { close } = candles.at(-1);
    const before = candles.slice(0, -1);
    if (close > Math.max(...before.slice(-p.breakoutEntry).map((c) => c.high))) return { action: 'buy', reason: `Menembus harga tertinggi ${p.breakoutEntry} candle` };
    if (close < Math.min(...before.slice(-p.breakoutExit).map((c) => c.low))) return { action: 'sell', reason: `Menembus harga terendah ${p.breakoutExit} candle` };
    return none;
  },
};

/** Mengubah teks "09:30 BUY" per baris menjadi jadwal. Melempar error kalau ada baris yang salah. */
export function parseSchedule(text) {
  const out = [];
  for (const [i, line] of String(text ?? '').split('\n').entries()) {
    if (!line.trim()) continue;
    const m = line.trim().match(/^([01]?\d|2[0-3])[:.]([0-5]\d)\s+(BUY|SELL)$/i);
    if (!m) throw new Error(`Jadwal baris ${i + 1} tidak valid: "${line.trim()}". Contoh: 09:30 BUY`);
    out.push({ minute: Number(m[1]) * 60 + Number(m[2]), action: m[3].toLowerCase() });
  }
  const times = out.map((s) => s.minute);
  if (new Set(times).size !== times.length) throw new Error('Ada dua sinyal di jam yang sama');
  return out.sort((a, b) => a.minute - b.minute);
}

const DAY = 86_400_000;

/** Sinyal terjadwal terakhir yang jatuh di rentang (from, to]. */
export function dueSignal(schedule, from, to, tzOffsetMin) {
  const tz = tzOffsetMin * 60_000;
  let hit = null;
  for (let day = Math.floor((from + tz) / DAY); day <= Math.floor((to + tz) / DAY); day++) {
    for (const s of schedule) {
      const t = day * DAY + s.minute * 60_000 - tz;
      if (t > from && t <= to) hit = s;
    }
  }
  if (!hit) return none;
  const hhmm = `${String(Math.floor(hit.minute / 60)).padStart(2, '0')}:${String(hit.minute % 60).padStart(2, '0')}`;
  return { action: hit.action, reason: `Sinyal terjadwal ${hhmm}` };
}
