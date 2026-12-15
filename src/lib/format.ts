export function fmtPrice(p: number | null | undefined): string {
  if (p == null || !isFinite(p)) return '—';
  const a = Math.abs(p);
  if (a === 0) return '0';
  if (a >= 10000) return p.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  if (a >= 1000) return p.toFixed(2);
  if (a >= 10) return p.toFixed(3);
  if (a >= 1) return p.toFixed(4);
  if (a >= 0.1) return p.toFixed(5);
  if (a >= 0.01) return p.toFixed(5);
  if (a >= 0.0001) return p.toFixed(7);
  return p.toFixed(9).replace(/0+$/, '');
}

export function fmtUsd(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  const f = (x: number, s: string) =>
    x.toLocaleString('ru-RU', { maximumFractionDigits: x >= 100 ? 0 : x >= 10 ? 1 : 2 }) + s;
  if (a >= 1e12) return '$' + f(v / 1e12, ' трлн');
  if (a >= 1e9) return '$' + f(v / 1e9, ' млрд');
  if (a >= 1e6) return '$' + f(v / 1e6, ' млн');
  if (a >= 1e3) return '$' + f(v / 1e3, ' тыс');
  return '$' + f(v, '');
}

export function fmtUsdShort(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  return '$' + v.toFixed(0);
}

export function fmtPct(v: number | null | undefined, digits = 2, sign = true): string {
  if (v == null || !isFinite(v)) return '—';
  return (sign && v > 0 ? '+' : '') + v.toFixed(digits) + '%';
}

export function fmtX(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return '—';
  return '×' + (v >= 100 ? v.toFixed(0) : v.toFixed(2));
}

/** Парсит числа с суффиксами: 500k, 10m, 1.5b (латиница и кириллица) */
export function parseNum(s: string): number | null {
  const str = s.trim().toLowerCase().replace(',', '.').replace(/\s/g, '');
  if (!str) return null;
  const m = str.match(/^(-?\d*\.?\d+)([kmbкмб])?$/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  const suf = m[2];
  if (suf === 'k' || suf === 'к') n *= 1e3;
  else if (suf === 'm' || suf === 'м') n *= 1e6;
  else if (suf === 'b' || suf === 'б') n *= 1e9;
  return n;
}

export function timeAgo(ts: number | null, now = Date.now()): string {
  if (!ts) return '—';
  const s = Math.round((now - ts) / 1000);
  if (s < 3) return 'сейчас';
  if (s < 60) return `${s} с назад`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин назад`;
  return `${Math.floor(m / 60)} ч назад`;
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function fmtAxisPrice(p: number, ref: number): string {
  const a = Math.abs(ref);
  if (a >= 1000) return p.toFixed(2);
  if (a >= 10) return p.toFixed(3);
  if (a >= 1) return p.toFixed(4);
  if (a >= 0.01) return p.toFixed(5);
  if (a >= 0.0001) return p.toFixed(7);
  return p.toFixed(9);
}
