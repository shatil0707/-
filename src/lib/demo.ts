import type { ExId, Market, TF, Ticker, TfMetric } from '../types';
import { TFS, TF_MIN } from '../types';
import { SOURCES } from './exchanges';

const COINS: [string, number, number][] = [
  ['BTC', 97000, 3e10], ['ETH', 3400, 1.5e10], ['SOL', 190, 4e9], ['XRP', 2.3, 3e9], ['DOGE', 0.38, 2e9],
  ['BNB', 690, 1.2e9], ['ADA', 0.95, 8e8], ['AVAX', 41, 5e8], ['LINK', 24, 6e8], ['TON', 5.4, 3e8],
  ['DOT', 7.2, 2.5e8], ['TRX', 0.25, 4e8], ['LTC', 105, 3e8], ['BCH', 460, 2e8], ['NEAR', 5.5, 3e8],
  ['SUI', 4.2, 9e8], ['APT', 9.5, 2e8], ['ARB', 0.8, 2e8], ['OP', 1.9, 1.5e8], ['INJ', 23, 1.5e8],
  ['PEPE', 0.0000192, 7e8], ['SHIB', 0.0000245, 2e8], ['WIF', 2.3, 3e8], ['BONK', 0.000034, 1.5e8],
  ['FIL', 5.4, 1e8], ['ATOM', 6.8, 1e8], ['UNI', 12, 1.2e8], ['AAVE', 330, 2.2e8], ['ETC', 27, 9e7],
  ['XLM', 0.42, 1.8e8], ['HBAR', 0.3, 1.5e8], ['ICP', 11, 8e7], ['TIA', 5.8, 1.1e8], ['SEI', 0.42, 9e7],
  ['RUNE', 5.2, 5e7], ['FET', 1.4, 1.2e8], ['RENDER', 6.5, 9e7], ['IMX', 1.4, 5e7], ['STX', 1.8, 6e7],
  ['ALGO', 0.37, 4e7], ['ENA', 0.95, 2e8], ['JUP', 0.8, 6e7], ['PYTH', 0.35, 4e7], ['ONDO', 1.5, 1.2e8],
  ['WLD', 2.2, 1.4e8], ['ORDI', 28, 8e7], ['TAO', 410, 1.1e8], ['HYPE', 28, 4e8], ['TRUMP', 14, 3e8],
  ['PENGU', 0.03, 2e8], ['FARTCOIN', 1.1, 2.5e8], ['VIRTUAL', 2.1, 1.1e8], ['ZEC', 52, 9e7], ['XMR', 190, 4e7],
  ['DASH', 38, 3e7], ['MKR', 1600, 4e7], ['CRV', 0.8, 5e7], ['LDO', 1.4, 4e7], ['GMX', 28, 1e7],
  ['DYDX', 1.1, 3e7], ['SAND', 0.52, 3e7], ['MANA', 0.5, 2.5e7], ['AXS', 6.2, 3e7], ['GALA', 0.035, 4e7],
  ['APE', 0.9, 3e7], ['POPCAT', 0.9, 5e7], ['MOODENG', 0.22, 4e7], ['PNUT', 0.7, 6e7], ['GOAT', 0.5, 2.5e7],
  ['KAITO', 1.8, 5e7], ['UMA', 2.3, 2e7], ['ENS', 28, 4e7], ['COMP', 70, 3e7], ['SNX', 2.3, 2e7],
  ['EIGEN', 2.8, 3.5e7], ['ZRO', 3.4, 4e7], ['STRK', 0.38, 3e7], ['BLUR', 0.3, 1.5e7], ['PUMP', 0.006, 1.2e8],
  ['ICNT', 0.33, 6e6], ['FIGHT', 0.034, 5e6], ['RIVER', 1.1, 8e6], ['JOE', 0.05, 7e6], ['CFX', 0.12, 1.5e7],
  ['WLFI', 0.15, 9e7], ['SPK', 0.08, 2e7], ['SKY', 0.07, 1.5e7], ['ANTHROPIC', 120, 4e6], ['LIT', 1.9, 1e7],
  ['XPL', 0.9, 1.1e8], ['ASTER', 1.7, 2e8], ['EDEN', 0.4, 8e6], ['BARD', 0.8, 9e6], ['KITE', 0.12, 1e7],
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => {
  let u = 0;
  for (let i = 0; i < 6; i++) u += r();
  return (u - 3) / Math.sqrt(0.5);
};

interface DemoState {
  t: Ticker;
  vola: number;
  surgeBase: Partial<Record<TF, number>>;
}

const state = new Map<string, DemoState>();
const live = rng(Date.now() & 0xffffff);

function build(): void {
  for (const src of SOURCES) {
    const ex: ExId = src.ex;
    const market: Market = src.market;
    for (const [base, px, vol] of COINS) {
      const r = rng(hash(`${ex}${market}${base}`));
      // не каждая биржа листит каждую монету
      const coverage = ex === 'binance' || ex === 'bybit' || ex === 'okx' ? 0.92 : ex === 'hyperliquid' || ex === 'dydx' ? 0.5 : 0.7;
      if (r() > coverage) continue;
      const sym =
        ex === 'okx' ? (market === 'PERP' ? `${base}-USDT-SWAP` : `${base}-USDT`)
        : ex === 'gate' ? `${base}_USDT`
        : ex === 'bingx' || ex === 'blofin' || ex === 'dydx' ? `${base}-${ex === 'dydx' ? 'USD' : 'USDT'}`
        : ex === 'hyperliquid' ? base
        : `${base}USDT`;
      const share = market === 'PERP' ? 1 : 0.35;
      const exW = ex === 'binance' ? 1 : ex === 'bybit' ? 0.5 : ex === 'okx' ? 0.4 : 0.15 + r() * 0.15;
      const vola = 0.004 + r() * 0.02;
      const chg24 = gauss(r) * vola * 100 * 2.5;
      const price = px * (1 + (r() - 0.5) * 0.002);
      const t: Ticker = {
        id: `${ex}:${market}:${sym}`,
        ex,
        market,
        symbol: sym,
        base,
        quote: 'USDT',
        price,
        chg24,
        high: price * (1 + Math.abs(chg24) / 100 * 0.6 + vola * 2),
        low: price * (1 - Math.abs(chg24) / 100 * 0.6 - vola * 2),
        vol24: vol * share * exW * (0.5 + r()),
        funding: market === 'PERP' ? gauss(r) * 0.012 : undefined,
        demo: true,
      };
      const surgeBase: Partial<Record<TF, number>> = {};
      const spike = r() < 0.04 ? 4 + r() * 40 : 1;
      for (const tf of TFS) {
        if (tf === '24h') continue;
        surgeBase[tf] = Math.exp(gauss(r) * 0.45) * (tf === '1m' || tf === '5m' ? spike : Math.sqrt(spike));
      }
      state.set(t.id, { t, vola, surgeBase });
    }
  }
}

export function demoTickers(): Ticker[] {
  if (state.size === 0) build();
  const out: Ticker[] = [];
  for (const s of state.values()) {
    const t = s.t;
    // микродвижение цены
    const step = gauss(live) * s.vola * 0.08;
    t.price *= 1 + step;
    t.chg24 += step * 100;
    t.vol24 *= 1 + Math.abs(step) * 0.2;
    const tfm: Partial<Record<TF, TfMetric>> = {};
    for (const tf of TFS) {
      if (tf === '24h') continue;
      const m = TF_MIN[tf];
      const surge = Math.max(0.05, (s.surgeBase[tf] ?? 1) * Math.exp(gauss(live) * 0.05));
      s.surgeBase[tf] = s.surgeBase[tf]! * 0.98 + 0.02 * 1;
      tfm[tf] = {
        chg: (t.chg24 * Math.sqrt(m / 1440)) * 1.6 + gauss(live) * s.vola * 15 * Math.sqrt(m / 60) * (surge > 3 ? 2 : 1),
        surge,
        vol: ((t.vol24 * m) / 1440) * surge,
      };
    }
    out.push({ ...t, tfm });
  }
  return out;
}
