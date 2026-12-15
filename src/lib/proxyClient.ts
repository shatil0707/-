import type { Ticker } from '../types';

export class RateLimitError extends Error {
  retryAfterMs: number;
  constructor(status: number, retryAfterMs: number) {
    super(`HTTP ${status} (rate limit)`);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfter(h: string | null): number {
  if (!h) return 20_000;
  const secs = Number(h);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(120_000, Math.max(2000, secs * 1000));
  const dt = Date.parse(h);
  if (Number.isFinite(dt)) return Math.min(120_000, Math.max(2000, dt - Date.now()));
  return 20_000;
}

let proxyState: 'unknown' | 'online' | 'offline' = 'unknown';
let checkP: Promise<boolean> | null = null;

export function isProxyOnline(): boolean {
  return proxyState === 'online';
}

export function resetProxyCheck(): void {
  proxyState = 'unknown';
  checkP = null;
}

export async function detectProxy(): Promise<boolean> {
  if (proxyState === 'online') return true;
  if (proxyState === 'offline') return false;
  if (checkP) return checkP;
  checkP = (async () => {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 900);
    try {
      const r = await fetch('/api/health', { signal: ctrl.signal });
      if (!r.ok) {
        proxyState = 'offline';
        return false;
      }
      const j = (await r.json()) as { ok?: boolean };
      const ok = Boolean(j?.ok);
      proxyState = ok ? 'online' : 'offline';
      return ok;
    } catch {
      proxyState = 'offline';
      return false;
    } finally {
      clearTimeout(to);
      checkP = null;
    }
  })();
  return checkP;
}

export async function proxyFetchJson(url: string, signal?: AbortSignal, init?: RequestInit): Promise<any> {
  const useProxy = proxyState === 'online';
  const reqUrl = useProxy ? `/api/proxy?url=${encodeURIComponent(url)}` : url;
  const r = await fetch(reqUrl, { ...init, signal });
  if (r.status === 429 || r.status === 418) {
    throw new RateLimitError(r.status, parseRetryAfter(r.headers.get('retry-after')));
  }
  // если прокси вдруг остановился — сбрасываем флаг и пробуем напрямую
  if (useProxy && r.status === 502 && !r.headers.get('x-pulse-cache')) {
    proxyState = 'offline';
    const r2 = await fetch(url, { ...init, signal });
    if (r2.status === 429 || r2.status === 418) {
      throw new RateLimitError(r2.status, parseRetryAfter(r2.headers.get('retry-after')));
    }
    if (!r2.ok) throw new Error('HTTP ' + r2.status);
    return r2.json();
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

export function subscribeProxyStream(onTickers: (items: Partial<Ticker>[]) => void): () => void {
  if (typeof EventSource === 'undefined' || proxyState !== 'online') return () => {};
  let es: EventSource | null = null;
  try {
    es = new EventSource('/api/stream');
    const handler = (ev: MessageEvent) => {
      try {
        const arr = JSON.parse(ev.data);
        if (Array.isArray(arr) && arr.length > 0) onTickers(arr);
      } catch {
        /* ignore malformed chunk */
      }
    };
    es.addEventListener('snapshot', handler as EventListener);
    es.addEventListener('delta', handler as EventListener);
    es.onerror = () => {
      /* EventSource reconnects automatically */
    };
  } catch {
    return () => {};
  }
  return () => {
    es?.close();
  };
}
