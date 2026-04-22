'use client';

// Polling-based Alpha-spot scanner.
//
// Differs from the futures useScanner in that there's no WebSocket (Alpha's
// public WS isn't easily addressable from the browser yet). Lifecycle:
//
//   start()
//     → fetch token list (single call, all tokens w/ price/change/vol/liquidity/mcap/fdv)
//     → prelim scoring (no TA) → pick candidate set
//     → batch klines for candidates → rescore with TA
//     → emit first render + auto-track + auto-advice
//     → schedule polls:
//         - token list every `controls.interval` seconds (default 45s)
//         - candidate klines refresh every 5 minutes
//
// Refresh rate is gentler than futures because everything goes over REST.

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAlphaKlinesBatch, getAlphaTokens, pairSymbol } from '@/lib/alpha/api';
import { scoreAlphaSymbol, scoreFastTrend } from '@/lib/alpha/scoring';
import { ema } from '@/lib/scoring';
import type { AlphaToken } from '@/lib/alpha/types';
import {
  checkTradeOutcome,
  closeTrade,
  inRetrackCooldown,
  openCount,
  processOpenTrades,
  tradeFromSignal,
  trimTrades,
} from '@/lib/trades';
import { beep, notify } from '@/lib/notifications';
import { KEYS, loadJSON, saveJSON } from '@/lib/storage';
import { fetchAdvice, signalToPayload } from '@/lib/advice';
import { loadWeightMult } from '@/lib/weights';
import { evaluateBreaker } from '@/lib/breaker';
import { logReturns, pearson } from '@/lib/correlation';
import type {
  AdviceEntry,
  BinanceTicker,
  CtxEntry,
  Kline,
  ScannerControls,
  Signal,
  ToastMsg,
  Trade,
  TradeStatus,
} from '@/lib/types';

const CTX_TTL_MS = 60 * 60 * 1000;
const KLINE_REFRESH_MS = 5 * 60 * 1000;
const FAST_KLINE_REFRESH_MS = 60 * 1000; // 1m + 5m refresh when fast_trend is active
const ADVICE_FRESH_MS = 5 * 60 * 1000;
const TOKEN_LIST_MIN_POLL_MS = 20_000; // floor to avoid hammering the endpoint

export type LiveState = 'off' | 'connecting' | 'scan' | 'on' | 'err';

export interface AlphaScannerState {
  running: boolean;
  live: LiveState;
  liveText: string;
  progress: number;
  progressText: string;
  signals: { long: Signal[]; short: Signal[] };
  scannedCount: number;
  eliteCount: number;
  squeezeCount: number;
  trades: Trade[];
  toasts: ToastMsg[];
  lastUpdateAt: number | null;
  advice: Record<string, AdviceEntry>;
}

export interface AlphaScannerActions {
  start: () => void;
  stop: () => void;
  pushToast: (msg: string, type: ToastMsg['type']) => void;
  openTradeManual: (d: Signal) => Trade | null;
  cancelTrade: (id: string) => void;
  clearClosedTrades: () => void;
  requestAdvice: (d: Signal, force?: boolean) => Promise<void>;
}

function loadAlphaCTX(): Record<string, CtxEntry> {
  const saved = loadJSON<Record<string, CtxEntry>>(KEYS.ALPHA_CTX, {});
  const now = Date.now();
  const out: Record<string, CtxEntry> = {};
  for (const [sym, entry] of Object.entries(saved)) {
    if (entry && now - (entry.t ?? 0) < CTX_TTL_MS) out[sym] = entry;
  }
  return out;
}

/** Mock BinanceTicker for trades lib interop (needs lastPrice to expire-check). */
function tickerFromToken(token: AlphaToken): BinanceTicker {
  return {
    symbol: pairSymbol(token.alphaId),
    lastPrice: String(token.price),
    priceChangePercent: String(token.percentChange24h),
    quoteVolume: String(token.volume24h),
    highPrice: String(token.price),
    lowPrice: String(token.price),
  };
}

export function useAlphaScanner(controls: ScannerControls, watchSet: Set<string>): AlphaScannerState & AlphaScannerActions {
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState<LiveState>('off');
  const [liveText, setLiveText] = useState('Standby');
  const [progress, setProgress] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [signals, setSignals] = useState<{ long: Signal[]; short: Signal[] }>({ long: [], short: [] });
  const [scannedCount, setScannedCount] = useState(0);
  const [eliteCount, setEliteCount] = useState(0);
  const [squeezeCount, setSqueezeCount] = useState(0);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [lastUpdateAt, setLastUpdateAt] = useState<number | null>(null);
  const [advice, setAdvice] = useState<Record<string, AdviceEntry>>({});

  const tokensRef = useRef<Record<string, AlphaToken>>({}); // keyed by pair symbol
  const klinesRef = useRef<Record<string, Kline[]>>({});
  // Fast-trend strategy caches — 1m and 5m klines fetched only when
  // the strategy is fast_trend. Shared ring buffers per symbol.
  const klines1mRef = useRef<Record<string, Kline[]>>({});
  const klines5mRef = useRef<Record<string, Kline[]>>({});
  const scoresRef = useRef<Map<string, Signal>>(new Map());
  const ctxRef = useRef<Record<string, CtxEntry>>({});
  const tradesRef = useRef<Trade[]>([]);
  const alertedRef = useRef<Set<string>>(new Set());
  const adviceRef = useRef<Record<string, AdviceEntry>>({});
  const tickersRef = useRef<Record<string, BinanceTicker>>({});
  const weightMultRef = useRef(loadWeightMult());
  // Per-symbol 1h trend direction for the MTF filter, computed from the
  // 15m klines we already have (4-bar aggregation approximates 1h close).
  const mtfTrendRef = useRef<Record<string, 'up' | 'down' | null>>({});

  const runningRef = useRef(false);
  const controlsRef = useRef(controls);
  const watchRef = useRef(watchSet);
  const tokenTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const klineTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fastKlineTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const toastIdRef = useRef(0);

  useEffect(() => { controlsRef.current = controls; }, [controls]);
  useEffect(() => { watchRef.current = watchSet; }, [watchSet]);
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => { tradesRef.current = trades; }, [trades]);
  useEffect(() => { adviceRef.current = advice; }, [advice]);

  useEffect(() => {
    ctxRef.current = loadAlphaCTX();
    const loaded = loadJSON<Trade[]>(KEYS.ALPHA_TRADES, []);
    if (Array.isArray(loaded)) {
      tradesRef.current = loaded;
      setTrades(loaded);
    }
  }, []);

  const pushToast = useCallback((msg: string, type: ToastMsg['type']) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, msg, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  const requestAdvice = useCallback(async (d: Signal, force = false): Promise<void> => {
    const existing = adviceRef.current[d.sym];
    if (existing?.loading) return;
    if (!force && existing && !existing.error && Date.now() - existing.ts < ADVICE_FRESH_MS) return;

    setAdvice((prev) => ({
      ...prev,
      [d.sym]: { text: existing?.text ?? '', loading: true, ts: existing?.ts ?? 0, error: undefined },
    }));

    try {
      const r = await fetchAdvice(signalToPayload(d));
      setAdvice((prev) => ({
        ...prev,
        [d.sym]: { text: r.advice, loading: false, ts: Date.now(), cached: r.cached, model: r.model },
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setAdvice((prev) => ({
        ...prev,
        [d.sym]: { text: existing?.text ?? '', loading: false, ts: Date.now(), error: msg },
      }));
    }
  }, []);

  const autoFetchAdviceForHighScore = useCallback((qualified: Signal[]) => {
    for (const d of qualified) {
      if (d.tier !== 'GOD' && d.tier !== 'ELITE') continue;
      void requestAdvice(d);
    }
  }, [requestAdvice]);

  const saveTradesRef = useCallback((next: Trade[]) => {
    const trimmed = trimTrades(next);
    tradesRef.current = trimmed;
    setTrades(trimmed);
    saveJSON(KEYS.ALPHA_TRADES, trimmed);
  }, []);

  const saveCTX = useCallback(() => {
    const stamped: Record<string, CtxEntry> = {};
    const now = Date.now();
    for (const [sym, e] of Object.entries(ctxRef.current)) stamped[sym] = { ...e, t: now };
    saveJSON(KEYS.ALPHA_CTX, stamped);
  }, []);

  const computeCandidates = useCallback((): string[] => {
    const minScore = controlsRef.current.minScore;
    const set = new Set<string>();
    for (const [sym, d] of scoresRef.current.entries()) {
      if (d.score >= Math.max(30, minScore - 20)) set.add(sym);
    }
    for (const sym of watchRef.current) {
      if (tokensRef.current[sym]) set.add(sym);
    }
    tradesRef.current
      .filter((t) => t.status === 'open')
      .forEach((t) => { if (tokensRef.current[t.sym]) set.add(t.sym); });
    return [...set];
  }, []);

  // Fast-trend candidates: since fast_trend skips the prelim 10-engine
  // pass, we pick candidates purely from 24h volume (top 60 after the
  // liquidity floor), plus anything watched or open.
  const computeFastTrendCandidates = useCallback((): string[] => {
    const minLiquidity = Math.max(0, controlsRef.current.minLiquidityK) * 1000;
    const minVolUSD = controlsRef.current.minVolM * 1e6;
    const ranked = Object.values(tokensRef.current)
      .filter((t) => t.price > 0 && t.volume24h >= minVolUSD && t.liquidity >= minLiquidity)
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, 60)
      .map((t) => pairSymbol(t.alphaId));
    const set = new Set(ranked);
    for (const sym of watchRef.current) if (tokensRef.current[sym]) set.add(sym);
    tradesRef.current.filter((t) => t.status === 'open').forEach((t) => {
      if (tokensRef.current[t.sym]) set.add(t.sym);
    });
    return [...set];
  }, []);

  const rescoreAll = useCallback(() => {
    const minScore = controlsRef.current.minScore;
    const minVolUSD = controlsRef.current.minVolM * 1e6;

    // Refresh 1h trend cache from 15m klines we already have — aggregate
    // every 4 bars into an hourly close and compute EMA-50. Free compute
    // since the klines are already in memory.
    for (const [sym, kl] of Object.entries(klinesRef.current)) {
      if (!kl || kl.length < 80) { mtfTrendRef.current[sym] = null; continue; }
      const hourlyCloses: number[] = [];
      for (let i = 3; i < kl.length; i += 4) hourlyCloses.push(kl[i].c);
      if (hourlyCloses.length < 20) { mtfTrendRef.current[sym] = null; continue; }
      const e50 = ema(hourlyCloses, Math.min(50, hourlyCloses.length - 1));
      const last = hourlyCloses[hourlyCloses.length - 1];
      mtfTrendRef.current[sym] = last > e50 ? 'up' : 'down';
    }

    scoresRef.current.clear();

    const strategy = controlsRef.current.alphaStrategy;
    const minLiquidityUSD = Math.max(0, controlsRef.current.minLiquidityK) * 1000;

    for (const sym of Object.keys(tokensRef.current)) {
      const token = tokensRef.current[sym];
      if (strategy === 'fast_trend') {
        // Fast-trend scorer — pure 1m/5m alignment, skips the 10-engine path.
        const { signal, nextCtx } = scoreFastTrend({
          sym, token,
          kl1m: klines1mRef.current[sym] ?? null,
          kl5m: klines5mRef.current[sym] ?? null,
          minVolUSD,
          minLiquidityUSD,
          ctx: ctxRef.current[sym],
        });
        ctxRef.current[sym] = nextCtx;
        // Alpha is spot-only — shorts aren't actionable, so drop them.
        if (signal && signal.dir === 'long') scoresRef.current.set(sym, signal);
      } else {
        const { signal, nextCtx } = scoreAlphaSymbol({
          sym, token,
          kl: klinesRef.current[sym] ?? null,
          minVolUSD,
          minLiquidityUSD,
          ctx: ctxRef.current[sym],
          weightMult: weightMultRef.current,
        });
        ctxRef.current[sym] = nextCtx;
        if (signal && signal.dir === 'long') scoresRef.current.set(sym, signal);
      }
    }

    const qualified = [...scoresRef.current.values()].filter((d) => d.score >= minScore);
    const longs = qualified.filter((d) => d.dir === 'long').sort((a, b) => b.score - a.score);
    const shorts = qualified.filter((d) => d.dir === 'short').sort((a, b) => b.score - a.score);
    setSignals({ long: longs, short: shorts });
    setEliteCount(qualified.filter((d) => d.tier === 'GOD' || d.tier === 'ELITE').length);
    setSqueezeCount(qualified.filter((d) => d.signals.some((s) => s.t === 'sig-SQUEEZE')).length);
    setLastUpdateAt(Date.now());

    // GOD-tier alerts
    const god = qualified.filter((d) => d.tier === 'GOD');
    const fresh = god.filter((d) => !alertedRef.current.has(d.sym));
    if (fresh.length) {
      fresh.forEach((d) => alertedRef.current.add(d.sym));
      const first = fresh[0].tokenName || fresh[0].sym;
      const body = fresh.length === 1
        ? `${first} · ${fresh[0].dir.toUpperCase()} · ${fresh[0].score}`
        : `${fresh.length} GOD: ${fresh.slice(0, 3).map((d) => d.tokenName || d.sym).join(', ')}`;
      notify('⚡ ALPHA — GOD Mode', body);
      pushToast(`GOD MODE · ${first}`, 'go');
    }
    const activeGod = new Set(god.map((d) => d.sym));
    for (const s of [...alertedRef.current]) if (!activeGod.has(s)) alertedRef.current.delete(s);

    // Auto-track
    const autoMode = controlsRef.current.autoTrack;
    const autoPool: Signal[] =
      autoMode === 'off' ? []
      : autoMode === 'god' ? god
      : qualified.filter((d) => d.tier === 'GOD' || d.tier === 'ELITE');
    let next = tradesRef.current;
    const breakerTripped = evaluateBreaker(tradesRef.current, controlsRef.current.breakerR);
    if (!breakerTripped) {
      const cooldownMs = Math.max(0, controlsRef.current.retrackMin) * 60_000;
      const maxOpen = Math.max(1, controlsRef.current.maxOpen);
      for (const d of autoPool) {
        if (openCount(next) >= maxOpen) break;
        if (inRetrackCooldown(next, d.sym, cooldownMs)) continue;
        if (controlsRef.current.useMtfFilter) {
          const mtf = mtfTrendRef.current[d.sym];
          if (mtf === 'up' && d.dir === 'short') continue;
          if (mtf === 'down' && d.dir === 'long') continue;
        }
        if (controlsRef.current.useCorrelationGate) {
          const threshold = controlsRef.current.correlationThreshold;
          const newRet = logReturns((klinesRef.current[d.sym] ?? []).map((k) => k.c), 20);
          const openSameDir = next.filter((o) => o.status === 'open' && o.dir === d.dir);
          let blocked = false;
          for (const o of openSameDir) {
            const openRet = logReturns((klinesRef.current[o.sym] ?? []).map((k) => k.c), 20);
            if (openRet.length < 10 || newRet.length < 10) continue;
            if (Math.abs(pearson(newRet, openRet)) >= threshold) { blocked = true; break; }
          }
          if (blocked) continue;
        }
        const t = tradeFromSignal(next, d, true, {
          stopPct: controlsRef.current.stopPct,
          targetR: controlsRef.current.targetR,
          trailingPct: controlsRef.current.trailingPct,
        });
        if (t) {
          next = [...next, { ...t, source: 'alpha' }];
          const label = d.tokenName || d.sym;
          pushToast(`Auto-track · ${label} [${d.tier}]`, 'ok');
        }
      }
    }
    if (next !== tradesRef.current) saveTradesRef(next);

    saveCTX();
    autoFetchAdviceForHighScore(qualified);
  }, [autoFetchAdviceForHighScore, pushToast, saveCTX, saveTradesRef]);

  const refreshTokens = useCallback(async () => {
    if (!runningRef.current) return;
    try {
      const tokens = await getAlphaTokens();
      const next: Record<string, AlphaToken> = {};
      const tks: Record<string, BinanceTicker> = {};
      for (const t of tokens) {
        const sym = pairSymbol(t.alphaId);
        next[sym] = t;
        tks[sym] = tickerFromToken(t);
      }
      tokensRef.current = next;
      tickersRef.current = tks;
      setScannedCount(tokens.length);

      // Check open trades against fresh last-prices (kline-level checks
      // happen in the periodic kline refresh).
      const expireMs = Math.max(1, controlsRef.current.expireMin) * 60_000;
      const trailPct = controlsRef.current.trailingPct;
      const { trades: after, closed } = processOpenTrades(tradesRef.current, tks, klinesRef.current, expireMs, trailPct);
      closed.forEach(({ trade }) => announceClose(trade));
      if (after !== tradesRef.current) saveTradesRef(after);

      rescoreAll();
    } catch (err) {
      console.error('Alpha token list fetch failed', err);
      setLive('err');
      setLiveText('Token list error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rescoreAll, saveTradesRef]);

  const refreshCandidateKlines = useCallback(async () => {
    if (!runningRef.current) return;
    const candidates = computeCandidates();
    if (!candidates.length) return;
    try {
      const kl = await getAlphaKlinesBatch(candidates, '15m', 60);
      Object.assign(klinesRef.current, kl);

      // After new klines: re-check open trades against the candle highs/lows.
      const expireMs = Math.max(1, controlsRef.current.expireMin) * 60_000;
      const trailPct = controlsRef.current.trailingPct;
      const { trades: after, closed } = processOpenTrades(tradesRef.current, tickersRef.current, klinesRef.current, expireMs, trailPct);
      closed.forEach(({ trade }) => announceClose(trade));
      if (after !== tradesRef.current) saveTradesRef(after);

      rescoreAll();
    } catch (err) {
      console.error('Alpha klines batch failed', err);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computeCandidates, rescoreAll, saveTradesRef]);

  /**
   * Fast-trend refresh — fetch 1m AND 5m klines for the current
   * candidate set. Only runs when the strategy is fast_trend.
   */
  const refreshFastTrendKlines = useCallback(async () => {
    if (!runningRef.current) return;
    if (controlsRef.current.alphaStrategy !== 'fast_trend') return;
    const candidates = computeFastTrendCandidates();
    if (!candidates.length) return;
    try {
      const [kl1m, kl5m] = await Promise.all([
        getAlphaKlinesBatch(candidates, '1m', 120),
        getAlphaKlinesBatch(candidates, '5m', 120),
      ]);
      Object.assign(klines1mRef.current, kl1m);
      Object.assign(klines5mRef.current, kl5m);

      // Re-check open trades against fresh 1m candles for target/stop hits.
      const expireMs = Math.max(1, controlsRef.current.expireMin) * 60_000;
      const trailPct = controlsRef.current.trailingPct;
      const { trades: after, closed } = processOpenTrades(tradesRef.current, tickersRef.current, klines1mRef.current, expireMs, trailPct);
      closed.forEach(({ trade }) => announceClose(trade));
      if (after !== tradesRef.current) saveTradesRef(after);

      rescoreAll();
    } catch (err) {
      console.error('Alpha fast-trend klines batch failed', err);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computeFastTrendCandidates, rescoreAll, saveTradesRef]);

  const announceClose = useCallback((closed: Trade) => {
    const pnl = closed.pnlPct ?? 0;
    const rM = closed.rMult ?? 0;
    const status: TradeStatus = closed.status;
    const label = closed.sym.replace('USDT', '');
    const profitable = rM > 0;
    if (status === 'target') {
      notify(`🎯 Target · ${label}`, `${pnl.toFixed(2)}% · R ${rM.toFixed(2)}`);
      pushToast(`Target · ${label} +${pnl.toFixed(1)}%`, 'ok');
      beep(1320, 0.25);
    } else if (status === 'trail') {
      notify(`🪃 Trail · ${label}`, `${pnl.toFixed(2)}% · R ${rM.toFixed(2)}`);
      pushToast(`Trail · ${label} +${pnl.toFixed(1)}%`, 'ok');
      beep(1100, 0.22);
    } else if (status === 'stop') {
      notify(`🛑 Stop · ${label}`, `${pnl.toFixed(2)}% · R ${rM.toFixed(2)}`);
      pushToast(`Stop · ${label} ${pnl.toFixed(1)}%`, 'er');
      beep(440, 0.3);
    } else {
      pushToast(
        `Expired · ${label} ${pnl >= 0 ? '+' : ''}${pnl.toFixed(1)}%`,
        profitable ? 'ok' : 'in',
      );
    }
  }, [pushToast]);

  const initialLoad = useCallback(async () => {
    setLive('scan');
    setLiveText('Loading');
    setProgress(8);
    setProgressText('Fetching Alpha token list');

    const tokens = await getAlphaTokens();
    const mapped: Record<string, AlphaToken> = {};
    const tks: Record<string, BinanceTicker> = {};
    for (const t of tokens) {
      const sym = pairSymbol(t.alphaId);
      mapped[sym] = t;
      tks[sym] = tickerFromToken(t);
    }
    tokensRef.current = mapped;
    tickersRef.current = tks;
    setScannedCount(tokens.length);
    pushToast(`${tokens.length} Alpha tokens loaded`, 'ok');
    setProgress(35);

    // Prelim scoring (no TA) — seeds scoresRef so we can derive candidates.
    setProgressText('Prelim scoring');
    const minVolUSD = controlsRef.current.minVolM * 1e6;
    scoresRef.current.clear();
    for (const sym of Object.keys(mapped)) {
      const token = mapped[sym];
      const { signal, nextCtx } = scoreAlphaSymbol({
        sym, token, kl: null, minVolUSD,
        minLiquidityUSD: Math.max(0, controlsRef.current.minLiquidityK) * 1000,
        ctx: ctxRef.current[sym],
        weightMult: weightMultRef.current,
      });
      ctxRef.current[sym] = nextCtx;
      if (signal) scoresRef.current.set(sym, signal);
    }
    setProgress(55);

    // Klines for candidate set — kind depends on the selected strategy.
    if (controlsRef.current.alphaStrategy === 'fast_trend') {
      const ftCands = computeFastTrendCandidates();
      if (ftCands.length) {
        setProgressText(`Fetching 1m+5m klines · ${ftCands.length} candidates`);
        try {
          const [kl1m, kl5m] = await Promise.all([
            getAlphaKlinesBatch(ftCands, '1m', 120),
            getAlphaKlinesBatch(ftCands, '5m', 120),
          ]);
          klines1mRef.current = kl1m;
          klines5mRef.current = kl5m;
        } catch (err) {
          console.error('initial fast-trend klines failed', err);
        }
      }
    } else {
      const candidates = computeCandidates();
      if (candidates.length) {
        setProgressText(`Fetching klines · ${candidates.length} candidates`);
        try {
          const kl = await getAlphaKlinesBatch(candidates, '15m', 60);
          klinesRef.current = kl;
        } catch (err) {
          console.error('initial klines failed', err);
        }
      }
    }
    setProgress(85);

    // Trade outcome check with kline data
    const expireMs = Math.max(1, controlsRef.current.expireMin) * 60_000;
      const trailPct = controlsRef.current.trailingPct;
      const { trades: after, closed } = processOpenTrades(tradesRef.current, tks, klinesRef.current, expireMs, trailPct);
    closed.forEach(({ trade }) => announceClose(trade));
    if (after !== tradesRef.current) saveTradesRef(after);

    rescoreAll();

    setProgress(100);
    setProgressText('');
    setLive('on');
    setLiveText('Live');
  }, [announceClose, computeCandidates, pushToast, rescoreAll, saveTradesRef]);

  const start = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);

    try {
      await initialLoad();

      const scheduleTokenPoll = () => {
        const interval = Math.max(TOKEN_LIST_MIN_POLL_MS, (controlsRef.current.interval || 45) * 1000);
        tokenTimerRef.current = setInterval(refreshTokens, interval);
      };
      scheduleTokenPoll();

      klineTimerRef.current = setInterval(refreshCandidateKlines, KLINE_REFRESH_MS);

      // Fast-trend kline timer — runs every 60s, self-gates on strategy.
      // Kicks off one refresh immediately so fast_trend users see signals
      // without waiting a full minute.
      void refreshFastTrendKlines();
      fastKlineTimerRef.current = setInterval(refreshFastTrendKlines, FAST_KLINE_REFRESH_MS);
    } catch (err) {
      runningRef.current = false;
      setRunning(false);
      setLive('err');
      setLiveText('Error');
      pushToast(err instanceof Error ? err.message : 'Alpha start failed', 'er');
      console.error(err);
    }
  }, [initialLoad, pushToast, refreshCandidateKlines, refreshTokens]);

  const stop = useCallback(() => {
    runningRef.current = false;
    setRunning(false);
    if (tokenTimerRef.current) { clearInterval(tokenTimerRef.current); tokenTimerRef.current = null; }
    if (klineTimerRef.current) { clearInterval(klineTimerRef.current); klineTimerRef.current = null; }
    if (fastKlineTimerRef.current) { clearInterval(fastKlineTimerRef.current); fastKlineTimerRef.current = null; }
    setLive('off');
    setLiveText('Standby');
    setProgress(0);
    setProgressText('');
  }, []);

  const openTradeManual = useCallback((d: Signal): Trade | null => {
    const t = tradeFromSignal(tradesRef.current, d, false, {
      stopPct: controlsRef.current.stopPct,
      targetR: controlsRef.current.targetR,
      trailingPct: controlsRef.current.trailingPct,
    });
    if (t) {
      const withSource: Trade = { ...t, source: 'alpha' };
      saveTradesRef([...tradesRef.current, withSource]);
      return withSource;
    }
    return t;
  }, [saveTradesRef]);

  const cancelTrade = useCallback((id: string) => {
    const t = tradesRef.current.find((x) => x.id === id);
    if (!t || t.status !== 'open') return;
    const updated = tradesRef.current.map((x) =>
      x.id === id ? { ...x, status: 'cancelled' as const, closedAt: Date.now() } : x
    );
    saveTradesRef(updated);
  }, [saveTradesRef]);

  const clearClosedTrades = useCallback(() => {
    const next = tradesRef.current.filter((t) => t.status === 'open');
    saveTradesRef(next);
  }, [saveTradesRef]);

  useEffect(() => () => {
    if (tokenTimerRef.current) clearInterval(tokenTimerRef.current);
    if (klineTimerRef.current) clearInterval(klineTimerRef.current);
    if (fastKlineTimerRef.current) clearInterval(fastKlineTimerRef.current);
  }, []);

  // Suppress unused-var warning for checkTradeOutcome import (kept for parity
  // with futures scanner — could be used in a future kline-stream mode).
  void checkTradeOutcome;
  void closeTrade;

  return {
    running,
    live,
    liveText,
    progress,
    progressText,
    signals,
    scannedCount,
    eliteCount,
    squeezeCount,
    trades,
    toasts,
    lastUpdateAt,
    advice,
    start,
    stop,
    pushToast,
    openTradeManual,
    cancelTrade,
    clearClosedTrades,
    requestAdvice,
  };
}
