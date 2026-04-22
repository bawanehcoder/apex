'use client';

// Settings popup — all non-toolbar controls live here so the top bar can
// stay short (Start/Stop · Search · Filter tabs · Settings gear).
//
// Groups the ~14 controls into three logical sections:
//   1. Scanner — data refresh / filtering / sorting
//   2. Auto-tracking — who gets tracked, how many, cooldowns
//   3. Trade levels — stop / target / expiry
//
// Each page (Futures / Alpha) passes flags for the fields that only exist
// on its surface (showMacroFilter / showLiquidityFloor).

import { useEffect } from 'react';
import type { AutoTrackTier, ScannerControls, SortKind } from '@/lib/types';

interface Props {
  open: boolean;
  controls: ScannerControls;
  setControls: (updater: (prev: ScannerControls) => ScannerControls) => void;
  onClose: () => void;
  /** Label + tooltip for the interval input — "OI Refresh" on futures, "Poll" on alpha. */
  intervalLabel?: string;
  intervalTitle?: string;
  /** Hide the Funding Rate sort option (Alpha has no FR). */
  hideFundingSort?: boolean;
  /** Show Alpha-only min-liquidity input. */
  showLiquidityFloor?: boolean;
  /** Show Futures-only macro-trend toggle. */
  showMacroFilter?: boolean;
  /** Show Alpha-only strategy selector. */
  showAlphaStrategy?: boolean;
}

export function SettingsModal({
  open, controls, setControls, onClose,
  intervalLabel, intervalTitle, hideFundingSort, showLiquidityFloor, showMacroFilter,
  showAlphaStrategy,
}: Props) {
  const set = <K extends keyof ScannerControls>(key: K, value: ScannerControls[K]) =>
    setControls((prev) => ({ ...prev, [key]: value }));

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="overlay settings-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label="Scanner settings">
        <div className="settings-head">
          <div className="settings-title">Scanner Settings</div>
          <button className="modal-x" onClick={onClose} aria-label="Close settings">×</button>
        </div>

        <div className="settings-body">
          {/* ── Scanner ─────────────────────────────────── */}
          <section className="settings-section">
            <h3 className="settings-h3">Scanner</h3>
            <div className="settings-grid">
              {showAlphaStrategy && (
                <Field
                  label="Strategy"
                  title="Confluence = 10-engine score on 15m TA. Fast trend = 5m EMA-20/50 trend as a hard filter with 1m direction must match."
                >
                  <select
                    value={controls.alphaStrategy}
                    onChange={(e) => set('alphaStrategy', e.target.value as 'confluence' | 'fast_trend')}
                  >
                    <option value="confluence">Confluence (10-engine · 15m)</option>
                    <option value="fast_trend">Fast trend (1m + 5m)</option>
                  </select>
                </Field>
              )}
              <Field
                label={intervalLabel ?? 'OI Refresh (s)'}
                title={intervalTitle ?? 'Poll interval for the non-streaming endpoint.'}
              >
                <input
                  type="number" min={20} max={300}
                  value={controls.interval}
                  onChange={(e) => set('interval', parseInt(e.target.value) || 45)}
                />
              </Field>
              <Field label="Min Score" title="Hide signals scoring below this threshold.">
                <input
                  type="number" min={30} max={90}
                  value={controls.minScore}
                  onChange={(e) => set('minScore', parseInt(e.target.value) || 52)}
                />
              </Field>
              <Field label="Results" title="Max cards shown per column.">
                <select value={controls.maxRes} onChange={(e) => set('maxRes', parseInt(e.target.value))}>
                  <option value={8}>8</option>
                  <option value={12}>12</option>
                  <option value={20}>20</option>
                  <option value={30}>30</option>
                </select>
              </Field>
              <Field label="Min Vol $M" title="Drop symbols below this 24h volume.">
                <input
                  type="number" min={0.1} max={100} step={0.5}
                  value={controls.minVolM}
                  onChange={(e) => set('minVolM', parseFloat(e.target.value) || 1)}
                />
              </Field>
              <Field label="Sort" title="Order within each column.">
                <select value={controls.sort} onChange={(e) => set('sort', e.target.value as SortKind)}>
                  <option value="score">Score</option>
                  <option value="change">Change %</option>
                  <option value="vol">Volume</option>
                  {!hideFundingSort && <option value="fr">Funding</option>}
                </select>
              </Field>
              {showLiquidityFloor && (
                <Field label="Min Liq $K" title="Hard liquidity floor (USD thousands). Alpha signals below this are dropped.">
                  <input
                    type="number" min={0} max={10000} step={50}
                    value={controls.minLiquidityK}
                    onChange={(e) => set('minLiquidityK', parseInt(e.target.value) || 0)}
                  />
                </Field>
              )}
            </div>
          </section>

          {/* ── Auto-tracking ───────────────────────────── */}
          <section className="settings-section">
            <h3 className="settings-h3">Auto-tracking</h3>
            <div className="settings-grid">
              <Field label="Auto-track" title="Auto-open a tracked trade when a signal reaches this tier.">
                <select
                  value={controls.autoTrack}
                  onChange={(e) => set('autoTrack', e.target.value as AutoTrackTier)}
                >
                  <option value="off">Off</option>
                  <option value="god">GOD only</option>
                  <option value="elite">ELITE+</option>
                </select>
              </Field>
              <Field label="Max open" title="Auto-track stops opening new trades at this cap. Manual Track still works.">
                <input
                  type="number" min={1} max={50} step={1}
                  value={controls.maxOpen}
                  onChange={(e) => set('maxOpen', parseInt(e.target.value) || 5)}
                />
              </Field>
              <Field label="Retrack min" title="Minutes a symbol is locked from auto-track after any trade on it. Manual Track ignores this.">
                <input
                  type="number" min={0} max={1440} step={1}
                  value={controls.retrackMin}
                  onChange={(e) => set('retrackMin', parseInt(e.target.value) || 0)}
                />
              </Field>
              {showMacroFilter && (
                <Field label="Macro filter" title="Require BTC 1h EMA-50 alignment to auto-track alts.">
                  <select
                    value={controls.useMacroFilter ? 'on' : 'off'}
                    onChange={(e) => set('useMacroFilter', e.target.value === 'on')}
                  >
                    <option value="on">On (BTC 1h)</option>
                    <option value="off">Off</option>
                  </select>
                </Field>
              )}
            </div>
          </section>

          {/* ── Trade levels ────────────────────────────── */}
          <section className="settings-section">
            <h3 className="settings-h3">Trade levels</h3>
            <div className="settings-grid">
              <Field label="Stop %" title="Stop-loss distance as a percentage of entry price (1 = 1% below entry for longs).">
                <input
                  type="number" min={0.1} max={20} step={0.1}
                  value={controls.stopPct}
                  onChange={(e) => set('stopPct', parseFloat(e.target.value) || 1)}
                />
              </Field>
              <Field label="Target R" title="Target distance as an R-multiple of the stop. e.g. Stop 1% + Target 10R = 10% target.">
                <input
                  type="number" min={0.5} max={50} step={0.5}
                  value={controls.targetR}
                  onChange={(e) => set('targetR', parseFloat(e.target.value) || 10)}
                />
              </Field>
              <Field label="Trail %" title="Trailing-stop band as a % of entry. Once price moves favourably, the stop ratchets up to (highWater − this %). Never loosens. Set 0 to disable.">
                <input
                  type="number" min={0} max={20} step={0.1}
                  value={controls.trailingPct}
                  onChange={(e) => set('trailingPct', parseFloat(e.target.value) || 0)}
                />
              </Field>
              <Field label="Expire min" title="Auto-close an open trade after this many minutes if neither target nor stop has hit.">
                <input
                  type="number" min={1} max={1440} step={1}
                  value={controls.expireMin}
                  onChange={(e) => set('expireMin', parseInt(e.target.value) || 60)}
                />
              </Field>
            </div>
          </section>
        </div>

        <div className="settings-foot">
          <button className="btn btn-primary settings-done" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

function Field({
  label, title, children,
}: {
  label: string;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="settings-field" title={title}>
      <span className="settings-field-lbl">{label}</span>
      {children}
    </label>
  );
}
