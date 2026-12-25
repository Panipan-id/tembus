import test from 'node:test';
import assert from 'node:assert/strict';
import { Heartbeat, isHealthy } from '../src/heartbeat.js';

const MIN = 60_000, T = 1e12, URL_ = 'https://contoh.test/rahasia';

test('bot berhenti dianggap sehat; bot aktif harus baru saja bekerja', () => {
  assert.ok(isHealthy({ status: 'stopped' }, T));
  assert.ok(isHealthy({ status: 'running', startedAt: T - MIN }, T)); // baru dinyalakan
  assert.ok(isHealthy({ status: 'running', startedAt: 1, lastOk: T - MIN }, T));
  assert.ok(!isHealthy({ status: 'running', startedAt: 1, lastOk: T - 6 * MIN }, T));
  assert.ok(!isHealthy({ status: 'draining', startedAt: 1 }, T));
});

test('dikirim tiap 5 menit, ditahan saat bot macet, dan yang gagal dicoba lagi', async () => {
  let ok = true, res = { ok: true, text: async () => 'OK' }, calls = 0;
  const h = new Heartbeat({ url: URL_, healthy: () => ok, fetchFn: async () => { calls += 1; if (res instanceof Error) throw res; return res; } });
  await h.check(T); await h.check(T + MIN);
  assert.equal(calls, 1);
  await h.check(T + 5 * MIN);
  assert.equal(calls, 2);
  ok = false; await h.check(T + 10 * MIN);
  assert.equal(calls, 2);
  assert.match(h.status().error, /ditahan/);
  ok = true; res = new Error(`gagal ${URL_}`); await h.check(T + 11 * MIN);
  assert.ok(!JSON.stringify(h.status()).includes('rahasia'));
  res = { ok: true, text: async () => 'OK (not found)' }; await h.check(T + 11 * MIN);
  assert.match(h.status().error, /tidak mengenal/);
  res = { ok: true, text: async () => 'OK' }; await h.check(T + 12 * MIN);
  assert.deepEqual([calls, h.status().error, h.status().last], [5, null, T + 12 * MIN]);
});

test('tanpa alamat tidak mengirim apa pun, alamat salah dilaporkan', async () => {
  const fetchFn = () => assert.fail('tidak boleh mengirim');
  const off = new Heartbeat({ url: '', fetchFn }); await off.check(T);
  assert.deepEqual(off.status(), { configured: false, last: null, error: null });
  for (const url of ['http://contoh.test/x', 'abc']) {
    const bad = new Heartbeat({ url, fetchFn }); await bad.check(T);
    assert.match(bad.status().error, /https/);
  }
});
