# Apex Hunter (Next.js)

Quantitative scanner for Binance USDT-M perpetual futures. Ported from the single-file HTML version to **Next.js 15 (App Router) + TypeScript + React 19**.

## Getting started

```bash
npm install
cp .env.example .env.local  # then edit and add your Groq key
npm run dev
```

Then open <http://localhost:3000>.

### AI Analysis setup

The signal modal has a "AI Analysis" button that calls **Groq** (free tier, Llama 3.3 70B) server-side. Get a key at <https://console.groq.com/> and put it in `.env.local`:

```
GROQ_API_KEY=gsk_xxx
```

Without a key the button still appears but shows a clear "missing_api_key" error when clicked. Responses are cached server-side for 5 min per `(symbol, direction, score-bucket, tier)` so repeated modal opens are free. All calls go through `POST /api/advice` — the key never reaches the browser.

Other scripts:

```bash
npm run build      # production build
npm run start      # run production build
npm run lint       # next lint
npm run typecheck  # tsc --noEmit
```

## Architecture

Pure client app — no server routes, no database. Binance public endpoints (`fapi.binance.com`) support CORS, so the scanner fetches directly from the browser.

```
src/
├── app/
│   ├── layout.tsx      # HTML shell, RTL, fonts, theme bootstrap
│   ├── page.tsx        # Main page — wires components + hooks
│   └── globals.css     # Theme tokens + all component styles
├── components/
│   ├── Masthead.tsx    # Brand, stats, live indicator, theme/notif/trades buttons
│   ├── Controls.tsx    # Start/stop, inputs, search, sort, filter tabs
│   ├── SignalColumn.tsx / SignalCard.tsx
│   ├── SignalModal.tsx # Signal detail: TV chart, metrics, trade setup, calc, engines
│   └── TradesModal.tsx # Open + history list, tabs, stats
├── hooks/
│   ├── useTheme.ts     # Light/dark, syncs with data-theme attribute
│   └── useScanner.ts   # Owns the scan loop + CTX + trades state
└── lib/
    ├── types.ts        # All shared types
    ├── api.ts          # Binance fetchers + rate-limit backoff
    ├── scoring.ts      # TA (RSI/EMA/ATR), scoreSymbol, narrative, trade setup
    ├── trades.ts       # Trade lifecycle: open / check / close / stats
    ├── notifications.ts # Desktop notifications + Web Audio beep
    ├── format.ts       # fmtPrice, fmtVol, fmtUnits, timeAgo
    └── storage.ts      # localStorage wrappers with SSR guards
```

### Scan pipeline (`useScanner` → `runScan`)

Two-pass over every tick:

1. Exchange info + bulk 24h tickers + funding rates (always).
2. OI batched at 50-per-chunk with 150 ms sleep.
3. **Prelim scoring** on every symbol (no TA).
4. **Candidate set** = prelim score ≥ `minScore - 20`, plus everything in the watchlist, plus every symbol with an open trade.
5. Fetch 15m klines only for candidates (chunks of 40, 200 ms sleep). Compute RSI-14 / EMA-20 / EMA-50 / ATR-14.
6. **Rescore** candidates with TA.
7. **Process open trades** — check each against the klines and close any that hit target/stop/expiry.
8. Filter by `score ≥ minScore`, partition long/short, render.
9. Auto-open trades for fresh GOD-tier signals.
10. Persist `CTX` and `TRADES` to localStorage.

### Persistence

All client-side, in localStorage:

| Key             | Shape                               | What it is                       |
|-----------------|--------------------------------------|----------------------------------|
| `apex.theme`    | `"light" \| "dark"`                  | Theme preference                 |
| `apex.ctx`      | `Record<symbol, {longHits, shortHits, oi, t}>` | Cross-scan persist state (1h TTL) |
| `apex.watch`    | `string[]`                           | Starred symbols                  |
| `apex.notif`    | `"0" \| "1"`                         | Notification enablement          |
| `apex.trades`   | `Trade[]`                            | Trades — open + last 200 closed  |
| `apex.calc.acc` / `apex.calc.risk` | strings | Position-size calculator inputs |

### Why Next.js

For this project, Next.js is really only providing: TypeScript + build tooling + a dev server + an easy path to Vercel deploy. There's no SSR benefit because all data is live-fetched from Binance per scan, and there's no server-side secret to hide. Everything is `'use client'`.

If you want to revert to a single-file HTML bundle for the same reason the HTML version existed (zero build, open-in-browser), the previous `APEX_HUNTER_v2.html` is still in the parent directory.

## Notes / caveats

- **Binance rate limit**: scan API weight is held well under the 2400/min budget by the two-pass design — only top candidates get klines.
- **TradingView iframe**: symbol format `BINANCE:BTCUSDT.P` works for most perpetual pairs. Some thinly traded symbols may show blank.
- **Notifications**: off by default; click the bell icon to grant permission.
- **Audio**: primed on the first `▶ ابدأ المسح` click to satisfy browser autoplay policies.
- **Arabic RTL**: the whole UI uses `dir="rtl"` on `<html>`. User-visible strings are Arabic; keep that when editing.
