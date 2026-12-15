export type ExId =
  | 'binance'
  | 'bybit'
  | 'okx'
  | 'gate'
  | 'bitget'
  | 'kraken'
  | 'cryptocom'
  | 'bitrue'
  | 'hyperliquid'
  | 'dydx'
  | 'aster'
  | 'blofin'
  | 'bingx';

export type Market = 'SPOT' | 'PERP';

export type TF = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '24h';
export const TFS: TF[] = ['1m', '5m', '15m', '30m', '1h', '4h', '24h'];
export const TF_LABEL: Record<TF, string> = {
  '1m': '1м',
  '5m': '5м',
  '15m': '15м',
  '30m': '30м',
  '1h': '1ч',
  '4h': '4ч',
  '24h': '24ч',
};
export const TF_MIN: Record<TF, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
  '24h': 1440,
};

export interface TfMetric {
  chg: number | null;
  surge: number | null;
  vol: number | null;
}

export interface Ticker {
  id: string;
  ex: ExId;
  market: Market;
  /** нативный символ биржи (для свечей / TradingView) */
  symbol: string;
  base: string;
  quote: string;
  price: number;
  chg24: number;
  high?: number;
  low?: number;
  vol24: number;
  /** фандинг, % (нормализованный к 8ч, если известен интервал) */
  funding?: number;
  /** исходный интервал фандинга биржи, ч */
  fundingIntervalH?: number;
  /** время последнего получения котировки, мс */
  updatedAt?: number;
  tfm?: Partial<Record<TF, TfMetric>>;
  demo?: boolean;
}

export type SourceState = 'idle' | 'loading' | 'online' | 'error';

export interface SourceStatus {
  key: string;
  ex: ExId;
  market: Market;
  state: SourceState;
  pairs: number;
  latency: number | null;
  updatedAt: number | null;
  lastSuccessAt?: number | null;
  stale?: boolean;
  fails?: number;
  via?: 'rest' | 'ws' | 'proxy';
  error?: string;
}

export type DataMode = 'auto' | 'real' | 'demo';

export type MetricId = 'vol' | 'surge' | 'chg' | 'absChg' | 'range' | 'funding' | 'price';

export interface CustomFilter {
  id: string;
  metric: MetricId;
  tf: TF;
  min: string;
  max: string;
  enabled: boolean;
}

export interface FilterState {
  search: string;
  onlyFav: boolean;
  uniqueOnly: boolean;
  hideBlack: boolean;
  market: 'ALL' | Market;
  exchanges: ExId[];
  custom: CustomFilter[];
  preset: string | null;
}

export interface AlertRule {
  id: string;
  tickerId: string;
  label: string;
  kind: 'price' | 'chg24';
  cond: 'above' | 'below';
  value: number;
  createdAt: number;
  triggeredAt?: number;
}
