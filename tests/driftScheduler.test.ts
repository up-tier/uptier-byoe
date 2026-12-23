import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DriftScheduler,
  evaluatePortfolioDrift,
  intervalMsForFrequency,
  maxDriftPercentLight,
  type DriftAlertEvent,
} from '../src/core/scheduler/driftScheduler.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

/**
 * Cheap drift checking (#8): a weight-only light check gates the full plan,
 * the interval is derived from the configured frequency, and alert
 * listeners can be removed again.
 */
function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: 'recipe-1',
    name: 'Test Barbell',
    targetWeights: [
      { symbol: 'AAPL', weight: 50 },
      { symbol: 'MSFT', weight: 50 },
    ],
    driftBand: { thresholdPercent: 5 },
    cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
    excludedHoldings: [],
    createdAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    accountId: 'acct-1',
    brokerName: 'Robinhood',
    settledCash: 0,
    unsettledCash: 0,
    totalAccountValue: 10000,
    totalInvestedEquity: 10000,
    totalCash: 0,
    positions: [
      { symbol: 'AAPL', quantity: 10, lastPrice: 500, currentValue: 5000, costBasis: 400 },
      { symbol: 'MSFT', quantity: 10, lastPrice: 500, currentValue: 5000, costBasis: 400 },
    ],
    cashSweepFunds: [],
    lastUpdated: '2026-11-24T10:00:00.000Z',
    ...overrides,
  };
}

/** A recipe/snapshot pair 10 points over the 5-point threshold. */
function breachingPair(): { recipe: Recipe; snapshot: AccountSnapshot } {
  return {
    recipe: makeRecipe(),
    snapshot: makeSnapshot({
      positions: [
        { symbol: 'AAPL', quantity: 12, lastPrice: 500, currentValue: 6000, costBasis: 400 },
        { symbol: 'MSFT', quantity: 8, lastPrice: 500, currentValue: 4000, costBasis: 400 },
      ],
    }),
  };
}

describe('intervalMsForFrequency (#8)', () => {
  it('derives the interval from the configured frequency', () => {
    expect(intervalMsForFrequency('hourly')).toBe(60 * 60 * 1000);
    expect(intervalMsForFrequency('daily')).toBe(24 * 60 * 60 * 1000);
    expect(intervalMsForFrequency('weekly')).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe('maxDriftPercentLight (#8)', () => {
  it('returns 0 when the weights match the recipe', () => {
    expect(maxDriftPercentLight(makeRecipe(), makeSnapshot())).toBe(0);
  });

  it('returns the largest per-symbol drift', () => {
    const { snapshot } = breachingPair();
    expect(maxDriftPercentLight(makeRecipe(), snapshot)).toBe(10);
  });

  it('counts a holding the recipe does not hold at target weight 0', () => {
    const snapshot = makeSnapshot({
      positions: [
        { symbol: 'AAPL', quantity: 10, lastPrice: 500, currentValue: 5000, costBasis: 400 },
        { symbol: 'MSFT', quantity: 8, lastPrice: 500, currentValue: 4000, costBasis: 400 },
        { symbol: 'NVDA', quantity: 1, lastPrice: 1000, currentValue: 1000, costBasis: 800 },
      ],
    });
    // AAPL 50/50, MSFT 40/50 (drift 10), NVDA 10/0 (drift 10) -> max 10.
    expect(maxDriftPercentLight(makeRecipe(), snapshot)).toBe(10);
  });

  it('skips cash-equivalent positions', () => {
    const snapshot = makeSnapshot({
      positions: [
        { symbol: 'AAPL', quantity: 10, lastPrice: 500, currentValue: 5000, costBasis: 400 },
        { symbol: 'MSFT', quantity: 10, lastPrice: 500, currentValue: 5000, costBasis: 400 },
        { symbol: 'CASH', quantity: 5000, lastPrice: 1, currentValue: 5000, costBasis: 1, isCashEquivalent: true },
      ],
    });
    // The cash-equivalent is skipped, so the drift stays 0 even though a
    // cash position is present; had it counted, it would read as 50% drift.
    expect(maxDriftPercentLight(makeRecipe(), snapshot)).toBe(0);
  });

  it('counts an excluded holding at target weight 0 (upper bound)', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'AAPL', weight: 50, isExcluded: true },
        { symbol: 'MSFT', weight: 50 },
      ],
    });
    // AAPL is excluded, so its target is 0; held at 50% it drifts 50.
    // The full planner leaves excluded holdings out of maxDriftPercent,
    // so the light check is an upper bound, never an under-estimate.
    expect(maxDriftPercentLight(recipe, makeSnapshot())).toBe(50);
  });

  it('returns 0 when the account value is 0', () => {
    expect(maxDriftPercentLight(makeRecipe(), makeSnapshot({ totalAccountValue: 0, positions: [] }))).toBe(0);
  });
});

describe('evaluatePortfolioDrift (#8)', () => {
  it('returns null without building a plan when the light check is within threshold', () => {
    expect(evaluatePortfolioDrift(makeRecipe(), makeSnapshot())).toBeNull();
  });

  it('returns the full plan drift when the light check may breach', () => {
    const { recipe, snapshot } = breachingPair();
    const result = evaluatePortfolioDrift(recipe, snapshot);
    expect(result).not.toBeNull();
    expect(result?.maxDriftPercent).toBe(10);
    expect(result?.isBalanced).toBe(false);
    expect(result?.thresholdPercent).toBe(5);
    expect(result?.recipeId).toBe('recipe-1');
    expect(result?.brokerName).toBe('Robinhood');
  });
});

describe('DriftScheduler (#8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeScheduler(enabled = true): DriftScheduler {
    return new DriftScheduler({
      enabled,
      frequency: 'daily',
      marketDaysOnly: false,
      marketHoursOnly: false,
    });
  }

  it('derives its interval from the configured frequency', () => {
    const hourly = new DriftScheduler({ enabled: true, frequency: 'hourly', marketDaysOnly: false, marketHoursOnly: false });
    expect(hourly.getIntervalMs()).toBe(60 * 60 * 1000);
    const weekly = new DriftScheduler({ enabled: true, frequency: 'weekly', marketDaysOnly: false, marketHoursOnly: false });
    expect(weekly.getIntervalMs()).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('raises an alert for a breaching pair and returns it', () => {
    const { recipe, snapshot } = breachingPair();
    const scheduler = makeScheduler();
    const seen: DriftAlertEvent[] = [];
    scheduler.onAlert((event) => {
      seen.push(event);
    });
    const alerts = scheduler.triggerScan([recipe], [snapshot]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].maxDriftPercent).toBe(10);
    expect(alerts[0].recipeName).toBe('Test Barbell');
    expect(alerts[0].brokerName).toBe('Robinhood');
    expect(alerts[0].thresholdPercent).toBe(5);
    expect(seen).toHaveLength(1);
  });

  it('raises no alert when the pair is within threshold', () => {
    const scheduler = makeScheduler();
    expect(scheduler.triggerScan([makeRecipe()], [makeSnapshot()])).toEqual([]);
  });

  it('raises no alert when disabled', () => {
    const { recipe, snapshot } = breachingPair();
    const scheduler = makeScheduler(false);
    expect(scheduler.triggerScan([recipe], [snapshot])).toEqual([]);
  });

  it('lets an alert listener be removed via the returned unsubscribe', () => {
    const { recipe, snapshot } = breachingPair();
    const scheduler = makeScheduler();
    const seen: string[] = [];
    const unsubscribe = scheduler.onAlert((event) => {
      seen.push(event.recipeName);
    });
    scheduler.triggerScan([recipe], [snapshot]);
    expect(seen).toEqual(['Test Barbell']);
    unsubscribe();
    scheduler.triggerScan([recipe], [snapshot]);
    expect(seen).toEqual(['Test Barbell']);
  });

  it('lets an alert listener be removed via off()', () => {
    const { recipe, snapshot } = breachingPair();
    const scheduler = makeScheduler();
    const seen: string[] = [];
    const callback = (event: DriftAlertEvent): void => {
      seen.push(event.recipeName);
    };
    scheduler.onAlert(callback);
    scheduler.off(callback);
    scheduler.triggerScan([recipe], [snapshot]);
    expect(seen).toEqual([]);
  });

  it('runs one scan immediately on start, then on the derived interval', async () => {
    const { recipe, snapshot } = breachingPair();
    const scheduler = new DriftScheduler({ enabled: true, frequency: 'hourly', marketDaysOnly: false, marketHoursOnly: false });
    const seen: number[] = [];
    scheduler.onAlert(() => {
      seen.push(1);
    });
    scheduler.start(
      () => [recipe],
      () => [snapshot],
    );
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(seen).toHaveLength(2);
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(seen).toHaveLength(2);
  });
});
