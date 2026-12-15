import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { cn } from '../utils/cn';
import { EXCHANGES, EX_BY_ID } from '../lib/exchanges';
import { timeAgo } from '../lib/format';
import type { DataMode, SourceStatus } from '../types';
import { ExDot } from './ui';

interface Props {
  sources: SourceStatus[];
  mode: DataMode;
  setMode: (m: DataMode) => void;
  onReconnect: () => void;
  onClose: () => void;
  onlineEx: number;
  proxyOnline?: boolean;
}

const MODES: { id: DataMode; label: string }[] = [
  { id: 'auto', label: 'Авто' },
  { id: 'real', label: 'Только реальные' },
  { id: 'demo', label: 'Демо' },
];

export function SourcesModal({ sources, mode, setMode, onReconnect, onClose, onlineEx, proxyOnline }: Props) {
  const [now, setNow] = useState(Date.now());
  // показываем недоступные/устаревшие источники по умолчанию, чтобы сразу видеть причину сбоя
  const [showErr, setShowErr] = useState(true);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => {
      clearInterval(id);
      window.removeEventListener('keydown', esc);
    };
  }, [onClose]);

  const order = (s: SourceStatus) => EXCHANGES.findIndex((e) => e.id === s.ex) * 2 + (s.market === 'SPOT' ? 0 : 1);
  const errCount = sources.filter((s) => s.state === 'error').length;
  const rows = [...sources].filter((s) => showErr || s.state !== 'error').sort((a, b) => order(a) - order(b));
  const totalEx = EXCHANGES.length;

  return (
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="pop flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[#23232f] bg-[#0d0d13] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between px-6 pb-4 pt-5">
          <div>
            <h2 className="text-[17px] font-semibold">Источники данных</h2>
            <p className="mt-1 text-[12.5px] text-zinc-500">
              {onlineEx} из {totalEx} бирж онлайн · транспорт: {proxyOnline ? 'прокси + WS' : 'прямой из браузера'}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white">
            <X size={20} />
          </button>
        </div>

        <div className="flex items-center gap-2 border-y border-[#1b1b25] px-6 py-3">
          <span className="mr-1 text-[12.5px] text-zinc-500">Режим данных:</span>
          {MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className={cn(
                'rounded-md px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                mode === m.id ? 'bg-[#5046e5] text-white' : 'bg-[#181822] text-zinc-400 hover:text-zinc-200',
              )}
            >
              {m.label}
            </button>
          ))}
          <button
            onClick={onReconnect}
            className="ml-auto flex items-center gap-2 rounded-lg border border-[#262633] px-3 py-1.5 text-[12.5px] text-zinc-200 hover:border-[#3a3a4e]"
          >
            <RefreshCw size={13} /> Переподключиться
          </button>
        </div>

        <div className="overflow-y-auto px-6 pb-4">
          <table className="w-full text-left text-[13px]">
            <thead className="sticky top-0 z-10 bg-[#0d0d13]">
              <tr className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                <th className="py-3 pr-3 font-semibold">Биржа</th>
                <th className="py-3 pr-3 font-semibold">Рынок</th>
                <th className="py-3 pr-3 font-semibold">Статус</th>
                <th className="py-3 pr-3 text-right font-semibold">Пар</th>
                <th className="py-3 pr-3 text-right font-semibold">Время</th>
                <th className="py-3 pl-4 font-semibold">Детали</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.key} className="border-t border-[#171720]">
                  <td className="py-2.5 pr-3">
                    <span className="flex items-center gap-2.5 font-medium">
                      <ExDot ex={s.ex} className="h-2 w-2" />
                      {EX_BY_ID[s.ex].name}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-zinc-400">{s.market}</td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={cn(
                        'rounded px-2 py-0.5 text-[11px] font-semibold',
                        s.state === 'online' && 'bg-emerald-500/15 text-emerald-400',
                        s.state === 'error' && s.stale && 'bg-amber-500/15 text-amber-300',
                        s.state === 'error' && !s.stale && 'bg-rose-500/15 text-rose-400',
                        (s.state === 'loading' || s.state === 'idle') && 'bg-zinc-500/15 text-zinc-400',
                      )}
                    >
                      {s.state === 'online'
                        ? s.via === 'ws'
                          ? 'Онлайн · WS'
                          : s.via === 'proxy'
                            ? 'Онлайн · Прокси'
                            : 'Онлайн'
                        : s.state === 'error'
                          ? s.stale
                            ? 'Устарело'
                            : 'Ошибка'
                          : 'Загрузка…'}
                    </span>
                  </td>
                  <td className="mono py-2.5 pr-3 text-right">{s.state === 'online' || s.stale ? s.pairs : '—'}</td>
                  <td className="mono py-2.5 pr-3 text-right text-zinc-400">
                    {s.latency != null ? `${s.latency.toFixed(1)} с` : '—'}
                  </td>
                  <td className="py-2.5 pl-4 text-zinc-400">
                    {s.state === 'error'
                      ? s.stale && s.lastSuccessAt
                        ? `${s.error} (данные ${timeAgo(s.lastSuccessAt, now)})`
                        : s.error
                      : s.state === 'online'
                        ? timeAgo(s.updatedAt, now)
                        : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {errCount > 0 && (
            <button onClick={() => setShowErr((v) => !v)} className="mt-3 text-[12px] text-indigo-400 hover:text-indigo-300">
              {showErr ? 'Скрыть недоступные источники' : `Показать недоступные источники (${errCount})`}
            </button>
          )}
          <p className="mt-3 text-[11.5px] leading-relaxed text-zinc-600">
            BingX блокирует REST-запросы из браузера (CORS), поэтому тикеры подтягиваются через WebSocket по популярным
            монетам. Свечи BingX берутся с ближайшей доступной биржи.
          </p>
        </div>
      </div>
    </div>
  );
}
