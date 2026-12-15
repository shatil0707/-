import type { ExId, Market, Ticker } from '../types';
import { isProxyOnline, proxyFetchJson } from './proxyClient';

export interface ExchangeMeta {
  id: ExId;
  name: string;
  color: string;
  /** префикс символа TradingView */
  tv: string;
}

/**
 * Список бирж. Удалены биржи, к которым нет соединения (MEXC, HTX, Poloniex, Binance US).
 * Добавлена BingX.
 */
export const EXCHANGES: ExchangeMeta[] = [
  { id: 'binance', name: 'Binance', color: '#f0b90b', tv: 'BINANCE' },
  { id: 'bybit', name: 'Bybit', color: '#f7a600', tv: 'BYBIT' },
  { id: 'okx', name: 'OKX', color: '#ffffff', tv: 'OKX' },
  { id: 'gate', name: 'Gate', color: '#3b82f6', tv: 'GATEIO' },
  { id: 'bitget', name: 'Bitget', color: '#22d3ee', tv: 'BITGET' },
  { id: 'kraken', name: 'Kraken', color: '#8b5cf6', tv: 'KRAKEN' },
  { id: 'cryptocom', name: 'Crypto.com', color: '#38bdf8', tv: 'CRYPTO' },
  { id: 'bitrue', name: 'Bitrue', color: '#34d399', tv: 'BITRUE' },
  { id: 'hyperliquid', name: 'Hyperliquid', color: '#2dd4bf', tv: 'HYPERLIQUID' },
  { id: 'dydx', name: 'dYdX', color: '#818cf8', tv: 'DYDX' },
  { id: 'aster', name: 'Aster', color: '#fb923c', tv: 'ASTER' },
  { id: 'blofin', name: 'BloFin', color: '#f472b6', tv: 'BLOFIN' },
  { id: 'bingx', name: 'BingX', color: '#5b8cff', tv: 'BINGX' },
];

export const EX_BY_ID = Object.fromEntries(EXCHANGES.map((e) => [e.id, e])) as Record<ExId, ExchangeMeta>;

export interface FetchCtx {
  signal: AbortSignal;
  /** популярные базовые активы, уже загруженные с других бирж */
  hintBases: (market: Market) => string[];
}

export interface SourceDef {
  key: string;
  ex: ExId;
  market: Market;
  fetch: (ctx: FetchCtx) => Promise<Ticker[]>;
}

/* ------------------------------ helpers ------------------------------ */

async function getJson(url: string, signal: AbortSignal, init?: RequestInit): Promise<any> {
  return proxyFetchJson(url, signal, init);
}

const num = (v: unknown): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return parseFloat(v);
  return NaN;
};

const STABLE = new Set(['USDT', 'USDC', 'USD', 'FDUSD', 'BUSD', 'DAI', 'TUSD', 'USDE', 'USDP', 'EUR', 'EURT']);
const QUOTES = ['USDT', 'USDC', 'USD'];

function splitQuote(sym: string): [string, string] | null {
  for (const q of QUOTES) {
    if (sym.length > q.length && sym.endsWith(q)) return [sym.slice(0, -q.length), q];
  }
  return null;
}

const LEVERAGED = /(\d[LS]$|BULL$|BEAR$)/;

interface MkExtra {
  high?: number;
  low?: number;
  funding?: number;
  fundingIntervalH?: number;
  updatedAt?: number;
}

function mk(
  ex: ExId,
  market: Market,
  symbol: string,
  base: string,
  quote: string,
  price: number,
  chg: number,
  vol: number,
  extra: MkExtra = {},
): Ticker | null {
  if (!base || !isFinite(price) || price <= 0) return null;
  if (!isFinite(vol) || vol < 0) return null;
  if (STABLE.has(base) || LEVERAGED.test(base)) return null;
  // фильтр аномальных выбросов (bad ticks)
  if (isFinite(chg) && Math.abs(chg) > 10_000) return null;
  if (extra.high && extra.low && isFinite(extra.high) && isFinite(extra.low) && extra.low > 0 && extra.high >= extra.low) {
    if (price > extra.high * 1.5 || price < extra.low * 0.5) return null;
  }
  const t: Ticker = {
    id: `${ex}:${market}:${symbol}`,
    ex,
    market,
    symbol,
    base,
    quote,
    price,
    chg24: isFinite(chg) ? chg : 0,
    vol24: vol,
    updatedAt: extra.updatedAt ?? Date.now(),
  };
  if (extra.high && isFinite(extra.high)) t.high = extra.high;
  if (extra.low && isFinite(extra.low)) t.low = extra.low;
  if (extra.funding !== undefined && isFinite(extra.funding)) t.funding = extra.funding;
  if (extra.fundingIntervalH && isFinite(extra.fundingIntervalH) && extra.fundingIntervalH > 0) {
    t.fundingIntervalH = extra.fundingIntervalH;
  }
  return t;
}

function compact(arr: (Ticker | null)[]): Ticker[] {
  return arr.filter((x): x is Ticker => !!x);
}

/* ---------- кэши интервалов и ставок фандинга (нормализация к 8ч) ---------- */

const SPEC_TTL = 60 * 60_000;
const FUND_TTL = 2 * 60_000;

interface TtlMap<V> {
  ts: number;
  map: Map<string, V>;
  loading: boolean;
}

const mkTtlMap = <V>(): TtlMap<V> => ({ ts: 0, map: new Map<string, V>(), loading: false });

const binanceFundIv = mkTtlMap<number>();
const bybitFundIv = mkTtlMap<number>();
const bitgetFundIv = mkTtlMap<number>();
const gateFundIv = mkTtlMap<number>();
const okxFundingCache = mkTtlMap<{ rate: number; intervalH: number }>();
const blofinFundingCache = mkTtlMap<{ rate: number; intervalH: number }>();

function normFunding(rawPct: number, intervalH?: number): { funding: number; fundingIntervalH: number } {
  const iv = intervalH && isFinite(intervalH) && intervalH > 0 ? intervalH : 8;
  return { funding: rawPct * (8 / iv), fundingIntervalH: iv };
}

function refreshIntervalMap(
  cache: TtlMap<number>,
  loader: (signal: AbortSignal) => Promise<Map<string, number>>,
) {
  const now = Date.now();
  if (cache.loading || (cache.ts > 0 && now - cache.ts < SPEC_TTL)) return;
  cache.loading = true;
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 8000);
  loader(ctrl.signal)
    .then((m) => {
      if (m.size > 0) {
        cache.map = m;
        cache.ts = Date.now();
      }
    })
    .catch(() => {
      // ставим короткий cooldown чтобы не спамить при ошибке
      cache.ts = Date.now() - SPEC_TTL + 5 * 60_000;
    })
    .finally(() => {
      clearTimeout(to);
      cache.loading = false;
    });
}

function ensureBinanceFundingIntervals() {
  refreshIntervalMap(binanceFundIv, async (sig) => {
    const j = await getJson('https://fapi.binance.com/fapi/v1/fundingInfo', sig);
    const m = new Map<string, number>();
    if (Array.isArray(j)) {
      for (const r of j) {
        const iv = num(r?.fundingIntervalHours);
        if (r?.symbol && isFinite(iv) && iv > 0) m.set(r.symbol, iv);
      }
    }
    return m;
  });
}

function ensureBybitFundingIntervals() {
  refreshIntervalMap(bybitFundIv, async (sig) => {
    const j = await getJson('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000', sig);
    const m = new Map<string, number>();
    for (const r of (j?.result?.list ?? []) as any[]) {
      const mins = num(r?.fundingInterval);
      if (r?.symbol && isFinite(mins) && mins > 0) m.set(r.symbol, mins / 60);
    }
    return m;
  });
}

function ensureBitgetFundingIntervals() {
  refreshIntervalMap(bitgetFundIv, async (sig) => {
    const j = await getJson('https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES', sig);
    const m = new Map<string, number>();
    for (const r of (j?.data ?? []) as any[]) {
      const hrs = num(r?.fundInterval);
      if (r?.symbol && isFinite(hrs) && hrs > 0) m.set(r.symbol, hrs);
    }
    return m;
  });
}

function ensureGateFundingIntervals() {
  refreshIntervalMap(gateFundIv, async (sig) => {
    const j = await getJson('https://api.gateio.ws/api/v4/futures/usdt/contracts', sig);
    const m = new Map<string, number>();
    for (const r of (Array.isArray(j) ? j : []) as any[]) {
      const secs = num(r?.funding_interval);
      if (r?.name && isFinite(secs) && secs > 0) m.set(r.name, secs / 3600);
    }
    return m;
  });
}

async function fetchPerSymbolFundingBatch(
  cache: TtlMap<{ rate: number; intervalH: number }>,
  ids: string[],
  fetchOne: (id: string, signal: AbortSignal) => Promise<{ rate: number; intervalH: number } | null>,
) {
  const now = Date.now();
  if (cache.loading || (cache.ts > 0 && now - cache.ts < FUND_TTL)) return;
  const top = ids.slice(0, 40);
  if (top.length === 0) return;
  cache.loading = true;
  try {
    const batchSize = 8;
    for (let i = 0; i < top.length; i += batchSize) {
      const slice = top.slice(i, i + batchSize);
      await Promise.allSettled(
        slice.map(async (instId) => {
          const ctrl = new AbortController();
          const to = setTimeout(() => ctrl.abort(), 5000);
          try {
            const res = await fetchOne(instId, ctrl.signal);
            if (res && isFinite(res.rate)) cache.map.set(instId, res);
          } finally {
            clearTimeout(to);
          }
        }),
      );
    }
    cache.ts = Date.now();
  } finally {
    cache.loading = false;
  }
}

/* ------------------------------ Binance-like ------------------------------ */

async function binanceLike(
  ex: ExId,
  market: Market,
  url: string,
  ctx: FetchCtx,
  fundingUrl?: string,
  intervalMap?: Map<string, number>,
): Promise<Ticker[]> {
  if (ex === 'binance' && market === 'PERP') ensureBinanceFundingIntervals();
  const [data, fund] = await Promise.all([
    getJson(url, ctx.signal),
    fundingUrl ? getJson(fundingUrl, ctx.signal).catch(() => null) : Promise.resolve(null),
  ]);
  const fm = new Map<string, number>();
  if (Array.isArray(fund)) for (const f of fund) fm.set(f.symbol, num(f.lastFundingRate) * 100);
  const now = Date.now();
  const out: (Ticker | null)[] = [];
  for (const d of data as any[]) {
    const sq = splitQuote(d.symbol);
    if (!sq || d.symbol.includes('_')) continue;
    const rawF = fm.get(d.symbol);
    const nf = rawF !== undefined && isFinite(rawF) ? normFunding(rawF, intervalMap?.get(d.symbol)) : undefined;
    out.push(
      mk(ex, market, d.symbol, sq[0], sq[1], num(d.lastPrice), num(d.priceChangePercent), num(d.quoteVolume), {
        high: num(d.highPrice),
        low: num(d.lowPrice),
        funding: nf?.funding,
        fundingIntervalH: nf?.fundingIntervalH,
        updatedAt: now,
      }),
    );
  }
  return compact(out);
}

/* ------------------------------ BingX ------------------------------ */

const sharedDecoder = new TextDecoder();

async function gunzip(buf: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buf);
  // проверяем gzip magic bytes (0x1f 0x8b), иначе декодируем напрямую
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return sharedDecoder.decode(bytes);
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const writeP = writer.write(bytes).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writeP;
  if (chunks.length === 1) return sharedDecoder.decode(chunks[0]);
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return sharedDecoder.decode(merged);
}

const bingxRestBlocked: Record<Market, number> = { SPOT: 0, PERP: 0 };
const BINGX_CORS_COOLDOWN_MS = 10 * 60_000;

export function resetExchangeBreakers(): void {
  bingxRestBlocked.SPOT = 0;
  bingxRestBlocked.PERP = 0;
}

const BINGX_FALLBACK_BASES = [
  'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'ADA', 'AVAX', 'LINK', 'TON', 'DOT', 'TRX', 'LTC', 'BCH', 'NEAR',
  'SUI', 'APT', 'ARB', 'OP', 'INJ', 'PEPE', 'SHIB', 'WIF', 'BONK', 'FIL', 'ATOM', 'UNI', 'AAVE', 'ETC', 'XLM',
  'HBAR', 'ICP', 'TIA', 'SEI', 'RUNE', 'FET', 'RENDER', 'IMX', 'STX', 'ALGO', 'ENA', 'JUP', 'PYTH', 'ONDO',
  'WLD', 'ORDI', 'TAO', 'HYPE', 'TRUMP', 'PENGU', 'FARTCOIN', 'VIRTUAL', 'AI16Z', 'ZEC', 'XMR', 'DASH', 'MKR',
  'CRV', 'LDO', 'GMX', 'DYDX', 'SAND', 'MANA', 'AXS', 'GALA', 'APE', 'FTM', 'S', 'POPCAT', 'MOODENG', 'NOT',
  'PNUT', 'ACT', 'GOAT', 'KAITO', 'PUMP', 'ASTER', 'UMA', 'ENS', 'COMP', 'SNX', 'EIGEN', 'ZRO', 'STRK', 'BLUR',
];

function makeBingxFeed(url: string, market: Market) {
  let ws: WebSocket | null = null;
  let openP: Promise<void> | null = null;
  let nextReconnectAt = 0;
  let backoffMs = 1500;
  let lastMsgAt = 0;
  let batchTimer: ReturnType<typeof setTimeout> | null = null;
  const data = new Map<string, any>();
  const subbed = new Set<string>();
  const queue: string[] = [];

  function flushQueue() {
    if (batchTimer) return;
    const step = () => {
      batchTimer = null;
      const w = ws;
      if (!w || w.readyState !== WebSocket.OPEN || queue.length === 0) return;
      const chunk = queue.splice(0, 20);
      for (const s of chunk) {
        try {
          w.send(JSON.stringify({ id: s, reqType: 'sub', dataType: `${s}@ticker` }));
        } catch {
          break;
        }
      }
      if (queue.length > 0) batchTimer = setTimeout(step, 80);
    };
    step();
  }

  function open(): Promise<void> {
    if (openP) return openP;
    if (Date.now() < nextReconnectAt) {
      return Promise.reject(new Error('WS cooldown'));
    }
    openP = new Promise<void>((resolve, reject) => {
      let w: WebSocket;
      try {
        w = new WebSocket(url);
      } catch (e) {
        nextReconnectAt = Date.now() + backoffMs;
        backoffMs = Math.min(30_000, backoffMs * 2);
        reject(e);
        return;
      }
      w.binaryType = 'arraybuffer';
      ws = w;
      const to = setTimeout(() => {
        reject(new Error('WS timeout'));
        try {
          w.close();
        } catch {
          /* noop */
        }
      }, 8000);
      w.onopen = () => {
        clearTimeout(to);
        backoffMs = 1500;
        lastMsgAt = Date.now();
        resolve();
      };
      w.onerror = () => {
        clearTimeout(to);
        reject(new Error('WS error'));
      };
      w.onclose = () => {
        ws = null;
        openP = null;
        subbed.clear();
        queue.length = 0;
        if (batchTimer) {
          clearTimeout(batchTimer);
          batchTimer = null;
        }
        nextReconnectAt = Date.now() + backoffMs;
        backoffMs = Math.min(30_000, backoffMs * 2);
      };
      w.onmessage = async (ev) => {
        lastMsgAt = Date.now();
        try {
          const txt = typeof ev.data === 'string' ? ev.data : await gunzip(ev.data as ArrayBuffer);
          if (txt === 'Ping') {
            w.send('Pong');
            return;
          }
          const m = JSON.parse(txt);
          if (m?.data?.e === '24hTicker' && m.data.s) data.set(m.data.s, { ...m.data, _t: lastMsgAt });
        } catch {
          /* ignore */
        }
      };
    });
    openP.catch(() => {
      openP = null;
    });
    return openP;
  }

  return async function sync(bases: string[]): Promise<Ticker[]> {
    // перезапускаем зависший сокет если давно не было сообщений
    if (ws && lastMsgAt > 0 && Date.now() - lastMsgAt > 45_000) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      ws = null;
      openP = null;
    }
    await open();
    const w = ws;
    if (!w || w.readyState !== WebSocket.OPEN) throw new Error('WS closed');
    let added = 0;
    for (const b of bases) {
      const s = `${b}-USDT`;
      if (subbed.has(s)) continue;
      subbed.add(s);
      queue.push(s);
      added++;
    }
    if (added > 0) flushQueue();
    if (data.size === 0) {
      await new Promise((r) => setTimeout(r, 1500));
    }
    const out: (Ticker | null)[] = [];
    const now = Date.now();
    for (const [s, d] of data) {
      if (now - d._t > 5 * 60_000) continue;
      const price = num(d.c);
      const openPx = num(d.o);
      const chg = openPx > 0 ? (price / openPx - 1) * 100 : num(d.P);
      const nativeBase = s.split('-')[0];
      out.push(
        mk('bingx', market, s, nativeBase, 'USDT', price, chg, num(d.q), {
          high: num(d.h),
          low: num(d.l),
          updatedAt: d._t,
        }),
      );
    }
    const res = compact(out);
    if (res.length === 0) throw new Error('нет данных WebSocket');
    return res;
  };
}

const bingxSwapFeed = makeBingxFeed('wss://open-api-swap.bingx.com/swap-market', 'PERP');
const bingxSpotFeed = makeBingxFeed('wss://open-api-ws.bingx.com/market', 'SPOT');

async function bingxFetch(market: Market, ctx: FetchCtx): Promise<Ticker[]> {
  // 1) REST через прокси или напрямую (при CORS включаем circuit-breaker на 10 мин)
  const tryRest = isProxyOnline() || Date.now() >= bingxRestBlocked[market];
  if (tryRest) {
    try {
      if (market === 'PERP') {
        const [j, fund] = await Promise.all([
          getJson('https://open-api.bingx.com/openApi/swap/v2/quote/ticker', ctx.signal),
          getJson('https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex', ctx.signal).catch(() => null),
        ]);
        const fm = new Map<string, number>();
        if (Array.isArray(fund?.data)) {
          for (const f of fund.data) {
            if (f?.symbol) fm.set(f.symbol, num(f.lastFundingRate) * 100);
          }
        }
        const now = Date.now();
        const out = (j.data as any[]).map((d) => {
          const [b] = String(d.symbol).split('-');
          if (!String(d.symbol).endsWith('-USDT')) return null;
          const rawF = fm.get(d.symbol);
          return mk('bingx', market, d.symbol, b, 'USDT', num(d.lastPrice), num(d.priceChangePercent), num(d.quoteVolume), {
            high: num(d.highPrice),
            low: num(d.lowPrice),
            funding: rawF !== undefined && isFinite(rawF) ? rawF : undefined,
            fundingIntervalH: rawF !== undefined && isFinite(rawF) ? 8 : undefined,
            updatedAt: now,
          });
        });
        const res = compact(out);
        if (res.length) return res;
      } else {
        const j = await getJson(`https://open-api.bingx.com/openApi/spot/v1/ticker/24hr?timestamp=${Date.now()}`, ctx.signal);
        const now = Date.now();
        const out = (j.data as any[]).map((d) => {
          if (!String(d.symbol).endsWith('-USDT')) return null;
          const [b] = String(d.symbol).split('-');
          return mk('bingx', market, d.symbol, b, 'USDT', num(d.lastPrice), num(String(d.priceChangePercent).replace('%', '')), num(d.quoteVolume), {
            high: num(d.highPrice),
            low: num(d.lowPrice),
            updatedAt: now,
          });
        });
        const res = compact(out);
        if (res.length) return res;
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError' && ctx.signal.aborted) throw e;
      if (!isProxyOnline() && e instanceof TypeError) {
        bingxRestBlocked[market] = Date.now() + BINGX_CORS_COOLDOWN_MS;
      }
    }
  }
  // 2) WebSocket (CORS не применяется) — подписываемся батчами на популярные тикеры
  const hints = ctx.hintBases(market);
  const bases = Array.from(new Set([...hints, ...BINGX_FALLBACK_BASES])).slice(0, 220);
  const feed = market === 'PERP' ? bingxSwapFeed : bingxSpotFeed;
  return feed(bases);
}

/* ------------------------------ sources ------------------------------ */

const mkSource = (ex: ExId, market: Market, fetcher: (ctx: FetchCtx) => Promise<Ticker[]>): SourceDef => ({
  key: `${ex}:${market}`,
  ex,
  market,
  fetch: fetcher,
});

export const SOURCES: SourceDef[] = [
  mkSource('binance', 'SPOT', (c) => binanceLike('binance', 'SPOT', 'https://api.binance.com/api/v3/ticker/24hr', c)),
  mkSource('binance', 'PERP', (c) =>
    binanceLike(
      'binance',
      'PERP',
      'https://fapi.binance.com/fapi/v1/ticker/24hr',
      c,
      'https://fapi.binance.com/fapi/v1/premiumIndex',
      binanceFundIv.map,
    ),
  ),

  mkSource('bybit', 'SPOT', async (c) => {
    const j = await getJson('https://api.bybit.com/v5/market/tickers?category=spot', c.signal);
    return compact(
      (j.result.list as any[]).map((d) => {
        const sq = splitQuote(d.symbol);
        if (!sq) return null;
        return mk('bybit', 'SPOT', d.symbol, sq[0], sq[1], num(d.lastPrice), num(d.price24hPcnt) * 100, num(d.turnover24h), {
          high: num(d.highPrice24h),
          low: num(d.lowPrice24h),
        });
      }),
    );
  }),
  mkSource('bybit', 'PERP', async (c) => {
    ensureBybitFundingIntervals();
    const j = await getJson('https://api.bybit.com/v5/market/tickers?category=linear', c.signal);
    const now = Date.now();
    return compact(
      (j.result.list as any[]).map((d) => {
        if (d.symbol.includes('-')) return null;
        const sq = splitQuote(d.symbol);
        if (!sq) return null;
        const rawF = num(d.fundingRate) * 100;
        const nf = isFinite(rawF) ? normFunding(rawF, bybitFundIv.map.get(d.symbol)) : undefined;
        return mk('bybit', 'PERP', d.symbol, sq[0], sq[1], num(d.lastPrice), num(d.price24hPcnt) * 100, num(d.turnover24h), {
          high: num(d.highPrice24h),
          low: num(d.lowPrice24h),
          funding: nf?.funding,
          fundingIntervalH: nf?.fundingIntervalH,
          updatedAt: now,
        });
      }),
    );
  }),

  mkSource('okx', 'SPOT', async (c) => {
    const j = await getJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT', c.signal);
    return compact(
      (j.data as any[]).map((d) => {
        const [b, q] = String(d.instId).split('-');
        if (!QUOTES.includes(q)) return null;
        const last = num(d.last);
        const open = num(d.open24h);
        return mk('okx', 'SPOT', d.instId, b, q, last, open > 0 ? (last / open - 1) * 100 : 0, num(d.volCcy24h), {
          high: num(d.high24h),
          low: num(d.low24h),
        });
      }),
    );
  }),
  mkSource('okx', 'PERP', async (c) => {
    const j = await getJson('https://www.okx.com/api/v5/market/tickers?instType=SWAP', c.signal);
    const now = Date.now();
    const list = compact(
      (j.data as any[]).map((d) => {
        const [b, q, kind] = String(d.instId).split('-');
        if (kind !== 'SWAP' || !['USDT', 'USDC'].includes(q)) return null;
        const last = num(d.last);
        const open = num(d.open24h);
        const cached = okxFundingCache.map.get(d.instId);
        const nf = cached ? normFunding(cached.rate, cached.intervalH) : undefined;
        return mk('okx', 'PERP', d.instId, b, q, last, open > 0 ? (last / open - 1) * 100 : 0, num(d.volCcy24h) * last, {
          high: num(d.high24h),
          low: num(d.low24h),
          funding: nf?.funding,
          fundingIntervalH: nf?.fundingIntervalH,
          updatedAt: now,
        });
      }),
    );
    // фоново обновляем фандинг топ-40 ликвидных OKX SWAP (не блокирует основной ответ)
    const topIds = [...list].sort((a, b) => b.vol24 - a.vol24).map((x) => x.symbol);
    void fetchPerSymbolFundingBatch(okxFundingCache, topIds, async (instId, sig) => {
      const fr = await getJson(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(instId)}`, sig);
      const r = fr?.data?.[0];
      if (!r) return null;
      const rate = num(r.fundingRate) * 100;
      const ft = num(r.fundingTime);
      const nft = num(r.nextFundingTime);
      const ivH = isFinite(ft) && isFinite(nft) && nft > ft ? Math.max(1, Math.round((nft - ft) / 3600_000)) : 8;
      return { rate, intervalH: ivH };
    });
    return list;
  }),

  mkSource('gate', 'SPOT', async (c) => {
    const j = await getJson('https://api.gateio.ws/api/v4/spot/tickers', c.signal);
    return compact(
      (j as any[]).map((d) => {
        const [b, q] = String(d.currency_pair).split('_');
        if (!QUOTES.includes(q)) return null;
        return mk('gate', 'SPOT', d.currency_pair, b, q, num(d.last), num(d.change_percentage), num(d.quote_volume), {
          high: num(d.high_24h),
          low: num(d.low_24h),
        });
      }),
    );
  }),
  mkSource('gate', 'PERP', async (c) => {
    ensureGateFundingIntervals();
    const j = await getJson('https://api.gateio.ws/api/v4/futures/usdt/tickers', c.signal);
    const now = Date.now();
    return compact(
      (j as any[]).map((d) => {
        const [b, q] = String(d.contract).split('_');
        if (!q || q !== 'USDT') return null;
        const rawF = num(d.funding_rate) * 100;
        const nf = isFinite(rawF) ? normFunding(rawF, gateFundIv.map.get(d.contract)) : undefined;
        return mk('gate', 'PERP', d.contract, b, q, num(d.last), num(d.change_percentage), num(d.volume_24h_quote), {
          high: num(d.high_24h),
          low: num(d.low_24h),
          funding: nf?.funding,
          fundingIntervalH: nf?.fundingIntervalH,
          updatedAt: now,
        });
      }),
    );
  }),

  mkSource('bitget', 'SPOT', async (c) => {
    const j = await getJson('https://api.bitget.com/api/v2/spot/market/tickers', c.signal);
    return compact(
      (j.data as any[]).map((d) => {
        const sq = splitQuote(d.symbol);
        if (!sq) return null;
        return mk('bitget', 'SPOT', d.symbol, sq[0], sq[1], num(d.lastPr), num(d.change24h) * 100, num(d.usdtVolume ?? d.quoteVolume), {
          high: num(d.high24h),
          low: num(d.low24h),
        });
      }),
    );
  }),
  mkSource('bitget', 'PERP', async (c) => {
    ensureBitgetFundingIntervals();
    const j = await getJson('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', c.signal);
    const now = Date.now();
    return compact(
      (j.data as any[]).map((d) => {
        const sq = splitQuote(d.symbol);
        if (!sq) return null;
        const rawF = num(d.fundingRate) * 100;
        const nf = isFinite(rawF) ? normFunding(rawF, bitgetFundIv.map.get(d.symbol)) : undefined;
        return mk('bitget', 'PERP', d.symbol, sq[0], sq[1], num(d.lastPr), num(d.change24h) * 100, num(d.usdtVolume ?? d.quoteVolume), {
          high: num(d.high24h),
          low: num(d.low24h),
          funding: nf?.funding,
          fundingIntervalH: nf?.fundingIntervalH,
          updatedAt: now,
        });
      }),
    );
  }),

  mkSource('kraken', 'SPOT', async (c) => {
    const [pairs, tick] = await Promise.all([krakenPairs(c.signal), getJson('https://api.kraken.com/0/public/Ticker', c.signal)]);
    if (tick.error?.length) throw new Error(String(tick.error[0]));
    const out: (Ticker | null)[] = [];
    for (const [key, d] of Object.entries<any>(tick.result)) {
      const meta = pairs.get(key);
      if (!meta) continue;
      const last = num(d.c?.[0]);
      const open = num(d.o);
      const vwap = num(d.p?.[1]);
      out.push(
        mk('kraken', 'SPOT', key, meta.base, meta.quote, last, open > 0 ? (last / open - 1) * 100 : 0, num(d.v?.[1]) * vwap, {
          high: num(d.h?.[1]),
          low: num(d.l?.[1]),
        }),
      );
    }
    return compact(out);
  }),

  mkSource('cryptocom', 'SPOT', async (c) => {
    const j = await getJson('https://api.crypto.com/exchange/v1/public/get-tickers', c.signal);
    return compact(
      (j.result.data as any[]).map((d) => {
        const m = /^([A-Z0-9]+)_(USDT|USDC|USD)$/.exec(d.i);
        if (!m || d.a == null) return null;
        return mk('cryptocom', 'SPOT', d.i, m[1], m[2], num(d.a), num(d.c) * 100, num(d.vv), {
          high: num(d.h),
          low: num(d.l),
        });
      }),
    );
  }),

  mkSource('bitrue', 'SPOT', (c) => binanceLike('bitrue', 'SPOT', 'https://openapi.bitrue.com/api/v1/ticker/24hr', c)),

  mkSource('hyperliquid', 'PERP', async (c) => {
    const j = await getJson('https://api.hyperliquid.xyz/info', c.signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
    });
    const [meta, ctxs] = j as [{ universe: any[] }, any[]];
    return compact(
      meta.universe.map((u, i) => {
        const d = ctxs[i];
        if (!d || u.isDelisted) return null;
        const px = num(d.markPx);
        const prev = num(d.prevDayPx);
        return mk('hyperliquid', 'PERP', u.name, u.name, 'USD', px, prev > 0 ? (px / prev - 1) * 100 : 0, num(d.dayNtlVlm), {
          funding: num(d.funding) * 100 * 8,
          fundingIntervalH: 1,
        });
      }),
    );
  }),

  mkSource('dydx', 'PERP', async (c) => {
    const j = await getJson('https://indexer.dydx.trade/v4/perpetualMarkets', c.signal);
    return compact(
      Object.values<any>(j.markets).map((d) => {
        if (d.status !== 'ACTIVE') return null;
        const [b, q] = String(d.ticker).split('-');
        const px = num(d.oraclePrice);
        const ch = num(d.priceChange24H);
        const prev = px - ch;
        return mk('dydx', 'PERP', d.ticker, b, q, px, prev > 0 ? (ch / prev) * 100 : 0, num(d.volume24H), {
          funding: num(d.nextFundingRate) * 100 * 8,
          fundingIntervalH: 1,
        });
      }),
    );
  }),

  mkSource('aster', 'PERP', (c) =>
    binanceLike(
      'aster',
      'PERP',
      'https://fapi.asterdex.com/fapi/v1/ticker/24hr',
      c,
      'https://fapi.asterdex.com/fapi/v1/premiumIndex',
    ),
  ),

  mkSource('blofin', 'PERP', async (c) => {
    const j = await getJson('https://openapi.blofin.com/api/v1/market/tickers', c.signal);
    const now = Date.now();
    const list = compact(
      (j.data as any[]).map((d) => {
        const [b, q] = String(d.instId).split('-');
        if (!['USDT', 'USDC'].includes(q)) return null;
        const last = num(d.last);
        const open = num(d.open24h);
        const cached = blofinFundingCache.map.get(d.instId);
        const nf = cached ? normFunding(cached.rate, cached.intervalH) : undefined;
        return mk('blofin', 'PERP', d.instId, b, q, last, open > 0 ? (last / open - 1) * 100 : 0, num(d.volCurrency24h) * last, {
          high: num(d.high24h),
          low: num(d.low24h),
          funding: nf?.funding,
          fundingIntervalH: nf?.fundingIntervalH,
          updatedAt: now,
        });
      }),
    );
    const topIds = [...list].sort((a, b) => b.vol24 - a.vol24).map((x) => x.symbol);
    void fetchPerSymbolFundingBatch(blofinFundingCache, topIds, async (instId, sig) => {
      const fr = await getJson(`https://openapi.blofin.com/api/v1/market/funding-rate?instId=${encodeURIComponent(instId)}`, sig);
      const r = fr?.data?.[0];
      if (!r) return null;
      const rate = num(r.fundingRate) * 100;
      const ft = num(r.fundingTime);
      const nft = num(r.nextFundingTime);
      const ivH = isFinite(ft) && isFinite(nft) && nft > ft ? Math.max(1, Math.round((nft - ft) / 3600_000)) : 8;
      return { rate, intervalH: ivH };
    });
    return list;
  }),

  mkSource('bingx', 'SPOT', (c) => bingxFetch('SPOT', c)),
  mkSource('bingx', 'PERP', (c) => bingxFetch('PERP', c)),
];

/** BingX запускаем после остальных — ему нужны подсказки по списку тикеров */
export const isLateSource = (s: SourceDef) => s.ex === 'bingx';

/* Kraken: справочник пар (кэшируется) */
let krakenPairCache: Map<string, { base: string; quote: string }> | null = null;
async function krakenPairs(signal: AbortSignal) {
  if (krakenPairCache) return krakenPairCache;
  const j = await getJson('https://api.kraken.com/0/public/AssetPairs', signal);
  const m = new Map<string, { base: string; quote: string }>();
  for (const [key, p] of Object.entries<any>(j.result)) {
    if (!p.wsname) continue;
    let [b, q] = String(p.wsname).split('/');
    if (!QUOTES.includes(q)) continue;
    if (b === 'XBT') b = 'BTC';
    if (b === 'XDG') b = 'DOGE';
    m.set(key, { base: b, quote: q });
  }
  krakenPairCache = m;
  return m;
}

export function tvSymbol(t: Ticker): string {
  const ex = EX_BY_ID[t.ex];
  let s = t.symbol.replace(/[-_]/g, '').replace(/SWAP$/, '');
  if (t.ex === 'kraken') s = `${t.base}${t.quote}`;
  if (t.ex === 'hyperliquid') s = `${t.base}USD`;
  if (t.ex === 'dydx') s = `${t.base}USD`;
  return `${ex.tv}:${s}${t.market === 'PERP' ? '.P' : ''}`;
}

export function tvUrl(t: Ticker): string {
  return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol(t))}`;
}
