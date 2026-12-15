import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { cn } from '../utils/cn';
import { EXCHANGES } from '../lib/exchanges';
import { METRICS, METRIC_BY_ID, PRESETS } from '../lib/metrics';
import type { CustomFilter, FilterState, MetricId, TF } from '../types';
import { TFS, TF_LABEL } from '../types';
import { Toggle } from './ui';

interface Props {
  f: FilterState;
  setF: (v: FilterState | ((p: FilterState) => FilterState)) => void;
  shown: number;
  total: number;
  blackCount: number;
  onClose: () => void;
}

const uid = () => Math.random().toString(36).slice(2, 9);

export const DEFAULT_FILTERS: FilterState = {
  search: '',
  onlyFav: false,
  uniqueOnly: false,
  hideBlack: true,
  market: 'ALL',
  exchanges: EXCHANGES.map((e) => e.id),
  custom: [{ id: 'd1', metric: 'vol', tf: '24h', min: '10m', max: '', enabled: true }],
  preset: null,
};

export function FiltersPanel({ f, setF, shown, total, blackCount, onClose }: Props) {
  const set = <K extends keyof FilterState>(k: K, v: FilterState[K]) => setF((p) => ({ ...p, [k]: v }));
  const allOn = f.exchanges.length === EXCHANGES.length;

  const updateCustom = (id: string, patch: Partial<CustomFilter>) =>
    setF((p) => ({ ...p, preset: null, custom: p.custom.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const applyPreset = (id: string) => {
    if (f.preset === id) {
      setF((p) => ({ ...p, preset: null, custom: [] }));
      return;
    }
    const pr = PRESETS.find((x) => x.id === id)!;
    setF((p) => ({
      ...p,
      preset: id,
      custom: pr.filters.map((x) => ({ ...x, id: uid(), enabled: true })),
    }));
  };

  return (
    <aside className="flex h-full w-[286px] shrink-0 flex-col overflow-y-auto border-r border-[#1a1a24] bg-[#0a0a0f] p-4">
      <div className="mb-3 flex items-start justify-between">
        <div>
          <div className="text-[14px] font-semibold">Фильтры</div>
          <div className="mt-0.5 text-[11.5px] text-zinc-500">
            Показано <b className="text-zinc-300">{shown.toLocaleString('ru-RU')}</b> из {total.toLocaleString('ru-RU')}
          </div>
        </div>
        <button onClick={onClose} className="rounded p-1 text-zinc-500 hover:bg-white/5 hover:text-white" title="Свернуть">
          <X size={16} />
        </button>
      </div>

      <input
        value={f.search}
        onChange={(e) => set('search', e.target.value)}
        placeholder="Поиск тикера…"
        className="field mb-3 h-9 w-full px-3"
      />

      <Toggle on={f.onlyFav} onChange={(v) => set('onlyFav', v)} label="Только выбор" />
      <Toggle on={f.uniqueOnly} onChange={(v) => set('uniqueOnly', v)} label="Только уникальные (нет в топ-3)" />
      <Toggle on={f.hideBlack} onChange={(v) => set('hideBlack', v)} label={`Скрыть чёрный список${blackCount ? ` (${blackCount})` : ''}`} />

      <div className="label-caps mb-2 mt-5">Рынок</div>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#101017] p-1">
        {(
          [
            ['PERP', 'Фьючерсы'],
            ['SPOT', 'Спот'],
            ['ALL', 'Все'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => set('market', id)}
            className={cn(
              'rounded-md py-1.5 text-[12.5px] font-medium transition-colors',
              f.market === id ? 'bg-[#5046e5] text-white' : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mb-2 mt-5 flex items-center justify-between">
        <span className="label-caps">Биржи</span>
        <button
          onClick={() => set('exchanges', allOn ? [] : EXCHANGES.map((e) => e.id))}
          className="text-[10.5px] uppercase tracking-wider text-zinc-500 hover:text-zinc-200"
        >
          {allOn ? 'снять' : 'все'}
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {EXCHANGES.map((e) => {
          const on = f.exchanges.includes(e.id);
          return (
            <button
              key={e.id}
              onClick={() => set('exchanges', on ? f.exchanges.filter((x) => x !== e.id) : [...f.exchanges, e.id])}
              className={cn(
                'flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors',
                on ? 'border-[#2c2c40] bg-[#14141f] text-zinc-200' : 'border-[#1a1a24] text-zinc-600 hover:text-zinc-400',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: e.color, opacity: on ? 1 : 0.35 }} />
              {e.name}
            </button>
          );
        })}
      </div>

      <div className="label-caps mb-2 mt-5">Быстрые пресеты</div>
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            title={p.hint}
            onClick={() => applyPreset(p.id)}
            className={cn(
              'rounded-md border px-2.5 py-1 text-[12px] transition-colors',
              f.preset === p.id
                ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-200'
                : 'border-[#1f1f2c] bg-[#0f0f16] text-zinc-400 hover:border-[#2f2f44] hover:text-zinc-200',
            )}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="mb-2 mt-5 flex items-center justify-between">
        <span className="label-caps">Фильтры ({f.custom.filter((c) => c.enabled).length})</span>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setF((p) => ({ ...p, preset: null, custom: [] }))}
            className="flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-200"
          >
            <RotateCcw size={11} /> Сброс
          </button>
          <button
            onClick={() =>
              setF((p) => ({
                ...p,
                preset: null,
                custom: [...p.custom, { id: uid(), metric: 'vol', tf: '24h', min: '', max: '', enabled: true }],
              }))
            }
            className="flex items-center gap-1 rounded-md border border-[#262636] bg-[#11111a] px-2 py-1 text-[11.5px] text-zinc-300 hover:border-[#3a3a52]"
          >
            <Plus size={12} /> Добавить
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {f.custom.map((c) => {
          const def = METRIC_BY_ID[c.metric];
          return (
            <div key={c.id} className={cn('rounded-lg border border-[#1c1c28] bg-[#0d0d14] p-2', !c.enabled && 'opacity-50')}>
              <div className="flex gap-1.5">
                <select
                  className="field h-8 min-w-0 flex-1 px-2 text-[12px]"
                  value={c.metric}
                  onChange={(e) => {
                    const metric = e.target.value as MetricId;
                    const d = METRIC_BY_ID[metric];
                    updateCustom(c.id, { metric, tf: d.tf ? (c.tf === '24h' && !d.tf24 ? '5m' : c.tf) : '24h' });
                  }}
                >
                  {METRICS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label.replace(' (диапазон 24ч)', '')}
                    </option>
                  ))}
                </select>
                <select
                  className="field h-8 w-[68px] px-2 text-[12px] disabled:opacity-40"
                  disabled={!def.tf}
                  value={def.tf ? c.tf : '24h'}
                  onChange={(e) => updateCustom(c.id, { tf: e.target.value as TF })}
                >
                  {TFS.filter((t) => def.tf24 || t !== '24h').map((t) => (
                    <option key={t} value={t}>
                      {TF_LABEL[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  className="field mono h-8 min-w-0 flex-1 px-2 text-[12px]"
                  placeholder="от"
                  value={c.min}
                  onChange={(e) => updateCustom(c.id, { min: e.target.value })}
                />
                <span className="text-zinc-600">—</span>
                <input
                  className="field mono h-8 min-w-0 flex-1 px-2 text-[12px]"
                  placeholder="до"
                  value={c.max}
                  onChange={(e) => updateCustom(c.id, { max: e.target.value })}
                />
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={(e) => updateCustom(c.id, { enabled: e.target.checked })}
                  className="h-4 w-4 accent-indigo-500"
                />
                <button
                  onClick={() => setF((p) => ({ ...p, preset: null, custom: p.custom.filter((x) => x.id !== c.id) }))}
                  className="text-zinc-600 hover:text-rose-400"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          );
        })}
        {f.custom.length === 0 && <div className="rounded-lg border border-dashed border-[#1f1f2c] p-3 text-center text-[12px] text-zinc-600">Фильтров нет</div>}
      </div>
      <p className="mt-2 text-[11px] leading-snug text-zinc-600">Числа принимают суффиксы к/м/б: 500k, 10m, 1.5b</p>
    </aside>
  );
}
