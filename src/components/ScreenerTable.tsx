import { memo, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Star } from 'lucide-react';
import { cn } from '../utils/cn';
import { EX_BY_ID } from '../lib/exchanges';
import { fmtPrice, fmtUsd } from '../lib/format';
import type { Ticker } from '../types';
import { ExDot, PctBadge, Sparkline } from './ui';

type SortKey = 'base' | 'price' | 'chg24' | 'vol24' | 'range' | 'funding';

interface Props {
  tickers: Ticker[];
  favs: Set<string>;
  onToggleFav: (id: string) => void;
  onSelect: (t: Ticker) => void;
  selectedId: string | null;
  getSpark: (t: Ticker) => number[];
  empty?: string;
}

const rangeOf = (t: Ticker) => (t.high && t.low && t.low > 0 ? ((t.high - t.low) / t.low) * 100 : -1);

const Row = memo(function Row({
  t,
  fav,
  selected,
  spark,
  onToggleFav,
  onSelect,
}: {
  t: Ticker;
  fav: boolean;
  selected: boolean;
  spark: number[];
  onToggleFav: (id: string) => void;
  onSelect: (t: Ticker) => void;
}) {
  return (
    <tr
      onClick={() => onSelect(t)}
      className={cn('cursor-pointer border-b border-[#14141c] transition-colors hover:bg-white/[0.035]', selected && 'bg-indigo-500/[0.08]')}
    >
      <td className="w-10 py-3 pl-4">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleFav(t.id);
          }}
          className={cn('text-zinc-600 hover:text-amber-300', fav && 'text-amber-300')}
        >
          <Star size={15} className={cn(fav && 'fill-amber-300')} />
        </button>
      </td>
      <td className="py-3 pr-4">
        <div className="text-[14px] font-bold leading-tight">{t.base}</div>
        <div className="mt-0.5 text-[11.5px] text-zinc-500">
          {t.base} /{t.quote}
        </div>
      </td>
      <td className="hidden py-3 pr-4 md:table-cell">
        <span className="flex items-center gap-2 text-[12.5px] text-zinc-300">
          <ExDot ex={t.ex} /> {EX_BY_ID[t.ex].name}
          <span className="text-[10.5px] text-zinc-600">{t.market}</span>
        </span>
      </td>
      <td className={cn('mono py-3 pr-4 text-right text-[13px] font-medium', t.chg24 >= 0 ? 'text-emerald-300' : 'text-zinc-100')}>
        {fmtPrice(t.price)} $
      </td>
      <td className="py-3 pr-4 text-right">
        <PctBadge v={t.chg24} />
      </td>
      <td className="mono hidden py-3 pr-4 text-right text-[11.5px] leading-snug text-zinc-500 lg:table-cell">
        <div>{t.high ? fmtPrice(t.high) : '—'}</div>
        <div>{t.low ? fmtPrice(t.low) : '—'}</div>
      </td>
      <td className="mono hidden py-3 pr-4 text-right text-[12.5px] text-zinc-300 xl:table-cell">
        {t.funding != null ? (
          <span className={t.funding < 0 ? 'text-rose-300' : 'text-zinc-400'}>{t.funding.toFixed(4)}%</span>
        ) : (
          <span className="text-zinc-700">—</span>
        )}
      </td>
      <td className="mono py-3 pr-4 text-right text-[12.5px] text-zinc-300">{fmtUsd(t.vol24)}</td>
      <td className="hidden py-3 pr-4 sm:table-cell">
        <div className="flex justify-end">
          <Sparkline data={spark} width={110} height={30} />
        </div>
      </td>
    </tr>
  );
});

export function ScreenerTable({ tickers, favs, onToggleFav, onSelect, selectedId, getSpark, empty }: Props) {
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'vol24', dir: -1 });
  const [limit, setLimit] = useState(100);

  const sorted = useMemo(() => {
    const arr = [...tickers];
    const { k, dir } = sort;
    arr.sort((a, b) => {
      if (k === 'base') return a.base.localeCompare(b.base) * dir;
      const va = k === 'range' ? rangeOf(a) : k === 'funding' ? (a.funding ?? -Infinity) : (a[k] as number);
      const vb = k === 'range' ? rangeOf(b) : k === 'funding' ? (b.funding ?? -Infinity) : (b[k] as number);
      return (va - vb) * dir;
    });
    return arr;
  }, [tickers, sort]);

  const th = (k: SortKey, label: string, cls = '') => (
    <th
      onClick={() => setSort((s) => (s.k === k ? { k, dir: (s.dir * -1) as 1 | -1 } : { k, dir: k === 'base' ? 1 : -1 }))}
      className={cn('cursor-pointer select-none whitespace-nowrap py-3 pr-4 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 hover:text-zinc-300', cls)}
    >
      <span className={cn('inline-flex items-center gap-1', cls.includes('text-right') && 'flex-row-reverse')}>
        {label}
        {sort.k === k && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </span>
    </th>
  );

  const visible = sorted.slice(0, limit);

  return (
    <div className="min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1180px] px-4 py-4">
        <div className="overflow-hidden rounded-xl border border-[#1a1a24] bg-[#0c0c12]">
          <table className="w-full">
            <thead className="sticky top-0 z-10 bg-[#0c0c12]">
              <tr className="border-b border-[#1a1a24] text-left">
                <th className="w-10" />
                {th('base', 'Тикер')}
                <th className="hidden py-3 pr-4 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 md:table-cell">Биржа</th>
                {th('price', 'Цена', 'text-right')}
                {th('chg24', '24ч', 'text-right')}
                <th className="hidden py-3 pr-4 text-right text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 lg:table-cell">Макс / Мин</th>
                {th('funding', 'Фандинг', 'hidden xl:table-cell text-right')}
                {th('vol24', 'Объём 24ч', 'text-right')}
                <th className="hidden py-3 pr-4 text-right text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 sm:table-cell">График</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((t) => (
                <Row
                  key={t.id}
                  t={t}
                  fav={favs.has(t.id)}
                  selected={t.id === selectedId}
                  spark={getSpark(t)}
                  onToggleFav={onToggleFav}
                  onSelect={onSelect}
                />
              ))}
            </tbody>
          </table>
          {visible.length === 0 && <div className="p-10 text-center text-[13px] text-zinc-500">{empty ?? 'Ничего не найдено по текущим фильтрам'}</div>}
        </div>
        {sorted.length > limit && (
          <div className="py-4 text-center">
            <button
              onClick={() => setLimit((l) => l + 150)}
              className="rounded-lg border border-[#262633] bg-[#10101a] px-4 py-2 text-[13px] text-zinc-300 hover:border-[#3a3a4e]"
            >
              Показать ещё ({sorted.length - limit})
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
