'use client';

// Inline candle chart for the Alpha modal. Data comes from Binance's own
// Alpha klines endpoint (same source Binance's own chart uses), so this
// literally is "the Binance chart" — we just render it ourselves because
// the Binance Alpha page refuses to be iframed (CSP / frame-ancestors).
//
// Shows a 100-bar 15m chart with a volume histogram underneath. Theme-aware.
// Optional markers for entry/stop/target when a tracked trade is open.

import { useEffect, useMemo, useState } from 'react';
import { getAlphaKlines } from '@/lib/alpha/api';
import { fmtPrice, fmtVol } from '@/lib/format';
import type { Kline, Trade } from '@/lib/types';

type Interval = '15m' | '1h' | '4h' | '1d';
const INTERVAL_OPTIONS: Array<{ key: Interval; label: string }> = [
  { key: '15m', label: '15m' },
  { key: '1h',  label: '1h'  },
  { key: '4h',  label: '4h'  },
  { key: '1d',  label: '1D'  },
];

interface Props {
  symbol: string;          // e.g. ALPHA_175USDT
  tokenName?: string;
  openTrade?: Trade | null;
}

export function AlphaCandleChart({ symbol, tokenName, openTrade }: Props) {
  const [interval, setInterval] = useState<Interval>('15m');
  const [klines, setKlines] = useState<Kline[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    getAlphaKlines(symbol, interval, 120)
      .then((kl) => { if (!cancelled) setKlines(kl); })
      .catch((e) => { if (!cancelled) setErr(e instanceof Error ? e.message : 'fetch failed'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [symbol, interval]);

  return (
    <div className="alpha-chart-card">
      <div className="alpha-chart-head">
        <div className="alpha-chart-title">
          <span className="alpha-chart-src">Binance Alpha</span>
          <span className="alpha-chart-sym">{tokenName ?? symbol}</span>
        </div>
        <div className="alpha-chart-iv">
          {INTERVAL_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              className={`alpha-iv-btn${interval === opt.key ? ' active' : ''}`}
              onClick={() => setInterval(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
      {loading && <div className="alpha-chart-loading">Loading candles…</div>}
      {err && <div className="alpha-chart-err">Couldn't load klines: <code>{err}</code></div>}
      {klines && klines.length > 3 && (
        <CandleSVG klines={klines} openTrade={openTrade} />
      )}
    </div>
  );
}

function CandleSVG({ klines, openTrade }: { klines: Kline[]; openTrade?: Trade | null }) {
  // Drop the last bar if it's still forming (< 90% of interval elapsed)
  // so partial bars don't distort the scale.
  const view = useMemo(() => klines.slice(-100), [klines]);

  const W = 720;
  const H = 280;
  const volH = 52;
  const pad = { t: 10, r: 54, b: 20, l: 6 };
  const chartH = H - pad.t - pad.b - volH;

  const highs = view.map((k) => k.h);
  const lows  = view.map((k) => k.l);
  const vols  = view.map((k) => k.v);

  let lo = Math.min(...lows);
  let hi = Math.max(...highs);
  // Include trade levels in range so they're always visible.
  if (openTrade) {
    lo = Math.min(lo, openTrade.stop, openTrade.target, openTrade.entry);
    hi = Math.max(hi, openTrade.stop, openTrade.target, openTrade.entry);
    if (openTrade.trailedStop != null) {
      lo = Math.min(lo, openTrade.trailedStop);
      hi = Math.max(hi, openTrade.trailedStop);
    }
  }
  const padR = (hi - lo) * 0.06;
  const yMin = lo - padR;
  const yMax = hi + padR;
  const volMax = Math.max(...vols, 1);

  const plotW = W - pad.l - pad.r;
  const x = (i: number) => pad.l + (i / (view.length - 1)) * plotW;
  const y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * chartH;
  const yVol = (v: number) => pad.t + chartH + (1 - v / volMax) * volH;

  const candleW = Math.max(1, plotW / view.length - 1.2);

  const last = view[view.length - 1];
  const lastUp = last.c >= last.o;

  const levels = openTrade ? [
    { label: 'Target', price: openTrade.target, color: 'var(--long)' },
    { label: 'Entry',  price: openTrade.entry,  color: 'var(--accent)' },
    ...(openTrade.trailedStop != null && openTrade.trailedStop !== openTrade.stop
      ? [{ label: 'Trail', price: openTrade.trailedStop, color: 'var(--gold)' }]
      : []),
    { label: 'Stop',   price: openTrade.stop,   color: 'var(--short)' },
  ] : [];

  // 4 y-axis price marks
  const yMarks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMin + (yMax - yMin) * (1 - f));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="xMidYMid meet" className="alpha-chart-svg">
      {/* bg + grid */}
      <rect x={0} y={0} width={W} height={H} fill="var(--surface)" />
      {yMarks.map((v, i) => (
        <line key={i} x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={0.5} />
      ))}

      {/* trade window shading */}
      {openTrade && (() => {
        const openIdx = view.findIndex((k) => k.t >= openTrade.openedAt);
        if (openIdx < 0) return null;
        return (
          <rect
            x={x(openIdx)} y={pad.t}
            width={Math.max(1, W - pad.r - x(openIdx))} height={chartH}
            fill="var(--accent-bg)"
          />
        );
      })()}

      {/* Volume histogram */}
      {view.map((k, i) => {
        const up = k.c >= k.o;
        const col = up ? 'var(--long)' : 'var(--short)';
        return (
          <rect
            key={`v-${k.t}`}
            x={x(i) - candleW / 2}
            y={yVol(k.v)}
            width={candleW}
            height={Math.max(0.5, pad.t + chartH + volH - yVol(k.v))}
            fill={col}
            opacity={0.35}
          />
        );
      })}

      {/* Candles */}
      {view.map((k, i) => {
        const up = k.c >= k.o;
        const col = up ? 'var(--long)' : 'var(--short)';
        const top = y(Math.max(k.o, k.c));
        const bot = y(Math.min(k.o, k.c));
        return (
          <g key={k.t}>
            <line x1={x(i)} x2={x(i)} y1={y(k.h)} y2={y(k.l)} stroke={col} strokeWidth={0.9} />
            <rect x={x(i) - candleW / 2} y={top} width={candleW} height={Math.max(1, bot - top)} fill={col} />
          </g>
        );
      })}

      {/* Trade level lines */}
      {levels.map((lvl) => (
        <g key={lvl.label}>
          <line
            x1={pad.l} x2={W - pad.r}
            y1={y(lvl.price)} y2={y(lvl.price)}
            stroke={lvl.color}
            strokeDasharray="4 3"
            strokeWidth={1}
          />
          <rect
            x={W - pad.r + 2} y={y(lvl.price) - 7}
            width={pad.r - 4} height={14}
            fill={lvl.color}
            rx={3}
          />
          <text
            x={W - pad.r + 4} y={y(lvl.price) + 3}
            fontSize={9} fill="#000" fontFamily="monospace" fontWeight={700}
          >
            {fmtPrice(lvl.price)}
          </text>
        </g>
      ))}

      {/* Last-price ticker on the right */}
      <line
        x1={pad.l} x2={W - pad.r}
        y1={y(last.c)} y2={y(last.c)}
        stroke={lastUp ? 'var(--long)' : 'var(--short)'}
        strokeDasharray="2 2"
        strokeWidth={0.8}
      />
      <rect
        x={W - pad.r + 2} y={y(last.c) - 8}
        width={pad.r - 4} height={16}
        fill={lastUp ? 'var(--long)' : 'var(--short)'}
        rx={3}
      />
      <text
        x={W - pad.r + 4} y={y(last.c) + 4}
        fontSize={10} fill="#000" fontFamily="monospace" fontWeight={800}
      >
        {fmtPrice(last.c)}
      </text>

      {/* y-axis labels (under the right-side rects would collide — put as faint overlays on the price grid) */}
      {yMarks.map((v, i) => (
        <text
          key={`yl-${i}`}
          x={4}
          y={y(v) + 3}
          fontSize={8}
          fill="var(--muted)"
          fontFamily="monospace"
        >
          {fmtPrice(v)}
        </text>
      ))}

      {/* Volume axis label */}
      <text x={4} y={pad.t + chartH + 9} fontSize={8} fill="var(--muted)" fontFamily="monospace">
        Vol
      </text>
      <text x={4} y={pad.t + chartH + volH - 2} fontSize={8} fill="var(--muted)" fontFamily="monospace">
        {fmtVol(volMax)}
      </text>
    </svg>
  );
}
