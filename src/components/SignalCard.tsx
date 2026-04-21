'use client';

import { memo, useState } from 'react';
import type { AdviceEntry, Signal, Trade } from '@/lib/types';
import { buildNarrative } from '@/lib/scoring';
import { fmtPrice, fmtVol } from '@/lib/format';

const GOD_HINT = '★ GOD MODE — تحقق من Coinglass Heatmap و CVD قبل الدخول';

function firstWords(text: string, n: number): string {
  const words = text.trim().split(/\s+/);
  if (words.length <= n) return text.trim();
  return words.slice(0, n).join(' ') + '…';
}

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
  onRequestAdvice: (d: Signal, force?: boolean) => Promise<void>;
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

function SignalCardImpl({ signal: d, rank, watched, openTrade, onOpen, onToggleWatch, onTrack, onOpenTrades, advice, onRequestAdvice }: Props) {
  const isL = d.dir === 'long';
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
  const frTxt = d.fr >= 0 ? `FR +${d.fr.toFixed(3)}%` : `FR ${d.fr.toFixed(3)}%`;
  const frColor = d.fr < 0 ? 'var(--long)' : 'var(--short)';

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
            <div className="card-sym">{d.sym.replace('USDT', '')}</div>
            <div className={`card-tier ${tierCls}`}>{tierLbl}</div>
            {tradeBadge}
          </div>
          <div className="card-meta">
            ${fmtPrice(d.price)}
            {d.rsiVal != null ? ` · RSI ${d.rsiVal.toFixed(0)}` : ''}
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
          <div className="fr-txt" style={{ color: frColor }}>{frTxt}</div>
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

      <div className="narrative">{buildNarrative(d)}</div>

      {/* AI advice — auto-fetched for ELITE/GOD, manual for other tiers */}
      {advice ? (
        <div className="card-advice">
          {advice.loading && !advice.text ? (
            <div className="ca-loading">
              <div className="ca-spinner" />
              <span>جاري توليد تحليل الذكاء الاصطناعي…</span>
            </div>
          ) : advice.text ? (
            <>
              <div className="ca-label">
                <span>✦ AI</span>
                {advice.loading && <span className="ca-refreshing">تحديث…</span>}
              </div>
              <div className="ca-text">{advice.text}</div>
            </>
          ) : advice.error ? (
            <div className="ca-error">
              <span>تعذّر التحليل</span>
              <button
                className="ca-btn"
                onClick={(e) => { e.stopPropagation(); onRequestAdvice(d, true); }}
              >إعادة المحاولة</button>
            </div>
          ) : null}
        </div>
      ) : d.tier === 'GOOD' ? (
        <div className="card-advice card-advice-cta">
          <button
            className="ca-btn"
            onClick={(e) => { e.stopPropagation(); onRequestAdvice(d); }}
          >✦ تحليل بالذكاء الاصطناعي</button>
        </div>
      ) : null}

      <div className="score-bar">
        <div className={`score-bar-fill ${DC}`} style={{ width: `${d.score}%` }} />
      </div>
    </div>
  );
}

export const SignalCard = memo(SignalCardImpl);
