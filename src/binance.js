import { createHmac } from 'node:crypto';

// Sengaja ditulis tetap. Data pasar publik dari Binance, order HANYA ke Spot Testnet.
export const MARKET_URL = 'https://data-api.binance.vision';
export const TESTNET_URL = 'https://testnet.binance.vision';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 0, ambiguous = false, retryAfter = 0 } = {}) {
    super(message);
    Object.assign(this, { status, code, ambiguous, retryAfter });
  }
}

export class BinanceClient {
  constructor(baseUrl, { key = '', secret = '', fetchFn = fetch } = {}) {
    Object.assign(this, { baseUrl, key, secret, fetchFn, offset: 0 });
  }

  /** ambiguous = true berarti kita tidak tahu apakah server sempat memproses permintaan. */
  async request(method, path, params = {}, signed = false) {
    const q = new URLSearchParams(params);
    if (signed) {
      q.set('recvWindow', '5000');
      q.set('timestamp', String(Date.now() + this.offset));
      q.set('signature', createHmac('sha256', this.secret).update(q.toString()).digest('hex'));
    }
    let res, text;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}?${q}`, {
        method,
        headers: signed ? { 'X-MBX-APIKEY': this.key } : {},
        signal: AbortSignal.timeout(10_000),
      });
      text = await res.text();
    } catch {
      throw new ApiError('Tidak bisa terhubung ke Binance', { ambiguous: true });
    }
    let body = null;
    try { body = JSON.parse(text); } catch { /* respons bukan JSON, ditangani di bawah */ }
    if (!res.ok || body === null) {
      const code = body?.code ?? 0;
      throw new ApiError(`Binance: ${body?.msg ?? `HTTP ${res.status}`}`, {
        status: res.status,
        code,
        ambiguous: res.ok || res.status >= 500 || code === -1006 || code === -1007,
        retryAfter: Number(res.headers.get('retry-after')) || 0,
      });
    }
    return body;
  }

  async syncTime() {
    const t0 = Date.now();
    const { serverTime } = await this.request('GET', '/api/v3/time');
    this.offset = Math.round(serverTime - (t0 + Date.now()) / 2);
  }

  async price(symbol) {
    return Number((await this.request('GET', '/api/v3/ticker/price', { symbol })).price);
  }

  async klines(symbol, interval, opts = {}) {
    const rows = await this.request('GET', '/api/v3/klines', { symbol, interval, ...opts });
    return rows.map((r) => ({ openTime: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], closeTime: r[6] }));
  }

  async rules(symbol) {
    const s = (await this.request('GET', '/api/v3/exchangeInfo', { symbol })).symbols[0];
    if (s.status !== 'TRADING' || s.quoteAsset !== 'USDT') throw new Error(`${symbol} sedang tidak bisa diperdagangkan`);
    const f = Object.fromEntries(s.filters.map((x) => [x.filterType, x]));
    const steps = [Number(f.LOT_SIZE.stepSize), Number(f.MARKET_LOT_SIZE?.stepSize ?? 0)];
    return {
      base: s.baseAsset,
      step: Math.max(...steps),
      tick: Number(f.PRICE_FILTER.tickSize),
      stopMarket: s.orderTypes.includes('STOP_LOSS'),
      minQty: Number(f.LOT_SIZE.minQty),
      minNotional: Number(f.NOTIONAL?.minNotional ?? f.MIN_NOTIONAL?.minNotional ?? 5),
    };
  }
}

const decimals = (step) => Math.max(0, Math.round(-Math.log10(step)));

/** Bulatkan ke bawah sesuai langkah jumlah Binance, tanpa galat desimal. */
export function floorStep(qty, step) {
  if (!step) return qty;
  return Number((Math.floor(qty / step + 1e-9) * step).toFixed(decimals(step)));
}

export const qtyString = (qty, step) => qty.toFixed(step ? decimals(step) : 8);
