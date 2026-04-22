'use client';

// Trade post-mortem modal. Renders an inline SVG candle chart over the
// trade's lifetime with markers for entry / stop / trailed stop / target /
// exit. Click a closed trade in the sidebar to open.

import { useEffect, useMemo, useState } from 'react';
import { getKlines } from '@/lib/api';
import { getAlphaKlines } from '@/lib/alpha/api';
import { fmtPrice } from '@/lib/format';
import { ENGINE_LABELS } from '@/lib/scoring';
import type { Kline, Trade } from '@/lib/types';

interface Props {
  trade: Trade | null;
  onClose: () => void;
}

// Pick a window that comfortably contains the trade. 15m bars.
function suggestedLimit(t: Trade): number {
  const span = (t.closedAt ?? Date.now()) - t.openedAt;
  const bars = Math.ceil(span / (15 * 60 * 1000));
  // Always show at least 3h of context before + after.
  return Math.min(200, Math.max(60, bars + 12));
}

export function TradePostMortem({ trade, onClose }: Props) {
  const [klines, setKlines] = useState<Kline[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!trade) return;
    let cancelled = false;
    setLoading(true);
    setErr(null);
    setKlines(null);
    const fetcher = trade.source === 'alpha'
      ? getAlphaKlines(trade.sym, '15m', suggestedLimit(trade))
      : getKlines(trade.sym, '15m', suggestedLimit(trade));
    fetcher
      .then((kl) => { if (!cancelled) setKlines(kl); })
      .catch((e) => { if (!cancelled) setErr(e instanceof Error ? e.message : 'fetch failed'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [trade]);

  useEffect(() => {
    if (!trade) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [trade, onClose]);

  if (!trade) return null;

  return (
    <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="postmortem-modal">
        <div className="settings-head">
          <div className="settings-title">
            {trade.sym.replace('USDT', '')} <span style={{ opacity: 0.6, fontSize: 14 }}>· {trade.dir.toUpperCase()} · {trade.tier} · {statusText(trade.status)}</span>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="postmortem-body">
          {loading && <div className="pm-loading">Fetching klines…</div>}
          {err && <div className="pm-error">Couldn't load klines: <code>{err}</code></div>}
          {klines && klines.length > 0 && <TradeCandleChart trade={trade} klines={klines} />}

          <PostMortemMeta trade={trade} />
        </div>
      </div>
    </div>
  );
}

function statusText(s: Trade['status']): string {
  switch (s) {
    case 'target': return '🎯 Target';
    case 'trail':  return '🪃 Trail';
    case 'stop':   return '🛑 Stop';
    case 'expired': return 'Expired';
    case 'cancelled': return 'Cancelled';
    case 'open': return 'Open';
  }
}

function PostMortemMeta({ trade: t }: { trade: Trade }) {
  const engines = t.openEngines ?? {};
  const engineList = Object.entries(engines).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const durationMin = t.closedAt ? Math.round((t.closedAt - t.openedAt) / 60000) : null;
  return (
    <div className="pm-meta">
      <div className="pm-meta-grid">
        <div><span>Entry</span><b>${fmtPrice(t.entry)}</b></div>
        <div><span>Stop (orig)</span><b>${fmtPrice(t.stop)}</b></div>
        {t.trailedStop != null && t.trailedStop !== t.stop && (
          <div><span>Trailed stop</span><b className="long">${fmtPrice(t.trailedStop)}</b></div>
        )}
        <div><span>Target</span><b>${fmtPrice(t.target)}</b></div>
        {t.closedPrice != null && (
          <div><span>Exit</span><b>${fmtPrice(t.closedPrice)}</b></div>
        )}
        {t.highWater != null && (
          <div><span>High water</span><b>${fmtPrice(t.highWater)}</b></div>
        )}
        <div><span>Pnl %</span><b className={(t.pnlPct ?? 0) >= 0 ? 'long' : 'short'}>
          {t.pnlPct != null ? `${t.pnlPct >= 0 ? '+' : ''}${t.pnlPct.toFixed(2)}%` : '—'}
        </b></div>
        <div><span>R</span><b className={(t.rMult ?? 0) >= 0 ? 'long' : 'short'}>
          {t.rMult != null ? `${t.rMult >= 0 ? '+' : ''}${t.rMult.toFixed(2)}` : '—'}
        </b></div>
        {durationMin != null && (
          <div><span>Duration</span><b>{durationMin < 60 ? `${durationMin}m` : `${(durationMin / 60).toFixed(1)}h`}</b></div>
        )}
        <div><span>Open score</span><b>{t.openScore}</b></div>
        <div><span>Engines agreed</span><b>{t.enginesAgreeAtOpen ?? '—'}</b></div>
      </div>

      {engineList.length > 0 && (
        <div className="pm-engines">
          <div className="pm-engines-title">Engines at open</div>
          <div className="pm-engines-grid">
            {engineList.map(([name, score]) => (
              <div key={name} className="pm-engine-chip">
                <span>{ENGINE_LABELS[name] ?? name}</span>
                <b>{score}</b>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TradeCandleChart({ trade: t, klines }: { trade: Trade; klines: Kline[] }) {
  const view = useMemo(() => {
    // Trim to only the klines around the trade window (entry − 2h .. exit + 2h).
    const openMs = t.openedAt;
    const closeMs = t.closedAt ?? Date.now();
    const bufferMs = 2 * 60 * 60 * 1000;
    return klines.filter((k) => k.t >= openMs - bufferMs && k.t <= closeMs + bufferMs);
  }, [t, klines]);

  if (view.length < 3) return <div className="pm-error">Not enough candles to render.</div>;

  const W = 640;
  const H = 260;
  const pad = { t: 12, r: 8, b: 20, l: 42 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const lo = Math.min(...view.map((k) => k.l), t.stop, t.target, t.entry);
  const hi = Math.max(...view.map((k) => k.h), t.stop, t.target, t.entry);
  const pad1 = (hi - lo) * 0.05;
  const yMin = lo - pad1;
  const yMax = hi + pad1;

  const x = (i: number) => pad.l + (i / (view.length - 1)) * plotW;
  const y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * plotH;

  const candleW = Math.max(1, plotW / view.length - 1);

  const levels = [
    { label: 'Target', price: t.target, color: 'var(--long)' },
    { label: 'Entry',  price: t.entry,  color: 'var(--accent)' },
    { label: 'Stop',   price: t.stop,   color: 'var(--short)' },
    ...(t.trailedStop != null && t.trailedStop !== t.stop
      ? [{ label: 'Trail', price: t.trailedStop, color: 'var(--gold)' }]
      : []),
    ...(t.closedPrice != null
      ? [{ label: 'Exit', price: t.closedPrice, color: 'var(--muted)' }]
      : []),
  ];

  // Find the two x-positions closest to open/close for shading the trade
  // window.
  const openIdx = view.findIndex((k) => k.t >= t.openedAt);
  const closeIdx = t.closedAt ? view.findIndex((k) => k.t >= (t.closedAt ?? 0)) : view.length - 1;

  return (
    <div className="pm-chart">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="xMidYMid meet">
        {/* Background */}
        <rect x={0} y={0} width={W} height={H} fill="var(--surface-2)" rx={6} />
        {/* Trade window shading */}
        {openIdx >= 0 && closeIdx >= 0 && (
          <rect
            x={x(openIdx)} y={pad.t}
            width={Math.max(1, x(closeIdx) - x(openIdx))} height={plotH}
            fill="var(--accent-bg)"
          />
        )}
        {/* Level lines */}
        {levels.map((lvl) => (
          <g key={lvl.label}>
            <line x1={pad.l} x2={W - pad.r} y1={y(lvl.price)} y2={y(lvl.price)} stroke={lvl.color} strokeDasharray="4 3" strokeWidth={1} />
            <text x={W - pad.r - 2} y={y(lvl.price) - 3} fontSize={9} fill={lvl.color} textAnchor="end" fontFamily="monospace">
              {lvl.label} {fmtPrice(lvl.price)}
            </text>
          </g>
        ))}
        {/* Candles */}
        {view.map((k, i) => {
          const up = k.c >= k.o;
          const col = up ? 'var(--long)' : 'var(--short)';
          const bodyTop = y(Math.max(k.o, k.c));
          const bodyBot = y(Math.min(k.o, k.c));
          return (
            <g key={k.t}>
              <line x1={x(i)} x2={x(i)} y1={y(k.h)} y2={y(k.l)} stroke={col} strokeWidth={0.8} />
              <rect x={x(i) - candleW / 2} y={bodyTop} width={candleW} height={Math.max(1, bodyBot - bodyTop)} fill={col} />
            </g>
          );
        })}
        {/* y-axis labels */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const v = yMin + (yMax - yMin) * (1 - f);
          return (
            <text key={f} x={pad.l - 4} y={pad.t + f * plotH + 3} fontSize={9} textAnchor="end" fill="var(--muted)" fontFamily="monospace">
              {fmtPrice(v)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
