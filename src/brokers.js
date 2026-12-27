import { BinanceClient, MARKET_URL, TESTNET_URL, floorStep, qtyString } from './binance.js';

/*
 * Broker mengembalikan fill: { qty, quote, fee, price }
 *   qty   = jumlah aset bersih, quote = USDT yang ditukar, fee = biaya dalam USDT.
 */

/** Simulasi: harga pasar asli, uang virtual, tidak ada order yang dikirim ke mana pun. */
export class PaperBroker {
  constructor(cfg, state, client = new BinanceClient(MARKET_URL)) {
    Object.assign(this, { cfg, state, client });
  }
  async prepare() {
    await this.client.syncTime();
    this.rules = await this.client.rules(this.cfg.symbol);
  }
  now() { return Date.now() + this.client.offset; }
  price() { return this.client.price(this.cfg.symbol); }
  klines(limit) { return this.client.klines(this.cfg.symbol, this.cfg.interval, { limit }); }
  async balance() { return this.state.paperCash; }

  async order({ side, quote, qty }) {
    const { feePct, slippagePct } = this.cfg;
    const market = await this.price();
    const price = market * (1 + (side === 'buy' ? slippagePct : -slippagePct) / 100);
    const q = side === 'buy' ? floorStep(quote / price, this.rules.step) : qty;
    const value = q * price;
    const fee = (value * feePct) / 100;
    if (side === 'buy' && value + fee > this.state.paperCash) throw new Error('Saldo simulasi tidak cukup');
    this.state.paperCash += side === 'buy' ? -(value + fee) : value - fee;
    return { qty: q, quote: value, fee, price };
  }
  async lookup() { return null; }
}

/**
 * Binance Spot Testnet: order sungguhan di bursa uji, uangnya virtual.
 * Candle untuk sinyal diambil dari pasar asli, karena riwayat Testnet terhapus setiap reset dan
 * sering lebih pendek dari yang dibutuhkan filter tren. `market` hanya data publik, tanpa API key.
 */
export class TestnetBroker {
  constructor(cfg, env = process.env, client, market = new BinanceClient(MARKET_URL)) {
    Object.assign(this, { cfg, market });
    const key = env.BINANCE_TESTNET_API_KEY?.trim();
    const secret = env.BINANCE_TESTNET_API_SECRET?.trim();
    if (!client && (!key || !secret)) throw new Error('API key Testnet belum diisi di file .env');
    this.client = client ?? new BinanceClient(TESTNET_URL, { key, secret });
  }
  async prepare() {
    await this.client.syncTime();
    this.rules = await this.client.rules(this.cfg.symbol);
    const acc = await this.client.request('GET', '/api/v3/account', { omitZeroBalances: 'true' }, true);
    if (!acc.canTrade) throw new Error('Akun Testnet ini tidak punya izin trading');
  }
  now() { return Date.now() + this.client.offset; }
  price() { return this.client.price(this.cfg.symbol); }
  klines(limit) { return this.market.klines(this.cfg.symbol, this.cfg.interval, { limit }); }
  async balance() {
    const acc = await this.client.request('GET', '/api/v3/account', { omitZeroBalances: 'true' }, true);
    return Number(acc.balances.find((b) => b.asset === 'USDT')?.free ?? 0);
  }

  async order({ clientId, side, quote, qty }) {
    const size = side === 'buy' ? { quoteOrderQty: quote.toFixed(2) } : { quantity: qtyString(qty, this.rules.step) };
    const r = await this.client.request('POST', '/api/v3/order', {
      symbol: this.cfg.symbol, side: side.toUpperCase(), type: 'MARKET',
      newClientOrderId: clientId, newOrderRespType: 'FULL', ...size,
    }, true);
    return this.toFill(side, r, r.fills ?? []);
  }

  /** Mencari order yang hasilnya tidak jelas. null = order tidak pernah sampai ke bursa. */
  async lookup({ clientId, side }) {
    const { state, fill } = await this.status(clientId, side);
    if (state === 'open') throw new Error('Order masih diproses Binance');
    return state === 'missing' ? null : fill;
  }

  async status(clientId, side) {
    const symbol = this.cfg.symbol;
    let r;
    try {
      r = await this.client.request('GET', '/api/v3/order', { symbol, origClientOrderId: clientId }, true);
    } catch (e) {
      if (e.code === -2013) return { state: 'missing' };
      throw e;
    }
    if (['NEW', 'PARTIALLY_FILLED', 'PENDING_NEW', 'PENDING_CANCEL'].includes(r.status)) return { state: 'open' };
    const trades = Number(r.executedQty) ? await this.client.request('GET', '/api/v3/myTrades', { symbol, orderId: r.orderId }, true) : [];
    return { state: 'done', fill: await this.toFill(side, r, trades), time: r.updateTime };
  }

  // ---------- Stop loss yang tinggal di Binance ----------

  get supportsStop() { return true; }

  /** STOP_LOSS menjual di harga pasar begitu harga terakhir menyentuh stopPrice. */
  async placeStop({ clientId, qty, stopPrice }) {
    if (!this.rules.stopMarket) throw new Error(`${this.cfg.symbol} tidak mendukung order stop loss`);
    await this.client.request('POST', '/api/v3/order', {
      symbol: this.cfg.symbol, side: 'SELL', type: 'STOP_LOSS', newClientOrderId: clientId,
      quantity: qtyString(qty, this.rules.step), stopPrice: qtyString(stopPrice, this.rules.tick), newOrderRespType: 'ACK',
    }, true);
  }

  /** Tidak error kalau ordernya sudah tidak aktif; hasil akhirnya selalu dicek lewat status(). */
  async cancelStop(clientId) {
    try {
      await this.client.request('DELETE', '/api/v3/order', { symbol: this.cfg.symbol, origClientOrderId: clientId }, true);
    } catch (e) {
      if (e.code !== -2011) throw e;
    }
  }

  async toFill(side, r, fills) {
    const gross = Number(r.executedQty);
    const quote = Number(r.cummulativeQuoteQty);
    let qty = gross;
    let fee = 0;
    for (const f of fills) {
      const c = Number(f.commission);
      if (!c) continue;
      if (f.commissionAsset === 'USDT') fee += c;
      else if (f.commissionAsset === this.rules.base && side === 'buy') qty -= c;
      else {
        // Gagal mengambil kurs tidak boleh membuat order yang sudah jadi dianggap gagal.
        fee += c * (await this.client.price(`${f.commissionAsset}USDT`).catch(() => 0));
      }
    }
    return { qty, quote, fee, price: gross ? quote / gross : 0 };
  }
}
