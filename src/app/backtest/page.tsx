'use client';

// Backtest — replay a chosen number of days of historical 15m klines with
// the current strategy knobs and see what win rate / R the system would
// have produced. Output mirrors the Edge Report.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppNav } from '@/components/AppNav';
import { useTheme } from '@/hooks/useTheme';
import { getSymbols, getTickers24h } from '@/lib/api';
import { runBacktest, type BacktestOptions, type BacktestProgress } from '@/lib/backtest';
import { engineEdge, tierEdge, tradeStats } from '@/lib/trades';
import { ENGINE_LABELS } from '@/lib/scoring';
import type { Tier, Trade } from '@/lib/types';

const DEFAULT_OPTS: BacktestOptions = {
  symbols: [],
  lookbackDays: 3,
  minScore: 60,
  tier: 'any',
  stopPct: 1,
  targetR: 10,
  trailingPct: 1,
  expireMin: 60,
  retrackMin: 30,
  useMtfFilter: true,
};

export default function BacktestPage() {
  const { theme, toggle: toggleTheme } = useTheme();
  const [opts, setOpts] = useState<BacktestOptions>(DEFAULT_OPTS);
  const [topN, setTopN] = useState(30);
  const [universe, setUniverse] = useState<string[]>([]);
  const [universeReady, setUniverseReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BacktestProgress | null>(null);
  const [result, setResult] = useState<{ trades: Trade[]; barsProcessed: number; symbolsProcessed: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const set = <K extends keyof BacktestOptions>(key: K, value: BacktestOptions[K]) =>
    setOpts((prev) => ({ ...prev, [key]: value }));

  // Fetch the top-N symbols by 24h volume as the universe.
  const loadUniverse = useCallback(async () => {
    setErr(null);
    setUniverseReady(false);
    try {
      const [syms, tickers] = await Promise.all([getSymbols(), getTickers24h()]);
      const ranked = syms
        .map((s) => ({ s, v: parseFloat(tickers[s]?.quoteVolume ?? '0') }))
        .sort((a, b) => b.v - a.v)
        .slice(0, topN)
        .map((r) => r.s);
      setUniverse(ranked);
      setUniverseReady(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load symbol universe');
    }
  }, [topN]);

  useEffect(() => {
    void loadUniverse();
  }, [loadUniverse]);

  const runNow = useCallback(async () => {
    if (running || !universe.length) return;
    setRunning(true);
    setResult(null);
    setErr(null);
    try {
      const r = await runBacktest(
        { ...opts, symbols: universe },
        (p) => setProgress(p),
      );
      setResult(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Backtest failed');
    } finally {
      setRunning(false);
      setProgress(null);
    }
  }, [opts, universe, running]);

  const overall = useMemo(() => (result ? tradeStats(result.trades) : null), [result]);
  const engines = useMemo(() => (result ? engineEdge(result.trades) : []), [result]);
  const tiers = useMemo(() => (result ? tierEdge(result.trades) : []), [result]);

  return (
    <div className="app">
      <AppNav />

      <div className="stats-wrap">
        <div className="stats-head">
          <div>
            <h1 className="stats-title">Backtest</h1>
            <div className="stats-sub">
              Replay the last N days of 15m klines through the current strategy.
              TA-only (historical funding/OI unavailable).
            </div>
          </div>
          <button className="icon-btn" onClick={toggleTheme} title="Toggle theme" aria-label="Toggle theme">
            {theme === 'light' ? '☀' : '☾'}
          </button>
        </div>

        <section className="stats-section">
          <h2 className="stats-h2">Config</h2>
          <div className="settings-grid">
            <Field label="Top N symbols" title="Universe = top N by 24h quote volume.">
              <input type="number" min={5} max={100} step={5} value={topN}
                onChange={(e) => setTopN(parseInt(e.target.value) || 30)}
                onBlur={() => { void loadUniverse(); }} />
            </Field>
            <Field label="Lookback days">
              <input type="number" min={1} max={7} step={1} value={opts.lookbackDays}
                onChange={(e) => set('lookbackDays', Math.min(7, Math.max(1, parseInt(e.target.value) || 3)))} />
            </Field>
            <Field label="Min score">
              <input type="number" min={30} max={95} step={1} value={opts.minScore}
                onChange={(e) => set('minScore', parseInt(e.target.value) || 60)} />
            </Field>
            <Field label="Tier">
              <select value={opts.tier} onChange={(e) => set('tier', e.target.value as Tier | 'any')}>
                <option value="any">Any</option>
                <option value="GOOD">GOOD</option>
                <option value="ELITE">ELITE</option>
                <option value="GOD">GOD</option>
              </select>
            </Field>
            <Field label="Stop %">
              <input type="number" min={0.25} max={5} step={0.1} value={opts.stopPct}
                onChange={(e) => set('stopPct', parseFloat(e.target.value) || 1)} />
            </Field>
            <Field label="Target R">
              <input type="number" min={0.5} max={20} step={0.5} value={opts.targetR}
                onChange={(e) => set('targetR', parseFloat(e.target.value) || 10)} />
            </Field>
            <Field label="Trail %">
              <input type="number" min={0} max={5} step={0.1} value={opts.trailingPct}
                onChange={(e) => set('trailingPct', parseFloat(e.target.value) || 0)} />
            </Field>
            <Field label="Expire min">
              <input type="number" min={15} max={1440} step={15} value={opts.expireMin}
                onChange={(e) => set('expireMin', parseInt(e.target.value) || 60)} />
            </Field>
            <Field label="Retrack min">
              <input type="number" min={0} max={720} step={15} value={opts.retrackMin}
                onChange={(e) => set('retrackMin', parseInt(e.target.value) || 30)} />
            </Field>
            <Field label="MTF filter">
              <select value={opts.useMtfFilter ? 'on' : 'off'}
                onChange={(e) => set('useMtfFilter', e.target.value === 'on')}>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </Field>
          </div>

          <div style={{ marginTop: 14, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary"
              onClick={runNow}
              disabled={running || !universeReady || !universe.length}
            >
              {running ? '▶ Running…' : '▶ Run backtest'}
            </button>
            {!universeReady && <span className="stats-note" style={{ border: 0, background: 'transparent', padding: 0 }}>Loading symbol universe…</span>}
            {universeReady && !running && <span style={{ fontSize: 12, color: 'var(--muted)' }}>{universe.length} symbols ready</span>}
            {progress && running && (
              <span style={{ fontSize: 12, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
                {progress.stage === 'fetching' ? `Fetching klines… ${progress.symbolsDone ?? 0}/${progress.symbolsTotal ?? 0}`
                  : progress.stage === 'scoring' ? `Replaying… ${progress.symbolsDone ?? 0}/${progress.symbolsTotal ?? 0}`
                    : 'Done'}
              </span>
            )}
            {err && <span className="stats-note" style={{ border: 0, background: 'transparent', padding: 0, color: 'var(--short)' }}>⚠ {err}</span>}
          </div>
        </section>

        {result && overall && (
          <>
            <section className="stats-section">
              <h2 className="stats-h2">Result <span className="stats-h2-sub">(virtual trades, last {opts.lookbackDays}d)</span></h2>
              <div className="stats-grid">
                <Stat label="Opened" value={String(result.trades.length)} />
                <Stat label="Wins" value={String(overall.wins)} tone="long" />
                <Stat label="Losses" value={String(overall.losses)} tone="short" />
                <Stat label="Win rate" value={overall.closed > 0 ? `${overall.winRate.toFixed(1)}%` : '—'}
                  tone={overall.winRate >= 50 ? 'long' : 'short'} />
                <Stat label="Total R" value={overall.closed > 0 ? `${overall.totalR >= 0 ? '+' : ''}${overall.totalR.toFixed(2)}` : '—'}
                  tone={overall.totalR >= 0 ? 'long' : 'short'} />
                <Stat label="EV / decided" value={overall.closed > 0 ? `${(overall.totalR / overall.closed).toFixed(2)}R` : '—'} />
                <Stat label="Bars walked" value={String(result.barsProcessed)} />
                <Stat label="Symbols" value={String(result.symbolsProcessed)} />
              </div>
              <div className="stats-note">
                TA-only: funding + OI engines score 0 (historical data unavailable). Live edge typically exceeds backtest edge.
              </div>
            </section>

            <section className="stats-section">
              <h2 className="stats-h2">By tier</h2>
              <div className="stats-table">
                <div className="stats-th">
                  <span>Tier</span><span>Closed</span><span>Wins</span><span>Losses</span><span>Win %</span><span>Avg R</span>
                </div>
                {tiers.map((row) => (
                  <div key={row.tier} className="stats-tr">
                    <span className={`tier-${row.tier}`}>{row.tier}</span>
                    <span>{row.fires}</span>
                    <span className="long">{row.wins}</span>
                    <span className="short">{row.losses}</span>
                    <span className={row.winRate >= 50 ? 'long' : row.fires > 0 ? 'short' : ''}>
                      {row.wins + row.losses > 0 ? `${row.winRate.toFixed(0)}%` : '—'}
                    </span>
                    <span className={row.avgR >= 0 ? 'long' : 'short'}>
                      {row.fires > 0 ? `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}` : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {engines.length > 0 && (
              <section className="stats-section">
                <h2 className="stats-h2">By engine</h2>
                <div className="stats-table">
                  <div className="stats-th stats-th-engine">
                    <span>Engine</span><span>Fired</span><span>Wins</span><span>Losses</span><span>Expired</span><span>Win %</span><span>Avg R</span>
                  </div>
                  {engines.map((row) => {
                    const label = ENGINE_LABELS[row.engine] ?? row.engine;
                    const decided = row.wins + row.losses;
                    return (
                      <div key={row.engine} className="stats-tr stats-tr-engine">
                        <span className="stats-engine-name">{label}</span>
                        <span>{row.fires}</span>
                        <span className="long">{row.wins}</span>
                        <span className="short">{row.losses}</span>
                        <span className="dim">{row.expiries}</span>
                        <span className={decided > 0 && row.winRate >= 50 ? 'long' : decided > 0 ? 'short' : ''}>
                          {decided > 0 ? `${row.winRate.toFixed(0)}%` : '—'}
                        </span>
                        <span className={row.avgR >= 0 ? 'long' : 'short'}>
                          {row.fires > 0 ? `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}` : '—'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Field({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <label className="settings-field" title={title}>
      <span className="settings-field-lbl">{label}</span>
      {children}
    </label>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'long' | 'short' | 'acc' }) {
  return (
    <div className="stats-cell">
      <div className="stats-cell-lbl">{label}</div>
      <div className={`stats-cell-val${tone ? ' ' + tone : ''}`}>{value}</div>
    </div>
  );
}
