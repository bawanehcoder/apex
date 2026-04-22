'use client';

import type { AdviceEntry, Signal, Trade } from '@/lib/types';
import { SignalCard } from './SignalCard';

interface Props {
  dir: 'long' | 'short';
  signals: Signal[];
  count: number;
  watch: Set<string>;
  trades: Trade[];
  showWatchedSection: boolean;
  onOpen: (sym: string) => void;
  onToggleWatch: (sym: string) => void;
  onTrack: (signal: Signal) => void;
  onOpenTrades: () => void;
  advice: Record<string, AdviceEntry>;
  /** Per-symbol funding/OI history for the sparkline (futures only). */
  history?: Record<string, Array<{ t: number; fr: number; oi: number }>>;
  onRequestAdvice: (d: Signal, force?: boolean) => Promise<void>;
}

export function SignalColumn({
  dir, signals, count, watch, trades, showWatchedSection, onOpen, onToggleWatch, onTrack, onOpenTrades, advice, history, onRequestAdvice,
}: Props) {
  const title = dir === 'long' ? 'Long Setups' : 'Short Setups';
  const icon = dir === 'long' ? '▲' : '▼';
  const cls = dir === 'long' ? 'L' : 'S';

  const pinned = showWatchedSection ? signals.filter((d) => watch.has(d.sym)) : [];
  const rest = showWatchedSection ? signals.filter((d) => !watch.has(d.sym)) : signals;

  const openTradeFor = (sym: string): Trade | null =>
    trades.find((t) => t.sym === sym && t.status === 'open') ?? null;

  let rank = 1;

  return (
    <div className="col">
      <div className="col-hdr">
        <div className={`col-title ${cls}`}>{title}</div>
        <div className="col-cnt">{count > 0 ? `${count} signals` : '—'}</div>
      </div>
      {signals.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">{icon}</div>
          <div className="empty-txt">
            {dir === 'long' ? 'Start the scan to see long setups' : 'Start the scan to see short setups'}
          </div>
        </div>
      ) : (
        <>
          {pinned.length > 0 && (
            <>
              <div className="watched-section-lbl">Watchlist</div>
              {pinned.map((d) => (
                <SignalCard
                  key={d.sym}
                  signal={d}
                  rank={rank++}
                  watched
                  openTrade={openTradeFor(d.sym)}
                  onOpen={onOpen}
                  onToggleWatch={onToggleWatch}
                  onTrack={onTrack}
                  onOpenTrades={onOpenTrades}
                  advice={advice[d.sym]}
                  history={history?.[d.sym]}
                  onRequestAdvice={onRequestAdvice}
                />
              ))}
            </>
          )}
          {rest.map((d) => (
            <SignalCard
              key={d.sym}
              signal={d}
              rank={rank++}
              watched={watch.has(d.sym)}
              openTrade={openTradeFor(d.sym)}
              onOpen={onOpen}
              onToggleWatch={onToggleWatch}
              onTrack={onTrack}
              onOpenTrades={onOpenTrades}
              advice={advice[d.sym]}
              onRequestAdvice={onRequestAdvice}
            />
          ))}
        </>
      )}
    </div>
  );
}
