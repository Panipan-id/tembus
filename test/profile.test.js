import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Auth } from '../src/auth.js';
import { Profile } from '../src/profile.js';
import { createApp } from '../src/server.js';

const dir = () => mkdtempSync(join(tmpdir(), 'tembus-profil-'));
const photo = 'data:image/jpeg;base64,/9j/4AAQ';

test('profil disimpan rapi, isian salah ditolak, file rusak tidak mengganggu', () => {
  const d = dir();
  const p = new Profile(d);
  assert.deepEqual(p.read(), { name: '', photo: '' });
  assert.deepEqual(p.save({ name: '  Budi \n Santoso ', photo }), { name: 'Budi Santoso', photo });
  assert.deepEqual(new Profile(d).read(), { name: 'Budi Santoso', photo });
  assert.throws(() => p.save({ name: 'x'.repeat(41), photo: '' }), /40 huruf/);
  assert.throws(() => p.save({ name: 1, photo: '' }), /tidak lengkap/);
  for (const bad of ['https://contoh.id/a.jpg', 'data:image/svg+xml;base64,PHN2Zz4=', `data:image/png;base64,${'A'.repeat(40_000)}`]) assert.throws(() => p.save({ name: 'a', photo: bad }), /Foto/);
  assert.equal(p.read().name, 'Budi Santoso');
  assert.deepEqual(p.save({ name: '', photo: '' }), { name: '', photo: '' });
  writeFileSync(p.file, '{rusak');
  assert.deepEqual(p.read(), { name: '', photo: '' });
});

test('profil lewat server hanya setelah login', async (t) => {
  const d = dir();
  const auth = new Auth(d);
  const app = createApp({ engine: { state: { config: { symbols: [] } } }, auth, profile: new Profile(d) });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const url = `http://127.0.0.1:${app.address().port}/api/profile`;
  const json = { 'content-type': 'application/json' };
  const body = JSON.stringify({ name: 'Budi', photo });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: json, body })).status, 401);
  const headers = { ...json, cookie: `bot_session=${await auth.setup('rahasia-panjang')}` };
  assert.deepEqual(await (await fetch(url, { method: 'POST', headers, body })).json(), { name: 'Budi', photo });
  assert.deepEqual(await (await fetch(url, { headers })).json(), { name: 'Budi', photo });
});
