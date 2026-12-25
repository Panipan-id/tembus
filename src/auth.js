import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_MS = 7 * 86_400_000;
const FREE_TRIES = 5;
const sha = (token) => createHash('sha256').update(token).digest('hex');
const hashPassword = (password, salt) => derive(password.normalize('NFKC'), salt, 64, COST);

export class AuthError extends Error {
  constructor(message, status = 401) { super(message); this.status = status; }
}

/** Satu pengguna. File hanya menyimpan hash password dan hash sesi, bukan nilai aslinya. */
export class Auth {
  constructor(dir, { now = Date.now } = {}) {
    mkdirSync(dir, { recursive: true });
    Object.assign(this, { file: join(dir, 'auth.json'), now, failures: 0, blockedUntil: 0, queue: Promise.resolve() });
  }

  // Dibaca setiap kali supaya reset lewat Terminal langsung berlaku tanpa menghentikan bot.
  read() { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : null; }
  write(data) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
  /** Satu per satu, jadi percobaan serentak tidak bisa melewati batas. */
  exclusive(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  get needsSetup() { return !this.read(); }

  check(token) {
    if (!token) return false;
    const expires = this.read()?.sessions[sha(token)];
    return Boolean(expires && expires > this.now());
  }

  newSession(data) {
    const token = randomBytes(32).toString('base64url');
    const live = Object.entries(data.sessions).filter(([, t]) => t > this.now()).slice(-19);
    this.write({ ...data, sessions: { ...Object.fromEntries(live), [sha(token)]: this.now() + SESSION_MS } });
    return token;
  }

  async record(password) {
    if (typeof password !== 'string' || password.length < 10) throw new AuthError('Password minimal 10 karakter', 400);
    if (password.length > 200) throw new AuthError('Password maksimal 200 karakter', 400);
    const salt = randomBytes(16);
    return { salt: salt.toString('hex'), hash: (await hashPassword(password, salt)).toString('hex'), sessions: {} };
  }

  setup(password) {
    return this.exclusive(async () => {
      if (!this.needsSetup) throw new AuthError('Password sudah pernah dibuat', 409);
      return this.newSession(await this.record(password));
    });
  }

  async verify(password) {
    const wait = this.blockedUntil - this.now();
    if (wait > 0) throw new AuthError(`Terlalu banyak percobaan. Coba lagi dalam ${Math.ceil(wait / 1000)} detik`, 429);
    const data = this.read();
    if (!data) throw new AuthError('Password belum dibuat', 409);
    const given = await hashPassword(String(password ?? '').slice(0, 200), Buffer.from(data.salt, 'hex'));
    if (timingSafeEqual(given, Buffer.from(data.hash, 'hex'))) {
      this.failures = 0;
      return data;
    }
    this.failures += 1;
    if (this.failures >= FREE_TRIES) this.blockedUntil = this.now() + Math.min(30_000 * 2 ** (this.failures - FREE_TRIES), 900_000);
    throw new AuthError('Password salah');
  }

  login(password) { return this.exclusive(async () => this.newSession(await this.verify(password))); }

  /** Mengganti password mengeluarkan semua perangkat lain. */
  change(current, next) {
    return this.exclusive(async () => {
      await this.verify(current);
      return this.newSession(await this.record(next));
    });
  }

  logout(token) {
    return this.exclusive(async () => {
      const data = this.read();
      if (!data || !token) return;
      delete data.sessions[sha(token)];
      this.write(data);
    });
  }

  reset() { rmSync(this.file, { force: true }); }
}
