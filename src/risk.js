const DAY = 86_400_000;

export const newRisk = () => ({ day: null, dayPnl: 0, step: 0, lossStreak: 0, lock: null });

/** Ganti hari (zona waktu pengguna): PnL harian mulai dari nol dan kunci harian dibuka. */
export function rollDay(risk, now, cfg) {
  const day = Math.floor((now + cfg.tzOffsetMin * 60_000) / DAY);
  if (risk.day !== null && day <= risk.day) return; // hasil yang telat diketahui tidak memutar hari ke belakang
  risk.day = day;
  risk.dayPnl = 0;
  if (risk.lock?.type === 'daily') risk.lock = null;
}

/** Nominal entry berikutnya, termasuk kompensasi kalau dinyalakan. */
export function orderSize(risk, cfg) {
  const factor = cfg.compEnabled ? cfg.compMultiplier ** risk.step : 1;
  return Math.floor(Math.min(cfg.orderUsdt * factor, cfg.maxOrderUsdt) * 100) / 100;
}

/** Alasan entry ditolak, atau null kalau boleh. */
export function entryBlock(risk, cfg, floating = 0) {
  if (risk.lock) return risk.lock.reason;
  // Sisa batas harian harus cukup untuk menutup biaya beli-jual, kalau tidak posisi langsung tertutup lagi.
  const left = cfg.maxDailyLoss + risk.dayPnl + Math.min(0, floating);
  const minRoom = orderSize(risk, cfg) * ((2 * (cfg.feePct + cfg.slippagePct)) / 100 + 0.002);
  if (left < minRoom) return 'Sisa batas rugi harian terlalu kecil untuk entry baru';
  return null;
}

/** Hasil berjalan satu posisi kalau dijual di harga ini, setelah fee. */
export const floatingPnl = (position, price, cfg) => position.qty * price * (1 - cfg.feePct / 100) - position.cost;

/**
 * Harga keluar posisi: yang tertinggi dari stop loss, trailing stop, dan batas rugi harian.
 * `others` = hasil berjalan posisi lain. Ruginya ikut memakan batas harian, untungnya tidak menambah.
 */
export function exitLevels(position, risk, cfg, others = 0) {
  const sl = position.price * (1 - cfg.stopLossPct / 100);
  const daily = (position.cost - cfg.maxDailyLoss - risk.dayPnl - Math.min(0, others)) / (position.qty * (1 - cfg.feePct / 100));
  const trail = cfg.trailingPct ? (position.peak ?? position.price) * (1 - cfg.trailingPct / 100) : 0;
  const stop = Math.max(sl, trail, daily);
  return {
    takeProfit: cfg.takeProfitPct ? position.price * (1 + cfg.takeProfitPct / 100) : Infinity,
    stop,
    stopReason: stop === daily ? 'Batas rugi harian' : stop === sl ? 'Stop loss' : 'Trailing stop',
  };
}

/** Catat hasil satu trade dan tentukan apakah bot harus dikunci. */
export function recordTrade(risk, pnl, cfg) {
  risk.dayPnl += pnl;
  if (pnl < 0) {
    risk.lossStreak += 1;
    if (cfg.compEnabled) {
      if (risk.step >= cfg.compMaxStep) risk.lock = { type: 'manual', reason: 'Jatah step kompensasi habis' };
      else risk.step += 1;
    }
    if (risk.lossStreak >= cfg.maxLossStreak) risk.lock = { type: 'manual', reason: `Rugi ${risk.lossStreak} kali beruntun` };
  } else {
    risk.lossStreak = 0;
    risk.step = 0;
  }
  if (risk.lock?.type === 'manual') return; // kunci manual lebih kuat daripada kunci harian
  if (risk.dayPnl <= -cfg.maxDailyLoss) risk.lock = { type: 'daily', reason: 'Batas rugi harian tercapai' };
  else if (cfg.dailyProfitTarget > 0 && risk.dayPnl >= cfg.dailyProfitTarget) risk.lock = { type: 'daily', reason: 'Target profit harian tercapai' };
}
