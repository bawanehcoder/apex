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
  | 'persist'
  // Alpha-spot engines (replace futures-only ones)
  | 'liquidity'
  | 'listing_age'
  | 'mcap_fdv'
  | 'vol_expansion';

export type Engines = Partial<Record<EngineName, EngineResult>>;

export type SignalSource = 'futures' | 'alpha';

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
  // Source discriminator — absent means 'futures' (backwards-compatible)
  source?: SignalSource;
  // Alpha-only metadata (present when source === 'alpha')
  alphaId?: string;          // e.g. "ALPHA_175"
  tokenName?: string;        // human-readable name from token list
  iconUrl?: string;          // token icon
  liquidity?: number;        // USD liquidity pool depth
  listingTime?: number;      // ms — when it was listed on Alpha
  mcap?: number;             // market cap (USD)
  fdv?: number;              // fully-diluted valuation (USD)
  volExpansion?: number;     // current-bar volume / 20-bar avg (ratio)
}

export interface CtxEntry {
  longHits: number;
  shortHits: number;
  oi?: number;
  t?: number;
}

export type TradeStatus = 'open' | 'target' | 'stop' | 'trail' | 'expired' | 'cancelled';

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
  source?: SignalSource;
  /**
   * Per-engine directional score at open time (engineName → score in the
   * direction of the trade). Used by the edge report to compute per-engine
   * win rate. Absent on trades from before this field was added.
   */
  openEngines?: Partial<Record<EngineName, number>>;
  /** enginesAgreeL or enginesAgreeS at open (whichever side matches dir). */
  enginesAgreeAtOpen?: number;
  /**
   * Best price reached in the favourable direction since open. For longs
   * this is the highest high; for shorts the lowest low. Persisted each
   * time processOpenTrades runs so trailing-stop logic is idempotent.
   */
  highWater?: number;
  /**
   * The currently-active stop after trailing. Starts at `stop`, can only
   * tighten. Displayed so the user sees where the protective stop actually
   * sits (not just the original one).
   */
  trailedStop?: number;
  /** Stop %, target R, trail % in effect when this trade opened (for audit). */
  openStopPct?: number;
  openTargetR?: number;
  openTrailingPct?: number;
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
  /** Stop-loss distance as a percentage of entry price. Default 1 (= 1%). */
  stopPct: number;
  /** Target distance as an R-multiple (1R = stop distance). Default 10. */
  targetR: number;
  /**
   * Trailing-stop band, as a percentage of entry price. When price moves
   * favourably, the stop ratchets up to `highWater - trailingPct%` (long)
   * or down to `lowWater + trailingPct%` (short). The stop can only tighten,
   * never loosen. Set to 0 to disable trailing. Default 1 (= 1%).
   */
  trailingPct: number;
  /** Minutes before an open trade auto-expires if neither target nor stop hit. Default 5. */
  expireMin: number;
  /**
   * Minutes a symbol is locked from auto-track after opening any trade
   * (open or closed). Prevents the same symbol from being re-tracked
   * every time it re-qualifies right after a prior trade closes.
   * Manual Track button ignores this cooldown. Default 30.
   */
  retrackMin: number;
  /** Max number of simultaneously open trades. Auto-track stops at this cap. Default 5. */
  maxOpen: number;
  /** Futures-only: require BTC 1h EMA-50 alignment to auto-track alt trades. Default true. */
  useMacroFilter: boolean;
  /** Alpha-only: hard liquidity floor (USD, in thousands). Signals below this are dropped. Default 500. */
  minLiquidityK: number;
  /**
   * Daily drawdown breaker — if today's realised R falls at or below
   * this (negative) value, auto-track is disabled for the rest of the
   * calendar day. 0 or positive disables the breaker. Default -5.
   */
  breakerR: number;
  /** Multi-timeframe filter: require 1h EMA-50 alignment to auto-track. */
  useMtfFilter: boolean;
  /** Correlation gate: refuse new auto-track if too correlated with open trades. */
  useCorrelationGate: boolean;
  /** Correlation threshold above which new trades are blocked. Default 0.7. */
  correlationThreshold: number;
  /**
   * Alpha-only strategy selector.
   *   'confluence' — the default 10-engine score on 15m TA.
   *   'fast_trend' — 5m EMA-20/50 trend is a hard filter; 1m direction
   *                  must match. Fetches 1m+5m klines on a 60s cadence.
   */
  alphaStrategy: 'confluence' | 'fast_trend';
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
