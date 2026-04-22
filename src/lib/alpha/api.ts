// Binance Alpha Market Data API wrappers.
// Docs: https://developers.binance.com/docs/alpha/market-data
//
// Base: https://www.binance.com
// All endpoints are public (no auth), GET-only, return JSON wrapped in
// `{ code, message, success, data }`. Rate limits aren't published; we
// throttle per-symbol calls (klines) with chunk + sleep like the futures
// scanner does.

import type { AlphaToken, Kline } from './types';

const BASE = 'https://www.binance.com';

// Response envelope used by every Alpha endpoint.
interface AlphaEnvelope<T> {
  code: string;
  message: string | null;
  messageDetail: string | null;
  success: boolean;
  data: T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function api<T>(path: string, retries = 3): Promise<T> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(BASE + path, { cache: 'no-store' });
      if (r.ok) {
        const env = (await r.json()) as AlphaEnvelope<T>;
        if (env.success === false) {
          throw new Error(`Alpha API ${env.code}: ${env.message ?? 'unknown'}`);
        }
        return env.data;
      }
      if (r.status === 429) {
        const retryAfter = parseInt(r.headers.get('Retry-After') ?? '') || Math.pow(2, attempt);
        await sleep(Math.min(retryAfter, 30) * 1000);
        continue;
      }
      if (r.status >= 500 && attempt < retries) {
        await sleep(Math.pow(2, attempt) * 500);
        continue;
      }
      throw new Error(`Alpha API ${r.status}: ${path}`);
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(Math.pow(2, attempt) * 500);
    }
  }
  throw new Error(`Alpha API failed after retries: ${path}`);
}

// ── Token list (one call = every Alpha token + snapshot metrics) ──────

interface TokenListEntry {
  tokenId?: string;
  alphaId?: string;
  chainId?: string;
  chainName?: string;
  contractAddress?: string;
  name?: string;
  symbol?: string;
  iconUrl?: string;
  price?: string;
  percentChange24h?: string;
  volume24h?: string;
  marketCap?: string;
  fdv?: string;
  liquidity?: string;
  listingTime?: number;
  listingCex?: boolean;
}

function parseNum(v: string | undefined, fallback = 0): number {
  if (!v) return fallback;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function getAlphaTokens(): Promise<AlphaToken[]> {
  const raw = await api<TokenListEntry[]>(
    '/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list'
  );
  const tokens: AlphaToken[] = [];
  for (const t of raw) {
    const alphaId = t.alphaId ?? t.tokenId;
    if (!alphaId) continue;
    if (!t.symbol) continue;
    const price = parseNum(t.price);
    // Require a live price; otherwise scoring / TA can't produce anything.
    if (!(price > 0)) continue;
    tokens.push({
      alphaId,
      symbol: t.symbol,
      name: t.name ?? t.symbol,
      chainName: t.chainName ?? '',
      iconUrl: t.iconUrl ?? '',
      price,
      percentChange24h: parseNum(t.percentChange24h),
      volume24h: parseNum(t.volume24h),
      marketCap: parseNum(t.marketCap),
      fdv: parseNum(t.fdv),
      liquidity: parseNum(t.liquidity),
      listingTime: t.listingTime ?? 0,
      contractAddress: t.contractAddress,
    });
  }
  return tokens;
}

// ── Klines (per-symbol, batched) ─────────────────────────────────────

// Alpha kline tuple matches spot: [openTime, o, h, l, c, v, closeTime, quoteVol, trades, takerBuyBase, takerBuyQuote, ignore]
type KlineTuple = [number, string, string, string, string, string, ...unknown[]];

export async function getAlphaKlines(
  symbol: string,
  interval: string = '15m',
  limit: number = 60
): Promise<Kline[]> {
  const path = `/bapi/defi/v1/public/alpha-trade/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
  const rows = await api<KlineTuple[]>(path);
  return rows.map((c): Kline => ({
    t: +c[0],
    o: +c[1],
    h: +c[2],
    l: +c[3],
    c: +c[4],
    v: +c[5],
  }));
}

export async function getAlphaKlinesBatch(
  syms: string[],
  interval: string = '15m',
  limit: number = 60
): Promise<Record<string, Kline[]>> {
  const out: Record<string, Kline[]> = {};
  const CHUNK = 20; // smaller than futures — Alpha endpoint is per-symbol
  for (let i = 0; i < syms.length; i += CHUNK) {
    const chunk = syms.slice(i, i + CHUNK);
    const results = await Promise.allSettled(
      chunk.map((s) => getAlphaKlines(s, interval, limit).then((k) => ({ s, k })))
    );
    results.forEach((r) => { if (r.status === 'fulfilled') out[r.value.s] = r.value.k; });
    if (i + CHUNK < syms.length) await sleep(250);
  }
  return out;
}

// ── Builder helpers ──────────────────────────────────────────────────

/** Standard symbol pairing: alphaId + "USDT". Used across ticker/klines. */
export function pairSymbol(alphaId: string): string {
  return `${alphaId}USDT`;
}
