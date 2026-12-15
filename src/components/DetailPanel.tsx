import { useEffect, useMemo, useRef, useState } from 'react';
import { BellPlus, Check, Copy, EyeOff, ExternalLink, Palette, RotateCcw, Star, X, Bell } from 'lucide-react';
import { cn } from '../utils/cn';
import { CandleChart } from './CandleChart';
import { ExDot } from './ui';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { CHART_TFS, loadCandles, metricsFromCandles, type Candle, type ChartTF } from '../lib/klines';
import { loadOrderBook, type OrderBook } from '../lib/orderbook';
import {
  mergeTopLevels,
  subscribeKlines,
  subscribeOrderBook,
  type WsStreamStatus,
} from '../lib/wsStreams';
import {
  DEFAULT_OVERLAY_COLORS,
  DEFAULT_OVERLAYS,
  computeLevels,
  computeTrends,
  detectOrderBookWalls,
  type ChartOverlayColors,
  type ChartOverlaySettings,
} from '../lib/chartAnalysis';
import { EX_BY_ID, tvSymbol, tvUrl } from '../lib/exchanges';
import { fmtPct, fmtPrice, fmtUsd, fmtX } from '../lib/format';
import type { AlertRule, Ticker } from '../types';
import { TFS, TF_LABEL } from '../types';

const COLOR_ITEMS: { key: keyof ChartOverlayColors; label: string }[] = [
  { key: 'bidWall', label: 'Плотности (Bid)' },
  { key: 'askWall', label: 'Плотности (Ask)' },
  { key: 'globalTrend', label: 'Глоб. тренд' },
  { key: 'localTrend', label: 'Лок. тренд' },
  { key: 'globalLevel', label: 'Глоб. уровни' },
  { key: 'localLevel', label: 'Лок. уровни' },
];

interface Props {
  ticker: Ticker;
  others: Ticker[];
  isFav: boolean;
  alerts: AlertRule[];
  onToggleFav: () => void;
  onBlacklist: () => void;
  onAddAlert: (kind: 'price' | 'chg24', cond: 'above' | 'below', value: number) => void;
  onSelect: (t: Ticker) => void;
  onClose: () => void;
  onBackfillHistory?: (t: Ticker, c1m: Candle[]) => void;
}

const exLabel = (ex: Ticker['ex']) => EX_BY_ID[ex].name;

const pctCls = (v: number | null) => (v == null ? 'text-zinc-600' : v >= 0 ? 'text-emerald-400' : 'text-rose-400');

export function DetailPanel({ ticker, others, isFav, alerts, onToggleFav, onBlacklist, onAddAlert, onSelect, onClose, onBackfillHistory }: Props) {
  const [tf, setTf] = useState<ChartTF>('5m');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState('');
  const [fallback, setFallback] = useState(false);
  const [err, setErr] = useState('');
  const [c1m, setC1m] = useState<Candle[]>([]);
  const [orderBook, setOrderBook] = useState<OrderBook | null>(null);
  const [bookSource, setBookSource] = useState('');
  const [bookFallback, setBookFallback] = useState(false);
  const [bookErr, setBookErr] = useState('');
  const [overlaysRaw, setOverlays] = useLocalStorage<ChartOverlaySettings>('pulse.chart.overlays.v1', DEFAULT_OVERLAYS);
  const [colorsOpen, setColorsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  const [aCond, setACond] = useState<'above' | 'below'>('above');
  const [aVal, setAVal] = useState('');
  const [klineWs, setKlineWs] = useState<WsStreamStatus>('unsupported');
  const [bookWs, setBookWs] = useState<WsStreamStatus>('unsupported');
  const klineWsRef = useRef<WsStreamStatus>('unsupported');
  const bookWsRef = useRef<WsStreamStatus>('unsupported');
  klineWsRef.current = klineWs;
  bookWsRef.current = bookWs;
  const [pageHidden, setPageHidden] = useState(() => (typeof document !== 'undefined' ? document.hidden : false));
  const restBookRef = useRef<OrderBook | null>(null);
  const liveTopBookRef = useRef<OrderBook | null>(null);
  const loadedCandlesKeyRef = useRef('');
  const loadedC1mKeyRef = useRef('');
  const loadedBookKeyRef = useRef('');
  const tRef = useRef(ticker);
  tRef.current = ticker;
  const backfillRef = useRef(onBackfillHistory);
  backfillRef.current = onBackfillHistory;
  const id = ticker.id;

  useEffect(() => {
    const onVis = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const overlays = useMemo<ChartOverlaySettings>(
    () => ({
      ...DEFAULT_OVERLAYS,
      ...overlaysRaw,
      colors: { ...DEFAULT_OVERLAY_COLORS, ...(overlaysRaw?.colors ?? {}) },
    }),
    [overlaysRaw],
  );

  const toggleOverlay = (key: 'showWalls' | 'showGlobalTrend' | 'showLocalTrend' | 'showGlobalLevels' | 'showLocalLevels') => {
    setOverlays((prev) => ({
      ...DEFAULT_OVERLAYS,
      ...prev,
      colors: { ...DEFAULT_OVERLAY_COLORS, ...(prev?.colors ?? {}) },
      [key]: !(prev?.[key] ?? DEFAULT_OVERLAYS[key]),
    }));
  };

  const setColor = (key: keyof ChartOverlayColors, color: string) => {
    setOverlays((prev) => ({
      ...DEFAULT_OVERLAYS,
      ...prev,
      colors: { ...DEFAULT_OVERLAY_COLORS, ...(prev?.colors ?? {}), [key]: color },
    }));
  };

  const resetColors = () => {
    setOverlays((prev) => ({
      ...DEFAULT_OVERLAYS,
      ...prev,
      colors: { ...DEFAULT_OVERLAY_COLORS },
    }));
  };

  useEffect(() => {
    let dead = false;
    let activeCtrl: AbortController | null = null;
    const key = `${id}:${tf}`;
    // сбрасываем свечи ТОЛЬКО при смене монеты/таймфрейма, а не при переключении вкладки браузера
    if (loadedCandlesKeyRef.current !== key) {
      loadedCandlesKeyRef.current = key;
      setCandles([]);
      setErr('');
      setKlineWs('unsupported');
    }
    if (pageHidden) return () => {};

    const run = async () => {
      if (document.hidden) return;
      activeCtrl?.abort();
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      try {
        const r = await loadCandles(tRef.current, tf, 220, ctrl.signal);
        if (dead || ctrl.signal.aborted) return;
        setCandles(r.candles);
        setSource(r.source);
        setFallback(r.fallback);
        setErr('');
        if (tf === '1m') backfillRef.current?.(tRef.current, r.candles);
      } catch (e) {
        if (dead || ctrl.signal.aborted) return;
        setErr((e as Error).message);
      }
    };
    void run();

    const unsubWs = subscribeKlines(
      tRef.current,
      tf,
      (liveCandle) => {
        if (dead) return;
        setCandles((prev) => {
          if (prev.length === 0) return [liveCandle];
          const last = prev[prev.length - 1];
          if (liveCandle.t === last.t) {
            if (
              last.o === liveCandle.o &&
              last.h === liveCandle.h &&
              last.l === liveCandle.l &&
              last.c === liveCandle.c &&
              last.q === liveCandle.q
            ) {
              return prev;
            }
            const next = prev.slice();
            next[next.length - 1] = liveCandle;
            return next;
          }
          if (liveCandle.t > last.t) {
            const next = [...prev, liveCandle];
            return next.length > 260 ? next.slice(-260) : next;
          }
          return prev;
        });
      },
      (st) => {
        if (!dead) setKlineWs(st);
      },
    );

    // если WS открыт — пропускаем лишние REST-запросы; иначе обычный страховочный опрос
    const iv = setInterval(() => {
      if (klineWsRef.current === 'open') return;
      void run();
    }, 15_000);
    return () => {
      dead = true;
      activeCtrl?.abort();
      unsubWs();
      clearInterval(iv);
    };
  }, [id, tf, pageHidden]);

  // если открыт график 1м — переиспользуем его свечи вместо дублирующего REST-запроса
  useEffect(() => {
    if (tf === '1m') {
      loadedC1mKeyRef.current = '';
      setC1m([]);
      return;
    }
    if (loadedC1mKeyRef.current !== id) {
      loadedC1mKeyRef.current = id;
      setC1m([]);
    }
    if (pageHidden) return () => {};

    let dead = false;
    let activeCtrl: AbortController | null = null;
    const run = async () => {
      if (document.hidden) return;
      activeCtrl?.abort();
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      try {
        const r = await loadCandles(tRef.current, '1m', 300, ctrl.signal);
        if (dead || ctrl.signal.aborted) return;
        setC1m(r.candles);
        backfillRef.current?.(tRef.current, r.candles);
      } catch {
        /* нет метрик по свечам */
      }
    };
    void run();
    const iv = setInterval(() => void run(), 30_000);
    return () => {
      dead = true;
      activeCtrl?.abort();
      clearInterval(iv);
    };
  }, [id, tf, pageHidden]);

  useEffect(() => {
    if (!overlays.showWalls) {
      loadedBookKeyRef.current = '';
      setOrderBook(null);
      restBookRef.current = null;
      liveTopBookRef.current = null;
      setBookSource('');
      setBookErr('');
      setBookWs('unsupported');
      return;
    }
    // сбрасываем стакан ТОЛЬКО при смене монеты или включении слоя, а не при переключении вкладки
    if (loadedBookKeyRef.current !== id) {
      loadedBookKeyRef.current = id;
      setOrderBook(null);
      restBookRef.current = null;
      liveTopBookRef.current = null;
      setBookSource('');
      setBookErr('');
      setBookWs('unsupported');
    }
    if (pageHidden) return () => {};

    let dead = false;
    let activeCtrl: AbortController | null = null;

    const run = async () => {
      if (document.hidden) return;
      activeCtrl?.abort();
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      try {
        const r = await loadOrderBook(tRef.current, ctrl.signal);
        if (dead || ctrl.signal.aborted) return;
        restBookRef.current = r.book;
        // если на Binance уже идёт живой top-20 WS — не затираем верх стакана более старым REST
        const merged =
          tRef.current.ex === 'binance' && bookWsRef.current === 'open' && liveTopBookRef.current
            ? mergeTopLevels(r.book, liveTopBookRef.current)
            : r.book;
        setOrderBook(merged);
        setBookSource(r.source);
        setBookFallback(r.fallback);
        setBookErr('');
      } catch (e) {
        if (dead || ctrl.signal.aborted) return;
        setBookErr((e as Error).message);
      }
    };
    void run();

    const unsubWs = subscribeOrderBook(
      tRef.current,
      (liveBook, partialTopOnly) => {
        if (dead) return;
        if (partialTopOnly) {
          liveTopBookRef.current = liveBook;
          setOrderBook(mergeTopLevels(restBookRef.current, liveBook));
        } else {
          setOrderBook(liveBook);
        }
      },
      (st) => {
        if (!dead) setBookWs(st);
      },
    );

    // если WS открыт и стакан полный (Bybit/OKX/Hyperliquid), REST-опрос пропускаем;
    // для Binance (@depth20) периодически обновляем глубокий 500-уровневый REST-снимок
    const iv = setInterval(() => {
      const wsOpen = bookWsRef.current === 'open';
      if (wsOpen && tRef.current.ex !== 'binance') return;
      void run();
    }, 15_000);
    return () => {
      dead = true;
      activeCtrl?.abort();
      unsubWs();
      clearInterval(iv);
    };
  }, [id, overlays.showWalls, pageHidden]);

  const effective1m = tf === '1m' ? candles : c1m;
  const refPrice = candles.length > 0 ? candles[candles.length - 1].c : ticker.price;
  const walls = useMemo(
    () => (overlays.showWalls ? detectOrderBookWalls(orderBook, refPrice) : []),
    [overlays.showWalls, orderBook, refPrice],
  );
  const trends = useMemo(() => computeTrends(candles), [candles]);
  const levels = useMemo(() => computeLevels(candles, refPrice), [candles, refPrice]);

  const displayCandleSource =
    klineWs === 'open' && !fallback && source.includes('REST') ? source.replace('REST', 'WS') : source;
  const displayBookSource =
    bookWs === 'open' && !bookFallback && bookSource
      ? bookSource.replace('REST', 'WS')
      : bookWs === 'open' && !bookSource
        ? `${exLabel(ticker.ex)} · WS`
        : bookSource;

  useEffect(() => {
    setAlertOpen(false);
    setAVal(fmtPrice(ticker.price).replace(/,/g, ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const rows = useMemo(() => {
    if (effective1m.length > 0) return metricsFromCandles(ticker, effective1m);
    // запасной вариант — накопленная история
    return TFS.map((t) => {
      const m = t === '24h' ? { chg: ticker.chg24, vol: ticker.vol24, surge: null } : (ticker.tfm?.[t] ?? { chg: null, vol: null, surge: null });
      return { tf: t, chg: m.chg, vol: m.vol, surge: m.surge, range: null as number | null };
    });
  }, [effective1m, ticker]);

  const myAlerts = alerts.filter((a) => a.tickerId === id && !a.triggeredAt);
  const tv = tvSymbol(ticker);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(tv);
    } catch {
      /* ignore */
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const quick = (pct: number) => {
    onAddAlert('price', pct > 0 ? 'above' : 'below', ticker.price * (1 + pct / 100));
  };

  const ex = EX_BY_ID[ticker.ex];
  const btn =
    'flex items-center justify-center gap-2 rounded-lg border border-[#252533] bg-[#12121b] px-3 py-2.5 text-[12.5px] font-medium text-zinc-200 transition-colors hover:border-[#3a3a52] hover:bg-[#171723]';

  return (
    <aside className="slide-in flex h-full w-full shrink-0 flex-col overflow-y-auto border-l border-[#1a1a24] bg-[#0b0b11] xl:w-[440px]">
      <div className="flex items-start justify-between px-5 pb-4 pt-5">
        <div>
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[22px] font-bold tracking-tight">{ticker.base}</h2>
            <span className="flex items-center gap-1.5 text-[12px] text-zinc-500">
              <ExDot ex={ticker.ex} /> {ex.name} · {ticker.market}
            </span>
          </div>
          <div className="mt-1 flex items-baseline gap-3">
            <span className="mono text-[26px] font-bold">{fmtPrice(ticker.price)}</span>
            <span className={cn('mono text-[13px] font-semibold', pctCls(ticker.chg24))}>{fmtPct(ticker.chg24)} 24ч</span>
          </div>
        </div>
        <button onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white">
          <X size={20} />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2 px-5">
        <button onClick={onToggleFav} className={cn(btn, isFav && 'border-amber-500/40 text-amber-300')}>
          <Star size={14} className={cn(isFav && 'fill-amber-300')} /> {isFav ? 'В избранном' : 'В избранное'}
        </button>
        <button onClick={copy} className={cn(btn, 'mono text-[11px]')} title="Скопировать символ TradingView">
          {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
          <span className="truncate">{tv}</span>
        </button>
        <a href={tvUrl(ticker)} target="_blank" rel="noreferrer" className={btn}>
          <ExternalLink size={14} /> TradingView
        </a>
        <button onClick={() => setAlertOpen((v) => !v)} className={cn(btn, alertOpen && 'border-indigo-500/50 text-indigo-200')}>
          <Bell size={14} /> Быстрое оповещение
        </button>
        <button onClick={onBlacklist} className={cn(btn, 'col-span-2')}>
          <EyeOff size={14} /> В чёрный список
        </button>
      </div>

      {alertOpen && (
        <div className="fade-in mx-5 mt-3 rounded-xl border border-[#23233a] bg-[#0f0f18] p-3.5">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {[-5, -2, -1, 1, 2, 5].map((p) => (
              <button
                key={p}
                onClick={() => quick(p)}
                className={cn(
                  'mono rounded-md border px-2.5 py-1 text-[12px] font-medium',
                  p > 0 ? 'border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/10' : 'border-rose-500/25 text-rose-300 hover:bg-rose-500/10',
                )}
              >
                {p > 0 ? '+' : ''}
                {p}%
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <select className="field h-9 w-[120px] px-2" value={aCond} onChange={(e) => setACond(e.target.value as 'above' | 'below')}>
              <option value="above">Цена ≥</option>
              <option value="below">Цена ≤</option>
            </select>
            <input className="field mono h-9 min-w-0 flex-1 px-3" value={aVal} onChange={(e) => setAVal(e.target.value)} />
            <button
              onClick={() => {
                const v = parseFloat(aVal.replace(',', '.'));
                if (isFinite(v) && v > 0) {
                  onAddAlert('price', aCond, v);
                  setAlertOpen(false);
                }
              }}
              className="flex items-center gap-1.5 rounded-lg bg-[#5046e5] px-3 text-[12.5px] font-medium text-white hover:bg-[#5d54f0]"
            >
              <BellPlus size={14} /> Создать
            </button>
          </div>
        </div>
      )}
      {myAlerts.length > 0 && (
        <div className="mx-5 mt-3 flex flex-wrap gap-1.5">
          {myAlerts.map((a) => (
            <span key={a.id} className="mono rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] text-indigo-200">
              {a.cond === 'above' ? '≥' : '≤'} {fmtPrice(a.value)}
            </span>
          ))}
        </div>
      )}

      <div className="mt-6 flex items-center justify-between px-5">
        <span className="label-caps">График</span>
        <div className="flex gap-1">
          {CHART_TFS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTf(t.id)}
              className={cn(
                'rounded-md px-2.5 py-1 text-[12px] font-medium',
                tf === t.id ? 'bg-[#5046e5] text-white' : 'text-zinc-500 hover:bg-white/5 hover:text-zinc-200',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 px-5">
        {candles.length > 0 ? (
          <CandleChart
            candles={candles}
            height={300}
            walls={walls}
            trends={trends}
            levels={levels}
            overlays={overlays}
            resetKey={`${id}:${tf}`}
          />
        ) : (
          <div className="flex h-[300px] items-center justify-center rounded-lg border border-[#1d1d28] bg-[#0a0a10] text-[13px] text-zinc-500">
            {err ? err : 'Загрузка свечей…'}
          </div>
        )}

        {/* Переключатели слоёв и быстрый выбор цветов */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'showWalls', label: 'Плотности', dots: ['bidWall', 'askWall'] },
              { key: 'showGlobalTrend', label: 'Глоб. тренд', dots: ['globalTrend'] },
              { key: 'showLocalTrend', label: 'Лок. тренд', dots: ['localTrend'] },
              { key: 'showGlobalLevels', label: 'Глоб. уровни', dots: ['globalLevel'] },
              { key: 'showLocalLevels', label: 'Лок. уровни', dots: ['localLevel'] },
            ] as const
          ).map((item) => {
            const on = overlays[item.key];
            return (
              <div
                key={item.key}
                className={cn(
                  'flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors',
                  on
                    ? 'border-[#2c2c40] bg-[#13131d] text-zinc-200'
                    : 'border-[#1a1a24] bg-[#0d0d14] text-zinc-500 hover:text-zinc-300',
                )}
              >
                <span className="flex items-center gap-0.5">
                  {item.dots.map((ck) => (
                    <label
                      key={ck}
                      className="relative flex h-2.5 w-2.5 cursor-pointer items-center justify-center rounded-full"
                      style={{ background: overlays.colors[ck], opacity: on ? 1 : 0.35 }}
                      title={`Цвет: ${COLOR_ITEMS.find((x) => x.key === ck)?.label ?? ck}`}
                    >
                      <input
                        type="color"
                        value={overlays.colors[ck]}
                        onChange={(e) => setColor(ck, e.target.value)}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        aria-label={`Цвет: ${COLOR_ITEMS.find((x) => x.key === ck)?.label ?? ck}`}
                      />
                    </label>
                  ))}
                </span>
                <button type="button" onClick={() => toggleOverlay(item.key)} className="whitespace-nowrap">
                  {item.label}
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => setColorsOpen((v) => !v)}
            className={cn(
              'ml-auto flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors',
              colorsOpen
                ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-200'
                : 'border-[#1f1f2c] bg-[#0e0e16] text-zinc-400 hover:border-[#34344a] hover:text-zinc-200',
            )}
            title="Настройка цветов графика"
          >
            <Palette size={11} />
            <span>Цвета</span>
          </button>
        </div>

        {colorsOpen && (
          <div className="fade-in mt-2 rounded-lg border border-[#23233a] bg-[#0f0f18] p-2.5">
            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              {COLOR_ITEMS.map((ci) => (
                <label key={ci.key} className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-zinc-300">
                  <span className="truncate">{ci.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="mono text-[10px] uppercase text-zinc-500">{overlays.colors[ci.key]}</span>
                    <input
                      type="color"
                      value={overlays.colors[ci.key]}
                      onChange={(e) => setColor(ci.key, e.target.value)}
                      className="h-5 w-6 cursor-pointer rounded border border-[#2a2a3c] bg-transparent p-0"
                    />
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-[#1d1d2d] pt-2">
              <span className="text-[10.5px] text-zinc-500">Колесо / сдвиг — масштаб, ось цены — вертикаль</span>
              <button
                type="button"
                onClick={resetColors}
                className="flex items-center gap-1 text-[10.5px] text-zinc-400 hover:text-white"
              >
                <RotateCcw size={10} /> Сброс цветов
              </button>
            </div>
          </div>
        )}

        {(displayCandleSource || (overlays.showWalls && (displayBookSource || bookErr))) && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className={fallback ? 'text-amber-500/80' : 'text-zinc-600'}>
              {displayCandleSource ? `Свечи: ${displayCandleSource}` : ''}
            </span>
            {overlays.showWalls && (
              <span className={bookErr ? 'text-zinc-600' : bookFallback ? 'text-amber-500/80' : 'text-zinc-600'}>
                {displayBookSource
                  ? `Стакан: ${displayBookSource} · ${walls.length} плотн.`
                  : bookErr
                    ? `Стакан: ${bookErr}`
                    : 'Стакан: загрузка…'}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="label-caps mt-6 px-5">Метрики по таймфреймам</div>
      <div className="mx-5 mt-2 overflow-hidden rounded-lg border border-[#1d1d28]">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-zinc-500">
              <th className="px-3 py-2 text-left font-medium" />
              {rows.map((r) => (
                <th key={r.tf} className="px-1.5 py-2 text-right font-medium">
                  {TF_LABEL[r.tf]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="mono">
            <tr className="border-t border-[#1a1a24]">
              <td className="px-3 py-2 font-sans text-zinc-300">Изменение цен</td>
              {rows.map((r) => (
                <td key={r.tf} className={cn('px-1.5 py-2 text-right font-semibold', pctCls(r.chg))}>
                  {fmtPct(r.chg)}
                </td>
              ))}
            </tr>
            <tr className="border-t border-[#1a1a24]">
              <td className="px-3 py-2 font-sans text-zinc-300">Изменение (модуль)</td>
              {rows.map((r) => (
                <td key={r.tf} className="px-1.5 py-2 text-right">
                  {r.chg == null ? '—' : Math.abs(r.chg).toFixed(2) + '%'}
                </td>
              ))}
            </tr>
            <tr className="border-t border-[#1a1a24]">
              <td className="px-3 py-2 font-sans text-zinc-300">Объём ($)</td>
              {rows.map((r) => (
                <td key={r.tf} className="px-1.5 py-2 text-right text-zinc-300">
                  {fmtUsd(r.vol).replace('$', '')}
                </td>
              ))}
            </tr>
            <tr className="border-t border-[#1a1a24]">
              <td className="px-3 py-2 font-sans text-zinc-300">Всплеск объёма</td>
              {rows.map((r) => (
                <td key={r.tf} className={cn('px-1.5 py-2 text-right', r.surge != null && r.surge >= 3 ? 'font-semibold text-emerald-400' : 'text-zinc-300')}>
                  {fmtX(r.surge)}
                </td>
              ))}
            </tr>
            <tr className="border-t border-[#1a1a24]">
              <td className="px-3 py-2 font-sans text-zinc-300">Диапазон</td>
              {rows.map((r) => (
                <td key={r.tf} className="px-1.5 py-2 text-right text-zinc-300">
                  {r.range == null ? '—' : r.range.toFixed(2) + '%'}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      <div className="mx-5 mt-4 grid grid-cols-2 gap-2 text-[12px]">
        {[
          ['Объём 24ч', fmtUsd(ticker.vol24)],
          ['Макс / Мин 24ч', ticker.high && ticker.low ? `${fmtPrice(ticker.high)} / ${fmtPrice(ticker.low)}` : '—'],
          ['Фандинг', ticker.funding != null ? fmtPct(ticker.funding, 4) : '—'],
          ['Символ', ticker.symbol],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-[#1a1a24] bg-[#0e0e15] px-3 py-2">
            <div className="text-[10.5px] uppercase tracking-wider text-zinc-600">{k}</div>
            <div className="mono mt-0.5 truncate text-zinc-200">{v}</div>
          </div>
        ))}
      </div>

      {others.length > 0 && (
        <>
          <div className="label-caps mt-6 px-5">{ticker.base} на других биржах</div>
          <div className="mx-5 mb-6 mt-2 overflow-hidden rounded-lg border border-[#1d1d28]">
            {others.slice(0, 10).map((o) => (
              <button
                key={o.id}
                onClick={() => onSelect(o)}
                className="flex w-full items-center gap-2.5 border-b border-[#16161f] px-3 py-2 text-left text-[12px] last:border-0 hover:bg-white/[0.03]"
              >
                <ExDot ex={o.ex} />
                <span className="w-[88px] truncate text-zinc-300">{EX_BY_ID[o.ex].name}</span>
                <span className="w-9 text-zinc-600">{o.market}</span>
                <span className="mono ml-auto text-zinc-200">{fmtPrice(o.price)}</span>
                <span className="mono w-[58px] text-right text-zinc-500">{fmtUsd(o.vol24).replace('$', '')}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}
