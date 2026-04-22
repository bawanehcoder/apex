'use client';

// Compact top toolbar. Only the high-frequency controls live inline —
// Start/Stop, Search, Filter tabs, and a Settings gear that opens the
// full settings modal.

import type { FilterKind, ScannerControls } from '@/lib/types';

interface Props {
  running: boolean;
  controls: ScannerControls;
  setControls: (updater: (prev: ScannerControls) => ScannerControls) => void;
  filter: FilterKind;
  setFilter: (f: FilterKind) => void;
  onStart: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
  /** Long-only mode: hides the Short filter tab (used by the Alpha page). */
  longOnly?: boolean;
}

export function Controls({
  running, controls, setControls, filter, setFilter, onStart, onStop, onOpenSettings, longOnly,
}: Props) {
  const set = <K extends keyof ScannerControls>(key: K, value: ScannerControls[K]) =>
    setControls((prev) => ({ ...prev, [key]: value }));

  const filterClass = (f: FilterKind): string => {
    if (f !== filter) return 'ftab';
    if (f === 'all') return 'ftab a';
    if (f === 'long') return 'ftab l';
    if (f === 'short') return 'ftab s';
    return 'ftab w';
  };

  return (
    <div className="controls">
      {!running ? (
        <button className="btn btn-primary" onClick={onStart}>▶ Start scan</button>
      ) : (
        <button className="btn btn-danger" onClick={onStop}>■ Stop</button>
      )}

      <div className="ctrl-group ctrl-search">
        <span className="ctrl-group-lbl">Search</span>
        <input
          type="text"
          placeholder="BTC, ETH…"
          value={controls.search}
          onChange={(e) => set('search', e.target.value)}
        />
      </div>

      <div className="filter-tabs">
        <button className={filterClass('all')} onClick={() => setFilter('all')}>All</button>
        <button className={filterClass('long')} onClick={() => setFilter('long')}>Long</button>
        {!longOnly && (
          <button className={filterClass('short')} onClick={() => setFilter('short')}>Short</button>
        )}
        <button className={filterClass('watch')} onClick={() => setFilter('watch')}>★ Watch</button>
      </div>

      <button
        className="btn btn-ghost settings-btn"
        onClick={onOpenSettings}
        title="Settings"
        aria-label="Open settings"
      >
        <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
        <span>Settings</span>
      </button>
    </div>
  );
}
