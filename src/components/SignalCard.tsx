'use client';

import { memo, useState } from 'react';
import type { AdviceEntry, Signal, Trade } from '@/lib/types';
import { buildNarrative } from '@/lib/scoring';
import { buildAlphaNarrative } from '@/lib/alpha/scoring';
import { fmtPrice, fmtVol } from '@/lib/format';

interface HistorySample { t: number; fr: number; oi: number }

interface Props {
  signal: Signal;
  rank: number;
  watched: boolean;
  openTrade: Trade | null;
  onOpen: (sym: string) => void;
  onToggleWatch: (sym: string) => void;
  onTrack: (signal: Signal) => void;
  onOpenTrades: () => void;
  advice?: AdviceEntry;
  /** Recent funding + OI samples (futures only). Renders a small sparkline. */
  history?: HistorySample[];
  onRequestAdvice: (d: Signal, force?: boolean) => Promise<void>;
}

function MiniSpark({
  data, accent, width = 54, height = 14,
}: {
  data: number[];
  accent: string;
  width?: number;
  height?: number;
}) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const stepX = width / (data.length - 1);
  const y = (v: number) => height - ((v - min) / range) * height;
  const path = data.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i * stepX).toFixed(1)},${y(v).toFixed(1)}`).join('');
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden style={{ display: 'block' }}>
      <path d={path} fill="none" stroke={accent} strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ArcSVG({ score, color }: { score: number; color: string }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const dash = (score / 100) * c;
  return (
    <svg width={46} height={46} viewBox="0 0 46 46">
      <circle cx={23} cy={23} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={3} />
      <circle
        cx={23} cy={23} r={r} fill="none"
        stroke={color} strokeWidth={3}
        strokeDasharray={`${dash} ${c}`}
        strokeLinecap="round"
      />
    </svg>
  );
}

function SignalCardImpl({ signal: d, rank, watched, openTrade, onOpen, onToggleWatch, onTrack, onOpenTrades, advice, history, onRequestAdvice }: Props) {
  const [adviceExpanded, setAdviceExpanded] = useState(false);
  const isL = d.dir === 'long';
  const isAlpha = d.source === 'alpha';
  const color = isL ? 'var(--long)' : 'var(--short)';
  const DC = isL ? 'L' : 'S';
  const CC = isL ? 'CL' : 'CS';

  const elClass = d.tier === 'GOD' ? `god-${DC}` : d.tier === 'ELITE' ? `elite-${DC}` : '';
  const tierCls = d.tier === 'GOD'
    ? 'tier-GOD'
    : d.tier === 'ELITE'
      ? `tier-ELITE-${DC}`
      : 'tier-GOOD';
  const tierLbl = d.tier === 'GOD' ? '★ GOD' : d.tier === 'ELITE' ? 'ELITE' : 'SETUP';

  const uniqSigs = d.signals.filter((s, i, a) => a.findIndex((x) => x.x === s.x) === i).slice(0, 7);

  // Right-column tertiary metric: funding (futures) vs liquidity (alpha).
  let tertiaryTxt: string;
  let tertiaryColor: string;
  if (isAlpha) {
    const liq = d.liquidity ?? 0;
    tertiaryTxt = liq >= 1e6
      ? `Liq $${(liq / 1e6).toFixed(1)}M`
      : liq > 0
        ? `Liq $${(liq / 1e3).toFixed(0)}K`
        : 'Liq —';
    tertiaryColor = liq >= 1_000_000 ? 'var(--long)' : liq < 200_000 ? 'var(--short)' : 'var(--muted)';
  } else {
    tertiaryTxt = d.fr >= 0 ? `FR +${d.fr.toFixed(3)}%` : `FR ${d.fr.toFixed(3)}%`;
    tertiaryColor = d.fr < 0 ? 'var(--long)' : 'var(--short)';
  }

  const symDisplay = isAlpha ? (d.tokenName || d.sym) : d.sym.replace('USDT', '');

  const maxE = 9;
  const agree = isL ? d.enginesAgreeL : d.enginesAgreeS;
  const pct = (agree / maxE) * 100;

  let tradeBadge: React.ReactNode = null;
  if (openTrade) {
    const pnl = openTrade.dir === 'long'
      ? ((d.price - openTrade.entry) / openTrade.entry) * 100
      : ((openTrade.entry - d.price) / openTrade.entry) * 100;
    const cls = pnl >= 0 ? 'hit' : 'lost';
    tradeBadge = (
      <div className={`card-trade-badge ${cls}`} title={`Tracked · ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}%`}>
        ● TRACK {pnl >= 0 ? '+' : ''}{pnl.toFixed(1)}%
      </div>
    );
  }

  return (
    <div
      className={`card ${CC} ${elClass}${watched ? ' watched' : ''}`}
      onClick={() => onOpen(d.sym)}
      style={{ animationDelay: `${rank * 0.03}s` }}
    >
      <div className="card-top">
        <div className="card-rank">{rank}</div>
        <div className="card-left">
          <div className="card-sym-row">
            <div className="card-sym">{symDisplay}</div>
            <div className={`card-tier ${tierCls}`}>{tierLbl}</div>
            {isAlpha && <div className="card-src-tag">ALPHA</div>}
            {tradeBadge}
          </div>
          <div className="card-meta">
            ${fmtPrice(d.price)}
            {d.rsiVal != null ? ` · RSI ${d.rsiVal.toFixed(0)}` : ''}
            {isAlpha && d.listingTime ? ` · ${formatAge(d.listingTime)}` : ''}
          </div>
        </div>
        <div className="card-score">
          <div className="arc-wrap">
            <ArcSVG score={d.score} color={color} />
            <div className="arc-val" style={{ color }}>{d.score}</div>
          </div>
        </div>
        <div className="card-right">
          <div className={`pct ${d.change >= 0 ? 'pos' : 'neg'}`}>
            {d.change >= 0 ? '+' : ''}{d.change.toFixed(2)}%
          </div>
          <div className="vol-txt">${fmtVol(d.vol24)}</div>
          <div className="fr-txt" style={{ color: tertiaryColor }}>
            {tertiaryTxt}
            {!isAlpha && history && history.length > 1 && (
              <span className="fr-spark" title="Funding rate (recent)">
                <MiniSpark data={history.map((h) => h.fr)} accent={tertiaryColor} />
              </span>
            )}
          </div>
        </div>
        <div className="card-actions">
          <button
            className={`star-btn${watched ? ' on' : ''}`}
            onClick={(e) => { e.stopPropagation(); onToggleWatch(d.sym); }}
            title="Toggle watch"
            aria-label="Toggle watch"
          >★</button>
          <button
            className={`track-btn${openTrade ? ' on' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (openTrade) onOpenTrades();
              else onTrack(d);
            }}
            title={openTrade ? 'Tracked — open Trades' : 'Quick track'}
            aria-label={openTrade ? 'Open trades' : 'Track signal'}
          >{openTrade ? '●' : '◉'}</button>
        </div>
      </div>

      <div className="conf-row">
        <div className="conf-label">Confluence</div>
        <div className="conf-track">
          <div className="conf-fill" style={{ width: `${pct}%`, background: color }} />
        </div>
        <div className="conf-score" style={{ color }}>{agree}/{maxE}</div>
      </div>

      <div className="sigs">
        {uniqSigs.map((s, i) => (
          <span key={`${s.t}-${s.x}-${i}`} className={`sig ${s.t}`}>{s.x}</span>
        ))}
      </div>

      <div className="narrative">{isAlpha ? buildAlphaNarrative(d) : buildNarrative(d)}</div>

      {/* AI advice — collapsed by default, click the header to expand */}
      {advice ? (
        <div className={`card-advice${adviceExpanded ? ' expanded' : ''}`}>
          {advice.loading && !advice.text ? (
            <div className="ca-loading">
              <div className="ca-spinner" />
              <span>Generating AI analysis…</span>
            </div>
          ) : advice.text ? (
            <>
              <button
                type="button"
                className="ca-toggle"
                onClick={(e) => { e.stopPropagation(); setAdviceExpanded((v) => !v); }}
                aria-expanded={adviceExpanded}
                aria-label={adviceExpanded ? 'Collapse AI analysis' : 'Expand AI analysis'}
              >
                <span className="ca-label">
                  <span>✦ AI</span>
                  {advice.loading && <span className="ca-refreshing">Updating…</span>}
                  {!adviceExpanded && (
                    <span className="ca-preview">{firstWords(advice.text, 6)}</span>
                  )}
                </span>
                <span className="ca-chevron">{adviceExpanded ? '▾' : '▸'}</span>
              </button>
              {adviceExpanded && <div className="ca-text">{advice.text}</div>}
            </>
          ) : advice.error ? (
            <div className="ca-error">
              <span>Analysis failed</span>
              <button
                className="ca-btn"
                onClick={(e) => { e.stopPropagation(); onRequestAdvice(d, true); }}
              >Retry</button>
            </div>
          ) : null}
        </div>
      ) : d.tier === 'GOOD' ? (
        <div className="card-advice card-advice-cta">
          <button
            className="ca-btn"
            onClick={(e) => { e.stopPropagation(); onRequestAdvice(d); }}
          >✦ AI analysis</button>
        </div>
      ) : null}

      <div className="score-bar">
        <div className={`score-bar-fill ${DC}`} style={{ width: `${d.score}%` }} />
      </div>
    </div>
  );
}

function firstWords(text: string, n: number): string {
  const words = text.trim().split(/\s+/);
  if (words.length <= n) return text.trim();
  return words.slice(0, n).join(' ') + '…';
}

function formatAge(listingTime: number): string {
  const ms = Date.now() - listingTime;
  const d = ms / (24 * 60 * 60 * 1000);
  if (d < 1) return `${(d * 24).toFixed(0)}h`;
  if (d < 30) return `${d.toFixed(1)}d`;
  if (d < 365) return `${Math.floor(d / 7)}w`;
  return `${(d / 365).toFixed(1)}y`;
}

export const SignalCard = memo(SignalCardImpl);
