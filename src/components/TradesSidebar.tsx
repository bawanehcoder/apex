'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Signal, Trade, TradeStatus } from '@/lib/types';
import { tradeStats } from '@/lib/trades';
import { fmtPrice, timeAgo } from '@/lib/format';
import { KEYS, loadString, saveString } from '@/lib/storage';

type TabKey = 'all' | 'open' | 'target' | 'trail' | 'stop' | 'expired';
type SortKey = 'recent' | 'pnl' | 'r' | 'sym';

const SORT_LABELS: Record<SortKey, string> = {
  recent: 'Recent',
  pnl: 'P&L %',
  r: 'R-multiple',
  sym: 'Symbol',
};

interface Props {
  open: boolean;
  trades: Trade[];
  signals: { long: Signal[]; short: Signal[] };
  onClose: () => void;
  onCancel: (id: string) => void;
  onClearClosed: () => void;
  /** Optional per-source storage key overrides (used by the Alpha page). */
  collapsedKey?: string;
  sortKey?: string;
  /** Optional human label for a symbol (default strips "USDT"). */
  labelOf?: (sym: string) => string;
  /** Optional title shown at the top of the sidebar. */
  title?: string;
  /** Called when user clicks a closed trade to open the post-mortem modal. */
  onOpenPostMortem?: (trade: Trade) => void;
}

export function TradesSidebar({
  open, trades, signals, onClose, onCancel, onClearClosed,
  collapsedKey, sortKey, labelOf, title, onOpenPostMortem,
}: Props) {
  const [tab, setTab] = useState<TabKey>('all');
  const [sort, setSort] = useState<SortKey>('recent');
  const [collapsed, setCollapsed] = useState<boolean>(false);

  const collapsedStorageKey = collapsedKey ?? KEYS.SIDEBAR_COLLAPSED;
  const sortStorageKey = sortKey ?? KEYS.TRADES_SORT;
  const labelFn = labelOf ?? ((s: string) => s.replace('USDT', ''));
  const panelTitle = title ?? 'Trades';

  // Hydrate + persist collapsed preference
  useEffect(() => {
    setCollapsed(loadString(collapsedStorageKey, '0') === '1');
    const savedSort = loadString(sortStorageKey, 'recent');
    if (savedSort === 'recent' || savedSort === 'pnl' || savedSort === 'r' || savedSort === 'sym') {
      setSort(savedSort);
    }
  }, [collapsedStorageKey, sortStorageKey]);
  useEffect(() => {
    saveString(collapsedStorageKey, collapsed ? '1' : '0');
  }, [collapsed, collapsedStorageKey]);
  useEffect(() => {
    saveString(sortStorageKey, sort);
  }, [sort, sortStorageKey]);

  const stats = useMemo(() => tradeStats(trades), [trades]);

  const openSignalMap = useMemo(() => {
    const m = new Map<string, Signal>();
    [...signals.long, ...signals.short].forEach((s) => m.set(s.sym, s));
    return m;
  }, [signals]);

  const filtered = useMemo(() => {
    let list = [...trades];
    if (tab === 'open')    list = list.filter((t) => t.status === 'open');
    if (tab === 'target')  list = list.filter((t) => t.status === 'target');
    if (tab === 'trail')   list = list.filter((t) => t.status === 'trail');
    if (tab === 'stop')    list = list.filter((t) => t.status === 'stop');
    if (tab === 'expired') list = list.filter((t) => t.status === 'expired' || t.status === 'cancelled');

    // Pull a price reference for open trades so PnL/R can be sorted live
    const pnlOf = (t: Trade): number | null => {
      if (t.pnlPct != null) return t.pnlPct;
      const live = openSignalMap.get(t.sym)?.price;
      if (live == null) return null;
      const delta = t.dir === 'long' ? live - t.entry : t.entry - live;
      return (delta / t.entry) * 100;
    };
    const rOf = (t: Trade): number | null => {
      if (t.rMult != null) return t.rMult;
      const live = openSignalMap.get(t.sym)?.price;
      if (live == null) return null;
      const delta = t.dir === 'long' ? live - t.entry : t.entry - live;
      const risk = Math.abs(t.entry - t.stop);
      return risk > 0 ? delta / risk : 0;
    };

    list.sort((a, b) => {
      switch (sort) {
        case 'pnl': {
          const av = pnlOf(a) ?? -Infinity;
          const bv = pnlOf(b) ?? -Infinity;
          return bv - av;
        }
        case 'r': {
          const av = rOf(a) ?? -Infinity;
          const bv = rOf(b) ?? -Infinity;
          return bv - av;
        }
        case 'sym':
          return a.sym.localeCompare(b.sym);
        case 'recent':
        default:
          if (a.status === 'open' && b.status !== 'open') return -1;
          if (a.status !== 'open' && b.status === 'open') return 1;
          return (b.closedAt ?? b.openedAt) - (a.closedAt ?? a.openedAt);
      }
    });
    return list;
  }, [trades, tab, sort, openSignalMap]);

  const tabs: TabKey[] = ['all', 'open', 'target', 'trail', 'stop', 'expired'];

  const handleClear = () => {
    if (!window.confirm('Clear all closed trades? Open trades will be kept.')) return;
    onClearClosed();
  };
  const handleCancel = (id: string, sym: string) => {
    if (!window.confirm(`Cancel tracking ${labelFn(sym)}?`)) return;
    onCancel(id);
  };

  const cls = ['trades-sidebar'];
  if (open) cls.push('open');
  if (collapsed) cls.push('collapsed');

  return (
    <aside className={cls.join(' ')} aria-hidden={!open}>
      {collapsed ? (
        <CollapsedRail
          stats={stats}
          onExpand={() => setCollapsed(false)}
          onClose={onClose}
        />
      ) : (
        <div className="sb-body">
          <div className="sb-head">
            <div className="sb-title-group">
              <button
                className="sb-icon-btn"
                onClick={() => setCollapsed(true)}
                title="Collapse"
                aria-label="Collapse sidebar"
              >
                <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <div className="sb-title">{panelTitle}</div>
            </div>
            <button className="sb-icon-btn" onClick={onClose} title="Close" aria-label="Close">
              <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          <div className="sb-stats">
            <div className="sb-stat"><div className="sb-stat-lbl">Open</div><div className="sb-stat-val acc">{stats.open}</div></div>
            <div className="sb-stat"><div className="sb-stat-lbl">Wins</div><div className="sb-stat-val long">{stats.wins}</div></div>
            <div className="sb-stat"><div className="sb-stat-lbl">Losses</div><div className="sb-stat-val short">{stats.losses}</div></div>
            <div className="sb-stat"><div className="sb-stat-lbl">Win %</div><div className={`sb-stat-val ${stats.winRate >= 50 ? 'long' : 'short'}`}>{stats.closed > 0 ? `${stats.winRate.toFixed(0)}%` : '—'}</div></div>
            <div className="sb-stat"><div className="sb-stat-lbl">R</div><div className={`sb-stat-val ${stats.totalR >= 0 ? 'long' : 'short'}`}>{stats.closed > 0 ? `${stats.totalR >= 0 ? '+' : ''}${stats.totalR.toFixed(1)}` : '—'}</div></div>
          </div>

          <div className="sb-tabs">
            {tabs.map((t) => (
              <button
                key={t}
                className={`sb-tab${tab === t ? ' active' : ''}`}
                onClick={() => setTab(t)}
              >
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>

          <div className="sb-toolbar">
            <label className="sb-sort">
              <span className="sb-sort-lbl">Sort</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
              >
                {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                  <option key={k} value={k}>{SORT_LABELS[k]}</option>
                ))}
              </select>
            </label>
            <button className="sb-clear" onClick={handleClear} title="Clear closed trades">Clear</button>
          </div>

          {filtered.length === 0 ? (
            <div className="sb-empty">
              <div className="sb-empty-icon">◻</div>
              No trades in this view.
            </div>
          ) : (
            <div className="sb-list">
              {filtered.map((t) => (
                <TradeRow
                  key={t.id}
                  trade={t}
                  currentPrice={openSignalMap.get(t.sym)?.price}
                  label={labelFn(t.sym)}
                  onCancel={() => handleCancel(t.id, t.sym)}
                  onClick={t.status !== 'open' && onOpenPostMortem ? () => onOpenPostMortem(t) : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

function CollapsedRail({
  stats,
  onExpand,
  onClose,
}: {
  stats: ReturnType<typeof tradeStats>;
  onExpand: () => void;
  onClose: () => void;
}) {
  return (
    <div className="sb-rail">
      <button
        className="sb-rail-toggle"
        onClick={onExpand}
        title="Expand trades"
        aria-label="Expand sidebar"
      >
        <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </button>

      <div className="sb-rail-stack">
        <div className="sb-rail-stat" title={`${stats.open} open trades`}>
          <div className="sb-rail-val acc">{stats.open}</div>
          <div className="sb-rail-lbl">Open</div>
        </div>
        <div className="sb-rail-stat" title={`${stats.wins} wins`}>
          <div className="sb-rail-val long">{stats.wins}</div>
          <div className="sb-rail-lbl">W</div>
        </div>
        <div className="sb-rail-stat" title={`${stats.losses} losses`}>
          <div className="sb-rail-val short">{stats.losses}</div>
          <div className="sb-rail-lbl">L</div>
        </div>
        <div className="sb-rail-stat" title={stats.closed > 0 ? `${stats.winRate.toFixed(0)}% win rate` : 'No closed trades yet'}>
          <div className={`sb-rail-val ${stats.closed > 0 && stats.winRate >= 50 ? 'long' : stats.closed > 0 ? 'short' : 'muted'}`}>
            {stats.closed > 0 ? `${stats.winRate.toFixed(0)}%` : '—'}
          </div>
          <div className="sb-rail-lbl">Win</div>
        </div>
        <div className="sb-rail-stat" title={stats.closed > 0 ? `Total R-multiple: ${stats.totalR.toFixed(2)}` : 'No closed trades yet'}>
          <div className={`sb-rail-val ${stats.totalR >= 0 ? 'long' : 'short'}`}>
            {stats.closed > 0 ? `${stats.totalR >= 0 ? '+' : ''}${stats.totalR.toFixed(1)}` : '—'}
          </div>
          <div className="sb-rail-lbl">R</div>
        </div>
      </div>

      <button
        className="sb-rail-close"
        onClick={onClose}
        title="Close trades panel"
        aria-label="Close"
      >
        <svg viewBox="0 0 24 24" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}

function TradeRow({
  trade: t,
  currentPrice,
  label,
  onCancel,
  onClick,
}: {
  trade: Trade;
  currentPrice: number | undefined;
  label: string;
  onCancel: () => void;
  onClick?: () => void;
}) {
  const isL = t.dir === 'long';
  const priceForPnl = t.closedPrice ?? currentPrice;
  let pnl: number | null = t.pnlPct ?? null;
  let rMult: number | null = t.rMult ?? null;
  if (pnl == null && priceForPnl != null) {
    const delta = isL ? priceForPnl - t.entry : t.entry - priceForPnl;
    pnl = (delta / t.entry) * 100;
    // R is defined off the *original* stop distance so rMult stays comparable
    // across trades — even when trailing has moved the active stop up.
    const risk = Math.abs(t.entry - t.stop);
    rMult = risk > 0 ? delta / risk : 0;
  }
  const pnlCls = pnl == null ? 'neutral' : pnl > 0 ? 'pos' : 'neg';
  const pnlTxt = pnl == null ? '—' : `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}%`;
  const rTxt = rMult == null ? '' : `R ${rMult >= 0 ? '+' : ''}${rMult.toFixed(2)}`;
  const statusLabel = statusLabelFor(t.status);
  const statusCls = `status-${t.status === 'cancelled' ? 'cancelled' : t.status}`;
  const timeTxt = t.status === 'open' ? `Opened ${timeAgo(t.openedAt)}` : `Closed ${timeAgo(t.closedAt ?? t.openedAt)}`;

  return (
    <div
      className={`sb-row ${t.dir} ${t.status}${onClick ? ' clickable' : ''}`}
      onClick={onClick}
      title={onClick ? 'Click for post-mortem' : undefined}
    >
      <div className="sb-row-head">
        <div className="sb-row-sym">{label}</div>
        <div className={`sb-row-dir ${t.dir}`}>{isL ? '▲ LONG' : '▼ SHORT'}</div>
        <div className={`sb-row-status ${statusCls}`}>{statusLabel}</div>
      </div>
      <div className="sb-row-levels">
        <span><b>Entry</b><i>${fmtPrice(t.entry)}</i></span>
        <span>
          <b>Stop</b>
          <i className="stp">
            ${fmtPrice(t.trailedStop != null && t.trailedStop !== t.stop ? t.trailedStop : t.stop)}
            {t.trailedStop != null && t.trailedStop !== t.stop && (
              <span className="trail-badge" title={`Trailed from ${fmtPrice(t.stop)}`}> ↑</span>
            )}
          </i>
        </span>
        <span><b>Target</b><i className="tgt">${fmtPrice(t.target)}</i></span>
        {t.status === 'open' && currentPrice != null && (
          <span><b>Now</b><i>${fmtPrice(currentPrice)}</i></span>
        )}
        {t.closedPrice != null && (
          <span><b>Exit</b><i>${fmtPrice(t.closedPrice)}</i></span>
        )}
      </div>
      <div className="sb-row-foot">
        <div className={`sb-row-pnl ${pnlCls}`}>
          {pnlTxt}
          {rTxt && <span className="sb-row-pnl-r">{rTxt}</span>}
        </div>
        <div className="sb-row-time">{timeTxt}</div>
        {t.status === 'open' && (
          <button className="sb-row-cancel" onClick={(e) => { e.stopPropagation(); onCancel(); }}>Cancel</button>
        )}
      </div>
    </div>
  );
}

function statusLabelFor(status: TradeStatus): string {
  switch (status) {
    case 'open': return 'Open';
    case 'target': return '🎯 Target';
    case 'trail': return '🪃 Trail';
    case 'stop': return '🛑 Stop';
    case 'cancelled': return 'Cancelled';
    case 'expired': return 'Expired';
  }
}
