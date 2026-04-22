'use client';

import { useEffect, useMemo, useState } from 'react';
import type { AdviceEntry, Signal, Theme, Trade } from '@/lib/types';
import { buildNarrative, computeTradeSetup, ENGINE_LABELS, ENGINE_WEIGHTS } from '@/lib/scoring';
import { buildAlphaNarrative } from '@/lib/alpha/scoring';
import { fmtPrice, fmtUnits, fmtVol } from '@/lib/format';
import { KEYS, loadString, saveString } from '@/lib/storage';
import { AlphaCandleChart } from './AlphaCandleChart';

interface Props {
  signal: Signal;
  theme: Theme;
  watched: boolean;
  openTrade: Trade | null;
  advice?: AdviceEntry;
  /** Current scanner controls for trade setup preview. Defaults to stop=1%, target=10R, no trailing. */
  stopPct?: number;
  targetR?: number;
  trailingPct?: number;
  onClose: () => void;
  onToggleWatch: (sym: string) => void;
  onTrack: (signal: Signal) => void;
  onOpenTrades: () => void;
  onRequestAdvice: (d: Signal, force?: boolean) => Promise<void>;
}

export function SignalModal({
  signal: d, theme, watched, openTrade, advice,
  stopPct = 1, targetR = 10, trailingPct = 1,
  onClose, onToggleWatch, onTrack, onOpenTrades, onRequestAdvice,
}: Props) {
  const isL = d.dir === 'long';
  const isAlpha = d.source === 'alpha';
  const color = isL ? 'var(--long)' : 'var(--short)';
  const dirLabel = isL ? '▲ LONG SETUP' : '▼ SHORT SETUP';
  const bg = isL ? 'var(--long-bg)' : 'var(--short-bg)';
  const tierClr = d.tier === 'GOD' ? 'var(--gold)' : color;
  const tierBg = d.tier === 'GOD' ? 'var(--gold-bg)' : bg;
  const tierBorder = d.tier === 'GOD'
    ? 'var(--gold-soft)'
    : isL ? 'var(--long-soft)' : 'var(--short-soft)';
  const tierLabel = d.tier === 'GOD' ? '★ GOD MODE' : d.tier === 'ELITE' ? 'ELITE' : 'SETUP';

  const setup = useMemo(() => computeTradeSetup(d, { stopPct, targetR }), [d, stopPct, targetR]);

  const [acc, setAcc] = useState<number>(() => parseFloat(loadString(KEYS.CALC_ACC, '10000')) || 10000);
  const [risk, setRisk] = useState<number>(() => parseFloat(loadString(KEYS.CALC_RISK, '1')) || 1);

  useEffect(() => { saveString(KEYS.CALC_ACC, String(acc)); }, [acc]);
  useEffect(() => { saveString(KEYS.CALC_RISK, String(risk)); }, [risk]);

  // AI status derived from the shared advice cache
  const aiStatus: 'idle' | 'loading' | 'ready' | 'error' =
    !advice ? 'idle'
    : advice.loading && !advice.text ? 'loading'
    : advice.text ? 'ready'
    : advice.error ? 'error'
    : 'idle';
  const aiText = advice?.text ?? '';
  const aiError = advice?.error ?? '';
  const aiMeta = advice && advice.text
    ? { cached: advice.cached ?? false, model: advice.model ?? '' }
    : null;
  const handleFetchAdvice = () => { void onRequestAdvice(d, true); };

  const riskUsd = Math.max(0, acc) * (Math.max(0, risk) / 100);
  const diff = Math.abs(setup.entry - setup.stop);
  const units = diff > 0 && riskUsd > 0 ? riskUsd / diff : 0;
  const notional = units * setup.entry;

  const tvTheme = theme === 'light' ? 'light' : 'dark';
  const tvUrl = `https://s.tradingview.com/widgetembed/?symbol=BINANCE:${d.sym}.P&interval=15&theme=${tvTheme}&style=1&locale=en&hide_side_toolbar=1&hide_top_toolbar=1&withdateranges=1`;

  const binanceUrl = isAlpha
    ? 'https://www.binance.com/en/alpha'
    : `https://www.binance.com/en/futures/${d.sym}`;
  const binanceLabel = isAlpha ? 'Binance Alpha ↗' : 'Binance ↗';
  const symDisplay = isAlpha ? (d.tokenName || d.sym) : d.sym.replace('USDT', '');
  const symQuote = isAlpha ? ' · Binance Alpha' : '/ USDT';

  return (
    <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <button className="modal-x" onClick={onClose}>×</button>

        <div className="modal-head">
          <div className="modal-title-row">
            <div className="modal-sym" style={{ color }}>
              {symDisplay}
              <span className="modal-sym-quote">{symQuote}</span>
            </div>
          </div>
          <div className="modal-actions">
            {openTrade ? (
              <button
                className="modal-action"
                style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
                onClick={() => { onClose(); onOpenTrades(); }}
              >
                ● Tracked
              </button>
            ) : (
              <button className="modal-action" onClick={() => onTrack(d)}>◉ Track</button>
            )}
            <button className="modal-action gold" onClick={() => onToggleWatch(d.sym)}>
              {watched ? '★ Watching' : '☆ Watch'}
            </button>
            <a className="modal-action" href={binanceUrl} target="_blank" rel="noopener noreferrer">
              {binanceLabel}
            </a>
          </div>
        </div>

        <div className="modal-dir" style={{ color }}>{dirLabel}</div>

        <div className="score-big" style={{ background: tierBg, borderColor: tierBorder }}>
          <div className="score-big-num" style={{ color: tierClr }}>{d.score}</div>
          <div className="score-big-lbl">APEX SCORE / 100</div>
          <div className="score-big-tier" style={{ color: tierClr }}>{tierLabel}</div>
        </div>

        {isAlpha ? (
          <AlphaCandleChart symbol={d.sym} tokenName={d.tokenName} openTrade={openTrade} />
        ) : (
          <div className="tv-wrap">
            <iframe src={tvUrl} allowFullScreen title={`${d.sym} chart`} />
          </div>
        )}

        <div className="mrows">
          <div className="mrow"><div className="mrow-k">Price</div><div className="mrow-v">${fmtPrice(d.price)}</div></div>
          <div className="mrow"><div className="mrow-k">24H Change</div><div className="mrow-v" style={{ color: d.change >= 0 ? 'var(--long)' : 'var(--short)' }}>{d.change >= 0 ? '+' : ''}{d.change.toFixed(2)}%</div></div>
          {isAlpha ? (
            <>
              <div className="mrow">
                <div className="mrow-k">Liquidity</div>
                <div className="mrow-v" style={{ color: (d.liquidity ?? 0) >= 1_000_000 ? 'var(--long)' : (d.liquidity ?? 0) < 200_000 ? 'var(--short)' : 'var(--text)' }}>
                  {d.liquidity != null ? `$${fmtVol(d.liquidity)}` : '—'}
                </div>
              </div>
              <div className="mrow">
                <div className="mrow-k">MCap / FDV</div>
                <div className="mrow-v">
                  {d.mcap != null && d.fdv != null && d.fdv > 0
                    ? `${((d.mcap / d.fdv) * 100).toFixed(0)}% ($${fmtVol(d.mcap)} / $${fmtVol(d.fdv)})`
                    : '—'}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="mrow"><div className="mrow-k">Funding Rate</div><div className="mrow-v" style={{ color: d.fr <= 0 ? 'var(--long)' : 'var(--short)' }}>{d.fr.toFixed(4)}%</div></div>
              <div className="mrow"><div className="mrow-k">OI Change</div><div className="mrow-v">{d.oiChange >= 0 ? '+' : ''}{d.oiChange.toFixed(2)}%</div></div>
            </>
          )}
          <div className="mrow"><div className="mrow-k">Volume 24H</div><div className="mrow-v">${fmtVol(d.vol24)}</div></div>
          <div className="mrow"><div className="mrow-k">Price Position</div><div className="mrow-v">{d.pricePos.toFixed(0)}%</div></div>
          <div className="mrow"><div className="mrow-k">RSI (15m)</div><div className="mrow-v" style={{ color: d.rsiVal != null && d.rsiVal < 30 ? 'var(--long)' : d.rsiVal != null && d.rsiVal > 70 ? 'var(--short)' : 'var(--text)' }}>{d.rsiVal != null ? d.rsiVal.toFixed(1) : '—'}</div></div>
          {isAlpha ? (
            <div className="mrow">
              <div className="mrow-k">Listing Age</div>
              <div className="mrow-v">{d.listingTime ? formatListingAge(d.listingTime) : '—'}</div>
            </div>
          ) : (
            <div className="mrow"><div className="mrow-k">ATR (15m)</div><div className="mrow-v">{d.atrVal != null ? `$${fmtPrice(d.atrVal)}` : '—'}</div></div>
          )}
          <div className="mrow"><div className="mrow-k">Engines</div><div className="mrow-v" style={{ color }}>{isL ? d.enginesAgreeL : d.enginesAgreeS} / 9</div></div>
        </div>

        <div className="section-label">
          Trade Setup ({stopPct}% stop · {targetR}R target
          {trailingPct > 0 ? ` · ${trailingPct}% trail` : ''})
        </div>
        <div className="trade-setup">
          <div className="trade-grid">
            <div className="trade-cell"><div className="trade-lbl">Entry</div><div className="trade-val">${fmtPrice(setup.entry)}</div></div>
            <div className="trade-cell"><div className="trade-lbl">Stop</div><div className="trade-val" style={{ color: 'var(--short)' }}>${fmtPrice(setup.stop)}</div><div className="trade-sub">−{((setup.risk / setup.entry) * 100).toFixed(2)}%</div></div>
            <div className="trade-cell"><div className="trade-lbl">Target</div><div className="trade-val" style={{ color: 'var(--long)' }}>${fmtPrice(setup.target)}</div><div className="trade-sub">+{((setup.reward / setup.entry) * 100).toFixed(2)}%</div></div>
            <div className="trade-cell"><div className="trade-lbl">R : R</div><div className="trade-val" style={{ color: 'var(--gold)' }}>{setup.rr.toFixed(2)}</div></div>
          </div>
        </div>

        <div className="section-label">Position Size</div>
        <div className="calc">
          <div className="calc-input">
            <label>Account ($)</label>
            <input
              type="number"
              value={acc}
              onChange={(e) => setAcc(parseFloat(e.target.value) || 0)}
            />
          </div>
          <div className="calc-input">
            <label>Risk (%)</label>
            <input
              type="number"
              step={0.1}
              value={risk}
              onChange={(e) => setRisk(parseFloat(e.target.value) || 0)}
            />
          </div>
          <div className="calc-out">
            <div className="calc-out-lbl">Position Size</div>
            <div className="calc-out-val">{units > 0 ? fmtUnits(units) : '—'}</div>
            <div className="calc-out-sub">
              {units > 0 ? `$${fmtVol(notional)} notional · $${riskUsd.toFixed(0)} risk` : '—'}
            </div>
          </div>
        </div>

        <div className="section-label">Engine Breakdown</div>
        <div className="engine-grid">
          {(Object.entries(d.engines) as Array<[string, { l: number; s: number }]>).map(([name, e]) => {
            const score = isL ? e.l : e.s;
            const maxW = ENGINE_WEIGHTS[name] ?? 10;
            const pct = Math.min((score / maxW) * 100, 100);
            const valColor = score > 0 ? color : 'var(--faint)';
            return (
              <div key={name} className="engine-cell">
                <div className="eng-name">{ENGINE_LABELS[name] ?? name}</div>
                <div className="eng-val" style={{ color: valColor }}>
                  {score}<em>/ {maxW}</em>
                </div>
                <div className="eng-bar">
                  <div className="eng-bar-fill" style={{ width: `${pct}%`, background: color }} />
                </div>
              </div>
            );
          })}
        </div>

        <div className="section-label">AI Analysis</div>
        <div className="ai-box">
          {aiStatus === 'idle' && (
            <button className="btn btn-primary ai-cta" onClick={handleFetchAdvice}>
              ✦ AI analysis
            </button>
          )}
          {aiStatus === 'loading' && (
            <div className="ai-loading">
              <div className="ai-spinner" />
              <span>Generating analysis…</span>
            </div>
          )}
          {aiStatus === 'ready' && (
            <div className="ai-result">
              <div className="ai-text">{aiText}</div>
              <div className="ai-meta">
                <span>{aiMeta?.model ?? ''}{aiMeta?.cached ? ' · cached' : ''}</span>
                <button className="ai-regen" onClick={handleFetchAdvice}>↻ Refresh</button>
              </div>
            </div>
          )}
          {aiStatus === 'error' && (
            <div className="ai-error">
              <div>Analysis failed: <code>{aiError}</code></div>
              <button className="ai-regen" onClick={handleFetchAdvice}>Retry</button>
            </div>
          )}
        </div>

        <div className="modal-advice" style={{ borderInlineStartColor: tierClr }}>
          <strong>Analysis:</strong> {isAlpha ? buildAlphaNarrative(d) : buildNarrative(d)}
          {d.tier === 'GOD' && !isAlpha && (
            <>
              <br /><br />
              <strong>★ GOD MODE —</strong> Check Coinglass Liquidation Heatmap, confirm liquidity, then review CVD on 3m/5m.
            </>
          )}
          {d.tier === 'GOD' && isAlpha && (
            <>
              <br /><br />
              <strong>★ GOD MODE —</strong> Verify liquidity depth and MCap/FDV before entry · watch for supply unlocks.
            </>
          )}
          {d.contradiction && (
            <>
              <br /><br />
              <strong>Warning:</strong> Indicators diverge — wait for 3m/5m confirmation.
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function formatListingAge(listingTime: number): string {
  const ms = Date.now() - listingTime;
  const d = ms / (24 * 60 * 60 * 1000);
  if (d < 1) return `${(d * 24).toFixed(1)}h`;
  if (d < 30) return `${d.toFixed(1)}d`;
  if (d < 365) return `${(d / 7).toFixed(1)}w`;
  return `${(d / 365).toFixed(1)}y`;
}
