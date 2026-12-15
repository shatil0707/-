import type { ExId, Market, TF, Ticker } from '../types';
import { EX_BY_ID } from './exchanges';
import { proxyFetchJson } from './proxyClient';

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** объём в $ */
  q: number;
}

export type ChartTF = '1m' | '5m' | '15m' | '1h';
export const CHART_TFS: { id: ChartTF; label: string }[] = [
  { id: '1m', label: '1м' },
  { id: '5m', label: '5м' },
  { id: '15m', label: '15м' },
  { id: '1h', label: '1ч' },
];

const num = (v: unknown) => (typeof v === 'number' ? v : parseFloat(String(v)));

async function getJson(url: string, init?: RequestInit, signal?: AbortSignal): Promise<any> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const to = setTimeout(() => ctrl.abort(), 9000);
  try {
    return await proxyFetchJson(url, ctrl.signal, init);
  } finally {
    clearTimeout(to);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

const MIN: Record<ChartTF, number> = { '1m': 1, '5m': 5, '15m': 15, '1h': 60 };

type KFn = (market: Market, symbol: string, tf: ChartTF, limit: number, base: string, signal?: AbortSignal) => Promise<Candle[]>;

const binanceK =
  (spot: string, perp: string): KFn =>
  async (market, symbol, tf, limit, _b, signal) => {
    const root = market === 'PERP' ? perp : spot;
    const j = await getJson(`${root}/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`, undefined, signal);
    return (j as any[][]).map((r) => ({ t: +r[0], o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), q: num(r[7]) }));
  };

const okxLike =
  (root: string): KFn =>
  async (_m, symbol, tf, limit, _b, signal) => {
    const bar = tf === '1h' ? '1H' : tf;
    const j = await getJson(`${root}?instId=${symbol}&bar=${bar}&limit=${Math.min(limit, 300)}`, undefined, signal);
    return (j.data as any[][])
      .map((r) => ({ t: +r[0], o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), q: num(r[7] ?? num(r[5]) * num(r[4])) }))
      .reverse();
  };

const KFNS: Partial<Record<ExId, KFn>> = {
  binance: binanceK('https://api.binance.com/api/v3', 'https://fapi.binance.com/fapi/v1'),
  aster: binanceK('https://api.binance.com/api/v3', 'https://fapi.asterdex.com/fapi/v1'),
  bitrue: binanceK('https://openapi.bitrue.com/api/v1', 'https://openapi.bitrue.com/api/v1'),
  okx: okxLike('https://www.okx.com/api/v5/market/candles'),
  blofin: okxLike('https://openapi.blofin.com/api/v1/market/candles'),
  bingx: async (market, symbol, tf, limit, _b, signal) => {
    if (market === 'PERP') {
      const j = await getJson(
        `https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=${encodeURIComponent(symbol)}&interval=${tf}&limit=${Math.min(limit, 500)}`,
        undefined,
        signal,
      );
      return ((j.data ?? []) as any[])
        .map((r) => ({ t: +r.time, o: num(r.open), h: num(r.high), l: num(r.low), c: num(r.close), q: num(r.volume) * num(r.close) }))
        .sort((a, b) => a.t - b.t);
    }
    const j = await getJson(
      `https://open-api.bingx.com/openApi/spot/v1/market/kline?symbol=${encodeURIComponent(symbol)}&interval=${tf}&limit=${Math.min(limit, 500)}`,
      undefined,
      signal,
    );
    return ((j.data ?? []) as any[][]).map((r) => ({
      t: +r[0],
      o: num(r[1]),
      h: num(r[2]),
      l: num(r[3]),
      c: num(r[4]),
      q: num(r[7] ?? num(r[5]) * num(r[4])),
    }));
  },
  bybit: async (market, symbol, tf, limit, _b, signal) => {
    const iv = tf === '1h' ? '60' : String(MIN[tf]);
    const j = await getJson(
      `https://api.bybit.com/v5/market/kline?category=${market === 'PERP' ? 'linear' : 'spot'}&symbol=${symbol}&interval=${iv}&limit=${limit}`,
      undefined,
      signal,
    );
    return (j.result.list as any[][])
      .map((r) => ({ t: +r[0], o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), q: num(r[6]) }))
      .reverse();
  },
  gate: async (market, symbol, tf, limit, _b, signal) => {
    if (market === 'PERP') {
      const j = await getJson(`https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${symbol}&interval=${tf}&limit=${limit}`, undefined, signal);
      return (j as any[]).map((r) => ({ t: r.t * 1000, o: num(r.o), h: num(r.h), l: num(r.l), c: num(r.c), q: num(r.sum) }));
    }
    const j = await getJson(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${symbol}&interval=${tf}&limit=${limit}`, undefined, signal);
    return (j as any[][]).map((r) => ({ t: +r[0] * 1000, q: num(r[1]), c: num(r[2]), h: num(r[3]), l: num(r[4]), o: num(r[5]) }));
  },
  bitget: async (market, symbol, tf, limit, _b, signal) => {
    if (market === 'PERP') {
      const g = tf === '1h' ? '1H' : tf;
      const j = await getJson(
        `https://api.bitget.com/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${g}&limit=${limit}`,
        undefined,
        signal,
      );
      return (j.data as any[][]).map((r) => ({ t: +r[0], o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), q: num(r[6]) }));
    }
    const g = tf === '1h' ? '1h' : tf.replace('m', 'min');
    const j = await getJson(`https://api.bitget.com/api/v2/spot/market/candles?symbol=${symbol}&granularity=${g}&limit=${limit}`, undefined, signal);
    return (j.data as any[][]).map((r) => ({ t: +r[0], o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), q: num(r[6]) }));
  },
  kraken: async (_m, symbol, tf, _limit, _b, signal) => {
    const j = await getJson(`https://api.kraken.com/0/public/OHLC?pair=${symbol}&interval=${MIN[tf]}`, undefined, signal);
    const key = Object.keys(j.result).find((k) => k !== 'last')!;
    return (j.result[key] as any[][]).map((r) => ({
      t: +r[0] * 1000,
      o: num(r[1]),
      h: num(r[2]),
      l: num(r[3]),
      c: num(r[4]),
      q: num(r[6]) * num(r[5]),
    }));
  },
  cryptocom: async (_m, symbol, tf, limit, _b, signal) => {
    const j = await getJson(`https://api.crypto.com/exchange/v1/public/get-candlestick?instrument_name=${symbol}&timeframe=${tf}&count=${limit}`, undefined, signal);
    return (j.result.data as any[]).map((r) => ({ t: +r.t, o: num(r.o), h: num(r.h), l: num(r.l), c: num(r.c), q: num(r.v) * num(r.c) }));
  },
  hyperliquid: async (_m, symbol, tf, limit, _b, signal) => {
    const end = Date.now();
    const start = end - limit * MIN[tf] * 60_000;
    const j = await getJson(
      'https://api.hyperliquid.xyz/info',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'candleSnapshot', req: { coin: symbol, interval: tf, startTime: start, endTime: end } }),
      },
      signal,
    );
    return (j as any[]).map((r) => ({ t: r.t, o: num(r.o), h: num(r.h), l: num(r.l), c: num(r.c), q: num(r.v) * num(r.c) }));
  },
  dydx: async (_m, symbol, tf, limit, _b, signal) => {
    const res = { '1m': '1MIN', '5m': '5MINS', '15m': '15MINS', '1h': '1HOUR' }[tf];
    const j = await getJson(`https://indexer.dydx.trade/v4/candles/perpetualMarkets/${symbol}?resolution=${res}&limit=${Math.min(limit, 1000)}`, undefined, signal);
    return (j.candles as any[])
      .map((r) => ({ t: Date.parse(r.startedAt), o: num(r.open), h: num(r.high), l: num(r.low), c: num(r.close), q: num(r.usdVolume) }))
      .reverse();
  },
};

/** Запасные источники свечей по (base + USDT) */
const FALLBACKS: { ex: ExId; sym: (base: string, m: Market) => string }[] = [
  { ex: 'binance', sym: (b) => `${b}USDT` },
  { ex: 'okx', sym: (b, m) => (m === 'PERP' ? `${b}-USDT-SWAP` : `${b}-USDT`) },
  { ex: 'gate', sym: (b) => `${b}_USDT` },
  { ex: 'bitget', sym: (b) => `${b}USDT` },
  { ex: 'bybit', sym: (b) => `${b}USDT` },
];

function clean(c: Candle[]): Candle[] {
  return c
    .filter((x) => isFinite(x.o) && isFinite(x.h) && isFinite(x.l) && isFinite(x.c) && x.c > 0)
    .map((x) => ({ ...x, q: isFinite(x.q) ? x.q : 0 }))
    .sort((a, b) => a.t - b.t);
}

export interface CandleResult {
  candles: Candle[];
  source: string;
  fallback: boolean;
}

export async function loadCandles(t: Ticker, tf: ChartTF, limit: number, signal?: AbortSignal): Promise<CandleResult> {
  if (t.demo) return { candles: demoCandles(t, tf, limit), source: 'Демо-данные', fallback: false };

  const sanity = (c: Candle[]) => {
    if (c.length < 5) return false;
    const last = c[c.length - 1].c;
    return Math.abs(last / t.price - 1) < 0.3;
  };

  const own = KFNS[t.ex];
  if (own) {
    try {
      const c = clean(await own(t.market, t.symbol, tf, limit, t.base, signal));
      if (sanity(c)) return { candles: c, source: `${EX_BY_ID[t.ex].name} · REST`, fallback: false };
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  for (const fb of FALLBACKS) {
    if (fb.ex === t.ex) continue;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const fn = KFNS[fb.ex];
    if (!fn) continue;
    try {
      const c = clean(await fn(t.market, fb.sym(t.base, t.market), tf, limit, t.base, signal));
      if (sanity(c)) return { candles: c, source: `${EX_BY_ID[fb.ex].name} · REST (${EX_BY_ID[t.ex].name} закрыт по CORS)`, fallback: true };
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  throw new Error('Свечи недоступны');
}

/* ---------- метрики по таймфреймам из 1м-свечей ---------- */

export interface TfRow {
  tf: TF;
  chg: number | null;
  vol: number | null;
  surge: number | null;
  range: number | null;
}

export function metricsFromCandles(t: Ticker, c1m: Candle[]): TfRow[] {
  const rows: TfRow[] = [];
  const minutes: Record<TF, number> = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '24h': 1440 };
  (Object.keys(minutes) as TF[]).forEach((tf) => {
    if (tf === '24h') {
      rows.push({
        tf,
        chg: t.chg24,
        vol: t.vol24,
        surge: null,
        range: t.high && t.low ? ((t.high - t.low) / t.low) * 100 : null,
      });
      return;
    }
    const n = minutes[tf];
    if (c1m.length < n) {
      rows.push({ tf, chg: null, vol: null, surge: null, range: null });
      return;
    }
    const slice = c1m.slice(-n);
    const open = slice[0].o;
    const close = slice[slice.length - 1].c;
    const vol = slice.reduce((s, x) => s + x.q, 0);
    const hi = Math.max(...slice.map((x) => x.h));
    const lo = Math.min(...slice.map((x) => x.l));
    const expected = (t.vol24 * n) / 1440;
    rows.push({
      tf,
      chg: open > 0 ? (close / open - 1) * 100 : null,
      vol,
      surge: expected > 0 ? vol / expected : null,
      range: lo > 0 ? ((hi - lo) / lo) * 100 : null,
    });
  });
  return rows;
}

/* ---------- демо-свечи ---------- */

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

export function demoCandles(t: Ticker, tf: ChartTF, limit: number): Candle[] {
  const step = MIN[tf] * 60_000;
  const now = Math.floor(Date.now() / step) * step;
  const rnd = rng(hash(t.id + tf));
  const vola = Math.max(0.0008, Math.abs(t.chg24) / 100 / 12) * Math.sqrt(MIN[tf]);
  const closes: number[] = [t.price];
  for (let i = 1; i < limit; i++) {
    const prev = closes[i - 1];
    closes.push(prev / (1 + (rnd() - 0.5) * 2 * vola));
  }
  closes.reverse();
  const out: Candle[] = [];
  const avgQ = (t.vol24 / 1440) * MIN[tf];
  for (let i = 0; i < limit; i++) {
    const o = i === 0 ? closes[0] : closes[i - 1];
    const c = closes[i];
    const h = Math.max(o, c) * (1 + rnd() * vola * 0.6);
    const l = Math.min(o, c) * (1 - rnd() * vola * 0.6);
    out.push({ t: now - (limit - 1 - i) * step, o, h, l, c, q: avgQ * (0.3 + rnd() * 1.6) });
  }
  return out;
}
