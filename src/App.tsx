import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { AppProvider, useApp, type View } from './lib/store';
import { Header } from './components/Header';
import { FilterPanel } from './components/FilterPanel';
import { DetailPanel } from './components/DetailPanel';
import { SignalsView } from './components/SignalsView';
import { ScreenerView } from './components/ScreenerView';
import { MapView } from './components/MapView';
import { WicksView } from './components/WicksView';
import { LagView } from './components/LagView';
import { AlertsView, FavsView } from './components/AlertsView';

const WITH_FILTERS: View[] = ['map', 'screener', 'signals', 'wicks'];
const WITH_DETAIL: View[] = ['map', 'screener', 'signals', 'wicks', 'alerts', 'favs'];

function Shell() {
  const a = useApp();
  const [showFilters, setShowFilters] = useState(true);
  const hasFilters = WITH_FILTERS.includes(a.view);
  const hasDetail = WITH_DETAIL.includes(a.view) && !!a.selectedKey;

  return (
    <div className="flex h-full flex-col bg-[#07080d]">
      <Header />
      {a.fallback && a.wantSource === 'live' && (
        <div className="flex items-center justify-center gap-3 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-[12px] text-amber-300">
          Живые данные бирж недоступны из этого браузера (сеть/CORS/блокировка) — показан демо-режим с симуляцией рынка.
          <button onClick={a.retryLive} className="font-semibold underline">
            Повторить live
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {hasFilters && showFilters && <FilterPanel onClose={() => setShowFilters(false)} />}
        <main className="relative min-w-0 flex-1">
          {hasFilters && !showFilters && (
            <button
              onClick={() => setShowFilters(true)}
              className="absolute top-3 left-3 z-20 flex items-center gap-2 rounded-lg border border-[#1d2030] bg-[#0b0c13] px-3 py-2 text-[12.5px] text-zinc-300 hover:text-white"
            >
              <SlidersHorizontal size={14} /> Фильтры
            </button>
          )}
          {a.view === 'map' && <MapView />}
          {a.view === 'screener' && <ScreenerView />}
          {a.view === 'signals' && <SignalsView />}
          {a.view === 'wicks' && <WicksView />}
          {a.view === 'lag' && <LagView />}
          {a.view === 'alerts' && <AlertsView />}
          {a.view === 'favs' && <FavsView />}
        </main>
        {hasDetail && <DetailPanel />}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
