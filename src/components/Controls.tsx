'use client';

import type { AutoTrackTier, FilterKind, ScannerControls, SortKind } from '@/lib/types';

interface Props {
  running: boolean;
  controls: ScannerControls;
  setControls: (updater: (prev: ScannerControls) => ScannerControls) => void;
  filter: FilterKind;
  setFilter: (f: FilterKind) => void;
  onStart: () => void;
  onStop: () => void;
}

export function Controls({ running, controls, setControls, filter, setFilter, onStart, onStop }: Props) {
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
        <button className="btn btn-primary" onClick={onStart}>▶ ابدأ المسح</button>
      ) : (
        <button className="btn btn-danger" onClick={onStop}>■ إيقاف</button>
      )}

      <div className="ctrl-group" title="OI poll interval (the only non-streaming endpoint)">
        <span className="ctrl-group-lbl">OI Refresh</span>
        <input
          type="number"
          min={20} max={300}
          value={controls.interval}
          onChange={(e) => set('interval', parseInt(e.target.value) || 45)}
        />
      </div>
      <div className="ctrl-group">
        <span className="ctrl-group-lbl">Min Score</span>
        <input
          type="number"
          min={30} max={90}
          value={controls.minScore}
          onChange={(e) => set('minScore', parseInt(e.target.value) || 52)}
        />
      </div>
      <div className="ctrl-group">
        <span className="ctrl-group-lbl">Results</span>
        <select value={controls.maxRes} onChange={(e) => set('maxRes', parseInt(e.target.value))}>
          <option value={8}>8</option>
          <option value={12}>12</option>
          <option value={20}>20</option>
          <option value={30}>30</option>
        </select>
      </div>
      <div className="ctrl-group">
        <span className="ctrl-group-lbl">Min $M</span>
        <input
          type="number"
          min={0.1} max={100} step={0.5}
          value={controls.minVolM}
          onChange={(e) => set('minVolM', parseFloat(e.target.value) || 1)}
        />
      </div>
      <div className="ctrl-group">
        <span className="ctrl-group-lbl">Search</span>
        <input
          type="text"
          placeholder="BTC, ETH…"
          value={controls.search}
          onChange={(e) => set('search', e.target.value)}
        />
      </div>
      <div className="ctrl-group">
        <span className="ctrl-group-lbl">Sort</span>
        <select value={controls.sort} onChange={(e) => set('sort', e.target.value as SortKind)}>
          <option value="score">Score</option>
          <option value="change">Change %</option>
          <option value="vol">Volume</option>
          <option value="fr">Funding</option>
        </select>
      </div>
      <div className="ctrl-group" title="Automatically open a tracked trade when a signal crosses this tier">
        <span className="ctrl-group-lbl">Auto-track</span>
        <select
          value={controls.autoTrack}
          onChange={(e) => set('autoTrack', e.target.value as AutoTrackTier)}
        >
          <option value="off">Off</option>
          <option value="god">GOD only</option>
          <option value="elite">ELITE+</option>
        </select>
      </div>

      <div className="filter-tabs">
        <button className={filterClass('all')} onClick={() => setFilter('all')}>All</button>
        <button className={filterClass('long')} onClick={() => setFilter('long')}>Long</button>
        <button className={filterClass('short')} onClick={() => setFilter('short')}>Short</button>
        <button className={filterClass('watch')} onClick={() => setFilter('watch')}>★ Watch</button>
      </div>
    </div>
  );
}
