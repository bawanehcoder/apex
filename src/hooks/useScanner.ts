'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getFundingRates, getKlinesBatch, getOIBatch, getSymbols, getTickers24h } from '@/lib/api';
import { computeTA, scoreSymbol } from '@/lib/scoring';
import {
  checkTradeOutcome,
  closeTrade,
  processOpenTrades,
  tradeFromSignal,
  trimTrades,
} from '@/lib/trades';
import { beep, notify } from '@/lib/notifications';
import { KEYS, loadJSON, saveJSON } from '@/lib/storage';
import {
  BinanceStream,
  miniTickerToBinanceTicker,
  mergeKline,
  type WSStatus,
} from '@/lib/ws';
import { fetchAdvice, signalToPayload } from '@/lib/advice';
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
const RESCORE_DEBOUNCE_MS = 500;           // batch dirty rescores
const CANDIDATE_REFRESH_MS = 5 * 60 * 1000; // re-evaluate kline subs periodically
const ADVICE_FRESH_MS = 5 * 60 * 1000;      // don't re-fetch advice within this window

export type LiveState = 'off' | 'connecting' | 'scan' | 'on' | 'err';

export interface ScannerState {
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

export interface ScannerActions {
  start: () => void;
  stop: () => void;
  pushToast: (msg: string, type: ToastMsg['type']) => void;
  openTradeManual: (d: Signal) => Trade | null;
  cancelTrade: (id: string) => void;
  clearClosedTrades: () => void;
  requestAdvice: (d: Signal, force?: boolean) => Promise<void>;
}

function loadCTX(): Record<string, CtxEntry> {
  const saved = loadJSON<Record<string, CtxEntry>>(KEYS.CTX, {});
  const now = Date.now();
  const out: Record<string, CtxEntry> = {};
  for (const [sym, entry] of Object.entries(saved)) {
    if (entry && now - (entry.t ?? 0) < CTX_TTL_MS) out[sym] = entry;
  }
  return out;
}

/**
 * Event-driven scanner hook.
 *
 * Lifecycle:
 *   start() → single REST snapshot (symbols, tickers, funding, OI, klines
 *   for candidates) → initial scoring pass → open WebSocket → subscribe to
 *   !miniTicker@arr, !markPrice@arr@1s, and <sym>@kline_15m for each
 *   candidate. Thereafter:
 *
 *   - Ticker/funding/kline events mark symbols dirty.
 *   - A 500ms debouncer rescores every dirty symbol and re-partitions
 *     long/short lists. UI updates in place.
 *   - Kline events also trigger an immediate trade-outcome check for that
 *     symbol (fast target/stop detection).
 *   - OI is re-fetched every `controls.interval` seconds — Binance has no
 *     WS for OI, so this single lightweight poll is unavoidable. After
 *     each OI refresh every symbol is marked dirty (change affects every
 *     score via the oi engine).
 *   - Candidate set is re-evaluated every 5 minutes; kline subscriptions
 *     are diff-updated via SUBSCRIBE/UNSUBSCRIBE.
 */
export function useScanner(controls: ScannerControls, watchSet: Set<string>): ScannerState & ScannerActions {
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

  // Live data mirrors — mutable refs updated by WS; read during rescore.
  const allSymbolsRef = useRef<string[]>([]);
  const tickersRef = useRef<Record<string, BinanceTicker>>({});
  const fundingRef = useRef<Record<string, number>>({});
  const klinesRef = useRef<Record<string, Kline[]>>({});
  const oiRef = useRef<Record<string, number>>({});
  const scoresRef = useRef<Map<string, Signal>>(new Map());
  const ctxRef = useRef<Record<string, CtxEntry>>({});
  const tradesRef = useRef<Trade[]>([]);
  const alertedRef = useRef<Set<string>>(new Set());
  const adviceRef = useRef<Record<string, AdviceEntry>>({});

  // Control / lifecycle
  const runningRef = useRef(false);
  const controlsRef = useRef(controls);
  const watchRef = useRef(watchSet);
  const streamRef = useRef<BinanceStream | null>(null);
  const oiTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const candidateTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rescoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef<Set<string>>(new Set());
  const toastIdRef = useRef(0);

  useEffect(() => { controlsRef.current = controls; }, [controls]);
  useEffect(() => { watchRef.current = watchSet; }, [watchSet]);
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => { tradesRef.current = trades; }, [trades]);
  useEffect(() => { adviceRef.current = advice; }, [advice]);

  useEffect(() => {
    ctxRef.current = loadCTX();
    const loadedTrades = loadJSON<Trade[]>(KEYS.TRADES, []);
    if (Array.isArray(loadedTrades)) {
      tradesRef.current = loadedTrades;
      setTrades(loadedTrades);
    }
  }, []);

  // ── toasts ─────────────────────────────────────────────
  const pushToast = useCallback((msg: string, type: ToastMsg['type']) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, msg, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  // ── AI advice (shared client cache) ───────────────────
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
        [d.sym]: {
          text: r.advice,
          loading: false,
          ts: Date.now(),
          cached: r.cached,
          model: r.model,
        },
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
      // requestAdvice is guarded internally — it will no-op if fresh or loading
      void requestAdvice(d);
    }
  }, [requestAdvice]);

  // ── persistence ────────────────────────────────────────
  const saveTradesRef = useCallback((next: Trade[]) => {
    const trimmed = trimTrades(next);
    tradesRef.current = trimmed;
    setTrades(trimmed);
    saveJSON(KEYS.TRADES, trimmed);
  }, []);

  const saveCTX = useCallback(() => {
    const stamped: Record<string, CtxEntry> = {};
    const now = Date.now();
    for (const [sym, e] of Object.entries(ctxRef.current)) {
      stamped[sym] = { ...e, t: now };
    }
    saveJSON(KEYS.CTX, stamped);
  }, []);

  // ── dirty tracking + rescore ──────────────────────────
  const markDirty = useCallback((sym: string) => {
    dirtyRef.current.add(sym);
    scheduleRescore();
  }, []);

  const scheduleRescore = useCallback(() => {
    if (rescoreTimerRef.current) return;
    rescoreTimerRef.current = setTimeout(() => {
      rescoreTimerRef.current = null;
      flushRescore();
    }, RESCORE_DEBOUNCE_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flushRescore = useCallback(() => {
    const dirty = dirtyRef.current;
    if (dirty.size === 0) return;
    const syms = [...dirty];
    dirty.clear();

    const minScore = controlsRef.current.minScore;
    const minVolUSD = controlsRef.current.minVolM * 1e6;

    for (const sym of syms) {
      const t = tickersRef.current[sym];
      if (!t) continue;
      const oiNow = oiRef.current[sym] ?? 0;
      const prev = ctxRef.current[sym]?.oi ?? null;
      const ta = computeTA(klinesRef.current[sym]);
      const { signal, nextCtx } = scoreSymbol({
        sym, ticker: t, funding: fundingRef.current, oiNow,
        prevOI: prev, ta, minVolUSD,
        ctx: ctxRef.current[sym],
      });
      ctxRef.current[sym] = nextCtx;
      if (signal) {
        scoresRef.current.set(sym, signal);
      } else {
        scoresRef.current.delete(sym);
      }
    }

    // Derive filtered signal lists from current scores
    const qualified = [...scoresRef.current.values()].filter((d) => d.score >= minScore);
    const longs = qualified.filter((d) => d.dir === 'long').sort((a, b) => b.score - a.score);
    const shorts = qualified.filter((d) => d.dir === 'short').sort((a, b) => b.score - a.score);

    setSignals({ long: longs, short: shorts });
    setEliteCount(qualified.filter((d) => d.tier === 'GOD' || d.tier === 'ELITE').length);
    setSqueezeCount(qualified.filter((d) => d.signals.some((s) => s.t === 'sig-SQUEEZE')).length);
    setLastUpdateAt(Date.now());

    // GOD-tier notifications (one per symbol per streak)
    const god = qualified.filter((d) => d.tier === 'GOD');
    const fresh = god.filter((d) => !alertedRef.current.has(d.sym));
    if (fresh.length) {
      fresh.forEach((d) => alertedRef.current.add(d.sym));
      const first = fresh[0].sym.replace('USDT', '');
      const body = fresh.length === 1
        ? `${first} · ${fresh[0].dir.toUpperCase()} · ${fresh[0].score}`
        : `${fresh.length} GOD signals: ${fresh.slice(0, 3).map((d) => d.sym.replace('USDT', '')).join(', ')}`;
      notify('⚡ APEX — GOD Mode', body);
      pushToast(`GOD MODE · ${first}`, 'go');
    }
    const activeGod = new Set(god.map((d) => d.sym));
    for (const s of [...alertedRef.current]) if (!activeGod.has(s)) alertedRef.current.delete(s);

    // Auto-track per the user's setting (off / god / elite+)
    const autoMode = controlsRef.current.autoTrack;
    const autoPool: Signal[] =
      autoMode === 'off' ? []
      : autoMode === 'god' ? god
      : qualified.filter((d) => d.tier === 'GOD' || d.tier === 'ELITE');
    let next = tradesRef.current;
    for (const d of autoPool) {
      const t = tradeFromSignal(next, d, true);
      if (t) {
        next = [...next, t];
        const symShort = d.sym.replace('USDT', '');
        pushToast(`Auto-track · ${symShort} [${d.tier}]`, 'ok');
      }
    }
    if (next !== tradesRef.current) saveTradesRef(next);

    saveCTX();
    autoFetchAdviceForHighScore(qualified);
  }, [autoFetchAdviceForHighScore, pushToast, saveCTX, saveTradesRef]);

  // ── candidate set → kline subscriptions ────────────────
  const computeCandidates = useCallback((): string[] => {
    const minScore = controlsRef.current.minScore;
    const set = new Set<string>();
    for (const [sym, d] of scoresRef.current.entries()) {
      if (d.score >= Math.max(30, minScore - 20)) set.add(sym);
    }
    for (const sym of watchRef.current) {
      if (allSymbolsRef.current.includes(sym)) set.add(sym);
    }
    tradesRef.current
      .filter((t) => t.status === 'open')
      .forEach((t) => { if (allSymbolsRef.current.includes(t.sym)) set.add(t.sym); });
    return [...set];
  }, []);

  const refreshCandidateSubs = useCallback(async () => {
    const candidates = computeCandidates();
    if (!candidates.length) return;

    // For newly added candidates that we don't have klines for, do one
    // REST snapshot so TA is available immediately (WS only streams the
    // currently-forming bar).
    const missing = candidates.filter((s) => !klinesRef.current[s]);
    if (missing.length) {
      try {
        const fresh = await getKlinesBatch(missing, '15m', 60);
        Object.assign(klinesRef.current, fresh);
        missing.forEach((s) => dirtyRef.current.add(s));
      } catch (err) {
        console.error('kline snapshot failed', err);
      }
    }

    streamRef.current?.setKlineSymbols(candidates);
  }, [computeCandidates]);

  // ── OI polling ─────────────────────────────────────────
  const pollOI = useCallback(async () => {
    if (!runningRef.current) return;
    if (!allSymbolsRef.current.length) return;
    try {
      const oi = await getOIBatch(allSymbolsRef.current);
      oiRef.current = oi;
      // Mark everything with a ticker as dirty — OI changed, rescore all.
      for (const sym of Object.keys(tickersRef.current)) dirtyRef.current.add(sym);
      scheduleRescore();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('OI poll failed', err);
    }
  }, [scheduleRescore]);

  // ── trade outcome check (triggered by kline updates) ──
  const checkTradeForSymbol = useCallback((sym: string) => {
    const open = tradesRef.current.filter((t) => t.status === 'open' && t.sym === sym);
    if (!open.length) return;
    const tk = tickersRef.current[sym];
    const lastPrice = tk ? parseFloat(tk.lastPrice) : null;
    const kls = klinesRef.current[sym];
    let changed = false;
    let next = tradesRef.current;
    for (const trade of open) {
      const outcome = checkTradeOutcome(trade, kls, lastPrice);
      if (!outcome) continue;
      const closed = closeTrade(trade, outcome);
      next = next.map((x) => (x.id === closed.id ? closed : x));
      changed = true;
      announceClose(closed);
    }
    if (changed) saveTradesRef(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveTradesRef]);

  const announceClose = useCallback((closed: Trade) => {
    const symShort = closed.sym.replace('USDT', '');
    const pnl = closed.pnlPct ?? 0;
    const rM = closed.rMult ?? 0;
    const status: TradeStatus = closed.status;
    if (status === 'target') {
      notify(`🎯 Target · ${symShort}`, `${pnl.toFixed(2)}% · R ${rM.toFixed(2)}`);
      pushToast(`Target hit · ${symShort} +${pnl.toFixed(1)}%`, 'ok');
      beep(1320, 0.25);
    } else if (status === 'stop') {
      notify(`🛑 Stop · ${symShort}`, `${pnl.toFixed(2)}% · R ${rM.toFixed(2)}`);
      pushToast(`Stop hit · ${symShort} ${pnl.toFixed(1)}%`, 'er');
      beep(440, 0.3);
    } else {
      pushToast(`Expired · ${symShort}`, 'in');
    }
  }, [pushToast]);

  // ── initial REST load ──────────────────────────────────
  const initialLoad = useCallback(async () => {
    setLive('scan');
    setLiveText('Loading');
    setProgress(5);
    setProgressText('Fetching symbols');

    if (!allSymbolsRef.current.length) {
      allSymbolsRef.current = await getSymbols();
      pushToast(`${allSymbolsRef.current.length} symbols loaded`, 'ok');
    }
    setScannedCount(allSymbolsRef.current.length);
    setProgress(20);

    setProgressText('Fetching market depth');
    const [tickersArr, funding] = await Promise.all([getTickers24h(), getFundingRates()]);
    tickersRef.current = tickersArr;
    fundingRef.current = funding;
    setProgress(45);

    setProgressText(`Fetching OI · ${allSymbolsRef.current.length} symbols`);
    const oi = await getOIBatch(allSymbolsRef.current);
    oiRef.current = oi;
    setProgress(65);

    // Prelim scoring (no TA yet) — seeds scoresRef so the next step knows candidates
    setProgressText('Prelim scoring');
    const minScore = controlsRef.current.minScore;
    const minVolUSD = controlsRef.current.minVolM * 1e6;
    for (const sym of allSymbolsRef.current) {
      const t = tickersArr[sym];
      if (!t) continue;
      const { signal, nextCtx } = scoreSymbol({
        sym, ticker: t, funding, oiNow: oi[sym] ?? 0,
        prevOI: ctxRef.current[sym]?.oi ?? null,
        ta: null, minVolUSD,
        ctx: ctxRef.current[sym],
      });
      ctxRef.current[sym] = nextCtx;
      if (signal) scoresRef.current.set(sym, signal);
    }
    setProgress(75);

    // Klines for the initial candidate set
    const candidates = computeCandidates();
    if (candidates.length) {
      setProgressText(`Fetching klines · ${candidates.length} candidates`);
      const kl = await getKlinesBatch(candidates, '15m', 60);
      klinesRef.current = kl;
      setProgress(88);

      // Rescore candidates with TA
      for (const sym of candidates) {
        const t = tickersArr[sym];
        if (!t) continue;
        const ta = computeTA(kl[sym]);
        const { signal, nextCtx } = scoreSymbol({
          sym, ticker: t, funding, oiNow: oi[sym] ?? 0,
          prevOI: ctxRef.current[sym]?.oi ?? null,
          ta, minVolUSD,
          ctx: ctxRef.current[sym],
        });
        ctxRef.current[sym] = nextCtx;
        if (signal) scoresRef.current.set(sym, signal);
      }
    }

    // Process open trades with whatever klines we have
    const { trades: afterCheck, closed } = processOpenTrades(tradesRef.current, tickersArr, klinesRef.current);
    closed.forEach(({ trade }) => announceClose(trade));
    if (afterCheck !== tradesRef.current) saveTradesRef(afterCheck);

    // Emit first render
    const qualified = [...scoresRef.current.values()].filter((d) => d.score >= minScore);
    const longs = qualified.filter((d) => d.dir === 'long').sort((a, b) => b.score - a.score);
    const shorts = qualified.filter((d) => d.dir === 'short').sort((a, b) => b.score - a.score);
    setSignals({ long: longs, short: shorts });
    setEliteCount(qualified.filter((d) => d.tier === 'GOD' || d.tier === 'ELITE').length);
    setSqueezeCount(qualified.filter((d) => d.signals.some((s) => s.t === 'sig-SQUEEZE')).length);
    setLastUpdateAt(Date.now());

    // Auto-track qualified signals on first paint (later rescores will re-check)
    const autoMode = controlsRef.current.autoTrack;
    const autoPool: Signal[] =
      autoMode === 'off' ? []
      : autoMode === 'god' ? qualified.filter((d) => d.tier === 'GOD')
      : qualified.filter((d) => d.tier === 'GOD' || d.tier === 'ELITE');
    let nextTrades = tradesRef.current;
    for (const d of autoPool) {
      const t = tradeFromSignal(nextTrades, d, true);
      if (t) {
        nextTrades = [...nextTrades, t];
        pushToast(`Auto-track · ${d.sym.replace('USDT', '')} [${d.tier}]`, 'ok');
      }
    }
    if (nextTrades !== tradesRef.current) saveTradesRef(nextTrades);

    saveCTX();
    autoFetchAdviceForHighScore(qualified);

    setProgress(100);
    setProgressText('');
    return candidates;
  }, [announceClose, autoFetchAdviceForHighScore, computeCandidates, pushToast, saveCTX, saveTradesRef]);

  // ── start / stop ───────────────────────────────────────
  const start = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);

    try {
      const candidates = await initialLoad();

      const stream = new BinanceStream({
        onStatus: (s: WSStatus) => {
          if (!runningRef.current) return;
          if (s === 'open') { setLive('on'); setLiveText('Live'); }
          else if (s === 'connecting') { setLive('scan'); setLiveText('Connecting'); }
          else if (s === 'closed') { setLive('err'); setLiveText('Reconnecting'); }
          else if (s === 'error') { setLive('err'); setLiveText('Stream error'); }
        },
        onMiniTicker: (m) => {
          tickersRef.current[m.s] = miniTickerToBinanceTicker(m);
          dirtyRef.current.add(m.s);
          scheduleRescore();
        },
        onMarkPrice: (m) => {
          fundingRef.current[m.s] = parseFloat(m.r) * 100;
          dirtyRef.current.add(m.s);
          scheduleRescore();
        },
        onKline: (msg) => {
          const merged = mergeKline(klinesRef.current[msg.s], msg.k);
          klinesRef.current[msg.s] = merged;
          dirtyRef.current.add(msg.s);
          scheduleRescore();
          // Fast trade-outcome check on kline updates
          checkTradeForSymbol(msg.s);
        },
      });
      streamRef.current = stream;
      stream.start(candidates);

      // OI poll — interval from the Cadence control (default 45s)
      const scheduleOI = () => {
        const interval = Math.max(20, controlsRef.current.interval || 45) * 1000;
        oiTimerRef.current = setInterval(pollOI, interval);
      };
      scheduleOI();

      // Periodic candidate refresh (every 5 min)
      candidateTimerRef.current = setInterval(() => {
        if (runningRef.current) refreshCandidateSubs();
      }, CANDIDATE_REFRESH_MS);
    } catch (err) {
      runningRef.current = false;
      setRunning(false);
      setLive('err');
      setLiveText('Error');
      pushToast(err instanceof Error ? err.message : 'Initial load failed', 'er');
      // eslint-disable-next-line no-console
      console.error(err);
    }
  }, [checkTradeForSymbol, initialLoad, pollOI, pushToast, refreshCandidateSubs, scheduleRescore]);

  const stop = useCallback(() => {
    runningRef.current = false;
    setRunning(false);
    if (streamRef.current) {
      streamRef.current.stop();
      streamRef.current = null;
    }
    if (oiTimerRef.current) { clearInterval(oiTimerRef.current); oiTimerRef.current = null; }
    if (candidateTimerRef.current) { clearInterval(candidateTimerRef.current); candidateTimerRef.current = null; }
    if (rescoreTimerRef.current) { clearTimeout(rescoreTimerRef.current); rescoreTimerRef.current = null; }
    setLive('off');
    setLiveText('Standby');
    setProgressText('');
    setProgress(0);
  }, []);

  // ── trade actions ──────────────────────────────────────
  const openTradeManual = useCallback((d: Signal): Trade | null => {
    const t = tradeFromSignal(tradesRef.current, d, false);
    if (t) saveTradesRef([...tradesRef.current, t]);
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

  // Unmount cleanup
  useEffect(() => () => {
    if (streamRef.current) streamRef.current.stop();
    if (oiTimerRef.current) clearInterval(oiTimerRef.current);
    if (candidateTimerRef.current) clearInterval(candidateTimerRef.current);
    if (rescoreTimerRef.current) clearTimeout(rescoreTimerRef.current);
  }, []);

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
