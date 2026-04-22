// Server-side proxy to Groq. API key stays on the server; the client
// never sees it. Response is cached in-memory for TTL to avoid burning
// the free tier on repeat opens of the same modal.

import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

interface AdviceRequest {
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
  // Alpha-spot extras (all optional — futures clients omit them)
  source?: 'futures' | 'alpha';
  tokenName?: string;
  liquidityM?: number;
  mcapM?: number;
  fdvM?: number;
  listingAgeDays?: number;
  volExpansion?: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const MODEL = 'llama-3.3-70b-versatile';

const cache = new Map<string, { advice: string; ts: number }>();

function cacheKey(r: AdviceRequest): string {
  // Bucket score to nearest 5 so minor fluctuations hit the cache
  const scoreBucket = Math.round(r.score / 5) * 5;
  return `${r.sym}|${r.dir}|${scoreBucket}|${r.tier}`;
}

const SYSTEM_PROMPT_FUTURES = `You are a professional quantitative analyst for crypto perpetual futures, speaking to an experienced trader. Output a concise English analysis (3–4 short sentences only, no legal disclaimers, no emoji). Cover:
1) Directional bias and the two strongest data points supporting it.
2) The confirmation to wait for before entry (specific price action or indicator flip).
3) The single most important invalidation (break level or Funding/OI shift).
Be direct and decisive. Avoid hedging language.`;

const SYSTEM_PROMPT_ALPHA = `You are a quantitative analyst for the Binance Alpha market (recently discovered tokens, thin-to-medium liquidity, elevated risk). Output a concise English analysis (3–4 short sentences, no legal disclaimers, no emoji). Cover:
1) Directional bias (long/short) and the two strongest data points — emphasise liquidity, MCap/FDV ratio, and listing age.
2) What to wait for before entry (volume breakout or trend confirmation).
3) The biggest risk (thin liquidity, high FDV, supply unlock, volume collapse).
Be direct and decisive.`;

function displayName(r: AdviceRequest): string {
  if (r.source === 'alpha') return r.tokenName || r.sym;
  return r.sym.replace('USDT', '');
}

function buildUserPrompt(r: AdviceRequest): string {
  const sym = displayName(r);
  const dirTxt = r.dir === 'long' ? 'LONG' : 'SHORT';
  const quote = r.source === 'alpha' ? ' (Binance Alpha)' : '/USDT';
  const lines = [
    `Symbol: ${sym}${quote}`,
    `Setup: ${dirTxt} · score ${r.score}/100 (${r.tier})`,
    `Price: $${r.price}`,
    `24h change: ${r.change.toFixed(2)}%`,
  ];
  if (r.source === 'alpha') {
    if (r.liquidityM != null) lines.push(`Liquidity: $${r.liquidityM.toFixed(2)}M`);
    if (r.mcapM != null && r.fdvM != null && r.fdvM > 0) {
      lines.push(`MCap: $${r.mcapM.toFixed(1)}M · FDV: $${r.fdvM.toFixed(1)}M · ratio ${((r.mcapM / r.fdvM) * 100).toFixed(0)}%`);
    }
    if (r.listingAgeDays != null) lines.push(`Listing age: ${r.listingAgeDays.toFixed(1)} days`);
    if (r.volExpansion != null) lines.push(`Volume expansion vs 20-bar: ×${r.volExpansion.toFixed(2)}`);
  } else {
    lines.push(`Funding Rate: ${r.fr.toFixed(4)}%`);
    lines.push(`OI Change: ${r.oiChange.toFixed(2)}%`);
  }
  lines.push(`Price position in 24h range: ${r.pricePos.toFixed(0)}%`);
  if (r.rsi != null) lines.push(`RSI (15m): ${r.rsi.toFixed(0)}`);
  lines.push(`24h volume: $${r.volumeM.toFixed(1)}M`);
  if (r.signals.length) lines.push(`Active signals: ${r.signals.join(', ')}`);
  return lines.join('\n');
}

function validate(body: unknown): AdviceRequest | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.sym !== 'string' || !b.sym.endsWith('USDT')) return null;
  if (b.dir !== 'long' && b.dir !== 'short') return null;
  if (typeof b.score !== 'number') return null;
  if (b.tier !== 'GOD' && b.tier !== 'ELITE' && b.tier !== 'GOOD') return null;
  if (b.source != null && b.source !== 'futures' && b.source !== 'alpha') return null;
  return body as AdviceRequest;
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: 'missing_api_key', message: 'Set GROQ_API_KEY in apex-next/.env.local' },
      { status: 503 }
    );
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }

  const body = validate(raw);
  if (!body) {
    return NextResponse.json({ error: 'bad_payload' }, { status: 400 });
  }

  const key = cacheKey(body);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    return NextResponse.json({ advice: hit.advice, cached: true, model: MODEL });
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);

  try {
    const systemPrompt = body.source === 'alpha' ? SYSTEM_PROMPT_ALPHA : SYSTEM_PROMPT_FUTURES;
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: buildUserPrompt(body) },
        ],
        temperature: 0.4,
        max_tokens: 420,
      }),
      signal: ac.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return NextResponse.json(
        { error: 'upstream', status: res.status, message: text.slice(0, 200) },
        { status: res.status === 429 ? 429 : 502 }
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const advice = data.choices?.[0]?.message?.content?.trim();
    if (!advice) {
      return NextResponse.json({ error: 'empty_response' }, { status: 502 });
    }

    cache.set(key, { advice, ts: Date.now() });

    // Opportunistic eviction when the map grows
    if (cache.size > 500) {
      const cutoff = Date.now() - CACHE_TTL_MS;
      for (const [k, v] of cache) if (v.ts < cutoff) cache.delete(k);
    }

    return NextResponse.json({ advice, cached: false, model: MODEL });
  } catch (err) {
    const msg = err instanceof Error
      ? (err.name === 'AbortError' ? 'timeout' : err.message)
      : 'unknown';
    return NextResponse.json({ error: 'fetch_failed', message: msg }, { status: 504 });
  } finally {
    clearTimeout(timer);
  }
}
