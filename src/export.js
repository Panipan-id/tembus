// Penulis .xlsx kecil: file Excel adalah ZIP berisi XML, jadi tidak perlu paket tambahan.

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** ZIP tanpa kompresi. Tanggal file dibuat tetap (1 Jan 1980). */
function zip(files) {
  const parts = [], index = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), id = Buffer.from(name);
    const info = Buffer.alloc(26);
    info.writeUInt16LE(20, 0); info.writeUInt16LE(0x0800, 2); info.writeUInt16LE(0x21, 8);
    info.writeUInt32LE(crc32(data), 10); info.writeUInt32LE(data.length, 14); info.writeUInt32LE(data.length, 18); info.writeUInt16LE(id.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    parts.push(Buffer.from('PK\x03\x04'), info, id, data);
    index.push(Buffer.from('PK\x01\x02\x14\x00'), info, tail, id);
    offset += 30 + id.length + data.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

const esc = (s) => String(s).replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const S = { text: 0, head: 1, date: 2, usdt: 3, price: 4, pct: 5, int: 6 };
const STYLES = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="3"><numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/><numFmt numFmtId="165" formatCode="#,##0.00########"/><numFmt numFmtId="166" formatCode="+#,##0.00;\\-#,##0.00;0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="7"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/>${[164, 166, 165, 10, 1].map((f) => `<xf xfId="0" numFmtId="${f}" applyNumberFormat="1"/>`).join('')}</cellXfs></styleSheet>`;
const col = (i) => String.fromCharCode(65 + i);

/** Sel: null, teks, atau [nilai, gaya, rumus]. Teks tidak pernah dibaca Excel sebagai rumus. */
function cell(v, ref) {
  if (v == null) return '';
  const [value, style = S.text, formula] = Array.isArray(v) ? v : [v];
  if (typeof value === 'string') return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
  return Number.isFinite(value) ? `<c r="${ref}" s="${style}">${formula ? `<f>${esc(formula)}</f>` : ''}<v>${value}</v></c>` : '';
}
function sheet(rows, widths, filter) {
  const body = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(v, `${col(j)}${i + 1}`)).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${filter ? `<autoFilter ref="${filter}"/>` : ''}</worksheet>`;
}

export function tradesXlsx(trades, { tzOffsetMin, feePct }) {
  if (!trades.length) throw new Error('Belum ada trade untuk diekspor');
  const date = (t) => [(t + tzOffsetMin * 60_000) / 86_400_000 + 25569, S.date];
  const mode = (t) => (t.mode === 'paper' ? 'Simulasi' : 'Testnet');
  const feeOf = (t) => (t.mode === 'paper' ? 0 : ((t.cost + t.qty * t.exitPrice) * feePct) / 100); // simulasi sudah dipotong fee
  const head = ['Mode', 'Koin', 'Strategi', 'Waktu masuk', 'Harga masuk', 'Alasan masuk', 'Waktu keluar', 'Harga keluar', 'Alasan keluar', 'Jumlah', 'Modal (USDT)', 'Hasil (USDT)', 'Hasil (%)', 'Perkiraan fee belum terpotong (USDT)', 'Hasil setelah fee (USDT)', 'Step'];
  const rows = trades.map((t, i) => {
    const r = i + 2, fee = feeOf(t);
    return [mode(t), t.symbol, t.strategy, date(t.entryTime), [t.entryPrice, S.price], t.entryReason, date(t.exitTime), [t.exitPrice, S.price], t.exitReason, [t.qty, S.price], [t.cost, S.price], [t.pnl, S.usdt], [t.pnl / t.cost, S.pct, `L${r}/K${r}`], [fee, S.price], [t.pnl - fee, S.usdt, `L${r}-N${r}`], [t.step ?? 0, S.int]];
  });
  const last = trades.length + 1;
  const range = (c) => `Trade!$${c}$2:$${c}$${last}`;
  const groups = [...new Map(trades.map((t) => [`${mode(t)}|${t.symbol}`, t])).values()].sort((a, b) => mode(a).localeCompare(mode(b)) || a.symbol.localeCompare(b.symbol));
  const summary = groups.map((g, i) => {
    const r = i + 2, list = trades.filter((t) => t.mode === g.mode && t.symbol === g.symbol), wins = list.filter((t) => t.pnl >= 0).length;
    const by = `${range('A')},A${r},${range('B')},B${r}`;
    return [mode(g), g.symbol, [list.length, S.int, `COUNTIFS(${by})`], [wins, S.int, `COUNTIFS(${by},${range('L')},">=0")`], [wins / list.length, S.pct, `D${r}/C${r}`],
      [list.reduce((a, t) => a + t.pnl, 0), S.usdt, `SUMIFS(${range('L')},${by})`], [list.reduce((a, t) => a + t.pnl - feeOf(t), 0), S.usdt, `SUMIFS(${range('O')},${by})`]];
  });
  const bold = (r) => r.map((v) => [v, S.head]);
  const names = ['Trade', 'Ringkasan'];
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006', X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const M = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip({
    '[Content_Types].xml': `${X}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${M}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${M}.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${M}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${X}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Trade!$A$1:$P$${last}</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': `${X}<Relationships xmlns="${P}/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${X}${STYLES}`,
    'xl/worksheets/sheet1.xml': sheet([bold(head), ...rows], [10, 11, 10, 17, 13, 34, 17, 13, 30, 13, 13, 13, 10, 34, 24, 6], `A1:P${last}`),
    'xl/worksheets/sheet2.xml': sheet([bold(['Mode', 'Koin', 'Trade', 'Menang', 'Menang (%)', 'Hasil (USDT)', 'Hasil setelah fee (USDT)']), ...summary], [10, 11, 8, 9, 12, 14, 24]),
  });
}
