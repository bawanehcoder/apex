// All localStorage access is wrapped so SSR / pre-hydration never throws.
// Functions return safe defaults on the server or when storage is unavailable.

const isBrowser = () => typeof window !== 'undefined' && typeof localStorage !== 'undefined';

export function loadJSON<T>(key: string, fallback: T): T {
  if (!isBrowser()) return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function saveJSON<T>(key: string, value: T): void {
  if (!isBrowser()) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // quota / serialization errors are non-fatal
  }
}

export function loadString(key: string, fallback: string): string {
  if (!isBrowser()) return fallback;
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveString(key: string, value: string): void {
  if (!isBrowser()) return;
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export const KEYS = {
  THEME: 'apex.theme',
  CTX: 'apex.ctx',
  WATCH: 'apex.watch',
  NOTIF: 'apex.notif',
  CALC_ACC: 'apex.calc.acc',
  CALC_RISK: 'apex.calc.risk',
  TRADES: 'apex.trades',
  AUTO_TRACK: 'apex.autoTrack',
  SIDEBAR_COLLAPSED: 'apex.sidebarCollapsed',
  TRADES_SORT: 'apex.trades.sort',
  // Alpha scanner (isolated state)
  ALPHA_CTX: 'apex.alpha.ctx',
  ALPHA_WATCH: 'apex.alpha.watch',
  ALPHA_TRADES: 'apex.alpha.trades',
  ALPHA_AUTO_TRACK: 'apex.alpha.autoTrack',
  ALPHA_SIDEBAR_COLLAPSED: 'apex.alpha.sidebarCollapsed',
  ALPHA_TRADES_SORT: 'apex.alpha.trades.sort',
  // Trade setup params (shared across both scanners)
  TRADE_STOP_PCT: 'apex.trade.stopPct',
  TRADE_TARGET_R: 'apex.trade.targetR',
  TRADE_TRAILING_PCT: 'apex.trade.trailingPct',
  TRADE_EXPIRE_MIN: 'apex.trade.expireMin',
  TRADE_RETRACK_MIN: 'apex.trade.retrackMin',
  TRADE_MAX_OPEN: 'apex.trade.maxOpen',
  TRADE_MACRO_FILTER: 'apex.trade.useMacroFilter',
  ALPHA_MIN_LIQUIDITY_K: 'apex.alpha.minLiquidityK',
  // Per-source poll cadence
  FUTURES_INTERVAL: 'apex.interval',
  ALPHA_INTERVAL: 'apex.alpha.interval',
  // Weight tuning (per-engine multiplier, 0..2)
  ENGINE_WEIGHT_MULT: 'apex.engine.weightMult',
  // Drawdown circuit breaker
  BREAKER_R: 'apex.breaker.thresholdR',
  BREAKER_TRIPPED: 'apex.breaker.tripped', // "YYYY-MM-DD" if tripped today
  // Multi-timeframe filter
  USE_MTF_FILTER: 'apex.trade.useMtfFilter',
  // Correlation gate
  USE_CORRELATION_GATE: 'apex.trade.useCorrelationGate',
  CORRELATION_THRESHOLD: 'apex.trade.correlationThreshold',
  ALPHA_STRATEGY: 'apex.alpha.strategy',
} as const;
