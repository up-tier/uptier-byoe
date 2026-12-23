import { describe, it, expect } from 'vitest';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { calculateSleevePlans } from '../src/core/rebalancing/sleeves.js';
import {
  DEFAULT_DRIFT_THRESHOLD_PP,
  MAX_DRIFT_THRESHOLD_PP,
  computeDriftReport,
  computeRecipeDrift,
  computeSleeveDrift,
  isDriftOverThreshold,
  isValidDriftThresholdPp,
  resolveDriftThresholdPp,
  shouldProposeRebalance,
} from '../src/core/rebalancing/drift.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Sleeve } from '../src/core/types/sleeve.js';

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40.0 },
    { symbol: 'MSFT', weight: 30.0 },
    { symbol: 'SCHD', weight: 30.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

const sampleSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000.0,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 30, lastPrice: 200.0, currentValue: 6000.0 },
    { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },
  ],
  totalCash: 2000.0,
  totalInvestedEquity: 8000.0,
  totalAccountValue: 10000.0,
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

function makeSleeve(overrides: Partial<Sleeve> = {}): Sleeve {
  return {
    id: 'sl-1',
    name: 'Growth sleeve',
    accountId: 'acc-1',
    brokerIds: ['rh'],
    targetWeights: [
      { symbol: 'AAPL', weight: 40.0 },
      { symbol: 'MSFT', weight: 30.0 },
      { symbol: 'SCHD', weight: 30.0 },
    ],
    allocationPercent: 100,
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
    ...overrides,
  };
}

describe('drift thresholds', () => {
  it('defaults to 5 percentage points', () => {
    expect(DEFAULT_DRIFT_THRESHOLD_PP).toBe(5);
    expect(MAX_DRIFT_THRESHOLD_PP).toBe(100);
  });

  it('validates thresholds', () => {
    expect(isValidDriftThresholdPp(5)).toBe(true);
    expect(isValidDriftThresholdPp(0.5)).toBe(true);
    expect(isValidDriftThresholdPp(100)).toBe(true);
    expect(isValidDriftThresholdPp(0)).toBe(false);
    expect(isValidDriftThresholdPp(-1)).toBe(false);
    expect(isValidDriftThresholdPp(100.01)).toBe(false);
    expect(isValidDriftThresholdPp(NaN)).toBe(false);
    expect(isValidDriftThresholdPp('5')).toBe(false);
    expect(isValidDriftThresholdPp(undefined)).toBe(false);
  });

  it('breach is strict: exactly at the threshold is still within', () => {
    expect(isDriftOverThreshold(5, 5)).toBe(false);
    expect(isDriftOverThreshold(-5, 5)).toBe(false);
    expect(isDriftOverThreshold(5.01, 5)).toBe(true);
    expect(isDriftOverThreshold(-5.01, 5)).toBe(true);
    expect(isDriftOverThreshold(4.99, 5)).toBe(false);
    expect(isDriftOverThreshold(null, 5)).toBe(false);
  });

  it('a sleeve band overrides the global default', () => {
    expect(resolveDriftThresholdPp(makeSleeve({ driftBand: { thresholdPercent: 2 } }), 5)).toEqual({
      thresholdPp: 2,
      source: 'sleeve',
    });
    expect(resolveDriftThresholdPp(makeSleeve({ driftBand: { thresholdPercent: 25 } }), 5)).toEqual({
      thresholdPp: 25,
      source: 'sleeve',
    });
    expect(resolveDriftThresholdPp(makeSleeve(), 5)).toEqual({
      thresholdPp: 5,
      source: 'global-default',
    });
    // An invalid sleeve band falls back to the global default.
    expect(resolveDriftThresholdPp(makeSleeve({ driftBand: { thresholdPercent: 0 } }), 5)).toEqual({
      thresholdPp: 5,
      source: 'global-default',
    });
  });
});

describe('drift calculation', () => {
  it('computes per-holding drift in pp and % from the planner', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    const drift = computeRecipeDrift({ recipePlan: plan, recipe: sampleRecipe });
    const bySymbol = new Map(drift.holdings.map((h) => [h.symbol, h]));
    // AAPL: 60% current vs 40% target = +20 pp; +20/40 = +50% relative.
    expect(bySymbol.get('AAPL')?.driftPp).toBeCloseTo(20, 2);
    expect(bySymbol.get('AAPL')?.driftPercent).toBeCloseTo(50, 2);
    expect(bySymbol.get('AAPL')?.currentWeightPercent).toBeCloseTo(60, 2);
    expect(bySymbol.get('AAPL')?.price).toBe(200);
    // MSFT: 20% vs 30% = -10 pp; -10/30 = -33.33% relative.
    expect(bySymbol.get('MSFT')?.driftPp).toBeCloseTo(-10, 2);
    expect(bySymbol.get('MSFT')?.driftPercent).toBeCloseTo(-33.33, 2);
    // SCHD: 0 shares, no price needed — worth $0, so drift is known: -30 pp.
    expect(bySymbol.get('SCHD')?.driftPp).toBeCloseTo(-30, 2);
    expect(bySymbol.get('SCHD')?.driftPercent).toBeCloseTo(-100, 2);
    expect(bySymbol.get('SCHD')?.price).toBeNull();
    expect(drift.maxAbsDriftPp).toBeCloseTo(30, 2);
    expect(drift.isOverThreshold).toBe(true);
    expect(drift.breachedSymbols).toEqual(expect.arrayContaining(['AAPL', 'MSFT', 'SCHD']));
  });

  it('does not breach below the threshold, and breaches just above it', () => {
    const recipe: Recipe = {
      ...sampleRecipe,
      targetWeights: [
        { symbol: 'AAA', weight: 50 },
        { symbol: 'BBB', weight: 50 },
      ],
    };
    const base: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [],
      totalCash: 0,
      totalInvestedEquity: 10000,
      totalAccountValue: 10000,
    };
    const within: AccountSnapshot = {
      ...base,
      positions: [
        { symbol: 'AAA', quantity: 54.99, lastPrice: 100, currentValue: 5499 },
        { symbol: 'BBB', quantity: 45.01, lastPrice: 100, currentValue: 4501 },
      ],
    };
    const over: AccountSnapshot = {
      ...base,
      positions: [
        { symbol: 'AAA', quantity: 55.01, lastPrice: 100, currentValue: 5501 },
        { symbol: 'BBB', quantity: 44.99, lastPrice: 100, currentValue: 4499 },
      ],
    };
    const withinPlan = calculateRebalancePlan(recipe, within, { mode: 'full' });
    const withinDrift = computeRecipeDrift({ recipePlan: withinPlan, recipe });
    expect(withinDrift.maxAbsDriftPp).toBeCloseTo(4.99, 2);
    expect(withinDrift.isOverThreshold).toBe(false);
    expect(shouldProposeRebalance({
      ...computeDriftReport({
        sleevePlans: [],
        sleeves: [],
        recipePlan: withinPlan,
        recipe,
        snapshot: within,
      }),
    })).toBe(false);
    const overPlan = calculateRebalancePlan(recipe, over, { mode: 'full' });
    const overDrift = computeRecipeDrift({ recipePlan: overPlan, recipe });
    expect(overDrift.maxAbsDriftPp).toBeCloseTo(5.01, 2);
    expect(overDrift.isOverThreshold).toBe(true);
  });

  it('excluded holdings never breach', () => {
    const recipe: Recipe = { ...sampleRecipe, excludedHoldings: ['SCHD'] };
    const plan = calculateRebalancePlan(recipe, sampleSnapshot, { mode: 'full' });
    const drift = computeRecipeDrift({ recipePlan: plan, recipe });
    const schd = drift.holdings.find((h) => h.symbol === 'SCHD');
    // Excluded holdings are held at a 0% effective target, so a zero-share
    // excluded holding drifts 0 pp — it is reported, never breaching.
    expect(schd?.driftPp).toBeCloseTo(0, 2);
    expect(schd?.targetWeightPercent).toBeCloseTo(0, 2);
    expect(schd?.isExcluded).toBe(true);
    expect(schd?.isOverThreshold).toBe(false);
    expect(drift.breachedSymbols).not.toContain('SCHD');
    // The excluded holding does not inflate the max drift (AAPL +20 pp).
    expect(drift.maxAbsDriftPp).toBeCloseTo(20, 2);
  });

  it('reports a holding with shares but no price as drift unknown, without inventing a price', () => {
    const snapshot: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [
        ...sampleSnapshot.positions,
        { symbol: 'ZZZ', quantity: 10, lastPrice: 0, currentValue: 0 },
      ],
    };
    const plan = calculateRebalancePlan(sampleRecipe, snapshot, { mode: 'full' });
    const drift = computeRecipeDrift({ recipePlan: plan, recipe: sampleRecipe });
    const zzz = drift.holdings.find((h) => h.symbol === 'ZZZ');
    expect(zzz).toBeDefined();
    expect(zzz?.driftPp).toBeNull();
    expect(zzz?.currentWeightPercent).toBeNull();
    expect(zzz?.currentValue).toBeNull();
    expect(zzz?.price).toBeNull();
    expect(zzz?.isOverThreshold).toBe(false);
    expect(drift.holdingsWithoutPrice).toContain('ZZZ');
    expect(drift.breachedSymbols).not.toContain('ZZZ');
  });

  it('a no-price holding alone does not trigger a rebalance', () => {
    const recipe: Recipe = {
      ...sampleRecipe,
      targetWeights: [
        { symbol: 'AAA', weight: 50 },
        { symbol: 'BBB', weight: 50 },
      ],
    };
    const snapshot: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [
        { symbol: 'AAA', quantity: 50, lastPrice: 100, currentValue: 5000 },
        { symbol: 'BBB', quantity: 50, lastPrice: 100, currentValue: 5000 },
        { symbol: 'ZZZ', quantity: 10, lastPrice: 0, currentValue: 0 },
      ],
      totalCash: 0,
      totalInvestedEquity: 10000,
      totalAccountValue: 10000,
    };
    const plan = calculateRebalancePlan(recipe, snapshot, { mode: 'full' });
    const drift = computeRecipeDrift({ recipePlan: plan, recipe });
    expect(drift.maxAbsDriftPp).toBeCloseTo(0, 2);
    expect(drift.isOverThreshold).toBe(false);
    expect(drift.holdingsWithoutPrice).toContain('ZZZ');
  });
});

describe('per-sleeve drift', () => {
  it('applies each sleeve threshold independently', () => {
    const tight = makeSleeve({ id: 'sl-tight', name: 'Tight', driftBand: { thresholdPercent: 2 } });
    const loose = makeSleeve({ id: 'sl-loose', name: 'Loose', driftBand: { thresholdPercent: 35 } });
    const plans = calculateSleevePlans([tight, loose], sampleSnapshot, { mode: 'full' });
    expect(plans).toHaveLength(2);
    const report = computeDriftReport({
      sleevePlans: plans.map((plan) => ({
        plan,
        brokerId: 'rh',
        brokerName: 'Robinhood',
      })),
      sleeves: [tight, loose],
      recipePlan: calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' }),
      recipe: sampleRecipe,
      snapshot: sampleSnapshot,
    });
    const byId = new Map(report.sleeves.map((s) => [s.sleeveId, s]));
    // Max drift is SCHD at -30 pp: over the 2 pp sleeve band, under the 35 pp band.
    expect(byId.get('sl-tight')?.thresholdPp).toBe(2);
    expect(byId.get('sl-tight')?.isOverThreshold).toBe(true);
    expect(byId.get('sl-loose')?.thresholdPp).toBe(35);
    expect(byId.get('sl-loose')?.isOverThreshold).toBe(false);
    expect(report.overallIsOverThreshold).toBe(true);
  });

  it('computeSleeveDrift reports a single sleeve', () => {
    const sleeve = makeSleeve();
    const [plan] = calculateSleevePlans([sleeve], sampleSnapshot, { mode: 'full' });
    const drift = computeSleeveDrift({ sleevePlan: plan, brokerId: 'rh', brokerName: 'Robinhood' });
    expect(drift.sleeveId).toBe('sl-1');
    expect(drift.sleeveName).toBe('Growth sleeve');
    expect(drift.thresholdPp).toBe(DEFAULT_DRIFT_THRESHOLD_PP);
    expect(drift.isOverThreshold).toBe(true);
    expect(drift.maxAbsDriftPp).toBeCloseTo(30, 2);
    expect(drift.status).toBe('ready');
  });
});

describe('drift report', () => {
  it('records the as-of date and the snapshot prices used', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    const report = computeDriftReport({
      sleevePlans: [],
      sleeves: [],
      recipePlan: plan,
      recipe: sampleRecipe,
      snapshot: sampleSnapshot,
      checkedAt: '2026-11-27T00:00:00.000Z',
    });
    expect(report.checkedAt).toBe('2026-11-27T00:00:00.000Z');
    expect(report.asOfDate).toBe('2026-11-26');
    expect(report.globalThresholdPp).toBe(5);
    expect(report.pricesUsed.AAPL).toEqual({ price: 200, source: 'snapshot' });
    expect(report.pricesUsed.MSFT).toEqual({ price: 400, source: 'snapshot' });
    expect(report.overallIsOverThreshold).toBe(true);
    expect(report.recipe?.isOverThreshold).toBe(true);
  });

  it('proposes a rebalance only when drift is over threshold, and always when there is no report yet', () => {
    expect(shouldProposeRebalance(null)).toBe(true);
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    const over = computeDriftReport({
      sleevePlans: [],
      sleeves: [],
      recipePlan: plan,
      recipe: sampleRecipe,
      snapshot: sampleSnapshot,
    });
    expect(shouldProposeRebalance(over)).toBe(true);
    const recipe: Recipe = {
      ...sampleRecipe,
      targetWeights: [
        { symbol: 'AAA', weight: 50 },
        { symbol: 'BBB', weight: 50 },
      ],
    };
    const flat: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [
        { symbol: 'AAA', quantity: 50, lastPrice: 100, currentValue: 5000 },
        { symbol: 'BBB', quantity: 50, lastPrice: 100, currentValue: 5000 },
      ],
      totalCash: 0,
      totalInvestedEquity: 10000,
      totalAccountValue: 10000,
    };
    const flatPlan = calculateRebalancePlan(recipe, flat, { mode: 'full' });
    const within = computeDriftReport({
      sleevePlans: [],
      sleeves: [],
      recipePlan: flatPlan,
      recipe,
      snapshot: flat,
    });
    expect(within.overallIsOverThreshold).toBe(false);
    expect(shouldProposeRebalance(within)).toBe(false);
  });
});

describe('empty portfolio', () => {
  // A brand-new account: cash only, no positions at all.
  const emptySnapshot: AccountSnapshot = {
    ...sampleSnapshot,
    positions: [],
    settledCash: 10000,
    totalCash: 10000,
    totalInvestedEquity: 0,
    totalAccountValue: 10000,
  };
  const priceLookup = { AAPL: 200, MSFT: 400, SCHD: 100 };

  it('does not report an empty portfolio as over threshold', () => {
    const plan = calculateRebalancePlan(sampleRecipe, emptySnapshot, {
      mode: 'full',
      priceLookup,
    });
    const recipe = computeRecipeDrift({ recipePlan: plan, recipe: sampleRecipe });
    expect(recipe.isEmptyPortfolio).toBe(true);
    expect(recipe.isOverThreshold).toBe(false);
    // The per-holding drift is still computed honestly: every target is
    // fully underweight, which is what the buy plan is built from.
    expect(recipe.holdings.map((h) => [h.symbol, h.driftPp])).toEqual([
      ['AAPL', -40],
      ['MSFT', -30],
      ['SCHD', -30],
    ]);
    expect(plan.buyOrders).toHaveLength(3);
  });

  it('still proposes the initial buy plan for an empty portfolio', () => {
    const plan = calculateRebalancePlan(sampleRecipe, emptySnapshot, {
      mode: 'full',
      priceLookup,
    });
    const report = computeDriftReport({
      sleevePlans: [],
      sleeves: [],
      recipePlan: plan,
      recipe: sampleRecipe,
      snapshot: emptySnapshot,
    });
    expect(report.recipe?.isEmptyPortfolio).toBe(true);
    expect(report.overallIsOverThreshold).toBe(false);
    expect(shouldProposeRebalance(report)).toBe(true);
  });

  it('does not report an empty sleeve as over threshold', () => {
    const sleeve = makeSleeve();
    const [plan] = calculateSleevePlans([sleeve], emptySnapshot, {
      mode: 'full',
      priceLookup,
    });
    const drift = computeSleeveDrift({ sleevePlan: plan, brokerId: 'rh', brokerName: 'Robinhood' });
    expect(drift.isEmptyPortfolio).toBe(true);
    expect(drift.isOverThreshold).toBe(false);
    expect(drift.status).toBe('ready');
  });
});
