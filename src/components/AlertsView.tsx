import { useState } from 'react';
import { Bell, BellOff, Trash2 } from 'lucide-react';
import { cn } from '../utils/cn';
import { fmtPct, fmtPrice, fmtTime } from '../lib/format';
import type { AlertRule, Ticker } from '../types';

interface Props {
  alerts: AlertRule[];
  tickers: Ticker[];
  onAdd: (t: Ticker, kind: 'price' | 'chg24', cond: 'above' | 'below', value: number) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onSelect: (t: Ticker) => void;
}

export function AlertsView({ alerts, tickers, onAdd, onRemove, onClear, onSelect }: Props) {
  const [sym, setSym] = useState('');
  const [kind, setKind] = useState<'price' | 'chg24'>('price');
  const [cond, setCond] = useState<'above' | 'below'>('above');
  const [val, setVal] = useState('');
  const [msg, setMsg] = useState('');

  const create = () => {
    const base = sym.trim().toUpperCase();
    const v = parseFloat(val.replace(',', '.'));
    if (!base || !isFinite(v)) return setMsg('Укажите тикер и значение');
    const cands = tickers.filter((t) => t.base === base).sort((a, b) => b.vol24 - a.vol24);
    if (!cands.length) return setMsg(`Тикер ${base} не найден в текущих данных`);
    onAdd(cands[0], kind, cond, v);
    setMsg(`Алерт создан для ${cands[0].base}`);
    setVal('');
  };

  const active = alerts.filter((a) => !a.triggeredAt);
  const done = alerts.filter((a) => a.triggeredAt);
  const byId = new Map(tickers.map((t) => [t.id, t]));

  const renderRow = (a: AlertRule) => {
    const t = byId.get(a.tickerId);
    return (
      <div key={a.id} className="flex items-center gap-3 rounded-xl border border-[#1a1a24] bg-[#0c0c12] px-4 py-3">
        <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg', a.triggeredAt ? 'bg-emerald-500/10 text-emerald-400' : 'bg-indigo-500/10 text-indigo-300')}>
          {a.triggeredAt ? <BellOff size={15} /> : <Bell size={15} />}
        </span>
        <button className="min-w-0 flex-1 text-left" onClick={() => t && onSelect(t)}>
          <div className="text-[13.5px] font-semibold">{a.label}</div>
          <div className="mono mt-0.5 text-[12px] text-zinc-400">
            {a.kind === 'price' ? `Цена ${a.cond === 'above' ? '≥' : '≤'} ${fmtPrice(a.value)}` : `Изм. 24ч ${a.cond === 'above' ? '≥' : '≤'} ${fmtPct(a.value)}`}
            {t && <span className="ml-3 text-zinc-600">сейчас {a.kind === 'price' ? fmtPrice(t.price) : fmtPct(t.chg24)}</span>}
            {a.triggeredAt && <span className="ml-3 text-emerald-400">сработал в {fmtTime(a.triggeredAt)}</span>}
          </div>
        </button>
        <button onClick={() => onRemove(a.id)} className="rounded p-1.5 text-zinc-600 hover:bg-white/5 hover:text-rose-400">
          <Trash2 size={15} />
        </button>
      </div>
    );
  };

  return (
    <div className="min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[820px] px-4 py-5">
        <div className="rounded-xl border border-[#1a1a24] bg-[#0c0c12] p-4">
          <div className="label-caps mb-3">Новый алерт</div>
          <div className="flex flex-wrap gap-2">
            <input className="field h-9 w-[110px] px-3 uppercase" placeholder="BTC" value={sym} onChange={(e) => setSym(e.target.value)} />
            <select className="field h-9 px-3" value={kind} onChange={(e) => setKind(e.target.value as 'price' | 'chg24')}>
              <option value="price">Цена</option>
              <option value="chg24">Изменение 24ч, %</option>
            </select>
            <select className="field h-9 px-3" value={cond} onChange={(e) => setCond(e.target.value as 'above' | 'below')}>
              <option value="above">не ниже (≥)</option>
              <option value="below">не выше (≤)</option>
            </select>
            <input className="field mono h-9 w-[140px] px-3" placeholder="значение" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
            <button onClick={create} className="rounded-lg bg-[#5046e5] px-4 text-[13px] font-medium text-white hover:bg-[#5d54f0]">
              Создать
            </button>
          </div>
          {msg && <div className="mt-2 text-[12px] text-zinc-500">{msg}</div>}
          <p className="mt-3 text-[11.5px] text-zinc-600">
            Также можно создать алерт из карточки тикера кнопкой «Быстрое оповещение». Срабатывание проверяется при каждом обновлении данных.
          </p>
        </div>

        <div className="mb-2 mt-6 flex items-center justify-between">
          <div className="label-caps">Активные · {active.length}</div>
          {alerts.length > 0 && (
            <button onClick={onClear} className="text-[12px] text-zinc-500 hover:text-rose-400">
              Очистить все
            </button>
          )}
        </div>
        <div className="space-y-2">
          {active.map(renderRow)}
          {active.length === 0 && <div className="rounded-xl border border-dashed border-[#1f1f2c] p-8 text-center text-[13px] text-zinc-500">Активных алертов нет</div>}
        </div>

        {done.length > 0 && (
          <>
            <div className="label-caps mb-2 mt-6">Сработавшие · {done.length}</div>
            <div className="space-y-2">{done.map(renderRow)}</div>
          </>
        )}
      </div>
    </div>
  );
}
