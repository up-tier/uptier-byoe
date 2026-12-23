/**
 * Analytics: pure, local computations for the Analytics view.
 *
 * Everything here is computed from data already in the app (the active
 * recipe's target weights, the account snapshot, the sleeves, and a
 * backtest result). Nothing is fetched from the network and no price is
 * invented.
 *
 * - Actual vs target is a holdings-level view: each holding's actual
 *   weight is its share of the total account value, compared with its
 *   target weight. It is not the rebalancer's trade plan (which works
 *   off investable capital after the cash buffer); it answers "where is
 *   the money now, versus where should it be".
 * - Sectors come from the recipe holding's own `sector` when the recipe
 *   carries one (recipes started from a template do), then from a small
 *   static map of the large-cap tickers used by the template library.
 *   Anything else is labelled "Unknown" — sectors are never guessed.
 * - Sleeve overlap is the Jaccard overlap of two sleeves' holding
 *   symbols: shared symbols divided by all distinct symbols, as a
 *   percent. It is a holdings overlap, not a value-weighted one.
 * - Performance vs benchmark reads a BacktestResult as the backtester
 *   returns it: series[0] is the recipe, series[1..] are the benchmarks
 *   (SPY, QQQ by default). A backtest includes no fees, taxes or
 *   slippage; see the backtester header for the full assumptions.
 */

import type { AssetWeight } from '../types/recipe.js';
import type { PositionHolding } from '../types/portfolio.js';
import type { Sleeve } from '../types/sleeve.js';
import type { BacktestResult, BacktestSeriesResult } from '../backtest/backtester.js';

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Sector for the large-cap tickers used by the recipe template library.
 * Funds are labelled "Diversified": a fund holds many sectors, so naming
 * one would be wrong. Anything not in this map is "Unknown".
 */
const TICKER_SECTORS: Readonly<Record<string, string>> = {
  AAPL: 'Technology',
  ABBV: 'Health Care',
  AMGN: 'Health Care',
  AMZN: 'Consumer Discretionary',
  AVGO: 'Technology',
  BAC: 'Financials',
  'BRK.B': 'Financials',
  CAT: 'Industrials',
  COP: 'Energy',
  CRM: 'Technology',
  CVX: 'Energy',
  ESGU: 'Diversified',
  GE: 'Industrials',
  GILD: 'Health Care',
  GOOGL: 'Communication Services',
  HD: 'Consumer Discretionary',
  HON: 'Industrials',
  IJR: 'Diversified',
  IWM: 'Diversified',
  JNJ: 'Health Care',
  JPM: 'Financials',
  KO: 'Consumer Staples',
  LLY: 'Health Care',
  LMT: 'Industrials',
  MA: 'Financials',
  META: 'Communication Services',
  MRK: 'Health Care',
  MSFT: 'Technology',
  NEE: 'Utilities',
  NVDA: 'Technology',
  PEP: 'Consumer Staples',
  PFE: 'Health Care',
  PG: 'Consumer Staples',
  SCHD: 'Diversified',
  UNH: 'Health Care',
  UNP: 'Industrials',
  VB: 'Diversified',
  VIG: 'Diversified',
  VOO: 'Diversified',
  VSGX: 'Diversified',
  VTI: 'Diversified',
  VZ: 'Communication Services',
  WMT: 'Consumer Staples',
  XOM: 'Energy',
};

export function sectorFor(symbol: string, recipeSector?: string): string {
  if (recipeSector && recipeSector.trim() !== '') return recipeSector;
  return TICKER_SECTORS[symbol.toUpperCase()] ?? 'Unknown';
}

export interface AllocationRow {
  symbol: string;
  name?: string;
  targetWeight: number;
  actualWeight: number;
  driftPercent: number;
  targetValue: number;
  currentValue: number;
  isExcluded: boolean;
  sector: string;
}

export function actualVsTarget(
  targetWeights: AssetWeight[],
  positions: PositionHolding[],
  totalAccountValue: number,
): AllocationRow[] {
  const bySymbol = new Map<string, PositionHolding>();
  for (const position of positions) bySymbol.set(position.symbol.toUpperCase(), position);
  const rows: AllocationRow[] = [];
  const seen = new Set<string>();
  for (const weight of targetWeights) {
    const symbol = weight.symbol.toUpperCase();
    seen.add(symbol);
    const position = bySymbol.get(symbol);
    const currentValue = position?.currentValue ?? 0;
    const targetValue = (totalAccountValue * weight.weight) / 100;
    const actualWeight = totalAccountValue > 0 ? (currentValue / totalAccountValue) * 100 : 0;
    rows.push({
      symbol: weight.symbol,
      name: weight.name,
      targetWeight: weight.weight,
      actualWeight: round2(actualWeight),
      driftPercent: round2(actualWeight - weight.weight),
      targetValue: round2(targetValue),
      currentValue: round2(currentValue),
      isExcluded: weight.isExcluded ?? false,
      sector: sectorFor(weight.symbol, weight.sector),
    });
  }
  const unmodelled = positions
    .filter((position) => !seen.has(position.symbol.toUpperCase()))
    .sort((a, b) => b.currentValue - a.currentValue);
  for (const position of unmodelled) {
    const actualWeight = totalAccountValue > 0 ? (position.currentValue / totalAccountValue) * 100 : 0;
    rows.push({
      symbol: position.symbol,
      targetWeight: 0,
      actualWeight: round2(actualWeight),
      driftPercent: round2(actualWeight),
      targetValue: 0,
      currentValue: round2(position.currentValue),
      isExcluded: false,
      sector: sectorFor(position.symbol),
    });
  }
  return rows;
}

export interface SectorRow {
  sector: string;
  value: number;
  weight: number;
  symbols: string[];
}

export function sectorBreakdown(rows: AllocationRow[], totalAccountValue: number): SectorRow[] {
  const bySector = new Map<string, { value: number; symbols: string[] }>();
  for (const row of rows) {
    const entry = bySector.get(row.sector) ?? { value: 0, symbols: [] };
    entry.value += row.currentValue;
    entry.symbols.push(row.symbol);
    bySector.set(row.sector, entry);
  }
  const result = [...bySector.entries()].map(([sector, entry]) => ({
    sector,
    value: round2(entry.value),
    weight: totalAccountValue > 0 ? round2((entry.value / totalAccountValue) * 100) : 0,
    symbols: entry.symbols,
  }));
  result.sort((a, b) => b.value - a.value);
  return result;
}

export interface SleeveOverlap {
  sleeveAId: string;
  sleeveAName: string;
  sleeveBId: string;
  sleeveBName: string;
  sharedSymbols: string[];
  overlapPercent: number;
}

export function sleeveOverlap(sleeves: Sleeve[]): SleeveOverlap[] {
  const result: SleeveOverlap[] = [];
  for (let i = 0; i < sleeves.length; i += 1) {
    const symbolsA = new Set(sleeves[i].targetWeights.map((w) => w.symbol.toUpperCase()));
    for (let j = i + 1; j < sleeves.length; j += 1) {
      const symbolsB = new Set(sleeves[j].targetWeights.map((w) => w.symbol.toUpperCase()));
      const shared = [...symbolsA].filter((symbol) => symbolsB.has(symbol)).sort();
      if (shared.length === 0) continue;
      const union = new Set([...symbolsA, ...symbolsB]);
      result.push({
        sleeveAId: sleeves[i].id,
        sleeveAName: sleeves[i].name,
        sleeveBId: sleeves[j].id,
        sleeveBName: sleeves[j].name,
        sharedSymbols: shared,
        overlapPercent: round2((shared.length / union.size) * 100),
      });
    }
  }
  result.sort((a, b) => b.overlapPercent - a.overlapPercent);
  return result;
}

interface BenchmarkComparisonRow {
  label: string;
  totalReturnPct: number;
  cagrPct: number;
  maxDrawdownPct: number;
  volatilityPct: number;
  sharpe: number;
  /** Portfolio return minus this benchmark's return; null for the portfolio itself. */
  excessReturnPct: number | null;
}

export interface PerformanceComparison {
  portfolio: BenchmarkComparisonRow;
  benchmarks: BenchmarkComparisonRow[];
  start: string;
  end: string;
}

export function performanceVsBenchmark(result: BacktestResult): PerformanceComparison {
  const [portfolioSeries, ...benchmarkSeries] = result.series;
  if (!portfolioSeries) throw new Error('Backtest result has no portfolio series.');
  const toRow = (series: BacktestSeriesResult, excess: number | null): BenchmarkComparisonRow => ({
    label: series.label,
    totalReturnPct: series.totalReturnPct,
    cagrPct: series.cagrPct,
    maxDrawdownPct: series.maxDrawdownPct,
    volatilityPct: series.volatilityPct,
    sharpe: series.sharpe,
    excessReturnPct: excess,
  });
  return {
    portfolio: toRow(portfolioSeries, null),
    benchmarks: benchmarkSeries.map((series) => toRow(series, round2(portfolioSeries.totalReturnPct - series.totalReturnPct))),
    start: result.start,
    end: result.end,
  };
}
