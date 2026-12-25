import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Auth, SESSION_MS } from '../src/auth.js';
import { createApp } from '../src/server.js';

const PASS = 'contoh-password-uji';
function make(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-auth-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const clock = { t: 1e12 };
  return { dir, clock, auth: new Auth(dir, { now: () => clock.t }) };
}

test('password dan sesi tidak disimpan dalam bentuk asli', async (t) => {
  const { dir, auth } = make(t);
  const token = await auth.setup(PASS);
  const file = join(dir, 'auth.json');
  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes(PASS) && !raw.includes(token));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(auth.check(token));
  await assert.rejects(auth.setup(PASS), /sudah pernah/);
});

test('sesi habis setelah 7 hari dan hilang setelah keluar', async (t) => {
  const { auth, clock } = make(t);
  const a = await auth.setup(PASS);
  const b = await auth.login(PASS);
  await auth.logout(b);
  assert.ok(auth.check(a) && !auth.check(b));
  clock.t += SESSION_MS + 1;
  assert.ok(!auth.check(a));
});

test('percobaan serentak tetap dibatasi, lalu terbuka lagi', async (t) => {
  const { auth, clock } = make(t);
  await auth.setup(PASS);
  const res = await Promise.allSettled(Array.from({ length: 8 }, () => auth.login('salah')));
  assert.deepEqual(res.map((r) => r.reason.status), [401, 401, 401, 401, 401, 429, 429, 429]);
  await assert.rejects(auth.login(PASS), /Terlalu banyak/);
  clock.t += 31_000;
  assert.ok(await auth.login(PASS));
});

test('ganti password mengeluarkan perangkat lain; reset membuka pembuatan baru', async (t) => {
  const { dir, auth } = make(t);
  const old = await auth.setup(PASS);
  await assert.rejects(auth.change('salah', 'password-baru-uji'), /salah/);
  await assert.rejects(auth.change(PASS, 'pendek'), /minimal 10/);
  assert.ok(auth.check(old));
  const fresh = await auth.change(PASS, 'password-baru-uji');
  assert.ok(!auth.check(old) && auth.check(fresh));
  new Auth(dir).reset(); // proses lain, seperti npm run reset-password
  assert.ok(!auth.check(fresh) && auth.needsSetup);
});

test('server: semua API tertutup sebelum login, dan alamat asing ditolak', async (t) => {
  const { auth } = make(t);
  const engine = { snapshot: () => ({ status: 'stopped' }), stop: async () => {} };
  const app = createApp({ engine, auth, publicHost: 'mac.contoh.ts.net' });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const { port } = app.address();
  const local = `localhost:${port}`;
  const call = (method, path, { host = local, body, headers = {} } = {}) => new Promise((ok, no) => {
    const req = request({ port, host: '127.0.0.1', method, path, headers: { host, 'content-type': 'application/json', ...headers } }, async (res) => {
      let text = ''; for await (const c of res) text += c;
      ok({ status: res.statusCode, body: text, cookie: res.headers['set-cookie']?.[0] });
    });
    req.on('error', no);
    req.end(body && JSON.stringify(body));
  });
  const pub = { host: 'mac.contoh.ts.net' };

  assert.equal((await call('GET', '/')).status, 200);
  assert.equal((await call('GET', '/', { host: 'evil.example' })).status, 403);
  for (const p of ['state', 'stop', 'config', 'panic', 'backtest', 'password', 'logout', 'telegram-chats']) {
    assert.equal((await call(p === 'state' ? 'GET' : 'POST', `/api/${p}`, { body: p === 'state' ? undefined : {} })).status, 401, p);
  }
  assert.equal((await call('POST', '/api/setup', { ...pub, body: { password: PASS } })).status, 403);
  const setup = await call('POST', '/api/setup', { body: { password: PASS } });
  assert.match(setup.cookie, /HttpOnly; SameSite=Strict/);
  const cookie = setup.cookie.split(';')[0];
  assert.equal((await call('GET', '/api/state', { headers: { cookie } })).status, 200);
  assert.equal((await call('POST', '/api/stop', { body: {}, headers: { cookie } })).status, 200);
  assert.equal((await call('POST', '/api/stop', { body: {}, headers: { cookie, origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('POST', '/api/stop', { body: {}, headers: { cookie, 'content-type': 'text/plain' } })).status, 403);

  assert.equal((await call('POST', '/api/login', { ...pub, body: { password: 'salah' } })).status, 401);
  const phone = await call('POST', '/api/login', { ...pub, body: { password: PASS }, headers: { origin: 'https://mac.contoh.ts.net' } });
  assert.equal(phone.status, 200);
  assert.match(phone.cookie, /Secure/);
  await call('POST', '/api/logout', { body: {}, headers: { cookie } });
  assert.equal((await call('GET', '/api/state', { headers: { cookie } })).status, 401);
});
