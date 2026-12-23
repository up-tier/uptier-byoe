/**
 * Direct-indexing-lite core: weight building (top-N + completion +
 * exclusions), holdings diff for refresh preview, tracking error, and
 * config validation on backup/sharing import paths.
 */
import { describe, it, expect } from 'vitest';
import {
  buildDirectIndexWeights,
  diffHoldings,
  trackingError,
} from '../src/core/recipe/directIndex.js';
import {
  parseRecipeShare,
  serializeRecipeShare,
} from '../src/core/recipe/recipeSharing.js';
import {
  buildBackupData,
  parseBackup,
  serializeBackup,
} from '../src/core/storage/backup.js';
import { DEFAULT_STATE } from '../src/core/storage/localStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { PricePoint } from '../src/core/backtest/backtester.js';

const HOLDINGS = [
  { symbol: 'AAA', weight: 30 },
  { symbol: 'BBB', weight: 25 },
  { symbol: 'CCC', weight: 20 },
  { symbol: 'DDD', weight: 15 },
  { symbol: 'EEE', weight: 10 },
];

describe('buildDirectIndexWeights', () => {
  it('keeps top-N and holds the tail as the completion ETF', () => {
    const build = buildDirectIndexWeights(HOLDINGS, { topN: 3, completionSymbol: 'SPY' });
    expect(build.keptCount).toBe(3);
    expect(build.coveragePercent).toBe(75);
    expect(build.completionWeightPercent).toBe(25);
    const bySymbol = new Map(build.weights.map((w) => [w.symbol, w.weight]));
    expect(bySymbol.get('AAA')).toBe(30);
    expect(bySymbol.get('SPY')).toBe(25);
    expect(build.weights.reduce((acc, w) => acc + w.weight, 0)).toBeCloseTo(100, 1);
  });

  it('redistributes excluded weight over kept stocks, never into completion', () => {
    const build = buildDirectIndexWeights(HOLDINGS, {
      topN: 3,
      excludeSymbols: ['AAA'],
      completionSymbol: 'SPY',
    });
    // Top 3 non-excluded: BBB, CCC, DDD (60). AAA's 30 redistributed
    // proportionally -> stocks total 90, completion is EEE's 10 only.
    expect(build.keptCount).toBe(3);
    expect(build.completionWeightPercent).toBe(10);
    const bySymbol = new Map(build.weights.map((w) => [w.symbol, w]));
    expect(bySymbol.get('AAA')?.isExcluded).toBe(true);
    expect(bySymbol.get('BBB')?.weight).toBeCloseTo(37.5, 1);
    expect(build.weights.reduce((acc, w) => acc + w.weight, 0)).toBeCloseTo(100, 1);
  });

  it('scales kept stocks to 100 without a completion holding', () => {
    const build = buildDirectIndexWeights(HOLDINGS, { topN: 2, completionSymbol: null });
    expect(build.completionWeightPercent).toBe(0);
    expect(build.weights.reduce((acc, w) => acc + w.weight, 0)).toBeCloseTo(100, 1);
    expect(build.weights[0].symbol).toBe('AAA');
  });

  it('normalizes holdings that do not sum to 100', () => {
    const build = buildDirectIndexWeights(
      HOLDINGS.map((h) => ({ ...h, weight: h.weight / 2 })),
      { topN: 3, completionSymbol: 'SPY' },
    );
    expect(build.coveragePercent).toBe(75);
    expect(build.completionWeightPercent).toBe(25);
  });

  it('keeps everything when topN is undefined', () => {
    const build = buildDirectIndexWeights(HOLDINGS, { completionSymbol: 'SPY' });
    expect(build.keptCount).toBe(5);
    expect(build.completionWeightPercent).toBe(0);
  });
});

describe('diffHoldings', () => {
  it('reports added, dropped, and changed names', () => {
    const diff = diffHoldings(HOLDINGS, [
      { symbol: 'AAA', weight: 35 },
      { symbol: 'BBB', weight: 25 },
      { symbol: 'CCC', weight: 20 },
      { symbol: 'FFF', weight: 20 },
    ]);
    expect(diff.added).toEqual(['FFF']);
    expect(diff.dropped).toEqual(['DDD', 'EEE']);
    expect(diff.changed.map((c) => c.symbol)).toContain('AAA');
  });
});

describe('trackingError', () => {
  function series(start: number, dailyDrift: number, days = 60): PricePoint[] {
    const points: PricePoint[] = [];
    let close = start;
    for (let i = 0; i < days; i++) {
      const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      points.push({ date, close });
      close *= 1 + dailyDrift + (i % 2 === 0 ? 0.001 : -0.001);
    }
    return points;
  }

  it('is near zero when the portfolio is the benchmark', () => {
    const prices = new Map([['SPY', series(100, 0.0005)]]);
    const result = trackingError([{ symbol: 'SPY', weight: 100 }], prices, 'SPY');
    expect(result).not.toBeNull();
    expect(result!.annualizedPercent).toBeLessThan(0.01);
    expect(result!.observations).toBe(59);
  });

  it('returns null without enough benchmark history', () => {
    const prices = new Map([['SPY', series(100, 0.0005, 10)]]);
    expect(trackingError([{ symbol: 'SPY', weight: 100 }], prices, 'SPY')).toBeNull();
  });

  it('returns null when priced holdings cover too little weight', () => {
    const prices = new Map([['SPY', series(100, 0.0005)]]);
    const result = trackingError(
      [
        { symbol: 'AAA', weight: 90 },
        { symbol: 'SPY', weight: 10 },
      ],
      prices,
      'SPY',
    );
    expect(result).toBeNull();
  });
});

describe('directIndex config validation', () => {
  function makeRecipe(): Recipe {
    return {
      id: 'recipe-di',
      name: 'SPY Direct Index',
      targetWeights: [
        { symbol: 'AAA', weight: 75 },
        { symbol: 'SPY', weight: 25 },
      ],
      driftBand: { thresholdPercent: 2 },
      cashBuffer: { reservePercent: 1 },
      excludedHoldings: [],
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      mirror: {
        sources: [{ etfSymbol: 'SPY', blendWeight: 100, asOfDate: '2026-09-30', holdings: HOLDINGS }],
        topNHoldings: 3,
        excludeSymbols: [],
        normalizeWeights: true,
        mirroredAt: '2026-12-12T20:00:00.000Z',
      },
      directIndex: { etf: 'SPY', completionSymbol: 'SPY' },
    };
  }

  it('round-trips through recipe sharing', () => {
    const parsed = parseRecipeShare(serializeRecipeShare(makeRecipe()));
    expect(parsed.recipe.directIndex).toEqual({ etf: 'SPY', completionSymbol: 'SPY' });
  });

  it('rejects a shared file with an invalid direct-index ETF', () => {
    const recipe = makeRecipe();
    recipe.directIndex!.etf = 'SP Y; DROP';
    expect(() => parseRecipeShare(serializeRecipeShare(recipe))).toThrow(/not a valid ticker/);
  });

  it('round-trips through backup restore', () => {
    const state = structuredClone(DEFAULT_STATE);
    state.recipes = [makeRecipe()];
    state.activeRecipeId = 'recipe-di';
    const text = serializeBackup(
      buildBackupData(
        { orders: [], fills: [], plans: [], snapshots: [], costBasis: {} },
        state,
      ),
    );
    const parsed = parseBackup(text);
    expect(parsed.localState.recipes[0].directIndex).toEqual({
      etf: 'SPY',
      completionSymbol: 'SPY',
    });
  });
});
