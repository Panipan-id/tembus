import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, tradesXlsx } from '../src/export.js';

const trade = (over = {}) => ({ mode: 'testnet', symbol: 'BTCUSDT', strategy: 'breakout', step: 0, entryTime: Date.UTC(2026, 0, 1, 17), entryPrice: 100, entryReason: 'Menembus <40> & naik', exitTime: Date.UTC(2026, 0, 2, 17), exitPrice: 104, exitReason: '=1+1', qty: 0.25, cost: 25, pnl: 1, ...over });
const cfg = { tzOffsetMin: 420, feePct: 0.1 };

test('crc32 sesuai nilai acuan', () => assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926));

test('file utuh menurut unzip, dan isinya benar', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tembus-')), 'a.xlsx');
  writeFileSync(file, tradesXlsx([trade(), trade({ pnl: -2, exitPrice: 92 }), trade({ mode: 'paper', symbol: 'ETHUSDT' })], cfg));
  assert.match(execFileSync('unzip', ['-t', file], { encoding: 'utf8' }), /No errors detected/);
  const read = (name) => execFileSync('unzip', ['-p', file, name], { encoding: 'utf8' });
  const one = read('xl/worksheets/sheet1.xml');
  assert.match(one, /Menembus &lt;40&gt; &amp; naik/);
  assert.match(one, /t="inlineStr"><is><t xml:space="preserve">=1\+1</); // teks, bukan rumus
  assert.match(one, /<c r="D2" s="2"><v>46024<\/v>/); // 1 Jan 17.00 UTC = 2 Jan 2026 00.00 WIB
  assert.match(one, /<f>L2-N2<\/f><v>0\.949</); // 1 - 0,1% x (25 + 26)
  assert.match(one, /<c r="N4" s="4"><v>0<\/v>/); // simulasi sudah dipotong fee
  const two = read('xl/worksheets/sheet2.xml');
  assert.match(two, /Simulasi[\s\S]*ETHUSDT[\s\S]*Testnet[\s\S]*BTCUSDT/);
  assert.match(two, /<\/f><v>-1<\/v>/);
});

test('tanpa trade: dijelaskan', () => assert.throws(() => tradesXlsx([], cfg), /Belum ada trade/));
