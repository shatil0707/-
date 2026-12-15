import type { ExId, Market, Ticker } from '../types';
import { EX_BY_ID } from './exchanges';
import { proxyFetchJson } from './proxyClient';

export interface BookLevel {
  p: number;
  /** объём в базовой валюте (для расчёта USD) или уже сконвертированный через ctVal */
  q: number;
  /** объём в USD (quote currency) */
  usd: number;
}

export interface OrderBook {
  bids: BookLevel[];
  asks: BookLevel[];
  mid: number;
  ts: number;
}

export interface OrderBookResult {
  book: OrderBook;
  source: string;
  fallback: boolean;
}

const num = (v: unknown) => (typeof v === 'number' ? v : parseFloat(String(v)));

async function getJson(url: string, signal?: AbortSignal, init?: RequestInit): Promise<any> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const to = setTimeout(() => ctrl.abort(), 7000);
  try {
    return await proxyFetchJson(url, ctrl.signal, init);
  } finally {
    clearTimeout(to);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/* ---------- кэш размера контракта для деривативных бирж (OKX/Gate/BloFin) ---------- */

const ctValCache = new Map<string, number>();

async function okxCtVal(symbol: string, signal?: AbortSignal): Promise<number> {
  const k = `okx:${symbol}`;
  const cached = ctValCache.get(k);
  if (cached != null) return cached;
  const j = await getJson(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(symbol)}`, signal);
  const v = num(j?.data?.[0]?.ctVal);
  if (!isFinite(v) || v <= 0) throw new Error('no ctVal');
  ctValCache.set(k, v);
  return v;
}

async function gateQuanto(symbol: string, signal?: AbortSignal): Promise<number> {
  const k = `gate:${symbol}`;
  const cached = ctValCache.get(k);
  if (cached != null) return cached;
  const j = await getJson(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${encodeURIComponent(symbol)}`, signal);
  const v = num(j?.quanto_multiplier);
  if (!isFinite(v) || v <= 0) throw new Error('no quanto_multiplier');
  ctValCache.set(k, v);
  return v;
}

async function blofinCtVal(symbol: string, signal?: AbortSignal): Promise<number> {
  const k = `blofin:${symbol}`;
  const cached = ctValCache.get(k);
  if (cached != null) return cached;
  const j = await getJson(`https://openapi.blofin.com/api/v1/market/instruments?instId=${encodeURIComponent(symbol)}`, signal);
  const v = num(j?.data?.[0]?.contractValue);
  if (!isFinite(v) || v <= 0) throw new Error('no contractValue');
  ctValCache.set(k, v);
  return v;
}

function buildBook(rawBids: [number, number][], rawAsks: [number, number][], mult = 1): OrderBook {
  const toLevels = (arr: [number, number][]): BookLevel[] => {
    const out: BookLevel[] = [];
    for (const [p, rawQ] of arr) {
      if (!isFinite(p) || p <= 0 || !isFinite(rawQ) || rawQ <= 0) continue;
      const q = rawQ * mult;
      out.push({ p, q, usd: p * q });
    }
    return out;
  };
  const bids = toLevels(rawBids).sort((a, b) => b.p - a.p);
  const asks = toLevels(rawAsks).sort((a, b) => a.p - b.p);
  const mid = bids.length && asks.length ? (bids[0].p + asks[0].p) / 2 : bids[0]?.p ?? asks[0]?.p ?? 0;
  return { bids, asks, mid, ts: Date.now() };
}

type BookFn = (market: Market, symbol: string, signal?: AbortSignal) => Promise<OrderBook>;

const binanceBook =
  (spot: string, perp: string, limit = 500): BookFn =>
  async (market, symbol, signal) => {
    const root = market === 'PERP' ? perp : spot;
    const j = await getJson(`${root}/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`, signal);
    const bids = (j.bids as any[]).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (j.asks as any[]).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  };

export { okxCtVal };

const BFNS: Partial<Record<ExId, BookFn>> = {
  bingx: async (market, symbol, signal) => {
    const url =
      market === 'PERP'
        ? `https://open-api.bingx.com/openApi/swap/v2/quote/depth?symbol=${encodeURIComponent(symbol)}&limit=100`
        : `https://open-api.bingx.com/openApi/spot/v1/market/depth?symbol=${encodeURIComponent(symbol)}&limit=100`;
    const j = await getJson(url, signal);
    const d = j?.data ?? {};
    const bids = (d.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (d.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  },
  binance: binanceBook('https://api.binance.com/api/v3', 'https://fapi.binance.com/fapi/v1', 500),
  aster: binanceBook('https://api.binance.com/api/v3', 'https://fapi.asterdex.com/fapi/v1', 100),
  bitrue: binanceBook('https://openapi.bitrue.com/api/v1', 'https://openapi.bitrue.com/api/v1', 100),
  bybit: async (market, symbol, signal) => {
    const cat = market === 'PERP' ? 'linear' : 'spot';
    const j = await getJson(`https://api.bybit.com/v5/market/orderbook?category=${cat}&symbol=${encodeURIComponent(symbol)}&limit=200`, signal);
    const res = j.result ?? {};
    const bids = (res.b as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (res.a as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  },
  okx: async (market, symbol, signal) => {
    const [j, mult] = await Promise.all([
      getJson(`https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(symbol)}&sz=400`, signal),
      market === 'PERP' ? okxCtVal(symbol, signal) : Promise.resolve(1),
    ]);
    const d = j.data?.[0];
    if (!d) throw new Error('empty book');
    const bids = (d.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (d.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks, mult);
  },
  gate: async (market, symbol, signal) => {
    if (market === 'PERP') {
      const [j, mult] = await Promise.all([
        getJson(`https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=${encodeURIComponent(symbol)}&limit=100`, signal),
        gateQuanto(symbol, signal),
      ]);
      const bids = (j.bids as any[] ?? []).map((r): [number, number] => [num(r.p), Math.abs(num(r.s))]);
      const asks = (j.asks as any[] ?? []).map((r): [number, number] => [num(r.p), Math.abs(num(r.s))]);
      return buildBook(bids, asks, mult);
    }
    const j = await getJson(`https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${encodeURIComponent(symbol)}&limit=100`, signal);
    const bids = (j.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (j.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  },
  bitget: async (market, symbol, signal) => {
    const url =
      market === 'PERP'
        ? `https://api.bitget.com/api/v2/mix/market/merge-depth?symbol=${encodeURIComponent(symbol)}&productType=USDT-FUTURES&limit=100`
        : `https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${encodeURIComponent(symbol)}&limit=100`;
    const j = await getJson(url, signal);
    const d = j.data ?? {};
    const bids = (d.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (d.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  },
  blofin: async (market, symbol, signal) => {
    const [j, mult] = await Promise.all([
      getJson(`https://openapi.blofin.com/api/v1/market/books?instId=${encodeURIComponent(symbol)}&size=100`, signal),
      market === 'PERP' ? blofinCtVal(symbol, signal) : Promise.resolve(1),
    ]);
    const d = j.data?.[0];
    if (!d) throw new Error('empty book');
    const bids = (d.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (d.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks, mult);
  },
  kraken: async (_m, symbol, signal) => {
    const j = await getJson(`https://api.kraken.com/0/public/Depth?pair=${encodeURIComponent(symbol)}&count=100`, signal);
    const key = Object.keys(j.result ?? {})[0];
    if (!key) throw new Error('empty book');
    const d = j.result[key];
    const bids = (d.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (d.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  },
  cryptocom: async (_m, symbol, signal) => {
    const j = await getJson(`https://api.crypto.com/exchange/v1/public/get-book?instrument_name=${encodeURIComponent(symbol)}&depth=50`, signal);
    const d = j.result?.data?.[0];
    if (!d) throw new Error('empty book');
    const bids = (d.bids as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    const asks = (d.asks as any[] ?? []).map((r): [number, number] => [num(r[0]), num(r[1])]);
    return buildBook(bids, asks);
  },
  hyperliquid: async (_m, symbol, signal) => {
    const j = await getJson('https://api.hyperliquid.xyz/info', signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'l2Book', coin: symbol }),
    });
    const [b = [], a = []] = (j.levels ?? []) as [{ px: string; sz: string }[], { px: string; sz: string }[]];
    return buildBook(
      b.map((r) => [num(r.px), num(r.sz)]),
      a.map((r) => [num(r.px), num(r.sz)]),
    );
  },
  dydx: async (_m, symbol, signal) => {
    const j = await getJson(`https://indexer.dydx.trade/v4/orderbooks/perpetualMarket/${encodeURIComponent(symbol)}`, signal);
    const bids = (j.bids as any[] ?? []).map((r): [number, number] => [num(r.price), num(r.size)]);
    const asks = (j.asks as any[] ?? []).map((r): [number, number] => [num(r.price), num(r.size)]);
    return buildBook(bids, asks);
  },
};

const FALLBACKS: { ex: ExId; sym: (base: string, m: Market) => string }[] = [
  { ex: 'binance', sym: (b) => `${b}USDT` },
  { ex: 'bybit', sym: (b) => `${b}USDT` },
  { ex: 'okx', sym: (b, m) => (m === 'PERP' ? `${b}-USDT-SWAP` : `${b}-USDT`) },
  { ex: 'gate', sym: (b) => `${b}_USDT` },
  { ex: 'bitget', sym: (b) => `${b}USDT` },
];

export async function loadOrderBook(t: Ticker, signal?: AbortSignal): Promise<OrderBookResult> {
  if (t.demo) {
    return { book: demoOrderBook(t), source: 'Демо-стакан', fallback: false };
  }

  const sanity = (b: OrderBook) => {
    if (b.bids.length < 3 || b.asks.length < 3 || b.mid <= 0) return false;
    return Math.abs(b.mid / t.price - 1) < 0.2;
  };

  const own = BFNS[t.ex];
  if (own) {
    try {
      const b = await own(t.market, t.symbol, signal);
      if (sanity(b)) return { book: b, source: `${EX_BY_ID[t.ex].name} · REST`, fallback: false };
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  for (const fb of FALLBACKS) {
    if (fb.ex === t.ex) continue;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const fn = BFNS[fb.ex];
    if (!fn) continue;
    try {
      const b = await fn(t.market, fb.sym(t.base, t.market), signal);
      if (sanity(b)) {
        return { book: b, source: `${EX_BY_ID[fb.ex].name} · REST (${EX_BY_ID[t.ex].name} недоступен)`, fallback: true };
      }
    } catch {
      /* next fallback */
    }
  }
  throw new Error('Стакан недоступен');
}

/* ---------- детерминированный демо-стакан с реалистичными плотностями ---------- */

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function demoOrderBook(t: Ticker): OrderBook {
  const rnd = rng(hash(t.id + ':book'));
  const mid = t.price;
  const baseDepth = Math.max(5_000, t.vol24 * 0.00018);
  const spread = mid * 0.0004;
  const levels = 90;
  const stepPct = 0.0012;

  const bidWalls = new Set([6, 17, 34, 58]);
  const askWalls = new Set([5, 15, 29, 52]);

  const rawBids: [number, number][] = [];
  const rawAsks: [number, number][] = [];

  for (let i = 1; i <= levels; i++) {
    const bp = mid - spread / 2 - mid * stepPct * i;
    const ap = mid + spread / 2 + mid * stepPct * i;
    const bMult = bidWalls.has(i) ? 4.5 + rnd() * 5.5 : 0.45 + rnd() * 1.1;
    const aMult = askWalls.has(i) ? 4.5 + rnd() * 5.5 : 0.45 + rnd() * 1.1;
    const bUsd = baseDepth * bMult;
    const aUsd = baseDepth * aMult;
    if (bp > 0) rawBids.push([bp, bUsd / bp]);
    rawAsks.push([ap, aUsd / ap]);
  }
  return buildBook(rawBids, rawAsks);
}
