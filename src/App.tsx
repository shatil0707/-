import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { Header, type Tab } from './components/Header';
import { FiltersPanel, DEFAULT_FILTERS } from './components/FiltersPanel';
import { MapView, type MapSettings } from './components/MapView';
import { DetailPanel } from './components/DetailPanel';
import { ScreenerTable } from './components/ScreenerTable';
import { SignalsView } from './components/SignalsView';
import { AlertsView } from './components/AlertsView';
import { FavoritesView } from './components/FavoritesView';
import { SourcesModal } from './components/SourcesModal';
import { useLocalStorage } from './hooks/useLocalStorage';
import { useScreenerData } from './hooks/useScreenerData';
import { applyFilters } from './lib/metrics';
import { EXCHANGES } from './lib/exchanges';
import { fmtPrice } from './lib/format';
import type { AlertRule, DataMode, FilterState, Ticker } from './types';

const VALID_EX = new Set(EXCHANGES.map((e) => e.id));
const TOP3 = new Set(['binance', 'bybit', 'okx']);

interface Toast {
  id: string;
  text: string;
}

export default function App() {
  const [tab, setTab] = useState<Tab>('map');
  const [mode, setMode] = useLocalStorage<DataMode>('pulse.mode', 'auto');
  const [intervalSec, setIntervalSec] = useLocalStorage<number>('pulse.interval', 15);
  const [filtersRaw, setFilters] = useLocalStorage<FilterState>('pulse.filters.v2', DEFAULT_FILTERS);
  const [mapSettings, setMapSettings] = useLocalStorage<MapSettings>('pulse.map.v2', {
    sizeM: 'vol',
    sizeTf: '5m',
    colorM: 'chg',
    colorTf: '24h',
  });
  const [favList, setFavList] = useLocalStorage<string[]>('pulse.favs', []);
  const [black, setBlack] = useLocalStorage<string[]>('pulse.black', []);
  const [alerts, setAlerts] = useLocalStorage<AlertRule[]>('pulse.alerts', []);

  const [filtersOpen, setFiltersOpen] = useState(true);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const snapRef = useRef<Ticker | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  // фильтры: убираем несуществующие биржи (напр. удалённые MEXC/HTX/Poloniex/Binance US), добавляем новые
  const filters = useMemo<FilterState>(
    () => ({ ...filtersRaw, exchanges: filtersRaw.exchanges.filter((e) => VALID_EX.has(e)) }),
    [filtersRaw],
  );
  const setF = setFilters;

  const data = useScreenerData(mode, intervalSec);
  const { tickers } = data;

  const favs = useMemo(() => new Set(favList), [favList]);
  const blackSet = useMemo(() => new Set(black), [black]);

  const top3Bases = useMemo(() => {
    const s = new Set<string>();
    for (const t of tickers) if (TOP3.has(t.ex)) s.add(t.base);
    return s;
  }, [tickers]);

  const filtered = useMemo(
    () => applyFilters(tickers, filters, { favs, black: blackSet, top3Bases }),
    [tickers, filters, favs, blackSet, top3Bases],
  );

  const selected = useMemo(() => {
    if (!selectedId) return null;
    const f = tickers.find((t) => t.id === selectedId);
    if (f) snapRef.current = f;
    return f ?? (snapRef.current?.id === selectedId ? snapRef.current : null);
  }, [selectedId, tickers]);

  const select = useCallback((t: Ticker) => {
    snapRef.current = t;
    setSelectedId(t.id);
  }, []);

  const toggleFav = useCallback(
    (id: string) => setFavList((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])),
    [setFavList],
  );

  const toast = useCallback((text: string) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((p) => [...p, { id, text }]);
    setTimeout(() => setToasts((p) => p.filter((x) => x.id !== id)), 6000);
  }, []);

  const addAlert = useCallback(
    (t: Ticker, kind: 'price' | 'chg24', cond: 'above' | 'below', value: number) => {
      const rule: AlertRule = {
        id: Math.random().toString(36).slice(2),
        tickerId: t.id,
        label: `${t.base} · ${t.ex.toUpperCase()} ${t.market}`,
        kind,
        cond,
        value,
        createdAt: Date.now(),
      };
      setAlerts((p) => [rule, ...p]);
      toast(`Алерт создан: ${t.base} ${cond === 'above' ? '≥' : '≤'} ${kind === 'price' ? fmtPrice(value) : value + '%'}`);
      if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    },
    [setAlerts, toast],
  );

  // проверка алертов при каждом обновлении
  useEffect(() => {
    if (alerts.length === 0 || tickers.length === 0) return;
    const byId = new Map(tickers.map((t) => [t.id, t]));
    const fired: AlertRule[] = [];
    for (const a of alerts) {
      if (a.triggeredAt) continue;
      const t = byId.get(a.tickerId);
      if (!t) continue;
      const v = a.kind === 'price' ? t.price : t.chg24;
      if ((a.cond === 'above' && v >= a.value) || (a.cond === 'below' && v <= a.value)) fired.push(a);
    }
    if (fired.length === 0) return;
    const ids = new Set(fired.map((f) => f.id));
    setAlerts((p) => p.map((a) => (ids.has(a.id) ? { ...a, triggeredAt: Date.now() } : a)));
    for (const a of fired) {
      const t = byId.get(a.tickerId)!;
      const text = `🔔 ${a.label}: ${a.kind === 'price' ? fmtPrice(t.price) : t.chg24.toFixed(2) + '%'} (${a.cond === 'above' ? '≥' : '≤'} ${a.kind === 'price' ? fmtPrice(a.value) : a.value + '%'})`;
      toast(text);
      if ('Notification' in window && Notification.permission === 'granted') new Notification('Pulse Screener', { body: text });
    }
  }, [tickers, alerts, setAlerts, toast]);

  const activeAlerts = alerts.filter((a) => !a.triggeredAt).length;
  const showFilters = tab === 'map' || tab === 'screener' || tab === 'signals';

  const others = useMemo(
    () =>
      selected
        ? tickers.filter((t) => t.base === selected.base && t.id !== selected.id).sort((a, b) => b.vol24 - a.vol24)
        : [],
    [tickers, selected],
  );

  return (
    <div className="flex h-full flex-col bg-[#08080c]">
      <Header
        tab={tab}
        setTab={setTab}
        onlineEx={data.onlineEx}
        usingDemo={data.usingDemo}
        loading={data.loading}
        interval={intervalSec}
        setIntervalSec={setIntervalSec}
        onRefresh={() => void data.refresh()}
        onOpenSources={() => setSourcesOpen(true)}
        badges={{ alerts: activeAlerts || undefined, favs: favList.length || undefined }}
      />

      <div className="relative flex min-h-0 flex-1">
        {showFilters && filtersOpen && (
          <div className="hidden h-full md:block">
            <FiltersPanel
              f={filters}
              setF={setF}
              shown={filtered.length}
              total={tickers.length}
              blackCount={black.length}
              onClose={() => setFiltersOpen(false)}
            />
          </div>
        )}
        {showFilters && !filtersOpen && (
          <div className="hidden w-11 shrink-0 flex-col items-center border-r border-[#1a1a24] bg-[#0a0a0f] pt-3 md:flex">
            <button
              onClick={() => setFiltersOpen(true)}
              className="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-white"
              title="Показать фильтры"
            >
              <SlidersHorizontal size={17} />
            </button>
          </div>
        )}

        <main className="flex min-h-0 min-w-0 flex-1">
          {tab === 'map' && (
            <MapView
              tickers={filtered}
              settings={mapSettings}
              setSettings={setMapSettings}
              selectedId={selectedId}
              onSelect={select}
              historyMinutes={data.historyMinutes}
              usingDemo={data.usingDemo}
            />
          )}
          {tab === 'screener' && (
            <ScreenerTable
              tickers={filtered}
              favs={favs}
              onToggleFav={toggleFav}
              onSelect={select}
              selectedId={selectedId}
              getSpark={data.getSpark}
            />
          )}
          {tab === 'signals' && <SignalsView tickers={filtered} onSelect={select} />}
          {tab === 'alerts' && (
            <AlertsView
              alerts={alerts}
              tickers={tickers}
              onAdd={addAlert}
              onRemove={(id) => setAlerts((p) => p.filter((a) => a.id !== id))}
              onClear={() => setAlerts([])}
              onSelect={select}
            />
          )}
          {tab === 'favs' && (
            <FavoritesView
              tickers={tickers}
              favs={favs}
              black={black}
              onToggleFav={toggleFav}
              onUnblack={(b) => setBlack((p) => p.filter((x) => x !== b))}
              onSelect={select}
              selectedId={selectedId}
              getSpark={data.getSpark}
            />
          )}
        </main>

        {selected && (
          <div className="absolute inset-0 z-30 xl:static xl:z-auto xl:shrink-0">
            <DetailPanel
              ticker={selected}
              others={others}
              isFav={favs.has(selected.id)}
              alerts={alerts}
              onToggleFav={() => toggleFav(selected.id)}
              onBlacklist={() => {
                setBlack((p) => (p.includes(selected.base) ? p : [...p, selected.base]));
                setSelectedId(null);
                toast(`${selected.base} добавлен в чёрный список`);
              }}
              onAddAlert={(kind, cond, value) => addAlert(selected, kind, cond, value)}
              onSelect={select}
              onClose={() => setSelectedId(null)}
              onBackfillHistory={data.backfillHistory}
            />
          </div>
        )}
      </div>

      {sourcesOpen && (
        <SourcesModal
          sources={data.sources}
          mode={mode}
          setMode={setMode}
          onReconnect={data.reconnect}
          onClose={() => setSourcesOpen(false)}
          onlineEx={data.onlineEx}
          proxyOnline={data.proxyOnline}
        />
      )}

      <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pop pointer-events-auto flex items-center gap-3 rounded-xl border border-[#2a2a3c] bg-[#14141f] px-4 py-2.5 text-[13px] shadow-xl"
          >
            {t.text}
            <button onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))} className="text-zinc-500 hover:text-white">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
