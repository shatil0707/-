import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DataMode, Market, SourceStatus, TF, Ticker, TfMetric } from '../types';
import { TFS, TF_MIN } from '../types';
import { SOURCES, isLateSource, type SourceDef } from '../lib/exchanges';
import { demoTickers } from '../lib/demo';

interface Hist {
  t: number[];
  p: number[];
  v: number[];
}

const HIST_TOP = 1100;
const HIST_MAX_AGE = 4.3 * 3600_000;
const HIST_MIN_STEP = 8_000;

const initialStatus = (): SourceStatus[] =>
  SOURCES.map((s) => ({
    key: s.key,
    ex: s.ex,
    market: s.market,
    state: 'idle',
    pairs: 0,
    latency: null,
    updatedAt: null,
  }));

function errMsg(e: unknown): string {
  const err = e as Error;
  if (err?.name === 'AbortError') return 'таймаут соединения';
  if (err instanceof TypeError) return 'сеть/CORS заблокирован';
  return err?.message || 'ошибка';
}

export function useScreenerData(mode: DataMode, intervalSec: number) {
  const [raw, setRaw] = useState<Record<string, Ticker[]>>({});
  const [sources, setSources] = useState<SourceStatus[]>(initialStatus);
  const [loading, setLoading] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [tfVer, setTfVer] = useState(0);
  const [usingDemo, setUsingDemo] = useState(false);

  const hist = useRef(new Map<string, Hist>());
  const tfmMap = useRef(new Map<string, Partial<Record<TF, TfMetric>>>());
  const busy = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const firstTs = useRef<number | null>(null);

  const patchStatus = useCallback((key: string, patch: Partial<SourceStatus>) => {
    setSources((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }, []);

  const pushHistory = useCallback((all: Ticker[]) => {
    const now = Date.now();
    if (firstTs.current == null) firstTs.current = now;
    const top = [...all].sort((a, b) => b.vol24 - a.vol24).slice(0, HIST_TOP);
    const map = hist.current;
    const alive = new Set<string>();
    const tfm = new Map<string, Partial<Record<TF, TfMetric>>>();
    for (const t of top) {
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
      const res: Partial<Record<TF, TfMetric>> = {};
      for (const tf of TFS) {
        if (tf === '24h') continue;
        const ms = TF_MIN[tf] * 60_000;
        const target = now - ms;
        // последний сэмпл, не новее target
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
      tfm.set(t.id, res);
    }
    for (const id of map.keys()) if (!alive.has(id)) map.delete(id);
    tfmMap.current = tfm;
    setTfVer((v) => v + 1);
  }, []);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    const m = modeRef.current;
    try {
      if (m === 'demo') {
        const list = demoTickers();
        const res: Record<string, Ticker[]> = {};
        for (const t of list) (res[`${t.ex}:${t.market}`] ??= []).push(t);
        setRaw(res);
        setUsingDemo(true);
        setSources((prev) =>
          prev.map((s) => ({
            ...s,
            state: 'online',
            pairs: res[s.key]?.length ?? 0,
            latency: 0.0,
            updatedAt: Date.now(),
            error: undefined,
          })),
        );
        setLastUpdate(Date.now());
        setTfVer((v) => v + 1);
        return;
      }

      const results: Record<string, Ticker[]> = {};
      const commit = () => {
        if (modeRef.current === m) setRaw({ ...results });
      };
      const hint = (market: Market): string[] => {
        const seen = new Map<string, number>();
        for (const list of Object.values(results))
          for (const t of list) if (t.market === market) seen.set(t.base, Math.max(seen.get(t.base) ?? 0, t.vol24));
        return [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 220).map(([b]) => b);
      };

      const run = async (s: SourceDef) => {
        const t0 = performance.now();
        patchStatus(s.key, { state: 'loading' });
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 14_000);
        try {
          const list = await s.fetch({ signal: ctrl.signal, hintBases: hint });
          if (list.length === 0) throw new Error('пустой ответ');
          results[s.key] = list;
          patchStatus(s.key, {
            state: 'online',
            pairs: list.length,
            latency: (performance.now() - t0) / 1000,
            updatedAt: Date.now(),
            error: undefined,
          });
          commit();
        } catch (e) {
          patchStatus(s.key, { state: 'error', pairs: 0, latency: null, error: errMsg(e) });
        } finally {
          clearTimeout(to);
        }
      };

      await Promise.allSettled(SOURCES.filter((s) => !isLateSource(s)).map(run));
      await Promise.allSettled(SOURCES.filter(isLateSource).map(run));

      let final = results;
      const anyOnline = Object.keys(results).length > 0;
      if (!anyOnline && m === 'auto') {
        const list = demoTickers();
        final = {};
        for (const t of list) (final[`${t.ex}:${t.market}`] ??= []).push(t);
        setUsingDemo(true);
      } else {
        setUsingDemo(false);
      }
      if (modeRef.current !== m) return;
      setRaw({ ...final });
      if (modeRef.current !== m) return;
      pushHistory(Object.values(final).flat());
      setLastUpdate(Date.now());
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [patchStatus, pushHistory]);

  // сброс при смене режима (повторный запуск эффекта StrictMode игнорируем)
  const lastMode = useRef<DataMode | null>(null);
  useEffect(() => {
    if (lastMode.current !== mode) {
      const first = lastMode.current === null;
      lastMode.current = mode;
      hist.current.clear();
      tfmMap.current = new Map();
      firstTs.current = null;
      if (!first) {
        setSources(initialStatus());
        setRaw({});
        busy.current = false;
      }
    }
    void load();
  }, [mode, load]);

  useEffect(() => {
    const id = setInterval(() => void load(), Math.max(3, intervalSec) * 1000);
    return () => clearInterval(id);
  }, [intervalSec, load]);

  const tickers = useMemo(() => {
    void tfVer;
    const out: Ticker[] = [];
    for (const list of Object.values(raw)) {
      for (const t of list) {
        if (!t.demo) {
          const m = tfmMap.current.get(t.id);
          if (m) t.tfm = m;
        }
        out.push(t);
      }
    }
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

  return {
    tickers,
    sources,
    loading,
    lastUpdate,
    refresh: load,
    getSpark,
    historyMinutes,
    onlineEx,
    usingDemo,
    reconnect: useCallback(() => {
      setSources(initialStatus());
      busy.current = false;
      void load();
    }, [load]),
  };
}
