import { describe, expect, it } from 'vitest';
import {
  actualVsTarget,
  performanceVsBenchmark,
  sectorBreakdown,
  sectorFor,
  sleeveOverlap,
} from '../src/core/analytics/analytics.js';
import { runBacktestFromSeries, type PricePoint } from '../src/core/backtest/backtester.js';
import type { PositionHolding } from '../src/core/types/portfolio.js';
import type { AssetWeight, Recipe } from '../src/core/types/recipe.js';
import type { Sleeve } from '../src/core/types/sleeve.js';

function position(symbol: string, quantity: number, lastPrice: number): PositionHolding {
  return { symbol, quantity, lastPrice, currentValue: quantity * lastPrice };
}

function sleeve(id: string, name: string, weights: AssetWeight[]): Sleeve {
  return {
    id,
    name,
    accountId: 'acc-1',
    brokerIds: ['acc-1'],
    targetWeights: weights,
    allocationPercent: 50,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const balancedWeights: AssetWeight[] = [
  { symbol: 'AAPL', name: 'Apple', weight: 50, sector: 'Technology' },
  { symbol: 'MSFT', name: 'Microsoft', weight: 50, sector: 'Technology' },
];

const balancedPositions: PositionHolding[] = [position('AAPL', 26, 200), position('MSFT', 12, 400)];

describe('actual vs target allocation', () => {
  it('computes actual weight and drift against the total account value', () => {
    const rows = actualVsTarget(balancedWeights, balancedPositions, 11000);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      symbol: 'AAPL',
      targetWeight: 50,
      actualWeight: 47.27,
      driftPercent: -2.73,
      targetValue: 5500,
      currentValue: 5200,
      isExcluded: false,
      sector: 'Technology',
    });
    expect(rows[1]).toMatchObject({
      symbol: 'MSFT',
      targetWeight: 50,
      actualWeight: 43.64,
      driftPercent: -6.36,
      targetValue: 5500,
      currentValue: 4800,
      sector: 'Technology',
    });
  });

  it('lists holdings the recipe does not model, with target 0 and an Unknown sector', () => {
    const rows = actualVsTarget(balancedWeights, [...balancedPositions, position('TSLA', 5, 100)], 11000);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toMatchObject({
      symbol: 'TSLA',
      targetWeight: 0,
      actualWeight: 4.55,
      driftPercent: 4.55,
      targetValue: 0,
      currentValue: 500,
      isExcluded: false,
      sector: 'Unknown',
    });
  });

  it('carries the excluded flag through for a protected holding', () => {
    const weights: AssetWeight[] = [
      { symbol: 'AAPL', name: 'Apple', weight: 50, sector: 'Technology', isExcluded: true },
      { symbol: 'MSFT', name: 'Microsoft', weight: 50, sector: 'Technology' },
    ];
    const rows = actualVsTarget(weights, balancedPositions, 11000);
    expect(rows[0].isExcluded).toBe(true);
    expect(rows[1].isExcluded).toBe(false);
  });
});

describe('sectors', () => {
  it('resolves template tickers, is case-insensitive, and never guesses', () => {
    expect(sectorFor('AAPL')).toBe('Technology');
    expect(sectorFor('aapl')).toBe('Technology');
    expect(sectorFor('VOO')).toBe('Diversified');
    expect(sectorFor('BRK.B')).toBe('Financials');
    expect(sectorFor('XYZ')).toBe('Unknown');
  });

  it('prefers the sector the recipe itself carries', () => {
    expect(sectorFor('AAPL', 'Health Care')).toBe('Health Care');
  });

  it('totals each sector by current value, largest first', () => {
    const weights: AssetWeight[] = [
      { symbol: 'AAPL', weight: 40, sector: 'Technology' },
      { symbol: 'XOM', weight: 30, sector: 'Energy' },
      { symbol: 'VOO', weight: 30, sector: 'Diversified' },
    ];
    const positions = [
      position('AAPL', 20, 200),
      position('XOM', 20, 100),
      position('VOO', 10, 300),
      position('XYZ', 10, 100),
    ];
    const rows = actualVsTarget(weights, positions, 10000);
    const sectors = sectorBreakdown(rows, 10000);
    expect(sectors).toHaveLength(4);
    expect(sectors[0]).toMatchObject({ sector: 'Technology', value: 4000, weight: 40, symbols: ['AAPL'] });
    expect(sectors[1]).toMatchObject({ sector: 'Diversified', value: 3000, weight: 30, symbols: ['VOO'] });
    expect(sectors[2]).toMatchObject({ sector: 'Energy', value: 2000, weight: 20, symbols: ['XOM'] });
    expect(sectors[3]).toMatchObject({ sector: 'Unknown', value: 1000, weight: 10, symbols: ['XYZ'] });
  });
});

describe('sleeve overlap', () => {
  it('reports shared holdings and the Jaccard overlap percent', () => {
    const core = sleeve('sleeve-core', 'Core', [
      { symbol: 'AAPL', weight: 50 },
      { symbol: 'MSFT', weight: 50 },
    ]);
    const growth = sleeve('sleeve-growth', 'Growth', [
      { symbol: 'AAPL', weight: 40 },
      { symbol: 'NVDA', weight: 30 },
      { symbol: 'MSFT', weight: 30 },
    ]);
    const income = sleeve('sleeve-income', 'Income', [
      { symbol: 'SCHD', weight: 50 },
      { symbol: 'JNJ', weight: 50 },
    ]);
    const overlaps = sleeveOverlap([core, growth, income]);
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toMatchObject({
      sleeveAId: 'sleeve-core',
      sleeveAName: 'Core',
      sleeveBId: 'sleeve-growth',
      sleeveBName: 'Growth',
      sharedSymbols: ['AAPL', 'MSFT'],
      overlapPercent: 66.67,
    });
  });

  it('is 100% for identical sleeves and empty when sleeves share nothing', () => {
    const core = sleeve('sleeve-core', 'Core', [
      { symbol: 'AAPL', weight: 50 },
      { symbol: 'MSFT', weight: 50 },
    ]);
    const coreCopy = sleeve('sleeve-core-copy', 'Core copy', [
      { symbol: 'AAPL', weight: 50 },
      { symbol: 'MSFT', weight: 50 },
    ]);
    const income = sleeve('sleeve-income', 'Income', [
      { symbol: 'SCHD', weight: 50 },
      { symbol: 'JNJ', weight: 50 },
    ]);
    expect(sleeveOverlap([core, coreCopy])).toHaveLength(1);
    expect(sleeveOverlap([core, coreCopy])[0].overlapPercent).toBe(100);
    expect(sleeveOverlap([core, income])).toEqual([]);
    expect(sleeveOverlap([core])).toEqual([]);
    expect(sleeveOverlap([])).toEqual([]);
  });
});

describe('performance vs benchmark', () => {
  it('compares the recipe against SPY and QQQ from a backtest result', () => {
    const recipe: Recipe = {
      id: 'rec-1',
      name: 'Balanced',
      targetWeights: [
        { symbol: 'AAPL', weight: 50 },
        { symbol: 'MSFT', weight: 50 },
      ],
      driftBand: { thresholdPercent: 2.0 },
      cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
      excludedHoldings: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const dates = ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'];
    const points = (closes: number[]): PricePoint[] => closes.map((close, i) => ({ date: dates[i], close }));
    const series = new Map<string, PricePoint[]>([
      ['AAPL', points([100, 102, 104, 106, 108, 110])],
      ['MSFT', points([200, 202, 204, 206, 208, 210])],
      ['SPY', points([500, 505, 510, 515, 520, 525])],
      ['QQQ', points([400, 404, 408, 412, 416, 420])],
    ]);
    const result = runBacktestFromSeries(recipe, { start: '2026-01-01', end: '2026-06-30', benchmarks: ['SPY', 'QQQ'] }, series);
    const comparison = performanceVsBenchmark(result);
    expect(comparison.start).toBe('2026-01-01');
    expect(comparison.end).toBe('2026-06-30');
    expect(comparison.portfolio.label).toBe('Balanced');
    expect(comparison.portfolio.totalReturnPct).toBe(result.series[0].totalReturnPct);
    expect(comparison.portfolio.excessReturnPct).toBeNull();
    expect(comparison.benchmarks.map((row) => row.label)).toEqual(['SPY', 'QQQ']);
    expect(comparison.benchmarks[0].totalReturnPct).toBe(result.series[1].totalReturnPct);
    expect(comparison.benchmarks[0].excessReturnPct).toBeCloseTo(
      result.series[0].totalReturnPct - result.series[1].totalReturnPct,
      2,
    );
    expect(comparison.benchmarks[1].excessReturnPct).toBeCloseTo(
      result.series[0].totalReturnPct - result.series[2].totalReturnPct,
      2,
    );
    // AAPL rises about 2% a month and MSFT about 1%, so the 50/50 basket
    // beats both 1%-a-month benchmarks.
    expect(comparison.benchmarks[0].excessReturnPct).toBeGreaterThan(0);
    expect(comparison.benchmarks[1].excessReturnPct).toBeGreaterThan(0);
  });

  it('throws when the backtest result has no portfolio series', () => {
    expect(() =>
      performanceVsBenchmark({
        recipeName: 'Empty',
        start: '2026-01-01',
        end: '2026-06-30',
        initialCapital: 10000,
        rebalance: 'monthly',
        dates: [],
        series: [],
      }),
    ).toThrow('Backtest result has no portfolio series.');
  });
});
