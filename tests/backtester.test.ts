import { describe, expect, it } from 'vitest';
import type { Recipe } from '../src/core/types/recipe.js';
import {
  parsePriceCsv,
  runBacktest,
  runBacktestFromSeries,
} from '../src/core/backtest/backtester.js';
import { samplePriceProvider, SAMPLE_END, SAMPLE_PRICES_CSV, SAMPLE_START } from '../src/core/backtest/samplePrices.js';

const recipe: Recipe = {
  id: 'r1',
  name: 'Growth 60/40',
  targetWeights: [
    { symbol: 'VOO', weight: 60 },
    { symbol: 'QQQ', weight: 40 },
  ],
  driftBand: { thresholdPercent: 2 },
  cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
  excludedHoldings: [],
  createdAt: '2026-11-23T00:00:00.000Z',
  updatedAt: '2026-11-23T00:00:00.000Z',
};

const options = { start: SAMPLE_START, end: SAMPLE_END, initialCapital: 10000 };

describe('runBacktest', () => {
  it('returns the basket plus SPY and QQQ series over the sample months', async () => {
    const result = await runBacktest(recipe, options, samplePriceProvider());
    expect(result.dates).toHaveLength(12);
    expect(result.dates[0]).toBe('2024-01-31');
    expect(result.dates[11]).toBe('2024-12-31');
    expect(result.series.map((s) => s.label)).toEqual(['Growth 60/40', 'SPY', 'QQQ']);
    for (const series of result.series) {
      expect(series.values).toHaveLength(12);
      expect(series.values[0]).toBe(10000);
      expect(series.finalValue).toBeGreaterThan(10000);
    }
  });

  it('places the 60/40 basket return between SPY and QQQ on the sample data', async () => {
    const result = await runBacktest(recipe, options, samplePriceProvider());
    const [basket, spy, qqq] = result.series;
    expect(basket.totalReturnPct).toBeGreaterThan(spy.totalReturnPct);
    expect(basket.totalReturnPct).toBeLessThan(qqq.totalReturnPct);
    expect(spy.totalReturnPct).toBeCloseTo(16.84, 1);
    expect(qqq.totalReturnPct).toBeCloseTo(26.22, 1);
  });

  it('runs the seeded default recipe, whose symbols the sample set covers', async () => {
    const barbell: Recipe = {
      ...recipe,
      name: 'Tech & Dividend Barbell',
      targetWeights: [
        { symbol: 'AAPL', weight: 20 },
        { symbol: 'MSFT', weight: 20 },
        { symbol: 'NVDA', weight: 20 },
        { symbol: 'SCHD', weight: 20 },
        { symbol: 'AVGO', weight: 20 },
      ],
    };
    const result = await runBacktest(barbell, options, samplePriceProvider());
    expect(result.series).toHaveLength(3);
    expect(result.series[0].label).toBe('Tech & Dividend Barbell');
    expect(result.series[0].finalValue).toBeGreaterThan(10000);
  });

  it('gives a different final value with monthly rebalancing than buy-and-hold', async () => {
    const monthly = await runBacktest(recipe, options, samplePriceProvider());
    const buyHold = await runBacktest(recipe, { ...options, rebalance: 'none' }, samplePriceProvider());
    expect(monthly.series[0].finalValue).not.toBeCloseTo(buyHold.series[0].finalValue, 2);
  });

  it('reports a positive max drawdown for SPY through the sample dip', async () => {
    const result = await runBacktest(recipe, options, samplePriceProvider());
    const spy = result.series[1];
    expect(spy.maxDrawdownPct).toBeGreaterThan(0);
    expect(spy.maxDrawdownPct).toBeLessThan(10);
  });

  it('annualizes the return: CAGR is above the 11-month total return', async () => {
    const result = await runBacktest(recipe, options, samplePriceProvider());
    const spy = result.series[1];
    expect(spy.cagrPct).toBeGreaterThan(spy.totalReturnPct);
  });

  it('throws when a recipe symbol has no price data', async () => {
    const missing: Recipe = {
      ...recipe,
      targetWeights: [{ symbol: 'SCHB', weight: 100 }],
    };
    await expect(runBacktest(missing, options, samplePriceProvider())).rejects.toThrow('No price data for SCHB');
  });

  it('throws when the start date is not before the end date', async () => {
    await expect(
      runBacktest(recipe, { ...options, start: SAMPLE_END, end: SAMPLE_START }, samplePriceProvider()),
    ).rejects.toThrow('start date must be before');
  });

  it('matches runBacktestFromSeries on the same price series', async () => {
    const viaProvider = await runBacktest(recipe, options, samplePriceProvider());
    const fromSeries = runBacktestFromSeries(recipe, options, parsePriceCsv(SAMPLE_PRICES_CSV));
    expect(fromSeries).toEqual(viaProvider);
  });

});

describe('parsePriceCsv', () => {
  it('parses rows and skips the header and bad rows', () => {
    const csv = [
      'date,symbol,close',
      '2024-01-31,SPY,475',
      '2024-02-29,SPY,482',
      'not-a-date,SPY,500',
      '2024-03-31,SPY,not-a-number',
      '',
    ].join(String.fromCharCode(10));
    const parsed = parsePriceCsv(csv);
    expect(parsed.get('SPY')).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
    ]);
  });
});
