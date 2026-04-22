// Types specific to the Binance Alpha market-data API.
// Alpha uses symbols of the form "ALPHA_<id>USDT" (e.g. ALPHA_175USDT).

import type { Kline } from '../types';

export { type Kline };

export interface AlphaToken {
  /** Binance Alpha token ID, e.g. "ALPHA_175". */
  alphaId: string;
  /** Ticker symbol shown in the UI, e.g. "GORILLA". */
  symbol: string;
  /** Human-readable name, e.g. "Gorilla". */
  name: string;
  /** Chain name, e.g. "BNB Chain". */
  chainName: string;
  /** CDN icon URL for the token. */
  iconUrl: string;
  /** Last price in USDT as a number (parsed from the string API). */
  price: number;
  /** 24h percent change (signed, e.g. -3.21 means -3.21%). */
  percentChange24h: number;
  /** 24h traded quote volume in USD. */
  volume24h: number;
  /** Circulating market cap (USD). May be 0 if unavailable. */
  marketCap: number;
  /** Fully-diluted valuation (USD). May be 0. */
  fdv: number;
  /** Liquidity-pool depth in USD. May be 0. */
  liquidity: number;
  /** Unix ms — when the token was listed on Alpha. */
  listingTime: number;
  /** Contract address on the origin chain. Not used for trading. */
  contractAddress?: string;
}

/** 24hr ticker response shape (we mostly use the token-list snapshot instead). */
export interface AlphaTicker24h {
  symbol: string;
  priceChange: string;
  priceChangePercent: string;
  weightedAvgPrice: string;
  lastPrice: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
  openTime: number;
  closeTime: number;
  count: number;
}

/** Minimal shape we need for scoring, synthesised from the token list + klines. */
export interface AlphaTicker {
  symbol: string;              // ALPHA_175USDT
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
  highPrice: string;           // from kline high of last 96 × 15m bars (24h window)
  lowPrice: string;
  /** 20-bar SMA of 15m quote volume — used by vol_expansion engine. */
  volMA20?: number;
}
