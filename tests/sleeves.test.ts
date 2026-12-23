import { describe, expect, it } from 'vitest';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';
import type { Recipe } from '../src/core/types/recipe.js';
import {
  allocateSnapshotToSleeve,
  calculateSleevePlan,
  calculateSleevePlans,
  createSleeve,
  sleeveToRecipe,
  validateSleeves,
} from '../src/core/rebalancing/sleeves.js';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';

const snapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'VOO', quantity: 40, lastPrice: 200, currentValue: 8000 },
    { symbol: 'QQQ', quantity: 10, lastPrice: 200, currentValue: 2000 },
  ],
  totalCash: 2000,
  totalInvestedEquity: 10000,
  totalAccountValue: 12000,
  lastUpdated: '2026-11-23T00:00:00.000Z',
};

// Same account, but also holding VTI: a sleeve can only buy a symbol
// the rebalancer has a price for, so the income sleeve needs VTI held.
const snapshotWithVti: AccountSnapshot = {
  ...snapshot,
  positions: [
    ...snapshot.positions,
    { symbol: 'VTI', quantity: 5, lastPrice: 200, currentValue: 1000 },
  ],
  totalInvestedEquity: 11000,
  totalAccountValue: 13000,
};

const growthInput = {
  name: 'Growth',
  accountId: 'acc-1',
  targetWeights: [
    { symbol: 'VOO', weight: 60 },
    { symbol: 'QQQ', weight: 40 },
  ],
  allocationPercent: 50,
};

const incomeInput = {
  name: 'Income',
  accountId: 'acc-1',
  targetWeights: [{ symbol: 'VTI', weight: 100 }],
  allocationPercent: 50,
};

describe('createSleeve', () => {
  it('creates a sleeve with an id and timestamps', () => {
    const sleeve = createSleeve(growthInput);
    expect(sleeve.id).toMatch(/^sleeve-/);
    expect(sleeve.name).toBe('Growth');
    expect(sleeve.accountId).toBe('acc-1');
    expect(sleeve.targetWeights).toEqual(growthInput.targetWeights);
    expect(sleeve.allocationPercent).toBe(50);
    expect(sleeve.createdAt).toBeTruthy();
    expect(sleeve.updatedAt).toBeTruthy();
  });
});

describe('allocateSnapshotToSleeve', () => {
  it('keeps only the sleeve symbols and its share of cash', () => {
    const sleeve = createSleeve(growthInput);
    const sliced = allocateSnapshotToSleeve(snapshot, sleeve);
    expect(sliced.positions.map((p) => p.symbol).sort()).toEqual(['QQQ', 'VOO']);
    expect(sliced.totalCash).toBe(1000);
    expect(sliced.totalInvestedEquity).toBe(10000);
    expect(sliced.totalAccountValue).toBe(11000);
  });

  it('gives an empty sleeve only its share of cash', () => {
    const sleeve = createSleeve({ name: 'Empty', accountId: 'acc-1', targetWeights: [{ symbol: 'SCHB', weight: 100 }], allocationPercent: 50 });
    const sliced = allocateSnapshotToSleeve(snapshot, sleeve);
    expect(sliced.positions).toEqual([]);
    expect(sliced.totalCash).toBe(1000);
    expect(sliced.totalAccountValue).toBe(1000);
  });
});

describe('validateSleeves', () => {
  it('accepts a valid set of sleeves', () => {
    expect(validateSleeves([createSleeve(growthInput), createSleeve(incomeInput)])).toEqual([]);
  });

  it('rejects a symbol listed in more than one sleeve', () => {
    const duplicate = createSleeve({
      name: 'Copy',
      accountId: 'acc-1',
      targetWeights: [{ symbol: 'VOO', weight: 100 }],
      allocationPercent: 10,
    });
    const errors = validateSleeves([createSleeve(growthInput), duplicate]);
    expect(errors.some((e) => e.includes('VOO'))).toBe(true);
  });

  it('rejects allocations that add up to more than 100%', () => {
    const tooBig = createSleeve({ ...incomeInput, allocationPercent: 60 });
    const errors = validateSleeves([createSleeve(growthInput), tooBig]);
    expect(errors.some((e) => e.includes('more than 100%'))).toBe(true);
  });

  it('rejects weights that do not add up to 100%', () => {
    const badWeights = createSleeve({
      name: 'Bad',
      accountId: 'acc-1',
      targetWeights: [{ symbol: 'VOO', weight: 90 }],
      allocationPercent: 10,
    });
    const errors = validateSleeves([badWeights]);
    expect(errors.some((e) => e.includes('not 100%'))).toBe(true);
  });
});

describe('calculateSleevePlans', () => {
  it('rebalances each sleeve independently, only touching its own symbols', () => {
    const plans = calculateSleevePlans(
      [createSleeve(growthInput), createSleeve(incomeInput)],
      snapshotWithVti,
      { mode: 'full' },
    );
    expect(plans).toHaveLength(2);
    const growthTrades = [...plans[0].plan.sellOrders, ...plans[0].plan.buyOrders].map((t) => t.symbol);
    const incomeTrades = [...plans[1].plan.sellOrders, ...plans[1].plan.buyOrders].map((t) => t.symbol);
    expect(growthTrades.every((s) => s === 'VOO' || s === 'QQQ')).toBe(true);
    expect(incomeTrades).toEqual(['VTI']);
    expect(growthTrades.some((s) => s === 'VTI')).toBe(false);
  });

  it('matches the single-recipe plan for a 100% sleeve with the same weights', () => {
    const sleeve = createSleeve({ ...growthInput, allocationPercent: 100 });
    const sleevePlan = calculateSleevePlan(sleeve, snapshot, { mode: 'full' });
    const recipe: Recipe = {
      id: 'r1',
      name: 'Growth',
      targetWeights: growthInput.targetWeights,
      driftBand: { thresholdPercent: 2 },
      cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
      excludedHoldings: [],
      createdAt: '2026-11-23T00:00:00.000Z',
      updatedAt: '2026-11-23T00:00:00.000Z',
    };
    const directPlan = calculateRebalancePlan(recipe, snapshot, { mode: 'full' });
    // Trade ids embed a timestamp, so compare everything except the id.
    const stripIds = (trades: PlannedTrade[]) =>
      trades.map((t) => {
        const { id: _ignored, ...rest } = t;
        return rest;
      });
    expect(stripIds(sleevePlan.plan.sellOrders)).toEqual(stripIds(directPlan.sellOrders));
    expect(stripIds(sleevePlan.plan.buyOrders)).toEqual(stripIds(directPlan.buyOrders));
    expect(sleeveToRecipe(sleeve).targetWeights).toEqual(recipe.targetWeights);
  });
});
