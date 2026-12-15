import { useMemo, useState } from 'react';
import { cn } from '../utils/cn';
import { EX_BY_ID } from '../lib/exchanges';
import { fmtPct, fmtPrice, fmtUsd, fmtX } from '../lib/format';
import type { Ticker } from '../types';
import { ExDot } from './ui';

type Kind = 'pump' | 'dump' | 'surge' | 'funding' | 'range' | 'spread';

interface Signal {
  id: string;
  kind: Kind;
  t: Ticker;
  score: number;
  text: string;
  value: string;
}

const KINDS: Record<Kind, { label: string; cls: string }> = {
  pump: { label: 'Памп', cls: 'bg-emerald-500/15 text-emerald-300' },
  dump: { label: 'Дамп', cls: 'bg-rose-500/15 text-rose-300' },
  surge: { label: 'Всплеск объёма', cls: 'bg-sky-500/15 text-sky-300' },
  funding: { label: 'Фандинг', cls: 'bg-amber-500/15 text-amber-300' },
  range: { label: 'Расширение диапазона', cls: 'bg-fuchsia-500/15 text-fuchsia-300' },
  spread: { label: 'Расхождение цен', cls: 'bg-indigo-500/15 text-indigo-300' },
};

export function buildSignals(tickers: Ticker[]): Signal[] {
  const out: Signal[] = [];
  const liquid = tickers.filter((t) => t.vol24 >= 1e6);
  for (const t of liquid) {
    // быстрые ТФ, если накопилась история, иначе 24ч
    const c5 = t.tfm?.['5m']?.chg;
    const c15 = t.tfm?.['15m']?.chg;
    const short = c15 ?? c5;
    if (short != null && Math.abs(short) >= 2.5) {
      out.push({
        id: `m:${t.id}`,
        kind: short > 0 ? 'pump' : 'dump',
        t,
        score: Math.abs(short) * 3,
        text: `${fmtPct(short)} за ${c15 != null ? '15' : '5'} мин`,
        value: fmtPct(short),
      });
    } else if (Math.abs(t.chg24) >= 15) {
      out.push({
        id: `d:${t.id}`,
        kind: t.chg24 > 0 ? 'pump' : 'dump',
        t,
        score: Math.abs(t.chg24) * 0.6,
        text: `${fmtPct(t.chg24)} за 24ч`,
        value: fmtPct(t.chg24),
      });
    }
    const s5 = t.tfm?.['5m']?.surge;
    if (s5 != null && s5 >= 4) {
      out.push({ id: `s:${t.id}`, kind: 'surge', t, score: s5 * 2, text: `Объём за 5м в ${s5.toFixed(1)}× выше обычного`, value: fmtX(s5) });
    }
    if (t.funding != null && Math.abs(t.funding) >= 0.05) {
      out.push({
        id: `f:${t.id}`,
        kind: 'funding',
        t,
        score: Math.abs(t.funding) * 80,
        text: `Фандинг ${fmtPct(t.funding, 4)} — ${t.funding < 0 ? 'шорты платят лонгам' : 'лонги платят шортам'}`,
        value: fmtPct(t.funding, 3),
      });
    }
    if (t.high && t.low && t.low > 0 && t.vol24 >= 5e6) {
      const r = ((t.high - t.low) / t.low) * 100;
      if (r >= 20) out.push({ id: `r:${t.id}`, kind: 'range', t, score: r * 0.5, text: `Диапазон 24ч ${r.toFixed(1)}%`, value: `${r.toFixed(1)}%` });
    }
  }
  // расхождение цен одной монеты на разных биржах (один рынок)
  const groups = new Map<string, Ticker[]>();
  for (const t of tickers) {
    if (t.vol24 < 1e6) continue;
    const k = `${t.base}:${t.market}`;
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  for (const [k, g] of groups) {
    if (g.length < 2) continue;
    g.sort((a, b) => a.price - b.price);
    const lo = g[0];
    const hi = g[g.length - 1];
    const sp = (hi.price / lo.price - 1) * 100;
    if (sp >= 0.7 && sp <= 15) {
      out.push({
        id: `x:${k}`,
        kind: 'spread',
        t: hi,
        score: sp * 6,
        text: `${EX_BY_ID[lo.ex].name} ${fmtPrice(lo.price)} → ${EX_BY_ID[hi.ex].name} ${fmtPrice(hi.price)}`,
        value: fmtPct(sp, 2, false),
      });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

export function SignalsView({ tickers, onSelect }: { tickers: Ticker[]; onSelect: (t: Ticker) => void }) {
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const all = useMemo(() => buildSignals(tickers), [tickers]);
  const list = kind === 'all' ? all : all.filter((s) => s.kind === kind);
  const counts = useMemo(() => {
    const c: Partial<Record<Kind, number>> = {};
    for (const s of all) c[s.kind] = (c[s.kind] ?? 0) + 1;
    return c;
  }, [all]);

  return (
    <div className="min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[980px] px-4 py-5">
        <div className="mb-4 flex flex-wrap gap-1.5">
          <button
            onClick={() => setKind('all')}
            className={cn('rounded-lg px-3 py-1.5 text-[12.5px] font-medium', kind === 'all' ? 'bg-[#5046e5] text-white' : 'bg-[#12121b] text-zinc-400 hover:text-zinc-200')}
          >
            Все · {all.length}
          </button>
          {(Object.keys(KINDS) as Kind[]).map((k) => (
            <button
              key={k}
              onClick={() => setKind(k)}
              className={cn('rounded-lg px-3 py-1.5 text-[12.5px] font-medium', kind === k ? 'bg-[#5046e5] text-white' : 'bg-[#12121b] text-zinc-400 hover:text-zinc-200')}
            >
              {KINDS[k].label} · {counts[k] ?? 0}
            </button>
          ))}
        </div>
        <div className="space-y-2">
          {list.slice(0, 120).map((s) => (
            <button
              key={s.id}
              onClick={() => onSelect(s.t)}
              className="flex w-full items-center gap-4 rounded-xl border border-[#1a1a24] bg-[#0c0c12] px-4 py-3 text-left transition-colors hover:border-[#2e2e44] hover:bg-[#10101a]"
            >
              <span className={cn('w-[150px] shrink-0 rounded-md px-2 py-1 text-center text-[11px] font-semibold', KINDS[s.kind].cls)}>
                {KINDS[s.kind].label}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-bold">{s.t.base}</span>
                  <span className="flex items-center gap-1.5 text-[11.5px] text-zinc-500">
                    <ExDot ex={s.t.ex} /> {EX_BY_ID[s.t.ex].name} · {s.t.market}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[12.5px] text-zinc-400">{s.text}</div>
              </div>
              <div className="hidden text-right sm:block">
                <div className="mono text-[13px]">{fmtPrice(s.t.price)}</div>
                <div className="mono text-[11px] text-zinc-500">{fmtUsd(s.t.vol24)}</div>
              </div>
              <div className="mono w-[76px] text-right text-[14px] font-semibold text-zinc-200">{s.value}</div>
            </button>
          ))}
          {list.length === 0 && (
            <div className="rounded-xl border border-dashed border-[#1f1f2c] p-10 text-center text-[13px] text-zinc-500">
              Сигналов пока нет. Короткие таймфреймы (памп/дамп, всплеск объёма) появятся, когда накопится история обновлений.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
