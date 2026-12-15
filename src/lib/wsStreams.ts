import type { Ticker } from '../types';
import type { Candle, ChartTF } from './klines';
import { okxCtVal, type BookLevel, type OrderBook } from './orderbook';

export type WsStreamStatus = 'unsupported' | 'connecting' | 'open' | 'fallback';

const num = (v: unknown) => (typeof v === 'number' ? v : parseFloat(String(v)));

export function supportsKlineWs(t: Ticker): boolean {
  if (t.demo) return false;
  return t.ex === 'binance' || t.ex === 'bybit' || t.ex === 'okx' || t.ex === 'hyperliquid';
}

export function supportsBookWs(t: Ticker): boolean {
  if (t.demo) return false;
  return t.ex === 'binance' || t.ex === 'bybit' || t.ex === 'okx' || t.ex === 'hyperliquid';
}

function buildSortedBook(bidMap: Map<string, [number, number]>, askMap: Map<string, [number, number]>, mult = 1): OrderBook {
  const toList = (map: Map<string, [number, number]>): BookLevel[] => {
    const out: BookLevel[] = [];
    for (const [p, rawQ] of map.values()) {
      if (!isFinite(p) || p <= 0 || !isFinite(rawQ) || rawQ <= 0) continue;
      const q = rawQ * mult;
      out.push({ p, q, usd: p * q });
    }
    return out;
  };
  const bids = toList(bidMap).sort((a, b) => b.p - a.p);
  const asks = toList(askMap).sort((a, b) => a.p - b.p);
  const mid = bids.length && asks.length ? (bids[0].p + asks[0].p) / 2 : bids[0]?.p ?? asks[0]?.p ?? 0;
  return { bids, asks, mid, ts: Date.now() };
}

function applyDeltas(map: Map<string, [number, number]>, rows: any[]) {
  for (const r of rows) {
    const pStr = String(r[0]);
    const p = num(pStr);
    const q = num(r[1]);
    if (!isFinite(p) || p <= 0) continue;
    if (!isFinite(q) || q <= 0) map.delete(pStr);
    else map.set(pStr, [p, q]);
  }
}

export function mergeTopLevels(base: OrderBook | null, top: OrderBook): OrderBook {
  if (!base || top.bids.length === 0 || top.asks.length === 0) return top;
  const minWsBid = top.bids[top.bids.length - 1].p;
  const maxWsAsk = top.asks[top.asks.length - 1].p;
  // сохраняем глубокие уровни из REST-снимка за пределами топ-20 WS
  const deepBids = base.bids.filter((l) => l.p < minWsBid);
  const deepAsks = base.asks.filter((l) => l.p > maxWsAsk);
  const bids = [...top.bids, ...deepBids].sort((a, b) => b.p - a.p);
  const asks = [...top.asks, ...deepAsks].sort((a, b) => a.p - b.p);
  const mid = (bids[0].p + asks[0].p) / 2;
  return { bids, asks, mid, ts: top.ts };
}

/* ---------- WebSocket-подписка на свечи открытой монеты ---------- */

export function subscribeKlines(
  t: Ticker,
  tf: ChartTF,
  onCandle: (c: Candle) => void,
  onStatus: (s: WsStreamStatus) => void,
): () => void {
  if (!supportsKlineWs(t)) {
    onStatus('unsupported');
    return () => {};
  }

  let dead = false;
  let ws: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let fails = 0;

  const stopTimers = () => {
    if (pingTimer) clearInterval(pingTimer);
    if (retryTimer) clearTimeout(retryTimer);
    pingTimer = null;
    retryTimer = null;
  };

  const url =
    t.ex === 'binance'
      ? t.market === 'PERP'
        ? `wss://fstream.binance.com/ws/${t.symbol.toLowerCase()}@kline_${tf}`
        : `wss://stream.binance.com:9443/ws/${t.symbol.toLowerCase()}@kline_${tf}`
      : t.ex === 'bybit'
        ? t.market === 'PERP'
          ? 'wss://stream.bybit.com/v5/public/linear'
          : 'wss://stream.bybit.com/v5/public/spot'
        : t.ex === 'okx'
          ? 'wss://ws.okx.com:8443/ws/v5/business'
          : 'wss://api.hyperliquid.xyz/ws';

  const connect = () => {
    if (dead) return;
    onStatus(fails === 0 ? 'connecting' : 'fallback');
    try {
      ws = new WebSocket(url);
    } catch {
      onStatus('fallback');
      return;
    }

    ws.onopen = () => {
      if (dead || !ws) return;
      fails = 0;
      onStatus('open');
      if (t.ex === 'bybit') {
        const iv = tf === '1h' ? '60' : tf.replace('m', '');
        ws.send(JSON.stringify({ op: 'subscribe', args: [`kline.${iv}.${t.symbol}`] }));
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'ping' }));
        }, 20_000);
      } else if (t.ex === 'okx') {
        const bar = tf === '1h' ? '1H' : tf;
        ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: `candle${bar}`, instId: t.symbol }] }));
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send('ping');
        }, 20_000);
      } else if (t.ex === 'hyperliquid') {
        ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'candle', coin: t.symbol, interval: tf } }));
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ method: 'ping' }));
        }, 30_000);
      }
    };

    ws.onmessage = (ev) => {
      if (dead || typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        const m = JSON.parse(ev.data);
        if (t.ex === 'binance' && m?.k) {
          const k = m.k;
          const c: Candle = { t: +k.t, o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c), q: num(k.q) };
          if (isFinite(c.c) && c.c > 0) onCandle(c);
        } else if (t.ex === 'bybit' && m?.topic?.startsWith('kline.') && Array.isArray(m.data) && m.data[0]) {
          const k = m.data[0];
          const c: Candle = { t: +k.start, o: num(k.open), h: num(k.high), l: num(k.low), c: num(k.close), q: num(k.turnover) };
          if (isFinite(c.c) && c.c > 0) onCandle(c);
        } else if (t.ex === 'okx' && Array.isArray(m?.data) && Array.isArray(m.data[0])) {
          const r = m.data[0];
          const c: Candle = {
            t: +r[0],
            o: num(r[1]),
            h: num(r[2]),
            l: num(r[3]),
            c: num(r[4]),
            q: num(r[7] ?? num(r[5]) * num(r[4])),
          };
          if (isFinite(c.c) && c.c > 0) onCandle(c);
        } else if (t.ex === 'hyperliquid' && m?.channel === 'candle' && m.data) {
          const k = m.data;
          const c: Candle = { t: +k.t, o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c), q: num(k.v) * num(k.c) };
          if (isFinite(c.c) && c.c > 0) onCandle(c);
        }
      } catch {
        /* ignore malformed frame */
      }
    };

    ws.onerror = () => {
      /* handled in onclose */
    };

    ws.onclose = () => {
      stopTimers();
      ws = null;
      if (dead) return;
      fails++;
      onStatus('fallback');
      if (fails <= 5) {
        retryTimer = setTimeout(connect, Math.min(30_000, 1500 * 2 ** (fails - 1)));
      }
    };
  };

  connect();

  return () => {
    dead = true;
    stopTimers();
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    ws = null;
  };
}

/* ---------- WebSocket-подписка на стакан открытой монеты ---------- */

export function subscribeOrderBook(
  t: Ticker,
  onBook: (book: OrderBook, partialTopOnly: boolean) => void,
  onStatus: (s: WsStreamStatus) => void,
): () => void {
  if (!supportsBookWs(t)) {
    onStatus('unsupported');
    return () => {};
  }

  let dead = false;
  let ws: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let fails = 0;
  let ctMult = 1;

  const bidMap = new Map<string, [number, number]>();
  const askMap = new Map<string, [number, number]>();
  let lastEmit = 0;
  let trailingTimer: ReturnType<typeof setTimeout> | null = null;

  const flushEmit = (partialTopOnly: boolean) => {
    lastEmit = Date.now();
    const book = buildSortedBook(bidMap, askMap, ctMult);
    if (book.bids.length > 0 && book.asks.length > 0) {
      onBook(book, partialTopOnly);
    }
  };

  const emitThrottled = (partialTopOnly: boolean) => {
    const elapsed = Date.now() - lastEmit;
    if (elapsed >= 180) {
      if (trailingTimer) {
        clearTimeout(trailingTimer);
        trailingTimer = null;
      }
      flushEmit(partialTopOnly);
      return;
    }
    if (!trailingTimer) {
      trailingTimer = setTimeout(() => {
        trailingTimer = null;
        if (!dead) flushEmit(partialTopOnly);
      }, 180 - elapsed);
    }
  };

  const stopTimers = () => {
    if (pingTimer) clearInterval(pingTimer);
    if (retryTimer) clearTimeout(retryTimer);
    if (trailingTimer) clearTimeout(trailingTimer);
    pingTimer = null;
    retryTimer = null;
    trailingTimer = null;
  };

  const url =
    t.ex === 'binance'
      ? t.market === 'PERP'
        ? `wss://fstream.binance.com/ws/${t.symbol.toLowerCase()}@depth20@100ms`
        : `wss://stream.binance.com:9443/ws/${t.symbol.toLowerCase()}@depth20@100ms`
      : t.ex === 'bybit'
        ? t.market === 'PERP'
          ? 'wss://stream.bybit.com/v5/public/linear'
          : 'wss://stream.bybit.com/v5/public/spot'
        : t.ex === 'okx'
          ? 'wss://ws.okx.com:8443/ws/v5/public'
          : 'wss://api.hyperliquid.xyz/ws';

  const start = async () => {
    if (t.ex === 'okx' && t.market === 'PERP') {
      try {
        ctMult = await okxCtVal(t.symbol);
      } catch {
        if (!dead) onStatus('fallback');
        return;
      }
    }
    if (dead) return;
    connect();
  };

  const connect = () => {
    if (dead) return;
    onStatus(fails === 0 ? 'connecting' : 'fallback');
    try {
      ws = new WebSocket(url);
    } catch {
      onStatus('fallback');
      return;
    }

    ws.onopen = () => {
      if (dead || !ws) return;
      fails = 0;
      bidMap.clear();
      askMap.clear();
      onStatus('open');
      if (t.ex === 'bybit') {
        ws.send(JSON.stringify({ op: 'subscribe', args: [`orderbook.200.${t.symbol}`] }));
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'ping' }));
        }, 20_000);
      } else if (t.ex === 'okx') {
        ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'books', instId: t.symbol }] }));
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send('ping');
        }, 20_000);
      } else if (t.ex === 'hyperliquid') {
        ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin: t.symbol } }));
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ method: 'ping' }));
        }, 30_000);
      }
    };

    ws.onmessage = (ev) => {
      if (dead || typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        const m = JSON.parse(ev.data);
        if (t.ex === 'binance') {
          const b = (m.bids ?? m.b) as any[] | undefined;
          const a = (m.asks ?? m.a) as any[] | undefined;
          if (!Array.isArray(b) || !Array.isArray(a)) return;
          bidMap.clear();
          askMap.clear();
          applyDeltas(bidMap, b);
          applyDeltas(askMap, a);
          emitThrottled(true);
        } else if (t.ex === 'bybit' && m?.topic?.startsWith('orderbook.') && m.data) {
          if (m.type === 'snapshot') {
            bidMap.clear();
            askMap.clear();
          }
          if (Array.isArray(m.data.b)) applyDeltas(bidMap, m.data.b);
          if (Array.isArray(m.data.a)) applyDeltas(askMap, m.data.a);
          emitThrottled(false);
        } else if (t.ex === 'okx' && m?.arg?.channel === 'books' && Array.isArray(m.data) && m.data[0]) {
          const d = m.data[0];
          if (m.action === 'snapshot') {
            bidMap.clear();
            askMap.clear();
          }
          if (Array.isArray(d.bids)) applyDeltas(bidMap, d.bids);
          if (Array.isArray(d.asks)) applyDeltas(askMap, d.asks);
          emitThrottled(false);
        } else if (t.ex === 'hyperliquid' && m?.channel === 'l2Book' && Array.isArray(m.data?.levels)) {
          const [b = [], a = []] = m.data.levels as [{ px: string; sz: string }[], { px: string; sz: string }[]];
          bidMap.clear();
          askMap.clear();
          for (const r of b) {
            const p = num(r.px);
            const q = num(r.sz);
            if (isFinite(p) && p > 0 && isFinite(q) && q > 0) bidMap.set(String(r.px), [p, q]);
          }
          for (const r of a) {
            const p = num(r.px);
            const q = num(r.sz);
            if (isFinite(p) && p > 0 && isFinite(q) && q > 0) askMap.set(String(r.px), [p, q]);
          }
          emitThrottled(false);
        }
      } catch {
        /* ignore malformed frame */
      }
    };

    ws.onerror = () => {
      /* handled in onclose */
    };

    ws.onclose = () => {
      stopTimers();
      ws = null;
      if (dead) return;
      fails++;
      onStatus('fallback');
      if (fails <= 5) {
        retryTimer = setTimeout(connect, Math.min(30_000, 1500 * 2 ** (fails - 1)));
      }
    };
  };

  void start();

  return () => {
    dead = true;
    stopTimers();
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    ws = null;
  };
}
