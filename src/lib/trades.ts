import type { BinanceTicker, Kline, Signal, Trade, TradeStats, TradeStatus } from './types';
import { computeTradeSetup } from './scoring';

export const TRADE_EXPIRY_MS = 48 * 60 * 60 * 1000;
export const TRADE_HISTORY_CAP = 200;

export interface TradeOutcome {
  status: Exclude<TradeStatus, 'open' | 'cancelled'>;
  price: number;
  at: number;
}

/** Open a trade from a signal; returns null if one is already open for the symbol. */
export function tradeFromSignal(
  existing: Trade[],
  d: Signal,
  auto: boolean
): Trade | null {
  if (existing.find((t) => t.sym === d.sym && t.status === 'open')) return null;
  const setup = computeTradeSetup(d);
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
  };
}

/**
 * Check a single trade against klines (and/or a last-price fallback) for a hit.
 * Returns outcome or null. Conservative rule: if a single candle spans both
 * stop and target, stop wins.
 */
export function checkTradeOutcome(
  trade: Trade,
  klines: Kline[] | undefined,
  currentPrice: number | null
): TradeOutcome | null {
  if (klines && klines.length) {
    // 15 min tolerance so a candle that was open when the trade fired still counts
    const relevant = klines.filter((k) => k.t >= trade.openedAt - 15 * 60 * 1000);
    for (const c of relevant) {
      if (trade.dir === 'long') {
        if (c.l <= trade.stop)   return { status: 'stop',   price: trade.stop,   at: c.t };
        if (c.h >= trade.target) return { status: 'target', price: trade.target, at: c.t };
      } else {
        if (c.h >= trade.stop)   return { status: 'stop',   price: trade.stop,   at: c.t };
        if (c.l <= trade.target) return { status: 'target', price: trade.target, at: c.t };
      }
    }
  }
  if (currentPrice != null) {
    if (trade.dir === 'long') {
      if (currentPrice <= trade.stop)   return { status: 'stop',   price: currentPrice, at: Date.now() };
      if (currentPrice >= trade.target) return { status: 'target', price: currentPrice, at: Date.now() };
    } else {
      if (currentPrice >= trade.stop)   return { status: 'stop',   price: currentPrice, at: Date.now() };
      if (currentPrice <= trade.target) return { status: 'target', price: currentPrice, at: Date.now() };
    }
  }
  return null;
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
  klines: Record<string, Kline[]>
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

    if (Date.now() - t.openedAt > TRADE_EXPIRY_MS) {
      const outcome: TradeOutcome = {
        status: 'expired',
        price: lastPrice ?? t.entry,
        at: Date.now(),
      };
      const closed = closeTrade(t, outcome);
      next.push(closed);
      closedNow.push({ trade: closed, outcome });
      continue;
    }

    const outcome = checkTradeOutcome(t, klines[t.sym], lastPrice);
    if (outcome) {
      const closed = closeTrade(t, outcome);
      next.push(closed);
      closedNow.push({ trade: closed, outcome });
    } else {
      next.push(t);
    }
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

export function tradeStats(trades: Trade[]): TradeStats {
  const open    = trades.filter((t) => t.status === 'open').length;
  const wins    = trades.filter((t) => t.status === 'target').length;
  const losses  = trades.filter((t) => t.status === 'stop').length;
  const expired = trades.filter((t) => t.status === 'expired' || t.status === 'cancelled').length;
  const closed  = wins + losses;
  const winRate = closed > 0 ? (wins / closed) * 100 : 0;
  const totalR  = trades
    .filter((t) => t.status === 'target' || t.status === 'stop')
    .reduce((a, t) => a + (t.rMult ?? 0), 0);
  return { open, wins, losses, expired, closed, winRate, totalR };
}

export function getOpenTrade(trades: Trade[], sym: string): Trade | null {
  return trades.find((t) => t.sym === sym && t.status === 'open') ?? null;
}
