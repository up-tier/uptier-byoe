import { describe, it, expect } from 'vitest';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { Recipe } from '../src/core/types/recipe.js';
import { AccountSnapshot } from '../src/core/types/portfolio.js';

describe('rebalancer', () => {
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
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const sampleSnapshot: AccountSnapshot = {
    accountId: 'acc-1',
    brokerName: 'Robinhood',
    settledCash: 2000.0,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [
      { symbol: 'AAPL', quantity: 30, lastPrice: 200.0, currentValue: 6000.0 }, // 6000 / 10000 = 60% (Overweight by +20%)
      { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },  // 2000 / 10000 = 20% (Underweight by -10%)
      // SCHD has 0 currently: 0% (Underweight by -30%)
    ],
    totalCash: 2000.0,
    totalInvestedEquity: 8000.0,
    totalAccountValue: 10000.0,
    lastUpdated: new Date().toISOString(),
  };

  it('calculates drifts and reserves the cash buffer', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });

    // Total account = $10,000. 1% buffer = $100. Min floor = $50.
    expect(plan.reservedCashBuffer).toBe(100.0);
    expect(plan.totalAccountValue).toBe(10000.0);

    const aaplDrift = plan.drifts.find((d) => d.symbol === 'AAPL');
    expect(aaplDrift).toBeDefined();
    expect(aaplDrift?.actualWeight).toBe(60.0);
    expect(aaplDrift?.driftPercent).toBe(20.0);
    expect(aaplDrift?.exceedsThreshold).toBe(true);
  });

  it('Tax-Smart Mode: strictly generates BUY orders only (never sells winners)', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'tax-smart' });

    expect(plan.sellOrders.length).toBe(0);
    expect(plan.buyOrders.length).toBeGreaterThan(0);

    // All trades are BUYs
    for (const trade of plan.trades) {
      expect(trade.side).toBe('BUY');
    }

    // Deploys available cash without exceeding available purchasing power
    const totalBuyNotional = plan.buyOrders.reduce((acc, t) => acc + t.notionalValue, 0);
    expect(totalBuyNotional).toBeLessThanOrEqual(sampleSnapshot.totalCash);
  });

  it('Full Rebalance Mode: sequences SELL orders FIRST before BUY orders', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'full',
      supportsFractional: true,
    });

    expect(plan.sellOrders.length).toBeGreaterThan(0);
    expect(plan.buyOrders.length).toBeGreaterThan(0);

    // Sequence check: all SELLs precede BUYs in `trades`
    let seenBuy = false;
    for (const trade of plan.trades) {
      if (trade.side === 'BUY') {
        seenBuy = true;
      }
      if (seenBuy) {
        expect(trade.side).toBe('BUY'); // Cannot see a SELL after a BUY
      }
    }

    // AAPL should be trimmed
    const aaplSell = plan.sellOrders.find((t) => t.symbol === 'AAPL');
    expect(aaplSell).toBeDefined();
    expect(aaplSell?.side).toBe('SELL');
  });

  it('respects excluded / "Do Not Touch" employer RSU holdings', () => {
    const recipeWithExclusion: Recipe = {
      ...sampleRecipe,
      excludedHoldings: ['RSUCO'],
      targetWeights: [
        { symbol: 'AAPL', weight: 50.0 },
        { symbol: 'MSFT', weight: 50.0 },
      ],
    };

    const snapshotWithRsu: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [
        ...sampleSnapshot.positions,
        { symbol: 'RSUCO', quantity: 100, lastPrice: 50.0, currentValue: 5000.0 },
      ],
      totalInvestedEquity: 13000.0,
      totalAccountValue: 15000.0,
    };

    const plan = calculateRebalancePlan(recipeWithExclusion, snapshotWithRsu, { mode: 'full' });

    // RSUCO should never have any trade generated
    const rsuTrade = plan.trades.find((t) => t.symbol === 'RSUCO');
    expect(rsuTrade).toBeUndefined();

    const rsuDrift = plan.drifts.find((d) => d.symbol === 'RSUCO');
    expect(rsuDrift?.isExcluded).toBe(true);
  });
describe('empty portfolio with cash', () => {
  const emptySnapshot: AccountSnapshot = {
    accountId: 'acc-1',
    brokerName: 'Alpaca',
    settledCash: 10000,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [],
    totalCash: 10000,
    totalInvestedValue: 0,
    totalAccountValue: 10000,
    lastUpdated: '2026-11-26T15:30:00.000Z',
  };

  it('proposes BUY orders to the recipe weights when prices are supplied', () => {
    const plan = calculateRebalancePlan(sampleRecipe, emptySnapshot, {
      mode: 'full',
      priceLookup: { AAPL: 200, MSFT: 400, SCHD: 100 },
    });
    expect(plan.sellOrders).toHaveLength(0);
    expect(plan.buyOrders.map((order) => order.symbol)).toEqual(['AAPL', 'MSFT', 'SCHD']);
    expect(plan.buyOrders.every((order) => order.side === 'BUY')).toBe(true);
    expect(plan.buyOrders.every((order) => order.shares > 0 && order.notionalValue > 0)).toBe(true);
    // Investable capital is the account value less the 1% cash reserve ($100),
    // so the targets are 40% / 30% / 30% of $9,900.
    // Whole shares are the default when no fractional preference is given:
    // 19.8 -> 19, 7.425 -> 7, 29.7 -> 29.
    expect(plan.buyOrders[0]).toMatchObject({ symbol: 'AAPL', shares: 19, notionalValue: 3800 });
    expect(plan.buyOrders[1]).toMatchObject({ symbol: 'MSFT', shares: 7, notionalValue: 2800 });
    expect(plan.buyOrders[2]).toMatchObject({ symbol: 'SCHD', shares: 29, notionalValue: 2900 });
    const totalNotional = plan.buyOrders.reduce((sum, order) => sum + order.notionalValue, 0);
    expect(totalNotional).toBeLessThanOrEqual(plan.availableCashToDeploy);
    expect(plan.trades).toHaveLength(3);
    expect(plan.skippedTargets).toEqual([]);
    // Drift is reported against the quoted prices, not as "No Price".
    expect(plan.drifts.map((drift) => drift.lastPrice)).toEqual([200, 400, 100]);
  });

  it('skips a target with no quote and says why', () => {
    const plan = calculateRebalancePlan(sampleRecipe, emptySnapshot, {
      mode: 'full',
      priceLookup: { AAPL: 200, MSFT: 400 },
    });
    expect(plan.buyOrders.map((order) => order.symbol)).toEqual(['AAPL', 'MSFT']);
    expect(plan.skippedTargets).toEqual([
      { symbol: 'SCHD', side: 'BUY', reason: 'No price available for SCHD — quote unavailable; skipped.' },
    ]);
  });

  it('proposes no BUYs and records every target as skipped when no price is available', () => {
    const plan = calculateRebalancePlan(sampleRecipe, emptySnapshot, { mode: 'full' });
    expect(plan.buyOrders).toHaveLength(0);
    expect(plan.trades).toHaveLength(0);
    expect(plan.skippedTargets?.map((skipped) => skipped.symbol).sort()).toEqual(['AAPL', 'MSFT', 'SCHD']);
    expect(plan.skippedTargets?.every((skipped) => skipped.reason.includes('No price'))).toBe(true);
  });
});
});
