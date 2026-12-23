/**
 * Market data for AI stock analysis, from the price sources BYOE
 * already uses for Backtest/Analytics: Yahoo Finance adjusted closes
 * first, Stooq second, cached locally (see backtest/priceHistory.ts).
 * No new API key, no new vendor.
 */
import { fetchDailyPrices, sourceLabel } from '../backtest/priceHistory.js';
import type { PricePoint } from '../backtest/backtester.js';

export interface MarketSummary {
  symbol: string;
  lastClose: number;
  asOf: string;
  /** Percent returns over trailing windows, when enough history exists. */
  return3mPercent?: number;
  return1yPercent?: number;
  high52w: number;
  low52w: number;
  /** Percent below the 52-week high (0 at the high). */
  percentBelowHigh: number;
  /** Annualized volatility from daily returns, percent. */
  volatilityPercent?: number;
  source: string;
}

export function summarizePrices(
  symbol: string,
  points: PricePoint[],
  source: string,
): MarketSummary | null {
  const sorted = [...points]
    .filter((p) => p.close > 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (sorted.length < 2) return null;
  const last = sorted[sorted.length - 1];
  const yearAgo = sorted[Math.max(0, sorted.length - 253)];
  const threeMonthsAgo = sorted[Math.max(0, sorted.length - 64)];
  const window52 = sorted.slice(-253);
  const high52w = Math.max(...window52.map((p) => p.close));
  const low52w = Math.min(...window52.map((p) => p.close));

  let volatilityPercent: number | undefined;
  const dailyReturns: number[] = [];
  for (let i = Math.max(1, sorted.length - 252); i < sorted.length; i++) {
    dailyReturns.push(sorted[i].close / sorted[i - 1].close - 1);
  }
  if (dailyReturns.length >= 30) {
    const mean = dailyReturns.reduce((a, r) => a + r, 0) / dailyReturns.length;
    const variance =
      dailyReturns.reduce((a, r) => a + (r - mean) * (r - mean), 0) /
      (dailyReturns.length - 1);
    volatilityPercent = Math.round(Math.sqrt(variance) * Math.sqrt(252) * 1000) / 10;
  }

  const pct = (from: PricePoint) =>
    Math.round((last.close / from.close - 1) * 1000) / 10;
  return {
    symbol: symbol.toUpperCase(),
    lastClose: last.close,
    asOf: last.date,
    return3mPercent: sorted.length >= 64 ? pct(threeMonthsAgo) : undefined,
    return1yPercent: sorted.length >= 253 ? pct(yearAgo) : undefined,
    high52w,
    low52w,
    percentBelowHigh: Math.round((1 - last.close / high52w) * 1000) / 10,
    volatilityPercent,
    source,
  };
}

export async function fetchMarketSummary(
  symbol: string,
): Promise<MarketSummary | null> {
  const end = new Date();
  const start = new Date(end.getTime() - 400 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  try {
    const history = await fetchDailyPrices(symbol, fmt(start), fmt(end));
    return summarizePrices(symbol, history.points, sourceLabel(history.source));
  } catch {
    // Price context is enrichment; the EDGAR analysis stands without it.
    return null;
  }
}

export function formatMarketSummary(summary: MarketSummary): string {
  const parts = [
    `Last close $${summary.lastClose.toFixed(2)} on ${summary.asOf} (${summary.source}, adjusted)`,
  ];
  if (summary.return3mPercent !== undefined) {
    parts.push(`3-month return ${summary.return3mPercent >= 0 ? '+' : ''}${summary.return3mPercent}%`);
  }
  if (summary.return1yPercent !== undefined) {
    parts.push(`1-year return ${summary.return1yPercent >= 0 ? '+' : ''}${summary.return1yPercent}%`);
  }
  parts.push(
    `52-week range $${summary.low52w.toFixed(2)}–$${summary.high52w.toFixed(2)} (${summary.percentBelowHigh}% below the high)`,
  );
  if (summary.volatilityPercent !== undefined) {
    parts.push(`annualized volatility ${summary.volatilityPercent}%`);
  }
  return parts.join('; ') + '.';
}
