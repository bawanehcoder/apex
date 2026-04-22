'use client';

// Edge Report — reads both futures and alpha trade ledgers, computes
// per-engine / per-tier / per-source win rates. Pure-read; no scanner
// runs on this page.

import { useEffect, useMemo, useState } from 'react';
import { AppNav } from '@/components/AppNav';
import { useTheme } from '@/hooks/useTheme';
import { engineEdge, sourceEdge, symbolEdge, tierEdge, timeHeatmap, tradeStats } from '@/lib/trades';
import { ENGINE_LABELS } from '@/lib/scoring';
import { KEYS, loadJSON } from '@/lib/storage';
import { loadWeightMult, saveWeightMult, type EngineWeightMult } from '@/lib/weights';
import { exportTradesCsv, exportTradesJson, importTradesJson } from '@/lib/io';
import { isBreakerTripped, resetBreaker, dailyRealisedR } from '@/lib/breaker';
import type { EngineName, Trade } from '@/lib/types';

function useAllTrades(): Trade[] {
  const [trades, setTrades] = useState<Trade[]>([]);
  useEffect(() => {
    const fut = loadJSON<Trade[]>(KEYS.TRADES, []).map((t) => ({ ...t, source: t.source ?? ('futures' as const) }));
    const alp = loadJSON<Trade[]>(KEYS.ALPHA_TRADES, []).map((t) => ({ ...t, source: t.source ?? ('alpha' as const) }));
    setTrades([...fut, ...alp]);
  }, []);
  return trades;
}

export default function StatsPage() {
  const { theme, toggle: toggleTheme } = useTheme();
  const trades = useAllTrades();
  const [weightMult, setWeightMult] = useState<EngineWeightMult>({});
  const [breakerActive, setBreakerActive] = useState(false);
  const [importMsg, setImportMsg] = useState('');

  useEffect(() => {
    setWeightMult(loadWeightMult());
    setBreakerActive(isBreakerTripped());
  }, []);

  const overall = useMemo(() => tradeStats(trades), [trades]);
  const engines = useMemo(() => engineEdge(trades), [trades]);
  const tiers = useMemo(() => tierEdge(trades), [trades]);
  const futEdge = useMemo(() => sourceEdge(trades, 'futures'), [trades]);
  const alpEdge = useMemo(() => sourceEdge(trades, 'alpha'), [trades]);
  const symbols = useMemo(() => symbolEdge(trades).slice(0, 10), [trades]);
  const worstSymbols = useMemo(() => symbolEdge(trades).slice(-10).reverse(), [trades]);
  const heatCells = useMemo(() => timeHeatmap(trades), [trades]);
  const todayR = useMemo(() => dailyRealisedR(trades), [trades]);

  const updateWeight = (name: EngineName, v: number) => {
    const next = { ...weightMult, [name]: v };
    setWeightMult(next);
    saveWeightMult(next);
  };
  const resetWeights = () => { setWeightMult({}); saveWeightMult({}); };

  const closedTotal = trades.filter(
    (t) => t.status === 'target' || t.status === 'stop' || t.status === 'expired'
  ).length;
  const missingSnapshots = trades.filter((t) => !t.openEngines).length;

  return (
    <div className="app">
      <AppNav />

      <div className="stats-wrap">
        <div className="stats-head">
          <div>
            <h1 className="stats-title">Edge Report</h1>
            <div className="stats-sub">Per-engine / per-tier win rate from your paper-trade ledger</div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button className="settings-btn" onClick={exportTradesCsv} title="Download trades as CSV">⬇ CSV</button>
            <button className="settings-btn" onClick={exportTradesJson} title="Download trades as JSON">⬇ JSON</button>
            <label className="settings-btn" style={{ cursor: 'pointer' }} title="Import trades from a previously exported JSON">
              ⬆ Import
              <input
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const text = await f.text();
                    const r = importTradesJson(text);
                    setImportMsg(`Imported futures +${r.futures}, alpha +${r.alpha}${r.skipped ? `, skipped ${r.skipped}` : ''}. Reload to see.`);
                  } catch (err) {
                    setImportMsg(`Import failed: ${err instanceof Error ? err.message : 'unknown'}`);
                  } finally {
                    e.target.value = '';
                  }
                }}
              />
            </label>
            <button className="icon-btn" onClick={toggleTheme} title="Toggle theme" aria-label="Toggle theme">
              {theme === 'light' ? '☀' : '☾'}
            </button>
          </div>
        </div>
        {importMsg && <div className="stats-note">{importMsg}</div>}

        {/* Breaker + today's drawdown banner */}
        <div className="breaker-banner" data-tripped={breakerActive}>
          <span>
            <b>Today's R:</b> <span className={todayR >= 0 ? 'long' : 'short'}>{todayR >= 0 ? '+' : ''}{todayR.toFixed(2)}</span>
            {breakerActive && <span className="short" style={{ marginInlineStart: 10 }}>⛔ BREAKER TRIPPED — auto-track disabled for today</span>}
          </span>
          {breakerActive && (
            <button className="settings-btn" onClick={() => { resetBreaker(); setBreakerActive(false); }}>Reset breaker</button>
          )}
        </div>

        {trades.length === 0 ? (
          <div className="stats-empty">
            <div className="stats-empty-icon">∑</div>
            No trades logged yet. Open the Futures or Alpha scanner and let it auto-track, then come back here.
          </div>
        ) : (
          <>
            <section className="stats-section">
              <h2 className="stats-h2">Overall</h2>
              <div className="stats-grid">
                <Stat label="Trades logged" value={String(trades.length)} />
                <Stat label="Open" value={String(overall.open)} tone="acc" />
                <Stat label="Closed" value={String(closedTotal)} />
                <Stat label="Wins" value={String(overall.wins)} tone="long" />
                <Stat label="Losses" value={String(overall.losses)} tone="short" />
                <Stat
                  label="Win rate"
                  value={overall.closed > 0 ? `${overall.winRate.toFixed(1)}%` : '—'}
                  tone={overall.winRate >= 50 ? 'long' : 'short'}
                />
                <Stat
                  label="Total R"
                  value={overall.closed > 0 ? `${overall.totalR >= 0 ? '+' : ''}${overall.totalR.toFixed(2)}` : '—'}
                  tone={overall.totalR >= 0 ? 'long' : 'short'}
                />
                <Stat
                  label="Expected value / trade"
                  value={overall.closed > 0 ? `${(overall.totalR / (overall.wins + overall.losses)).toFixed(2)}R` : '—'}
                />
              </div>
              {missingSnapshots > 0 && (
                <div className="stats-note">
                  {missingSnapshots} older trade(s) don't have per-engine snapshots — they count toward overall stats but not per-engine rows below.
                </div>
              )}
            </section>

            <section className="stats-section">
              <h2 className="stats-h2">By source</h2>
              <div className="stats-grid stats-grid-2">
                <SourceBlock label="Futures" edge={futEdge} />
                <SourceBlock label="Alpha Spot" edge={alpEdge} />
              </div>
            </section>

            <section className="stats-section">
              <h2 className="stats-h2">By tier</h2>
              <div className="stats-table">
                <div className="stats-th">
                  <span>Tier</span>
                  <span>Closed</span>
                  <span>Wins</span>
                  <span>Losses</span>
                  <span>Win %</span>
                  <span>Avg R</span>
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

            <section className="stats-section">
              <h2 className="stats-h2">
                By engine <span className="stats-h2-sub">(which engines actually predict wins)</span>
                <button className="settings-btn" style={{ marginInlineStart: 10 }} onClick={resetWeights} title="Reset all multipliers to 1.0">Reset weights</button>
              </h2>
              {engines.length === 0 ? (
                <div className="stats-note">No closed trades with engine snapshots yet.</div>
              ) : (
                <div className="stats-table">
                  <div className="stats-th stats-th-engine-w">
                    <span>Engine</span>
                    <span>Fired</span>
                    <span>Wins</span>
                    <span>Losses</span>
                    <span>Win %</span>
                    <span>Avg R</span>
                    <span>Weight ×</span>
                  </div>
                  {engines.map((row) => {
                    const label = ENGINE_LABELS[row.engine] ?? row.engine;
                    const decided = row.wins + row.losses;
                    const w = weightMult[row.engine as EngineName] ?? 1;
                    return (
                      <div key={row.engine} className="stats-tr stats-tr-engine-w">
                        <span className="stats-engine-name">{label}</span>
                        <span>{row.fires}</span>
                        <span className="long">{row.wins}</span>
                        <span className="short">{row.losses}</span>
                        <span className={decided > 0 && row.winRate >= 50 ? 'long' : decided > 0 ? 'short' : ''}>
                          {decided > 0 ? `${row.winRate.toFixed(0)}%` : '—'}
                        </span>
                        <span className={row.avgR >= 0 ? 'long' : 'short'}>
                          {row.fires > 0 ? `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}` : '—'}
                        </span>
                        <span className="weight-slider">
                          <input
                            type="range"
                            min={0} max={2} step={0.1}
                            value={w}
                            onChange={(e) => updateWeight(row.engine as EngineName, parseFloat(e.target.value))}
                          />
                          <span className="weight-val">{w.toFixed(1)}×</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="stats-note">
                Drag a slider to re-weight an engine in scoring (0 = disabled, 1 = default, 2 = double). Takes effect after reloading the scanner page. Engines with win rate &lt; 45% or avg R &lt; 0 across ≥ 20 fires are candidates for downweighting.
              </div>
            </section>

            {heatCells.some((c) => c.fires > 0) && (
              <section className="stats-section">
                <h2 className="stats-h2">Time-of-day heatmap <span className="stats-h2-sub">(avg R per trade opened in that hour × day)</span></h2>
                <Heatmap cells={heatCells} />
              </section>
            )}

            {symbols.length > 0 && (
              <section className="stats-section">
                <h2 className="stats-h2">Top symbols by total R</h2>
                <div className="stats-table">
                  <div className="stats-th stats-th-sym">
                    <span>Symbol</span>
                    <span>Closed</span>
                    <span>Wins</span>
                    <span>Total R</span>
                  </div>
                  {symbols.map((row) => (
                    <div key={row.sym} className="stats-tr stats-tr-sym">
                      <span className="stats-engine-name">{row.sym.replace('USDT', '')}</span>
                      <span>{row.closed}</span>
                      <span className="long">{row.wins}</span>
                      <span className={row.totalR >= 0 ? 'long' : 'short'}>
                        {row.totalR >= 0 ? '+' : ''}{row.totalR.toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {worstSymbols.length > 0 && worstSymbols[0].totalR < 0 && (
              <section className="stats-section">
                <h2 className="stats-h2">Worst symbols</h2>
                <div className="stats-table">
                  <div className="stats-th stats-th-sym">
                    <span>Symbol</span>
                    <span>Closed</span>
                    <span>Wins</span>
                    <span>Total R</span>
                  </div>
                  {worstSymbols.map((row) => (
                    <div key={row.sym} className="stats-tr stats-tr-sym">
                      <span className="stats-engine-name">{row.sym.replace('USDT', '')}</span>
                      <span>{row.closed}</span>
                      <span className="long">{row.wins}</span>
                      <span className={row.totalR >= 0 ? 'long' : 'short'}>
                        {row.totalR >= 0 ? '+' : ''}{row.totalR.toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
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

function Heatmap({ cells }: { cells: Array<{ day: number; hour: number; fires: number; wins: number; avgR: number }> }) {
  const maxAbsR = Math.max(...cells.map((c) => (c.fires > 0 ? Math.abs(c.avgR) : 0)), 0.01);
  const colorFor = (r: number, fires: number) => {
    if (fires === 0) return 'transparent';
    const norm = Math.max(-1, Math.min(1, r / maxAbsR));
    const hue = norm >= 0 ? 142 : 0; // green for positive, red for negative
    const alpha = 0.15 + Math.abs(norm) * 0.7;
    return `hsl(${hue} 72% 50% / ${alpha.toFixed(2)})`;
  };
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return (
    <div className="heatmap-wrap">
      <div className="heatmap-row-head" />
      <div className="heatmap-hour-row">
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="heatmap-hour-lbl">{h.toString().padStart(2, '0')}</div>
        ))}
      </div>
      {days.map((name, day) => (
        <div key={day} className="heatmap-row">
          <div className="heatmap-day-lbl">{name}</div>
          {Array.from({ length: 24 }, (_, hour) => {
            const cell = cells.find((c) => c.day === day && c.hour === hour);
            if (!cell) return <div key={hour} className="heatmap-cell" />;
            const title = cell.fires > 0
              ? `${name} ${hour}:00 — ${cell.fires} trades · ${cell.wins} wins · avg R ${cell.avgR >= 0 ? '+' : ''}${cell.avgR.toFixed(2)}`
              : `${name} ${hour}:00 — no trades`;
            return (
              <div
                key={hour}
                className="heatmap-cell"
                title={title}
                style={{ background: colorFor(cell.avgR, cell.fires) }}
              >
                {cell.fires > 0 && <span>{cell.fires}</span>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function SourceBlock({ label, edge }: { label: string; edge: ReturnType<typeof sourceEdge> }) {
  return (
    <div className="stats-source">
      <div className="stats-source-name">{label}</div>
      <div className="stats-source-grid">
        <div><span className="dim">Closed</span><b>{edge.closed}</b></div>
        <div><span className="dim">Wins</span><b className="long">{edge.wins}</b></div>
        <div>
          <span className="dim">Win %</span>
          <b className={edge.closed > 0 && edge.winRate >= 50 ? 'long' : edge.closed > 0 ? 'short' : ''}>
            {edge.closed > 0 ? `${edge.winRate.toFixed(0)}%` : '—'}
          </b>
        </div>
        <div>
          <span className="dim">Total R</span>
          <b className={edge.totalR >= 0 ? 'long' : 'short'}>
            {edge.closed > 0 ? `${edge.totalR >= 0 ? '+' : ''}${edge.totalR.toFixed(2)}` : '—'}
          </b>
        </div>
      </div>
    </div>
  );
}
