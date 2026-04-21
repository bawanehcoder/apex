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

const SYSTEM_PROMPT = `أنت محلل كمي محترف للعقود الآجلة في كريبتو، تتحدث مع متداول متمرّس. أخرج تحليلاً عربياً موجزاً (٣-٤ جمل قصيرة فقط، دون تحذيرات قانونية ولا إيموجي). غطِّ:
1) التحيّز الأولي وأقوى مبرّرين له من البيانات.
2) التأكيد الذي يجب الانتظار له قبل الدخول (حركة سعرية محددة أو تحوّل مؤشر).
3) أهم عامل قد يُبطل الفكرة (مستوى كسر أو تحوّل Funding/OI).
كن حازماً مباشراً، لا تتحفّظ. لا تستخدم كلمات إنجليزية باستثناء أسماء المؤشرات.`;

function buildUserPrompt(r: AdviceRequest): string {
  const sym = r.sym.replace('USDT', '');
  const dirTxt = r.dir === 'long' ? 'صاعد (LONG)' : 'هابط (SHORT)';
  const lines = [
    `رمز: ${sym}/USDT`,
    `الإعداد: ${dirTxt} · درجة ${r.score}/100 (${r.tier})`,
    `السعر الحالي: $${r.price}`,
    `تغيير ٢٤س: ${r.change.toFixed(2)}%`,
    `Funding Rate: ${r.fr.toFixed(4)}%`,
    `OI Change: ${r.oiChange.toFixed(2)}%`,
    `موقع السعر في نطاق ٢٤س: ${r.pricePos.toFixed(0)}%`,
  ];
  if (r.rsi != null) lines.push(`RSI (15m): ${r.rsi.toFixed(0)}`);
  lines.push(`حجم التداول ٢٤س: $${r.volumeM.toFixed(1)}M`);
  if (r.signals.length) lines.push(`الإشارات النشطة: ${r.signals.join('، ')}`);
  return lines.join('\n');
}

function validate(body: unknown): AdviceRequest | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.sym !== 'string' || !b.sym.endsWith('USDT')) return null;
  if (b.dir !== 'long' && b.dir !== 'short') return null;
  if (typeof b.score !== 'number') return null;
  if (b.tier !== 'GOD' && b.tier !== 'ELITE' && b.tier !== 'GOOD') return null;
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
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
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
