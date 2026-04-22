// Trade ledger import/export.
//
// CSV is one-way (for spreadsheets + tax). JSON import is the only path
// back in, since it preserves per-engine snapshots / trailing state which
// CSV can't round-trip without bloat.

import { KEYS, loadJSON, saveJSON } from './storage';
import { trimTrades } from './trades';
import type { Trade } from './types';

const CSV_COLUMNS: Array<keyof Trade> = [
  'id', 'sym', 'dir', 'tier', 'status', 'source',
  'entry', 'stop', 'target', 'trailedStop', 'highWater',
  'openedAt', 'closedAt', 'closedPrice',
  'openScore', 'enginesAgreeAtOpen',
  'pnlPct', 'rMult', 'autoTracked',
];

function escapeCsv(v: unknown): string {
  if (v == null) return '';
  const s = typeof v === 'number' ? String(v) : String(v);
  // Quote if it contains comma, quote, or newline.
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function tradesToCsv(trades: Trade[]): string {
  const header = CSV_COLUMNS.join(',');
  const rows = trades.map((t) =>
    CSV_COLUMNS.map((col) => {
      const v = t[col];
      if (col === 'openedAt' || col === 'closedAt') {
        return v ? new Date(v as number).toISOString() : '';
      }
      return escapeCsv(v);
    }).join(','),
  );
  return [header, ...rows].join('\n');
}

/** Download a string as a file (browser only). */
export function downloadFile(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Collect trades from both ledgers, tagging source if missing. */
export function collectAllTrades(): Trade[] {
  const fut = loadJSON<Trade[]>(KEYS.TRADES, []).map((t) => ({ ...t, source: t.source ?? ('futures' as const) }));
  const alp = loadJSON<Trade[]>(KEYS.ALPHA_TRADES, []).map((t) => ({ ...t, source: t.source ?? ('alpha' as const) }));
  return [...fut, ...alp];
}

export function exportTradesCsv(): void {
  const all = collectAllTrades();
  const csv = tradesToCsv(all);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(`apex-trades-${stamp}.csv`, csv, 'text/csv');
}

export function exportTradesJson(): void {
  const all = collectAllTrades();
  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(`apex-trades-${stamp}.json`, JSON.stringify({ trades: all, exportedAt: Date.now() }, null, 2), 'application/json');
}

/**
 * Import trades from a JSON blob. Merges with existing ledger — same id
 * means same trade (last-writer-wins). Returns per-source counts added.
 */
export function importTradesJson(text: string): { futures: number; alpha: number; skipped: number } {
  const parsed = JSON.parse(text) as { trades?: Trade[] };
  if (!parsed || !Array.isArray(parsed.trades)) throw new Error('Malformed JSON — expected { trades: [...] }');
  const incoming = parsed.trades;

  const fut = loadJSON<Trade[]>(KEYS.TRADES, []);
  const alp = loadJSON<Trade[]>(KEYS.ALPHA_TRADES, []);
  const futById = new Map(fut.map((t) => [t.id, t]));
  const alpById = new Map(alp.map((t) => [t.id, t]));

  let futAdded = 0, alpAdded = 0, skipped = 0;
  for (const t of incoming) {
    if (!t || typeof t.id !== 'string' || typeof t.sym !== 'string') { skipped++; continue; }
    const src = t.source ?? 'futures';
    if (src === 'alpha') {
      if (!alpById.has(t.id)) { alpAdded++; }
      alpById.set(t.id, t);
    } else {
      if (!futById.has(t.id)) { futAdded++; }
      futById.set(t.id, t);
    }
  }
  saveJSON(KEYS.TRADES, trimTrades([...futById.values()]));
  saveJSON(KEYS.ALPHA_TRADES, trimTrades([...alpById.values()]));
  return { futures: futAdded, alpha: alpAdded, skipped };
}
