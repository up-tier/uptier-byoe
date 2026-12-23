import { describe, expect, it } from 'vitest';
import {
  computeReturnMetrics,
  MapPriceProvider,
  parsePriceCsv,
  runBacktest,
  summarize,
} from '../src/core/backtest/backtester.js';
import type { Recipe } from '../src/core/types/recipe.js';

const recipe: Recipe = {
  id: 'test',
  name: 'Test',
  targetWeights: [
    { symbol: 'AAPL', weight: 50 },
    { symbol: 'MSFT', weight: 50 },
  ],
};

/** Seven month-end closes per symbol; AAPL and MSFT drift apart so rebalancing trades. */
function driftProvider() {
  const rows: string[] = ['date,symbol,close'];
  const closes: Record<string, number[]> = {
    AAPL: [100, 110, 105, 120, 115, 130, 125],
    MSFT: [100, 95, 100, 90, 100, 95, 105],
    SPY: [100, 101, 102, 103, 104, 105, 106],
    QQQ: [100, 102, 101, 103, 102, 104, 105],
  };
  const dates = ['2024-01-31', '2024-02-29', '2024-03-29', '2024-04-30', '2024-05-31', '2024-06-28', '2024-07-31'];
  for (const symbol of Object.keys(closes)) {
    closes[symbol].forEach((close, i) => rows.push(`${dates[i]},${symbol},${close}`));
  }
  return new MapPriceProvider(parsePriceCsv(rows.join('\n')));
}

describe('computeReturnMetrics', () => {
  it('annualises volatility and Sharpe from monthly returns', () => {
    // Monthly returns +10%, -10%, +10%: mean 3.333%, population sd 9.428%,
    // annualised vol 32.66%, Sharpe (0.4 - 0.02) / 0.3266 = 1.16 at rf 2%.
    const metrics = computeReturnMetrics([10000, 11000, 9900, 10890], 0.02);
    expect(metrics.volatilityPct).toBeCloseTo(32.66, 2);
    expect(metrics.sharpe).toBeCloseTo(1.16, 2);
  });

  it('returns zeros for a flat or too-short curve', () => {
    expect(computeReturnMetrics([10000, 10000, 10000], 0.02)).toEqual({ volatilityPct: 0, sharpe: 0 });
    expect(computeReturnMetrics([10000], 0.02)).toEqual({ volatilityPct: 0, sharpe: 0 });
    expect(computeReturnMetrics([], 0.02)).toEqual({ volatilityPct: 0, sharpe: 0 });
  });
});

describe('summarize', () => {
  it('reports max drawdown as a positive magnitude', () => {
    const summary = summarize('X', [10000, 12000, 9000, 11000], 10000, '2024-01-01', '2024-04-01');
    expect(summary.maxDrawdownPct).toBeCloseTo(25, 2);
    expect(summary.maxDrawdownPct).toBeGreaterThan(0);
  });

  it('carries the extra metrics through, defaulting them to zero', () => {
    const withMetrics = summarize('X', [10000, 11000], 10000, '2024-01-01', '2024-02-01', {
      volatilityPct: 5,
      sharpe: 1.5,
      turnoverPct: 10,
      tradeCount: 3,
    });
    expect(withMetrics.volatilityPct).toBe(5);
    expect(withMetrics.sharpe).toBe(1.5);
    expect(withMetrics.turnoverPct).toBe(10);
    expect(withMetrics.tradeCount).toBe(3);
    const defaults = summarize('X', [10000, 11000], 10000, '2024-01-01', '2024-02-01');
    expect(defaults.volatilityPct).toBe(0);
    expect(defaults.sharpe).toBe(0);
    expect(defaults.turnoverPct).toBe(0);
    expect(defaults.tradeCount).toBe(0);
  });
});

describe('runBacktest rebalancing', () => {
  const options = { start: '2024-01-01', end: '2024-07-31', initialCapital: 10000 };

  it('counts 10 trades with monthly rebalancing', async () => {
    const result = await runBacktest(recipe, { ...options, rebalance: 'monthly' }, driftProvider());
    const basket = result.series[0];
    expect(basket.tradeCount).toBe(10);
    expect(basket.turnoverPct).toBeCloseTo(42.85, 1);
    expect(basket.finalValue).toBeCloseTo(11687, 0);
  });

  it('counts fewer trades with quarterly rebalancing (March and June only)', async () => {
    const result = await runBacktest(recipe, { ...options, rebalance: 'quarterly' }, driftProvider());
    const basket = result.series[0];
    expect(basket.tradeCount).toBe(4);
    expect(basket.turnoverPct).toBeCloseTo(17.26, 1);
    expect(basket.finalValue).toBeCloseTo(11588.5, 0);
  });

  it('trades nothing with rebalancing off, and ends at the buy-and-hold value', async () => {
    const result = await runBacktest(recipe, { ...options, rebalance: 'none' }, driftProvider());
    const basket = result.series[0];
    expect(basket.tradeCount).toBe(0);
    expect(basket.turnoverPct).toBe(0);
    expect(basket.finalValue).toBe(11500);
  });

  it('gives a different final value with rebalancing than buy-and-hold', async () => {
    const monthly = await runBacktest(recipe, { ...options, rebalance: 'monthly' }, driftProvider());
    const hold = await runBacktest(recipe, { ...options, rebalance: 'none' }, driftProvider());
    expect(monthly.series[0].finalValue).not.toBe(hold.series[0].finalValue);
    expect(monthly.series[0].finalValue).toBeGreaterThan(hold.series[0].finalValue);
  });
});

describe('runBacktest benchmark comparison', () => {
  it('reports SPY and QQQ side by side with metrics and no turnover', async () => {
    const result = await runBacktest(
      recipe,
      { start: '2024-01-01', end: '2024-07-31', rebalance: 'monthly' },
      driftProvider(),
    );
    expect(result.series).toHaveLength(3);
    expect(result.series[1].label).toBe('SPY');
    expect(result.series[2].label).toBe('QQQ');
    for (const benchmark of result.series.slice(1)) {
      expect(Number.isFinite(benchmark.volatilityPct)).toBe(true);
      expect(Number.isFinite(benchmark.sharpe)).toBe(true);
      expect(benchmark.volatilityPct).toBeGreaterThan(0);
      expect(benchmark.turnoverPct).toBe(0);
      expect(benchmark.tradeCount).toBe(0);
    }
    expect(result.series[0].volatilityPct).toBeGreaterThan(0);
    expect(Number.isFinite(result.series[0].sharpe)).toBe(true);
  });
});

describe('runBacktest validation', () => {
  it('throws when the start date is not before the end date', async () => {
    await expect(
      runBacktest(recipe, { start: '2024-07-31', end: '2024-01-01' }, driftProvider()),
    ).rejects.toThrow('start date must be before');
  });
});
