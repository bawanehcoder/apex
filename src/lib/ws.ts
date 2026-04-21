// ──────────────────────────────────────────────────────────
// BinanceStream — combined-stream WebSocket with dynamic
// SUBSCRIBE/UNSUBSCRIBE and exponential-backoff reconnect.
//
// Global subs (pushed at connection open, not accounted against
// the 200-stream-per-connection soft limit):
//   - !miniTicker@arr    (all-symbol 24h mini tickers, ~1 Hz)
//   - !markPrice@arr@1s  (all-symbol mark-price + funding, 1 Hz)
//
// Per-symbol subs (added/removed dynamically via setKlineSymbols):
//   - <sym>@kline_15m    (15m candlestick updates)
//
// Binance expires idle connections after 24h; reconnect handler
// re-establishes and re-subscribes everything automatically.
// ──────────────────────────────────────────────────────────

import type { Kline } from './types';

export type WSStatus = 'off' | 'connecting' | 'open' | 'closed' | 'error';

export interface MiniTickerMsg {
  s: string;        // symbol
  c: string;        // close (last)
  o: string;        // open (24h ago)
  h: string;        // high
  l: string;        // low
  v: string;        // volume (base)
  q: string;        // quote volume (USDT)
}

export interface MarkPriceMsg {
  s: string;        // symbol
  r: string;        // funding rate (decimal, not percent)
}

export interface KlineMsg {
  s: string;
  k: {
    t: number;      // open time
    o: string; h: string; l: string; c: string; v: string;
    x: boolean;     // is this candle closed?
  };
}

export interface WSHandlers {
  onMiniTicker?: (t: MiniTickerMsg) => void;
  onMarkPrice?: (m: MarkPriceMsg) => void;
  onKline?: (k: KlineMsg) => void;
  onStatus?: (s: WSStatus) => void;
}

const ENDPOINT = 'wss://fstream.binance.com/stream';
const GLOBAL_STREAMS = ['!miniTicker@arr', '!markPrice@arr@1s'];

export class BinanceStream {
  private ws: WebSocket | null = null;
  private shouldBeOpen = false;
  private klineStreams = new Set<string>();
  private pendingSubs = new Set<string>();
  private pendingUnsubs = new Set<string>();
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private msgId = 1;

  constructor(private handlers: WSHandlers) {}

  start(klineSymbols: string[] = []): void {
    this.shouldBeOpen = true;
    this.klineStreams = new Set(klineSymbols.map(klineStream));
    this.connect();
  }

  stop(): void {
    this.shouldBeOpen = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.handlers.onStatus?.('off');
  }

  /** Diff-subscribe: compute the add/remove set relative to current subs. */
  setKlineSymbols(symbols: string[]): void {
    const next = new Set(symbols.map(klineStream));
    const toAdd: string[] = [];
    const toRemove: string[] = [];
    for (const s of next) if (!this.klineStreams.has(s)) toAdd.push(s);
    for (const s of this.klineStreams) if (!next.has(s)) toRemove.push(s);
    this.klineStreams = next;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      // Not connected yet; new set will be sent on open.
      return;
    }
    if (toAdd.length) this.send({ method: 'SUBSCRIBE', params: toAdd, id: this.msgId++ });
    if (toRemove.length) this.send({ method: 'UNSUBSCRIBE', params: toRemove, id: this.msgId++ });
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  // ── internals ────────────────────────────────────────────

  private connect(): void {
    this.handlers.onStatus?.('connecting');
    const initialStreams = [...GLOBAL_STREAMS, ...this.klineStreams];
    const url = `${ENDPOINT}?streams=${encodeURIComponent(initialStreams.join('/'))}`;

    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.reconnectAttempt = 0;
      this.handlers.onStatus?.('open');
      this.flushPending();
    };
    this.ws.onmessage = (ev) => this.handle(ev.data);
    this.ws.onerror = () => {
      // onclose will fire right after; errors alone don't cause reconnect
      this.handlers.onStatus?.('error');
    };
    this.ws.onclose = () => {
      this.handlers.onStatus?.('closed');
      this.ws = null;
      if (this.shouldBeOpen) this.scheduleReconnect();
    };
  }

  private send(obj: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try { this.ws.send(JSON.stringify(obj)); } catch {}
  }

  private flushPending(): void {
    if (this.pendingSubs.size) {
      this.send({ method: 'SUBSCRIBE', params: [...this.pendingSubs], id: this.msgId++ });
      this.pendingSubs.clear();
    }
    if (this.pendingUnsubs.size) {
      this.send({ method: 'UNSUBSCRIBE', params: [...this.pendingUnsubs], id: this.msgId++ });
      this.pendingUnsubs.clear();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delayMs = Math.min(1000 * Math.pow(2, this.reconnectAttempt), 30000);
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldBeOpen) this.connect();
    }, delayMs);
  }

  private handle(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: { stream?: string; data?: unknown; result?: unknown; id?: number };
    try { msg = JSON.parse(raw); } catch { return; }

    // Responses to SUBSCRIBE/UNSUBSCRIBE come back as {result: null, id}
    if (msg.stream === undefined && 'id' in msg) return;

    const { stream, data } = msg;
    if (!stream || data == null) return;

    if (stream === '!miniTicker@arr') {
      if (!Array.isArray(data)) return;
      const cb = this.handlers.onMiniTicker;
      if (!cb) return;
      for (const t of data as MiniTickerMsg[]) cb(t);
      return;
    }
    if (stream === '!markPrice@arr@1s' || stream === '!markPrice@arr') {
      if (!Array.isArray(data)) return;
      const cb = this.handlers.onMarkPrice;
      if (!cb) return;
      for (const m of data as MarkPriceMsg[]) cb(m);
      return;
    }
    if (stream.endsWith('@kline_15m')) {
      this.handlers.onKline?.(data as KlineMsg);
      return;
    }
  }
}

// ── helpers / transforms ─────────────────────────────────────

function klineStream(sym: string): string {
  return `${sym.toLowerCase()}@kline_15m`;
}

/** Convert a WS miniTicker message into the BinanceTicker shape scoreSymbol expects. */
export function miniTickerToBinanceTicker(m: MiniTickerMsg): import('./types').BinanceTicker {
  const open = parseFloat(m.o);
  const close = parseFloat(m.c);
  const changePct = open > 0 ? ((close - open) / open) * 100 : 0;
  return {
    symbol: m.s,
    lastPrice: m.c,
    priceChangePercent: changePct.toFixed(3),
    quoteVolume: m.q,
    highPrice: m.h,
    lowPrice: m.l,
  };
}

/** Merge a WS kline update into a rolling window of bars (newest-last, max `cap` entries). */
export function mergeKline(existing: Kline[] | undefined, update: KlineMsg['k'], cap = 60): Kline[] {
  const next: Kline = {
    t: update.t,
    o: +update.o,
    h: +update.h,
    l: +update.l,
    c: +update.c,
    v: +update.v,
  };
  if (!existing || existing.length === 0) return [next];
  const last = existing[existing.length - 1];
  if (next.t === last.t) {
    // same candle, in-place replace
    const out = existing.slice();
    out[out.length - 1] = next;
    return out;
  }
  if (next.t > last.t) {
    const out = existing.slice(-(cap - 1));
    out.push(next);
    return out;
  }
  // Older than last — ignore (out of order)
  return existing;
}
