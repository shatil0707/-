import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import type { Candle } from '../lib/klines';
import { fmtAxisPrice, fmtTime, fmtUsdShort } from '../lib/format';
import {
  DEFAULT_OVERLAYS,
  hexToRgba,
  type ChartLevels,
  type ChartOverlaySettings,
  type ChartTrends,
  type OrderBookWall,
  type TrendLine,
} from '../lib/chartAnalysis';

interface Props {
  candles: Candle[];
  height?: number;
  walls?: OrderBookWall[];
  trends?: ChartTrends;
  levels?: ChartLevels;
  overlays?: ChartOverlaySettings;
  resetKey?: string;
}

const UP = '#26a69a';
const DOWN = '#ef5350';
const AXIS_W = 64;
const TIME_H = 18;
const MIN_VISIBLE = 15;
const RIGHT_MARGIN_SLOTS = 8;

interface ViewState {
  visible: number | null;
  rightOffset: number;
  yScale: number;
  yPan: number;
}

const INIT_VIEW: ViewState = {
  visible: null,
  rightOffset: 0,
  yScale: 1,
  yPan: 0,
};

function fmtBarTime(ts: number, spanMs: number): string {
  if (spanMs > 30 * 3600_000) {
    const d = new Date(ts);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}.${mm} ${fmtTime(ts)}`;
  }
  return fmtTime(ts);
}

function drawPill(
  g: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  bg = 'rgba(10,10,16,0.85)',
  align: 'left' | 'right' = 'left',
  maxX = Infinity,
  minX = 0,
) {
  const tw = g.measureText(text).width;
  const pw = tw + 8;
  const ph = 14;
  let rx = align === 'left' ? x : x - pw;
  rx = Math.max(minX, Math.min(maxX - pw, rx));
  const ry = y - ph / 2;
  g.fillStyle = bg;
  g.fillRect(rx, ry, pw, ph);
  g.strokeStyle = hexToRgba(color, 0.45);
  g.lineWidth = 0.75;
  g.strokeRect(rx + 0.5, ry + 0.5, pw - 1, ph - 1);
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.fillText(text, rx + 4, y + 0.5);
}

export function CandleChart({
  candles,
  height = 300,
  walls = [],
  trends,
  levels,
  overlays = DEFAULT_OVERLAYS,
  resetKey,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const canvasSizeRef = useRef({ w: 0, h: 0, dpr: 0 });
  const [width, setWidth] = useState(400);
  const [hover, setHover] = useState<{ x: number; y: number; zone: 'plot' | 'axis' } | null>(null);
  const [view, setView] = useState<ViewState>(INIT_VIEW);
  const [dragging, setDragging] = useState<'plot' | 'axis' | null>(null);

  const prevLenRef = useRef(candles.length);
  const dragRef = useRef<{
    kind: 'plot' | 'axis';
    startX: number;
    startY: number;
    startOffset: number;
    startYScale: number;
    startYPan: number;
  } | null>(null);
  const pinchRef = useRef<{ dist: number; visible: number } | null>(null);

  // сброс масштаба при смене тикера или таймфрейма
  useEffect(() => {
    setView(INIT_VIEW);
    prevLenRef.current = candles.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  // если пользователь отмотал историю назад и пришли новые свечи — удерживаем позицию
  useEffect(() => {
    const prev = prevLenRef.current;
    prevLenRef.current = candles.length;
    if (prev > 0 && candles.length > prev) {
      const diff = candles.length - prev;
      setView((v) => (v.rightOffset > 0.5 ? { ...v, rightOffset: v.rightOffset + diff } : v));
    }
  }, [candles.length]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(160, el.clientWidth)));
    ro.observe(el);
    setWidth(Math.max(160, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  const plotW = Math.max(80, width - AXIS_W);
  const chartH = height - TIME_H;
  const volH = Math.round(chartH * 0.16);
  const plotH = chartH - volH - 6;

  const defaultVisible = useMemo(() => {
    const byW = Math.max(30, Math.floor(plotW / 7));
    return Math.max(Math.min(MIN_VISIBLE, candles.length), Math.min(candles.length || byW, byW));
  }, [plotW, candles.length]);

  const maxVisible = Math.max(MIN_VISIBLE, candles.length);
  const effVisible = Math.max(
    Math.min(MIN_VISIBLE, Math.max(1, candles.length)),
    Math.min(maxVisible, view.visible ?? defaultVisible),
  );

  const clampOffset = useCallback(
    (off: number, vis: number) => {
      const maxOff = Math.max(0, candles.length - Math.min(vis, MIN_VISIBLE));
      return Math.max(-RIGHT_MARGIN_SLOTS, Math.min(maxOff, off));
    },
    [candles.length],
  );

  const rightOffset = clampOffset(view.rightOffset, effVisible);
  const endSlot = candles.length - rightOffset;
  const startSlot = endSlot - effVisible;
  const step = plotW / Math.max(1, effVisible);

  const loIdx = Math.max(0, Math.floor(startSlot));
  const hiIdx = Math.min(candles.length - 1, Math.ceil(endSlot));

  const isZoomedOrPanned =
    view.visible !== null || Math.abs(rightOffset) > 0.2 || Math.abs(view.yScale - 1) > 0.02 || Math.abs(view.yPan) > 0.01;

  const zoomBy = useCallback(
    (factor: number, anchorRatio = 0.85) => {
      setView((v) => {
        const curVis = Math.max(
          Math.min(MIN_VISIBLE, Math.max(1, candles.length)),
          Math.min(maxVisible, v.visible ?? defaultVisible),
        );
        const nextVis = Math.max(
          Math.min(MIN_VISIBLE, Math.max(1, candles.length)),
          Math.min(maxVisible, curVis * factor),
        );
        const curOff = clampOffset(v.rightOffset, curVis);
        const curEnd = candles.length - curOff;
        const curStart = curEnd - curVis;
        const anchorIdx = curStart + anchorRatio * curVis;
        const nextEnd = anchorIdx + (1 - anchorRatio) * nextVis;
        const nextOff = clampOffset(candles.length - nextEnd, nextVis);
        return { ...v, visible: nextVis, rightOffset: nextOff };
      });
    },
    [candles.length, defaultVisible, maxVisible, clampOffset],
  );

  const resetView = useCallback(() => setView(INIT_VIEW), []);

  // колесо мыши с passive: false, чтобы не прокручивалась боковая панель
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (candles.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      if (x > plotW) {
        const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        setView((v) => ({ ...v, yScale: Math.max(0.3, Math.min(5, v.yScale * f)) }));
      } else {
        const ratio = Math.max(0, Math.min(1, x / plotW));
        const factor = e.deltaY < 0 ? 0.84 : 1.19;
        zoomBy(factor, ratio);
      }
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchRef.current = { dist: Math.hypot(dx, dy), visible: effVisible };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current && pinchRef.current.dist > 10) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (dist > 10) {
          const nextVis = Math.max(
            Math.min(MIN_VISIBLE, Math.max(1, candles.length)),
            Math.min(maxVisible, pinchRef.current.visible * (pinchRef.current.dist / dist)),
          );
          setView((v) => ({ ...v, visible: nextVis }));
        }
      }
    };
    const onTouchEnd = () => {
      pinchRef.current = null;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, [candles.length, plotW, zoomBy, effVisible, maxVisible]);

  // индекс свечи под курсором
  const hoverIdx = useMemo(() => {
    if (candles.length === 0) return -1;
    if (!hover || hover.zone !== 'plot') return candles.length - 1;
    const rawIdx = Math.floor(startSlot + hover.x / step);
    return Math.max(0, Math.min(candles.length - 1, rawIdx));
  }, [candles.length, hover, startSlot, step]);

  // отрисовка графика и всех оверлеев (без пересоздания GPU-буфера canvas на каждом кадре)
  useEffect(() => {
    const c = cv.current;
    if (!c || candles.length === 0) return;

    const rafId = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.max(1, Math.round(width * dpr));
      const targetH = Math.max(1, Math.round(height * dpr));
      const sz = canvasSizeRef.current;
      if (sz.w !== targetW || sz.h !== targetH || sz.dpr !== dpr) {
        c.width = targetW;
        c.height = targetH;
        sz.w = targetW;
        sz.h = targetH;
        sz.dpr = dpr;
      }
      const g = c.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = '#0a0a10';
      g.fillRect(0, 0, width, height);

    let rawHi = -Infinity;
    let rawLo = Infinity;
    let vmax = 0;
    for (let i = loIdx; i <= hiIdx; i++) {
      const k = candles[i];
      if (!k) continue;
      if (k.h > rawHi) rawHi = k.h;
      if (k.l < rawLo) rawLo = k.l;
      if (k.q > vmax) vmax = k.q;
    }
    if (!isFinite(rawHi) || !isFinite(rawLo)) {
      rawHi = candles[candles.length - 1].h;
      rawLo = candles[candles.length - 1].l;
    }

    const rawSpan = Math.max(rawHi - rawLo, rawHi * 0.002);
    const pad = rawSpan * 0.09;
    const baseSpan = rawSpan + pad * 2;
    const mid = (rawHi + rawLo) / 2;
    const shift = view.yPan * baseSpan;
    const half = (baseSpan / 2) / view.yScale;
    const hi = mid + shift + half;
    const lo = mid + shift - half;

    const y = (p: number) => 6 + ((hi - p) / (hi - lo)) * (plotH - 12);
    const xOf = (idx: number) => (idx - startSlot + 0.5) * step;

    const last = candles[candles.length - 1];
    const colors = overlays.colors;

    // 1. сетка и ценовая шкала
    g.font = '10px ui-monospace, Menlo, Consolas, monospace';
    g.textBaseline = 'middle';
    g.strokeStyle = 'rgba(255,255,255,0.045)';
    g.fillStyle = '#777a8c';
    g.lineWidth = 1;
    const ticks = 5;
    for (let i = 0; i < ticks; i++) {
      const p = lo + ((hi - lo) * (i + 0.5)) / ticks;
      const yy = Math.round(y(p)) + 0.5;
      g.beginPath();
      g.moveTo(0, yy);
      g.lineTo(plotW, yy);
      g.stroke();
      g.fillText(fmtAxisPrice(p, last.c), plotW + 6, yy);
    }

    // разделитель оси времени и ценовой оси
    g.strokeStyle = 'rgba(255,255,255,0.07)';
    g.beginPath();
    g.moveTo(plotW + 0.5, 0);
    g.lineTo(plotW + 0.5, chartH);
    g.moveTo(0, chartH + 0.5);
    g.lineTo(width, chartH + 0.5);
    g.stroke();

    // 2. подписи времени снизу
    const visSpanMs =
      hiIdx > loIdx ? Math.max(0, candles[hiIdx].t - candles[loIdx].t) : 0;
    const timeTickCount = Math.max(2, Math.min(5, Math.floor(plotW / 86)));
    g.fillStyle = '#6c6f82';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let i = 0; i < timeTickCount; i++) {
      const frac = (i + 0.5) / timeTickCount;
      const idx = Math.round(startSlot + frac * effVisible);
      if (idx < 0 || idx >= candles.length) continue;
      const xx = xOf(idx);
      if (xx < 22 || xx > plotW - 22) continue;
      g.fillText(fmtBarTime(candles[idx].t, visSpanMs), xx, chartH + TIME_H / 2 + 0.5);
    }
    g.textAlign = 'left';

    // 3. область графика с обрезкой
    g.save();
    g.beginPath();
    g.rect(0, 0, plotW, chartH);
    g.clip();

    // 3a. лёгкий канал глобального тренда (фон)
    if (overlays.showGlobalTrend && trends?.global && trends.global.stdDev > 0) {
      const tr = trends.global;
      const x1 = xOf(tr.startIdx);
      const x2 = xOf(tr.endIdx);
      const band = tr.stdDev * 1.2;
      g.fillStyle = hexToRgba(colors.globalTrend, 0.045);
      g.beginPath();
      g.moveTo(x1, y(tr.startPrice + band));
      g.lineTo(x2, y(tr.endPrice + band));
      g.lineTo(x2, y(tr.endPrice - band));
      g.lineTo(x1, y(tr.startPrice - band));
      g.closePath();
      g.fill();

      g.setLineDash([2, 4]);
      g.strokeStyle = hexToRgba(colors.globalTrend, 0.25);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x1, y(tr.startPrice + band));
      g.lineTo(x2, y(tr.endPrice + band));
      g.moveTo(x1, y(tr.startPrice - band));
      g.lineTo(x2, y(tr.endPrice - band));
      g.stroke();
      g.setLineDash([]);
    }

    // 3b. плотности в стакане (Bid / Ask)
    const aboveWalls: OrderBookWall[] = [];
    const belowWalls: OrderBookWall[] = [];
    if (overlays.showWalls && walls.length > 0) {
      const maxUsd = Math.max(...walls.map((w) => w.usd), 1);
      g.font = '9.5px ui-monospace, Menlo, Consolas, monospace';
      for (const w of walls) {
        if (w.price > hi) {
          aboveWalls.push(w);
          continue;
        }
        if (w.price < lo) {
          belowWalls.push(w);
          continue;
        }
        const wy = y(w.price);
        const isHovered = hover?.zone === 'plot' && Math.abs(hover.y - wy) <= 6;
        const col = w.side === 'bid' ? colors.bidWall : colors.askWall;
        const barW = Math.max(22, plotW * 0.34 * (w.usd / maxUsd));
        const barH = Math.max(4, Math.min(11, 4 + (w.usd / maxUsd) * 6));

        // горизонтальная зона плотности у правого края
        g.fillStyle = hexToRgba(col, isHovered ? 0.42 : 0.24);
        g.fillRect(plotW - barW, wy - barH / 2, barW, barH);
        g.fillStyle = hexToRgba(col, isHovered ? 0.9 : 0.72);
        g.fillRect(plotW - 2.5, wy - barH / 2, 2.5, barH);

        // тонкая направляющая через весь график
        g.setLineDash([4, 4]);
        g.strokeStyle = hexToRgba(col, isHovered ? 0.78 : 0.36);
        g.lineWidth = isHovered ? 1.3 : 1;
        g.beginPath();
        g.moveTo(0, Math.round(wy) + 0.5);
        g.lineTo(plotW, Math.round(wy) + 0.5);
        g.stroke();
        g.setLineDash([]);

        // подпись объёма и силы плотности
        const label = `${fmtUsdShort(w.usd)} · ×${w.ratio.toFixed(1)}`;
        const lw = g.measureText(label).width;
        const lx = Math.max(4, plotW - barW - lw - 6);
        if (wy > 28 && wy < plotH - 8) {
          g.fillStyle = isHovered ? 'rgba(10,10,16,0.92)' : 'rgba(10,10,16,0.68)';
          g.fillRect(lx - 2, wy - 6, lw + 4, 12);
          g.fillStyle = hexToRgba(col, isHovered ? 1 : 0.92);
          g.textBaseline = 'middle';
          g.fillText(label, lx, wy + 0.5);
        }
      }
    }

    // 3c. гистограмма объёма
    for (let i = loIdx; i <= hiIdx; i++) {
      const k = candles[i];
      if (!k) continue;
      const x = (i - startSlot) * step;
      const vh = vmax > 0 ? (k.q / vmax) * volH : 0;
      g.fillStyle = k.c >= k.o ? 'rgba(38,166,154,0.4)' : 'rgba(239,83,80,0.4)';
      g.fillRect(x + step * 0.15, chartH - vh, Math.max(1, step * 0.7), vh);
    }

    // 3d. глобальные и локальные уровни (S/R)
    g.font = '9.5px ui-monospace, Menlo, Consolas, monospace';
    if (overlays.showGlobalLevels && levels?.global.length) {
      for (const lv of levels.global) {
        if (lv.price < lo || lv.price > hi) continue;
        const ly = Math.round(y(lv.price)) + 0.5;
        const isHovered = hover?.zone === 'plot' && Math.abs(hover.y - ly) <= 5;
        g.setLineDash([7, 4]);
        g.strokeStyle = hexToRgba(colors.globalLevel, isHovered ? 1 : 0.78);
        g.lineWidth = isHovered ? 1.8 : 1.3;
        g.beginPath();
        g.moveTo(0, ly);
        g.lineTo(plotW, ly);
        g.stroke();
        g.setLineDash([]);
        if (ly > 28 && ly < plotH - 8) {
          drawPill(
            g,
            lv.touches > 1 ? `Г ×${lv.touches}` : 'Г',
            4,
            ly,
            colors.globalLevel,
            'rgba(10,10,16,0.82)',
            'left',
            plotW - 4,
            2,
          );
        }
      }
    }

    if (overlays.showLocalLevels && levels?.local.length) {
      for (const lv of levels.local) {
        if (lv.price < lo || lv.price > hi) continue;
        const ly = Math.round(y(lv.price)) + 0.5;
        const startX = Math.max(0, xOf(lv.firstIdx) - step / 2);
        const isHovered = hover?.zone === 'plot' && Math.abs(hover.y - ly) <= 5;
        g.setLineDash([2, 3]);
        g.strokeStyle = hexToRgba(colors.localLevel, isHovered ? 1 : 0.74);
        g.lineWidth = isHovered ? 1.6 : 1.1;
        g.beginPath();
        g.moveTo(startX, ly);
        g.lineTo(plotW, ly);
        g.stroke();
        g.setLineDash([]);
        if (ly > 28 && ly < plotH - 8 && startX < plotW - 44) {
          drawPill(
            g,
            lv.touches > 1 ? `Л ×${lv.touches}` : 'Л',
            startX + 4,
            ly,
            colors.localLevel,
            'rgba(10,10,16,0.8)',
            'left',
            plotW - 4,
            2,
          );
        }
      }
    }

    // 3e. свечи
    const bw = Math.max(1, step * 0.7);
    for (let i = loIdx; i <= hiIdx; i++) {
      const k = candles[i];
      if (!k) continue;
      const cx = xOf(i);
      const col = k.c >= k.o ? UP : DOWN;
      g.strokeStyle = col;
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(Math.round(cx) + 0.5, y(k.h));
      g.lineTo(Math.round(cx) + 0.5, y(k.l));
      g.stroke();
      const top = y(Math.max(k.o, k.c));
      const bh = Math.max(1, Math.abs(y(k.o) - y(k.c)));
      g.fillRect(cx - bw / 2, top, bw, bh);
    }

    // 3f. линии глобального и локального трендов
    const drawTrend = (tr: TrendLine, col: string, dash: number[], lw: number, labelPrefix: string) => {
      const x1 = xOf(tr.startIdx);
      const y1 = y(tr.startPrice);
      const x2 = xOf(tr.endIdx);
      const y2 = y(tr.endPrice);

      g.save();
      g.setLineDash(dash);
      g.strokeStyle = hexToRgba(col, 0.92);
      g.lineWidth = lw;
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
      g.setLineDash([]);

      // стрелка направления в конечной точке
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const al = 6;
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(x2, y2);
      g.lineTo(x2 - al * Math.cos(ang - 0.45), y2 - al * Math.sin(ang - 0.45));
      g.lineTo(x2 - al * Math.cos(ang + 0.45), y2 - al * Math.sin(ang + 0.45));
      g.closePath();
      g.fill();

      // компактная метка тренда
      const arrow = tr.dir === 'up' ? '↑' : tr.dir === 'down' ? '↓' : '→';
      const sign = tr.changePct > 0 ? '+' : '';
      const txt = `${labelPrefix} ${arrow} ${sign}${tr.changePct.toFixed(1)}%`;
      g.font = '9.5px ui-monospace, Menlo, Consolas, monospace';
      const ly = Math.max(34, Math.min(plotH - 12, y2 + (tr.scope === 'global' ? -13 : 13)));
      drawPill(g, txt, x2 - 4, ly, col, 'rgba(10,10,16,0.88)', 'right', plotW - 4, 4);
      g.restore();
    };

    if (overlays.showGlobalTrend && trends?.global) {
      drawTrend(trends.global, colors.globalTrend, [6, 4], 1.8, 'Г');
    }
    if (overlays.showLocalTrend && trends?.local) {
      drawTrend(trends.local, colors.localTrend, [], 1.7, 'Л');
    }

    // 3g. линия последней цены
    const ly = Math.round(y(last.c)) + 0.5;
    if (ly >= 0 && ly <= chartH) {
      g.setLineDash([2, 3]);
      g.strokeStyle = 'rgba(255,255,255,0.55)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, ly);
      g.lineTo(plotW, ly);
      g.stroke();
      g.setLineDash([]);
    }

    // 3h. перекрестие
    if (hover && hover.zone === 'plot' && hoverIdx >= 0) {
      const cx = Math.round(xOf(hoverIdx)) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.22)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cx, 0);
      g.lineTo(cx, chartH);
      g.stroke();
      if (hover.y < plotH) {
        g.beginPath();
        g.moveTo(0, hover.y + 0.5);
        g.lineTo(plotW, hover.y + 0.5);
        g.stroke();
      }
    }

    g.restore();

    // 4. индикаторы ближайших плотностей за пределами видимого диапазона Y
    if (overlays.showWalls) {
      g.font = '9.5px ui-monospace, Menlo, Consolas, monospace';
      if (aboveWalls.length > 0) {
        const nearest = aboveWalls.sort((a, b) => a.price - b.price)[0];
        const col = nearest.side === 'bid' ? colors.bidWall : colors.askWall;
        drawPill(
          g,
          `▲ ${fmtUsdShort(nearest.usd)} @ ${fmtAxisPrice(nearest.price, last.c)}`,
          plotW - 6,
          30,
          col,
          'rgba(10,10,16,0.9)',
          'right',
          plotW - 4,
          4,
        );
      }
      if (belowWalls.length > 0) {
        const nearest = belowWalls.sort((a, b) => b.price - a.price)[0];
        const col = nearest.side === 'bid' ? colors.bidWall : colors.askWall;
        drawPill(
          g,
          `▼ ${fmtUsdShort(nearest.usd)} @ ${fmtAxisPrice(nearest.price, last.c)}`,
          plotW - 6,
          plotH - 8,
          col,
          'rgba(10,10,16,0.9)',
          'right',
          plotW - 4,
          4,
        );
      }
    }

    // 5. теги на правой ценовой шкале
    g.font = '10px ui-monospace, Menlo, Consolas, monospace';
    g.textBaseline = 'middle';
    const clampedLastY = Math.max(9, Math.min(chartH - 9, ly));
    g.fillStyle = '#4b45e0';
    g.fillRect(plotW, clampedLastY - 9, AXIS_W, 18);
    g.fillStyle = '#fff';
    g.fillText(fmtAxisPrice(last.c, last.c), plotW + 6, clampedLastY);

    if (hover && hover.zone === 'plot' && hover.y < plotH) {
      const p = hi - ((hover.y - 6) / (plotH - 12)) * (hi - lo);
      g.fillStyle = '#2b2b3c';
      g.fillRect(plotW, hover.y - 9, AXIS_W, 18);
      g.fillStyle = '#fff';
      g.fillText(fmtAxisPrice(p, last.c), plotW + 6, hover.y);
    }

    // подпись времени у перекрестия снизу
    if (hover && hover.zone === 'plot' && hoverIdx >= 0 && candles[hoverIdx]) {
      const cx = Math.max(26, Math.min(plotW - 26, xOf(hoverIdx)));
      const tStr = fmtBarTime(candles[hoverIdx].t, visSpanMs);
      const tw = g.measureText(tStr).width + 10;
      g.fillStyle = '#2b2b3c';
      g.fillRect(cx - tw / 2, chartH + 1, tw, TIME_H - 2);
      g.fillStyle = '#fff';
      g.textAlign = 'center';
      g.fillText(tStr, cx, chartH + TIME_H / 2 + 0.5);
      g.textAlign = 'left';
    }
    });

    return () => cancelAnimationFrame(rafId);
  }, [
    candles,
    width,
    height,
    chartH,
    plotW,
    plotH,
    volH,
    loIdx,
    hiIdx,
    startSlot,
    effVisible,
    step,
    view.yScale,
    view.yPan,
    hover,
    hoverIdx,
    walls,
    trends,
    levels,
    overlays,
  ]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || candles.length === 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const kind: 'plot' | 'axis' = x > plotW ? 'axis' : 'plot';
    dragRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      startOffset: rightOffset,
      startYScale: view.yScale,
      startYPan: view.yPan,
    };
    setDragging(kind);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;

    const dr = dragRef.current;
    if (dr) {
      if (pinchRef.current) return;
      const dx = e.clientX - dr.startX;
      const dy = e.clientY - dr.startY;
      if (dr.kind === 'axis') {
        const nextScale = Math.max(0.3, Math.min(5, dr.startYScale * Math.exp(-dy * 0.008)));
        setView((v) => ({ ...v, yScale: nextScale }));
      } else {
        const nextOff = clampOffset(dr.startOffset + dx / step, effVisible);
        const allowYPan = dr.startYScale !== 1 || e.shiftKey;
        const nextYPan = allowYPan
          ? Math.max(-2, Math.min(2, dr.startYPan + (dy / Math.max(1, plotH)) / dr.startYScale))
          : dr.startYPan;
        setView((v) => ({ ...v, rightOffset: nextOff, yPan: nextYPan }));
      }
      return;
    }

    setHover({ x, y, zone: x > plotW ? 'axis' : 'plot' });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      setDragging(null);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    if (x > plotW) {
      setView((v) => ({ ...v, yScale: 1, yPan: 0 }));
    } else {
      resetView();
    }
  };

  const k = hoverIdx >= 0 ? candles[hoverIdx] : undefined;
  const cursorCls =
    dragging === 'axis' || (!dragging && hover?.zone === 'axis')
      ? 'cursor-ns-resize'
      : dragging === 'plot'
        ? 'cursor-grabbing'
        : 'cursor-crosshair';

  const zBtn =
    'flex h-5 w-5 items-center justify-center rounded border border-white/10 bg-[#0e0e16]/85 text-zinc-400 transition-colors hover:border-white/25 hover:text-white';

  return (
    <div
      ref={wrap}
      className={`relative select-none overflow-hidden rounded-lg border border-[#1d1d28] bg-[#0a0a10] touch-none ${cursorCls}`}
      style={{ height }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        if (!dragRef.current) setHover(null);
      }}
      onDoubleClick={onDoubleClick}
    >
      <canvas ref={cv} style={{ width, height }} className="block" />

      {k && (
        <div className="mono pointer-events-none absolute left-2 top-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-zinc-300">
          {fmtTime(k.t)} · O {fmtAxisPrice(k.o, k.c)} H {fmtAxisPrice(k.h, k.c)} L {fmtAxisPrice(k.l, k.c)} C{' '}
          <span className={k.c >= k.o ? 'text-emerald-400' : 'text-rose-400'}>{fmtAxisPrice(k.c, k.c)}</span>
        </div>
      )}

      {/* Компактные кнопки масштаба */}
      <div
        className="absolute left-1.5 flex items-center gap-1"
        style={{ bottom: TIME_H + 5 }}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button type="button" onClick={() => zoomBy(1.28, 0.9)} className={zBtn} title="Отдалить">
          <Minus size={11} />
        </button>
        <button type="button" onClick={() => zoomBy(0.78, 0.9)} className={zBtn} title="Приблизить">
          <Plus size={11} />
        </button>
        {isZoomedOrPanned && (
          <button type="button" onClick={resetView} className={zBtn} title="Сбросить масштаб">
            <RotateCcw size={10} />
          </button>
        )}
      </div>
    </div>
  );
}
