'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppNav } from '@/components/AppNav';
import { Controls } from '@/components/Controls';
import { Masthead } from '@/components/Masthead';
import { SettingsModal } from '@/components/SettingsModal';
import { ShortcutsOverlay } from '@/components/ShortcutsOverlay';
import { SignalColumn } from '@/components/SignalColumn';
import { SignalModal } from '@/components/SignalModal';
import { TradePostMortem } from '@/components/TradePostMortem';
import { TradesSidebar } from '@/components/TradesSidebar';
import { useShortcuts } from '@/hooks/useShortcuts';
import { useAlphaScanner } from '@/hooks/useAlphaScanner';
import { useTheme } from '@/hooks/useTheme';
import { ensureNotifPermission, primeAudio } from '@/lib/notifications';
import { KEYS, loadJSON, loadString, saveJSON, saveString } from '@/lib/storage';
import type { AutoTrackTier, FilterKind, ScannerControls, Signal, Trade } from '@/lib/types';

const DEFAULT_CONTROLS: ScannerControls = {
  interval: 45,
  minScore: 52,
  maxRes: 12,
  minVolM: 0.2, // Alpha volumes skew smaller than futures
  search: '',
  sort: 'score',
  autoTrack: 'elite',
  stopPct: 1,
  targetR: 10,
  trailingPct: 1,
  expireMin: 60,
  retrackMin: 30,
  maxOpen: 5,
  useMacroFilter: false, // futures-only
  minLiquidityK: 500,
  breakerR: -5,
  useMtfFilter: true,
  useCorrelationGate: true,
  correlationThreshold: 0.7,
  alphaStrategy: 'confluence',
};

export default function AlphaPage() {
  const { theme, toggle: toggleTheme } = useTheme();

  const [controls, setControls] = useState<ScannerControls>(DEFAULT_CONTROLS);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [watch, setWatch] = useState<Set<string>>(new Set());
  const [modalSym, setModalSym] = useState<string | null>(null);
  const [tradesOpen, setTradesOpen] = useState(false);
  const [notifEnabled, setNotifEnabled] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [postMortem, setPostMortem] = useState<Trade | null>(null);

  useEffect(() => {
    setWatch(new Set(loadJSON<string[]>(KEYS.ALPHA_WATCH, [])));
    setNotifEnabled(loadString(KEYS.NOTIF, '0') === '1');
    const saved = loadString(KEYS.ALPHA_AUTO_TRACK, '');
    const stopPct = parseFloat(loadString(KEYS.TRADE_STOP_PCT, '')) || null;
    const targetR = parseFloat(loadString(KEYS.TRADE_TARGET_R, '')) || null;
    const trailingPctRaw = loadString(KEYS.TRADE_TRAILING_PCT, '');
    const trailingPct = trailingPctRaw === '' ? null : parseFloat(trailingPctRaw);
    const expireMin = parseInt(loadString(KEYS.TRADE_EXPIRE_MIN, '')) || null;
    const retrackRaw = loadString(KEYS.TRADE_RETRACK_MIN, '');
    const retrackMin = retrackRaw === '' ? null : parseInt(retrackRaw);
    const maxOpenRaw = loadString(KEYS.TRADE_MAX_OPEN, '');
    const maxOpen = maxOpenRaw === '' ? null : parseInt(maxOpenRaw);
    const liqRaw = loadString(KEYS.ALPHA_MIN_LIQUIDITY_K, '');
    const minLiquidityK = liqRaw === '' ? null : parseInt(liqRaw);
    const intervalRaw = parseInt(loadString(KEYS.ALPHA_INTERVAL, ''));
    const interval = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : null;
    const savedStrategy = loadString(KEYS.ALPHA_STRATEGY, '');
    const alphaStrategy: 'confluence' | 'fast_trend' | null =
      savedStrategy === 'fast_trend' ? 'fast_trend'
      : savedStrategy === 'confluence' ? 'confluence'
      : null;
    setControls((prev) => ({
      ...prev,
      ...(saved === 'off' || saved === 'god' || saved === 'elite' ? { autoTrack: saved as AutoTrackTier } : {}),
      ...(stopPct ? { stopPct } : {}),
      ...(targetR ? { targetR } : {}),
      ...(trailingPct != null && !Number.isNaN(trailingPct) ? { trailingPct } : {}),
      ...(expireMin ? { expireMin } : {}),
      ...(retrackMin != null && !Number.isNaN(retrackMin) ? { retrackMin } : {}),
      ...(maxOpen != null && !Number.isNaN(maxOpen) ? { maxOpen } : {}),
      ...(minLiquidityK != null && !Number.isNaN(minLiquidityK) ? { minLiquidityK } : {}),
      ...(interval ? { interval } : {}),
      ...(alphaStrategy ? { alphaStrategy } : {}),
    }));
  }, []);

  useEffect(() => {
    saveString(KEYS.ALPHA_AUTO_TRACK, controls.autoTrack);
  }, [controls.autoTrack]);

  // Trade params persist globally across both scanners
  useEffect(() => { saveString(KEYS.TRADE_STOP_PCT, String(controls.stopPct)); }, [controls.stopPct]);
  useEffect(() => { saveString(KEYS.TRADE_TARGET_R, String(controls.targetR)); }, [controls.targetR]);
  useEffect(() => { saveString(KEYS.TRADE_TRAILING_PCT, String(controls.trailingPct)); }, [controls.trailingPct]);
  useEffect(() => { saveString(KEYS.TRADE_EXPIRE_MIN, String(controls.expireMin)); }, [controls.expireMin]);
  useEffect(() => { saveString(KEYS.TRADE_RETRACK_MIN, String(controls.retrackMin)); }, [controls.retrackMin]);
  useEffect(() => { saveString(KEYS.TRADE_MAX_OPEN, String(controls.maxOpen)); }, [controls.maxOpen]);
  useEffect(() => { saveString(KEYS.ALPHA_MIN_LIQUIDITY_K, String(controls.minLiquidityK)); }, [controls.minLiquidityK]);
  useEffect(() => { saveString(KEYS.ALPHA_INTERVAL, String(controls.interval)); }, [controls.interval]);
  useEffect(() => { saveString(KEYS.ALPHA_STRATEGY, controls.alphaStrategy); }, [controls.alphaStrategy]);

  const watchSaveRef = useCallback((next: Set<string>) => {
    setWatch(next);
    saveJSON(KEYS.ALPHA_WATCH, [...next]);
  }, []);

  const toggleWatch = useCallback((sym: string) => {
    const next = new Set(watch);
    if (next.has(sym)) next.delete(sym); else next.add(sym);
    watchSaveRef(next);
  }, [watch, watchSaveRef]);

  const scanner = useAlphaScanner(controls, watch);

  const {
    running, live, liveText, progress, progressText,
    signals, scannedCount, eliteCount, squeezeCount, trades, toasts, lastUpdateAt,
    advice, start, stop, pushToast, openTradeManual, cancelTrade, clearClosedTrades, requestAdvice,
  } = scanner;

  const filtered = useMemo(() => {
    const q = controls.search.trim().toUpperCase();
    const applyQ = (list: Signal[]) => {
      if (!q) return list;
      return list.filter((d) => {
        const name = (d.tokenName || d.sym).toUpperCase();
        return name.includes(q) || d.sym.includes(q);
      });
    };
    const sortList = (list: Signal[]): Signal[] => {
      const arr = [...list];
      switch (controls.sort) {
        case 'change': return arr.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
        case 'vol':    return arr.sort((a, b) => b.vol24 - a.vol24);
        case 'fr':     return arr.sort((a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0)); // Repurpose FR-sort → Liquidity-sort on Alpha
        case 'score':
        default:       return arr.sort((a, b) => b.score - a.score);
      }
    };
    const watchFilter = (list: Signal[]) =>
      filter === 'watch' ? list.filter((d) => watch.has(d.sym)) : list;

    const longs = sortList(applyQ(watchFilter(signals.long))).slice(0, controls.maxRes);
    const shorts = sortList(applyQ(watchFilter(signals.short))).slice(0, controls.maxRes);
    return { longs, shorts };
  }, [signals, controls.maxRes, controls.search, controls.sort, filter, watch]);

  // Alpha is spot-only — no shorts, ever. Single-column layout.
  const showLong = true;
  const showShort = false;
  const gridStyle: React.CSSProperties = { gridTemplateColumns: '1fr' };

  const handleStart = useCallback(() => {
    primeAudio();
    start();
  }, [start]);

  useShortcuts({
    toggleStartStop: () => { if (running) stop(); else handleStart(); },
    focusSearch: () => {
      const el = document.querySelector<HTMLInputElement>('.controls input[type="text"]');
      el?.focus();
      el?.select();
    },
    openTrades: () => setTradesOpen(true),
    showHelp: () => setHelpOpen(true),
  });

  const handleToggleNotif = useCallback(async () => {
    if (notifEnabled) {
      setNotifEnabled(false);
      saveString(KEYS.NOTIF, '0');
      pushToast('Notifications disabled', 'in');
      return;
    }
    const ok = await ensureNotifPermission();
    if (ok) {
      setNotifEnabled(true);
      saveString(KEYS.NOTIF, '1');
      pushToast('Notifications enabled', 'ok');
    } else {
      pushToast('Permission denied', 'er');
    }
  }, [notifEnabled, pushToast]);

  const handleOpenSignal = useCallback((sym: string) => {
    setModalSym(sym);
  }, []);
  const closeSignalModal = useCallback(() => setModalSym(null), []);

  const handleTrack = useCallback((d: Signal) => {
    const t = openTradeManual(d);
    if (t) {
      pushToast(`Tracking ${d.tokenName || d.sym}`, 'ok');
    }
  }, [openTradeManual, pushToast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalSym(null);
        setTradesOpen(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'j') {
        e.preventDefault();
        toggleTheme();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setTradesOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleTheme]);

  const activeSignal = useMemo(() => {
    if (!modalSym) return null;
    return [...signals.long, ...signals.short].find((s) => s.sym === modalSym) ?? null;
  }, [modalSym, signals]);

  const openTradesCount = useMemo(() => trades.filter((t) => t.status === 'open').length, [trades]);

  const lastScanCount = signals.long.length + signals.short.length;

  const symToName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of [...signals.long, ...signals.short]) {
      if (s.tokenName) m.set(s.sym, s.tokenName);
    }
    return m;
  }, [signals]);

  const labelOf = useCallback((sym: string): string => {
    return symToName.get(sym) ?? sym.replace('USDT', '');
  }, [symToName]);

  // Count of "fresh" listings (< 3 days old) for the 5th stat cell
  const freshCount = useMemo(
    () => [...signals.long, ...signals.short].filter(
      (d) => d.listingTime && (Date.now() - d.listingTime) < 3 * 24 * 60 * 60 * 1000
    ).length,
    [signals]
  );

  return (
    <div className="app alpha-app">
      <AppNav />
      <Masthead
        scanned={scannedCount}
        longCount={signals.long.length}
        shortCount={signals.short.length}
        eliteCount={eliteCount}
        squeezeCount={freshCount}
        live={live}
        liveText={liveText}
        lastUpdateAt={lastUpdateAt}
        lastScanCount={lastScanCount}
        openTradesCount={openTradesCount}
        notifEnabled={notifEnabled}
        theme={theme}
        onToggleTheme={toggleTheme}
        onToggleNotif={handleToggleNotif}
        onOpenTrades={() => setTradesOpen(true)}
        brandTag="Alpha Spot Scanner"
        brandMark="αH"
        fifthStatLabel="Fresh"
        hideShortStat
      />

      {progressText && (
        <div className="prog-wrap">
          <div className="prog-bar" style={{ width: `${progress}%` }} />
        </div>
      )}

      <Controls
        running={running}
        controls={controls}
        setControls={setControls}
        filter={filter}
        setFilter={setFilter}
        onStart={handleStart}
        onStop={stop}
        onOpenSettings={() => setSettingsOpen(true)}
        longOnly
      />

      <SettingsModal
        open={settingsOpen}
        controls={controls}
        setControls={setControls}
        onClose={() => setSettingsOpen(false)}
        intervalLabel="Poll (s)"
        intervalTitle="Token-list refresh interval. No WebSocket on Alpha yet — REST polling only."
        hideFundingSort
        showLiquidityFloor
        showAlphaStrategy
      />

      <div className="info-bar">
        <div className="info-note">
          <b>Binance Alpha</b> — recently discovered tokens with variable liquidity · data from Alpha Market-Data API · TA = 15m klines
        </div>
        <div className="scan-progress-text">{progressText}</div>
      </div>

      <div className={`layout${tradesOpen ? ' with-sidebar' : ''}`}>
        <div className="main" style={gridStyle}>
          {showLong && (
            <SignalColumn
              dir="long"
              signals={filtered.longs}
              count={filtered.longs.length}
              watch={watch}
              trades={trades}
              showWatchedSection={filter !== 'watch'}
              onOpen={handleOpenSignal}
              onToggleWatch={toggleWatch}
              onTrack={handleTrack}
              onOpenTrades={() => setTradesOpen(true)}
              advice={advice}
              onRequestAdvice={requestAdvice}
            />
          )}
          {showShort && (
            <SignalColumn
              dir="short"
              signals={filtered.shorts}
              count={filtered.shorts.length}
              watch={watch}
              trades={trades}
              showWatchedSection={filter !== 'watch'}
              onOpen={handleOpenSignal}
              onToggleWatch={toggleWatch}
              onTrack={handleTrack}
              onOpenTrades={() => setTradesOpen(true)}
              advice={advice}
              onRequestAdvice={requestAdvice}
            />
          )}
        </div>
        <TradesSidebar
          open={tradesOpen}
          trades={trades}
          signals={signals}
          onClose={() => setTradesOpen(false)}
          onCancel={cancelTrade}
          onClearClosed={clearClosedTrades}
          onOpenPostMortem={setPostMortem}
          collapsedKey={KEYS.ALPHA_SIDEBAR_COLLAPSED}
          sortKey={KEYS.ALPHA_TRADES_SORT}
          labelOf={labelOf}
          title="Alpha Trades"
        />
      </div>

      {activeSignal && (
        <SignalModal
          signal={activeSignal}
          theme={theme}
          watched={watch.has(activeSignal.sym)}
          openTrade={trades.find((t) => t.sym === activeSignal.sym && t.status === 'open') ?? null}
          advice={advice[activeSignal.sym]}
          stopPct={controls.stopPct}
          targetR={controls.targetR}
          trailingPct={controls.trailingPct}
          onClose={closeSignalModal}
          onToggleWatch={toggleWatch}
          onTrack={handleTrack}
          onOpenTrades={() => { closeSignalModal(); setTradesOpen(true); }}
          onRequestAdvice={requestAdvice}
        />
      )}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            <span>{t.msg}</span>
          </div>
        ))}
      </div>

      <ShortcutsOverlay open={helpOpen} onClose={() => setHelpOpen(false)} />
      <TradePostMortem trade={postMortem} onClose={() => setPostMortem(null)} />
    </div>
  );
}
