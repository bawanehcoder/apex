'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Controls } from '@/components/Controls';
import { Masthead } from '@/components/Masthead';
import { SignalColumn } from '@/components/SignalColumn';
import { SignalModal } from '@/components/SignalModal';
import { TradesSidebar } from '@/components/TradesSidebar';
import { useScanner } from '@/hooks/useScanner';
import { useTheme } from '@/hooks/useTheme';
import { ensureNotifPermission, primeAudio } from '@/lib/notifications';
import { KEYS, loadJSON, loadString, saveJSON, saveString } from '@/lib/storage';
import type { AutoTrackTier, FilterKind, ScannerControls, Signal } from '@/lib/types';

const DEFAULT_CONTROLS: ScannerControls = {
  interval: 45,
  minScore: 52,
  maxRes: 12,
  minVolM: 1,
  search: '',
  sort: 'score',
  autoTrack: 'elite',
};

export default function Page() {
  const { theme, toggle: toggleTheme } = useTheme();

  const [controls, setControls] = useState<ScannerControls>(DEFAULT_CONTROLS);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [watch, setWatch] = useState<Set<string>>(new Set());
  const [modalSym, setModalSym] = useState<string | null>(null);
  const [tradesOpen, setTradesOpen] = useState(false);
  const [notifEnabled, setNotifEnabled] = useState(false);

  // Hydrate watchlist + notif pref + auto-track pref from localStorage (client-only)
  useEffect(() => {
    setWatch(new Set(loadJSON<string[]>(KEYS.WATCH, [])));
    setNotifEnabled(loadString(KEYS.NOTIF, '0') === '1');
    const saved = loadString(KEYS.AUTO_TRACK, '');
    if (saved === 'off' || saved === 'god' || saved === 'elite') {
      setControls((prev) => ({ ...prev, autoTrack: saved as AutoTrackTier }));
    }
  }, []);

  // Persist auto-track whenever it changes
  useEffect(() => {
    saveString(KEYS.AUTO_TRACK, controls.autoTrack);
  }, [controls.autoTrack]);

  const watchSaveRef = useCallback((next: Set<string>) => {
    setWatch(next);
    saveJSON(KEYS.WATCH, [...next]);
  }, []);

  const toggleWatch = useCallback((sym: string) => {
    const next = new Set(watch);
    if (next.has(sym)) next.delete(sym); else next.add(sym);
    watchSaveRef(next);
  }, [watch, watchSaveRef]);

  const scanner = useScanner(controls, watch);

  const {
    running, live, liveText, progress, progressText,
    signals, scannedCount, eliteCount, squeezeCount, trades, toasts, lastUpdateAt,
    advice, start, stop, pushToast, openTradeManual, cancelTrade, clearClosedTrades, requestAdvice,
  } = scanner;

  // Apply filter + search + sort when rendering
  const filtered = useMemo(() => {
    const q = controls.search.trim().toUpperCase();
    const applyQ = (list: Signal[]) => (q ? list.filter((d) => d.sym.includes(q)) : list);
    const sortList = (list: Signal[]): Signal[] => {
      const arr = [...list];
      switch (controls.sort) {
        case 'change': return arr.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
        case 'vol':    return arr.sort((a, b) => b.vol24 - a.vol24);
        case 'fr':     return arr.sort((a, b) => Math.abs(b.fr) - Math.abs(a.fr));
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

  const showLong = filter !== 'short';
  const showShort = filter !== 'long';
  const gridStyle: React.CSSProperties =
    filter === 'long' ? { gridTemplateColumns: '1fr' } :
    filter === 'short' ? { gridTemplateColumns: '1fr' } :
    {};

  // Actions
  const handleStart = useCallback(() => {
    primeAudio();
    start();
  }, [start]);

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
      pushToast(`Tracking ${d.sym.replace('USDT', '')}`, 'ok');
      // keep modal open — the "Tracked" badge will re-render on next paint
    }
  }, [openTradeManual, pushToast]);

  // Keyboard shortcuts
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

  return (
    <div className="app">
      <Masthead
        scanned={scannedCount}
        longCount={signals.long.length}
        shortCount={signals.short.length}
        eliteCount={eliteCount}
        squeezeCount={squeezeCount}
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
      />

      <div className="info-bar">
        <div className="info-note">
          <b>مستثنى:</b> BTC · ETH · BNB · SOL · XRP — البيانات من Binance Futures · TA = 15m klines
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
        />
      </div>

      {activeSignal && (
        <SignalModal
          signal={activeSignal}
          theme={theme}
          watched={watch.has(activeSignal.sym)}
          openTrade={trades.find((t) => t.sym === activeSignal.sym && t.status === 'open') ?? null}
          advice={advice[activeSignal.sym]}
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
    </div>
  );
}
