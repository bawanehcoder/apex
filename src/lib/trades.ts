import type { BinanceTicker, EngineName, Kline, Signal, Trade, TradeStats, TradeStatus } from './types';
import { computeTradeSetup, type TradeSetupOptions } from './scoring';

/** Default expiry when no override is passed. Legacy 48 h; callers should pass the user-configured value. */
export const TRADE_EXPIRY_MS = 48 * 60 * 60 * 1000;
export const TRADE_HISTORY_CAP = 200;

export interface TradeOutcome {
  status: Exclude<TradeStatus, 'open' | 'cancelled'>;
  price: number;
  at: number;
}

export interface OpenTradeOptions extends TradeSetupOptions {
  /** Trailing-stop distance as % of entry. 0 disables. Stored on the trade. */
  trailingPct?: number;
}

/** Open a trade from a signal; returns null if one is already open for the symbol. */
export function tradeFromSignal(
  existing: Trade[],
  d: Signal,
  auto: boolean,
  opts: OpenTradeOptions = {}
): Trade | null {
  if (existing.find((t) => t.sym === d.sym && t.status === 'open')) return null;
  const setup = computeTradeSetup(d, opts);
  // Snapshot per-engine directional score for later edge-report analysis.
  const openEngines: Partial<Record<EngineName, number>> = {};
  for (const [name, engine] of Object.entries(d.engines) as Array<[EngineName, { l: number; s: number }]>) {
    const v = d.dir === 'long' ? engine.l : engine.s;
    if (v > 0) openEngines[name] = v;
  }
  return {
    id: d.sym + '_' + Date.now(),
    sym: d.sym,
    dir: d.dir,
    entry: setup.entry,
    stop: setup.stop,
    target: setup.target,
    atr: setup.atrVal,
    openedAt: Date.now(),
    openScore: d.score,
    tier: d.tier,
    status: 'open',
    autoTracked: auto,
    openEngines,
    enginesAgreeAtOpen: d.dir === 'long' ? d.enginesAgreeL : d.enginesAgreeS,
    highWater: setup.entry,
    trailedStop: setup.stop,
    openStopPct: opts.stopPct,
    openTargetR: opts.targetR,
    openTrailingPct: opts.trailingPct,
  };
}

export interface OutcomeCheck {
  /** Resolved outcome, or null if trade is still open. */
  outcome: TradeOutcome | null;
  /** Best favourable price seen since open (high for longs, low for shorts). */
  highWater: number;
  /** Current active stop after trailing (= max(originalStop, trail) for long). */
  trailedStop: number;
}

/**
 * Check a single trade against klines (and/or a last-price fallback) for a hit,
 * applying trailing-stop logic as we walk candles chronologically.
 *
 * Returns:
 *   - outcome: `null` if still open, otherwise `{ status, price, at }`.
 *   - highWater / trailedStop: updated state (callers persist these so the
 *     trailing stop only tightens across successive checks).
 *
 * Status semantics:
 *   - `target` — hard target hit
 *   - `stop`   — price crossed the *original* stop (never trailed up)
 *   - `trail`  — price crossed the trailed stop (which is above entry for long)
 *
 * Conservative rule: if a single candle spans both the active stop and the
 * target, the stop wins (we can't disambiguate chronology within a candle).
 */
export function checkTradeOutcome(
  trade: Trade,
  klines: Kline[] | undefined,
  currentPrice: number | null,
  trailingPct: number = 0
): OutcomeCheck {
  const trailDist = trailingPct > 0 ? trade.entry * (trailingPct / 100) : 0;
  // Resume from previously-persisted state — trailing only ratchets forward.
  let highWater = trade.highWater ?? trade.entry;
  let activeStop = trade.trailedStop ?? trade.stop;

  const applyTrail = () => {
    if (trailDist <= 0) return;
    if (trade.dir === 'long') {
      const candidate = highWater - trailDist;
      if (candidate > activeStop) activeStop = candidate;
    } else {
      const candidate = highWater + trailDist;
      if (candidate < activeStop) activeStop = candidate;
    }
  };

  const stopStatus = (): 'stop' | 'trail' => {
    if (trade.dir === 'long') return activeStop > trade.stop ? 'trail' : 'stop';
    return activeStop < trade.stop ? 'trail' : 'stop';
  };

  if (klines && klines.length) {
    // 15 min tolerance so the candle that was forming at open time still counts
    const relevant = klines.filter((k) => k.t >= trade.openedAt - 15 * 60 * 1000);
    for (const c of relevant) {
      if (trade.dir === 'long') {
        // Update highWater from this candle's high, then the trailed stop.
        if (c.h > highWater) { highWater = c.h; applyTrail(); }
        // Conservative: check stop before target.
        if (c.l <= activeStop) {
          return {
            outcome: { status: stopStatus(), price: activeStop, at: c.t },
            highWater, trailedStop: activeStop,
          };
        }
        if (c.h >= trade.target) {
          return {
            outcome: { status: 'target', price: trade.target, at: c.t },
            highWater, trailedStop: activeStop,
          };
        }
      } else {
        if (c.l < highWater) { highWater = c.l; applyTrail(); }
        if (c.h >= activeStop) {
          return {
            outcome: { status: stopStatus(), price: activeStop, at: c.t },
            highWater, trailedStop: activeStop,
          };
        }
        if (c.l <= trade.target) {
          return {
            outcome: { status: 'target', price: trade.target, at: c.t },
            highWater, trailedStop: activeStop,
          };
        }
      }
    }
  }

  if (currentPrice != null) {
    if (trade.dir === 'long') {
      if (currentPrice > highWater) { highWater = currentPrice; applyTrail(); }
      if (currentPrice <= activeStop) {
        return {
          outcome: { status: stopStatus(), price: currentPrice, at: Date.now() },
          highWater, trailedStop: activeStop,
        };
      }
      if (currentPrice >= trade.target) {
        return {
          outcome: { status: 'target', price: currentPrice, at: Date.now() },
          highWater, trailedStop: activeStop,
        };
      }
    } else {
      if (currentPrice < highWater) { highWater = currentPrice; applyTrail(); }
      if (currentPrice >= activeStop) {
        return {
          outcome: { status: stopStatus(), price: currentPrice, at: Date.now() },
          highWater, trailedStop: activeStop,
        };
      }
      if (currentPrice <= trade.target) {
        return {
          outcome: { status: 'target', price: currentPrice, at: Date.now() },
          highWater, trailedStop: activeStop,
        };
      }
    }
  }

  return { outcome: null, highWater, trailedStop: activeStop };
}

/** Returns an updated trade with closed status / pnl / rMult filled in. */
export function closeTrade(trade: Trade, outcome: TradeOutcome): Trade {
  const delta = trade.dir === 'long' ? outcome.price - trade.entry : trade.entry - outcome.price;
  const pnlPct = (delta / trade.entry) * 100;
  const risk = Math.abs(trade.entry - trade.stop);
  const rMult = risk > 0 ? delta / risk : 0;
  return {
    ...trade,
    status: outcome.status,
    closedAt: outcome.at,
    closedPrice: outcome.price,
    pnlPct,
    rMult,
  };
}

export interface ProcessedTrades {
  trades: Trade[];
  closed: Array<{ trade: Trade; outcome: TradeOutcome }>;
}

export function processOpenTrades(
  trades: Trade[],
  tickers: Record<string, BinanceTicker>,
  klines: Record<string, Kline[]>,
  expireMs: number = TRADE_EXPIRY_MS,
  trailingPct: number = 0
): ProcessedTrades {
  const next: Trade[] = [];
  const closedNow: Array<{ trade: Trade; outcome: TradeOutcome }> = [];

  for (const t of trades) {
    if (t.status !== 'open') {
      next.push(t);
      continue;
    }
    const tk = tickers[t.sym];
    const lastPrice = tk ? parseFloat(tk.lastPrice) : null;

    // Trail-aware check (also updates highWater / trailedStop).
    const check = checkTradeOutcome(t, klines[t.sym], lastPrice, trailingPct);

    if (check.outcome) {
      const closed = closeTrade({ ...t, highWater: check.highWater, trailedStop: check.trailedStop }, check.outcome);
      next.push(closed);
      closedNow.push({ trade: closed, outcome: check.outcome });
      continue;
    }

    // Expiry sweep — still-open trade that has run past its allotted time.
    if (Date.now() - t.openedAt > expireMs) {
      const outcome: TradeOutcome = {
        status: 'expired',
        price: lastPrice ?? t.entry,
        at: Date.now(),
      };
      const closed = closeTrade({ ...t, highWater: check.highWater, trailedStop: check.trailedStop }, outcome);
      next.push(closed);
      closedNow.push({ trade: closed, outcome });
      continue;
    }

    // Still open — persist updated trailing state.
    next.push({ ...t, highWater: check.highWater, trailedStop: check.trailedStop });
  }
  return { trades: next, closed: closedNow };
}

/** Enforce the history cap while keeping all open trades. */
export function trimTrades(trades: Trade[]): Trade[] {
  const open = trades.filter((t) => t.status === 'open');
  const closed = trades
    .filter((t) => t.status !== 'open')
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
    .slice(0, TRADE_HISTORY_CAP);
  return [...open, ...closed];
}

/**
 * Classify any closed trade as a win / loss / breakeven by the sign of
 * its realised rMult. This means a trailing-stop exit that ended in profit
 * counts as a win (not a "stop"), and an expired trade that drifted positive
 * counts as a win too — matching how a real book would be graded.
 */
export function isWin(t: Trade): boolean {
  return t.status !== 'open' && (t.rMult ?? 0) > 0;
}
export function isLoss(t: Trade): boolean {
  return t.status !== 'open' && (t.rMult ?? 0) < 0;
}

export function tradeStats(trades: Trade[]): TradeStats {
  const open    = trades.filter((t) => t.status === 'open').length;
  const wins    = trades.filter(isWin).length;
  const losses  = trades.filter(isLoss).length;
  const expired = trades.filter((t) => t.status === 'expired' || t.status === 'cancelled').length;
  const closed  = wins + losses;
  const winRate = closed > 0 ? (wins / closed) * 100 : 0;
  const totalR  = trades
    .filter((t) => t.status !== 'open')
    .reduce((a, t) => a + (t.rMult ?? 0), 0);
  return { open, wins, losses, expired, closed, winRate, totalR };
}

export function getOpenTrade(trades: Trade[], sym: string): Trade | null {
  return trades.find((t) => t.sym === sym && t.status === 'open') ?? null;
}

/**
 * Returns true if any trade for `sym` was opened within the last `windowMs`.
 * Used to rate-limit auto-track so the same symbol isn't re-tracked the
 * moment a prior trade closes.
 */
export function inRetrackCooldown(trades: Trade[], sym: string, windowMs: number): boolean {
  if (windowMs <= 0) return false;
  const cutoff = Date.now() - windowMs;
  return trades.some((t) => t.sym === sym && t.openedAt > cutoff);
}

/** Number of currently-open trades across a list. */
export function openCount(trades: Trade[]): number {
  return trades.reduce((n, t) => n + (t.status === 'open' ? 1 : 0), 0);
}

// ── Edge report ──────────────────────────────────────────────────────

export interface EngineEdge {
  engine: string;
  fires: number;        // closed trades where this engine had score > 0 at open
  wins: number;         // of those, hit target
  losses: number;       // of those, hit stop
  expiries: number;     // of those, expired (or cancelled)
  winRate: number;      // wins / (wins + losses)
  avgR: number;         // average R-multiple across closed trades where this engine fired
}

export interface TierEdge {
  tier: 'GOD' | 'ELITE' | 'GOOD';
  fires: number;
  wins: number;
  losses: number;
  winRate: number;
  avgR: number;
}

export interface SourceEdge {
  source: 'futures' | 'alpha';
  closed: number;
  wins: number;
  winRate: number;
  totalR: number;
}

export interface SymbolEdge {
  sym: string;
  closed: number;
  wins: number;
  totalR: number;
}

function rOrZero(t: Trade): number {
  return t.rMult ?? 0;
}

export function engineEdge(trades: Trade[]): EngineEdge[] {
  const closed = trades.filter((t) => t.status !== 'open');
  const engineBuckets = new Map<string, Trade[]>();
  for (const t of closed) {
    if (!t.openEngines) continue;
    for (const [name, score] of Object.entries(t.openEngines)) {
      if (!score || score <= 0) continue;
      const arr = engineBuckets.get(name) ?? [];
      arr.push(t);
      engineBuckets.set(name, arr);
    }
  }
  const rows: EngineEdge[] = [];
  for (const [engine, list] of engineBuckets.entries()) {
    const wins = list.filter(isWin).length;
    const losses = list.filter(isLoss).length;
    // Trades that drifted to exactly breakeven — rare, counted separately.
    const expiries = list.filter((t) => t.status === 'expired' && (t.rMult ?? 0) === 0).length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : 0;
    const avgR = list.length > 0
      ? list.reduce((s, t) => s + rOrZero(t), 0) / list.length
      : 0;
    rows.push({ engine, fires: list.length, wins, losses, expiries, winRate, avgR });
  }
  return rows.sort((a, b) => b.fires - a.fires);
}

export function tierEdge(trades: Trade[]): TierEdge[] {
  const closed = trades.filter((t) => t.status !== 'open');
  const tiers: Array<'GOD' | 'ELITE' | 'GOOD'> = ['GOD', 'ELITE', 'GOOD'];
  return tiers.map((tier) => {
    const list = closed.filter((t) => t.tier === tier);
    const wins = list.filter(isWin).length;
    const losses = list.filter(isLoss).length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : 0;
    const avgR = list.length > 0
      ? list.reduce((s, t) => s + rOrZero(t), 0) / list.length
      : 0;
    return { tier, fires: list.length, wins, losses, winRate, avgR };
  });
}

export function sourceEdge(trades: Trade[], source: 'futures' | 'alpha'): SourceEdge {
  const list = trades.filter((t) => (t.source ?? 'futures') === source && t.status !== 'open');
  const wins = list.filter(isWin).length;
  const losses = list.filter(isLoss).length;
  const closed = wins + losses;
  const totalR = list.reduce((s, t) => s + rOrZero(t), 0);
  const winRate = closed > 0 ? (wins / closed) * 100 : 0;
  return { source, closed, wins, winRate, totalR };
}

/**
 * 7 × 24 grid (day × hour-of-day, all local time at trade open) of
 * per-bucket closed-trade stats. Useful for spotting time-of-day edge.
 */
export interface HeatCell {
  day: number;   // 0 = Sun ... 6 = Sat
  hour: number;  // 0..23
  fires: number;
  wins: number;
  avgR: number;
}

export function timeHeatmap(trades: Trade[]): HeatCell[] {
  const closed = trades.filter((t) => t.status !== 'open');
  const grid = new Map<string, Trade[]>();
  for (const t of closed) {
    const d = new Date(t.openedAt);
    const key = `${d.getDay()}-${d.getHours()}`;
    const arr = grid.get(key) ?? [];
    arr.push(t);
    grid.set(key, arr);
  }
  const out: HeatCell[] = [];
  for (let day = 0; day < 7; day++) {
    for (let hour = 0; hour < 24; hour++) {
      const list = grid.get(`${day}-${hour}`) ?? [];
      if (!list.length) {
        out.push({ day, hour, fires: 0, wins: 0, avgR: 0 });
        continue;
      }
      const wins = list.filter(isWin).length;
      const avgR = list.reduce((s, t) => s + rOrZero(t), 0) / list.length;
      out.push({ day, hour, fires: list.length, wins, avgR });
    }
  }
  return out;
}

export function symbolEdge(trades: Trade[]): SymbolEdge[] {
  const closed = trades.filter((t) => t.status !== 'open');
  const buckets = new Map<string, Trade[]>();
  for (const t of closed) {
    const arr = buckets.get(t.sym) ?? [];
    arr.push(t);
    buckets.set(t.sym, arr);
  }
  return [...buckets.entries()]
    .map(([sym, list]) => ({
      sym,
      closed: list.length,
      wins: list.filter(isWin).length,
      totalR: list.reduce((s, t) => s + rOrZero(t), 0),
    }))
    .sort((a, b) => b.totalR - a.totalR);
}
