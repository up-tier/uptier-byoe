/**
 * Direct-indexing-lite: hold the top-N stocks of an index directly
 * (for per-stock tax-loss harvesting and exclusions), with the tail
 * weight held as the ETF itself (the completion holding) so the
 * portfolio still tracks the index closely.
 *
 * Pure functions only: holdings snapshots in, target weights out.
 * Fetching holdings (TickerInside / issuer CSV) lives in etfHoldings.ts;
 * price fetching for tracking error lives in backtest/priceHistory.ts.
 */
import type { AssetWeight } from '../types/recipe.js';
import type { PricePoint } from '../backtest/backtester.js';

export interface DirectIndexHolding {
  symbol: string;
  name?: string;
  /** Weight in the fund, percent. Need not sum to exactly 100. */
  weight: number;
}

export interface DirectIndexBuild {
  /** Target weights summing to 100, excluded names as 0-weight rows. */
  weights: AssetWeight[];
  /** Percent of index weight held as individual stocks (before exclusions). */
  coveragePercent: number;
  /** Percent held as the completion ETF (0 when disabled or no tail). */
  completionWeightPercent: number;
  /** Number of individual stock positions kept. */
  keptCount: number;
}

/**
 * Build direct-index target weights from a holdings snapshot.
 *
 * - Holdings are normalized to 100% first (issuer files rarely sum
 *   exactly).
 * - The top `topN` non-excluded names are kept as individual stocks
 *   (`undefined` keeps all). Excluded weight is redistributed
 *   proportionally over the kept stocks — never into the completion
 *   ETF, which contains the excluded names.
 * - The remaining tail weight becomes the completion holding
 *   (`completionSymbol`, usually the ETF itself). With no completion
 *   symbol, kept stocks are scaled to 100 instead.
 */
export function buildDirectIndexWeights(
  holdings: DirectIndexHolding[],
  options: {
    topN?: number;
    excludeSymbols?: string[];
    completionSymbol?: string | null;
  } = {},
): DirectIndexBuild {
  const excludedSet = new Set(
    (options.excludeSymbols ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
  const total = holdings.reduce((acc, h) => acc + (h.weight > 0 ? h.weight : 0), 0);
  if (total <= 0) {
    return { weights: [], coveragePercent: 0, completionWeightPercent: 0, keptCount: 0 };
  }
  const normalized = holdings
    .filter((h) => h.weight > 0 && h.symbol.trim().length > 0)
    .map((h) => ({
      symbol: h.symbol.trim().toUpperCase(),
      name: h.name,
      weight: (h.weight / total) * 100,
    }))
    .sort((a, b) => b.weight - a.weight);

  const excluded = normalized.filter((h) => excludedSet.has(h.symbol));
  const candidates = normalized.filter((h) => !excludedSet.has(h.symbol));
  const topN = options.topN && options.topN > 0 ? Math.floor(options.topN) : undefined;
  const kept = topN === undefined ? candidates : candidates.slice(0, topN);
  const tail = topN === undefined ? [] : candidates.slice(topN);

  const keptWeight = kept.reduce((acc, h) => acc + h.weight, 0);
  const tailWeight = tail.reduce((acc, h) => acc + h.weight, 0);
  const excludedWeight = excluded.reduce((acc, h) => acc + h.weight, 0);
  const coveragePercent = keptWeight;

  const completionSymbol = options.completionSymbol?.trim().toUpperCase() || null;
  const useCompletion = completionSymbol !== null && tailWeight > 0.005;

  // Kept stocks absorb the excluded weight proportionally. Without a
  // completion holding they also absorb the tail (scaled to 100).
  const stockTargetTotal = useCompletion ? keptWeight + excludedWeight : 100;
  const scale = keptWeight > 0 ? stockTargetTotal / keptWeight : 0;

  const weights: AssetWeight[] = kept.map((h) => ({
    symbol: h.symbol,
    name: h.name,
    weight: Math.round(h.weight * scale * 100) / 100,
    isExcluded: false,
  }));
  let completionWeightPercent = 0;
  if (useCompletion) {
    completionWeightPercent = Math.round(tailWeight * 100) / 100;
    const existing = weights.find((w) => w.symbol === completionSymbol);
    if (existing) {
      existing.weight = Math.round((existing.weight + completionWeightPercent) * 100) / 100;
    } else {
      weights.push({
        symbol: completionSymbol,
        weight: completionWeightPercent,
        isExcluded: false,
      });
    }
  }
  for (const h of excluded) {
    weights.push({ symbol: h.symbol, name: h.name, weight: 0, isExcluded: true });
  }
  weights.sort((a, b) => b.weight - a.weight);
  return {
    weights,
    coveragePercent: Math.round(coveragePercent * 100) / 100,
    completionWeightPercent,
    keptCount: kept.length,
  };
}

export interface HoldingsDiff {
  added: string[];
  dropped: string[];
  changed: Array<{ symbol: string; fromPercent: number; toPercent: number }>;
}

/** Diff two holdings snapshots (normalized to 100% each) for refresh preview. */
export function diffHoldings(
  before: DirectIndexHolding[],
  after: DirectIndexHolding[],
  changedThresholdPercent = 0.1,
): HoldingsDiff {
  const normalize = (holdings: DirectIndexHolding[]) => {
    const total = holdings.reduce((acc, h) => acc + (h.weight > 0 ? h.weight : 0), 0);
    const map = new Map<string, number>();
    if (total <= 0) return map;
    for (const h of holdings) {
      const symbol = h.symbol.trim().toUpperCase();
      if (symbol && h.weight > 0) map.set(symbol, (h.weight / total) * 100);
    }
    return map;
  };
  const a = normalize(before);
  const b = normalize(after);
  const added = [...b.keys()].filter((s) => !a.has(s)).sort();
  const dropped = [...a.keys()].filter((s) => !b.has(s)).sort();
  const changed: HoldingsDiff['changed'] = [];
  for (const [symbol, from] of a) {
    const to = b.get(symbol);
    if (to !== undefined && Math.abs(to - from) >= changedThresholdPercent) {
      changed.push({
        symbol,
        fromPercent: Math.round(from * 100) / 100,
        toPercent: Math.round(to * 100) / 100,
      });
    }
  }
  changed.sort((x, y) => Math.abs(y.toPercent - y.fromPercent) - Math.abs(x.toPercent - x.fromPercent));
  return { added, dropped, changed };
}

/**
 * Annualized tracking error of a fixed-weight portfolio vs. a benchmark
 * ETF, from daily closes: stdev of daily return differences × √252.
 * Weights are percent. Returns null when there is not enough aligned
 * data or priced holdings cover under 80% of portfolio weight — a
 * made-up number would be worse than none.
 */
export function trackingError(
  weights: Array<{ symbol: string; weight: number }>,
  pricesBySymbol: Map<string, PricePoint[]>,
  benchmarkSymbol: string,
): { annualizedPercent: number; observations: number } | null {
  const benchmark = pricesBySymbol.get(benchmarkSymbol.toUpperCase());
  if (!benchmark || benchmark.length < 31) return null;

  const active = weights.filter((w) => w.weight > 0);
  const totalWeight = active.reduce((acc, w) => acc + w.weight, 0);
  if (totalWeight <= 0) return null;
  const priced = active.filter((w) => (pricesBySymbol.get(w.symbol.toUpperCase())?.length ?? 0) >= 2);
  const pricedWeight = priced.reduce((acc, w) => acc + w.weight, 0);
  if (pricedWeight / totalWeight < 0.8) return null;

  const closesBySymbol = new Map<string, Map<string, number>>();
  for (const w of priced) {
    const map = new Map<string, number>();
    for (const p of pricesBySymbol.get(w.symbol.toUpperCase())!) map.set(p.date, p.close);
    closesBySymbol.set(w.symbol.toUpperCase(), map);
  }
  const benchmarkCloses = new Map(benchmark.map((p) => [p.date, p.close]));
  const dates = [...benchmarkCloses.keys()].sort();

  const diffs: number[] = [];
  for (let i = 1; i < dates.length; i++) {
    const prev = dates[i - 1];
    const date = dates[i];
    const benchPrev = benchmarkCloses.get(prev)!;
    const benchNow = benchmarkCloses.get(date)!;
    if (benchPrev <= 0) continue;
    const benchReturn = benchNow / benchPrev - 1;
    let portfolioReturn = 0;
    let coveredWeight = 0;
    for (const w of priced) {
      const closes = closesBySymbol.get(w.symbol.toUpperCase())!;
      const p0 = closes.get(prev);
      const p1 = closes.get(date);
      if (p0 === undefined || p1 === undefined || p0 <= 0) continue;
      portfolioReturn += (w.weight / pricedWeight) * (p1 / p0 - 1);
      coveredWeight += w.weight;
    }
    if (coveredWeight / pricedWeight < 0.8) continue;
    diffs.push(portfolioReturn - benchReturn);
  }
  if (diffs.length < 30) return null;
  const mean = diffs.reduce((acc, d) => acc + d, 0) / diffs.length;
  const variance =
    diffs.reduce((acc, d) => acc + (d - mean) * (d - mean), 0) / (diffs.length - 1);
  return {
    annualizedPercent: Math.round(Math.sqrt(variance) * Math.sqrt(252) * 10000) / 100,
    observations: diffs.length,
  };
}
