import { describe, expect, it } from 'vitest';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const recipe: Recipe = {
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

function snapshotWithLots(): AccountSnapshot {
  return {
    accountId: 'acc-1',
    brokerName: 'Robinhood',
    settledCash: 2000.0,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [
      {
        symbol: 'AAPL',
        quantity: 30,
        lastPrice: 200.0,
        currentValue: 6000.0,
        costBasis: 190,
        lots: [
          { symbol: 'AAPL', quantity: 10, costBasisPerShare: 150, purchaseDate: '2023-01-10' },
          { symbol: 'AAPL', quantity: 20, costBasisPerShare: 210, purchaseDate: '2025-01-10' },
        ],
      },
      { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },
    ],
    totalCash: 2000.0,
    totalInvestedEquity: 8000.0,
    totalAccountValue: 10000.0,
    lastUpdated: new Date().toISOString(),
  };
}

describe('rebalancer lot-aware sells', () => {
  it('annotates a sell with the realised gain from the consumed lots (FIFO)', () => {
    const plan = calculateRebalancePlan(recipe, snapshotWithLots(), { mode: 'full' });
    const sell = plan.sellOrders.find((t) => t.symbol === 'AAPL');
    expect(sell).toBeDefined();
    // Full mode trims AAPL from 60% to 40% of $10,000: $2,000 / $200 = 10 shares.
    expect(sell?.shares).toBe(10);
    // FIFO sells the 2023 lot at $150: (200 - 150) * 10 = +$500.
    // The $190 average would say +$100.
    expect(sell?.realizedGainLoss).toBeCloseTo(500);
    expect(sell?.lotsConsumed).toHaveLength(1);
    expect(sell?.lotsConsumed?.[0]).toMatchObject({ quantity: 10, costBasisPerShare: 150, gainLoss: 500 });
  });

  it('highest-cost selection changes the annotated gain on the same plan', () => {
    const plan = calculateRebalancePlan(recipe, snapshotWithLots(), {
      mode: 'full',
      lotSelection: { method: 'highest-cost' },
    });
    const sell = plan.sellOrders.find((t) => t.symbol === 'AAPL');
    // Highest-cost sells the $210 lot: (200 - 210) * 10 = -$100.
    expect(sell?.realizedGainLoss).toBeCloseTo(-100);
    expect(sell?.lotsConsumed?.[0]).toMatchObject({ quantity: 10, costBasisPerShare: 210, gainLoss: -100 });
  });

  it('leaves the gain unset when a sold position has no cost basis', () => {
    const snapshot = snapshotWithLots();
    snapshot.positions = snapshot.positions.map((p) =>
      p.symbol === 'AAPL' ? { ...p, costBasis: undefined, lots: undefined } : p,
    );
    const plan = calculateRebalancePlan(recipe, snapshot, { mode: 'full' });
    expect(plan.sellOrders.find((t) => t.symbol === 'AAPL')?.realizedGainLoss).toBeUndefined();
  });
});
