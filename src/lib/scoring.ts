import type {
  BinanceTicker,
  CtxEntry,
  EngineName,
  Engines,
  Kline,
  Signal,
  SignalPill,
  TA,
  Direction,
} from './types';
import { mult, type EngineWeightMult } from './weights';

// ── TA helpers ──────────────────────────────────────────────

export function rsi(closes: number[], period = 14): number {
  if (!closes || closes.length < period + 1) return 50;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff; else losses -= diff;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

export function ema(values: number[], period: number): number {
  if (!values || values.length === 0) return 0;
  if (values.length < period) return values[values.length - 1];
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

export function atr(candles: Kline[], period = 14): number {
  if (!candles || candles.length < period + 1) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const hl = candles[i].h - candles[i].l;
    const hc = Math.abs(candles[i].h - candles[i - 1].c);
    const lc = Math.abs(candles[i].l - candles[i - 1].c);
    trs.push(Math.max(hl, hc, lc));
  }
  if (trs.length < period) return trs.reduce((a, b) => a + b, 0) / trs.length;
  let a = trs.slice(0, period).reduce((x, y) => x + y, 0) / period;
  for (let i = period; i < trs.length; i++) a = (a * (period - 1) + trs[i]) / period;
  return a;
}

export function computeTA(kl: Kline[] | undefined | null): TA | null {
  if (!kl || kl.length < 20) return null;
  const closes = kl.map((c) => c.c);
  return {
    rsi: rsi(closes, 14),
    ema20: ema(closes, 20),
    ema50: ema(closes, Math.min(50, closes.length - 1)),
    atr: atr(kl, 14),
    last: closes[closes.length - 1],
  };
}

// ── Scoring engine ───────────────────────────────────────────

export const ENGINE_WEIGHTS: Record<string, number> = {
  funding: 22, oi: 20, vol: 8, struct: 15, momentum: 12,
  squeeze: 20, divergence: 10, rsi: 12, trend: 10, persist: 8,
  // Alpha-only
  liquidity: 18, listing_age: 10, mcap_fdv: 12, vol_expansion: 15,
};

export const ENGINE_LABELS: Record<string, string> = {
  funding: 'Funding',
  oi: 'Open Interest',
  vol: 'Volume',
  struct: 'Structure',
  momentum: 'Momentum',
  squeeze: 'Squeeze',
  divergence: 'Divergence',
  rsi: 'RSI-14',
  trend: 'Trend (EMA)',
  persist: 'Persistence',
  // Alpha-only
  liquidity: 'Liquidity',
  listing_age: 'Listing Age',
  mcap_fdv: 'MCap / FDV',
  vol_expansion: 'Vol Expansion',
};

export const PERSIST_THRESHOLD = 10;

export interface ScoreParams {
  sym: string;
  ticker: BinanceTicker;
  funding: Record<string, number>;
  oiNow: number;
  prevOI: number | null;
  ta: TA | null;
  minVolUSD: number;
  ctx: CtxEntry | undefined;
  /** Optional per-engine multiplier (from Edge Report weight tuning). */
  weightMult?: EngineWeightMult;
}

export interface ScoreResult {
  signal: Signal | null;
  /** Updated CTX entry; caller should merge it back. */
  nextCtx: CtxEntry;
}

export function scoreSymbol(params: ScoreParams): ScoreResult {
  const { sym, ticker, funding, oiNow, prevOI, ta, minVolUSD, ctx, weightMult } = params;
  const wm: EngineWeightMult = weightMult ?? {};

  const price = parseFloat(ticker.lastPrice);
  const change = parseFloat(ticker.priceChangePercent);
  const vol24 = parseFloat(ticker.quoteVolume);
  const high24 = parseFloat(ticker.highPrice);
  const low24 = parseFloat(ticker.lowPrice);

  // Carry forward ctx even if filtered out, so it doesn't drift
  const startCtx: CtxEntry = ctx ?? { longHits: 0, shortHits: 0 };

  if (vol24 < minVolUSD) {
    return { signal: null, nextCtx: startCtx };
  }

  const range24 = high24 - low24;
  const pricePos = range24 > 0 ? ((price - low24) / range24) * 100 : 50;
  const fr = funding[sym] ?? 0;

  const prev = prevOI ?? oiNow;
  const oiChange = prev > 0 ? ((oiNow - prev) / prev) * 100 : 0;

  const engines: Partial<Engines> = {};

  // FUNDING (22)
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (fr < -0.06)       { l = 22; sg.push({ t: 'sig-SQUEEZE', x: `FR ${fr.toFixed(3)}%` }); }
    else if (fr < -0.03)  { l = 17; sg.push({ t: 'sig-FR-neg',  x: `FR ${fr.toFixed(3)}%` }); }
    else if (fr < -0.01)  { l = 10; sg.push({ t: 'sig-FR-neg',  x: `FR ${fr.toFixed(3)}%` }); }
    else if (fr < -0.005) { l = 5; }
    else if (fr > 0.06)   { s = 22; sg.push({ t: 'sig-SQUEEZE', x: `FR +${fr.toFixed(3)}%` }); }
    else if (fr > 0.03)   { s = 17; sg.push({ t: 'sig-FR-pos',  x: `FR +${fr.toFixed(3)}%` }); }
    else if (fr > 0.01)   { s = 10; sg.push({ t: 'sig-FR-pos',  x: `FR +${fr.toFixed(3)}%` }); }
    else if (fr > 0.005)  { s = 5; }
    engines.funding = { l, s, sg };
  }

  // OI (20)
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    const oiUp = oiChange > 1.5, oiDn = oiChange < -1.5;
    const prUp = change > 0.5, prDn = change < -0.5;
    if (oiUp && prUp) { l = 16; sg.push({ t: 'sig-OI-up', x: `OI +${oiChange.toFixed(1)}%` }); }
    if (oiDn && prDn) { l = 8;  sg.push({ t: 'sig-OI-dn', x: `OI ${oiChange.toFixed(1)}%` }); }
    if (oiUp && prDn) { s = 16; sg.push({ t: 'sig-OI-up', x: `OI +${oiChange.toFixed(1)}%` }); }
    if (oiDn && prUp) { l = 12; sg.push({ t: 'sig-OI-dn', x: 'Short covering' }); }
    if (Math.abs(oiChange) > 3 && Math.abs(change) < 1) {
      sg.push({ t: 'sig-OI-up', x: `Accum ${Math.abs(oiChange).toFixed(1)}%` });
    }
    engines.oi = { l, s, sg };
  }

  // VOLUME (8, non-directional)
  {
    let b = 0; const sg: SignalPill[] = [];
    if (vol24 > 100e6) { b = 8; sg.push({ t: 'sig-VOL', x: `$${(vol24 / 1e6).toFixed(0)}M` }); }
    else if (vol24 > 30e6) { b = 5; }
    else if (vol24 > 10e6) { b = 3; }
    engines.vol = { l: b, s: b, sg, noDirection: true };
  }

  // STRUCTURE (15)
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

  // MOMENTUM (12)
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (change < -15)      { l = 12; sg.push({ t: 'sig-RSI-lo', x: `Crash ${change.toFixed(1)}%` }); }
    else if (change < -8)  { l = 9;  sg.push({ t: 'sig-RSI-lo', x: `Dip ${change.toFixed(1)}%` }); }
    else if (change < -4)  { l = 5; }
    else if (change < -1.5){ l = 2; }
    else if (change > 15)  { s = 12; sg.push({ t: 'sig-RSI-hi', x: `Pump ${change.toFixed(1)}%` }); }
    else if (change > 8)   { s = 9;  sg.push({ t: 'sig-RSI-hi', x: `Surge ${change.toFixed(1)}%` }); }
    else if (change > 4)   { s = 5; }
    else if (change > 1.5) { s = 2; }
    engines.momentum = { l, s, sg };
  }

  // SQUEEZE (20)
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (fr < -0.02 && change > 1.5 && pricePos < 45) { l = 18; sg.push({ t: 'sig-SQUEEZE', x: 'Short Squeeze' }); }
    else if (fr < -0.015 && change > 0.5 && pricePos < 55) { l = 10; sg.push({ t: 'sig-SQUEEZE', x: 'Squeeze setup' }); }
    if (fr > 0.02 && change < -1.5 && pricePos > 55) { s = 18; sg.push({ t: 'sig-SQUEEZE', x: 'Long Squeeze' }); }
    else if (fr > 0.015 && change < -0.5 && pricePos > 45) { s = 10; sg.push({ t: 'sig-SQUEEZE', x: 'Squeeze setup' }); }
    if (fr < -0.05 && pricePos < 40) { l += 8; sg.push({ t: 'sig-DIV', x: 'Pre-squeeze' }); }
    if (fr > 0.05 && pricePos > 60)  { s += 8; sg.push({ t: 'sig-DIV', x: 'Pre-squeeze' }); }
    engines.squeeze = { l: Math.min(l, 20), s: Math.min(s, 20), sg };
  }

  // DIVERGENCE (10)
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (change < -3 && oiChange < -2) { l = 8; sg.push({ t: 'sig-DIV', x: 'OI Div Bull' }); }
    if (change > 3 && oiChange < -2)  { s = 5; sg.push({ t: 'sig-DIV', x: 'Weak Pump' }); }
    if (change < -3 && oiChange > 2)  { s = 8; sg.push({ t: 'sig-DIV', x: 'OI Div Bear' }); }
    engines.divergence = { l, s, sg };
  }

  // RSI (12)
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

  // TREND (10)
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

  // PERSIST (8)
  {
    let l = 0, s = 0; const sg: SignalPill[] = [];
    if (startCtx.longHits >= 3)  { l = 8; sg.push({ t: 'sig-STRUC', x: `×${startCtx.longHits}` }); }
    if (startCtx.shortHits >= 3) { s = 8; sg.push({ t: 'sig-STRUC', x: `×${startCtx.shortHits}` }); }
    engines.persist = { l, s, sg };
  }

  // CONFLUENCE — noDirection engines (vol) still show pills but don't
  // contribute to raw sums, so the confluence multiplier can't amplify
  // a symmetric volume bonus on both sides.
  // Each engine's contribution is scaled by its user-tunable weight
  // multiplier (default 1).
  let rawL = 0, rawS = 0;
  const allSigs: SignalPill[] = [];
  for (const [nameRaw, e] of Object.entries(engines) as Array<[EngineName, import('./types').EngineResult]>) {
    if (!e.noDirection) {
      const m = mult(wm, nameRaw);
      rawL += e.l * m;
      rawS += e.s * m;
    }
    allSigs.push(...e.sg);
  }

  const enginesAgreeL = (Object.values(engines) as import('./types').EngineResult[])
    .filter((e) => e.l > 0 && !e.noDirection).length;
  const enginesAgreeS = (Object.values(engines) as import('./types').EngineResult[])
    .filter((e) => e.s > 0 && !e.noDirection).length;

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

  // Update CTX hit counters — only on real signal strength (avoid noise persistence)
  const nextCtx: CtxEntry = { ...startCtx, oi: oiNow };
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
    price, change, vol24, fr, oiChange,
    pricePos,
    rsiVal: ta ? ta.rsi : null,
    atrVal: ta ? ta.atr : null,
    ema20: ta ? ta.ema20 : null,
    ema50: ta ? ta.ema50 : null,
    enginesAgreeL, enginesAgreeS,
    engines: engines as Engines,
    signals: allSigs,
    contradiction: contradiction > 10,
  };

  return { signal, nextCtx };
}

// ── Narrative ────────────────────────────────────────────────

export function buildNarrative(d: Signal): string {
  const parts: string[] = [];
  const isL = d.dir === 'long';

  if (Math.abs(d.fr) > 0.02) {
    if (d.fr < 0 && isL)
      parts.push(`Sharp negative funding (${d.fr.toFixed(3)}%) — shorts paying, squeeze fuel`);
    else if (d.fr > 0 && !isL)
      parts.push(`Positive funding (${d.fr.toFixed(3)}%) — longs crowded, downside pressure likely`);
  }
  if (Math.abs(d.oiChange) > 1.5) {
    if (d.oiChange > 0 && isL && d.change > 0)
      parts.push(`OI +${d.oiChange.toFixed(1)}% with price — real long positioning`);
    else if (d.oiChange < 0 && isL)
      parts.push(`OI ${d.oiChange.toFixed(1)}% — shorts covering, supports upside`);
    else if (d.oiChange > 0 && !isL && d.change < 0)
      parts.push(`OI +${d.oiChange.toFixed(1)}% as price falls — new shorts stacking`);
  }
  if (d.rsiVal != null) {
    if (d.rsiVal < 30 && isL) parts.push(`RSI ${d.rsiVal.toFixed(0)} — oversold`);
    else if (d.rsiVal > 70 && !isL) parts.push(`RSI ${d.rsiVal.toFixed(0)} — overbought`);
  }
  if (d.pricePos < 15 && isL)
    parts.push(`Price at ${d.pricePos.toFixed(0)}% of range — liquidity zone ready`);
  else if (d.pricePos > 85 && !isL)
    parts.push(`Price at range top (${d.pricePos.toFixed(0)}%) — distribution zone`);
  if (d.contradiction) parts.push(`Warning — indicators diverge`);

  return parts.slice(0, 3).join(' · ') || 'Consistent signal from multiple engines';
}

// ── Trade setup (entry / stop / target / R:R) ───────────────

export interface TradeSetup {
  entry: number;
  stop: number;
  target: number;
  risk: number;
  reward: number;
  rr: number;
  atrVal: number;
}

export interface TradeSetupOptions {
  /** Stop distance as a percentage of entry price. Defaults to 1 (= 1%). */
  stopPct?: number;
  /** Target distance as an R-multiple (1R = stop distance). Defaults to 10. */
  targetR?: number;
}

export function computeTradeSetup(d: Signal, opts: TradeSetupOptions = {}): TradeSetup {
  const stopPct = opts.stopPct ?? 1;
  const targetR = opts.targetR ?? 10;
  const entry = d.price;
  // Stop distance is a flat percentage of entry — no longer ATR-scaled.
  const stopDist = entry * (stopPct / 100);
  const targetDist = stopDist * targetR;
  let stop: number, target: number;
  if (d.dir === 'long') {
    stop = entry - stopDist;
    target = entry + targetDist;
  } else {
    stop = entry + stopDist;
    target = entry - targetDist;
  }
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  const rr = risk > 0 ? reward / risk : 0;
  // atrVal kept in the returned shape for display/backwards compat, but no
  // longer drives stop distance.
  const atrVal = d.atrVal || 0;
  return { entry, stop, target, risk, reward, rr, atrVal };
}
