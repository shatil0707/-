import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DataMode, Market, SourceStatus, TF, Ticker, TfMetric } from '../types';
import { TFS, TF_MIN } from '../types';
import { SOURCES, resetExchangeBreakers, type SourceDef } from '../lib/exchanges';
import type { Candle } from '../lib/klines';
import { demoTickers } from '../lib/demo';
import { RateLimitError, detectProxy, isProxyOnline, resetProxyCheck, subscribeProxyStream } from '../lib/proxyClient';

interface Hist {
  t: number[];
  p: number[];
  v: number[];
}

const HIST_STORAGE_KEY = 'pulse.hist.v1';
const HIST_MAX_AGE = 4.3 * 3600_000;
const HIST_PERSIST_MAX_AGE = 2 * 3600_000;
const HIST_PERSIST_TOP = 350;
const HIST_PERSIST_POINTS = 90;
const HIST_MIN_STEP = 8_000;
const COMMIT_THROTTLE_MS = 500;

const initialStatus = (): SourceStatus[] =>
  SOURCES.map((s) => ({
    key: s.key,
    ex: s.ex,
    market: s.market,
    state: 'idle',
    pairs: 0,
    latency: null,
    updatedAt: null,
    lastSuccessAt: null,
    stale: false,
    fails: 0,
    via: 'rest',
  }));

function errMsg(e: unknown): string {
  const err = e as Error;
  if (err instanceof RateLimitError) return `лимит запросов (429), пауза ${Math.ceil(err.retryAfterMs / 1000)} с`;
  if (err?.name === 'AbortError') return 'таймаут соединения';
  if (err instanceof TypeError) return 'сеть/CORS заблокирован';
  return err?.message || 'ошибка';
}

function loadPersistedHistory(): { map: Map<string, Hist>; firstTs: number | null } {
  const map = new Map<string, Hist>();
  try {
    const raw = localStorage.getItem(HIST_STORAGE_KEY);
    if (!raw) return { map, firstTs: null };
    const parsed = JSON.parse(raw) as { savedAt?: number; entries?: Record<string, [number[], number[], number[]]> };
    if (!parsed?.entries || typeof parsed.entries !== 'object') return { map, firstTs: null };
    const cutoff = Date.now() - HIST_MAX_AGE;
    let firstTs: number | null = null;
    for (const [id, tup] of Object.entries(parsed.entries)) {
      if (!Array.isArray(tup) || tup.length !== 3) continue;
      const [ts, ps, vs] = tup;
      if (!Array.isArray(ts) || !Array.isArray(ps) || !Array.isArray(vs)) continue;
      let start = 0;
      while (start < ts.length && ts[start] < cutoff) start++;
      if (start >= ts.length) continue;
      const h: Hist = { t: ts.slice(start), p: ps.slice(start), v: vs.slice(start) };
      map.set(id, h);
      if (firstTs == null || h.t[0] < firstTs) firstTs = h.t[0];
    }
    return { map, firstTs };
  } catch {
    return { map, firstTs: null };
  }
}

function persistHistory(map: Map<string, Hist>, orderIds: string[]) {
  try {
    const cutoff = Date.now() - HIST_PERSIST_MAX_AGE;
    const entries: Record<string, [number[], number[], number[]]> = {};
    let count = 0;
    for (const id of orderIds) {
      if (count >= HIST_PERSIST_TOP) break;
      const h = map.get(id);
      if (!h || h.t.length < 2) continue;
      let start = 0;
      while (start < h.t.length && h.t[start] < cutoff) start++;
      if (start >= h.t.length) continue;
      const takeStart = Math.max(start, h.t.length - HIST_PERSIST_POINTS);
      entries[id] = [h.t.slice(takeStart), h.p.slice(takeStart), h.v.slice(takeStart)];
      count++;
    }
    if (count > 0) {
      localStorage.setItem(HIST_STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), entries }));
    }
  } catch {
    /* QuotaExceededError / private mode — ignore */
  }
}

function computeTfmFromHist(t: Ticker, h: Hist, now: number): Partial<Record<TF, TfMetric>> {
  const res: Partial<Record<TF, TfMetric>> = {};
  for (const tf of TFS) {
    if (tf === '24h') continue;
    const ms = TF_MIN[tf] * 60_000;
    const target = now - ms;
    let lo = 0;
    let hi = h.t.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (h.t[mid] <= target) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (idx < 0) {
      if (h.t.length > 1 && now - h.t[0] >= ms * 0.8) idx = 0;
      else {
        res[tf] = { chg: null, surge: null, vol: null };
        continue;
      }
    }
    const age = now - h.t[idx];
    const chg = h.p[idx] > 0 ? (t.price / h.p[idx] - 1) * 100 : null;
    const dv = Math.max(0, t.vol24 - h.v[idx]);
    const expected = t.vol24 * (age / 86_400_000);
    res[tf] = { chg, vol: dv, surge: expected > 0 ? dv / expected : null };
  }
  return res;
}

/** Расширенный отбор пар для истории: ликвидные + пампы/дампы + волатильные */
function selectHistoryTargets(all: Ticker[]): Ticker[] {
  const seen = new Set<string>();
  const out: Ticker[] = [];
  const add = (list: Ticker[]) => {
    for (const t of list) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        out.push(t);
      }
    }
  };
  const byVol = [...all].sort((a, b) => b.vol24 - a.vol24);
  add(byVol.slice(0, 800));
  const active = all.filter((t) => t.vol24 >= 200_000);
  add([...active].sort((a, b) => Math.abs(b.chg24) - Math.abs(a.chg24)).slice(0, 400));
  add(
    [...active]
      .sort((a, b) => {
        const ra = a.high && a.low && a.low > 0 ? (a.high - a.low) / a.low : 0;
        const rb = b.high && b.low && b.low > 0 ? (b.high - b.low) / b.low : 0;
        return rb - ra;
      })
      .slice(0, 300),
  );
  return out;
}

interface RunnerState {
  timer: ReturnType<typeof setTimeout> | null;
  ctrl: AbortController | null;
  inFlight: boolean;
  fails: number;
  lastSuccessAt: number | null;
}

export function useScreenerData(mode: DataMode, intervalSec: number) {
  const [raw, setRaw] = useState<Record<string, Ticker[]>>({});
  const [sources, setSources] = useState<SourceStatus[]>(initialStatus);
  const [loading, setLoading] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [tfVer, setTfVer] = useState(0);
  const [usingDemo, setUsingDemo] = useState(false);
  const [proxyOnline, setProxyOnline] = useState(false);

  const rawRef = useRef<Record<string, Ticker[]>>({});
  const hist = useRef(new Map<string, Hist>());
  const tfmMap = useRef(new Map<string, Partial<Record<TF, TfMetric>>>());
  const derivedCache = useRef(new Map<string, { raw: Ticker; tfm: Partial<Record<TF, TfMetric>> | undefined; out: Ticker }>());
  const firstTs = useRef<number | null>(null);
  const lastPersistRef = useRef(0);
  const lastHistAtRef = useRef(0);
  const usingDemoRef = useRef(false);
  const manualLoadingRef = useRef(false);
  const statusMapRef = useRef(new Map<string, SourceStatus>(initialStatus().map((s) => [s.key, s])));
  const pendingStatusDirtyRef = useRef(false);
  const pendingRawDirtyRef = useRef(false);
  const runnersRef = useRef(new Map<string, RunnerState>());
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modeRef = useRef(mode);
  const intervalRef = useRef(intervalSec);
  const unmountedRef = useRef(false);
  const sseUnsubRef = useRef<(() => void) | null>(null);
  const inFlightCountRef = useRef(0);

  modeRef.current = mode;
  intervalRef.current = Math.max(3, intervalSec);

  const flushCommit = useCallback(() => {
    commitTimerRef.current = null;
    if (unmountedRef.current) return;
    if (pendingStatusDirtyRef.current) {
      pendingStatusDirtyRef.current = false;
      setSources(Array.from(statusMapRef.current.values()));
    }
    if (pendingRawDirtyRef.current) {
      pendingRawDirtyRef.current = false;
      const now = Date.now();
      const snap = { ...rawRef.current };
      if (modeRef.current !== 'demo' && now - lastHistAtRef.current >= HIST_MIN_STEP) {
        lastHistAtRef.current = now;
        const all = Object.values(snap).flat();
        if (all.length > 0) {
          if (firstTs.current == null) firstTs.current = now;
          const targets = selectHistoryTargets(all);
          const map = hist.current;
          const alive = new Set<string>();
          const tfm = new Map<string, Partial<Record<TF, TfMetric>>>();
          for (const t of targets) {
            if (t.demo) continue;
            alive.add(t.id);
            let h = map.get(t.id);
            if (!h) {
              h = { t: [], p: [], v: [] };
              map.set(t.id, h);
            }
            const n = h.t.length;
            if (n === 0 || now - h.t[n - 1] >= HIST_MIN_STEP) {
              h.t.push(now);
              h.p.push(t.price);
              h.v.push(t.vol24);
            }
            if (h.t[0] < now - HIST_MAX_AGE) {
              let k = 0;
              while (k < h.t.length && h.t[k] < now - HIST_MAX_AGE) k++;
              h.t.splice(0, k);
              h.p.splice(0, k);
              h.v.splice(0, k);
            }
            tfm.set(t.id, computeTfmFromHist(t, h, now));
          }
          for (const id of map.keys()) {
            const h = map.get(id)!;
            if (!alive.has(id) && h.t.length > 0 && now - h.t[h.t.length - 1] > 30 * 60_000) {
              map.delete(id);
            }
          }
          tfmMap.current = tfm;
          if (now - lastPersistRef.current >= 30_000) {
            lastPersistRef.current = now;
            persistHistory(map, targets.map((x) => x.id));
          }
        }
      }
      setRaw(snap);
      setLastUpdate(now);
    }
  }, []);

  const scheduleFlush = useCallback(
    (delayMs = COMMIT_THROTTLE_MS) => {
      if (commitTimerRef.current) return;
      commitTimerRef.current = setTimeout(flushCommit, delayMs);
    },
    [flushCommit],
  );

  const patchStatus = useCallback(
    (key: string, patch: Partial<SourceStatus>) => {
      const cur = statusMapRef.current.get(key);
      if (!cur) return;
      const next = { ...cur, ...patch };
      statusMapRef.current.set(key, next);
      pendingStatusDirtyRef.current = true;
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const scheduleCommit = useCallback(() => {
    pendingRawDirtyRef.current = true;
    scheduleFlush();
  }, [scheduleFlush]);

  const hintBases = useCallback((market: Market): string[] => {
    const seen = new Map<string, number>();
    for (const list of Object.values(rawRef.current)) {
      for (const t of list) {
        if (t.market === market) seen.set(t.base, Math.max(seen.get(t.base) ?? 0, t.vol24));
      }
    }
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 220).map(([b]) => b);
  }, []);

  const getRunner = (key: string): RunnerState => {
    let r = runnersRef.current.get(key);
    if (!r) {
      r = { timer: null, ctrl: null, inFlight: false, fails: 0, lastSuccessAt: null };
      runnersRef.current.set(key, r);
    }
    return r;
  };

  const stopAllRunners = useCallback(() => {
    for (const r of runnersRef.current.values()) {
      if (r.timer) clearTimeout(r.timer);
      r.timer = null;
      r.ctrl?.abort();
      r.ctrl = null;
      r.inFlight = false;
    }
    if (commitTimerRef.current) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    pendingStatusDirtyRef.current = false;
    pendingRawDirtyRef.current = false;
    manualLoadingRef.current = false;
    inFlightCountRef.current = 0;
    setLoading(false);
  }, []);

  const applyDemoSnapshot = useCallback(() => {
    const list = demoTickers();
    const res: Record<string, Ticker[]> = {};
    for (const t of list) (res[`${t.ex}:${t.market}`] ??= []).push(t);
    rawRef.current = res;
    usingDemoRef.current = true;
    setRaw(res);
    setUsingDemo(true);
    const now = Date.now();
    const nextStatuses = initialStatus().map((s) => ({
      ...s,
      state: 'online' as const,
      pairs: res[s.key]?.length ?? 0,
      latency: 0.0,
      updatedAt: now,
      lastSuccessAt: now,
      stale: false,
      fails: 0,
      via: 'rest' as const,
      error: undefined,
    }));
    statusMapRef.current = new Map(nextStatuses.map((s) => [s.key, s]));
    setSources(nextStatuses);
    setLastUpdate(now);
    setTfVer((v) => v + 1);
  }, []);

  const runSourceRef = useRef<(s: SourceDef, manual?: boolean) => void>(() => {});

  const scheduleSource = useCallback((s: SourceDef, delayMs: number) => {
    const r = getRunner(s.key);
    if (r.timer) clearTimeout(r.timer);
    if (unmountedRef.current || modeRef.current === 'demo') return;
    r.timer = setTimeout(() => {
      r.timer = null;
      if (unmountedRef.current || modeRef.current === 'demo') return;
      if (document.hidden) return;
      runSourceRef.current(s);
    }, delayMs);
  }, []);

  const runSource = useCallback(
    (s: SourceDef, manual = false) => {
      const m = modeRef.current;
      if (m === 'demo' || unmountedRef.current) return;
      const r = getRunner(s.key);
      if (r.timer) {
        clearTimeout(r.timer);
        r.timer = null;
      }
      if (r.inFlight && !manual) return;
      if (r.inFlight && manual) {
        r.ctrl?.abort();
        r.inFlight = false;
        inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
      }

      const t0 = performance.now();
      const ctrl = new AbortController();
      r.ctrl = ctrl;
      r.inFlight = true;
      inFlightCountRef.current++;
      // крутим спиннер в шапке только при ручном обновлении или первичной загрузке
      const isCold = Object.keys(rawRef.current).length === 0;
      if (manual || isCold) {
        manualLoadingRef.current = true;
        setLoading(true);
      }
      const prevPairs = rawRef.current[s.key]?.length ?? 0;
      if (prevPairs === 0) patchStatus(s.key, { state: 'loading' });

      const to = setTimeout(() => ctrl.abort(), 14_000);

      s.fetch({ signal: ctrl.signal, hintBases })
        .then((list) => {
          if (ctrl.signal.aborted || modeRef.current !== m || unmountedRef.current) return;
          if (list.length === 0) throw new Error('пустой ответ');
          const now = Date.now();
          rawRef.current[s.key] = list;
          r.fails = 0;
          r.lastSuccessAt = now;
          if (usingDemoRef.current) {
            usingDemoRef.current = false;
            setUsingDemo(false);
          }
          patchStatus(s.key, {
            state: 'online',
            pairs: list.length,
            latency: (performance.now() - t0) / 1000,
            updatedAt: now,
            lastSuccessAt: now,
            stale: false,
            fails: 0,
            via: isProxyOnline() ? 'proxy' : s.ex === 'bingx' ? 'ws' : 'rest',
            error: undefined,
          });
          scheduleCommit();
          scheduleSource(s, intervalRef.current * 1000);
        })
        .catch((e) => {
          if (modeRef.current !== m || unmountedRef.current) return;
          if ((e as Error)?.name === 'AbortError' && manual) return;
          r.fails++;
          const baseMs = intervalRef.current * 1000;
          const nextMs =
            e instanceof RateLimitError
              ? Math.max(baseMs, e.retryAfterMs)
              : Math.min(120_000, baseMs * 2 ** Math.min(r.fails, 4));
          // stale-while-revalidate: сохраняем последние валидные тикеры при ошибке
          const kept = rawRef.current[s.key]?.length ?? 0;
          patchStatus(s.key, {
            state: 'error',
            pairs: kept,
            stale: kept > 0,
            latency: null,
            fails: r.fails,
            lastSuccessAt: r.lastSuccessAt,
            error: errMsg(e),
          });
          scheduleSource(s, nextMs);

          // если в режиме auto вообще нет ни одного живого источника — один раз мягко включаем демо
          if (m === 'auto' && !usingDemoRef.current && Object.keys(rawRef.current).length === 0) {
            const allFailed = SOURCES.every((src) => (runnersRef.current.get(src.key)?.fails ?? 0) > 0);
            if (allFailed) {
              const list = demoTickers();
              const demoRes: Record<string, Ticker[]> = {};
              for (const t of list) (demoRes[`${t.ex}:${t.market}`] ??= []).push(t);
              usingDemoRef.current = true;
              setRaw(demoRes);
              setUsingDemo(true);
            }
          }
        })
        .finally(() => {
          clearTimeout(to);
          if (r.ctrl === ctrl) {
            r.inFlight = false;
            r.ctrl = null;
          }
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
          if (inFlightCountRef.current === 0 && !unmountedRef.current) {
            manualLoadingRef.current = false;
            setLoading(false);
          }
        });
    },
    [hintBases, patchStatus, scheduleCommit, scheduleSource],
  );
  runSourceRef.current = runSource;

  const startStreamIfAvailable = useCallback(() => {
    sseUnsubRef.current?.();
    sseUnsubRef.current = null;
    if (!isProxyOnline() || modeRef.current === 'demo') return;
    sseUnsubRef.current = subscribeProxyStream((items) => {
      if (modeRef.current === 'demo' || unmountedRef.current) return;
      const byKey = new Map<string, Map<string, Partial<Ticker>>>();
      for (const it of items) {
        if (!it.id || !it.ex || !it.market) continue;
        const key = `${it.ex}:${it.market}`;
        let m = byKey.get(key);
        if (!m) {
          m = new Map();
          byKey.set(key, m);
        }
        m.set(it.id, it);
      }
      let changed = false;
      for (const [key, patches] of byKey) {
        const list = rawRef.current[key];
        if (!list || list.length === 0) continue;
        const updated = list.map((t) => {
          const p = patches.get(t.id);
          if (!p) return t;
          changed = true;
          return {
            ...t,
            price: p.price ?? t.price,
            chg24: p.chg24 ?? t.chg24,
            vol24: p.vol24 ?? t.vol24,
            high: p.high ?? t.high,
            low: p.low ?? t.low,
            updatedAt: p.updatedAt ?? Date.now(),
          };
        });
        rawRef.current[key] = updated;
        const st = statusMapRef.current.get(key);
        if (!st || st.via !== 'ws' || st.state !== 'online' || st.stale) {
          patchStatus(key, { via: 'ws', stale: false, state: 'online', updatedAt: Date.now() });
        }
      }
      if (changed) scheduleCommit();
    });
  }, [patchStatus, scheduleCommit]);

  const startAll = useCallback(
    async (manual = false) => {
      if (modeRef.current === 'demo') {
        applyDemoSnapshot();
        return;
      }
      const ok = await detectProxy();
      if (unmountedRef.current) return;
      setProxyOnline(ok);
      if (ok) startStreamIfAvailable();

      SOURCES.forEach((s, idx) => {
        if (manual) {
          runSource(s, true);
        } else {
          // небольшой сдвиг запуска (0..400мс), чтобы не бить 19 запросов в одну миллисекунду
          const jitter = s.ex === 'bingx' ? 900 : Math.min(450, idx * 25);
          scheduleSource(s, jitter);
        }
      });
    },
    [applyDemoSnapshot, runSource, scheduleSource, startStreamIfAvailable],
  );

  // восстановление истории из localStorage один раз при монтировании
  useEffect(() => {
    unmountedRef.current = false;
    const restored = loadPersistedHistory();
    if (restored.map.size > 0) {
      hist.current = restored.map;
      firstTs.current = restored.firstTs;
    }
    return () => {
      unmountedRef.current = true;
      stopAllRunners();
      sseUnsubRef.current?.();
    };
  }, [stopAllRunners]);

  // реакция на смену режима данных
  const lastMode = useRef<DataMode | null>(null);
  useEffect(() => {
    stopAllRunners();
    sseUnsubRef.current?.();
    sseUnsubRef.current = null;
    if (lastMode.current !== mode) {
      const first = lastMode.current === null;
      lastMode.current = mode;
      if (!first) {
        hist.current.clear();
        tfmMap.current = new Map();
        derivedCache.current.clear();
        firstTs.current = null;
        rawRef.current = {};
        usingDemoRef.current = false;
        setUsingDemo(false);
        const init = initialStatus();
        statusMapRef.current = new Map(init.map((s) => [s.key, s]));
        setSources(init);
        setRaw({});
      }
    }
    void startAll(mode === 'demo');
  }, [mode, startAll, stopAllRunners]);

  // пауза опроса в фоновой вкладке и мгновенный возврат при активации
  useEffect(() => {
    const onVis = () => {
      if (modeRef.current === 'demo') return;
      if (document.hidden) {
        for (const r of runnersRef.current.values()) {
          if (r.timer) {
            clearTimeout(r.timer);
            r.timer = null;
          }
        }
        sseUnsubRef.current?.();
        sseUnsubRef.current = null;
      } else {
        if (isProxyOnline()) startStreamIfAvailable();
        const now = Date.now();
        for (const s of SOURCES) {
          const r = getRunner(s.key);
          const age = now - (r.lastSuccessAt ?? 0);
          if (age >= intervalRef.current * 1000) runSource(s, false);
          else scheduleSource(s, Math.max(200, intervalRef.current * 1000 - age));
        }
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [runSource, scheduleSource, startStreamIfAvailable]);

  // при изменении интервала обновляем расписание без сброса данных
  const prevIntervalRef = useRef(intervalSec);
  useEffect(() => {
    if (prevIntervalRef.current === intervalSec) return;
    prevIntervalRef.current = intervalSec;
    if (modeRef.current === 'demo' || document.hidden) return;
    for (const s of SOURCES) {
      const r = getRunner(s.key);
      if (!r.inFlight) scheduleSource(s, Math.min(intervalRef.current * 1000, 1500));
    }
  }, [intervalSec, scheduleSource]);

  // дозаполнение истории коротких ТФ из 1м-свечей открытой монеты
  const backfillHistory = useCallback((t: Ticker, candles1m: Candle[]) => {
    if (t.demo || candles1m.length < 2) return;
    let h = hist.current.get(t.id);
    if (!h) {
      h = { t: [], p: [], v: [] };
      hist.current.set(t.id, h);
    }
    const existing = new Map<number, { p: number; v: number }>();
    for (let i = 0; i < h.t.length; i++) existing.set(h.t[i], { p: h.p[i], v: h.v[i] });
    // реконструируем накопленный 24ч объём обратно от текущего t.vol24
    let cumDrop = 0;
    const now = Date.now();
    for (let i = candles1m.length - 1; i >= 0; i--) {
      const c = candles1m[i];
      if (c.t < now - HIST_MAX_AGE) break;
      const approxVol = Math.max(0, t.vol24 - cumDrop);
      if (!existing.has(c.t)) existing.set(c.t, { p: c.c, v: approxVol });
      cumDrop += c.q;
    }
    const sortedTs = Array.from(existing.keys()).sort((a, b) => a - b);
    h.t = sortedTs;
    h.p = sortedTs.map((ts) => existing.get(ts)!.p);
    h.v = sortedTs.map((ts) => existing.get(ts)!.v);
    if (h.t.length > 0 && (firstTs.current == null || h.t[0] < firstTs.current)) {
      firstTs.current = h.t[0];
    }
    tfmMap.current.set(t.id, computeTfmFromHist(t, h, now));
    setTfVer((v) => v + 1);
  }, []);

  // иммутабельная проекция тикеров (сохраняем === ссылки для React.memo)
  const tickers = useMemo(() => {
    void tfVer;
    const cache = derivedCache.current;
    const alive = new Set<string>();
    const out: Ticker[] = [];
    for (const list of Object.values(raw)) {
      for (const t of list) {
        alive.add(t.id);
        if (t.demo) {
          out.push(t);
          continue;
        }
        const m = tfmMap.current.get(t.id);
        const prev = cache.get(t.id);
        if (prev && prev.raw === t && prev.tfm === m) {
          out.push(prev.out);
        } else {
          const obj = m ? { ...t, tfm: m } : t;
          cache.set(t.id, { raw: t, tfm: m, out: obj });
          out.push(obj);
        }
      }
    }
    for (const id of cache.keys()) if (!alive.has(id)) cache.delete(id);
    return out;
  }, [raw, tfVer]);

  const getSpark = useCallback((t: Ticker): number[] => {
    const h = hist.current.get(t.id);
    const open = t.price / (1 + t.chg24 / 100);
    const pts = [open, ...(h?.p ?? []), t.price];
    return pts.filter((x) => isFinite(x));
  }, []);

  const historyMinutes = firstTs.current ? Math.max(0, (Date.now() - firstTs.current) / 60000) : 0;

  const onlineEx = useMemo(() => new Set(sources.filter((s) => s.state === 'online').map((s) => s.ex)).size, [sources]);

  const refresh = useCallback(async () => {
    if (modeRef.current === 'demo') {
      applyDemoSnapshot();
      return;
    }
    await startAll(true);
  }, [applyDemoSnapshot, startAll]);

  const reconnect = useCallback(() => {
    stopAllRunners();
    resetExchangeBreakers();
    resetProxyCheck();
    usingDemoRef.current = false;
    const init = initialStatus();
    statusMapRef.current = new Map(init.map((s) => [s.key, s]));
    setSources(init);
    void startAll(true);
  }, [startAll, stopAllRunners]);

  return {
    tickers,
    sources,
    loading,
    lastUpdate,
    refresh,
    getSpark,
    historyMinutes,
    onlineEx,
    usingDemo,
    proxyOnline,
    backfillHistory,
    reconnect,
  };
}
