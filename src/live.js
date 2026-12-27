// Harga pasar asli per detik untuk grafik dashboard. Hanya tampilan: bot tidak memakai data ini untuk trading.
export const STREAM_URL = 'wss://data-stream.binance.vision';
const FLUSH_MS = 1000;
const SILENT_MS = 30_000; // tidak ada kabar selama ini berarti sambungan mati diam-diam
const RETRY_MAX_MS = 30_000;

/** Satu sambungan ke Binance dipakai bersama semua layar, dan hanya terbuka selama ada yang menonton. */
export class LiveFeed {
  constructor({ symbols, connect = (url) => new WebSocket(url), flushMs = FLUSH_MS }) {
    Object.assign(this, { symbols, connect, flushMs });
    this.listeners = new Set();
    this.prices = {};
    this.changed = false;
    this.fails = 0;
  }

  /** Mengembalikan fungsi untuk berhenti menonton. */
  watch(fn) {
    this.listeners.add(fn);
    if (!this.flusher) this.flusher = setInterval(() => this.flush(), this.flushMs);
    if (!this.socket && !this.retry) this.open();
    return () => {
      if (this.listeners.delete(fn) && !this.listeners.size) this.close();
    };
  }

  open() {
    this.key = this.symbols().join();
    this.prices = {};
    this.lastMessage = Date.now();
    const streams = this.key.split(',').map((x) => `${x.toLowerCase()}@miniTicker`).join('/');
    const socket = this.connect(`${STREAM_URL}/stream?streams=${streams}`);
    this.socket = socket;
    socket.addEventListener('message', ({ data }) => {
      if (socket !== this.socket) return;
      let tick;
      try { tick = JSON.parse(data).data; } catch { return; }
      const price = Number(tick?.c);
      if (!tick?.s || !(price > 0)) return;
      this.prices[tick.s] = price;
      this.changed = true;
      this.fails = 0;
      this.lastMessage = Date.now();
    });
    socket.addEventListener('error', () => {}); // selalu diikuti close
    socket.addEventListener('close', () => { if (socket === this.socket) this.reopen(); });
  }

  drop() {
    const { socket } = this;
    this.socket = null;
    try { socket?.close(); } catch { /* memang sudah tertutup */ }
  }

  reopen() {
    this.drop();
    const wait = Math.min(RETRY_MAX_MS, 1000 * 2 ** this.fails);
    this.fails += 1;
    this.retry = setTimeout(() => { this.retry = null; this.open(); }, wait);
  }

  flush() {
    if (this.socket && this.symbols().join() !== this.key) { this.drop(); this.open(); return; }
    if (this.socket && Date.now() - this.lastMessage > SILENT_MS) { this.reopen(); return; }
    if (!this.changed) return;
    this.changed = false;
    const update = { t: Date.now(), prices: { ...this.prices } };
    for (const fn of this.listeners) fn(update);
  }

  close() {
    clearInterval(this.flusher);
    clearTimeout(this.retry);
    this.flusher = this.retry = null;
    this.drop();
  }
}
