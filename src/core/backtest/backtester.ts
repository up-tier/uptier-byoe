import type { Recipe } from '../types/recipe.js';

/**
 * Historical backtester: a basket recipe against SPY and QQQ.
 *
 * Assumptions, stated so results are never mistaken for advice:
 * - Monthly steps use month-end closing prices; a month with no price for
 *   a symbol carries the previous month-end close forward.
 * - The basket starts fully invested at the target weights and, with
 *   monthly or quarterly rebalancing, is reset to the target weights at
 *   each month end (quarterly: March, June, September, December).
 *   With rebalancing off it is buy-and-hold from the first month.
 * - Fractional shares are allowed. There are no fees, taxes, slippage or
 *   trading costs.
 * - Real prices (see priceHistory.ts) are Yahoo Finance adjusted closes,
 *   so splits and dividends are reflected in the series. Sample prices
 *   and the Stooq fallback are closes only, so dividends are ignored there
 *   and results overstate what an investor would keep.
 * - Benchmarks are buy-and-hold from the same start date and capital.
 * - Prices come from a PriceProvider. The bundled real provider is
 *   `createCachedPriceProvider` in priceHistory.ts (Yahoo Finance,
 *   keyless, cached locally); the sample provider in samplePrices.ts
 *   serves clearly labelled synthetic data as a fallback only.
 *   Do not treat sample results as real, and do not treat any backtest
 *   as a forecast of future performance.
 */

export interface PricePoint {
  date: string;
  close: number;
}

export interface PriceProvider {
  getPrices(symbol: string, start: string, end: string): Promise<PricePoint[]>;
}

/** Parse CSV text with rows "date,symbol,close" (one header row allowed). */
export function parsePriceCsv(csv: string): Map<string, PricePoint[]> {
  const bySymbol = new Map<string, PricePoint[]>();
  for (const rawLine of csv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(',');
    if (parts.length < 3) continue;
    const date = parts[0].trim();
    const symbol = parts[1].trim().toUpperCase();
    const close = Number(parts[2].trim());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!symbol || !Number.isFinite(close) || close <= 0) continue;
    const points = bySymbol.get(symbol) ?? [];
    points.push({ date, close });
    bySymbol.set(symbol, points);
  }
  for (const points of bySymbol.values()) {
    points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  return bySymbol;
}

/** A PriceProvider backed by an in-memory map of symbol to price points. */
export class MapPriceProvider implements PriceProvider {
  constructor(private readonly pricesBySymbol: Map<string, PricePoint[]>) {}

  async getPrices(symbol: string, start: string, end: string): Promise<PricePoint[]> {
    const series = this.pricesBySymbol.get(symbol.toUpperCase());
    if (!series) throw new Error('No price data for ' + symbol + '.');
    const filtered = series.filter((p) => p.date >= start && p.date <= end);
    if (filtered.length === 0) {
      throw new Error('No price data for ' + symbol + ' between ' + start + ' and ' + end + '.');
    }
    return filtered;
  }
}

export interface BacktestOptions {
  start: string;
  end: string;
  /** Starting capital in dollars (default 10000). */
  initialCapital?: number;
  /** Monthly rebalancing (default), quarterly, or buy-and-hold. */
  rebalance?: 'monthly' | 'quarterly' | 'none';
  /** Annual risk-free rate as a fraction, used for the Sharpe ratio (default 0.02). */
  riskFreeRate?: number;
  benchmarks?: string[];
}

export interface BacktestSeriesResult {
  label: string;
  /** Month-end portfolio value per backtest month. */
  values: number[];
  finalValue: number;
  totalReturnPct: number;
  cagrPct: number;
  /** Largest peak-to-trough fall, as a positive percent (e.g. 12 means -12%). */
  maxDrawdownPct: number;
  /** Annualised volatility of the monthly returns, in percent. */
  volatilityPct: number;
  /** Sharpe ratio of the monthly returns, annualised, vs `riskFreeRate`. */
  sharpe: number;
  /** Dollars traded at rebalances, as a percent of starting capital (initial purchase excluded). */
  turnoverPct: number;
  /** Number of individual buy/sell legs at rebalances. */
  tradeCount: number;
}

export interface BacktestResult {
  recipeName: string;
  start: string;
  end: string;
  initialCapital: number;
  rebalance: 'monthly' | 'quarterly' | 'none';
  dates: string[];
  series: BacktestSeriesResult[];
}

function monthKey(date: string): string {
  return date.slice(0, 7);
}

function daysBetween(start: string, end: string): number {
  const ms = Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z');
  return ms / (1000 * 60 * 60 * 24);
}

export interface ReturnMetrics {
  volatilityPct: number;
  sharpe: number;
}

/**
 * Annualised volatility and Sharpe ratio from an equity curve's monthly
 * returns (population standard deviation of monthly returns, annualised
 * by sqrt(12)). `riskFreeRate` is annual, as a fraction (e.g. 0.02).
 * Returns zeros when the curve is too short or never moves.
 */
export function computeReturnMetrics(values: number[], riskFreeRate: number): ReturnMetrics {
  if (values.length < 2) return { volatilityPct: 0, sharpe: 0 };
  const returns: number[] = [];
  for (let i = 1; i < values.length; i += 1) {
    if (!(values[i - 1] > 0)) return { volatilityPct: 0, sharpe: 0 };
    returns.push(values[i] / values[i - 1] - 1);
  }
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / returns.length;
  const annualisedVol = Math.sqrt(variance) * Math.sqrt(12);
  const volatilityPct = annualisedVol * 100;
  const sharpe = annualisedVol > 0 ? (mean * 12 - riskFreeRate) / annualisedVol : 0;
  return { volatilityPct, sharpe };
}

export function summarize(
  label: string,
  values: number[],
  initialCapital: number,
  start: string,
  end: string,
  metrics: { volatilityPct?: number; sharpe?: number; turnoverPct?: number; tradeCount?: number } = {},
): BacktestSeriesResult {
  const finalValue = values.length > 0 ? values[values.length - 1] : initialCapital;
  const totalReturnPct = ((finalValue - initialCapital) / initialCapital) * 100;
  const years = daysBetween(start, end) / 365.25;
  const cagrPct = years > 0 ? (Math.pow(finalValue / initialCapital, 1 / years) - 1) * 100 : 0;
  let peak = initialCapital;
  let maxDrawdownPct = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    maxDrawdownPct = Math.max(maxDrawdownPct, ((peak - value) / peak) * 100);
  }
  return {
    label,
    values,
    finalValue,
    totalReturnPct,
    cagrPct,
    maxDrawdownPct,
    volatilityPct: metrics.volatilityPct ?? 0,
    sharpe: metrics.sharpe ?? 0,
    turnoverPct: metrics.turnoverPct ?? 0,
    tradeCount: metrics.tradeCount ?? 0,
  };
}

/**
 * Run a backtest from price series already in memory. This is the
 * synchronous core of runBacktest: it takes the fetched series (one per
 * symbol) and returns the result without any I/O, so it can run in a
 * Web Worker (see runBacktestInWorker) as well as on the main thread.
 * A missing or empty series throws the same error MapPriceProvider
 * would throw for it.
 */
export function runBacktestFromSeries(
  recipe: Recipe,
  options: BacktestOptions,
  seriesBySymbol: Map<string, PricePoint[]>,
): BacktestResult {
  const { start, end } = options;
  const initialCapital = options.initialCapital ?? 10000;
  const rebalance = options.rebalance ?? 'monthly';
  const riskFreeRate = options.riskFreeRate ?? 0.02;
  const benchmarks = options.benchmarks ?? ['SPY', 'QQQ'];
  if (!(start < end)) throw new Error('Backtest start date must be before its end date.');
  if (!(initialCapital > 0)) throw new Error('Initial capital must be greater than 0.');
  const weightTotal = recipe.targetWeights.reduce((sum, w) => sum + w.weight, 0);
  if (Math.abs(weightTotal - 100) > 0.01) {
    throw new Error('Recipe weights add up to ' + weightTotal + '%, not 100%.');
  }
  // Duplicate symbols are rejected, exactly as validateRecipe rejects
  // them: keying shares by symbol would otherwise silently drop one leg
  // while the weight-sum check above counts both.
  const seenSymbols = new Set<string>();
  for (const w of recipe.targetWeights) {
    const symbol = w.symbol.toUpperCase();
    if (seenSymbols.has(symbol)) {
      throw new Error('Duplicate symbols found in target weights: ' + symbol + '.');
    }
    seenSymbols.add(symbol);
  }
  // Excluded legs ("Do Not Touch" / employer RSUs) are NOT invested:
  // their weight stays as uninvested cash for the whole backtest.
  const excludedSymbols = new Set((recipe.excludedHoldings ?? []).map((s) => s.trim().toUpperCase()));
  const investedWeights = recipe.targetWeights.filter(
    (w) => !w.isExcluded && !excludedSymbols.has(w.symbol.toUpperCase()),
  );
  const symbols = [
    ...new Set([
      ...investedWeights.map((w) => w.symbol.toUpperCase()),
      ...benchmarks.map((b) => b.toUpperCase()),
    ]),
  ];
  for (const symbol of symbols) {
    const series = seriesBySymbol.get(symbol);
    if (!series) throw new Error('No price data for ' + symbol + '.');
    if (series.length === 0) {
      throw new Error('No price data for ' + symbol + ' between ' + start + ' and ' + end + '.');
    }
  }
  // Month-end grid: every month that has at least one price, in order.
  const months = [
    ...new Set(symbols.flatMap((s) => (seriesBySymbol.get(s) ?? []).map((p) => monthKey(p.date)))),
  ].sort();
  if (months.length < 2) {
    throw new Error('Not enough price data between ' + start + ' and ' + end + ' to run a backtest.');
  }
  // Month-end close per symbol, carrying the previous close forward.
  // The series is sorted by date first: providers are not guaranteed to
  // return points in date order, and the month-end close must be the
  // LATEST point in the month, not the last one in array order.
  const closes = new Map<string, number[]>();
  for (const symbol of symbols) {
    const series = [...(seriesBySymbol.get(symbol) ?? [])].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
    );
    const byMonth = new Map<string, PricePoint>();
    for (const point of series) byMonth.set(monthKey(point.date), point);
    const row: number[] = [];
    let last: number | null = null;
    for (const month of months) {
      const point = byMonth.get(month);
      if (point) last = point.close;
      if (last === null) {
        throw new Error('No price for ' + symbol + ' in the first backtest month (' + month + ').');
      }
      row.push(last);
    }
    closes.set(symbol, row);
  }
  const dates: string[] = [];
  for (const month of months) {
    const series = symbols.flatMap((s) => seriesBySymbol.get(s) ?? []);
    const lastInMonth = series
      .filter((p) => monthKey(p.date) === month)
      .map((p) => p.date)
      .sort()
      .pop();
    dates.push(lastInMonth ?? month + '-01');
  }
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];
  // Basket simulation. Only invested (non-excluded) legs hold shares;
  // the excluded legs' weight is tracked as uninvested cash, which is
  // part of the basket value every month and is restored at each
  // rebalance (targets are computed on the full basket value, so the
  // cash remainder is exactly the excluded weight share).
  const basketValues: number[] = [];
  let shares = new Map<string, number>();
  let cash = initialCapital;
  investedWeights.forEach((w) => {
    const symbol = w.symbol.toUpperCase();
    const allocated = (initialCapital * w.weight) / 100;
    cash -= allocated;
    shares.set(symbol, allocated / (closes.get(symbol)?.[0] ?? 1));
  });
  let turnoverDollars = 0;
  let tradeCount = 0;
  const isRebalanceMonth = (month: string): boolean => {
    if (rebalance === 'monthly') return true;
    if (rebalance === 'quarterly') return month.endsWith('-03') || month.endsWith('-06') || month.endsWith('-09') || month.endsWith('-12');
    return false;
  };
  for (let i = 0; i < months.length; i++) {
    let value = cash;
    for (const [symbol, qty] of shares) value += qty * (closes.get(symbol)?.[i] ?? 0);
    basketValues.push(value);
    if (isRebalanceMonth(months[i]) && i < months.length - 1) {
      const next = new Map<string, number>();
      let targetTotal = 0;
      investedWeights.forEach((w) => {
        const symbol = w.symbol.toUpperCase();
        const currentValue = (shares.get(symbol) ?? 0) * (closes.get(symbol)?.[i] ?? 0);
        const targetValue = (value * w.weight) / 100;
        targetTotal += targetValue;
        const traded = Math.abs(targetValue - currentValue);
        turnoverDollars += traded;
        if (traded > Math.max(1, value * 0.001)) tradeCount += 1;
        next.set(symbol, targetValue / (closes.get(symbol)?.[i] ?? 1));
      });
      shares = next;
      cash = value - targetTotal;
    }
  }
  const basketMetrics = computeReturnMetrics(basketValues, riskFreeRate);
  const resultSeries: BacktestSeriesResult[] = [
    summarize(recipe.name, basketValues, initialCapital, firstDate, lastDate, {
      ...basketMetrics,
      turnoverPct: (turnoverDollars / initialCapital) * 100,
      tradeCount,
    }),
  ];
  for (const benchmark of benchmarks) {
    const symbol = benchmark.toUpperCase();
    const row = closes.get(symbol) ?? [];
    const values = row.map((close) => (initialCapital * close) / row[0]);
    resultSeries.push(
      summarize(symbol, values, initialCapital, firstDate, lastDate, {
        ...computeReturnMetrics(values, riskFreeRate),
        turnoverPct: 0,
        tradeCount: 0,
      }),
    );
  }
  return {
    recipeName: recipe.name,
    start,
    end,
    initialCapital,
    rebalance,
    dates,
    series: resultSeries,
  };
}

export async function runBacktest(
  recipe: Recipe,
  options: BacktestOptions,
  provider: PriceProvider,
): Promise<BacktestResult> {
  const { start, end } = options;
  const initialCapital = options.initialCapital ?? 10000;
  const benchmarks = options.benchmarks ?? ['SPY', 'QQQ'];
  if (!(start < end)) throw new Error('Backtest start date must be before its end date.');
  if (!(initialCapital > 0)) throw new Error('Initial capital must be greater than 0.');
  const weightTotal = recipe.targetWeights.reduce((sum, w) => sum + w.weight, 0);
  if (Math.abs(weightTotal - 100) > 0.01) {
    throw new Error('Recipe weights add up to ' + weightTotal + '%, not 100%.');
  }
  const symbols = [
    ...new Set([
      ...recipe.targetWeights.map((w) => w.symbol.toUpperCase()),
      ...benchmarks.map((b) => b.toUpperCase()),
    ]),
  ];
  const seriesBySymbol = new Map<string, PricePoint[]>();
  for (const symbol of symbols) {
    seriesBySymbol.set(symbol, await provider.getPrices(symbol, start, end));
  }
  return runBacktestFromSeries(recipe, options, seriesBySymbol);
}
