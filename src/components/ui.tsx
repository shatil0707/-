import { useMemo } from 'react';
import { cn } from '../utils/cn';
import { EX_BY_ID } from '../lib/exchanges';
import type { ExId } from '../types';

export function ExDot({ ex, className }: { ex: ExId; className?: string }) {
  return (
    <span
      className={cn('inline-block h-2 w-2 shrink-0 rounded-full', className)}
      style={{ background: EX_BY_ID[ex].color }}
    />
  );
}

export function Sparkline({ data, width = 120, height = 32, up }: { data: number[]; width?: number; height?: number; up?: boolean }) {
  const path = useMemo(() => {
    if (data.length < 2) return '';
    const min = Math.min(...data);
    const max = Math.max(...data);
    const span = max - min || 1;
    return data
      .map((v, i) => {
        const x = (i / (data.length - 1)) * width;
        const y = height - 2 - ((v - min) / span) * (height - 4);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [data, width, height]);
  const color = up === undefined ? (data[data.length - 1] >= data[0] ? '#2ee59d' : '#ff6b81') : up ? '#2ee59d' : '#ff6b81';
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible">
      <path d={path} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" onClick={() => onChange(!on)} className="flex w-full items-center gap-3 py-1.5 text-left">
      <span className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors', on ? 'bg-[#4b45c9]' : 'bg-[#2a2a36]')}>
        <span className={cn('absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all', on ? 'left-[18px]' : 'left-0.5')} />
      </span>
      <span className="text-[13px] text-zinc-300">{label}</span>
    </button>
  );
}

export function PctBadge({ v }: { v: number }) {
  const up = v >= 0;
  return (
    <span
      className={cn(
        'mono inline-block min-w-[74px] rounded px-2 py-1 text-center text-[12px] font-semibold',
        up ? 'bg-emerald-500/10 text-emerald-400' : 'bg-rose-500/10 text-rose-400',
      )}
    >
      {up ? '+' : ''}
      {v.toFixed(2)} %
    </span>
  );
}
