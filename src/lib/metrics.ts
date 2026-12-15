import type { CustomFilter, FilterState, MetricId, TF, Ticker } from '../types';
import { fmtPct, fmtPrice, fmtUsdShort, fmtX, parseNum } from './format';

export interface MetricDef {
  id: MetricId;
  label: string;
  /** зависит ли от таймфрейма */
  tf: boolean;
  /** допустим 24ч (для всплеска — нет) */
  tf24: boolean;
  forSize: boolean;
}

export const METRICS: MetricDef[] = [
  { id: 'surge', label: 'Всплеск объёма', tf: true, tf24: false, forSize: true },
  { id: 'vol', label: 'Объём ($)', tf: false, tf24: true, forSize: true },
  { id: 'chg', label: 'Изменение цены', tf: true, tf24: true, forSize: false },
  { id: 'absChg', label: 'Изменение цены (модуль)', tf: true, tf24: true, forSize: true },
  { id: 'range', label: 'Волатильность (диапазон 24ч)', tf: false, tf24: true, forSize: true },
  { id: 'funding', label: 'Фандинг', tf: false, tf24: true, forSize: false },
  { id: 'price', label: 'Цена', tf: false, tf24: true, forSize: false },
];

export const METRIC_BY_ID = Object.fromEntries(METRICS.map((m) => [m.id, m])) as Record<MetricId, MetricDef>;

export function metricValue(t: Ticker, m: MetricId, tf: TF): number | null {
  switch (m) {
    case 'vol':
      return t.vol24;
    case 'price':
      return t.price;
    case 'surge':
      return tf === '24h' ? null : (t.tfm?.[tf]?.surge ?? null);
    case 'chg':
      return tf === '24h' ? t.chg24 : (t.tfm?.[tf]?.chg ?? null);
    case 'absChg': {
      const v = tf === '24h' ? t.chg24 : (t.tfm?.[tf]?.chg ?? null);
      return v == null ? null : Math.abs(v);
    }
    case 'range':
      return t.high && t.low && t.low > 0 ? ((t.high - t.low) / t.low) * 100 : null;
    case 'funding':
      return t.funding ?? null;
  }
}

export function formatMetric(m: MetricId, v: number | null): string {
  if (v == null) return '—';
  switch (m) {
    case 'surge':
      return fmtX(v);
    case 'vol':
      return fmtUsdShort(v);
    case 'chg':
      return fmtPct(v);
    case 'absChg':
      return fmtPct(v, 2, false);
    case 'range':
      return fmtPct(v, 1, false);
    case 'funding':
      return fmtPct(v, 4);
    case 'price':
      return fmtPrice(v);
  }
}

/* ------------------------------ цвета ------------------------------ */

const hex = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
function mix(a: string, b: string, t: number): string {
  const x = hex(a);
  const y = hex(b);
  const k = Math.max(0, Math.min(1, t));
  return `rgb(${Math.round(x[0] + (y[0] - x[0]) * k)},${Math.round(x[1] + (y[1] - x[1]) * k)},${Math.round(x[2] + (y[2] - x[2]) * k)})`;
}

const SAT: Record<TF, number> = { '1m': 1, '5m': 2, '15m': 3, '30m': 4, '1h': 5, '4h': 8, '24h': 12 };
const NEUTRAL = '#26262e';
export const EMPTY_TILE = '#1a1a21';

export function tileColor(m: MetricId, v: number | null, tf: TF): string {
  if (v == null) return EMPTY_TILE;
  switch (m) {
    case 'surge': {
      // олива -> зелёный (лог-шкала до ×20)
      const t = Math.log10(Math.max(1, v)) / Math.log10(20);
      return t < 0.5 ? mix('#4a4812', '#3b6a16', t * 2) : mix('#3b6a16', '#128a3d', (t - 0.5) * 2);
    }
    case 'chg': {
      const t = Math.max(-1, Math.min(1, v / SAT[tf]));
      return t >= 0 ? mix(NEUTRAL, '#16883f', t) : mix(NEUTRAL, '#b32828', -t);
    }
    case 'absChg':
      return mix('#3a3a1a', '#c2410c', v / (SAT[tf] * 1.2));
    case 'funding': {
      const t = Math.max(-1, Math.min(1, v / 0.1));
      return t >= 0 ? mix(NEUTRAL, '#16883f', t) : mix(NEUTRAL, '#b32828', -t);
    }
    case 'vol': {
      const t = (Math.log10(Math.max(1e5, v)) - 5) / 5;
      return mix('#20263a', '#4338ca', t);
    }
    case 'range':
      return mix('#2d2d22', '#c2410c', v / 30);
    case 'price':
      return NEUTRAL;
  }
}

/* ------------------------------ фильтры ------------------------------ */

export function passCustom(t: Ticker, f: CustomFilter): boolean {
  if (!f.enabled) return true;
  const min = parseNum(f.min);
  const max = parseNum(f.max);
  if (min == null && max == null) return true;
  const v = metricValue(t, f.metric, f.tf);
  if (v == null) return false;
  if (min != null && v < min) return false;
  if (max != null && v > max) return false;
  return true;
}

export interface FilterCtx {
  favs: Set<string>;
  black: Set<string>;
  top3Bases: Set<string>;
}

export function applyFilters(all: Ticker[], f: FilterState, c: FilterCtx): Ticker[] {
  const q = f.search.trim().toUpperCase();
  const exSet = new Set(f.exchanges);
  const active = f.custom.filter((x) => x.enabled);
  const useUnique = f.uniqueOnly && c.top3Bases.size > 0;
  return all.filter((t) => {
    if (!exSet.has(t.ex)) return false;
    if (f.market !== 'ALL' && t.market !== f.market) return false;
    if (q && !t.base.includes(q) && !t.symbol.toUpperCase().includes(q)) return false;
    if (f.onlyFav && !c.favs.has(t.id)) return false;
    if (f.hideBlack && c.black.has(t.base)) return false;
    if (useUnique && c.top3Bases.has(t.base)) return false;
    for (const cf of active) if (!passCustom(t, cf)) return false;
    return true;
  });
}

export const PRESETS: { id: string; label: string; hint: string; filters: Omit<CustomFilter, 'id' | 'enabled'>[] }[] = [
  { id: 'liquid', label: 'Ликвидные', hint: 'Объём 24ч ≥ $50M', filters: [{ metric: 'vol', tf: '24h', min: '50m', max: '' }] },
  { id: 'surge', label: 'Всплеск объёма', hint: 'Всплеск 5м ≥ ×3 (нужна история)', filters: [{ metric: 'surge', tf: '5m', min: '3', max: '' }] },
  { id: 'volatile', label: 'Волатильные', hint: 'Диапазон 24ч ≥ 10%', filters: [{ metric: 'range', tf: '24h', min: '10', max: '' }, { metric: 'vol', tf: '24h', min: '1m', max: '' }] },
  { id: 'pump', label: 'Памп 15м', hint: 'Рост за 15м ≥ +3% (нужна история)', filters: [{ metric: 'chg', tf: '15m', min: '3', max: '' }] },
  { id: 'dump', label: 'Дамп 15м', hint: 'Падение за 15м ≤ −3% (нужна история)', filters: [{ metric: 'chg', tf: '15m', min: '', max: '-3' }] },
  { id: 'funding', label: 'Финансирование < −0,02%', hint: 'Фандинг ≤ −0,02%', filters: [{ metric: 'funding', tf: '24h', min: '', max: '-0.02' }] },
  { id: 'natr', label: 'Расширение NATR', hint: 'Диапазон 24ч ≥ 15% при объёме ≥ $5M', filters: [{ metric: 'range', tf: '24h', min: '15', max: '' }, { metric: 'vol', tf: '24h', min: '5m', max: '' }] },
];
