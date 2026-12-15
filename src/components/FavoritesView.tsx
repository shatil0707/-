import { EyeOff, X } from 'lucide-react';
import type { Ticker } from '../types';
import { ScreenerTable } from './ScreenerTable';

interface Props {
  tickers: Ticker[];
  favs: Set<string>;
  black: string[];
  onToggleFav: (id: string) => void;
  onUnblack: (base: string) => void;
  onSelect: (t: Ticker) => void;
  selectedId: string | null;
  getSpark: (t: Ticker) => number[];
}

export function FavoritesView({ tickers, favs, black, onToggleFav, onUnblack, onSelect, selectedId, getSpark }: Props) {
  const list = tickers.filter((t) => favs.has(t.id));
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      {black.length > 0 && (
        <div className="mx-auto mt-4 w-full max-w-[1180px] px-4">
          <div className="rounded-xl border border-[#1a1a24] bg-[#0c0c12] p-4">
            <div className="label-caps mb-2 flex items-center gap-2">
              <EyeOff size={12} /> Чёрный список · {black.length}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {black.map((b) => (
                <button
                  key={b}
                  onClick={() => onUnblack(b)}
                  className="flex items-center gap-1.5 rounded-full border border-[#262636] bg-[#11111a] px-3 py-1 text-[12px] text-zinc-300 hover:border-rose-500/40 hover:text-rose-300"
                  title="Убрать из чёрного списка"
                >
                  {b} <X size={12} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      <ScreenerTable
        tickers={list}
        favs={favs}
        onToggleFav={onToggleFav}
        onSelect={onSelect}
        selectedId={selectedId}
        getSpark={getSpark}
        empty="В избранном пока пусто — нажмите ☆ в скринере или в карточке тикера"
      />
    </div>
  );
}
