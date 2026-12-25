import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DailyBackup, backupDir, copyData, listBackups, restoreData } from '../src/backup.js';

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'tembus-'));
  const data = join(base, 'data'), target = join(base, 'cadangan');
  mkdirSync(data);
  const write = (state, trades) => { writeFileSync(join(data, 'state.json'), JSON.stringify(state)); writeFileSync(join(data, 'trades.jsonl'), trades); };
  write({ status: 'running', n: 1, slots: { A: { symbol: 'A', position: { qty: 1 } } } }, 'satu\n');
  writeFileSync(join(data, 'auth.json'), 'rahasia');
  return { data, target, write };
}
const read = (d, f) => readFileSync(join(d, f), 'utf8');

test('cadangan lalu pulihkan: data kembali, bot berhenti, data terakhir tidak hilang', () => {
  const { data, target, write } = setup();
  const to = copyData(data, target, '2026-01-01');
  assert.deepEqual(readdirSync(to).sort(), ['state.json', 'trades.jsonl']); // tanpa password
  write({ status: 'stopped', n: 2 }, 'satu\ndua\n');
  const r = restoreData(data, target, '2026-01-01');
  assert.deepEqual([JSON.parse(read(data, 'state.json')).n, JSON.parse(read(data, 'state.json')).status, read(data, 'trades.jsonl')], [1, 'stopped', 'satu\n']);
  assert.equal(read(r.saved, 'trades.jsonl'), 'satu\ndua\n');
  assert.deepEqual(r.open, ['A']);
  assert.equal(read(data, 'auth.json'), 'rahasia');
});

test('hanya 30 cadangan terakhir disimpan, folder lain tidak disentuh', () => {
  const { data, target } = setup();
  mkdirSync(join(target, 'foto-saya'), { recursive: true });
  for (let i = 1; i <= 33; i++) copyData(data, target, `2026-${i > 28 ? '02' : '01'}-${String(i > 28 ? i - 28 : i).padStart(2, '0')}`);
  assert.equal(listBackups(target).length, 30);
  assert.equal(listBackups(target)[0], '2026-01-04');
  assert.ok(existsSync(join(target, 'foto-saya')));
});

test('data rusak tidak menimpa cadangan bagus, dan nama cadangan aneh ditolak', () => {
  const { data, target } = setup();
  copyData(data, target, '2026-01-01');
  writeFileSync(join(data, 'state.json'), '{rusak');
  assert.throws(() => copyData(data, target, '2026-01-01'));
  assert.equal(JSON.parse(read(join(target, '2026-01-01'), 'state.json')).n, 1);
  assert.throws(() => restoreData(data, target, '../data'), /tidak ditemukan/);
});

test('cadangan harian: sekali sehari, kegagalan dikabarkan sekali', async () => {
  const { data, target } = setup();
  const sent = [];
  const b = new DailyBackup({ dataDir: data, target, root: data, notify: (m) => sent.push(m) });
  await b.check();
  assert.equal(listBackups(target).length, 1);
  assert.ok(b.status().last);
  const bad = new DailyBackup({ dataDir: data, target: join(data, 'state.json'), root: data, notify: (m) => sent.push(m) });
  await bad.check(); await bad.check();
  assert.equal(sent.length, 1);
  assert.ok(bad.status().error);
});

test('data uji tidak masuk ke folder cadangan asli', () => {
  assert.equal(backupDir({ DATA_DIR: '/tmp/x' }), null);
  assert.equal(backupDir({ DATA_DIR: '/tmp/x', BACKUP_DIR: '/tmp/y' }), '/tmp/y');
  assert.match(backupDir({}), /Tembus-Backup$/);
});
