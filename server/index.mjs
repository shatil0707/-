import http from 'node:http';
import zlib from 'node:zlib';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';

/** Строгий список разрешённых хостов бирж (защита от open-proxy SSRF) */
const ALLOWED_HOSTS = new Set([
  'api.binance.com',
  'fapi.binance.com',
  'api.bybit.com',
  'www.okx.com',
  'api.gateio.ws',
  'api.bitget.com',
  'api.kraken.com',
  'api.crypto.com',
  'openapi.bitrue.com',
  'api.hyperliquid.xyz',
  'indexer.dydx.trade',
  'fapi.asterdex.com',
  'openapi.blofin.com',
  'open-api.bingx.com',
]);

const cache = new Map(); // key -> { body: Buffer, status, contentType, ts, ttl }
const inFlight = new Map(); // key -> Promise<{ body, status, contentType, stale? }>
const hostCooldown = new Map(); // host -> timestamp (ms) until next allowed fetch
const sseClients = new Set(); // Set<http.ServerResponse>

let binanceSpotWs = null;
let binancePerpWs = null;
const wsTickers = new Map(); // id -> ticker delta patch
const pendingDeltas = new Map(); // id -> ticker delta patch

function ttlForUrl(rawUrl) {
  if (/AssetPairs|instruments|fundingInfo|\/contracts/.test(rawUrl)) return 3600_000;
  if (/funding-rate|premiumIndex/.test(rawUrl)) return 30_000;
  if (/kline|candles|candlestick|OHLC|candleSnapshot/.test(rawUrl)) return 8_000;
  if (/depth|orderbook|order_book|books|get-book|l2Book|orderbooks/.test(rawUrl)) return 2_500;
  return 4_000;
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'X-Pulse-Cache, X-Pulse-Stale, Retry-After',
    ...extraHeaders,
  });
  res.end(body);
}

function sendPayload(req, res, status, contentType, bodyBuf, extraHeaders = {}) {
  const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
  const headers = {
    'Content-Type': contentType || 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'X-Pulse-Cache, X-Pulse-Stale, Retry-After',
    ...extraHeaders,
  };
  if (acceptGzip && bodyBuf.length > 1024) {
    zlib.gzip(bodyBuf, (err, gz) => {
      if (err) {
        res.writeHead(status, headers);
        res.end(bodyBuf);
        return;
      }
      res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' });
      res.end(gz);
    });
    return;
  }
  res.writeHead(status, headers);
  res.end(bodyBuf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseRetryAfter(headerVal) {
  if (!headerVal) return 15_000;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(120_000, Math.max(1000, secs * 1000));
  const dt = Date.parse(headerVal);
  if (Number.isFinite(dt)) return Math.min(120_000, Math.max(1000, dt - Date.now()));
  return 15_000;
}

async function fetchUpstream(method, targetUrl, bodyStr) {
  const u = new URL(targetUrl);
  const host = u.hostname;
  const cooldownUntil = hostCooldown.get(host) || 0;
  const cacheKey = `${method}:${targetUrl}:${bodyStr || ''}`;
  const cached = cache.get(cacheKey);
  const now = Date.now();
  const ttl = ttlForUrl(targetUrl);

  if (cached && now - cached.ts < cached.ttl) {
    return { ...cached, cacheStatus: 'HIT', stale: false };
  }

  if (cooldownUntil > now) {
    if (cached) return { ...cached, cacheStatus: 'STALE', stale: true };
    const waitSec = Math.ceil((cooldownUntil - now) / 1000);
    return {
      status: 429,
      contentType: 'application/json; charset=utf-8',
      body: Buffer.from(JSON.stringify({ error: `Host ${host} rate-limited` })),
      retryAfter: String(waitSec),
      cacheStatus: 'LIMIT',
      stale: false,
    };
  }

  const existing = inFlight.get(cacheKey);
  if (existing) return existing;

  const p = (async () => {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const r = await fetch(targetUrl, {
        method,
        signal: ctrl.signal,
        headers:
          method === 'POST'
            ? { 'Content-Type': 'application/json', 'User-Agent': 'PulseScreenerProxy/1.0' }
            : { 'User-Agent': 'PulseScreenerProxy/1.0' },
        body: method === 'POST' ? bodyStr : undefined,
      });

      if (r.status === 429 || r.status === 418) {
        const ms = parseRetryAfter(r.headers.get('retry-after'));
        hostCooldown.set(host, Date.now() + ms);
        if (cached) return { ...cached, cacheStatus: 'STALE', stale: true };
        const buf = Buffer.from(await r.arrayBuffer());
        return {
          status: r.status,
          contentType: r.headers.get('content-type') || 'application/json',
          body: buf,
          retryAfter: String(Math.ceil(ms / 1000)),
          cacheStatus: 'MISS',
          stale: false,
        };
      }

      const buf = Buffer.from(await r.arrayBuffer());
      const contentType = r.headers.get('content-type') || 'application/json; charset=utf-8';
      if (r.ok) {
        const entry = { body: buf, status: r.status, contentType, ts: Date.now(), ttl };
        cache.set(cacheKey, entry);
        // ограничиваем размер кэша в памяти
        if (cache.size > 600) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey) cache.delete(oldestKey);
        }
        return { ...entry, cacheStatus: 'MISS', stale: false };
      }
      if (cached) return { ...cached, cacheStatus: 'STALE', stale: true };
      return { status: r.status, contentType, body: buf, cacheStatus: 'MISS', stale: false };
    } catch (err) {
      if (cached) return { ...cached, cacheStatus: 'STALE', stale: true };
      return {
        status: 502,
        contentType: 'application/json; charset=utf-8',
        body: Buffer.from(JSON.stringify({ error: err?.message || 'Upstream error' })),
        cacheStatus: 'ERR',
        stale: false,
      };
    } finally {
      clearTimeout(to);
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, p);
  return p;
}

/* ---------- фоновый WS-пул (Binance Spot + Futures !ticker@arr) ---------- */

const QUOTES = ['USDT', 'USDC', 'USD'];
function splitQuote(sym) {
  for (const q of QUOTES) {
    if (sym.length > q.length && sym.endsWith(q)) return [sym.slice(0, -q.length), q];
  }
  return null;
}

function connectBinanceWs(url, market, setRef) {
  if (typeof WebSocket === 'undefined') return;
  let backoff = 2000;
  let closed = false;

  const open = () => {
    if (closed) return;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      setTimeout(open, backoff);
      backoff = Math.min(60_000, backoff * 2);
      return;
    }
    setRef(ws);

    ws.onopen = () => {
      backoff = 2000;
      console.log(`[WS] Binance ${market} connected`);
    };
    ws.onmessage = (ev) => {
      try {
        const arr = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
        if (!Array.isArray(arr)) return;
        const now = Date.now();
        for (const d of arr) {
          const sym = d?.s;
          if (!sym || sym.includes('_')) continue;
          const sq = splitQuote(sym);
          if (!sq) continue;
          const price = parseFloat(d.c);
          const chg24 = parseFloat(d.P);
          const vol24 = parseFloat(d.q);
          const high = parseFloat(d.h);
          const low = parseFloat(d.l);
          if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(vol24)) continue;
          const id = `binance:${market}:${sym}`;
          const item = {
            id,
            ex: 'binance',
            market,
            symbol: sym,
            base: sq[0],
            quote: sq[1],
            price,
            chg24: Number.isFinite(chg24) ? chg24 : 0,
            vol24,
            high: Number.isFinite(high) ? high : undefined,
            low: Number.isFinite(low) ? low : undefined,
            updatedAt: now,
          };
          wsTickers.set(id, item);
          pendingDeltas.set(id, item);
        }
      } catch {
        /* ignore malformed frame */
      }
    };
    ws.onerror = () => {
      /* onclose handles reconnect */
    };
    ws.onclose = () => {
      setRef(null);
      if (closed) return;
      setTimeout(open, backoff);
      backoff = Math.min(60_000, backoff * 2);
    };
  };

  open();
  return () => {
    closed = true;
  };
}

// коалесцируем WS-дельты и рассылаем раз в 500 мс по SSE
setInterval(() => {
  if (sseClients.size === 0 || pendingDeltas.size === 0) return;
  const batch = Array.from(pendingDeltas.values());
  pendingDeltas.clear();
  const payload = `event: delta\ndata: ${JSON.stringify(batch)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}, 500);

// поддерживаем SSE-соединения живыми
setInterval(() => {
  if (sseClients.size === 0) return;
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 20_000);

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (reqUrl.pathname === '/api/health') {
    const now = Date.now();
    const rateLimitedHosts = [];
    for (const [h, until] of hostCooldown) if (until > now) rateLimitedHosts.push({ host: h, waitSec: Math.ceil((until - now) / 1000) });
    sendJson(res, 200, {
      ok: true,
      ts: now,
      cachedKeys: cache.size,
      rateLimitedHosts,
      ws: {
        binanceSpot: binanceSpotWs?.readyState === 1,
        binancePerp: binancePerpWs?.readyState === 1,
        tickers: wsTickers.size,
      },
      clients: sseClients.size,
    });
    return;
  }

  if (reqUrl.pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    sseClients.add(res);
    if (wsTickers.size > 0) {
      res.write(`event: snapshot\ndata: ${JSON.stringify(Array.from(wsTickers.values()))}\n\n`);
    } else {
      res.write(': connected\n\n');
    }
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (reqUrl.pathname === '/api/proxy') {
    const target = reqUrl.searchParams.get('url');
    if (!target) {
      sendJson(res, 400, { error: 'Missing url parameter' });
      return;
    }
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      sendJson(res, 400, { error: 'Invalid URL' });
      return;
    }
    if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
      sendJson(res, 403, { error: 'Host not allowed' });
      return;
    }
    const method = req.method === 'POST' ? 'POST' : 'GET';
    let bodyStr = '';
    if (method === 'POST') {
      try {
        bodyStr = await readBody(req);
      } catch {
        sendJson(res, 400, { error: 'Invalid body' });
        return;
      }
    }
    const result = await fetchUpstream(method, target, bodyStr);
    const headers = { 'X-Pulse-Cache': result.cacheStatus || 'MISS' };
    if (result.stale) headers['X-Pulse-Stale'] = '1';
    if (result.retryAfter) headers['Retry-After'] = result.retryAfter;
    sendPayload(req, res, result.status, result.contentType, result.body, headers);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`[Pulse Proxy] listening on http://${HOST}:${PORT}`);
  if (process.env.DISABLE_WS !== '1') {
    connectBinanceWs('wss://stream.binance.com:9443/ws/!ticker@arr', 'SPOT', (w) => {
      binanceSpotWs = w;
    });
    connectBinanceWs('wss://fstream.binance.com/ws/!ticker@arr', 'PERP', (w) => {
      binancePerpWs = w;
    });
  }
});
