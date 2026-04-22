import type { Signal } from './types';

export interface AdvicePayload {
  sym: string;
  dir: 'long' | 'short';
  score: number;
  tier: 'GOD' | 'ELITE' | 'GOOD';
  price: number;
  change: number;
  fr: number;
  oiChange: number;
  pricePos: number;
  rsi: number | null;
  volumeM: number;
  signals: string[];
  source?: 'futures' | 'alpha';
  tokenName?: string;
  liquidityM?: number;
  mcapM?: number;
  fdvM?: number;
  listingAgeDays?: number;
  volExpansion?: number;
}

export interface AdviceResponse {
  advice: string;
  cached: boolean;
  model: string;
}

export interface AdviceErrorBody {
  error: string;
  message?: string;
  status?: number;
}

export function signalToPayload(d: Signal): AdvicePayload {
  // Dedupe pill texts and cap — keeps the prompt short
  const unique = [...new Set(d.signals.map((s) => s.x))].slice(0, 8);
  const base: AdvicePayload = {
    sym: d.sym,
    dir: d.dir,
    score: d.score,
    tier: d.tier,
    price: d.price,
    change: d.change,
    fr: d.fr,
    oiChange: d.oiChange,
    pricePos: d.pricePos,
    rsi: d.rsiVal,
    volumeM: d.vol24 / 1e6,
    signals: unique,
  };
  if (d.source === 'alpha') {
    base.source = 'alpha';
    if (d.tokenName) base.tokenName = d.tokenName;
    if (d.liquidity != null) base.liquidityM = d.liquidity / 1e6;
    if (d.mcap != null) base.mcapM = d.mcap / 1e6;
    if (d.fdv != null) base.fdvM = d.fdv / 1e6;
    if (d.listingTime) {
      base.listingAgeDays = (Date.now() - d.listingTime) / (24 * 60 * 60 * 1000);
    }
    if (d.volExpansion != null) base.volExpansion = d.volExpansion;
  }
  return base;
}

export async function fetchAdvice(payload: AdvicePayload): Promise<AdviceResponse> {
  const res = await fetch('/api/advice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let body: AdviceErrorBody;
    try {
      body = (await res.json()) as AdviceErrorBody;
    } catch {
      throw new Error(`HTTP ${res.status}`);
    }
    if (body.error === 'missing_api_key') {
      throw new Error(body.message || 'API key missing');
    }
    const msg = body.message ? `${body.error}: ${body.message}` : body.error;
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return (await res.json()) as AdviceResponse;
}
