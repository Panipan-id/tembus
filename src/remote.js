import { randomUUID } from 'node:crypto';

const FRESH_MS = 120_000; // perintah yang lebih tua (misalnya dikirim saat Mac mati) diabaikan
const CONFIRM_MS = 60_000;
const POLL_S = 25;
const MENU = {
  reply_markup: {
    keyboard: [[{ text: 'Status' }, { text: 'Laporan' }], [{ text: 'Mulai bot' }, { text: 'Hentikan' }], [{ text: 'Tutup semua posisi' }]],
    resize_keyboard: true, is_persistent: true,
  },
};

const num = (v, d = 2) => (v == null ? '-' : v.toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }));
const signed = (v) => (v == null ? '-' : `${v >= 0 ? '+' : ''}${num(v)}`);
const clock = (t, tz) => new Date(t + tz * 60_000).toISOString().slice(11, 16).replace(':', '.');
const price = (v) => num(v, v >= 1000 ? 2 : 4);

export function statusText(s) {
  const open = s.coins.filter((c) => c.position);
  const lines = [
    `Tembus [${s.config.mode === 'paper' ? 'SIMULASI' : 'TESTNET'}] ${{ running: 'Berjalan', draining: 'Menunggu posisi keluar', stopped: 'Berhenti' }[s.status]}`,
    ...(s.error ? [`GANGGUAN: ${s.error}`] : []),
    ...(s.risk.lock ? [`Entry dikunci: ${s.risk.lock.reason}`] : []),
    '',
    `Hasil hari ini: ${signed(s.risk.dayPnl)} USDT`,
    `Total semua hari: ${signed(s.totalPnl)} USDT (${s.tradeCount} trade)`,
    `Saldo: ${num(s.balance)} USDT`,
    '',
  ];
  if (!open.length) lines.push('Tidak ada posisi terbuka');
  for (const { symbol, price: now, position: p } of open) lines.push(`${symbol}: ${signed(p.pnl)} USDT`, `  masuk ${price(p.price)}, sekarang ${price(now)}, stop ${price(p.stop)}`);
  const waiting = s.status === 'running' ? s.coins.filter((c) => !c.position && !c.pending && c.signal) : [];
  if (waiting.length) lines.push('', 'Jarak ke sinyal beli:');
  for (const { symbol, signal: g } of waiting) lines.push(`${symbol}: ${g.buyPct >= 0 ? `perlu naik ${num(g.buyPct)}%` : 'sudah di atas batas, menunggu candle tutup'}`);
  if (s.nextCheck) lines.push(`Dicek lagi pukul ${clock(s.nextCheck, s.config.tzOffsetMin)}`);
  for (const c of s.coins) if (c.pending) lines.push(`${c.symbol}: order sedang dicek`);
  return lines.join('\n');
}

/**
 * Menerima perintah dari chat pribadi pemilik saja. Chat ID pribadi sama dengan ID akunnya,
 * jadi pengirim dan chat dicek dua-duanya. Pengirim lain tidak dibalas sama sekali.
 */
export class Remote {
  constructor({ telegram, engine, weekly = null, enabled = true, retryMs = 5000 }) {
    Object.assign(this, { telegram, engine, weekly, retryMs, error: null, confirm: null, connected: false });
    this.enabled = Boolean(enabled && telegram.configured && !telegram.chatId.startsWith('-'));
  }
  status() { return { enabled: this.enabled, connected: this.connected, error: this.error }; }

  reply(text, extra = MENU) { return this.telegram.retrying(3, () => this.telegram.send(text, extra)); }

  async start() {
    if (!this.enabled || this.running) return;
    this.running = true;
    let fails = 0;
    while (this.running) {
      try {
        await this.poll();
        if (!this.connected || this.error) console.log('Kendali Telegram tersambung');
        Object.assign(this, { connected: true, error: null });
        fails = 0;
      } catch (e) {
        fails += 1;
        // Long polling memang sesekali terputus; baru dilaporkan kalau berulang.
        if (fails === 3) { this.error = e.message; console.error(`Kendali Telegram terganggu: ${e.message}`); }
        await new Promise((r) => { setTimeout(r, Math.max(e.waitMs ?? 0, Math.min(this.retryMs * fails, 60_000))); });
      }
    }
  }
  stop() { this.running = false; }

  async poll(now = Date.now) {
    const updates = await this.telegram.call('getUpdates', {
      timeout: POLL_S, allowed_updates: ['message', 'callback_query'], ...(this.offset ? { offset: this.offset } : {}),
    }, (POLL_S + 10) * 1000);
    let stale = false;
    for (const u of updates) {
      this.offset = u.update_id + 1; // maju dulu: perintah boleh hilang, tidak boleh dijalankan dua kali
      try {
        if (u.callback_query) await this.onButton(u.callback_query, now());
        else if (u.message && this.isOwner(u.message.from, u.message.chat) && !u.message.forward_origin) {
          if (now() - u.message.date * 1000 > FRESH_MS) stale = true;
          else await this.onMessage(String(u.message.text ?? ''), now());
        }
      } catch (e) {
        await this.reply(`Gagal: ${e.message}`).catch(() => {});
      }
    }
    if (stale) await this.reply('Perintah lama diabaikan karena dikirim saat bot tidak tersambung. Kirim lagi kalau masih perlu.').catch(() => {});
  }

  isOwner(from, chat) {
    const id = this.telegram.chatId;
    return String(from?.id) === id && String(chat?.id) === id && chat.type === 'private';
  }
  get busyCoins() { return this.engine.snapshot().coins.filter((c) => c.position || c.pending); }

  async onMessage(text, now) {
    const { engine } = this;
    const status = engine.state.status;
    switch (text.trim().toLowerCase()) {
      case 'status': case '/status':
        return this.reply(statusText(engine.snapshot()));
      case 'laporan': case '/laporan':
        if (!this.weekly) return this.reply('Laporan tidak tersedia.');
        return this.reply(await this.weekly.current());
      // Untuk mulai dan berhenti, engine sendiri yang mengirim kabar kalau berhasil.
      case 'mulai bot':
        if (status === 'running') return this.reply('Bot sudah berjalan.');
        engine.log('Perintah Telegram: Mulai bot');
        return engine.start();
      case 'hentikan':
        if (status === 'stopped') return this.reply('Bot sudah berhenti.');
        if (status === 'draining') return this.reply('Entry baru sudah dihentikan. Posisi terbuka dijaga sampai keluar.');
        engine.log('Perintah Telegram: Hentikan');
        return engine.stop();
      case 'tutup semua posisi': {
        const coins = this.busyCoins;
        if (!coins.length) return this.reply('Tidak ada posisi terbuka.');
        this.confirm = { id: randomUUID(), until: now + CONFIRM_MS };
        return this.reply(`Jual ${coins.map((c) => c.symbol).join(', ')} sekarang di harga pasar dan hentikan bot?\nTombol ini berlaku 60 detik.`, {
          reply_markup: { inline_keyboard: [[{ text: 'Ya, jual semua', callback_data: `ya:${this.confirm.id}` }, { text: 'Batal', callback_data: `batal:${this.confirm.id}` }]] },
        });
      }
      default: // termasuk /start, yang di Telegram berarti "sapa bot", bukan memulai trading
        return this.reply('Pilih perintah lewat tombol di bawah. Pengaturan hanya bisa diubah di dashboard.');
    }
  }

  async onButton(q, now) {
    if (!this.isOwner(q.from, q.message?.chat)) return;
    const [answer, id] = String(q.data).split(':');
    const valid = this.confirm?.id === id && now <= this.confirm.until;
    if (this.confirm?.id === id) this.confirm = null; // sekali pakai
    let text = 'Dibatalkan. Tidak ada yang dijual.';
    if (answer === 'ya' && !valid) text = 'Tombol sudah kedaluwarsa. Tidak ada yang dijual.';
    else if (answer === 'ya') {
      this.engine.log('Perintah Telegram: Tutup semua posisi', 'warn');
      await this.engine.panic();
      text = 'Menutup semua posisi. Kabar tiap penjualan menyusul.';
    }
    // Tampilan saja; kegagalannya tidak boleh terbaca sebagai perintah gagal.
    await this.telegram.call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    await this.telegram.call('editMessageText', { chat_id: this.telegram.chatId, message_id: q.message.message_id, text }).catch(() => this.reply(text));
  }
}
