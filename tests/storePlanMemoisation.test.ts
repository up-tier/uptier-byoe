import { describe, expect, it } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const ACCOUNT_ID = 'memo-test-account';

const testSnapshot: AccountSnapshot = {
  accountId: ACCOUNT_ID,
  brokerName: 'Mock Broker',
  settledCash: 2000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 30, lastPrice: 200, currentValue: 6000 },
    { symbol: 'MSFT', quantity: 5, lastPrice: 400, currentValue: 2000 },
  ],
  totalCash: 2000,
  totalInvestedEquity: 8000,
  totalAccountValue: 10000,
  lastUpdated: '2026-11-23T00:00:00.000Z',
};

function installSnapshot() {
  useByoeStore.setState((state) => ({
    snapshots: { ...state.snapshots, [ACCOUNT_ID]: testSnapshot },
        activeBrokerId: ACCOUNT_ID,
  }));
}

describe('plan memoisation', () => {
  it('reuses the calculated plan while its inputs are unchanged', () => {
    useByoeStore.getState().createNewRecipe('Memo Test', [
      { symbol: 'AAPL', weight: 60 },
      { symbol: 'MSFT', weight: 40 },
    ]);
    installSnapshot();
    const first = useByoeStore.getState().getCalculatedPlan();
    expect(first).not.toBeNull();
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(first);
    // An unrelated state change does not invalidate the plan.
    useByoeStore.getState().setActiveTab('orders');
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(first);
    // Changing the rebalance mode recomputes the plan.
    useByoeStore.getState().setRebalanceMode('full');
    const second = useByoeStore.getState().getCalculatedPlan();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(second);
    // Replacing the snapshot object recomputes the plan.
    useByoeStore.setState((state) => ({
      snapshots: {
        ...state.snapshots,
        [ACCOUNT_ID]: { ...testSnapshot, settledCash: 3000, totalCash: 3000 },
      },
    }));
    const third = useByoeStore.getState().getCalculatedPlan();
    expect(third).not.toBeNull();
    expect(third).not.toBe(second);
  });
  it('reuses sleeve plans while their inputs are unchanged', () => {
    installSnapshot();
    const sleeve = useByoeStore.getState().addSleeve({
      name: 'Memo Sleeve',
      accountId: ACCOUNT_ID,
      targetWeights: [
        { symbol: 'AAPL', weight: 60 },
        { symbol: 'MSFT', weight: 40 },
      ],
      allocationPercent: 50,
    });
    try {
      const first = useByoeStore.getState().getSleevePlans(ACCOUNT_ID);
      expect(first).toHaveLength(1);
      expect(useByoeStore.getState().getSleevePlans(ACCOUNT_ID)).toBe(first);
      // A wash-sale purchase is a plan input, so adding one recomputes.
      useByoeStore
        .getState()
        .addWashSalePurchase({ symbol: 'AAPL', quantity: 1, date: '2026-11-20', price: 200 });
      const second = useByoeStore.getState().getSleevePlans(ACCOUNT_ID);
      expect(second).not.toBe(first);
      expect(useByoeStore.getState().getSleevePlans(ACCOUNT_ID)).toBe(second);
      // A different account filter is a different plan.
      expect(useByoeStore.getState().getSleevePlans()).not.toBe(second);
    } finally {
      useByoeStore.getState().removeSleeve(sleeve.id);
    }
  });
});
