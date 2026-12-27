const $ = (id) => document.getElementById(id);
const form = $('form');
const NS = 'http://www.w3.org/2000/svg';
let state = null;
let dirty = false;
let picked = null; // koin yang dipilih di dashboard
let tzOffset = 420;

const num = (v, d = 2) => (v == null ? '-' : v.toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }));
const priceText = (v) => num(v, v >= 1000 ? 2 : v >= 1 ? 4 : 8);
const signed = (v) => (v == null ? '-' : `${v >= 0 ? '+' : ''}${num(v)}`);
let hidden = localStorage.getItem('hideMoney') === '1';
const money = (text) => (hidden ? '••••••' : text);
const pairName = (symbol) => symbol.replace(/USDT$/, '/USDT');
const tone = (v) => (v == null || v === 0 ? '' : v > 0 ? 'good' : 'bad');
const dateText = (t) => new Date(t + tzOffset * 60_000).toLocaleDateString('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const when = (t) => new Date(t + tzOffset * 60_000).toLocaleString('id-ID', { timeZone: 'UTC', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

async function api(name, body) {
  const res = await fetch(`/api/${name}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    if (res.status === 401 && 'setup' in data) showAuth(data);
    throw Object.assign(new Error(data.error), { status: res.status });
  }
  return data;
}

// ---------- Masuk ----------
let authMode = null;
function showAuth({ setup, local }) {
  const mode = setup ? (local ? 'setup' : 'wait') : 'login';
  if (authMode === mode) return; // jangan hapus isian saat pengecekan berkala
  authMode = mode;
  state = null;
  document.body.classList.add('locked');
  $('auth').hidden = false;
  $('auth-title').textContent = mode === 'login' ? 'Masuk' : 'Buat password';
  $('auth-text').textContent = { login: 'Masukkan password dashboard Anda.', setup: 'Password ini melindungi dashboard bot Anda. Minimal 10 karakter.', wait: 'Buat password pertama dari komputer tempat bot berjalan, lalu muat ulang halaman ini.' }[mode];
  $('auth-form').hidden = mode === 'wait';
  $('auth-again-row').hidden = mode !== 'setup';
  $('auth-again').required = mode === 'setup';
  $('auth-pass').autocomplete = mode === 'setup' ? 'new-password' : 'current-password';
  $('auth-go').textContent = mode === 'setup' ? 'Simpan dan masuk' : 'Masuk';
  $('auth-forgot').hidden = mode !== 'login';
  $('auth-error').textContent = '';
  $('auth-form').reset();
  $('auth-pass').focus();
}
$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').textContent = '';
  if (authMode === 'setup' && $('auth-pass').value !== $('auth-again').value) { $('auth-error').textContent = 'Kedua password tidak sama'; return; }
  $('auth-go').disabled = true;
  try {
    await api(authMode, { password: $('auth-pass').value });
    $('auth-form').reset();
    state = await api('state');
    authMode = null;
    $('auth').hidden = true;
    document.body.classList.remove('locked');
    render();
    showAlert();
  } catch (err) { $('auth-error').textContent = err.message; } finally { $('auth-go').disabled = false; }
};

// ---------- Profil ----------
let me = null;
let draftPhoto = '';
function drawAvatar(box, { name, photo }) {
  if (photo) { box.replaceChildren(el('img', { src: photo, alt: '' })); return; }
  const initials = name.split(' ').filter(Boolean).slice(0, 2).map((w) => [...w][0].toUpperCase()).join('');
  if (initials) { box.textContent = initials; return; }
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const body = document.createElementNS(NS, 'path');
  body.setAttribute('d', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-6 8-6s8 2 8 6');
  svg.append(body);
  box.replaceChildren(svg);
}
function useProfile(next) {
  me = next;
  drawAvatar($('me'), me);
  tickClock();
}
async function loadProfile() {
  if (me) return;
  me = { name: '', photo: '' }; // supaya tidak diminta berulang
  try { useProfile(await api('profile')); } catch { me = null; }
}
function drawDraft() {
  drawAvatar($('me-preview'), { name: $('me-name').value, photo: draftPhoto });
  $('me-clear').hidden = !draftPhoto;
}
/** Dipotong persegi dari tengah dan dikecilkan di perangkat ini, jadi foto asli tidak pernah dikirim. */
async function shrink(file) {
  const side = 160;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const cut = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = el('canvas', { width: side, height: side });
    canvas.getContext('2d').drawImage(img, (img.naturalWidth - cut) / 2, (img.naturalHeight - cut) / 2, cut, cut, 0, 0, side, side);
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch { throw new Error('Foto tidak bisa dibuka. Coba file JPG atau PNG.'); } finally { URL.revokeObjectURL(url); }
}
$('me').onclick = $('me-open').onclick = () => {
  if (!me) return;
  $('me-name').value = me.name;
  $('me-error').textContent = '';
  draftPhoto = me.photo;
  drawDraft();
  $('me-dialog').showModal();
};
$('me-name').oninput = drawDraft;
$('me-pick').onclick = () => $('me-file').click();
$('me-file').onchange = async () => {
  const [file] = $('me-file').files;
  $('me-file').value = '';
  if (!file) return;
  $('me-error').textContent = '';
  try { draftPhoto = await shrink(file); drawDraft(); } catch (e) { $('me-error').textContent = e.message; }
};
$('me-clear').onclick = () => { draftPhoto = ''; drawDraft(); };
$('me-cancel').onclick = () => $('me-dialog').close();
$('me-form').onsubmit = async (e) => {
  e.preventDefault();
  $('me-save').disabled = true;
  try {
    useProfile(await api('profile', { name: $('me-name').value, photo: draftPhoto }));
    $('me-dialog').close();
  } catch (err) { $('me-error').textContent = err.message; } finally { $('me-save').disabled = false; }
};

let actionError = null;
function showAlert(offline) {
  const msg = offline ?? actionError ?? state?.error;
  $('alert').hidden = !msg;
  if ($('alert').textContent !== (msg ?? '')) $('alert').textContent = msg ?? '';
}

/** Menjalankan aksi tombol, menampilkan error, dan mencegah klik ganda. */
async function act(button, fn) {
  button.disabled = true;
  button.dataset.busy = '1';
  actionError = null;
  try { await fn(); } catch (e) { actionError = e.message; } finally {
    delete button.dataset.busy;
    button.disabled = false;
    if (state) render();
    showAlert();
    if (actionError) $('alert').scrollIntoView({ block: 'nearest' });
  }
}

// ---------- Grafik garis ----------
const drawn = new Map();
const resizer = new ResizeObserver((entries) => { for (const { target } of entries) lineChart(target, ...drawn.get(target)); });
/** levels: garis datar berlabel { name, v, cls, zone }; zone mewarnai daerah di atas garis. pulse: titik berdenyut di harga terakhir. */
function lineChart(box, points, format, emptyText, levels = [], pulse = false) {
  const isNew = !drawn.has(box);
  drawn.set(box, [points, format, emptyText, levels, pulse]);
  if (isNew) resizer.observe(box);
  if (box.matches(':hover') && box.querySelector('.tip:not([hidden])')) return; // jangan ganggu saat pengguna membaca nilai
  if (points.length < 2) { box.replaceChildren(el('p', { className: 'muted', textContent: emptyText })); return; }
  const w = box.clientWidth, h = box.clientHeight;
  if (!w) return;
  const m = { l: 6, r: 78, t: 10, b: 22 };
  const s = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text) n.textContent = text;
    return n;
  };
  const all = [...points, ...levels].map((p) => p.v);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (lo === hi) { const pad = Math.abs(lo) * 0.01 || 1; lo -= pad; hi += pad; }
  const zone = levels.find((l) => l.zone);
  if (zone) hi = Math.max(hi, zone.v + (hi - lo) * 0.14); // sisakan ruang supaya daerahnya terlihat
  const t0 = points[0].t, t1 = points.at(-1).t;
  const x = (t) => m.l + ((t - t0) / (t1 - t0)) * (w - m.l - m.r);
  const y = (v) => m.t + ((hi - v) / (hi - lo)) * (h - m.t - m.b);
  const label = t1 - t0 > 60 * 86_400_000 ? dateText : when;
  const svg = s('svg', { viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': `Grafik garis dari ${format(points[0].v)} ke ${format(points.at(-1).v)}${levels.map((l) => `, ${l.name} ${format(l.v)}`).join('')}` });
  const fade = s('linearGradient', { id: `fade-${box.id}`, x1: 0, y1: 0, x2: 0, y2: 1 });
  fade.append(s('stop', { offset: 0, class: 'fade-top' }), s('stop', { offset: 1, class: 'fade-end' }));
  const hue = s('linearGradient', { id: `hue-${box.id}`, gradientUnits: 'userSpaceOnUse', x1: m.l, y1: 0, x2: w - m.r, y2: 0 });
  hue.append(s('stop', { offset: 0, class: 'hue-a' }), s('stop', { offset: 1, class: 'hue-b' }));
  const defs = s('defs', {});
  defs.append(fade, hue);
  svg.append(defs);
  if (zone) svg.append(s('rect', { class: 'zone', x: m.l, y: m.t, width: w - m.r - m.l, height: Math.max(0, y(zone.v) - m.t) }));
  for (const v of [hi, (hi + lo) / 2, lo]) {
    svg.append(s('line', { class: 'grid', x1: m.l, x2: w - m.r, y1: y(v), y2: y(v) }), s('text', { x: w - m.r + 8, y: y(v) + 4 }, format(v)));
  }
  svg.append(s('text', { x: m.l, y: h - 5 }, label(t0)), s('text', { x: w - m.r, y: h - 5, 'text-anchor': 'end' }, label(t1)));
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  svg.append(s('path', { d: `${path}V${h - m.b}H${m.l}Z`, fill: `url(#fade-${box.id})` }), s('path', { class: 'line', d: path, stroke: `url(#hue-${box.id})` }));
  // Label di atas garisnya, atau di bawah kalau tempatnya terpakai.
  let free = m.t + 12;
  for (const l of [...levels].sort((a, b) => b.v - a.v)) {
    svg.append(s('line', { class: `level ${l.cls}`, x1: m.l, x2: w - m.r, y1: y(l.v), y2: y(l.v) }));
    const above = y(l.v) - 5;
    const at = above >= free ? above : Math.max(free, y(l.v) + 13);
    svg.append(s('text', { class: 'level-name', x: m.l + 2, y: at }, `${l.name} ${format(l.v)}`));
    free = at + 14;
  }
  if (pulse) {
    const end = { cx: x(t1), cy: y(points.at(-1).v) };
    svg.append(s('circle', { class: 'beat', r: 5, ...end }), s('circle', { class: 'now', r: 3.5, ...end }));
  }
  const cross = s('line', { class: 'cross', y1: m.t, y2: h - m.b, visibility: 'hidden' });
  const dot = s('circle', { class: 'dot', r: 5, visibility: 'hidden' });
  svg.append(cross, dot);
  const tip = el('div', { className: 'tip', hidden: true });
  box.replaceChildren(svg, tip);
  box.onpointermove = (e) => {
    const px = e.clientX - box.getBoundingClientRect().left;
    const p = points.reduce((a, b) => (Math.abs(x(b.t) - px) < Math.abs(x(a.t) - px) ? b : a));
    for (const [k, v] of [['x1', x(p.t)], ['x2', x(p.t)], ['visibility', 'visible']]) cross.setAttribute(k, v);
    for (const [k, v] of [['cx', x(p.t)], ['cy', y(p.v)], ['visibility', 'visible']]) dot.setAttribute(k, v);
    tip.textContent = `${label(p.t)}: ${format(p.v)}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(0, x(p.t) + 10), w - tip.offsetWidth)}px`;
  };
  box.onpointerleave = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
}

// ---------- Tampilan ----------
const tiles = (box, rows) => box.replaceChildren(...rows.map(([label, value, cls = '']) => el('div', { className: 'tile' }, el('span', { className: 'muted', textContent: label }), el('b', { className: cls, textContent: value }))));
const list = (box, rows) => box.replaceChildren(...rows.flatMap(([k, v, cls = '']) => [el('dt', { textContent: k }), el('dd', { className: cls, textContent: v })]));

function tradeTable(box, trades, empty) {
  if (!trades.length) { box.replaceChildren(el('p', { className: 'muted', textContent: empty })); return; }
  const head = ['Keluar', 'Pasangan', 'Masuk di', 'Keluar di', 'Modal', 'Step', 'Hasil (USDT)', 'Alasan keluar'];
  const rows = trades.map((t) => el('tr', {}, ...[when(t.exitTime), t.symbol, priceText(t.entryPrice), priceText(t.exitPrice), num(t.cost), String(t.step), signed(t.pnl), t.exitReason]
    .map((v, i) => el('td', { textContent: v, className: i === 6 ? tone(t.pnl) : '' }))));
  box.replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { textContent: h })))), el('tbody', {}, ...rows)));
}

function render() {
  const s = { ...state, coins: state.coins.map(withLive) }, c = s.config;
  const open = s.coins.filter((x) => x.position);
  const busy = s.coins.filter((x) => x.position || x.pending);
  const coin = s.coins.find((x) => x.symbol === picked) ?? busy[0] ?? s.coins[0];
  const p = coin.position;
  tzOffset = c.tzOffsetMin;
  const strategy = c.strategy[0].toUpperCase() + c.strategy.slice(1);
  const mode = c.mode === 'paper' ? 'Simulasi' : 'Testnet';
  const active = s.status !== 'stopped';
  const pnl = s.risk.dayPnl;
  $('profit-card').className = `card profit ${pnl < 0 ? 'down' : pnl > 0 ? 'up' : ''}`;
  $('bot-card').className = `card bot ${!active ? 'off' : s.error ? 'trouble' : ''}`;
  $('mode-tag').textContent = mode;
  $('profit').textContent = money(signed(pnl));
  $('status').textContent = { running: 'Berjalan', draining: 'Menunggu keluar', stopped: 'Berhenti' }[s.status];
  $('server').textContent = !active ? 'Siaga' : s.error ? 'Gangguan' : 'Terhubung';
  $('target').textContent = c.dailyProfitTarget ? `Target: ${num(c.dailyProfitTarget)} USDT` : 'Target profit: mati';

  $('run-tag').textContent = active ? 'Aktif' : 'Tidak aktif';
  $('note').textContent = active ? s.note || 'Menyiapkan bot' : 'Tekan Mulai bot untuk menjalankan';
  $('since').textContent = s.startedAt ? `Mulai pada ${when(s.startedAt)}` : '';

  $('bid-card').className = `card third bid ${p ? 'open' : ''}`;
  $('bid-tag').textContent = `${open.length} dari ${s.coins.length} terbuka`;
  renderCoins(s.coins, coin);
  $('bid-symbol').textContent = `${p ? 'Posisi' : 'Sinyal'} ${pairName(coin.symbol)}`;
  $('bid-tags').replaceChildren(...['Auto', `K${p ? p.step : s.risk.step}`, ...(p ? ['Beli'] : []), mode, strategy].map((t) => el('span', { className: 'tag', textContent: t })));

  const total = s.today.wins + s.today.losses;
  $('wins').textContent = s.today.wins;
  $('losses').textContent = s.today.losses;
  $('rate').textContent = total ? `${num((s.today.wins / total) * 100, 0)}%` : '-';

  const set = (id, off) => { if (!$(id).dataset.busy) $(id).disabled = off; };
  $('start').hidden = s.status === 'running';
  $('stop').hidden = s.status !== 'running';
  $('panic').hidden = !busy.length;
  $('config').hidden = !$('panic').hidden;
  set('start', false); set('stop', false); set('panic', false);
  renderPrice(coin, c);

  list($('position'), p ? [
    ['Jumlah', String(Number(p.qty.toFixed(8)))], ['Harga masuk', priceText(p.price)], ['Nominal', money(`${num(p.cost)} USDT`)],
    ['Hasil berjalan', money(`${signed(p.pnl)} USDT`), tone(p.pnl)], ['Take profit', p.takeProfit ? priceText(p.takeProfit) : 'Mati'], ['Stop', priceText(p.stop)],
    ['Stop di Binance', p.guard === 'paper' ? 'Hanya di Testnet' : p.guard ? `Terpasang di ${priceText(p.guard)}` : 'Belum terpasang', p.guard ? '' : 'bad'], ['Alasan masuk', p.reason],
    ...(coin.signal ? [['Sinyal jual', `Tutup di bawah ${priceText(coin.signal.sell)}`]] : []), ...checkRow(s),
  ] : [['Status', coin.pending ? 'Order sedang dicek' : 'Tidak ada posisi'], ...signalRows(s, coin), ...checkRow(s)]);
  $('forget').hidden = !((p || coin.pending) && s.status !== 'running' && s.error);
  $('forget').textContent = `Hapus catatan posisi ${coin.symbol}`;
  $('forget').dataset.symbol = coin.symbol;
  list($('risk'), [
    ['Saldo USDT', money(num(s.balance))], ['Total semua hari', money(`${signed(s.totalPnl)} USDT`), tone(s.totalPnl)],
    ['Hasil berjalan semua posisi', open.length ? money(`${signed(s.floating)} USDT`) : '-', open.length ? tone(s.floating) : ''],
    ['Sisa batas rugi gabungan', `${num(Math.max(0, c.maxDailyLoss + s.risk.dayPnl + Math.min(0, s.floating)))} USDT`], ['Rugi beruntun', `${s.risk.lossStreak} dari ${c.maxLossStreak}`],
    ['Nominal berikutnya', `${num(s.nextSize)} USDT`], ['Kompensasi', c.compEnabled ? `Step ${s.risk.step} dari ${c.compMaxStep}` : 'Mati'],
    ['Entry', s.risk.lock ? `Dikunci: ${s.risk.lock.reason}` : 'Terbuka', s.risk.lock ? 'bad' : ''],
  ]);
  $('logs').replaceChildren(...(s.logs.length ? s.logs.map((l) => el('li', {}, el('time', { textContent: when(l.t) }), el('span', { textContent: l.msg, className: l.level === 'info' ? '' : 'bad' }))) : [el('li', { className: 'muted', textContent: 'Belum ada aktivitas.' })]));
  tradeTable($('trades'), s.trades, 'Belum ada trade di mode ini.');

  const tg = s.telegram;
  $('tg-tag').textContent = tg.error ? 'Gangguan' : tg.configured ? 'Aktif' : 'Belum aktif';
  $('tg-text').textContent = tg.error ? `Pengiriman terakhir gagal: ${tg.error}`
    : tg.configured ? 'Mengirim kabar beli, jual, kunci risiko, gangguan, dan ringkasan harian.'
      : tg.hasToken ? `${tg.badChatId ? 'Chat ID di file .env bukan angka. ' : 'Token sudah ada. '} Kirim pesan apa saja ke bot Anda di Telegram, lalu tekan Cari chat ID.`
        : 'Buat bot lewat @BotFather di Telegram, isi TELEGRAM_BOT_TOKEN di file .env, lalu jalankan ulang aplikasi.';
  const rc = s.remote;
  $('tg-remote').textContent = !tg.configured ? '' : !rc.enabled ? 'Kendali lewat chat: mati.' : rc.error ? `Kendali lewat chat terganggu: ${rc.error}.`
    : rc.connected ? 'Kendali lewat chat: aktif. Kirim /menu ke bot Anda untuk memunculkan tombolnya.' : 'Kendali lewat chat: menyambungkan.';
  $('tg-find').hidden = !tg.hasToken || tg.configured;
  $('tg-test').hidden = !tg.configured;

  const bk = s.backup;
  $('bk-tag').textContent = !bk.enabled ? 'Mati' : bk.error ? 'Gangguan' : 'Aktif';
  $('bk-text').textContent = !bk.enabled ? 'Cadangan harian tidak aktif.'
    : `${bk.error ? `Cadangan terakhir gagal: ${bk.error}. ` : ''}${bk.last ? `Terakhir: ${when(bk.last)}` : 'Belum ada cadangan'}. Dibuat sekali sehari di folder ${bk.folder}.`;

  const hb = s.heartbeat;
  $('hb-tag').textContent = !hb.configured ? 'Belum aktif' : hb.error ? 'Gangguan' : hb.last ? 'Aktif' : 'Menyiapkan';
  $('hb-text').textContent = !hb.configured ? 'Isi HEALTHCHECK_URL di file .env, lalu jalankan npm run autostart. Langkahnya ada di README.'
    : `${hb.error ? `${hb.error}. ` : ''}${hb.last ? `Tanda hidup terakhir: ${when(hb.last)}.` : 'Belum ada tanda hidup yang terkirim.'}`;

  const locked = s.status !== 'stopped' || busy.length > 0;
  $('locked').hidden = !locked;
  if (!$('save').dataset.busy) $('save').disabled = locked;
  if (!dirty) fillForm(c);
}

// ---------- Harga langsung ----------
const HOUR = 3_600_000;
const LIVE_STALE_MS = 6000; // lebih lama dari ini, kembali memakai harga dari bot
const NEAR = 0.01; // di tampilan 1 jam, garis yang lebih jauh dari 1% membuat gerakan harga jadi rata
let range = localStorage.getItem('rentang') === 'hour' ? 'hour' : 'candles';
let stream = null;
let ticks = []; // { t, prices } per detik sejak tersambung
let lastTick = 0; // memakai jam perangkat ini
let minutes = null; // { symbol, points } riwayat 1 menit sebelum tick pertama
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let shown = null; // koin yang sedang digambar

const isLive = () => Date.now() - lastTick < LIVE_STALE_MS;
/** Hanya mengganti harga yang ditampilkan. Hasil posisi dan stop tetap dari bot. */
function withLive(coin) {
  const price = isLive() ? ticks.at(-1)?.prices[coin.symbol] : null;
  if (!price) return coin;
  const signal = coin.signal && { ...coin.signal, buyPct: (coin.signal.buy / price - 1) * 100, sellPct: (coin.signal.sell / price - 1) * 100 };
  return { ...coin, price, signal };
}

async function loadMinutes(symbol) {
  if (minutes?.symbol === symbol) return;
  const mine = minutes = { symbol, points: [] };
  try {
    mine.points = (await api(`minutes?symbol=${symbol}`)).points;
    if (minutes === mine && state) render();
  } catch {
    setTimeout(() => { if (minutes === mine) minutes = null; }, 5000); // dicoba lagi saat digambar berikutnya
  }
}
function hourPoints(symbol) {
  const recent = ticks.filter((x) => x.prices[symbol]).map((x) => ({ t: x.t, v: x.prices[symbol] }));
  const old = minutes?.symbol === symbol ? minutes.points : [];
  const all = [...old.filter((x) => !recent.length || x.t < recent[0].t), ...recent];
  return all.filter((x) => x.t > all.at(-1).t - HOUR);
}

function renderPrice(coin, cfg) {
  shown = coin.symbol;
  $('price-title').textContent = `Harga ${pairName(coin.symbol)}`;
  const now = $('price-now');
  const before = Number(now.dataset.v);
  // Berkedip hijau atau merah saat harga koin yang sama berubah, lalu kembali netral supaya tidak terbaca sebagai untung atau rugi.
  if (now.dataset.symbol === coin.symbol && coin.price && before && coin.price !== before && !calm.matches) {
    now.animate([{ color: getComputedStyle(document.documentElement).getPropertyValue(coin.price > before ? '--good' : '--bad') }, {}], 900);
  }
  now.dataset.symbol = coin.symbol;
  now.dataset.v = coin.price ?? '';
  now.textContent = coin.price ? priceText(coin.price) : 'Harga belum dimuat';
  const { position: held, signal: sig } = coin;
  $('price-gap').textContent = held ? (held.pnl == null ? '' : `Hasil berjalan ${money(`${signed(held.pnl)} USDT`)}, stop di ${priceText(held.stop)}`)
    : !sig ? '' : sig.buyPct >= 0 ? `Naik ${num(sig.buyPct)}% lagi untuk menembus batas beli` : 'Sudah menembus batas beli, menunggu candle tutup';
  $('price-gap').className = held ? tone(held.pnl) : sig?.buyPct < 0 ? 'good' : '';
  $('live-tag').hidden = !coin.price;
  $('live-tag').className = `tag ${isLive() ? 'on' : ''}`;
  $('live-tag').textContent = isLive() ? 'Langsung' : 'Menyambung';
  for (const b of document.querySelectorAll('[data-range]')) {
    b.setAttribute('aria-pressed', String(b.dataset.range === range));
    if (b.dataset.range === 'candles') b.textContent = `Candle ${cfg.interval}`;
  }
  const levels = chartLevels(coin);
  let points, near = levels;
  if (range === 'hour') {
    loadMinutes(coin.symbol);
    points = hourPoints(coin.symbol);
    near = levels.filter((l) => coin.price && Math.abs(l.v / coin.price - 1) <= NEAR);
  } else points = coin.candles.length && coin.price ? [...coin.candles, { t: Date.now(), v: coin.price }] : coin.candles;
  const far = levels.filter((l) => !near.includes(l) && coin.price);
  $('price-note').hidden = !far.length;
  $('price-note').textContent = far.length ? `Di luar tampilan ini: ${far.map((l) => `${l.name} ${priceText(l.v)} (${num(Math.abs(l.v / coin.price - 1) * 100)}% ${l.v > coin.price ? 'di atas' : 'di bawah'} harga)`).join(', ')}.` : '';
  lineChart($('price-chart'), points, priceText, range === 'hour' ? 'Memuat harga 1 jam terakhir.' : 'Grafik muncul setelah bot dijalankan.', near, isLive());
}

/** Tersambung hanya saat halaman terlihat dan sudah masuk, supaya hemat data dan baterai. */
function syncStream() {
  const want = !document.hidden && Boolean(state) && !authMode;
  if (!want) { stream?.close(); stream = null; return; }
  if (stream && stream.readyState !== EventSource.CLOSED) return;
  ticks = [];
  minutes = null;
  const mine = stream = new EventSource('/api/live');
  // Setelah putus ada jeda yang tidak terekam, jadi riwayat menitnya dimuat ulang.
  mine.onopen = () => { ticks = []; minutes = null; };
  mine.onmessage = (e) => {
    if (mine !== stream || !state) return;
    const tick = JSON.parse(e.data);
    lastTick = Date.now();
    ticks.push(tick);
    if (ticks[0].t < tick.t - HOUR) ticks.shift();
    if (document.body.dataset.tab === 'dashboard') drawLive();
  };
}
function drawLive() {
  const coins = state.coins.map(withLive);
  const coin = coins.find((x) => x.symbol === shown);
  if (!coin) return;
  renderCoins(coins, coin);
  renderPrice(coin, state.config);
}
for (const b of document.querySelectorAll('[data-range]')) {
  b.onclick = () => { range = b.dataset.range; localStorage.setItem('rentang', range); if (state) render(); };
}
document.addEventListener('visibilitychange', syncStream);

function chartLevels({ position: p, signal: g }) {
  if (!p) return g ? [{ name: 'Batas beli', v: g.buy, cls: 'up', zone: true }] : [];
  return [
    { name: 'Harga masuk', v: p.price, cls: '' }, { name: 'Stop', v: p.stop, cls: 'down' },
    ...(p.takeProfit ? [{ name: 'Take profit', v: p.takeProfit, cls: 'up' }] : []),
    // Di bawah stop, sinyal jual tidak akan pernah sempat dipakai.
    ...(g && g.sell > p.stop ? [{ name: 'Sinyal jual', v: g.sell, cls: 'warn' }] : []),
  ];
}
const clockAt = (t) => new Date(t + tzOffset * 60_000).toISOString().slice(11, 16).replace(':', '.');
function checkRow(s) {
  if (!s.nextCheck) return [];
  const min = Math.ceil((s.nextCheck - Date.now()) / 60_000);
  const left = min <= 0 ? 'sebentar lagi' : `${min >= 60 ? `${Math.floor(min / 60)} jam ` : ''}${min % 60} menit lagi`;
  return [['Pengecekan berikutnya', `${clockAt(s.nextCheck)} (${left})`]];
}
function signalRows(s, { signal: g }) {
  if (s.status === 'stopped') return [['Sinyal beli', 'Muncul setelah bot dijalankan']];
  if (!g) return s.config.strategy === 'breakout' ? [] : [['Sinyal beli', 'Jarak hanya tersedia untuk Breakout']];
  return [
    ['Sinyal beli', `Tutup di atas ${priceText(g.buy)}`],
    ['Jarak', g.buyPct >= 0 ? `Perlu naik ${num(g.buyPct)}%` : 'Sudah di atas batas, menunggu candle tutup', g.buyPct < 0 ? 'good' : ''],
    ['Penahan', g.byTrend ? 'Harga masih di bawah garis tren' : `Harga tertinggi ${s.config.breakoutEntry} candle`],
    ...(s.entryBlock ? [['Entry', s.entryBlock, 'bad']] : g.cooldownUntil ? [['Entry', `Jeda sampai ${when(g.cooldownUntil)}`]] : []),
  ];
}

const METER_SPAN = 10; // persen
/** Baris dibuat sekali lalu diisi ulang, supaya fokus dan ketukan tidak hilang setiap 2 detik. */
function renderCoins(coins, chosen) {
  const box = $('coins');
  const key = coins.map((x) => x.symbol).join();
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.replaceChildren(...coins.map((x) => {
      const row = el('button', { type: 'button' }, el('b', { textContent: x.symbol.replace(/USDT$/, '') }), el('b'), el('span', { className: 'price' }), el('span', { className: 'meter' }, el('i')), el('span', { className: 'muted' }));
      row.onclick = () => { picked = x.symbol; render(); };
      return row;
    }));
  }
  $('coins-note').hidden = !coins.some((x) => x.signal && !x.position);
  coins.forEach((x, i) => {
    const row = box.children[i];
    const [, result, price, meter, status] = row.children;
    row.setAttribute('aria-pressed', String(x === chosen));
    result.textContent = x.position ? money(signed(x.position.pnl)) : '';
    result.className = tone(x.position?.pnl);
    // 0% di 10% atau lebih di bawah batas beli, penuh saat menyentuhnya. Posisi terbuka selalu penuh.
    const near = x.position ? 1 : x.signal ? Math.min(1, Math.max(0, 1 - x.signal.buyPct / METER_SPAN)) : 0;
    meter.firstChild.style.width = `${near * 100}%`;
    row.dataset.open = x.position ? '1' : '';
    price.textContent = x.price ? priceText(x.price) : 'Harga belum dimuat';
    status.textContent = x.pending ? 'Mengirim order' : x.position ? 'Terbuka' : !x.signal ? 'Kosong' : x.signal.buyPct >= 0 ? `Perlu naik ${num(x.signal.buyPct)}%` : 'Menunggu candle tutup';
  });
}

function fillForm(c) {
  for (const f of form.elements) {
    if (!f.name) continue;
    if (f.type === 'checkbox') f.checked = c[f.name];
    else if (f !== document.activeElement) f.value = f.name === 'symbols' ? c.symbols.join(', ') : c[f.name];
  }
  toggleFields();
}
const HINTS = {
  breakout: 'Untung di data 2022-2024, sekitar impas di data uji 2025-2026. Belum terbukti menguntungkan.',
  momentum: 'Hasil berubah-ubah. EMA pendek (9/21) rugi di data uji 2025-2026.',
  bounce: 'Total hasil semua variannya rugi di data 2022-2024.',
  fast: 'Rugi besar di semua uji karena terlalu sering trading.',
  signal: 'Hasil sepenuhnya bergantung pada jadwal Anda.',
};
function toggleFields() {
  for (const n of form.querySelectorAll('[data-for]')) n.hidden = !n.dataset.for.split(' ').includes(form.elements.strategy.value);
  $('strategy-hint').textContent = HINTS[form.elements.strategy.value] ?? '';
  const count = form.elements.symbols.value.split(/[\s,]+/).filter(Boolean).length;
  $('exposure').textContent = `Kalau semua ${count} koin terbuka bersamaan: ${num(count * Number(form.elements.orderUsdt.value))} USDT${form.elements.compEnabled.checked ? ', sebelum kompensasi' : ''}.`;
  for (const n of form.querySelectorAll('[data-comp]')) n.hidden = !form.elements.compEnabled.checked;
}
const readForm = () => Object.fromEntries([...form.elements].filter((f) => f.name).map((f) => [f.name, f.type === 'checkbox' ? f.checked : f.value]));

// ---------- Kejadian ----------
for (const tab of document.querySelectorAll('[role=tab]')) {
  tab.onclick = () => {
    actionError = null;
    showAlert();
    for (const t of document.querySelectorAll('[role=tab]')) t.setAttribute('aria-selected', String(t === tab));
    document.body.dataset.tab = tab.dataset.tab;
    scrollTo(0, 0);
    for (const s of document.querySelectorAll('[data-page]')) s.hidden = s.dataset.page !== tab.dataset.tab;
    if (state) render();
  };
}
form.oninput = () => { dirty = true; toggleFields(); };
form.onsubmit = (e) => {
  e.preventDefault();
  act($('save'), async () => {
    state = await api('config', readForm());
    dirty = false;
    $('save').textContent = 'Tersimpan';
    setTimeout(() => { $('save').textContent = 'Simpan pengaturan'; }, 2000);
  });
};
for (const id of ['start', 'stop', 'reset-risk']) {
  $(id).onclick = () => act($(id), async () => {
    if (id === 'start' && dirty) throw new Error('Ada pengaturan yang belum disimpan');
    state = await api(id, {});
  });
}
$('panic').onclick = () => {
  const n = state?.coins.filter((x) => x.position).length;
  if (n && !confirm(`Jual semua posisi (${n} koin) sekarang di harga pasar dan hentikan bot?`)) return;
  act($('panic'), async () => { state = await api('panic', {}); });
};
$('forget').onclick = () => {
  const symbol = $('forget').dataset.symbol;
  if (!confirm(`Bot akan melupakan posisi ${symbol} TANPA menjual asetnya. Lanjutkan?`)) return;
  act($('forget'), async () => { state = await api('forget', { symbol }); });
};
$('bt-form').onsubmit = (e) => {
  e.preventDefault();
  act($('bt-run'), async () => {
    $('bt-run').textContent = 'Menghitung...';
    try {
      const config = readForm();
      const r = await api('backtest', { config, days: Number($('days').value) });
      $('bt-result').hidden = false;
      $('bt-summary').textContent = `${r.coins.map((x) => x.symbol).join(', ')}, candle ${config.interval}, strategi ${config.strategy}, ${dateText(r.from)} sampai ${dateText(r.to)}. Hasil masa lalu tidak menjamin hasil berikutnya.`
        + (r.locks ? ` Entry sempat dikunci ${r.locks} kali; kunci rugi beruntun dianggap Anda buka di hari berikutnya.` : '');
      tiles($('bt-tiles'), [
        ['Hasil bersih (USDT)', signed(r.pnl), tone(r.pnl)], ['Beli lalu diamkan (USDT)', signed(r.holdPnl), tone(r.holdPnl)],
        ['Jumlah trade', String(r.trades)], ['Persentase menang', r.winRate == null ? '-' : `${num(r.winRate, 1)}%`],
        ['Penurunan terdalam (USDT)', num(r.maxDrawdown)], ['Total fee (USDT)', num(r.fees)], ['Profit factor', num(r.profitFactor)],
      ]);
      lineChart($('bt-chart'), r.equity, (v) => num(v), 'Data tidak cukup.');
      const summary = (head, rows, name) => el('table', {}, el('thead', {}, el('tr', {}, ...[head, 'Trade', 'Menang', 'Hasil (USDT)'].map((h) => el('th', { textContent: h })))),
        el('tbody', {}, ...rows.map((y) => el('tr', {}, el('td', { textContent: y[name] }), el('td', { textContent: y.trades }), el('td', { textContent: y.trades ? `${num((y.wins / y.trades) * 100, 0)}%` : '-' }), el('td', { textContent: signed(y.pnl), className: tone(y.pnl) })))));
      $('bt-coins').replaceChildren(summary('Koin', r.coins, 'symbol'));
      $('bt-years').replaceChildren(summary('Tahun', r.years, 'year'));
      tradeTable($('bt-trades'), r.lastTrades, 'Tidak ada trade di rentang ini.');
    } finally { $('bt-run').textContent = 'Jalankan backtest'; }
  });
};

$('export').onclick = () => act($('export'), async () => {
  const res = await fetch('/api/export');
  if (!res.ok) throw new Error((await res.json()).error);
  const url = URL.createObjectURL(await res.blob());
  const link = el('a', { href: url, download: res.headers.get('Content-Disposition').match(/"(.+)"/)[1] });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
});
$('tg-test').onclick = () => act($('tg-test'), async () => {
  state = await api('telegram-test', {});
  $('tg-test').textContent = 'Terkirim, cek Telegram';
  setTimeout(() => { $('tg-test').textContent = 'Kirim pesan tes'; }, 3000);
});
$('tg-find').onclick = () => act($('tg-find'), async () => {
  const { chats } = await api('telegram-chats', {});
  const items = chats.length ? chats.map((c) => `${c.name}${c.username ? ` (@${c.username})` : ''}: TELEGRAM_CHAT_ID=${c.id}`) : ['Belum ada pesan masuk. Kirim pesan ke bot Anda dulu, lalu coba lagi.'];
  $('tg-chats').replaceChildren(...items.map((t) => el('li', { textContent: t })), ...(chats.length ? [el('li', { className: 'muted', textContent: 'Salin baris milik Anda ke file .env, lalu jalankan ulang aplikasi. Pastikan itu akun Anda sendiri.' })] : []));
});
$('logout').onclick = () => act($('logout'), async () => {
  await api('logout', {});
  await api('state').catch(() => {}); // memunculkan layar masuk
});
$('pass-form').onsubmit = (e) => {
  e.preventDefault();
  act($('pass-save'), async () => {
    if ($('pass-new').value !== $('pass-again').value) throw new Error('Kedua password baru tidak sama');
    await api('password', { current: $('pass-now').value, next: $('pass-new').value });
    $('pass-form').reset();
    $('pass-save').textContent = 'Password sudah diganti';
    setTimeout(() => { $('pass-save').textContent = 'Ganti password'; }, 3000);
  });
};
$('config').onclick = () => document.querySelector('[data-tab=settings]').click();
$('eye').onclick = () => {
  hidden = !hidden;
  localStorage.setItem('hideMoney', hidden ? '1' : '0');
  $('eye').setAttribute('aria-pressed', String(hidden));
  if (state) render();
};
$('eye').setAttribute('aria-pressed', String(hidden));

const setTheme = (name) => { document.documentElement.dataset.theme = name; localStorage.setItem('tema', name); };
$('theme').value = localStorage.getItem('tema') ?? 'tembus';
setTheme($('theme').value || 'tembus');
$('theme').onchange = () => setTheme($('theme').value);

$('edit-target').onclick = () => {
  if (!state) return;
  $('target-now').textContent = `Profit hari ini: ${signed(state.risk.dayPnl)} USDT`;
  $('target-value').value = state.config.dailyProfitTarget;
  $('target-error').textContent = '';
  $('target-dialog').showModal();
};
$('target-cancel').onclick = () => $('target-dialog').close();
$('target-form').onsubmit = async (e) => {
  e.preventDefault();
  $('target-save').disabled = true;
  try {
    state = await api('profit-target', { value: $('target-value').value });
    if (dirty) form.elements.dailyProfitTarget.value = state.config.dailyProfitTarget;
    $('target-dialog').close();
    render();
  } catch (err) { $('target-error').textContent = err.message; } finally { $('target-save').disabled = false; }
};

/** Jam dan durasi berdetak tiap detik, terpisah dari pengambilan data. */
function tickClock() {
  const local = new Date(Date.now() + tzOffset * 60_000);
  const h = local.getUTCHours();
  const hello = `Selamat ${h < 4 || h >= 18 ? 'malam' : h < 11 ? 'pagi' : h < 15 ? 'siang' : 'sore'}`;
  const date = local.toLocaleDateString('id-ID', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  // Dengan nama: sapaan di bawah nama, tanggal menyusul kalau layarnya cukup lebar.
  const key = [hello, date, me?.name].join('|');
  if ($('greeting').dataset.key !== key) {
    $('greeting').dataset.key = key;
    $('greeting').textContent = me?.name || hello;
    $('subtitle').replaceChildren(...(me?.name ? [hello, el('span', { className: 'date', textContent: `, ${date}` })] : [date]));
  }
  $('clock').textContent = local.toISOString().slice(11, 19);
  const sec = state?.startedAt ? Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000)) : 0;
  $('duration').textContent = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
setInterval(tickClock, 1000);
tickClock();
document.body.dataset.tab = 'dashboard';

async function poll() {
  let offline;
  try {
    const next = await api('state');
    if (!authMode) {
      state = next;
      document.body.classList.remove('locked');
      render();
    }
  } catch (e) {
    if (!e.status) {
      offline = 'Dashboard tidak terhubung ke bot. Pastikan "npm start" masih berjalan.';
      if (!authMode) document.body.classList.remove('locked');
    }
  }
  syncStream();
  if (state && !authMode) loadProfile();
  if (offline) $('server').textContent = 'Terputus';
  showAlert(offline);
  setTimeout(poll, 2000);
}
poll();
