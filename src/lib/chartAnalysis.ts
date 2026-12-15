import type { Candle } from './klines';
import type { BookLevel, OrderBook } from './orderbook';

export interface ChartOverlayColors {
  bidWall: string;
  askWall: string;
  globalTrend: string;
  localTrend: string;
  globalLevel: string;
  localLevel: string;
}

export interface ChartOverlaySettings {
  showWalls: boolean;
  showGlobalTrend: boolean;
  showLocalTrend: boolean;
  showGlobalLevels: boolean;
  showLocalLevels: boolean;
  colors: ChartOverlayColors;
}

export const DEFAULT_OVERLAY_COLORS: ChartOverlayColors = {
  bidWall: '#22c55e',
  askWall: '#ef4444',
  globalTrend: '#f59e0b',
  localTrend: '#38bdf8',
  globalLevel: '#a855f7',
  localLevel: '#22d3ee',
};

export const DEFAULT_OVERLAYS: ChartOverlaySettings = {
  showWalls: true,
  showGlobalTrend: true,
  showLocalTrend: true,
  showGlobalLevels: true,
  showLocalLevels: true,
  colors: DEFAULT_OVERLAY_COLORS,
};

/* ---------- утилиты ---------- */

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)));
  return s[idx];
}

function computeAtr(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const start = Math.max(1, candles.length - period * 2);
  const trs: number[] = [];
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].c;
    const tr = Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc));
    if (isFinite(tr) && tr > 0) trs.push(tr);
  }
  if (trs.length === 0) return 0;
  const tail = trs.slice(-period);
  return tail.reduce((s, v) => s + v, 0) / tail.length;
}

/* ---------- 1. Плотности в стакане (Order Book Walls) ---------- */

export interface OrderBookWall {
  side: 'bid' | 'ask';
  price: number;
  usd: number;
  qty: number;
  /** во сколько раз плотность превышает медианный уровень стакана */
  ratio: number;
  /** доля от общего объёма данной стороны в видимой глубине */
  share: number;
}

function clusterSide(
  levels: BookLevel[],
  side: 'bid' | 'ask',
  refPrice: number,
  bucketPct: number,
  maxWalls = 6,
): OrderBookWall[] {
  if (levels.length === 0 || refPrice <= 0) return [];
  const maxDistPct = 0.25;
  const filtered = levels.filter((l) => l.p > 0 && l.usd > 0 && Math.abs(l.p / refPrice - 1) <= maxDistPct);
  if (filtered.length < 3) return [];

  const step = refPrice * bucketPct;
  const buckets = new Map<number, { usd: number; qty: number; wPrice: number }>();
  let totalUsd = 0;

  for (const l of filtered) {
    const bi = Math.floor(l.p / step);
    const cur = buckets.get(bi);
    totalUsd += l.usd;
    if (cur) {
      cur.usd += l.usd;
      cur.qty += l.q;
      cur.wPrice += l.p * l.usd;
    } else {
      buckets.set(bi, { usd: l.usd, qty: l.q, wPrice: l.p * l.usd });
    }
  }

  const arr = Array.from(buckets.values()).map((b) => ({
    price: b.wPrice / b.usd,
    usd: b.usd,
    qty: b.qty,
  }));
  if (arr.length < 3 || totalUsd <= 0) return [];

  const usdVals = arr.map((x) => x.usd);
  const med = median(usdVals);
  const p75 = percentile(usdVals, 0.75);
  const threshold = Math.max(med * 2.8, p75 * 1.45, totalUsd * 0.015);

  const walls = arr
    .filter((b) => b.usd >= threshold)
    .map((b) => ({
      side,
      price: b.price,
      usd: b.usd,
      qty: b.qty,
      ratio: med > 0 ? b.usd / med : 1,
      share: b.usd / totalUsd,
    }))
    .sort((a, b) => b.usd - a.usd)
    .slice(0, maxWalls);

  return walls;
}

export function detectOrderBookWalls(book: OrderBook | null, refPrice: number): OrderBookWall[] {
  if (!book || refPrice <= 0) return [];
  const mid = book.mid > 0 ? book.mid : refPrice;
  const bestBid = book.bids[0]?.p ?? mid;
  const bestAsk = book.asks[0]?.p ?? mid;
  const spreadPct = mid > 0 ? Math.abs(bestAsk - bestBid) / mid : 0;
  // шаг кластеризации: объединяем близкие тики в одну плотность (~0.1%..0.25%)
  const bucketPct = Math.max(0.0008, Math.min(0.003, spreadPct * 2.5 || 0.001));

  const bids = clusterSide(book.bids, 'bid', mid, bucketPct, 6);
  const asks = clusterSide(book.asks, 'ask', mid, bucketPct, 6);
  return [...bids, ...asks];
}

/* ---------- 2. Глобальный и локальный тренды ---------- */

export type TrendDir = 'up' | 'down' | 'flat';

export interface TrendLine {
  scope: 'global' | 'local';
  startIdx: number;
  endIdx: number;
  startPrice: number;
  endPrice: number;
  /** половина ширины регрессионного канала (±σ) */
  stdDev: number;
  /** изменение линии тренда в % */
  changePct: number;
  /** коэффициент детерминации 0..1 */
  r2: number;
  dir: TrendDir;
}

function fitRegression(candles: Candle[], startIdx: number, endIdx: number, scope: 'global' | 'local'): TrendLine | null {
  const n = endIdx - startIdx + 1;
  if (n < 5) return null;

  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    const y = candles[startIdx + i].c;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;

  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const meanY = sumY / n;

  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const y = candles[startIdx + i].c;
    const fit = intercept + slope * i;
    const dy = y - meanY;
    const r = y - fit;
    ssTot += dy * dy;
    ssRes += r * r;
  }

  const startPrice = intercept;
  const endPrice = intercept + slope * (n - 1);
  if (!(startPrice > 0) || !(endPrice > 0)) return null;

  const stdDev = Math.sqrt(ssRes / n);
  const r2 = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 0;
  const changePct = (endPrice / startPrice - 1) * 100;
  const flatThreshold = scope === 'global' ? 0.8 : 0.35;
  const dir: TrendDir = Math.abs(changePct) < flatThreshold ? 'flat' : changePct > 0 ? 'up' : 'down';

  return {
    scope,
    startIdx,
    endIdx,
    startPrice,
    endPrice,
    stdDev,
    changePct,
    r2,
    dir,
  };
}

export interface ChartTrends {
  global: TrendLine | null;
  local: TrendLine | null;
}

export function computeTrends(candles: Candle[]): ChartTrends {
  const n = candles.length;
  if (n < 10) return { global: null, local: null };

  const global = fitRegression(candles, 0, n - 1, 'global');
  const localLen = Math.min(n, Math.min(50, Math.max(18, Math.floor(n * 0.24))));
  const local = n >= 16 && localLen < n * 0.85 ? fitRegression(candles, n - localLen, n - 1, 'local') : null;
  return { global, local };
}

/* ---------- 3. Глобальные и локальные уровни (S/R) ---------- */

export interface PriceLevel {
  scope: 'global' | 'local';
  price: number;
  touches: number;
  firstIdx: number;
  lastIdx: number;
  kind: 'support' | 'resistance';
  score: number;
}

interface Pivot {
  idx: number;
  price: number;
  weight: number;
}

function findPivots(candles: Candle[], startIdx: number, endIdx: number, radius: number): Pivot[] {
  const out: Pivot[] = [];
  const lo = Math.max(radius, startIdx);
  const hi = Math.min(candles.length - 1 - radius, endIdx);
  const n = candles.length;
  let avgVol = 0;
  let vc = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    if (candles[i].q > 0) {
      avgVol += candles[i].q;
      vc++;
    }
  }
  avgVol = vc > 0 ? avgVol / vc : 1;

  for (let i = lo; i <= hi; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - radius; j <= i + radius; j++) {
      if (j === i) continue;
      if (candles[j].h >= c.h) isHigh = false;
      if (candles[j].l <= c.l) isLow = false;
      if (!isHigh && !isLow) break;
    }
    const volBoost = avgVol > 0 ? Math.min(2, Math.max(0.7, c.q / avgVol)) : 1;
    const recency = 0.7 + 0.6 * ((i - startIdx) / Math.max(1, n - 1 - startIdx));
    if (isHigh) out.push({ idx: i, price: c.h, weight: volBoost * recency });
    if (isLow) out.push({ idx: i, price: c.l, weight: volBoost * recency });
  }
  return out;
}

function clusterLevels(
  pivots: Pivot[],
  tol: number,
  refPrice: number,
  scope: 'global' | 'local',
  maxLevels: number,
  excludePrices: number[] = [],
  excludeTol = 0,
): PriceLevel[] {
  if (pivots.length === 0 || refPrice <= 0) return [];
  const sorted = [...pivots].sort((a, b) => a.price - b.price);
  const groups: Pivot[][] = [];

  for (const p of sorted) {
    const lastG = groups[groups.length - 1];
    if (lastG) {
      const gAvg = lastG.reduce((s, x) => s + x.price, 0) / lastG.length;
      if (Math.abs(p.price - gAvg) <= tol) {
        lastG.push(p);
        continue;
      }
    }
    groups.push([p]);
  }

  const levels: PriceLevel[] = groups
    .map((g) => {
      const wSum = g.reduce((s, x) => s + x.weight, 0);
      const price = g.reduce((s, x) => s + x.price * x.weight, 0) / (wSum || 1);
      const firstIdx = Math.min(...g.map((x) => x.idx));
      const lastIdx = Math.max(...g.map((x) => x.idx));
      const touches = g.length;
      // бонус за множественные касания
      const touchScore = touches * touches * 0.6 + wSum;
      return {
        scope,
        price,
        touches,
        firstIdx,
        lastIdx,
        kind: (price >= refPrice ? 'resistance' : 'support') as 'support' | 'resistance',
        score: touchScore,
      };
    })
    .filter((lv) => !excludePrices.some((ep) => Math.abs(lv.price - ep) <= excludeTol));

  const minTouches = scope === 'global' ? 2 : 1;
  const preferred = levels.filter((l) => l.touches >= minTouches);
  const pool = preferred.length >= 2 ? preferred : levels;

  // балансируем: стараемся показать и поддержки, и сопротивления
  const supports = pool.filter((l) => l.kind === 'support').sort((a, b) => b.score - a.score);
  const resists = pool.filter((l) => l.kind === 'resistance').sort((a, b) => b.score - a.score);
  const half = Math.ceil(maxLevels / 2);
  const picked = [...supports.slice(0, half), ...resists.slice(0, half)];

  if (picked.length < maxLevels) {
    const used = new Set(picked);
    const rest = pool.filter((l) => !used.has(l)).sort((a, b) => b.score - a.score);
    picked.push(...rest.slice(0, maxLevels - picked.length));
  }

  return picked.sort((a, b) => b.price - a.price);
}

export interface ChartLevels {
  global: PriceLevel[];
  local: PriceLevel[];
}

export function computeLevels(candles: Candle[], refPrice: number): ChartLevels {
  const n = candles.length;
  if (n < 12 || refPrice <= 0) return { global: [], local: [] };

  const atr = computeAtr(candles, 14);
  const gTol = Math.max(atr * 0.55, refPrice * 0.0022);
  const lTol = Math.max(atr * 0.3, refPrice * 0.0012);

  // глобальные пивоты по всей загруженной истории + абсолютные High/Low
  const gPivots = findPivots(candles, 0, n - 1, Math.min(5, Math.max(3, Math.floor(n / 40))));
  let maxH = -Infinity;
  let maxHi = 0;
  let minL = Infinity;
  let minLi = 0;
  for (let i = 0; i < n; i++) {
    if (candles[i].h > maxH) {
      maxH = candles[i].h;
      maxHi = i;
    }
    if (candles[i].l < minL) {
      minL = candles[i].l;
      minLi = i;
    }
  }
  const hasHi = gPivots.some((p) => Math.abs(p.price - maxH) <= gTol * 0.5);
  const hasLo = gPivots.some((p) => Math.abs(p.price - minL) <= gTol * 0.5);
  if (!hasHi) gPivots.push({ idx: maxHi, price: maxH, weight: 2.2 });
  if (!hasLo) gPivots.push({ idx: minLi, price: minL, weight: 2.2 });

  const global = clusterLevels(gPivots, gTol, refPrice, 'global', 4);

  // локальные пивоты по последнему окну (~28% истории, 24..60 свечей)
  const localLen = Math.min(n, Math.min(60, Math.max(24, Math.floor(n * 0.28))));
  const localStart = n - localLen;
  const lPivots = findPivots(candles, localStart, n - 1, 2);
  const local = clusterLevels(
    lPivots,
    lTol,
    refPrice,
    'local',
    4,
    global.map((g) => g.price),
    Math.max(atr * 0.35, refPrice * 0.0018),
  );

  return { global, local };
}

/* ---------- форматирование цвета с прозрачностью ---------- */

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (!isFinite(n)) return `rgba(255,255,255,${alpha})`;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}
