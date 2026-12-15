import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../utils/cn';
import { EX_BY_ID } from '../lib/exchanges';
import { METRICS, METRIC_BY_ID, formatMetric, metricValue, tileColor } from '../lib/metrics';
import { squarify } from '../lib/treemap';
import { fmtPrice } from '../lib/format';
import type { MetricId, TF, Ticker } from '../types';
import { TFS, TF_LABEL } from '../types';

export interface MapSettings {
  sizeM: MetricId;
  sizeTf: TF;
  colorM: MetricId;
  colorTf: TF;
}

interface Props {
  tickers: Ticker[];
  settings: MapSettings;
  setSettings: (s: MapSettings) => void;
  selectedId: string | null;
  onSelect: (t: Ticker) => void;
  historyMinutes: number;
  usingDemo: boolean;
}

const MAX_TILES = 220;

function MetricPicker({
  label,
  metrics,
  m,
  tf,
  onChange,
}: {
  label: string;
  metrics: typeof METRICS;
  m: MetricId;
  tf: TF;
  onChange: (m: MetricId, tf: TF) => void;
}) {
  const def = METRIC_BY_ID[m];
  const tfs = TFS.filter((t) => def.tf24 || t !== '24h');
  return (
    <div className="flex items-center gap-2.5">
      <span className="label-caps">{label}</span>
      <select
        className="field h-8 w-[196px] px-3 text-[12.5px]"
        value={m}
        onChange={(e) => {
          const nm = e.target.value as MetricId;
          const d = METRIC_BY_ID[nm];
          onChange(nm, d.tf ? (tf === '24h' && !d.tf24 ? '5m' : tf) : tf);
        }}
      >
        {metrics.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      {def.tf && (
        <div className="flex gap-1">
          {tfs.map((t) => (
            <button
              key={t}
              onClick={() => onChange(m, t)}
              className={cn(
                'rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors',
                tf === t ? 'bg-[#5046e5] text-white' : 'text-zinc-500 hover:bg-white/5 hover:text-zinc-200',
              )}
            >
              {TF_LABEL[t]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface TileData {
  t: Ticker;
  size: number;
  color: string;
  label: string;
}

const Tile = memo(function Tile({
  d,
  x,
  y,
  w,
  h,
  selected,
  onSelect,
}: {
  d: TileData;
  x: number;
  y: number;
  w: number;
  h: number;
  selected: boolean;
  onSelect: (t: Ticker) => void;
}) {
  const showName = w > 26 && h > 16;
  const fs = Math.max(8, Math.min(40, Math.min(w / (d.t.base.length * 0.62), h / 2.2)));
  const small = Math.max(8, Math.min(14, fs * 0.55));
  const lines = {
    metric: h > fs + small + 10 && w > 40,
    price: h > fs + small * 2 + 14 && w > 56,
    ex: h > fs + small * 3 + 18 && w > 80,
  };
  return (
    <button
      onClick={() => onSelect(d.t)}
      title={`${d.t.base} · ${EX_BY_ID[d.t.ex].name} ${d.t.market}\n${d.label}\n${fmtPrice(d.t.price)}`}
      className={cn(
        'absolute flex flex-col items-center justify-center overflow-hidden border border-[#08080c] text-center transition-[filter] hover:brightness-125 focus:outline-none',
        selected && 'z-10 ring-2 ring-inset ring-white/80',
      )}
      style={{ left: x, top: y, width: w, height: h, background: d.color }}
    >
      {showName && (
        <>
          <span className="max-w-full truncate px-1 font-bold leading-none text-white/55" style={{ fontSize: fs }}>
            {d.t.base}
          </span>
          {lines.metric && (
            <span className="mono mt-1 font-semibold leading-none text-white/50" style={{ fontSize: small }}>
              {d.label}
            </span>
          )}
          {lines.price && (
            <span className="mono mt-1 leading-none text-white/30" style={{ fontSize: Math.max(8, small - 2) }}>
              {fmtPrice(d.t.price)}
            </span>
          )}
          {lines.ex && (
            <span className="mt-1 max-w-full truncate px-1 text-[9px] uppercase leading-none tracking-wider text-white/25">
              {EX_BY_ID[d.t.ex].name} · {d.t.market}
            </span>
          )}
        </>
      )}
    </button>
  );
});

export function MapView({ tickers, settings, setSettings, selectedId, onSelect, historyMinutes, usingDemo }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const { sizeM, sizeTf, colorM, colorTf } = settings;

  const tiles = useMemo(() => {
    const items: { value: number; data: TileData }[] = [];
    for (const t of tickers) {
      const sv = metricValue(t, sizeM, sizeTf);
      if (sv == null || !(sv > 0)) continue;
      const cv = metricValue(t, colorM, colorTf);
      items.push({
        value: sv,
        data: { t, size: sv, color: tileColor(colorM, cv, colorTf), label: formatMetric(colorM, cv) },
      });
    }
    items.sort((a, b) => b.value - a.value);
    const top = items.slice(0, MAX_TILES);
    // сглаживание: степень <1, чтобы гиганты не съедали карту целиком (объём — сильнее)
    const pw = sizeM === 'vol' ? 0.5 : sizeM === 'range' ? 0.8 : 0.9;
    const damp = top.map((i) => ({ ...i, value: Math.pow(i.value, pw) }));
    return { count: items.length, rects: squarify(damp, { x: 0, y: 0, w: size.w, h: size.h }) };
  }, [tickers, sizeM, sizeTf, colorM, colorTf, size]);

  const needsHistory = (METRIC_BY_ID[sizeM].tf && sizeTf !== '24h') || (METRIC_BY_ID[colorM].tf && colorTf !== '24h');

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b border-[#1a1a24] bg-[#09090e] px-4 py-2.5">
        <MetricPicker
          label="Размер"
          metrics={METRICS.filter((m) => m.forSize)}
          m={sizeM}
          tf={sizeTf}
          onChange={(m, tf) => setSettings({ ...settings, sizeM: m, sizeTf: tf })}
        />
        <MetricPicker
          label="Цвет"
          metrics={METRICS.filter((m) => m.id !== 'price')}
          m={colorM}
          tf={colorTf}
          onChange={(m, tf) => setSettings({ ...settings, colorM: m, colorTf: tf })}
        />
        {needsHistory && !usingDemo && (
          <span className="ml-auto text-[11.5px] text-zinc-500">
            История: <b className="text-zinc-300">{historyMinutes.toFixed(0)} мин</b>
            {historyMinutes < TF_NEED(sizeM, sizeTf, colorM, colorTf) && ' · метрики по короткому ТФ копятся'}
          </span>
        )}
      </div>

      <div ref={boxRef} className="relative min-h-0 flex-1 overflow-hidden bg-[#08080c]">
        {tiles.rects.map((r) => (
          <Tile
            key={r.data.t.id}
            d={r.data}
            x={r.x}
            y={r.y}
            w={r.w}
            h={r.h}
            selected={r.data.t.id === selectedId}
            onSelect={onSelect}
          />
        ))}
        {tiles.count === 0 && (
          <div className="absolute inset-0 flex items-center justify-center p-8 text-center">
            <div className="max-w-sm">
              <div className="text-[15px] font-semibold text-zinc-300">Нет данных для карты</div>
              <p className="mt-2 text-[13px] leading-relaxed text-zinc-500">
                {needsHistory
                  ? 'Метрики по коротким таймфреймам считаются по накопленной истории обновлений. Подождите несколько минут или выберите «24ч» / «Объём ($)».'
                  : 'Ничего не подходит под текущие фильтры. Ослабьте фильтры слева.'}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TF_NEED(a: MetricId, atf: TF, b: MetricId, btf: TF): number {
  const mins: Record<TF, number> = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '24h': 0 };
  let n = 0;
  if (METRIC_BY_ID[a].tf) n = Math.max(n, mins[atf]);
  if (METRIC_BY_ID[b].tf) n = Math.max(n, mins[btf]);
  return n;
}
