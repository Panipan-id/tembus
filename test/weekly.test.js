import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../src/config.js';
import { WeeklyReport, reportText, weekOf, weekStart } from '../src/weekly.js';

const cfg = { ...DEFAULTS, mode: 'testnet', tzOffsetMin: 420, feePct: 0.1 };
const wib = (d, h = 0, m = 0) => Date.UTC(2026, 11, d, h - 7, m); // Desember 2026; tanggal 21 dan 28 hari Senin
const trade = (exitTime, pnl, over = {}) => ({ mode: 'testnet', symbol: 'BTCUSDT', exitTime, pnl, cost: 25, qty: 1, exitPrice: 25 + pnl, exitReason: 'Stop loss', ...over });
const snap = (over = {}) => ({ config: cfg, coins: [], floating: 0, status: 'running', now: wib(28, 7), ...over });

test('minggu dimulai Senin pukul 00.00 waktu pengguna', () => {
  assert.equal(weekOf(wib(27, 23, 59), cfg), weekOf(wib(21), cfg));
  assert.equal(weekOf(wib(28), cfg), weekOf(wib(27, 23, 59), cfg) + 1);
  assert.equal(weekStart(weekOf(wib(24, 5), cfg), cfg), wib(21));
});

test('isi laporan: hanya minggu itu dan mode itu, dengan perkiraan fee', () => {
  const trades = [trade(wib(20, 23), 5), trade(wib(21), -2), trade(wib(27, 23, 59), 1), trade(wib(28), 9), trade(wib(23), 50, { mode: 'paper' })];
  const text = reportText({ snapshot: snap(), trades, from: wib(21), to: wib(28), expected: [{ pnl: -1.5 }] });
  assert.match(text, /21 Des sampai 27 Des/);
  assert.match(text, /Hasil: -1,00 USDT\nPerkiraan setelah fee 0,1%: -1,10 USDT\nTrade selesai: 2 \(menang 1, kalah 1\)/);
  assert.match(text, /Backtest di rentang yang sama: 1 trade, -1,50 USDT/);
  assert.match(text, /dari 4 trade/);
  assert.match(text, /Belum cukup/);
  assert.match(reportText({ snapshot: snap(), trades: [], from: wib(21), to: wib(28), expected: null }), /Belum ada trade[\s\S]*tidak tersedia/);
});

function setup({ status = 'running', trades = [], reportedWeek } = {}) {
  const sent = [];
  let fail = false;
  const state = { config: cfg, status, reportedWeek };
  const engine = { state, saves: 0, save() { this.saves += 1; }, snapshot: () => snap({ status: state.status }), store: { trades: () => trades } };
  const telegram = { configured: true, retrying: (_, fn) => fn(), send: async (t) => { if (fail) throw new Error('putus'); sent.push(t); } };
  const report = new WeeklyReport({ engine, telegram, market: { klines: async () => { throw new Error('putus'); } } });
  return { report, state, sent, setFail: (v) => { fail = v; } };
}

test('dikirim sekali, mulai Senin 07.00, dan menyusul kalau Mac sempat mati', async () => {
  const { report, sent, state } = setup();
  await report.check(wib(24)); // pertama dipasang: tidak mengirim laporan minggu lampau
  assert.equal(sent.length, 0);
  await report.check(wib(28, 6, 59));
  assert.equal(sent.length, 0);
  await report.check(wib(29, 15)); await report.check(wib(30));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /21 Des sampai 27 Des/);
  assert.equal(state.reportedWeek, weekOf(wib(21), cfg));
});

test('gagal terkirim dicoba lagi', async () => {
  const { report, sent, setFail } = setup({ reportedWeek: weekOf(wib(14), cfg) });
  setFail(true); await report.check(wib(28, 7));
  setFail(false); await report.check(wib(28, 7, 5));
  assert.equal(sent.length, 1);
});

test('bot berhenti: laporan hanya dikirim kalau ada trade di minggu itu', async () => {
  const reportedWeek = weekOf(wib(14), cfg);
  const idle = setup({ status: 'stopped', reportedWeek }); await idle.report.check(wib(28, 8));
  assert.equal(idle.sent.length, 0);
  const had = setup({ status: 'stopped', reportedWeek, trades: [trade(wib(22), 1)] }); await had.report.check(wib(28, 8));
  assert.match(had.sent[0], /Bot sedang berhenti/);
});
