// Alpha-spot scoring engine.
//
// Ten engines — 9 directional + 1 non-directional volume bonus. The four
// "alpha-native" engines (liquidity / listing_age / mcap_fdv / vol_expansion)
// replace the futures-only funding / OI / squeeze / divergence engines. The
// rest (vol / struct / momentum / rsi / trend / persist) mirror the futures
// scorer so scans across both surfaces feel consistent.
//
// Max raw points: 22+8+15+12+12+10+8 + 18+10+12+15 = 142 (~5 higher than
// futures; same confluence multipliers and contradiction penalty are applied
// so final scores still cap at 100). Tier cutoffs unchanged (GOD ≥ 85,
// ELITE ≥ 70).

import type { CtxEntry, Direction, EngineName, EngineResult, Engines, Signal, SignalPill, TA } from '../types';
import { atr, computeTA, ema, rsi } from '../scoring';
import { mult, type EngineWeightMult } from '../weights';
import type { AlphaToken, Kline } from './types';

export const ALPHA_ENGINE_WEIGHTS: Record<string, number> = {
  liquidity: 18,
  listing_age: 10,
  mcap_fdv: 12,
  vol: 8,
  struct: 15,
  momentum: 12,
  vol_expansion: 15,
  rsi: 12,
  trend: 10,
  persist: 8,
};

export const PERSIST_THRESHOLD = 10;

// Re-export the shared TA computer so the hook doesn't need two imports.
export { computeTA };

/** 20-bar SMA of the quote-volume column (kline[7] i.e. v×c here we use v for base, plus c*v). */
export function volSMA(kl: Kline[] | undefined, period = 20): number | null {
  if (!kl || kl.length < period + 1) return null;
  const slice = kl.slice(-period - 1, -1); // exclude the still-forming current bar
  const sum = slice.reduce((a, k) => a + k.v * k.c, 0); // approximate quote volume
  return sum / slice.length;
}

/** Current (still-forming) bar quote volume. */
export function currentQuoteVol(kl: Kline[] | undefined): number {
  if (!kl || !kl.length) return 0;
  const last = kl[kl.length - 1];
  return last.v * last.c;
}

export interface AlphaScoreParams {
  sym: string;                    // pair symbol, e.g. "ALPHA_175USDT"
  token: AlphaToken;              // snapshot from the token list
  kl: Kline[] | null;             // 15m klines (may be null in prelim pass)
  minVolUSD: number;              // gate threshold from controls
  minLiquidityUSD: number;        // hard liquidity floor — below this, skip entirely
  ctx: CtxEntry | undefined;      // cross-scan streak/memory
  weightMult?: EngineWeightMult;  // per-engine multiplier (default all = 1)
}

export interface AlphaScoreResult {
  signal: Signal | null;
  nextCtx: CtxEntry;
}

export function scoreAlphaSymbol(params: AlphaScoreParams): AlphaScoreResult {
  const { sym, token, kl, minVolUSD, minLiquidityUSD, ctx, weightMult } = params;
  const wm: EngineWeightMult = weightMult ?? {};

  const price = token.price;
  const change = token.percentChange24h;
  const vol24 = token.volume24h;

  const startCtx: CtxEntry = ctx ?? { longHits: 0, shortHits: 0 };

  if (!(price > 0) || vol24 < minVolUSD) {
    return { signal: null, nextCtx: startCtx };
  }
  // Hard liquidity floor — thin pools create 1-3% slippage that would
  // destroy real-money execution. Skip them entirely.
  if (minLiquidityUSD > 0 && token.liquidity < minLiquidityUSD) {
    return { signal: null, nextCtx: startCtx };
  }

  // Derive 24h high/low from klines if we have them (96 × 15m = 24h); else
  // fall back to ±|change|/2 around current price — rough but never throws.
  let high24 = price;
  let low24 = price;
  if (kl && kl.length) {
    const window = kl.slice(-96);
    high24 = window.reduce((m, k) => Math.max(m, k.h), price);
    low24 = window.reduce((m, k) => Math.min(m, k.l), price);
  } else {
    const spread = Math.abs(change) / 100 * price;
    high24 = price + spread / 2;
    low24 = Math.max(0.000001, price - spread / 2);
  }
  const range24 = high24 - low24;
  const pricePos = range24 > 0 ? ((price - low24) / range24) * 100 : 50;

  const ta: TA | null = computeTA(kl ?? undefined);

  const engines: Engines = {};

  // ── LIQUIDITY (18) — alpha-native ────────────────────────────────
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    const liq = token.liquidity;
    if (liq >= 5_000_000)      { l = 18; sg.push({ t: 'sig-STRUC', x: `Liq $${(liq / 1e6).toFixed(1)}M` }); }
    else if (liq >= 2_000_000) { l = 13; sg.push({ t: 'sig-STRUC', x: `Liq $${(liq / 1e6).toFixed(1)}M` }); }
    else if (liq >= 800_000)   { l = 8; }
    else if (liq >= 300_000)   { l = 3; }
    else if (liq < 100_000 && liq > 0) {
      // Very thin liquidity penalises longs and rewards shorts (scalp exits are harder).
      s = 10; sg.push({ t: 'sig-DIV', x: `Thin Liq $${(liq / 1e3).toFixed(0)}K` });
    }
    engines.liquidity = { l, s, sg };
  }

  // ── LISTING AGE (10) — fresh = discovery long bias, stale = fade ──
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (token.listingTime > 0) {
      const ageMs = Date.now() - token.listingTime;
      const ageDays = ageMs / (24 * 60 * 60 * 1000);
      if (ageDays < 1)         { l = 10; sg.push({ t: 'sig-SQUEEZE', x: `New ${ageDays < 1 ? `${(ageDays * 24).toFixed(0)}h` : `${ageDays.toFixed(1)}d`}` }); }
      else if (ageDays < 3)    { l = 7;  sg.push({ t: 'sig-SQUEEZE', x: `Fresh ${ageDays.toFixed(1)}d` }); }
      else if (ageDays < 7)    { l = 4; }
      else if (ageDays > 45)   { s = 4; } // stale listings trend lower on average
    }
    engines.listing_age = { l, s, sg };
  }

  // ── MCAP / FDV (12) — low ratio ⇒ large unlock supply ahead → short
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    const mcap = token.marketCap;
    const fdv = token.fdv;
    if (mcap > 0 && fdv > 0) {
      const ratio = mcap / fdv;
      if (ratio >= 0.8)        { l = 12; sg.push({ t: 'sig-STRUC', x: `M/F ${(ratio * 100).toFixed(0)}%` }); }
      else if (ratio >= 0.6)   { l = 7;  sg.push({ t: 'sig-STRUC', x: `M/F ${(ratio * 100).toFixed(0)}%` }); }
      else if (ratio >= 0.4)   { l = 3; }
      else if (ratio < 0.2)    { s = 12; sg.push({ t: 'sig-DIV', x: `Low M/F ${(ratio * 100).toFixed(0)}%` }); }
      else if (ratio < 0.3)    { s = 7; }
    }
    engines.mcap_fdv = { l, s, sg };
  }

  // ── VOLUME (8, non-directional) ──────────────────────────────────
  {
    let b = 0; const sg: SignalPill[] = [];
    if (vol24 > 50e6)      { b = 8; sg.push({ t: 'sig-VOL', x: `$${(vol24 / 1e6).toFixed(0)}M` }); }
    else if (vol24 > 15e6) { b = 5; }
    else if (vol24 > 3e6)  { b = 3; }
    engines.vol = { l: b, s: b, sg, noDirection: true };
  }

  // ── STRUCTURE (15) — price position in 24h range ─────────────────
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (pricePos < 10)      { l = 15; sg.push({ t: 'sig-STRUC', x: '24h Low' }); }
    else if (pricePos < 20) { l = 10; sg.push({ t: 'sig-STRUC', x: `PP ${pricePos.toFixed(0)}%` }); }
    else if (pricePos < 32) { l = 5; }
    else if (pricePos > 90) { s = 15; sg.push({ t: 'sig-STRUC', x: '24h High' }); }
    else if (pricePos > 80) { s = 10; sg.push({ t: 'sig-STRUC', x: `PP ${pricePos.toFixed(0)}%` }); }
    else if (pricePos > 68) { s = 5; }
    engines.struct = { l, s, sg };
  }

  // ── MOMENTUM (12) — 24h % change buckets ─────────────────────────
  // Alpha tokens are volatile, so we bucket wider than futures.
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (change < -30)      { l = 12; sg.push({ t: 'sig-RSI-lo', x: `Crash ${change.toFixed(1)}%` }); }
    else if (change < -15) { l = 9;  sg.push({ t: 'sig-RSI-lo', x: `Dip ${change.toFixed(1)}%` }); }
    else if (change < -7)  { l = 5; }
    else if (change < -2)  { l = 2; }
    else if (change > 30)  { s = 12; sg.push({ t: 'sig-RSI-hi', x: `Pump ${change.toFixed(1)}%` }); }
    else if (change > 15)  { s = 9;  sg.push({ t: 'sig-RSI-hi', x: `Surge ${change.toFixed(1)}%` }); }
    else if (change > 7)   { s = 5; }
    else if (change > 2)   { s = 2; }
    engines.momentum = { l, s, sg };
  }

  // ── VOLUME EXPANSION (15) — 15m bar vs 20-bar SMA ────────────────
  let volExpansion = 0;
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    const ma = volSMA(kl ?? undefined);
    const now = currentQuoteVol(kl ?? undefined);
    if (ma && ma > 0 && now > 0) {
      volExpansion = now / ma;
      if (volExpansion >= 3 && change > 1)       { l = 15; sg.push({ t: 'sig-VOL', x: `Vol ×${volExpansion.toFixed(1)}` }); }
      else if (volExpansion >= 2 && change > 0)  { l = 10; sg.push({ t: 'sig-VOL', x: `Vol ×${volExpansion.toFixed(1)}` }); }
      else if (volExpansion >= 1.5 && change > 0){ l = 5; }
      else if (volExpansion >= 3 && change < -1) { s = 15; sg.push({ t: 'sig-VOL', x: `Vol ×${volExpansion.toFixed(1)}` }); }
      else if (volExpansion >= 2 && change < 0)  { s = 10; sg.push({ t: 'sig-VOL', x: `Vol ×${volExpansion.toFixed(1)}` }); }
      else if (volExpansion >= 1.5 && change < 0){ s = 5; }
    }
    engines.vol_expansion = { l, s, sg };
  }

  // ── RSI (12) ─────────────────────────────────────────────────────
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (ta && ta.rsi != null) {
      const r = ta.rsi;
      if (r < 22)      { l = 12; sg.push({ t: 'sig-RSI-lo', x: `RSI ${r.toFixed(0)}` }); }
      else if (r < 30) { l = 8;  sg.push({ t: 'sig-RSI-lo', x: `RSI ${r.toFixed(0)}` }); }
      else if (r < 38) { l = 4; }
      else if (r > 78) { s = 12; sg.push({ t: 'sig-RSI-hi', x: `RSI ${r.toFixed(0)}` }); }
      else if (r > 70) { s = 8;  sg.push({ t: 'sig-RSI-hi', x: `RSI ${r.toFixed(0)}` }); }
      else if (r > 62) { s = 4; }
    }
    engines.rsi = { l, s, sg };
  }

  // ── TREND (10) — EMA-20 / EMA-50 / price alignment ───────────────
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (ta && ta.ema20 && ta.ema50) {
      const aboveFast = price > ta.ema20;
      const aboveSlow = price > ta.ema50;
      const emaUp = ta.ema20 > ta.ema50;
      if (emaUp && aboveFast && aboveSlow) { l = 10; sg.push({ t: 'sig-TREND-u', x: 'Trend↑' }); }
      else if (emaUp && aboveFast) { l = 6; }
      else if (!emaUp && !aboveFast && !aboveSlow) { s = 10; sg.push({ t: 'sig-TREND-d', x: 'Trend↓' }); }
      else if (!emaUp && !aboveFast) { s = 6; }
    }
    engines.trend = { l, s, sg };
  }

  // ── PERSIST (8) — consecutive-streak bonus ───────────────────────
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (startCtx.longHits >= 3)  { l = 8; sg.push({ t: 'sig-STRUC', x: `×${startCtx.longHits}` }); }
    if (startCtx.shortHits >= 3) { s = 8; sg.push({ t: 'sig-STRUC', x: `×${startCtx.shortHits}` }); }
    engines.persist = { l, s, sg };
  }

  // ── CONFLUENCE + CONTRADICTION ───────────────────────────────────
  // noDirection engines (vol) display their pills but don't contribute
  // to raw sums — otherwise the confluence multiplier would amplify a
  // symmetric volume bonus on both sides.
  let rawL = 0, rawS = 0;
  const allSigs: SignalPill[] = [];
  for (const [nameRaw, e] of Object.entries(engines) as Array<[EngineName, EngineResult]>) {
    if (!e.noDirection) {
      const m = mult(wm, nameRaw);
      rawL += e.l * m;
      rawS += e.s * m;
    }
    allSigs.push(...e.sg);
  }
  const directional = (Object.values(engines) as EngineResult[]).filter((e) => !e.noDirection);
  const enginesAgreeL = directional.filter((e) => e.l > 0).length;
  const enginesAgreeS = directional.filter((e) => e.s > 0).length;

  let confL = rawL, confS = rawS;
  if (enginesAgreeL >= 5) confL = rawL * 1.25;
  else if (enginesAgreeL >= 4) confL = rawL * 1.15;
  else if (enginesAgreeL >= 3) confL = rawL * 1.08;
  if (enginesAgreeS >= 5) confS = rawS * 1.25;
  else if (enginesAgreeS >= 4) confS = rawS * 1.15;
  else if (enginesAgreeS >= 3) confS = rawS * 1.08;

  const contradiction = Math.min(rawL, rawS);
  confL -= contradiction * 0.3;
  confS -= contradiction * 0.3;

  const finalL = Math.min(Math.round(confL), 100);
  const finalS = Math.min(Math.round(confS), 100);

  const dir: Direction = finalL >= finalS ? 'long' : 'short';
  const score = dir === 'long' ? finalL : finalS;
  const tier: Signal['tier'] = score >= 85 ? 'GOD' : score >= 70 ? 'ELITE' : 'GOOD';

  const nextCtx: CtxEntry = { ...startCtx };
  if (finalL < PERSIST_THRESHOLD && finalS < PERSIST_THRESHOLD) {
    nextCtx.longHits = 0;
    nextCtx.shortHits = 0;
  } else if (dir === 'long') {
    nextCtx.longHits = startCtx.longHits + 1;
    nextCtx.shortHits = 0;
  } else {
    nextCtx.shortHits = startCtx.shortHits + 1;
    nextCtx.longHits = 0;
  }

  const signal: Signal = {
    sym, dir, score, tier,
    finalL, finalS,
    price, change, vol24,
    fr: 0,            // Alpha has no funding — fixed to zero for payload/UI consistency.
    oiChange: 0,      // Ditto for open interest.
    pricePos,
    rsiVal: ta ? ta.rsi : null,
    atrVal: ta ? ta.atr : null,
    ema20: ta ? ta.ema20 : null,
    ema50: ta ? ta.ema50 : null,
    enginesAgreeL, enginesAgreeS,
    engines,
    signals: allSigs,
    contradiction: contradiction > 10,
    source: 'alpha',
    alphaId: token.alphaId,
    tokenName: token.name,
    iconUrl: token.iconUrl,
    liquidity: token.liquidity,
    listingTime: token.listingTime,
    mcap: token.marketCap,
    fdv: token.fdv,
    volExpansion,
  };

  return { signal, nextCtx };
}

// ── Narrative, spot-flavoured ────────────────────────────────────────

export function buildAlphaNarrative(d: Signal): string {
  const parts: string[] = [];
  const isL = d.dir === 'long';

  if (d.liquidity != null) {
    if (d.liquidity >= 2_000_000 && isL)
      parts.push(`Strong liquidity $${(d.liquidity / 1e6).toFixed(1)}M — safe entry/exit`);
    else if (d.liquidity < 200_000)
      parts.push(`Thin liquidity $${(d.liquidity / 1e3).toFixed(0)}K — size the position carefully`);
  }
  if (d.mcap != null && d.fdv != null && d.fdv > 0) {
    const ratio = d.mcap / d.fdv;
    if (ratio < 0.25)
      parts.push(`MCap/FDV ${(ratio * 100).toFixed(0)}% — high future-supply pressure`);
    else if (ratio > 0.8 && isL)
      parts.push(`MCap/FDV ${(ratio * 100).toFixed(0)}% — most supply circulating`);
  }
  if (d.listingTime) {
    const ageDays = (Date.now() - d.listingTime) / (24 * 60 * 60 * 1000);
    if (ageDays < 2 && isL) {
      const ageLabel = ageDays < 1 ? `${(ageDays * 24).toFixed(0)}h` : `${ageDays.toFixed(1)}d`;
      parts.push(`Fresh listing (${ageLabel}) — price discovery`);
    }
  }
  if (d.volExpansion != null && d.volExpansion >= 2) {
    parts.push(`Volume spike ×${d.volExpansion.toFixed(1)} on 15m — real participation`);
  }
  if (d.rsiVal != null) {
    if (d.rsiVal < 30 && isL) parts.push(`RSI ${d.rsiVal.toFixed(0)} — oversold`);
    else if (d.rsiVal > 70 && !isL) parts.push(`RSI ${d.rsiVal.toFixed(0)} — overbought`);
  }
  if (d.pricePos < 15 && isL)
    parts.push(`Price at ${d.pricePos.toFixed(0)}% of range`);
  else if (d.pricePos > 85 && !isL)
    parts.push(`Price at range top`);
  if (d.contradiction) parts.push(`Warning — indicators diverge`);

  return parts.slice(0, 3).join(' · ') || 'Consistent signal from multiple engines';
}

// ──────────────────────────────────────────────────────────────────────
// FAST-TREND STRATEGY (1m × 5m alignment)
// ──────────────────────────────────────────────────────────────────────
// Entirely separate scorer from the confluence engine. The strategy is:
//
//   • 5m timeframe must show a clear trend.
//     Long: last close > EMA-20 AND EMA-20 > EMA-50.
//     Short: mirror.
//     Neutral → no signal (hard filter).
//
//   • 1m timeframe direction must match the 5m trend.
//     Long: last close > EMA-9 AND EMA-9 > EMA-20.
//     Short: mirror.
//     Disagreement → no signal.
//
//   • Score (0..100) scales with:
//      - Volume spike on the last 1m bar vs 20-bar SMA
//      - RSI-14 room (not already at extreme)
//      - 5m EMA separation normalised by ATR
//      - 24h quote volume tier
//
// The function returns a standard Signal so the rest of the pipeline
// (auto-track, trailing stops, edge report) works unchanged.

export interface FastTrendParams {
  sym: string;
  token: AlphaToken;
  kl1m: Kline[] | null;
  kl5m: Kline[] | null;
  minVolUSD: number;
  minLiquidityUSD: number;
  ctx: CtxEntry | undefined;
}

export function scoreFastTrend(params: FastTrendParams): AlphaScoreResult {
  const { sym, token, kl1m, kl5m, minVolUSD, minLiquidityUSD, ctx } = params;
  const startCtx: CtxEntry = ctx ?? { longHits: 0, shortHits: 0 };

  if (!(token.price > 0) || token.volume24h < minVolUSD) return { signal: null, nextCtx: startCtx };
  if (minLiquidityUSD > 0 && token.liquidity < minLiquidityUSD) return { signal: null, nextCtx: startCtx };
  if (!kl1m || kl1m.length < 30 || !kl5m || kl5m.length < 55) return { signal: null, nextCtx: startCtx };

  // ── 5m trend (hard filter) ──────────────────────────────────────
  const closes5 = kl5m.map((k) => k.c);
  const ema20_5 = ema(closes5, 20);
  const ema50_5 = ema(closes5, 50);
  const last5 = closes5[closes5.length - 1];
  let dir5m: 'up' | 'down' | 'neutral' = 'neutral';
  if (last5 > ema20_5 && ema20_5 > ema50_5) dir5m = 'up';
  else if (last5 < ema20_5 && ema20_5 < ema50_5) dir5m = 'down';
  if (dir5m === 'neutral') return { signal: null, nextCtx: { ...startCtx, longHits: 0, shortHits: 0 } };

  // ── 1m direction (must match 5m) ────────────────────────────────
  const closes1 = kl1m.map((k) => k.c);
  const ema9_1 = ema(closes1, 9);
  const ema20_1 = ema(closes1, 20);
  const last1 = closes1[closes1.length - 1];
  let dir1m: 'up' | 'down' | 'neutral' = 'neutral';
  if (last1 > ema9_1 && ema9_1 > ema20_1) dir1m = 'up';
  else if (last1 < ema9_1 && ema9_1 < ema20_1) dir1m = 'down';
  if (dir1m === 'neutral' || dir1m !== dir5m) {
    return { signal: null, nextCtx: { ...startCtx, longHits: 0, shortHits: 0 } };
  }

  const direction: Direction = dir1m === 'up' ? 'long' : 'short';

  // ── Scoring ─────────────────────────────────────────────────────
  let score = 55; // base for aligned 1m+5m

  // Volume spike on last 1m bar vs 20-bar SMA (exclude the last bar itself).
  const volWindow = kl1m.slice(-21, -1);
  const volSMA = volWindow.length > 0
    ? volWindow.reduce((s, k) => s + k.v * k.c, 0) / volWindow.length
    : 0;
  const lastBar1m = kl1m[kl1m.length - 1];
  const lastBarQuoteVol = lastBar1m.v * lastBar1m.c;
  const volExp = volSMA > 0 ? lastBarQuoteVol / volSMA : 1;
  if (volExp >= 3)        score += 18;
  else if (volExp >= 2)   score += 12;
  else if (volExp >= 1.5) score += 6;

  // 1m RSI room — we want trend-following, so don't chase exhausted moves.
  const rsi1 = rsi(closes1, 14);
  if (direction === 'long') {
    if (rsi1 < 65) score += 10;
    else if (rsi1 > 80) score -= 10; // overextended
  } else {
    if (rsi1 > 35) score += 10;
    else if (rsi1 < 20) score -= 10;
  }

  // 5m EMA separation normalised by ATR — how "cleanly" the trend is set.
  const atr5 = atr(kl5m.slice(-30), 14);
  if (atr5 > 0) {
    const sep = Math.abs(ema20_5 - ema50_5) / atr5;
    if (sep > 0.8)      score += 10;
    else if (sep > 0.4) score += 5;
  }

  // Volume-tier nudge using the 24h figure.
  if (token.volume24h > 50e6)       score += 5;
  else if (token.volume24h > 15e6)  score += 3;

  score = Math.max(0, Math.min(100, Math.round(score)));
  const tier: Signal['tier'] = score >= 85 ? 'GOD' : score >= 70 ? 'ELITE' : 'GOOD';

  // Derived fields used by the existing UI + trade pipeline.
  const recent5mHighs = kl5m.slice(-96).map((k) => k.h);
  const recent5mLows  = kl5m.slice(-96).map((k) => k.l);
  const high24 = Math.max(...recent5mHighs);
  const low24  = Math.min(...recent5mLows);
  const range = high24 - low24;
  const pricePos = range > 0 ? ((token.price - low24) / range) * 100 : 50;

  // Engines snapshot — abbreviated so Edge Report / post-mortem show
  // *something*. Weights chosen to roughly match the score bands above.
  const dirHitL = direction === 'long'  ? 1 : 0;
  const dirHitS = direction === 'short' ? 1 : 0;
  const engines: Engines = {
    trend:         { l: 10 * dirHitL, s: 10 * dirHitS, sg: [] },
    rsi:           { l: (direction === 'long' && rsi1 < 65) ? 10 : 0, s: (direction === 'short' && rsi1 > 35) ? 10 : 0, sg: [] },
    momentum:      { l: 0, s: 0, sg: [] },
    vol_expansion: { l: volExp >= 1.5 ? Math.min(15, Math.round(volExp * 5)) : 0,
                     s: volExp >= 1.5 ? Math.min(15, Math.round(volExp * 5)) : 0, sg: [] },
    struct:        { l: 0, s: 0, sg: [] },
    persist:       { l: startCtx.longHits  >= 3 ? 8 : 0, s: startCtx.shortHits >= 3 ? 8 : 0, sg: [] },
  };

  const pills: SignalPill[] = [
    { t: direction === 'long' ? 'sig-TREND-u' : 'sig-TREND-d', x: `1m↑5m↑`.replace(/↑/g, direction === 'long' ? '↑' : '↓') },
  ];
  if (volExp >= 1.5) pills.push({ t: 'sig-VOL', x: `Vol ×${volExp.toFixed(1)}` });
  if (direction === 'long' && rsi1 < 35)       pills.push({ t: 'sig-RSI-lo', x: `RSI-1m ${rsi1.toFixed(0)}` });
  else if (direction === 'short' && rsi1 > 65) pills.push({ t: 'sig-RSI-hi', x: `RSI-1m ${rsi1.toFixed(0)}` });

  // Persist streak — matches the confluence scorer's bookkeeping.
  const PERSIST_HIT_FLOOR = 60;
  const nextCtx: CtxEntry = { ...startCtx };
  if (score < PERSIST_HIT_FLOOR) {
    nextCtx.longHits = 0; nextCtx.shortHits = 0;
  } else if (direction === 'long') {
    nextCtx.longHits  = startCtx.longHits + 1; nextCtx.shortHits = 0;
  } else {
    nextCtx.shortHits = startCtx.shortHits + 1; nextCtx.longHits = 0;
  }

  const taSnapshot: TA = {
    rsi: rsi1,
    ema20: ema20_1,
    ema50: ema20_5, // convey 5m EMA-20 as "slow" in the UI — it's the trend anchor
    atr: atr5,
    last: last1,
  };

  const signal: Signal = {
    sym,
    dir: direction,
    score,
    tier,
    finalL: direction === 'long' ? score : 0,
    finalS: direction === 'short' ? score : 0,
    price: token.price,
    change: token.percentChange24h,
    vol24: token.volume24h,
    fr: 0,
    oiChange: 0,
    pricePos,
    rsiVal: taSnapshot.rsi,
    atrVal: taSnapshot.atr,
    ema20: taSnapshot.ema20,
    ema50: taSnapshot.ema50,
    enginesAgreeL: direction === 'long' ? 3 + (volExp >= 1.5 ? 1 : 0) : 0,
    enginesAgreeS: direction === 'short' ? 3 + (volExp >= 1.5 ? 1 : 0) : 0,
    engines,
    signals: pills,
    contradiction: false,
    source: 'alpha',
    alphaId: token.alphaId,
    tokenName: token.name,
    iconUrl: token.iconUrl,
    liquidity: token.liquidity,
    listingTime: token.listingTime,
    mcap: token.marketCap,
    fdv: token.fdv,
    volExpansion: volExp,
  };

  return { signal, nextCtx };
}

export function buildFastTrendNarrative(d: Signal): string {
  const parts: string[] = [];
  const isL = d.dir === 'long';
  parts.push(`1m trend and 5m trend aligned ${isL ? '↑' : '↓'}`);
  if (d.volExpansion != null && d.volExpansion >= 1.5) {
    parts.push(`volume spike ×${d.volExpansion.toFixed(1)} on the 1m`);
  }
  if (d.rsiVal != null) {
    if (isL && d.rsiVal < 35) parts.push(`RSI-1m ${d.rsiVal.toFixed(0)} — oversold bounce`);
    else if (!isL && d.rsiVal > 65) parts.push(`RSI-1m ${d.rsiVal.toFixed(0)} — overbought fade`);
  }
  if (d.liquidity != null && d.liquidity < 500_000) {
    parts.push(`thin liquidity — size carefully`);
  }
  return parts.slice(0, 3).join(' · ');
}
