import type { BinanceTicker, Kline } from './types';

const BASE = 'https://fapi.binance.com';

export const EXCLUDED = new Set([
  'BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT',
  'USDCUSDT', 'BUSDUSDT', 'TUSDUSDT', 'DAIUSDT', 'FDUSDUSDT',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Fetches a Binance Futures endpoint with retry + backoff.
 * Honors Retry-After on 429/418, retries 5xx with exponential backoff.
 */
async function api<T>(path: string, retries = 3): Promise<T> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(BASE + path, { cache: 'no-store' });
      if (r.ok) return (await r.json()) as T;
      if (r.status === 429 || r.status === 418) {
        const retryAfter = parseInt(r.headers.get('Retry-After') ?? '') || Math.pow(2, attempt);
        await sleep(Math.min(retryAfter, 30) * 1000);
        continue;
      }
      if (r.status >= 500 && attempt < retries) {
        await sleep(Math.pow(2, attempt) * 500);
        continue;
      }
      throw new Error(`API ${r.status}: ${path}`);
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(Math.pow(2, attempt) * 500);
    }
  }
  throw new Error(`API failed after retries: ${path}`);
}

interface ExchangeInfoSymbol {
  symbol: string;
  contractType: string;
  quoteAsset: string;
  status: string;
}
interface ExchangeInfoResponse { symbols: ExchangeInfoSymbol[]; }

export async function getSymbols(): Promise<string[]> {
  const d = await api<ExchangeInfoResponse>('/fapi/v1/exchangeInfo');
  return d.symbols
    .filter((s) => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.status === 'TRADING')
    .map((s) => s.symbol)
    .filter((s) => !EXCLUDED.has(s));
}

export async function getTickers24h(): Promise<Record<string, BinanceTicker>> {
  const data = await api<BinanceTicker[]>('/fapi/v1/ticker/24hr');
  const m: Record<string, BinanceTicker> = {};
  data.forEach((t) => { m[t.symbol] = t; });
  return m;
}

interface PremiumIndexEntry { symbol: string; lastFundingRate: string; }

export async function getFundingRates(): Promise<Record<string, number>> {
  const data = await api<PremiumIndexEntry[]>('/fapi/v1/premiumIndex');
  const m: Record<string, number> = {};
  data.forEach((t) => { m[t.symbol] = parseFloat(t.lastFundingRate) * 100; });
  return m;
}

interface OIEntry { openInterest: string; }

export async function getOIBatch(syms: string[]): Promise<Record<string, number>> {
  const m: Record<string, number> = {};
  const CHUNK = 50;
  for (let i = 0; i < syms.length; i += CHUNK) {
    const chunk = syms.slice(i, i + CHUNK);
    const results = await Promise.allSettled(
      chunk.map((s) =>
        api<OIEntry>(`/fapi/v1/openInterest?symbol=${s}`).then((d) => ({ s, oi: parseFloat(d.openInterest) }))
      )
    );
    results.forEach((r) => { if (r.status === 'fulfilled') m[r.value.s] = r.value.oi; });
    if (i + CHUNK < syms.length) await sleep(150);
  }
  return m;
}

// Binance kline tuple: [openTime, o, h, l, c, v, closeTime, quoteVol, trades, takerBuyBase, takerBuyQuote, ignore]
type KlineTuple = [number, string, string, string, string, string, ...unknown[]];

/**
 * Fetch klines for a single symbol. Used for the BTC macro-trend filter
 * without pulling in the batched helper's chunking overhead.
 */
export async function getKlines(
  symbol: string,
  interval: string = '15m',
  limit: number = 60
): Promise<Kline[]> {
  const d = await api<KlineTuple[]>(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  return d.map((c): Kline => ({
    t: +c[0], o: +c[1], h: +c[2], l: +c[3], c: +c[4], v: +c[5],
  }));
}

export async function getKlinesBatch(
  syms: string[],
  interval: string = '15m',
  limit: number = 60
): Promise<Record<string, Kline[]>> {
  const m: Record<string, Kline[]> = {};
  const CHUNK = 40;
  for (let i = 0; i < syms.length; i += CHUNK) {
    const chunk = syms.slice(i, i + CHUNK);
    const results = await Promise.allSettled(
      chunk.map((s) =>
        api<KlineTuple[]>(`/fapi/v1/klines?symbol=${s}&interval=${interval}&limit=${limit}`).then((d) => ({
          s,
          k: d.map((c): Kline => ({
            t: +c[0],
            o: +c[1],
            h: +c[2],
            l: +c[3],
            c: +c[4],
            v: +c[5],
          })),
        }))
      )
    );
    results.forEach((r) => { if (r.status === 'fulfilled') m[r.value.s] = r.value.k; });
    if (i + CHUNK < syms.length) await sleep(200);
  }
  return m;
}
