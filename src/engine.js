import { randomUUID } from 'node:crypto';
import { DEFAULTS, INTERVALS, buildConfig } from './config.js';
import { floorStep } from './binance.js';
import { PaperBroker, TestnetBroker } from './brokers.js';
import { entryBlock, exitLevels, floatingPnl, newRisk, orderSize, recordTrade, rollDay } from './risk.js';
import { WINDOW, candleSignal, dueSignal, parseSchedule, signalLevels } from './strategies.js';

export const PAPER_START = 1000;
const TICK_MS = 3000;
const ALERT_AFTER = 5; // gangguan sekitar 1,5 menit; putus sebentar tidak perlu dikabarkan
const LOOKUP_GRACE_MS = 10_000; // beri waktu sebelum menyimpulkan order tidak pernah sampai
const GUARD_RETRY_MS = 30_000;
const GUARD_MOVE = 0.002; // stop di Binance digeser kalau selisihnya lebih dari 0,2%
const MAX_SIGNAL_DELAY_MS = 120_000; // sinyal terjadwal yang telat lebih dari ini dilewati

const signed = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
const defaultBroker = (cfg, state) => (cfg.mode === 'testnet' ? new TestnetBroker(cfg) : new PaperBroker(cfg, state));
const newSlot = (symbol) => ({ symbol, position: null, pending: null, guard: null, cooldownUntil: 0 });
const busy = (slot) => Boolean(slot.position || slot.pending);

/** Data dari versi satu koin dipindahkan ke bentuk banyak koin tanpa kehilangan posisi. */
export function migrate(saved) {
  if (!saved || saved.slots) return saved;
  const { position = null, pending = null, guard = null, cooldownUntil = 0, ...rest } = saved;
  const { symbol = 'BTCUSDT', ...config } = saved.config ?? {};
  const symbols = config.symbols ?? [symbol];
  return { ...rest, config: { ...config, symbols }, slots: { [symbols[0]]: { symbol: symbols[0], position, pending, guard, cooldownUntil } } };
}

/*
 * Setiap koin punya satu slot: posisi, order yang belum jelas, stop di Binance, dan jeda entry.
 * Risiko (batas harian, rugi beruntun, kompensasi) dihitung bersama untuk semua koin.
 *
 * status:
 *   stopped  = tidak ada yang berjalan
 *   running  = mencari entry dan menjaga posisi
 *   draining = tidak ada entry baru, posisi terbuka tetap dijaga sampai keluar
 */
export class Engine {
  constructor({ store, makeBroker = defaultBroker, autoTick = true, notify = () => {} }) {
    Object.assign(this, { store, makeBroker, autoTick, notifyFn: notify });
    this.state = {
      status: 'stopped', config: { ...DEFAULTS }, slots: {},
      risk: newRisk(), paperCash: PAPER_START, startedAt: null,
      ...migrate(store.load()),
    };
    this.state.config = { ...DEFAULTS, ...this.state.config };
    this.syncSlots();
    this.live = {}; // per koin: broker, harga, candle terakhir
    this.view = { balance: null, error: null, note: '' };
    this.logs = [];
    this.queue = Promise.resolve();
    this.errors = 0;
  }

  syncSlots() {
    const { slots, config } = this.state;
    this.state.slots = Object.fromEntries(config.symbols.map((x) => [x, slots[x] ?? newSlot(x)]));
  }
  get slots() { return Object.values(this.state.slots); }
  get anyBusy() { return this.slots.some(busy); }
  broker(slot) { return this.live[slot.symbol].broker; }

  /** Hasil berjalan semua posisi, dengan harga terakhir yang diketahui. */
  floating(except) {
    return this.slots.reduce((a, x) => a + (x.position && x !== except ? floatingPnl(x.position, this.live[x.symbol]?.price ?? x.position.price, this.state.config) : 0), 0);
  }

  /** Semua aksi antre satu per satu, jadi klik tombol tidak bertabrakan dengan proses bot. */
  exclusive(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  log(msg, level = 'info') {
    this.logs.unshift({ t: Date.now(), msg, level });
    this.logs.length = Math.min(this.logs.length, 100);
  }
  /** Semua pesan diberi label mode supaya simulasi tidak terbaca sebagai uang asli. */
  notify(msg) {
    this.notifyFn(`[${this.state.config.mode === 'paper' ? 'SIMULASI' : 'TESTNET'}] ${msg}`);
  }
  save() { this.store.save(this.state); }

  async connect(symbol) {
    const { config } = this.state;
    const broker = this.makeBroker({ ...config, symbol }, this.state);
    await broker.prepare();
    this.live[symbol] = { price: null, candles: [], lastCandle: null, lastClock: broker.now(), ...this.live[symbol], broker };
  }

  // ---------- Kendali dari dashboard ----------

  /** Setelah aplikasi dibuka ulang, bot kembali ke keadaan terakhir: yang berjalan lanjut, yang dihentikan tetap berhenti. */
  restore() {
    return this.exclusive(async () => {
      const s = this.state;
      const resume = s.status === 'running';
      if (!resume) s.status = this.anyBusy ? 'draining' : 'stopped';
      if (s.status !== 'stopped') s.startedAt = Date.now();
      this.save();
      if (s.status === 'stopped') return;
      const msg = resume
        ? `Bot menyala lagi dan melanjutkan trading.${this.anyBusy ? ' Posisi lama tetap dijaga.' : ''}`
        : 'Bot dibuka ulang. Posisi lama tetap dijaga, entry baru menunggu tombol Mulai.';
      this.log(msg);
      this.notify(msg);
      this.live = {};
      this.schedule(0);
    });
  }

  configure(input) {
    return this.exclusive(async () => {
      const s = this.state;
      if (s.status !== 'stopped' || this.anyBusy) throw new Error('Hentikan bot dan tutup posisi dulu sebelum mengubah pengaturan');
      const cfg = buildConfig(input, s.config);
      if (cfg.mode !== s.config.mode) s.risk = newRisk();
      s.config = cfg;
      this.syncSlots();
      this.live = {};
      this.view = { balance: null, error: null, note: '' };
      this.save();
    });
  }

  start() {
    return this.exclusive(async () => {
      const s = this.state;
      if (s.status === 'running') return;
      const cfg = buildConfig(s.config);
      this.live = {};
      await Promise.all(cfg.symbols.map((x) => this.connect(x).catch((e) => { throw Object.assign(e, { message: `${x}: ${e.message}` }); })));
      const smallestExit = cfg.orderUsdt * (1 - cfg.stopLossPct / 100) * 0.97;
      for (const x of cfg.symbols) {
        const { minNotional } = this.live[x].broker.rules;
        if (smallestExit < minNotional) throw new Error(`Nominal per entry terlalu kecil untuk ${x}: hasil jual saat stop loss bisa di bawah minimum Binance (${minNotional} USDT)`);
      }
      this.view.error = null;
      this.errors = 0;
      if (s.status === 'stopped') s.startedAt = Date.now();
      s.status = 'running';
      this.save();
      const what = `${cfg.symbols.join(', ')}, candle ${cfg.interval}, strategi ${cfg.strategy}`;
      this.log(`Bot mulai: ${what}, mode ${cfg.mode === 'paper' ? 'simulasi' : 'testnet'}`);
      this.notify(`Bot mulai: ${what}`);
      this.schedule(0);
    });
  }

  stop() {
    return this.exclusive(async () => {
      const s = this.state;
      if (s.status === 'stopped') return;
      if (this.anyBusy) {
        s.status = 'draining';
        this.log('Entry baru dihentikan. Posisi terbuka tetap dijaga sampai keluar.');
        this.notify('Entry baru dihentikan. Posisi terbuka tetap dijaga sampai keluar.');
      } else this.halt('Bot berhenti');
      this.save();
    });
  }

  /** Stop darurat: hentikan entry dan jual semua posisi sekarang juga. */
  panic() {
    return this.exclusive(async () => {
      const s = this.state;
      if (s.status === 'stopped' && !this.anyBusy) return;
      s.status = 'draining';
      s.closeNow = true;
      this.save();
      this.log('Stop darurat ditekan', 'warn');
      this.schedule(0);
    });
  }

  resetRisk() {
    return this.exclusive(async () => {
      const { day, dayPnl } = this.state.risk;
      // Batas harian sengaja tidak ikut direset.
      const lock = this.state.risk.lock?.type === 'daily' ? this.state.risk.lock : null;
      this.state.risk = { ...newRisk(), day, dayPnl, lock };
      this.save();
      this.log('Step kompensasi dan hitungan rugi beruntun dimulai dari nol');
    });
  }

  /** Target profit harian boleh diubah saat bot berjalan; batas rugi tidak. */
  setProfitTarget(value) {
    return this.exclusive(async () => {
      const s = this.state;
      const cfg = buildConfig({ dailyProfitTarget: value }, s.config);
      if (cfg.dailyProfitTarget > 0 && cfg.dailyProfitTarget <= s.risk.dayPnl) throw new Error('Target harus lebih besar dari profit hari ini, atau 0 untuk mematikan');
      s.config = cfg;
      if (s.risk.lock?.type === 'daily' && s.risk.dayPnl > 0) s.risk.lock = null; // terkunci karena target lama
      this.save();
      this.log(cfg.dailyProfitTarget ? `Target profit harian diubah ke ${cfg.dailyProfitTarget} USDT` : 'Target profit harian dimatikan');
    });
  }

  /** Untuk kasus aset sudah tidak ada di bursa, misalnya setelah reset bulanan Testnet. */
  forgetPosition(symbol) {
    return this.exclusive(async () => {
      const s = this.state;
      const slot = Object.hasOwn(s.slots, symbol) ? s.slots[symbol] : null;
      if (!slot) throw new Error('Koin tidak dikenal');
      if (s.status === 'running') throw new Error('Hentikan bot dulu');
      if (slot.guard) {
        // Stop yang tertinggal di Binance bisa menjual aset nanti, jadi dibatalkan dulu.
        try {
          if (!this.live[symbol]?.broker) await this.connect(symbol);
          await this.broker(slot).cancelStop(slot.guard.clientId);
        } catch (e) {
          if (e.ambiguous) throw new Error('Belum bisa membatalkan stop loss di Binance. Coba lagi sebentar lagi.');
          this.log(`Stop loss ${symbol} mungkin masih terpasang di Binance. Cek dan batalkan di sana.`, 'warn');
        }
      }
      s.slots[symbol] = newSlot(symbol);
      this.log(`Catatan posisi ${symbol} dihapus tanpa menjual aset`, 'warn');
      this.notify(`Catatan posisi ${symbol} dihapus tanpa menjual aset`);
      if (!this.anyBusy) this.halt('Bot berhenti');
      this.save();
    });
  }

  halt(msg, level) {
    clearTimeout(this.timer);
    this.state.status = 'stopped';
    this.state.closeNow = false;
    this.state.startedAt = null;
    this.view.note = '';
    this.log(msg, level);
    this.notify(msg);
  }

  // ---------- Putaran utama ----------

  schedule(ms) {
    clearTimeout(this.timer);
    if (this.autoTick) this.timer = setTimeout(() => this.loop(), ms);
  }

  async loop() {
    let wait = TICK_MS;
    try {
      await this.exclusive(() => this.tick());
      if (this.errors >= ALERT_AFTER) this.notify('Gangguan sudah pulih, bot kembali bekerja.');
      this.errors = 0;
      this.lastOk = Date.now();
      this.view.error = null;
    } catch (e) {
      this.errors += 1;
      if (this.view.error !== e.message) this.log(e.message, 'error');
      this.view.error = e.message;
      if (this.errors === ALERT_AFTER) {
        this.notify(`GANGGUAN: ${e.message}.${this.slots.some((x) => x.position) ? ' Ada posisi terbuka yang mungkin tidak terjaga stop loss-nya. Cek dashboard.' : ''}`);
      }
      // Gangguan satu koin tidak boleh membuat koin lain lama tidak dijaga.
      const longest = e.partial ? 15_000 : 60_000;
      wait = Math.max(Math.min(TICK_MS * 2 ** this.errors, longest), (e.retryAfter ?? 0) * 1000);
      if (e.code === -1021) this.live = {}; // jam komputer bergeser, sinkronkan ulang
    }
    if (this.state.status !== 'stopped') this.schedule(wait);
  }

  /** Satu putaran untuk semua koin. Koin yang gagal dilewati dan dicoba lagi, yang lain tetap jalan. */
  async tick() {
    const s = this.state;
    if (s.status === 'stopped') return;
    const cfg = s.config;
    const failed = new Map();
    const guarded = async (slot, fn) => {
      if (failed.has(slot)) return;
      try { await fn(); } catch (e) { failed.set(slot, e); }
    };
    const each = async (fn) => { for (const slot of this.slots) await guarded(slot, () => fn(slot)); };
    const together = (fn) => Promise.all(this.slots.map((slot) => guarded(slot, () => fn(slot))));

    await together(async (slot) => { if (!this.live[slot.symbol]?.broker) await this.connect(slot.symbol); });
    // Hasil order lama dicatat dulu, sebelum hari berganti.
    const waiting = new Set();
    await each(async (slot) => {
      if (slot.pending && !(await this.resolvePending(slot))) waiting.add(slot);
      else if (slot.guard) await this.checkGuard(slot);
    });
    await together(async (slot) => { this.live[slot.symbol].price = await this.broker(slot).price(); });

    const ready = this.slots.find((slot) => !failed.has(slot));
    if (ready) {
      const now = this.broker(ready).now();
      await guarded(ready, () => this.refreshBalance(ready));
      const { day, dayPnl } = s.risk;
      rollDay(s.risk, now, cfg);
      if (day !== null && day !== s.risk.day) this.notify(this.dailySummary(day, dayPnl));

      await each(async (slot) => { if (!waiting.has(slot)) await this.trade(slot); });
      await each(async (slot) => { if (slot.position && !slot.pending) await this.ensureGuard(slot); });
      // Order di putaran ini mengubah saldo; ambil lagi sebelum bot mungkin berhenti.
      await this.refreshBalance(ready).catch(() => {});
    }

    s.closeNow = Boolean(s.closeNow && this.anyBusy);
    const open = this.slots.filter((x) => x.position).length;
    if (s.status === 'draining' && !this.anyBusy) this.halt('Semua posisi sudah tertutup, bot berhenti');
    else if (s.status === 'draining') this.view.note = 'Menjaga posisi sampai keluar, tanpa entry baru';
    else this.view.note = entryBlock(s.risk, cfg, this.floating()) ?? (open ? `Menjaga ${open} posisi, memantau ${this.slots.length} koin` : `Memantau ${this.slots.length} koin, menunggu sinyal entry`);
    this.save();

    if (failed.size) {
      const [[slot, e]] = failed;
      const err = Object.assign(new Error(`${slot.symbol}: ${e.message}`), { code: e.code, retryAfter: Math.max(...[...failed.values()].map((x) => x.retryAfter ?? 0)) });
      err.partial = failed.size < this.slots.length;
      throw err;
    }
  }

  async trade(slot) {
    const s = this.state;
    const live = this.live[slot.symbol];
    const now = live.broker.now();
    if (slot.position) {
      slot.position.peak = Math.max(slot.position.peak ?? slot.position.price, live.price);
      const reason = this.exitReason(slot, live.price, now);
      if (reason) await this.exit(slot, reason);
    }
    const signal = await this.readSignal(slot, now);
    if (signal.action === 'sell' && slot.position) await this.exit(slot, signal.reason);
    else if (signal.action === 'buy' && !slot.position && s.status === 'running') await this.enter(slot, signal.reason, now);
  }

  async refreshBalance(slot) {
    if (this.view.balance !== null && !this.balanceStale) return;
    this.view.balance = await this.broker(slot).balance();
    this.balanceStale = false;
  }

  dailySummary(day, pnl) {
    const { config: cfg } = this.state;
    const list = this.store.trades().filter((t) => t.mode === cfg.mode && Math.floor((t.exitTime + cfg.tzOffsetMin * 60_000) / 86_400_000) === day);
    const wins = list.filter((t) => t.pnl >= 0).length;
    const date = new Date(day * 86_400_000).toLocaleDateString('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'long' });
    const open = this.slots.filter((x) => x.position).map((x) => x.symbol);
    const note = open.length ? `Posisi terbuka: ${open.join(', ')} (${signed(this.floating())} USDT)` : 'Tidak ada posisi terbuka';
    return `Ringkasan ${date}\nHasil: ${signed(pnl)} USDT\nTrade: ${list.length} (menang ${wins}, kalah ${list.length - wins})\n${note}`;
  }

  exitReason(slot, price, now) {
    const { risk, config, closeNow } = this.state;
    if (closeNow) return 'Stop darurat';
    const lv = exitLevels(slot.position, risk, config, this.floating(slot));
    if (price <= lv.stop) return lv.stopReason;
    if (price >= lv.takeProfit) return 'Take profit';
    if (config.maxHoldCandles && now - slot.position.time >= config.maxHoldCandles * INTERVALS[config.interval]) return 'Batas waktu posisi';
    return null;
  }

  /** Strategi candle dievaluasi sekali per candle baru; jadwal sinyal mengikuti jam. */
  async readSignal(slot, now) {
    const cfg = this.state.config;
    const live = this.live[slot.symbol];
    const ms = INTERVALS[cfg.interval];
    let signal = { action: null, reason: '' };
    if (live.lastCandle == null || now >= live.lastCandle + 2 * ms + 500) {
      const candles = (await live.broker.klines(WINDOW + 1)).filter((c) => c.closeTime < now).slice(-WINDOW);
      const latest = candles.at(-1)?.openTime ?? null;
      const isNew = live.lastCandle != null && latest > live.lastCandle;
      // Candle yang sudah lama tutup (misalnya laptop baru bangun) tidak dipakai untuk entry.
      const fresh = isNew && now - candles.at(-1).closeTime < Math.min(ms / 2, MAX_SIGNAL_DELAY_MS);
      live.lastCandle = latest;
      live.candles = candles.slice(-96).map((c) => ({ t: c.closeTime, v: c.close }));
      live.levels = signalLevels(candles, cfg);
      if (isNew && cfg.strategy !== 'signal') {
        signal = candleSignal(candles, cfg);
        if (signal.action === 'buy' && !fresh) signal = { action: null, reason: '' };
      }
    }
    if (cfg.strategy === 'signal') {
      signal = dueSignal(parseSchedule(cfg.schedule), Math.max(live.lastClock, now - MAX_SIGNAL_DELAY_MS), now, cfg.tzOffsetMin);
    }
    live.lastClock = now;
    return signal;
  }

  // ---------- Order ----------

  async enter(slot, reason, now) {
    const s = this.state;
    if (now < slot.cooldownUntil) return;
    if (entryBlock(s.risk, s.config, this.floating())) return;
    const quote = orderSize(s.risk, s.config);
    const balance = await this.broker(slot).balance();
    this.view.balance = balance;
    if (balance < quote * 1.005) {
      this.log(`Entry ${slot.symbol} dilewati: saldo ${balance.toFixed(2)} USDT tidak cukup untuk ${quote} USDT`, 'warn');
      return;
    }
    await this.send(slot, { side: 'buy', quote, reason });
  }

  async exit(slot, reason) {
    // Stop di Binance mengunci asetnya, jadi harus dilepas dulu. Bisa saja stop itu sudah lebih dulu menjual.
    if (slot.guard) await this.releaseGuard(slot);
    if (!slot.position) return;
    const qty = floorStep(slot.position.qty, this.broker(slot).rules.step);
    await this.send(slot, { side: 'sell', qty, reason });
  }

  /** Order dicatat SEBELUM dikirim, jadi tidak hilang atau terkirim dua kali kalau koneksi putus. */
  async send(slot, order) {
    slot.pending = { ...order, clientId: `bot-${randomUUID().slice(0, 30)}`, time: this.broker(slot).now() };
    this.save();
    let fill;
    try {
      fill = await this.broker(slot).order(slot.pending);
    } catch (e) {
      if (!e.ambiguous) {
        slot.pending = null;
        this.save();
      }
      throw e;
    }
    this.settle(slot, fill);
  }

  async resolvePending(slot) {
    const fill = await this.broker(slot).lookup(slot.pending);
    if (fill) {
      this.log(`Status order ${slot.symbol} yang sempat terputus sudah ditemukan`);
      this.settle(slot, fill);
      return true;
    }
    if (this.broker(slot).now() - slot.pending.time < LOOKUP_GRACE_MS) return false;
    this.log(`Order ${slot.symbol} sebelumnya tidak pernah sampai ke Binance`, 'warn');
    slot.pending = null;
    this.save();
    return true;
  }

  settle(slot, fill) {
    const s = this.state;
    const { side, reason, time } = slot.pending;
    slot.pending = null;
    if (fill.qty > 0) {
      if (side === 'buy') {
        slot.position = { symbol: slot.symbol, qty: fill.qty, price: fill.price, cost: fill.quote + fill.fee, time, reason, step: s.risk.step };
        this.log(`Beli ${fill.qty} ${slot.symbol} di ${fill.price.toFixed(4)}. ${reason}`);
        this.notify(`BELI ${slot.symbol}\nHarga: ${fill.price.toFixed(4)}\nNominal: ${slot.position.cost.toFixed(2)} USDT\nAlasan: ${reason}`);
      } else this.closePosition(slot, fill, reason, time);
    } else this.log(`Order ${slot.symbol} tidak terisi`, 'warn');
    this.balanceStale = true; // diambil ulang di akhir putaran
    this.save();
  }

  closePosition(slot, fill, reason, time) {
    const s = this.state;
    const p = slot.position;
    const { minNotional } = this.broker(slot).rules;
    const leftQty = Math.max(0, p.qty - fill.qty);
    const partial = leftQty * fill.price >= minNotional;
    const cost = partial ? p.cost * (fill.qty / p.qty) : p.cost;
    // Sisa pecahan yang terlalu kecil untuk dijual dihitung sesuai harga pasar.
    const pnl = fill.quote - fill.fee + (partial ? 0 : leftQty * fill.price) - cost;
    rollDay(s.risk, time, s.config);
    const wasLocked = Boolean(s.risk.lock);
    recordTrade(s.risk, pnl, s.config);
    this.store.addTrade({
      mode: s.config.mode, symbol: p.symbol, strategy: s.config.strategy, step: p.step,
      entryTime: p.time, entryPrice: p.price, entryReason: p.reason,
      exitTime: time, exitPrice: fill.price, exitReason: reason, qty: fill.qty, cost, pnl,
    });
    slot.position = partial ? { ...p, qty: leftQty, cost: p.cost - cost } : null;
    slot.cooldownUntil = time + s.config.cooldownCandles * INTERVALS[s.config.interval];
    this.log(`Jual ${fill.qty} ${p.symbol} di ${fill.price.toFixed(4)}, hasil ${signed(pnl)} USDT. ${reason}`, pnl >= 0 ? 'info' : 'warn');
    this.notify(`JUAL ${p.symbol}\nHarga: ${fill.price.toFixed(4)}\nHasil: ${signed(pnl)} USDT\nHasil hari ini: ${signed(s.risk.dayPnl)} USDT\nAlasan: ${reason}`);
    if (s.risk.lock && !wasLocked) {
      this.log(`Entry dikunci: ${s.risk.lock.reason}`, 'warn');
      this.notify(`Entry dikunci: ${s.risk.lock.reason}. ${s.risk.lock.type === 'daily' ? 'Terbuka lagi besok.' : 'Buka lewat tombol Reset di dashboard.'}`);
    }
  }

  // ---------- Stop loss di Binance ----------

  /** Stop bisa terisi kapan saja, termasuk saat bot mati. */
  async checkGuard(slot) {
    const broker = this.broker(slot);
    const r = await broker.status(slot.guard.clientId, 'sell');
    if (r.state === 'open') { slot.guard.live = true; return; }
    if (r.state === 'missing' && broker.now() - slot.guard.time < LOOKUP_GRACE_MS) return;
    this.finishGuard(slot, r);
  }

  finishGuard(slot, { fill, time }) {
    const { reason } = slot.guard;
    slot.guard = null;
    if (fill?.qty > 0) {
      this.closePosition(slot, fill, `${reason} di Binance`, time);
      this.balanceStale = true;
    }
    this.save();
  }

  async releaseGuard(slot) {
    const broker = this.broker(slot);
    await broker.cancelStop(slot.guard.clientId);
    const r = await broker.status(slot.guard.clientId, 'sell');
    if (r.state === 'open') throw new Error('Pembatalan stop loss masih diproses Binance');
    if (r.state === 'missing' && broker.now() - slot.guard.time < LOOKUP_GRACE_MS) throw new Error('Status stop loss di Binance belum jelas');
    this.finishGuard(slot, r);
  }

  /** Memasang stop, atau menggesernya saat trailing stop atau batas harian berubah. */
  async ensureGuard(slot) {
    const s = this.state;
    const broker = this.broker(slot);
    if (!broker.supportsStop) return;
    const { rules } = broker;
    // Rugi koin lain tidak dihitung di sini karena berubah terus; bot yang menjaga batas gabungan.
    const lv = exitLevels(slot.position, s.risk, s.config);
    const stopPrice = floorStep(lv.stop, rules.tick);
    if (this.live[slot.symbol].price <= stopPrice) return; // bot sendiri yang menjual di putaran berikutnya
    if (slot.guard) {
      if (Math.abs(stopPrice / slot.guard.stopPrice - 1) <= GUARD_MOVE) return;
      await this.releaseGuard(slot);
      if (!slot.position) return;
    }
    const now = broker.now();
    const p = slot.position;
    if (now < (p.guardRetryAt ?? 0)) return;
    const qty = floorStep(p.qty, rules.step);
    slot.guard = { clientId: `stop-${randomUUID().slice(0, 30)}`, stopPrice, qty, reason: lv.stopReason, time: now, live: false };
    this.save(); // dicatat sebelum dikirim, sama seperti order lain
    try {
      await broker.placeStop(slot.guard);
    } catch (e) {
      if (e.ambiguous) throw e; // dicek lewat checkGuard di putaran berikutnya
      slot.guard = null;
      p.guardRetryAt = now + GUARD_RETRY_MS;
      if (!p.guardWarned) {
        p.guardWarned = true;
        this.log(`Stop loss ${slot.symbol} gagal dipasang di Binance: ${e.message}`, 'warn');
        this.notify(`PERINGATAN: stop loss ${slot.symbol} gagal dipasang di Binance (${e.message}). Untuk sementara hanya dijaga bot, jadi komputer harus tetap menyala.`);
      }
      this.save();
      return;
    }
    slot.guard.live = true;
    this.log(`Stop loss ${slot.symbol} terpasang di Binance: ${stopPrice}`);
    if (!p.guardNotified || p.guardWarned) this.notify(`Stop loss ${slot.symbol} terpasang di Binance: ${stopPrice}`);
    p.guardNotified = true;
    p.guardWarned = false;
    this.save();
  }

  // ---------- Data untuk dashboard ----------

  snapshot() {
    const s = this.state;
    const cfg = s.config;
    const trades = this.store.trades().filter((t) => t.mode === cfg.mode);
    const tz = cfg.tzOffsetMin * 60_000;
    const day = (t) => Math.floor((t + tz) / 86_400_000);
    const today = trades.filter((t) => day(t.exitTime) === day(Date.now()));
    const todayWins = today.filter((t) => t.pnl >= 0).length;
    // Selama bot berhenti tidak ada yang mengganti hari, jadi hasil kemarin jangan tampil sebagai hari ini.
    const risk = structuredClone(s.risk);
    rollDay(risk, Date.now(), cfg);
    const coins = this.slots.map((slot) => {
      const live = this.live[slot.symbol];
      const p = slot.position;
      let position = null;
      if (p) {
        const lv = exitLevels(p, s.risk, cfg, this.floating(slot));
        position = {
          ...p, stop: lv.stop, takeProfit: lv.takeProfit, pnl: live?.price ? floatingPnl(p, live.price, cfg) : null,
          guard: cfg.mode === 'paper' ? 'paper' : slot.guard?.live ? slot.guard.stopPrice : null,
        };
      }
      let signal = null;
      if (live?.levels && live.price) {
        const { buy, sell, byTrend } = live.levels;
        const away = (level) => (level / live.price - 1) * 100;
        signal = { buy, byTrend, buyPct: away(buy), sell, sellPct: away(sell), cooldownUntil: slot.cooldownUntil > Date.now() ? slot.cooldownUntil : null };
      }
      return { symbol: slot.symbol, signal, price: live?.price ?? null, candles: live?.candles ?? [], pending: Boolean(slot.pending), position };
    });
    const nextSize = orderSize(s.risk, cfg);
    // Candle yang sedang berjalan tutup satu candle setelah candle terakhir yang sudah tutup.
    const closes = this.slots.map((x) => this.live[x.symbol]?.lastCandle).filter((t) => t != null).map((t) => t + 2 * INTERVALS[cfg.interval]);
    const nextCheck = s.status !== 'stopped' && cfg.strategy !== 'signal' && closes.length ? Math.min(...closes) : null;
    return {
      status: s.status, config: cfg, coins, risk,
      startedAt: s.startedAt, today: { wins: todayWins, losses: today.length - todayWins },
      nextCheck, entryBlock: s.status === 'running' ? entryBlock(risk, cfg, this.floating()) : 'Bot tidak mencari entry baru',
      nextSize, floating: this.floating(), ...this.view,
      balance: this.view.balance ?? (cfg.mode === 'paper' ? s.paperCash : null),
      totalPnl: trades.reduce((a, t) => a + t.pnl, 0),
      tradeCount: trades.length, wins: trades.filter((t) => t.pnl >= 0).length,
      trades: trades.slice(-100).reverse(), logs: this.logs.slice(0, 40),
    };
  }
}
