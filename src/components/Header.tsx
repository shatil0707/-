import { Bell, Activity, LayoutGrid, List, RefreshCw, Star, ChevronDown } from 'lucide-react';
import { cn } from '../utils/cn';
import { EXCHANGES } from '../lib/exchanges';

export type Tab = 'map' | 'screener' | 'signals' | 'alerts' | 'favs';

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: 'map', label: 'Карта', icon: <LayoutGrid size={15} /> },
  { id: 'screener', label: 'Скринер', icon: <List size={15} /> },
  { id: 'signals', label: 'Сигналы', icon: <Activity size={15} /> },
  { id: 'alerts', label: 'Алерты', icon: <Bell size={15} /> },
  { id: 'favs', label: 'Избранное', icon: <Star size={15} /> },
];

export const INTERVALS = [5, 10, 15, 30, 60];

interface Props {
  tab: Tab;
  setTab: (t: Tab) => void;
  onlineEx: number;
  usingDemo: boolean;
  loading: boolean;
  interval: number;
  setIntervalSec: (n: number) => void;
  onRefresh: () => void;
  onOpenSources: () => void;
  badges: Partial<Record<Tab, number>>;
}

export function Header({ tab, setTab, onlineEx, usingDemo, loading, interval, setIntervalSec, onRefresh, onOpenSources, badges }: Props) {
  const total = EXCHANGES.length;
  const ok = onlineEx > 0;
  return (
    <header className="flex h-[68px] shrink-0 items-center gap-6 border-b border-[#1a1a24] bg-[#09090e] px-5">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 text-[15px] font-bold shadow-lg shadow-indigo-900/40">
          P
        </div>
        <div className="leading-tight">
          <div className="text-[15px] font-semibold tracking-tight">Pulse Screener</div>
          <div className="hidden text-[9px] font-medium uppercase tracking-[0.14em] text-zinc-500 md:block">Терминал для крипто-скальпинга</div>
        </div>
      </div>

      <nav className="flex items-center gap-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              'flex items-center gap-2 rounded-lg px-3.5 py-2 text-[13px] font-medium transition-colors',
              tab === t.id ? 'bg-[#1b1b2a] text-white ring-1 ring-[#2a2a3e]' : 'text-zinc-500 hover:bg-[#13131c] hover:text-zinc-200',
            )}
          >
            {t.icon}
            <span className="hidden lg:inline">{t.label}</span>
            {!!badges[t.id] && (
              <span className="rounded-full bg-indigo-500/20 px-1.5 text-[10px] font-semibold text-indigo-300">{badges[t.id]}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="ml-auto flex items-center gap-2.5">
        <button
          onClick={onOpenSources}
          className="flex items-center gap-2 rounded-lg border border-[#22222f] bg-[#101018] px-3.5 py-2 text-[13px] text-zinc-300 hover:border-[#34344a]"
          title="Источники данных"
        >
          <span className={cn('h-2 w-2 rounded-full', ok ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-rose-500')} />
          <span className="mono">
            {onlineEx} / {total} бирж
          </span>
          {usingDemo && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">ДЕМО</span>}
        </button>

        <label className="relative flex items-center gap-2 rounded-lg border border-[#22222f] bg-[#101018] pl-3.5 text-[13px] text-zinc-300">
          <span className="hidden xl:inline">Обновл. каждые</span>
          <select
            value={interval}
            onChange={(e) => setIntervalSec(+e.target.value)}
            className="cursor-pointer appearance-none bg-transparent py-2 pr-7 text-[13px] font-medium text-white outline-none"
          >
            {INTERVALS.map((i) => (
              <option key={i} value={i} className="bg-[#14141c]">
                {i} с
              </option>
            ))}
          </select>
          <ChevronDown size={13} className="pointer-events-none absolute right-2.5 text-zinc-500" />
        </label>

        <button
          onClick={onRefresh}
          className="flex items-center gap-2 rounded-lg border border-[#22222f] bg-[#101018] px-3.5 py-2 text-[13px] font-medium text-zinc-200 hover:border-[#34344a]"
        >
          <RefreshCw size={14} className={cn(loading && 'animate-spin')} />
          <span className="hidden md:inline">Обновить</span>
        </button>
      </div>
    </header>
  );
}
