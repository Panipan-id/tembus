const API = 'https://api.telegram.org';
const MAX_QUEUE = 50;

/** Memanggil Bot API. Pesan error tidak pernah memuat URL karena token ada di dalamnya. */
async function call(fetchFn, token, method, params, timeoutMs = 10_000) {
  let res, body;
  try {
    res = await fetchFn(`${API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params), signal: AbortSignal.timeout(timeoutMs),
    });
    body = await res.json();
  } catch {
    throw Object.assign(new Error('Tidak bisa terhubung ke Telegram'), { retry: true });
  }
  if (body.ok) return body.result;
  const hint = {
    401: 'Token bot Telegram salah', 404: 'Token bot Telegram salah',
    403: 'Bot diblokir atau belum Anda sapa di Telegram', 409: 'Token bot ini sedang dipakai program lain',
  }[res.status] ?? (/chat not found/i.test(body.description) ? 'Chat ID salah, atau bot belum Anda sapa di Telegram' : `Telegram: ${body.description ?? `HTTP ${res.status}`}`);
  throw Object.assign(new Error(hint), {
    retry: res.status === 429 || res.status >= 500,
    waitMs: (body.parameters?.retry_after ?? 0) * 1000,
  });
}

/** Mengirim pesan berurutan di latar belakang. Gangguan Telegram tidak pernah menghentikan bot. */
export class Telegram {
  constructor(env = process.env, { fetchFn = fetch, retryMs = 1000 } = {}) {
    this.token = env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
    const chatId = env.TELEGRAM_CHAT_ID?.trim() ?? '';
    this.badChatId = Boolean(chatId) && !/^-?\d+$/.test(chatId);
    this.chatId = this.badChatId ? '' : chatId;
    Object.assign(this, { fetchFn, retryMs, queue: [], sending: null, error: null });
  }
  get configured() { return Boolean(this.token && this.chatId); }
  status() { return { configured: this.configured, hasToken: Boolean(this.token), badChatId: this.badChatId, error: this.error }; }

  notify(text) {
    if (!this.configured) return;
    this.queue.push(text);
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
    this.sending ??= this.drain().finally(() => { this.sending = null; });
  }

  async drain() {
    while (this.queue.length) {
      const text = this.queue.shift();
      await this.retrying(5, () => this.send(text)).catch(() => {}); // error tersimpan di this.error
    }
  }

  /** Koneksi ke Telegram kadang diputus jaringan, jadi gangguan sementara dicoba lagi. */
  async retrying(times, fn) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        if (!e.retry || attempt >= times) throw e;
        await new Promise((r) => setTimeout(r, Math.max(e.waitMs ?? 0, this.retryMs * 2 ** (attempt - 1))));
      }
    }
  }

  call(method, params, timeoutMs) { return call(this.fetchFn, this.token, method, params, timeoutMs); }

  /** extra: misalnya tombol. */
  async send(text, extra = {}) {
    if (this.badChatId) throw new Error('TELEGRAM_CHAT_ID harus berupa angka');
    if (!this.configured) throw new Error('TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID belum diisi di file .env');
    try {
      await call(this.fetchFn, this.token, 'sendMessage', { chat_id: this.chatId, text, ...extra });
      this.error = null;
    } catch (e) {
      this.error = e.message;
      throw e;
    }
  }

  /** Chat yang baru menyapa bot, untuk membantu pengguna menemukan chat ID-nya. */
  async recentChats() {
    if (!this.token) throw new Error('TELEGRAM_BOT_TOKEN belum diisi di file .env');
    const updates = await call(this.fetchFn, this.token, 'getUpdates', { allowed_updates: ['message'] });
    const chats = new Map(updates.filter((u) => u.message).map((u) => [u.message.chat.id, u.message.chat]));
    return [...chats.values()].map((c) => ({ id: String(c.id), name: c.title ?? [c.first_name, c.last_name].filter(Boolean).join(' '), username: c.username ?? null }));
  }
}
