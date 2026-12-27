import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['state.json', 'trades.jsonl', 'profile.json']; // password dan .env sengaja tidak ikut
const KEEP = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BUNDLE = 'tembus-kode.bundle';
const run = promisify(execFile);
const p2 = (n) => String(n).padStart(2, '0');
export const dayName = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** Data uji (DATA_DIR sendiri) tidak pernah masuk ke folder cadangan asli. */
export function backupDir(env = process.env) {
  const custom = env.BACKUP_DIR?.trim().replace(/^~(?=\/)/, homedir());
  if (custom) return custom;
  return env.DATA_DIR ? null : join(homedir(), 'Tembus-Backup');
}
export const listBackups = (target) => (existsSync(target) ? readdirSync(target).filter((n) => DAY.test(n)).sort() : []);

/** Menyalin data ke folder bertanggal. Folder sementara dipakai supaya cadangan setengah jadi tidak pernah terlihat utuh. */
export function copyData(dataDir, target, day = dayName()) {
  if (!existsSync(join(dataDir, 'state.json'))) throw new Error('Belum ada data untuk dicadangkan');
  JSON.parse(readFileSync(join(dataDir, 'state.json'), 'utf8')); // jangan mengganti cadangan bagus dengan data rusak
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const tmp = join(target, `.${day}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { mode: 0o700 });
  for (const f of FILES) {
    if (!existsSync(join(dataDir, f))) continue;
    copyFileSync(join(dataDir, f), join(tmp, f));
    chmodSync(join(tmp, f), 0o600);
  }
  rmSync(join(target, day), { recursive: true, force: true });
  renameSync(tmp, join(target, day));
  for (const old of listBackups(target).slice(0, -KEEP)) rmSync(join(target, old), { recursive: true });
  return join(target, day);
}

/** Seluruh riwayat Git dalam satu file. Hanya berisi yang sudah di-commit. */
export async function bundleCode(root, target) {
  if (!existsSync(join(root, '.git'))) return false;
  const tmp = join(target, `.${BUNDLE}.tmp`);
  await run('git', ['-C', root, 'bundle', 'create', tmp, '--all']);
  chmodSync(tmp, 0o600);
  renameSync(tmp, join(target, BUNDLE));
  return true;
}

/** Mengembalikan data. Bot selalu kembali dalam keadaan berhenti, dan data saat ini disimpan dulu. */
export function restoreData(dataDir, target, day, now = new Date()) {
  if (!DAY.test(day ?? '') || !existsSync(join(target, day, 'state.json'))) throw new Error(`Cadangan ${day ?? ''} tidak ditemukan`);
  const state = JSON.parse(readFileSync(join(target, day, 'state.json'), 'utf8'));
  mkdirSync(dataDir, { recursive: true });
  const saved = join(target, `sebelum-pulih-${dayName(now)}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`);
  mkdirSync(saved, { recursive: true, mode: 0o700 });
  for (const f of FILES) if (existsSync(join(dataDir, f))) copyFileSync(join(dataDir, f), join(saved, f));
  for (const f of FILES) {
    const from = join(target, day, f);
    if (existsSync(from)) {
      const text = f === 'state.json' ? JSON.stringify({ ...state, status: 'stopped', closeNow: false }, null, 2) : readFileSync(from);
      writeFileSync(join(dataDir, `${f}.tmp`), text, { mode: 0o600 });
      renameSync(join(dataDir, `${f}.tmp`), join(dataDir, f));
    } else if (f !== 'profile.json') rmSync(join(dataDir, f), { force: true }); // salinannya sudah ada di `saved`
  }
  const open = Object.values(state.slots ?? {}).filter((s) => s.position || s.pending).map((s) => s.symbol);
  return { saved, open };
}

/** Dijalankan aplikasi: sekali sehari, dicek tiap jam supaya tetap jalan setelah Mac bangun dari tidur. */
export class DailyBackup {
  constructor({ dataDir, target, root = ROOT, notify = () => {} }) {
    Object.assign(this, { dataDir, target, root, notify, error: null });
  }
  async check() {
    if (!this.target || this.busy) return;
    this.busy = true;
    try {
      if (!existsSync(join(this.target, dayName())) && existsSync(join(this.dataDir, 'state.json'))) {
        copyData(this.dataDir, this.target);
        await bundleCode(this.root, this.target);
      }
      this.error = null;
    } catch (e) {
      if (!this.error) this.notify(`PERINGATAN: cadangan harian gagal (${e.message}).`);
      this.error = e.message;
    } finally { this.busy = false; }
  }
  start() {
    this.check();
    this.timer = setInterval(() => this.check(), 3_600_000);
    this.timer.unref();
  }
  status() {
    if (!this.target) return { enabled: false };
    let last = null;
    try {
      const day = listBackups(this.target).at(-1);
      if (day) last = statSync(join(this.target, day)).mtimeMs;
    } catch { /* folder tidak bisa dibaca; error dicatat oleh check() */ }
    return { enabled: true, folder: this.target.replace(homedir(), '~'), last, error: this.error };
  }
}

const portOpen = (port) => new Promise((done) => {
  const s = createConnection({ port, host: '127.0.0.1' });
  s.on('connect', () => { s.destroy(); done(true); });
  s.on('error', () => done(false));
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));
  const dataDir = process.env.DATA_DIR || join(ROOT, 'data');
  const target = backupDir();
  const [cmd, day] = process.argv.slice(2);
  try {
    if (!target) throw new Error('Isi BACKUP_DIR dulu');
    if (cmd === 'restore' && !day) {
      const all = listBackups(target);
      console.log(all.length ? `Cadangan yang ada:\n${all.join('\n')}\n\nPulihkan dengan: npm run restore ${all.at(-1)}` : 'Belum ada cadangan.');
    } else if (cmd === 'restore') {
      if (await portOpen(Number(process.env.PORT) || 8787)) throw new Error('Aplikasi masih berjalan. Matikan dulu dengan: npm run autostart:off');
      const r = restoreData(dataDir, target, day);
      console.log(`Data ${day} sudah dipulihkan. Data sebelumnya disimpan di ${r.saved}`);
      if (r.open.length) console.log(`PERHATIAN: cadangan ini mencatat posisi terbuka di ${r.open.join(', ')}. Cocokkan dengan Binance dulu, karena posisinya mungkin sudah berubah.`);
      console.log('Nyalakan lagi dengan: npm run autostart');
    } else {
      const to = copyData(dataDir, target);
      const code = await bundleCode(ROOT, target);
      console.log(`Data tersimpan di ${to}\n${code ? `Kode tersimpan di ${join(target, BUNDLE)}` : 'Kode belum ikut karena proyek belum memakai Git.'}`);
    }
  } catch (e) {
    console.error(`Gagal: ${e.message}`);
    process.exit(1);
  }
}
