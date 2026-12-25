import { parseSchedule } from './strategies.js';

export const INTERVALS = { '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3, '4h': 14400e3 };

export const MAX_SYMBOLS = 5;

export const DEFAULTS = {
  mode: 'paper', // paper = simulasi lokal, testnet = Binance Spot Testnet
  symbols: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT'],
  // Dipilih dari data 2022-2024, lalu diuji di 2025-2026. Hasil ujinya ada di README.
  interval: '4h',
  strategy: 'breakout',
  tzOffsetMin: 420,

  stochPeriod: 14, oversold: 20, overbought: 80,
  emaFast: 9, emaSlow: 21, rocPeriod: 10, minRoc: 0.3,
  breakoutEntry: 40, breakoutExit: 20,
  schedule: '',
  trendPeriod: 200,

  orderUsdt: 25,
  takeProfitPct: 0,
  stopLossPct: 8,
  trailingPct: 0,
  maxHoldCandles: 0,
  cooldownCandles: 2,
  maxDailyLoss: 10,
  dailyProfitTarget: 0,
  maxLossStreak: 8,

  compEnabled: false,
  compMultiplier: 1.5,
  compMaxStep: 2,
  maxOrderUsdt: 150,

  feePct: 0.1,
  slippagePct: 0.05,
};

// nama: [label, min, max, harus bilangan bulat]
const RANGES = {
  stochPeriod: ['Periode stochastic', 3, 100, true],
  oversold: ['Batas jenuh jual', 1, 49],
  overbought: ['Batas jenuh beli', 51, 99],
  emaFast: ['EMA cepat', 2, 100, true],
  emaSlow: ['EMA lambat', 3, 150, true],
  rocPeriod: ['Periode dorongan', 1, 100, true],
  breakoutEntry: ['Candle penembusan', 2, 250, true],
  breakoutExit: ['Candle keluar', 2, 250, true],
  trendPeriod: ['Filter tren', 0, 300, true],
  minRoc: ['Dorongan minimum', 0, 20],
  orderUsdt: ['Nominal per entry', 6, 100_000],
  takeProfitPct: ['Take profit', 0, 1000],
  trailingPct: ['Trailing stop', 0, 50],
  stopLossPct: ['Stop loss', 0.1, 50],
  maxHoldCandles: ['Maksimal tahan posisi', 0, 1000, true],
  cooldownCandles: ['Jeda antar entry', 0, 500, true],
  maxDailyLoss: ['Batas rugi harian', 0.5, 100_000],
  dailyProfitTarget: ['Target profit harian', 0, 1_000_000],
  maxLossStreak: ['Batas rugi beruntun', 1, 50, true],
  compMultiplier: ['Pengali kompensasi', 1, 3],
  compMaxStep: ['Step kompensasi maksimal', 1, 6, true],
  maxOrderUsdt: ['Nominal maksimal per entry', 6, 100_000],
  feePct: ['Fee', 0, 2],
  slippagePct: ['Slippage', 0, 5],
};

/** Menggabungkan masukan dengan nilai lama, hanya untuk kolom yang dikenal, lalu memvalidasi. */
export function buildConfig(input, base = DEFAULTS) {
  const c = {};
  for (const key of Object.keys(DEFAULTS)) c[key] = input?.[key] ?? base[key] ?? DEFAULTS[key];

  for (const [key, [label, min, max, int]] of Object.entries(RANGES)) {
    const n = c[key] === '' ? NaN : Number(c[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} harus antara ${min} dan ${max}`);
    if (int && !Number.isInteger(n)) throw new Error(`${label} harus bilangan bulat`);
    c[key] = n;
  }
  const symbols = Array.isArray(c.symbols) ? c.symbols : String(c.symbols).split(/[\s,]+/);
  c.symbols = [...new Set(symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
  c.schedule = String(c.schedule);
  c.tzOffsetMin = Number(c.tzOffsetMin);
  c.compEnabled = c.compEnabled === true;

  if (!['paper', 'testnet'].includes(c.mode)) throw new Error('Mode harus simulasi atau testnet');
  if (!c.symbols.length || c.symbols.length > MAX_SYMBOLS) throw new Error(`Isi 1 sampai ${MAX_SYMBOLS} pasangan`);
  if (!c.symbols.every((s) => /^[A-Z0-9]{2,15}USDT$/.test(s))) throw new Error('Setiap pasangan harus berakhiran USDT, contoh BTCUSDT');
  if (!Object.hasOwn(INTERVALS, c.interval)) throw new Error('Timeframe tidak dikenal');
  if (!['fast', 'bounce', 'momentum', 'breakout', 'signal'].includes(c.strategy)) throw new Error('Strategi tidak dikenal');
  if (![420, 480, 540].includes(c.tzOffsetMin)) throw new Error('Zona waktu tidak dikenal');
  if (c.emaFast >= c.emaSlow) throw new Error('EMA cepat harus lebih kecil dari EMA lambat');
  if (c.orderUsdt > c.maxOrderUsdt) throw new Error('Nominal per entry melebihi nominal maksimal');
  const schedule = parseSchedule(c.schedule);
  if (c.strategy === 'signal' && !schedule.length) throw new Error('Strategi Signal butuh minimal satu jadwal');
  return c;
}
