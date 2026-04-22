// Daily drawdown circuit breaker. Once today's realised R (sum of rMult
// across trades closed since local-midnight) drops at or below the
// threshold, auto-track is disabled for the rest of the calendar day.
//
// State persistence: we record the calendar day the breaker tripped in
// localStorage so a page reload doesn't reset it. A new day resets it
// automatically.

import { KEYS, loadString, saveString } from './storage';
import type { Trade } from './types';

function todayKey(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
}

export function dailyRealisedR(trades: Trade[]): number {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const since = dayStart.getTime();
  return trades
    .filter((t) => (t.closedAt ?? 0) >= since && (t.status !== 'open'))
    .reduce((s, t) => s + (t.rMult ?? 0), 0);
}

export function isBreakerTripped(): boolean {
  return loadString(KEYS.BREAKER_TRIPPED, '') === todayKey();
}

/** Evaluate and update the tripped-today flag. Returns true if tripped. */
export function evaluateBreaker(trades: Trade[], thresholdR: number): boolean {
  // A positive threshold is nonsensical — breaker only arms on losses.
  if (!Number.isFinite(thresholdR) || thresholdR >= 0) return isBreakerTripped();
  const today = todayKey();
  const saved = loadString(KEYS.BREAKER_TRIPPED, '');
  if (saved && saved !== today) {
    // Stale entry from a previous day — clear it.
    saveString(KEYS.BREAKER_TRIPPED, '');
  } else if (saved === today) {
    return true;
  }
  if (dailyRealisedR(trades) <= thresholdR) {
    saveString(KEYS.BREAKER_TRIPPED, today);
    return true;
  }
  return false;
}

/** Manually clear the tripped flag (user override). */
export function resetBreaker(): void {
  saveString(KEYS.BREAKER_TRIPPED, '');
}
