import { MAX_CANDLES, MAX_TOTAL, fetchHistory, runBacktest } from './backtest.js';
import { INTERVALS } from './config.js';

const DAY = 86_400_000;
const SEND_AT = 7 * 3_600_000; // Senin pukul 07.00 waktu pengguna
const WARMUP_DAYS = 60; // posisi yang dibuka sebelum minggu ini ikut terhitung di backtest
const ENOUGH = 30;

const tzOf = (cfg) => cfg.tzOffsetMin * 60_000;
/** Nomor minggu, Senin sampai Minggu, di zona waktu pengguna. */
export const weekOf = (t, cfg) => Math.floor((Math.floor((t + tzOf(cfg)) / DAY) + 3) / 7);
export const weekStart = (week, cfg) => (week * 7 - 3) * DAY - tzOf(cfg);

const num = (v) => v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (v) => `${v >= 0 ? '+' : ''}${num(v)}`;
const sum = (list, f = (t) => t.pnl) => list.reduce((a, t) => a + f(t), 0);

/** Trade yang seharusnya selesai di rentang ini menurut backtest dengan pengaturan sekarang. */
export async function backtestWeek(market, cfg, from, to, now) {
  const limit = Math.min(MAX_CANDLES, Math.floor(MAX_TOTAL / cfg.symbols.length));
  const days = Math.min(WARMUP_DAYS, Math.floor((limit * INTERVALS[cfg.interval]) / DAY));
  const { lastTrades } = await runBacktest(await fetchHistory(market, cfg, days, now), cfg, 1000, Infinity);
  return lastTrades.filter((t) => t.exitTime >= from && t.exitTime < to && t.exitReason !== 'Akhir data');
}

export function reportText({ snapshot: s, trades, from, to, expected, partial }) {
  const cfg = s.config;
  const date = (t) => new Date(t + tzOf(cfg)).toLocaleDateString('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const mine = trades.filter((t) => t.mode === cfg.mode);
  const week = mine.filter((t) => t.exitTime >= from && t.exitTime < to);
  const wins = week.filter((t) => t.pnl >= 0).length;
  const open = s.coins.filter((c) => c.position).map((c) => c.symbol);
  // Testnet tidak memungut fee, jadi hasilnya terlihat lebih bagus daripada kenyataan.
  const afterFee = (list) => sum(list, (t) => t.pnl - ((t.cost + t.qty * t.exitPrice) * cfg.feePct) / 100);
  const testnet = cfg.mode === 'testnet';
  const lines = [
    `Tembus [${testnet ? 'TESTNET' : 'SIMULASI'}] ${partial ? 'Laporan minggu berjalan' : 'Laporan mingguan'}`,
    `${date(from)} sampai ${date(Math.min(to, s.now) - 1)}`,
    '',
    `Hasil: ${signed(sum(week))} USDT`,
    ...(testnet && week.length ? [`Perkiraan setelah fee ${String(cfg.feePct).replace('.', ',')}%: ${signed(afterFee(week))} USDT`] : []),
    week.length ? `Trade selesai: ${week.length} (menang ${wins}, kalah ${week.length - wins})` : 'Belum ada trade yang selesai',
    ...week.map((t) => `  ${t.symbol} ${signed(t.pnl)}: ${t.exitReason}`).slice(-10),
    open.length ? `Posisi terbuka: ${open.join(', ')} (${signed(s.floating)} USDT)` : 'Tidak ada posisi terbuka',
    '',
    expected ? `Backtest di rentang yang sama: ${expected.length} trade, ${signed(sum(expected))} USDT (sudah termasuk fee)` : 'Pembanding backtest sedang tidak tersedia',
    ...(expected && expected.length !== week.length ? ['Jumlahnya bisa berbeda kalau bot sempat berhenti, baru dinyalakan, atau pengaturannya diubah.'] : []),
    '',
    `Total sejak awal: ${signed(testnet ? afterFee(mine) : sum(mine))} USDT dari ${mine.length} trade${testnet ? ', setelah perkiraan fee' : ''}`,
    ...(mine.length < ENOUGH ? [`Belum cukup untuk menilai strategi (perlu sekitar ${ENOUGH} trade).`] : []),
    ...(s.status === 'stopped' ? ['', 'Bot sedang berhenti.'] : []),
  ];
  return lines.join('\n');
}

export class WeeklyReport {
  constructor({ engine, telegram, market }) { Object.assign(this, { engine, telegram, market }); }

  async build(week, now = Date.now()) {
    const snapshot = { ...this.engine.snapshot(), now };
    const cfg = snapshot.config;
    const from = weekStart(week, cfg), to = weekStart(week + 1, cfg);
    const expected = await backtestWeek(this.market, cfg, from, to, now).catch(() => null);
    return reportText({ snapshot, trades: this.engine.store.trades(), from, to, expected, partial: now < to });
  }
  current(now = Date.now()) { return this.build(weekOf(now, this.engine.state.config), now); }

  /** Kalau Mac mati di Senin pagi, laporannya dikirim begitu aplikasi menyala lagi. */
  async check(now = Date.now()) {
    if (!this.telegram.configured || this.busy) return;
    const { state } = this.engine;
    const done = weekOf(now - SEND_AT, state.config) - 1;
    if (state.reportedWeek === done) return;
    this.busy = true;
    try {
      const from = weekStart(done, state.config), to = weekStart(done + 1, state.config);
      const relevant = state.status !== 'stopped' || this.engine.store.trades().some((t) => t.mode === state.config.mode && t.exitTime >= from && t.exitTime < to);
      if (state.reportedWeek != null && done > state.reportedWeek && relevant) {
        const text = await this.build(done, now);
        await this.telegram.retrying(5, () => this.telegram.send(text));
      }
      state.reportedWeek = done;
      this.engine.save();
    } catch { /* belum ditandai terkirim, jadi dicoba lagi di pengecekan berikutnya */ } finally { this.busy = false; }
  }
  start() {
    this.check();
    this.timer = setInterval(() => this.check(), 5 * 60_000);
    this.timer.unref();
  }
}
