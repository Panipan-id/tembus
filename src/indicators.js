/** Rata-rata bergerak eksponensial; elemen pertama jadi nilai awal. */
export function ema(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  for (const v of values) out.push(out.length ? v * k + out.at(-1) * (1 - k) : v);
  return out;
}

/** Rata-rata bergerak sederhana; null selama data belum cukup. */
export function sma(values, period) {
  return values.map((_, i) => {
    if (i < period - 1) return null;
    const win = values.slice(i - period + 1, i + 1);
    return win.includes(null) ? null : win.reduce((a, b) => a + b, 0) / period;
  });
}

/** Stochastic oscillator. %K dihaluskan `smooth` candle, %D = SMA dari %K. */
export function stochastic(candles, period, smooth, dPeriod) {
  const raw = candles.map((c, i) => {
    if (i < period - 1) return null;
    const win = candles.slice(i - period + 1, i + 1);
    const hi = Math.max(...win.map((x) => x.high));
    const lo = Math.min(...win.map((x) => x.low));
    return hi === lo ? 50 : ((c.close - lo) / (hi - lo)) * 100;
  });
  const k = sma(raw, smooth);
  return { k, d: sma(k, dPeriod) };
}
