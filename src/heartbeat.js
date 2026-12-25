const EVERY_MS = 5 * 60_000;
const STUCK_MS = 5 * 60_000; // tanpa putaran berhasil selama ini, bot dianggap macet

/** Bot yang dihentikan pengguna tetap sehat; bot yang aktif harus baru saja menyelesaikan satu putaran. */
export const isHealthy = ({ status, startedAt, lastOk }, now = Date.now()) => status === 'stopped' || now - Math.max(lastOk ?? 0, startedAt ?? 0) < STUCK_MS;

/**
 * Mengirim tanda hidup ke layanan pemantau. Kalau tandanya berhenti (Mac mati, internet putus,
 * atau bot macet), layanan itu yang mengabari pengguna. Tidak ada data bot yang ikut terkirim.
 */
export class Heartbeat {
  constructor({ url = process.env.HEALTHCHECK_URL, healthy = () => true, fetchFn = fetch } = {}) {
    Object.assign(this, { url: (url ?? '').trim(), healthy, fetchFn, last: null, error: null, valid: false });
    if (this.url) {
      try { this.valid = new URL(this.url).protocol === 'https:'; } catch { /* bukan alamat */ }
      if (!this.valid) this.error = 'HEALTHCHECK_URL harus berupa alamat https:// lengkap';
    }
  }
  async check(now = Date.now()) {
    if (!this.valid || this.busy || (this.last && now - this.last < EVERY_MS)) return;
    if (!this.healthy()) { this.error = 'Bot sedang bermasalah, jadi tanda hidup ditahan'; return; }
    this.busy = true;
    try {
      const res = await this.fetchFn(this.url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      // Healthchecks.io menjawab 200 "OK (not found)" untuk alamat yang tidak terdaftar.
      if ((await res.text()).slice(0, 200).includes('not found')) throw new Error('Layanan pemantau tidak mengenal alamat ini. Salin ulang alamat ping-nya');
      if (!res.ok) throw new Error(`Layanan pemantau menolak (${res.status}). Cek alamatnya`);
      this.last = now;
      this.error = null;
    } catch (e) {
      // Pesan bawaan fetch tidak ditampilkan apa adanya, karena bisa memuat alamat rahasianya.
      this.error = e.message.startsWith('Layanan') ? e.message : 'Layanan pemantau tidak bisa dihubungi';
    } finally { this.busy = false; }
  }
  start() {
    this.check();
    this.timer = setInterval(() => this.check(), 60_000); // yang gagal dicoba lagi semenit kemudian
    this.timer.unref();
  }
  status() { return { configured: Boolean(this.url), last: this.last, error: this.error }; }
}
