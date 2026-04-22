'use client';

import type { Theme } from '@/lib/types';
import type { LiveState } from '@/hooks/useScanner';

interface Props {
  scanned: number;
  longCount: number;
  shortCount: number;
  eliteCount: number;
  squeezeCount: number;
  live: LiveState;
  liveText: string;
  lastUpdateAt: number | null;
  lastScanCount: number;
  openTradesCount: number;
  notifEnabled: boolean;
  theme: Theme;
  onToggleTheme: () => void;
  onToggleNotif: () => void;
  onOpenTrades: () => void;
  /** Override brand tagline ("Futures Scanner" by default). */
  brandTag?: string;
  /** Override brand-mark characters ("AH" by default). */
  brandMark?: string;
  /** Override 5th stat's label (default "Squeeze"). Alpha uses "Fresh". */
  fifthStatLabel?: string;
  /** Hide the SHORT stat cell — used by Alpha (spot-only, no shorts). */
  hideShortStat?: boolean;
}

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <circle cx={12} cy={12} r={4} />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}
function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

export function Masthead(p: Props) {
  const timerText = p.lastUpdateAt
    ? `${new Date(p.lastUpdateAt).toLocaleTimeString('en-US')} · ${p.lastScanCount} signals`
    : 'Idle';

  return (
    <header className="masthead">
      <div className="brand">
        <div className="brand-mark">{p.brandMark ?? 'AH'}</div>
        <div className="brand-text">
          <div className="brand-name">Apex Hunter</div>
          <div className="brand-tag">{p.brandTag ?? 'Futures Scanner'}</div>
        </div>
      </div>

      <div className="stat-ribbon">
        <div className="stat-cell"><div className="stat-lbl">Scanned</div><div className="stat-val acc">{p.scanned || '—'}</div></div>
        <div className="stat-cell"><div className="stat-lbl">Long</div><div className="stat-val long">{p.longCount || '—'}</div></div>
        {!p.hideShortStat && (
          <div className="stat-cell"><div className="stat-lbl">Short</div><div className="stat-val short">{p.shortCount || '—'}</div></div>
        )}
        <div className="stat-cell"><div className="stat-lbl">Elite</div><div className="stat-val gold">{p.eliteCount || '—'}</div></div>
        <div className="stat-cell"><div className="stat-lbl">{p.fifthStatLabel ?? 'Squeeze'}</div><div className="stat-val">{p.squeezeCount || '—'}</div></div>
      </div>

      <div className="mast-right">
        <div className="scan-timer">{timerText}</div>
        <div className="live-pill">
          <div className={`live-dot${p.live !== 'off' ? ' ' + p.live : ''}`} />
          <span className="live-txt" style={{
            color: p.live === 'on' ? 'var(--long)' :
                   p.live === 'scan' ? 'var(--gold)' :
                   p.live === 'err' ? 'var(--short)' : 'var(--muted)'
          }}>{p.liveText}</span>
        </div>
        <button
          className={`icon-btn${p.openTradesCount > 0 ? ' active' : ''}`}
          onClick={p.onOpenTrades}
          title="Open trades"
          aria-label="Open trades"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 7h-3V5a2 2 0 0 0-2-2H9a2 2 0 0 0-2 2v2H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zM9 5h6v2H9z" />
            <path d="M2 12h20" />
          </svg>
          {p.openTradesCount > 0 && <span className="badge">{p.openTradesCount}</span>}
        </button>
        <button
          className={`icon-btn${p.notifEnabled ? ' active' : ''}`}
          onClick={p.onToggleNotif}
          title={p.notifEnabled ? 'Notifications ON' : 'Enable notifications'}
          aria-label="Toggle notifications"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
        </button>
        <button
          className="icon-btn"
          onClick={p.onToggleTheme}
          title="Toggle theme"
          aria-label="Toggle theme"
        >
          {p.theme === 'light' ? <SunIcon /> : <MoonIcon />}
        </button>
      </div>
    </header>
  );
}
