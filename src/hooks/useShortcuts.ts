'use client';

// Keyboard shortcuts — single & chord. Each page passes an optional set
// of callbacks for the context-sensitive ones (toggleStartStop on scanner
// pages, focusSearch where there's a search input).
//
// Chords: press `g`, then within 1.5s press `s` to go to Stats, `t` for
// Trades sidebar, `a` for Alpha, `f` for Futures.

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

export interface ShortcutHandlers {
  toggleStartStop?: () => void;
  focusSearch?: () => void;
  openTrades?: () => void;
  showHelp?: () => void;
}

export function useShortcuts(h: ShortcutHandlers): void {
  const router = useRouter();
  const chordActiveRef = useRef<number | null>(null);

  useEffect(() => {
    const isEditable = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      return false;
    };

    const onKey = (e: KeyboardEvent) => {
      // Let the user type freely in inputs. Escape is handled by the
      // individual modal/sidebar components.
      if (isEditable(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // ── Chord-mode second key ───────────────────────────────
      if (chordActiveRef.current && Date.now() - chordActiveRef.current < 1500) {
        chordActiveRef.current = null;
        switch (e.key.toLowerCase()) {
          case 's': e.preventDefault(); router.push('/stats'); return;
          case 'a': e.preventDefault(); router.push('/alpha'); return;
          case 'f': e.preventDefault(); router.push('/');      return;
          case 'b': e.preventDefault(); router.push('/backtest'); return;
          case 't': e.preventDefault(); h.openTrades?.();      return;
          default: return;
        }
      }

      // ── Single-key shortcuts ────────────────────────────────
      switch (e.key) {
        case '/':
          if (h.focusSearch) { e.preventDefault(); h.focusSearch(); }
          return;
        case 's':
        case 'S':
          if (h.toggleStartStop) { e.preventDefault(); h.toggleStartStop(); }
          return;
        case '?':
          if (h.showHelp) { e.preventDefault(); h.showHelp(); }
          return;
        case 'g':
        case 'G':
          e.preventDefault();
          chordActiveRef.current = Date.now();
          return;
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [h, router]);
}

export const SHORTCUT_HELP: Array<{ keys: string; desc: string }> = [
  { keys: 's',   desc: 'Start / Stop scanner' },
  { keys: '/',   desc: 'Focus search' },
  { keys: 'g f', desc: 'Go to Futures' },
  { keys: 'g a', desc: 'Go to Alpha Spot' },
  { keys: 'g s', desc: 'Go to Edge Report' },
  { keys: 'g b', desc: 'Go to Backtest' },
  { keys: 'g t', desc: 'Open Trades sidebar' },
  { keys: 'Esc', desc: 'Close modals / sidebar' },
  { keys: '⌘/Ctrl-K', desc: 'Quick-open trades' },
  { keys: '⌘/Ctrl-J', desc: 'Toggle theme' },
  { keys: '?',   desc: 'Show this help' },
];
