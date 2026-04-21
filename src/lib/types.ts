export type Direction = 'long' | 'short';
export type Tier = 'GOD' | 'ELITE' | 'GOOD';
export type FilterKind = 'all' | 'long' | 'short' | 'watch';
export type SortKind = 'score' | 'change' | 'vol' | 'fr';

export interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
  highPrice: string;
  lowPrice: string;
}

export interface Kline {
  t: number; // open time (ms)
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface TA {
  rsi: number;
  ema20: number;
  ema50: number;
  atr: number;
  last: number;
}

export interface SignalPill {
  t: string; // CSS class, e.g. 'sig-FR-neg'
  x: string; // display text
}

export interface EngineResult {
  l: number;
  s: number;
  sg: SignalPill[];
  noDirection?: boolean;
}

export type EngineName =
  | 'funding'
  | 'oi'
  | 'vol'
  | 'struct'
  | 'momentum'
  | 'squeeze'
  | 'divergence'
  | 'rsi'
  | 'trend'
  | 'persist';

export type Engines = Record<EngineName, EngineResult>;

export interface Signal {
  sym: string;
  dir: Direction;
  score: number;
  tier: Tier;
  finalL: number;
  finalS: number;
  price: number;
  change: number;
  vol24: number;
  fr: number;
  oiChange: number;
  pricePos: number;
  rsiVal: number | null;
  atrVal: number | null;
  ema20: number | null;
  ema50: number | null;
  enginesAgreeL: number;
  enginesAgreeS: number;
  engines: Engines;
  signals: SignalPill[];
  contradiction: boolean;
}

export interface CtxEntry {
  longHits: number;
  shortHits: number;
  oi?: number;
  t?: number;
}

export type TradeStatus = 'open' | 'target' | 'stop' | 'expired' | 'cancelled';

export interface Trade {
  id: string;
  sym: string;
  dir: Direction;
  entry: number;
  stop: number;
  target: number;
  atr: number;
  openedAt: number;
  openScore: number;
  tier: Tier;
  status: TradeStatus;
  closedAt?: number;
  closedPrice?: number;
  pnlPct?: number;
  rMult?: number;
  autoTracked: boolean;
}

export interface TradeStats {
  open: number;
  wins: number;
  losses: number;
  expired: number;
  closed: number;
  winRate: number;
  totalR: number;
}

export type AutoTrackTier = 'off' | 'god' | 'elite';

export interface ScannerControls {
  interval: number;
  minScore: number;
  maxRes: number;
  minVolM: number;
  search: string;
  sort: SortKind;
  autoTrack: AutoTrackTier;
}

export interface ToastMsg {
  id: number;
  msg: string;
  type: 'ok' | 'er' | 'in' | 'go';
}

export interface AdviceEntry {
  text: string;
  loading: boolean;
  error?: string;
  ts: number;          // when the last attempt finished
  cached?: boolean;    // server told us it was a cache hit
  model?: string;
}

export type Theme = 'dark' | 'light';
