import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth, AuthError, SESSION_MS } from './auth.js';
import { DailyBackup, backupDir } from './backup.js';
import { fetchHistory, runBacktest } from './backtest.js';
import { BinanceClient, MARKET_URL } from './binance.js';
import { buildConfig } from './config.js';
import { Engine } from './engine.js';
import { tradesXlsx } from './export.js';
import { Heartbeat, isHealthy } from './heartbeat.js';
import { LiveFeed } from './live.js';
import { Profile } from './profile.js';
import { Remote } from './remote.js';
import { Telegram } from './telegram.js';
import { Store } from './store.js';
import { WeeklyReport } from './weekly.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/manifest.webmanifest': 'manifest.webmanifest',
  ...Object.fromEntries(['logo.png', 'icon.svg', 'icon-180.png', 'icon-512.png', 'archivo.woff2'].map((f) => [`/brand/${f}`, `brand/${f}`])) };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 50_000) throw new Error('Permintaan terlalu besar');
  }
  return raw ? JSON.parse(raw) : {};
}

const LIVE_CHECK_MS = 15_000;
const LIVE_MAX = 20; // layar yang menonton bersamaan

const COOKIE = 'bot_session';
const readToken = (req) => req.headers.cookie?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

/** publicHost: nama HTTPS dari Tailscale, satu-satunya alamat selain localhost yang dilayani. */
export function createApp({ engine, auth, market = new BinanceClient(MARKET_URL), telegram = new Telegram({}), backup = null, heartbeat = null, remote = null, profile = null, publicHost = '', live = new LiveFeed({ symbols: () => engine.state.config.symbols }) }) {
  const snapshot = () => ({ ...engine.snapshot(), telegram: telegram.status(), backup: backup?.status() ?? { enabled: false }, heartbeat: heartbeat?.status() ?? { configured: false }, remote: remote?.status() ?? { enabled: false } });
  let backtesting = false;
  let watching = 0;
  const actions = {
    config: (b) => engine.configure(b),
    start: () => engine.start(),
    stop: () => engine.stop(),
    panic: () => engine.panic(),
    'reset-risk': () => engine.resetRisk(),
    'profit-target': (b) => engine.setProfitTarget(b.value),
    profile: (b) => profile.save(b),
    forget: (b) => engine.forgetPosition(b.symbol),
    'telegram-test': () => telegram.retrying(3, () => telegram.send('Tes berhasil. Notifikasi Tembus akan masuk ke chat ini.')),
    'telegram-chats': async () => ({ chats: await telegram.retrying(3, () => telegram.recentChats()) }),
    async backtest(b) {
      if (backtesting) throw new Error('Backtest lain masih berjalan');
      const cfg = buildConfig(b.config, engine.state.config);
      const days = Number(b.days);
      if (!Number.isInteger(days) || days < 1 || days > 2000) throw new Error('Jumlah hari harus antara 1 dan 2000');
      backtesting = true;
      try { return await runBacktest(await fetchHistory(market, cfg, days), cfg); } finally { backtesting = false; }
    },
  };

  return createServer(async (req, res) => {
    const send = (status, body, type = 'application/json', headers = {}) => {
      res.writeHead(status, {
        ...headers,
        'Content-Type': /png|woff2|spreadsheet/.test(type) ? type : `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'",
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      const host = req.headers.host ?? '';
      const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
      const isPublic = Boolean(publicHost) && host.toLowerCase() === publicHost;
      if (!isLocal && !isPublic) return send(403, { error: 'Akses ditolak' });
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && Object.hasOwn(FILES, pathname)) {
        const file = FILES[pathname];
        return send(200, readFileSync(join(ROOT, 'public', file)), TYPES[extname(file)]);
      }
      const token = readToken(req);
      const loggedIn = auth.check(token);
      // Penolakan dari situs lain berlaku untuk semua POST, termasuk login.
      if (req.method === 'POST') {
        const { origin } = req.headers;
        if ((origin && origin !== `${isPublic ? 'https' : 'http'}://${host}`) || !req.headers['content-type']?.startsWith('application/json')) return send(403, { error: 'Akses ditolak' });
      }
      const session = (value, age) => send(200, { ok: true }, undefined, {
        'Set-Cookie': `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${isPublic ? '; Secure' : ''}`,
      });
      if (req.method === 'POST' && pathname === '/api/setup') {
        if (!isLocal) return send(403, { error: 'Password pertama harus dibuat dari komputer tempat bot berjalan' });
        return session(await auth.setup((await readJson(req)).password), SESSION_MS / 1000);
      }
      if (req.method === 'POST' && pathname === '/api/login') {
        const { password } = await readJson(req);
        let fresh;
        try { fresh = await auth.login(password); } catch (e) {
          if (auth.failures === 5 && e.status === 401) telegram.notify('PERINGATAN: 5 kali percobaan login gagal di dashboard Tembus.');
          throw e;
        }
        telegram.notify(`Login baru ke dashboard Tembus, dari ${isPublic ? 'perangkat lain' : 'komputer bot'}.`);
        return session(fresh, SESSION_MS / 1000);
      }
      if (pathname.startsWith('/api/') && !loggedIn) return send(401, { error: 'Silakan masuk dulu', setup: auth.needsSetup, local: isLocal });
      if (req.method === 'POST' && pathname === '/api/logout') {
        await auth.logout(token);
        return session('', 0);
      }
      if (req.method === 'POST' && pathname === '/api/password') {
        const b = await readJson(req);
        return session(await auth.change(b.current, b.next), SESSION_MS / 1000);
      }
      if (req.method === 'GET' && pathname === '/api/state') return send(200, snapshot());
      if (req.method === 'GET' && pathname === '/api/profile') return send(200, profile.read());
      if (req.method === 'GET' && pathname === '/api/minutes') {
        const symbol = searchParams.get('symbol');
        if (!engine.state.config.symbols.includes(symbol)) return send(400, { error: 'Koin tidak dikenal' });
        const now = Date.now();
        const rows = await market.klines(symbol, '1m', { limit: 61 });
        return send(200, { symbol, points: rows.filter((c) => c.closeTime < now).map((c) => ({ t: c.closeTime, v: c.close })) });
      }
      if (req.method === 'GET' && pathname === '/api/live') {
        if (watching >= LIVE_MAX) return send(429, { error: 'Terlalu banyak layar yang menonton harga langsung' });
        watching += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
        res.write('retry: 3000\n\n');
        const unwatch = live.watch((update) => res.write(`data: ${JSON.stringify(update)}\n\n`));
        // Aliran ikut berakhir kalau sesinya keluar atau kedaluwarsa.
        const check = setInterval(() => { if (auth.check(token)) res.write(': ada\n\n'); else res.end(); }, LIVE_CHECK_MS);
        res.on('close', () => { clearInterval(check); unwatch(); watching -= 1; });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/export') {
        const cfg = engine.state.config;
        const day = new Date(Date.now() + cfg.tzOffsetMin * 60_000).toISOString().slice(0, 10);
        return send(200, tradesXlsx(engine.store.trades(), cfg), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { 'Content-Disposition': `attachment; filename="tembus-riwayat-${day}.xlsx"` });
      }
      const name = pathname.replace('/api/', '');
      if (req.method === 'POST' && pathname.startsWith('/api/') && Object.hasOwn(actions, name)) {
        const result = await actions[name](await readJson(req));
        return send(200, result ?? snapshot());
      }
      return send(404, { error: 'Tidak ditemukan' });
    } catch (e) {
      return send(e instanceof AuthError ? e.status : 400, { error: e.message });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = join(ROOT, '.env');
  if (existsSync(env)) process.loadEnvFile(env);
  const port = Number(process.env.PORT) || 8787;
  const telegram = new Telegram();
  const dir = process.env.DATA_DIR || join(ROOT, 'data');
  const publicHost = (process.env.PUBLIC_HOST ?? '').trim().toLowerCase();
  if (publicHost && !/^[a-z0-9.-]+$/.test(publicHost)) {
    console.error('PUBLIC_HOST harus berupa nama saja, contoh: macbook.nama-anda.ts.net');
    process.exit(1);
  }
  const engine = new Engine({ store: new Store(dir), notify: (text) => telegram.notify(`Tembus ${text}`) });
  const weekly = new WeeklyReport({ engine, telegram, market: new BinanceClient(MARKET_URL) });
  const remote = new Remote({ telegram, engine, weekly, enabled: process.env.TELEGRAM_CONTROL?.trim().toLowerCase() !== 'off' });
  const heartbeat = new Heartbeat({ healthy: () => isHealthy({ status: engine.state.status, startedAt: engine.state.startedAt, lastOk: engine.lastOk }) });
  const backup = new DailyBackup({ dataDir: dir, target: backupDir(), notify: (text) => telegram.notify(`Tembus ${text}`) });
  const app = createApp({ engine, auth: new Auth(dir), telegram, backup, heartbeat, remote, profile: new Profile(dir), publicHost });
  app.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} sudah dipakai. Mungkin bot sudah berjalan, termasuk lewat nyala otomatis. Cek http://localhost:${port}` : e.message);
    process.exit(1);
  });
  // Posisi baru dipulihkan setelah port didapat, supaya dua proses tidak menjaga posisi yang sama.
  app.listen(port, process.env.LISTEN_HOST || '127.0.0.1', () => {
    console.log(`Dashboard: http://localhost:${port}`);
    engine.restore().finally(() => remote.start()); // perintah menunggu posisi lama dipulihkan
    backup.start();
    heartbeat.start();
    weekly.start();
  });
}
