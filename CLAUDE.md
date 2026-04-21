# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository shape

A Next.js 15 + TypeScript + React 19 app at the repo root. Binance USDT-M perpetual futures scanner with a 10-engine quantitative score, WebSocket-driven live data, auto-tracked trades, Arabic RTL UI, light + dark themes, and an on-demand AI analysis feature (Groq Llama 3.3 70B).

## Running / developing

```bash
npm install
cp .env.example .env.local   # paste your GROQ_API_KEY (optional — AI advice only)
npm run dev                   # → http://localhost:3000
```

Other scripts:
- `npm run build` — production build
- `npm run start` — run the production build
- `npm run lint` — `next lint`
- `npm run typecheck` — `tsc --noEmit`

The app calls `https://fapi.binance.com` directly from the browser (CORS is open), opens a WebSocket to `wss://fstream.binance.com/stream`, and embeds a TradingView iframe from `s.tradingview.com`. UI is **Arabic / RTL** (`<html lang="ar" dir="rtl">`). User-visible strings in JS (toasts, narrative, empty states) are Arabic — preserve the language when editing unless the task says otherwise.

## Architecture

The app is a **WebSocket-driven scanner** over Binance USDT-M perpetual futures. One startup = initial REST snapshot, then streams keep data fresh. Scoring re-runs on a 500 ms debouncer; cards update in place, no periodic "refresh".

### Scan pipeline (`useScanner` → `start`)

1. **Initial REST snapshot** (one-time, kicks off the Live state):
   - `getSymbols()` — `exchangeInfo`, filter to `PERPETUAL` / `USDT` / `TRADING` minus the `EXCLUDED` set (BTC, ETH, BNB, SOL, XRP, stables).
   - `getTickers24h()` + `getFundingRates()` — bulk, one call each.
   - `getOIBatch()` — per-symbol `/fapi/v1/openInterest`, **batched 50 per chunk with 150 ms sleep** to stay under Binance's 2400-weight-per-minute budget.
   - Prelim scoring (no TA) on every symbol.
   - **Candidate set** = prelim score ≥ `minScore - 20`, plus every watched symbol, plus every open-trade symbol.
   - `getKlinesBatch(candidates, '15m', 60)` — chunks of 40 with 200 ms sleep. `computeTA` → RSI-14 / EMA-20 / EMA-50 / ATR-14.
   - Rescore candidates with TA and emit the first signals list.

2. **Live WebSocket phase** (`src/lib/ws.ts`):
   - Connects to `wss://fstream.binance.com/stream` with combined URL.
   - Global subs always on: `!miniTicker@arr` (every symbol, ~1 Hz) and `!markPrice@arr@1s` (funding rates, 1 Hz).
   - Per-candidate subs: `<sym>@kline_15m` (added/removed via `SUBSCRIBE`/`UNSUBSCRIBE` diff).
   - Every message marks the affected symbol dirty; a 500 ms debouncer flushes the dirty set → rescore → new `signals` state.
   - Exponential-backoff reconnect on drop (capped 30 s). Binance expires idle connections after 24 h — the reconnect handler re-establishes and re-subscribes.

3. **Residual OI poll** — Binance has no WebSocket for Open Interest, so OI is re-fetched at the `interval` setting (default 45 s). After each poll every symbol is marked dirty so scores reflect new OI.

4. **Candidate refresh** — every 5 minutes `refreshCandidateSubs()` recomputes the candidate set and diff-updates the WS kline subscriptions.

If you add any new per-symbol endpoint, always use chunk + sleep batching — a flat `Promise.all` over 500 symbols gets the IP banned fast.

### Scoring engine (`src/lib/scoring.ts` → `scoreSymbol`)

Ten engines — **9 directional** + 1 non-directional volume bonus. Each returns `{l, s, sg}` (long score, short score, signal pills). The non-directional engine carries `noDirection: true` and is excluded from the confluence agree-count.

| Engine | Max | Direction? | What it reads |
|---|---|---|---|
| `funding` | 22 | ✓ | Funding rate sign + magnitude |
| `oi` | 20 | ✓ | OI change × price change quadrants |
| `vol` | 8 | — | Absolute quote volume (bonus, both sides) |
| `struct` | 15 | ✓ | Price position within 24h range (`pricePos`) |
| `momentum` | 12 | ✓ | 24h % change buckets |
| `squeeze` | 20 | ✓ | Funding + reversal + pricePos combined |
| `divergence` | 10 | ✓ | Price vs. OI mismatches |
| `rsi` | 12 | ✓ | Real RSI-14 on 15m closes (only when TA present) |
| `trend` | 10 | ✓ | EMA-20 / EMA-50 / price alignment (only when TA present) |
| `persist` | 8 | ✓ | Consecutive-scan streaks from `CTX` |

Final score = raw sum × confluence multiplier − contradiction penalty:
1. **Confluence multiplier**: × 1.08 / 1.15 / 1.25 when ≥3 / ≥4 / ≥5 **directional** engines agree.
2. **Contradiction penalty**: `min(rawL, rawS) × 0.3` subtracted from both sides.

Tiers: `GOD ≥ 85`, `ELITE ≥ 70`, else `GOOD`. When editing engine weights, keep the `ENGINE_WEIGHTS` map in `scoring.ts` and the `maxE=9` in `SignalCard` / `SignalModal` in sync.

### Cross-scan state: `CTX`

`CTX: Record<symbol, {longHits, shortHits, oi, t}>` — used by the `persist` engine (counts consecutive same-direction hits with tier >= threshold) and to compute `oiChange` each tick.

Persistence: `loadCTX()` runs at startup, drops entries older than 1 h. `saveCTX()` runs at the end of every rescore. Only signals where `max(finalL, finalS) ≥ 10` accumulate hits — weaker symbols reset to zero so they don't drift into a persist bonus on noise.

### Auto-tracking

Controlled by `controls.autoTrack` (persisted to `localStorage.apex.autoTrack`):
- `off` — no auto-tracking (manual Track button only)
- `god` — GOD tier only (score ≥ 85)
- `elite` — **default**: GOD + ELITE (score ≥ 70)

When a qualifying signal fires and no open trade exists for the symbol, `tradeFromSignal(d, auto=true)` creates a tracked trade with entry = current price, stop = entry ∓ ATR × 1.5, target = entry ± ATR × 3.0. A toast fires on each auto-track.

### Trade tracking (`src/lib/trades.ts`)

The scanner ranks signals and **tracks** whether each opened trade hits its target or stop. Lifecycle:

1. **Open** — `tradeFromSignal(trades, d, auto)` pins entry/stop/target at signal time. Refuses duplicates (one open trade per symbol).
2. **Check** — `processOpenTrades(tickers, klines)` runs each rescore. For every open trade, scans the 15m klines since `trade.openedAt`: if any candle's high ≥ target (long) or low ≤ stop, closes with that outcome. Conservative rule: if a single candle's range covers both, stop wins. Missing klines fall back to the last-price snapshot.
3. **Close** — `closeTrade()` sets `status ∈ {target, stop, expired, cancelled}`, computes `pnlPct` and `rMult` from the exit price, fires a desktop notification + distinct beep (target = 1320 Hz, stop = 440 Hz), and saves.
4. **Expire** — trades open longer than `TRADE_EXPIRY_MS` (48 h) close at the last price as `expired`.

**Kline coverage:** every open-trade symbol is added to the TA-pass `candidateSet` so its klines are always subscribed, regardless of score. The 15m × 60-bar window gives 15 hours of lookback; the last-price fallback covers older trades.

**Storage:** `localStorage.apex.trades`, capped at `TRADE_HISTORY_CAP = 200` closed entries + all open ones.

**UI:** briefcase icon in the header shows an open-count badge. Click → opens the collapsible trades **sidebar** (push-layout on desktop, drawer-overlay on mobile). Sidebar has stats (Open / Wins / Losses / Win% / Total R), 5 tabs (All / Open / Target / Stop / Expired), a sort dropdown (Recent / P&L% / R-multiple / Symbol), and Clear History. Collapsed state is persisted (`apex.sidebarCollapsed`); sort is persisted (`apex.trades.sort`). Cards get an inline `● TRACK ±N.N%` pill while a trade is open (green if in profit, red if in drawdown).

**Design intent:** paper-trading ledger, not a live-trading bridge. Levels pin at open and never move — no trailing stops, no break-even, no partial exits.

### AI analysis (`src/app/api/advice/route.ts` + `src/lib/advice.ts`)

- **Server-side Next.js route** at `POST /api/advice`. Proxies to Groq (`llama-3.3-70b-versatile`). The `GROQ_API_KEY` env var stays server-side — browser never sees it. Input validated, 15 s request timeout, 5-minute in-memory server cache keyed by `(sym | dir | score-bucket | tier)`.
- **Client**: `useScanner` owns a shared `advice: Record<string, AdviceEntry>` cache. Auto-fetches for every ELITE+ signal (score ≥ 70), guarded: won't refetch within 5 min, won't double-fire while loading.
- **SignalCard**: shows a condensed `✦ AI [first 3 words]…` strip; click-to-expand toggles full Arabic text. GOOD-tier cards show a manual-fetch CTA. Error state offers an inline Retry.
- **GOD-tier cards** also get a static `★ GOD MODE` callout strip above the advice: "تحقق من Coinglass Heatmap و CVD قبل الدخول".
- **SignalModal**: reads from the same cache (opening a card for a coin with auto-fetched advice is instant). Manual "Get AI Analysis" button forces a refresh.

### Rate-limit backoff

`api()` in `src/lib/api.ts` retries on 429 / 418 (Binance rate limit / IP ban) honoring `Retry-After` when present, otherwise exponential backoff capped at 30 s. Also retries 5xx with shorter backoff. Fatal errors surface via toast + `setLive('err')`.

### Notifications + sound

`Notification` permission requested on first click of the bell icon. GOD-tier signals trigger `notify()` → desktop notification + 880 Hz `beep()` (Web Audio API). Target hits = 1320 Hz, stop hits = 440 Hz. Audio context is primed on Start to satisfy autoplay policies. One notification per new GOD symbol per streak — see `ALERTED` (session-only Set, clears when symbol drops below GOD).

### Rendering

- `SignalCard` — signal row: rank chip, symbol + tier, trade badge, score arc, change%/volume/funding, star + track mini-buttons, confluence bar, signal pills, narrative, GOD banner (if GOD), AI advice strip, bottom score rail.
- `SignalColumn` — renders the Long or Short column, optionally with a pinned "Watchlist" section at the top when the watchlist filter is off.
- `SignalModal` — TradingView iframe, 9-cell metrics grid (inc. RSI / ATR), entry/stop/target (ATR × 1.5 / × 3.0), position-size calculator (persisted), engine breakdown, Arabic narrative, AI section.
- `TradesSidebar` — stats + tabs + sort + list; expanded (420 px) / collapsed-rail (56 px) / closed states.
- Narrative generator (`buildNarrative`) is rule-based — picks up to 3 Arabic phrases from an if-chain on funding / OI / RSI / pricePos.

### Theming

Light + dark via `data-theme="light|dark"` on `<html>`. All colors are CSS variables scoped under `:root[data-theme="dark"]` / `:root[data-theme="light"]` in `src/app/globals.css` — adding a new color means adding it to both blocks. Preference persists (`apex.theme`); first load uses `prefers-color-scheme`. `toggleTheme()` swaps it; `Cmd/Ctrl+J` shortcut. Pre-hydration inline script in `layout.tsx` sets the attribute before React mounts to avoid FOUC. Semantic colors: `--long` (green), `--short` (red), `--gold` (GOD tier + GOD banner + watched border), `--accent` (cyan brand). Don't hardcode hex in logic — always reference variables so both themes work. TradingView iframe reads `currentTheme()` at modal-open time and passes `theme=light|dark` in the URL.

### localStorage keys (`src/lib/storage.ts` → `KEYS`)

| Key | Value |
|---|---|
| `apex.theme` | `"light" \| "dark"` |
| `apex.ctx` | `Record<sym, {longHits, shortHits, oi, t}>` (1h TTL) |
| `apex.watch` | `string[]` of starred symbols |
| `apex.notif` | `"1" \| "0"` |
| `apex.trades` | `Trade[]` — open + up to 200 closed |
| `apex.calc.acc`, `apex.calc.risk` | position-size calculator inputs |
| `apex.autoTrack` | `"off" \| "god" \| "elite"` |
| `apex.sidebarCollapsed` | `"1" \| "0"` |
| `apex.trades.sort` | `"recent" \| "pnl" \| "r" \| "sym"` |

### UI state globals

Top-level module state (in `useScanner` or `page.tsx`): `allSymbols`, `running`, `scanInFlight`, `filter`, `signals`, `modalSym`, `tradesOpen`, `CTX`, `WATCH`, `TRADES`, `ALERTED`, `notifEnabled`, `audioCtx`, `advice`. Controls (`interval`, `minScore`, `maxRes`, `minVolM`, `search`, `sort`, `autoTrack`) live in `controls: ScannerControls` state in `page.tsx` and flow into `useScanner` as a prop — scan loop reads current values via a ref, so changing a control takes effect on the next tick without a restart.
