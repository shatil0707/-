import { useEffect, useRef, useState } from 'react';
import type { Candle } from '../lib/klines';
import { fmtAxisPrice, fmtTime } from '../lib/format';

interface Props {
  candles: Candle[];
  height?: number;
}

const UP = '#26a69a';
const DOWN = '#ef5350';
const AXIS_W = 62;

export function CandleChart({ candles, height = 300 }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(400);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const visible = Math.max(30, Math.floor((width - AXIS_W) / 7));
  const data = candles.slice(-visible);
  const plotW = width - AXIS_W;
  const volH = height * 0.16;
  const plotH = height - volH - 6;
  const step = plotW / Math.max(1, data.length);
  const hoverIdx = hover ? Math.max(0, Math.min(data.length - 1, Math.floor(hover.x / step))) : data.length - 1;

  useEffect(() => {
    const c = cv.current;
    if (!c || data.length === 0) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = width * dpr;
    c.height = height * dpr;
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, width, height);

    let hi = -Infinity;
    let lo = Infinity;
    let vmax = 0;
    for (const k of data) {
      if (k.h > hi) hi = k.h;
      if (k.l < lo) lo = k.l;
      if (k.q > vmax) vmax = k.q;
    }
    const pad = (hi - lo) * 0.08 || hi * 0.001;
    hi += pad;
    lo -= pad;
    const y = (p: number) => 6 + ((hi - p) / (hi - lo)) * (plotH - 12);

    // сетка + шкала
    g.font = '10.5px ui-monospace, Menlo, Consolas, monospace';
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
      g.fillText(fmtAxisPrice(p, data[data.length - 1].c), plotW + 8, yy);
    }

    // объём
    for (let i = 0; i < data.length; i++) {
      const k = data[i];
      const x = i * step;
      const vh = vmax > 0 ? (k.q / vmax) * volH : 0;
      g.fillStyle = k.c >= k.o ? 'rgba(38,166,154,0.4)' : 'rgba(239,83,80,0.4)';
      g.fillRect(x + step * 0.15, height - vh, Math.max(1, step * 0.7), vh);
    }

    // свечи
    for (let i = 0; i < data.length; i++) {
      const k = data[i];
      const x = i * step + step / 2;
      const col = k.c >= k.o ? UP : DOWN;
      g.strokeStyle = col;
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, y(k.h));
      g.lineTo(Math.round(x) + 0.5, y(k.l));
      g.stroke();
      const top = y(Math.max(k.o, k.c));
      const bh = Math.max(1, Math.abs(y(k.o) - y(k.c)));
      const bw = Math.max(1, step * 0.7);
      g.fillRect(x - bw / 2, top, bw, bh);
    }

    // последняя цена
    const last = data[data.length - 1];
    const ly = Math.round(y(last.c)) + 0.5;
    g.setLineDash([2, 3]);
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.beginPath();
    g.moveTo(0, ly);
    g.lineTo(plotW, ly);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#4b45e0';
    g.fillRect(plotW, ly - 9, AXIS_W, 18);
    g.fillStyle = '#fff';
    g.fillText(fmtAxisPrice(last.c, last.c), plotW + 8, ly);

    // перекрестие
    if (hover) {
      const cx = Math.round(hoverIdx * step + step / 2) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.22)';
      g.beginPath();
      g.moveTo(cx, 0);
      g.lineTo(cx, height);
      g.stroke();
      if (hover.y < plotH) {
        g.beginPath();
        g.moveTo(0, hover.y + 0.5);
        g.lineTo(plotW, hover.y + 0.5);
        g.stroke();
        const p = hi - ((hover.y - 6) / (plotH - 12)) * (hi - lo);
        g.fillStyle = '#2b2b3c';
        g.fillRect(plotW, hover.y - 9, AXIS_W, 18);
        g.fillStyle = '#fff';
        g.fillText(fmtAxisPrice(p, last.c), plotW + 8, hover.y);
      }
    }
  }, [data, width, height, hover, hoverIdx, plotH, plotW, step, volH]);

  const k = data[hoverIdx];

  return (
    <div
      ref={wrap}
      className="relative overflow-hidden rounded-lg border border-[#1d1d28] bg-[#0a0a10]"
      style={{ height }}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - r.left;
        if (x > plotW) return setHover(null);
        setHover({ x, y: e.clientY - r.top });
      }}
      onMouseLeave={() => setHover(null)}
    >
      <canvas ref={cv} style={{ width, height }} className="block" />
      {k && (
        <div className="mono pointer-events-none absolute left-2.5 top-2 rounded bg-black/60 px-2 py-1 text-[10.5px] text-zinc-300">
          {fmtTime(k.t)} · O {fmtAxisPrice(k.o, k.c)} H {fmtAxisPrice(k.h, k.c)} L {fmtAxisPrice(k.l, k.c)} C{' '}
          <span className={k.c >= k.o ? 'text-emerald-400' : 'text-rose-400'}>{fmtAxisPrice(k.c, k.c)}</span>
        </div>
      )}
    </div>
  );
}
