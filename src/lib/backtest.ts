// Backtest engine.
//
// Fetches historical 15m klines for N symbols, walks bar-by-bar, runs the
// same scoring function the live scanner uses, and simulates trade
// outcomes with the current stop/target/trail rules. Returns a synthetic
// Trade[] that the edge-report helpers can chew on directly.
//
// Simplifications (documented so the output is interpreted fairly):
//   • TA-only: funding + OI are unavailable historically without many
//     extra calls, so those engines score zero during replay. Means the
//     reported edge understates futures score for live play.
//   • Prelim score runs on every bar (no two-pass candidate filtering).
//   • No macro / multi-timeframe filter (could be added later; this is
//     about validating the signal itself).

import { getKlines, getKlinesBatch, getTickers24h } from './api';
import { computeTA, scoreSymbol, ema } from './scoring';
import { computeTradeSetup } from './scoring';
import type { BinanceTicker, CtxEntry, Kline, Signal, Trade, Tier } from './types';
import { loadWeightMult } from './weights';

export interface BacktestOptions {
  symbols: string[];       // explicit symbol universe to replay
  lookbackDays: number;    // 1..7 for manageable runtimes
  minScore: number;        // auto-track threshold
  tier: Tier | 'any';      // GOD / ELITE / any (minScore already gates)
  stopPct: number;
  targetR: number;
  trailingPct: number;
  expireMin: number;
  retrackMin: number;
  useMtfFilter: boolean;
}

export interface BacktestProgress {
  stage: 'fetching' | 'scoring' | 'done';
  symbolsDone?: number;
  symbolsTotal?: number;
}

export interface BacktestResult {
  trades: Trade[];              // simulated trades
  barsProcessed: number;
  symbolsProcessed: number;
  windowFrom: number;
  windowTo: number;
}

const BAR_MS = 15 * 60 * 1000;

/** Fake ticker synthesised from a kline so scoreSymbol's basic gates still work. */
function klineToTicker(sym: string, closes: number[], highs: number[], lows: number[], vols: number[]): BinanceTicker {
  const lastIdx = closes.length - 1;
  const high24 = Math.max(...highs.slice(-96));
  const low24 = Math.min(...lows.slice(-96));
  const pctChange24h = lastIdx >= 96
    ? ((closes[lastIdx] - closes[lastIdx - 96]) / closes[lastIdx - 96]) * 100
    : 0;
  const quoteVol24 = vols.slice(-96).reduce((s, v, i) => s + v * closes[closes.length - 96 + i], 0);
  return {
    symbol: sym,
    lastPrice: String(closes[lastIdx]),
    priceChangePercent: String(pctChange24h),
    quoteVolume: String(quoteVol24),
    highPrice: String(high24),
    lowPrice: String(low24),
  };
}

export async function runBacktest(
  opts: BacktestOptions,
  onProgress: (p: BacktestProgress) => void = () => {},
): Promise<BacktestResult> {
  // 1. How many 15m bars do we need? lookbackDays × 96 bars/day, plus 100
  //    for EMA/RSI warmup = a comfortable buffer.
  const bars = Math.min(1500, opts.lookbackDays * 96 + 100);

  // 2. Batch-fetch klines.
  onProgress({ stage: 'fetching', symbolsDone: 0, symbolsTotal: opts.symbols.length });
  const klines = await getKlinesBatch(opts.symbols, '15m', bars);
  onProgress({ stage: 'fetching', symbolsDone: opts.symbols.length, symbolsTotal: opts.symbols.length });

  // 3. Optional BTC 1h EMA-50 for MTF filter.
  let btcHourly: Kline[] = [];
  if (opts.useMtfFilter) {
    try { btcHourly = await getKlines('BTCUSDT', '1h', 200); } catch { /* ignore */ }
  }

  // Optional 24h tickers — used only for a final liveliness gate (fallback).
  let tickers: Record<string, BinanceTicker> = {};
  try { tickers = await getTickers24h(); } catch { /* ignore */ }

  // 4. Walk each bar across all symbols.
  onProgress({ stage: 'scoring', symbolsDone: 0, symbolsTotal: opts.symbols.length });
  const weightMult = loadWeightMult();
  const ctxBySym: Record<string, CtxEntry> = {};
  const trades: Trade[] = [];
  const openTrades = new Map<string, Trade>();
  const cooldownUntil = new Map<string, number>(); // retrack cooldown
  let barsProcessed = 0;
  let symsDone = 0;

  // Determine the common time range — each symbol's klines are independent,
  // so we iterate over each symbol separately.
  const windowStart = Date.now();
  let earliestBar = windowStart;

  for (const sym of opts.symbols) {
    const kl = klines[sym];
    if (!kl || kl.length < 50) { symsDone++; onProgress({ stage: 'scoring', symbolsDone: symsDone, symbolsTotal: opts.symbols.length }); continue; }

    if (kl[0].t < earliestBar) earliestBar = kl[0].t;

    const startIdx = Math.max(50, kl.length - opts.lookbackDays * 96);
    for (let i = startIdx; i < kl.length; i++) {
      barsProcessed++;
      const past = kl.slice(0, i + 1);
      const closes = past.map((k) => k.c);
      const highs = past.map((k) => k.h);
      const lows = past.map((k) => k.l);
      const vols = past.map((k) => k.v);
      const ta = computeTA(past.slice(-60));
      const ticker = klineToTicker(sym, closes, highs, lows, vols);

      // Close-management pass on any open trade for this symbol. We do this
      // BEFORE a new open so we don't accidentally open + close on the same bar.
      const existingTrade = openTrades.get(sym);
      if (existingTrade) {
        settleIfHit(existingTrade, kl[i], opts, trades, openTrades, cooldownUntil);
      }

      // Score the current bar. Historical funding/OI = 0.
      const { signal, nextCtx } = scoreSymbol({
        sym, ticker, funding: {}, oiNow: 0, prevOI: null,
        ta, minVolUSD: 0, ctx: ctxBySym[sym], weightMult,
      });
      ctxBySym[sym] = nextCtx;
      if (!signal) continue;

      // Gate: score + tier threshold.
      if (signal.score < opts.minScore) continue;
      if (opts.tier !== 'any' && signal.tier !== opts.tier) continue;

      // Retrack cooldown.
      const coolUntil = cooldownUntil.get(sym) ?? 0;
      if (kl[i].t < coolUntil) continue;

      // No concurrent trade in same symbol.
      if (openTrades.has(sym)) continue;

      // MTF filter: BTC 1h EMA-50 alignment with trade direction.
      if (opts.useMtfFilter && btcHourly.length >= 60) {
        const barTime = kl[i].t;
        // find last 1h close at or before barTime
        const idxH = lastIdxAtOrBefore(btcHourly, barTime);
        if (idxH >= 50) {
          const btcCloses = btcHourly.slice(0, idxH + 1).map((k) => k.c);
          const e50 = ema(btcCloses, 50);
          const last = btcCloses[btcCloses.length - 1];
          if (last > e50 && signal.dir === 'short') continue;
          if (last < e50 && signal.dir === 'long')  continue;
        }
      }

      // Open a virtual trade. Setup pins at bar close.
      const openedAt = kl[i].t + BAR_MS;
      const setup = computeTradeSetup({ ...signal, price: kl[i].c }, { stopPct: opts.stopPct, targetR: opts.targetR });
      const openEngines: Record<string, number> = {};
      for (const [name, engine] of Object.entries(signal.engines) as Array<[string, { l: number; s: number }]>) {
        const v = signal.dir === 'long' ? engine.l : engine.s;
        if (v > 0) openEngines[name] = v;
      }
      const trade: Trade = {
        id: `bt_${sym}_${openedAt}`,
        sym,
        dir: signal.dir,
        entry: setup.entry,
        stop: setup.stop,
        target: setup.target,
        atr: setup.atrVal,
        openedAt,
        openScore: signal.score,
        tier: signal.tier,
        status: 'open',
        autoTracked: true,
        source: 'futures',
        openEngines: openEngines as Trade['openEngines'],
        enginesAgreeAtOpen: signal.dir === 'long' ? signal.enginesAgreeL : signal.enginesAgreeS,
        highWater: setup.entry,
        trailedStop: setup.stop,
        openStopPct: opts.stopPct,
        openTargetR: opts.targetR,
        openTrailingPct: opts.trailingPct,
      };
      openTrades.set(sym, trade);
      cooldownUntil.set(sym, openedAt + opts.retrackMin * 60 * 1000);
    }

    // After processing a symbol: any still-open trade at end of window
    // closes as expired at the last bar's close.
    const hold = openTrades.get(sym);
    if (hold) {
      closeAsExpired(hold, kl[kl.length - 1], trades);
      openTrades.delete(sym);
    }

    symsDone++;
    onProgress({ stage: 'scoring', symbolsDone: symsDone, symbolsTotal: opts.symbols.length });
  }

  onProgress({ stage: 'done' });
  void tickers; // suppress unused — kept for future use
  return {
    trades,
    barsProcessed,
    symbolsProcessed: symsDone,
    windowFrom: earliestBar,
    windowTo: Date.now(),
  };
}

function lastIdxAtOrBefore(arr: Kline[], t: number): number {
  // Binary search — simple linear fallback ok for up to 200 bars.
  let idx = -1;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i].t <= t) idx = i;
    else break;
  }
  return idx;
}

// Walk a single bar, update trailing stop, and see if stop/target/trail hit.
function settleIfHit(
  trade: Trade,
  bar: Kline,
  opts: BacktestOptions,
  trades: Trade[],
  openTrades: Map<string, Trade>,
  cooldownUntil: Map<string, number>,
): void {
  const now = bar.t + BAR_MS;
  const trailDist = opts.trailingPct > 0 ? trade.entry * (opts.trailingPct / 100) : 0;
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

  if (trade.dir === 'long') {
    if (bar.h > highWater) { highWater = bar.h; applyTrail(); }
    // Conservative rule: check stop before target.
    if (bar.l <= activeStop) {
      close(trade, activeStop > trade.stop ? 'trail' : 'stop', activeStop, now, highWater, activeStop);
      trades.push(trade);
      openTrades.delete(trade.sym);
      return;
    }
    if (bar.h >= trade.target) {
      close(trade, 'target', trade.target, now, highWater, activeStop);
      trades.push(trade);
      openTrades.delete(trade.sym);
      return;
    }
  } else {
    if (bar.l < highWater) { highWater = bar.l; applyTrail(); }
    if (bar.h >= activeStop) {
      close(trade, activeStop < trade.stop ? 'trail' : 'stop', activeStop, now, highWater, activeStop);
      trades.push(trade);
      openTrades.delete(trade.sym);
      return;
    }
    if (bar.l <= trade.target) {
      close(trade, 'target', trade.target, now, highWater, activeStop);
      trades.push(trade);
      openTrades.delete(trade.sym);
      return;
    }
  }

  // No hit — update state in place.
  trade.highWater = highWater;
  trade.trailedStop = activeStop;

  // Expiry check.
  if (now - trade.openedAt > opts.expireMin * 60 * 1000) {
    close(trade, 'expired', bar.c, now, highWater, activeStop);
    trades.push(trade);
    openTrades.delete(trade.sym);
  }
  void cooldownUntil;
}

function close(
  trade: Trade,
  status: Trade['status'],
  exitPrice: number,
  at: number,
  highWater: number,
  trailedStop: number,
): void {
  const delta = trade.dir === 'long' ? exitPrice - trade.entry : trade.entry - exitPrice;
  const pnlPct = (delta / trade.entry) * 100;
  const risk = Math.abs(trade.entry - trade.stop);
  const rMult = risk > 0 ? delta / risk : 0;
  trade.status = status;
  trade.closedAt = at;
  trade.closedPrice = exitPrice;
  trade.pnlPct = pnlPct;
  trade.rMult = rMult;
  trade.highWater = highWater;
  trade.trailedStop = trailedStop;
}

function closeAsExpired(trade: Trade, lastBar: Kline, trades: Trade[]): void {
  close(trade, 'expired', lastBar.c, lastBar.t + BAR_MS, trade.highWater ?? trade.entry, trade.trailedStop ?? trade.stop);
  trades.push(trade);
}
