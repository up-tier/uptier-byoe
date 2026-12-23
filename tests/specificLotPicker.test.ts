import { describe, expect, it, beforeEach } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Recipe } from '../src/core/types/recipe.js';

// Specific-lot picks (competitive review #4): the store plumbing between
// the per-trade picker and the engine. Engine behaviour itself is covered
// by rebalancerLots.test.ts — this file pins that the picks reach the
// plan, invalidate the memoised plan, and clear when they should.
const ACCOUNT_ID = 'specific-lot-account';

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
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

const snapshot: AccountSnapshot = {
  accountId: ACCOUNT_ID,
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
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

// Derived lot ids (see getLotId in taxLots.ts): SYMBOL|purchaseDate|costBasisPerShare.
const LOW_COST_LOT = 'AAPL|2023-01-10|150';
const HIGH_COST_LOT = 'AAPL|2025-01-10|210';

function aaplSell() {
  const plan = useByoeStore.getState().getCalculatedPlan();
  expect(plan).not.toBeNull();
  const sell = plan?.sellOrders.find((t) => t.symbol === 'AAPL');
  expect(sell).toBeDefined();
  return sell;
}

describe('specific-lot picks', () => {
  beforeEach(() => {
    useByoeStore.setState({
      recipes: [recipe],
      activeRecipeId: 'rec-1',
      snapshots: { [ACCOUNT_ID]: snapshot },
      activeBrokerId: ACCOUNT_ID,
      sleeves: [],
      brokerAccounts: [],
      rebalanceMode: 'full',
      lotSelectionMethod: 'fifo',
      specificLotIds: [],
      washSaleRecentPurchases: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
    });
  });

  it('flows picks into the plan: lotsConsumed and realised gain/loss follow the picked lot', () => {
    useByoeStore.getState().setLotSelectionMethod('specific');
    // Full mode trims AAPL from 60% to 40% of $10,000: 10 shares at $200.
    // Picking the $210 lot: (200 - 210) * 10 = -$100 (FIFO would be +$500).
    useByoeStore.getState().setSpecificLotIds([HIGH_COST_LOT]);
    const sell = aaplSell();
    expect(sell?.shares).toBe(10);
    expect(sell?.realizedGainLoss).toBeCloseTo(-100);
    expect(sell?.lotsConsumed?.[0]).toMatchObject({ quantity: 10, costBasisPerShare: 210, gainLoss: -100 });
  });

  it('invalidates the memoised plan when the picks change', () => {
    useByoeStore.getState().setLotSelectionMethod('specific');
    useByoeStore.getState().setSpecificLotIds([HIGH_COST_LOT]);
    const first = useByoeStore.getState().getCalculatedPlan();
    expect(aaplSell()?.realizedGainLoss).toBeCloseTo(-100);
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(first);
    // Same picks again: still the same plan object.
    useByoeStore.getState().setSpecificLotIds([HIGH_COST_LOT]);
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(first);
    // Different picks: a new plan, with the low-cost lot's gain.
    useByoeStore.getState().setSpecificLotIds([LOW_COST_LOT]);
    const second = useByoeStore.getState().getCalculatedPlan();
    expect(second).not.toBe(first);
    expect(aaplSell()?.realizedGainLoss).toBeCloseTo(500);
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(second);
  });

  it('clears the picks when the lot method changes away from specific', () => {
    useByoeStore.getState().setLotSelectionMethod('specific');
    useByoeStore.getState().setSpecificLotIds([HIGH_COST_LOT]);
    expect(aaplSell()?.realizedGainLoss).toBeCloseTo(-100);
    useByoeStore.getState().setLotSelectionMethod('fifo');
    expect(useByoeStore.getState().specificLotIds).toEqual([]);
    // Back to FIFO pricing: the 2023 lot at $150, +$500.
    expect(aaplSell()?.realizedGainLoss).toBeCloseTo(500);
  });

  it('setSpecificLotIdsForSymbol replaces only that symbol’s picks', () => {
    useByoeStore.getState().setSpecificLotIds([HIGH_COST_LOT, 'MSFT|2024-01-01|300']);
    useByoeStore.getState().setSpecificLotIdsForSymbol('AAPL', [LOW_COST_LOT]);
    expect(useByoeStore.getState().specificLotIds).toEqual(['MSFT|2024-01-01|300', LOW_COST_LOT]);
    // Clearing one symbol leaves the other's picks alone.
    useByoeStore.getState().setSpecificLotIdsForSymbol('AAPL', []);
    expect(useByoeStore.getState().specificLotIds).toEqual(['MSFT|2024-01-01|300']);
  });

  it('ignores picks naming lots the snapshot does not hold', () => {
    useByoeStore.getState().setLotSelectionMethod('specific');
    useByoeStore.getState().setSpecificLotIds(['AAPL|2099-01-01|999']);
    // Stale pick: the sale falls back to FIFO, +$500 from the 2023 lot.
    const sell = aaplSell();
    expect(sell?.realizedGainLoss).toBeCloseTo(500);
    expect(sell?.lotsConsumed?.[0]).toMatchObject({ costBasisPerShare: 150 });
  });

  it('flows picks into sleeve plans and invalidates them on pick change', () => {
    const sleeve = useByoeStore.getState().addSleeve({
      name: 'Core Sleeve',
      accountId: ACCOUNT_ID,
      targetWeights: [
        { symbol: 'AAPL', weight: 40 },
        { symbol: 'MSFT', weight: 30 },
        { symbol: 'SCHD', weight: 30 },
      ],
      allocationPercent: 100,
    });
    try {
      useByoeStore.getState().setLotSelectionMethod('specific');
      useByoeStore.getState().setSpecificLotIds([HIGH_COST_LOT]);
      const first = useByoeStore.getState().getSleevePlans(ACCOUNT_ID);
      expect(first).toHaveLength(1);
      const firstSell = first[0].status === 'ready'
        ? first[0].plan.plan.sellOrders.find((t) => t.symbol === 'AAPL')
        : undefined;
      expect(firstSell?.realizedGainLoss).toBeCloseTo(-100);
      expect(useByoeStore.getState().getSleevePlans(ACCOUNT_ID)).toBe(first);
      useByoeStore.getState().setSpecificLotIds([LOW_COST_LOT]);
      const second = useByoeStore.getState().getSleevePlans(ACCOUNT_ID);
      expect(second).not.toBe(first);
      const secondSell = second[0].status === 'ready'
        ? second[0].plan.plan.sellOrders.find((t) => t.symbol === 'AAPL')
        : undefined;
      expect(secondSell?.realizedGainLoss).toBeCloseTo(500);
    } finally {
      useByoeStore.getState().removeSleeve(sleeve.id);
    }
  });
});
