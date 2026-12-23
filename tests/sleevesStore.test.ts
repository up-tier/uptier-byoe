import { describe, expect, it } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const ACCOUNT_ID = 'mock-fidelity-csv';

// The store starts with no snapshots; install one for this account.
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

const sleeveInput = {
  name: 'Test Sleeve',
  accountId: ACCOUNT_ID,
  targetWeights: [
    { symbol: 'AAPL', weight: 60 },
    { symbol: 'MSFT', weight: 40 },
  ],
  allocationPercent: 50,
};

describe('sleeves in the store', () => {
  it('adds, updates and removes a sleeve', () => {
    const store = useByoeStore.getState();
    const sleeve = store.addSleeve(sleeveInput);
    expect(useByoeStore.getState().sleeves.some((s) => s.id === sleeve.id)).toBe(true);
    useByoeStore.getState().updateSleeve(sleeve.id, { allocationPercent: 40 });
    expect(useByoeStore.getState().sleeves.find((s) => s.id === sleeve.id)?.allocationPercent).toBe(40);
    useByoeStore.getState().removeSleeve(sleeve.id);
    expect(useByoeStore.getState().sleeves.some((s) => s.id === sleeve.id)).toBe(false);
  });

  it('rejects a sleeve that repeats a symbol from another sleeve in the account', () => {
    const first = useByoeStore.getState().addSleeve(sleeveInput);
    try {
      expect(() =>
        useByoeStore.getState().addSleeve({
          name: 'Overlap Sleeve',
          accountId: ACCOUNT_ID,
          targetWeights: [{ symbol: 'AAPL', weight: 100 }],
          allocationPercent: 10,
        }),
      ).toThrow(/AAPL/);
    } finally {
      useByoeStore.getState().removeSleeve(first.id);
    }
  });

  it('computes a per-sleeve plan from the account snapshot', () => {
    useByoeStore.setState((state) => ({
      snapshots: { ...state.snapshots, [ACCOUNT_ID]: testSnapshot },
    }));
    const sleeve = useByoeStore.getState().addSleeve(sleeveInput);
    try {
      const plans = useByoeStore.getState().getSleevePlans(ACCOUNT_ID);
      expect(plans).toHaveLength(1);
      const entry = plans[0];
      expect(entry.sleeve.id).toBe(sleeve.id);
      expect(entry.status).toBe('ready');
      if (entry.status !== 'ready') throw new Error('expected a ready sleeve plan');
      // The test snapshot holds $2,000 cash; a 50% sleeve gets $1,000.
      expect(entry.plan.sleeveSnapshot.totalCash).toBe(1000);
      const tradeSymbols = [...entry.plan.plan.sellOrders, ...entry.plan.plan.buyOrders].map((t) => t.symbol);
      expect(tradeSymbols.every((s) => s === 'AAPL' || s === 'MSFT')).toBe(true);
    } finally {
      useByoeStore.getState().removeSleeve(sleeve.id);
    }
  });

  it('returns no plans for an account with no sleeves', () => {
    expect(useByoeStore.getState().getSleevePlans('no-such-account')).toEqual([]);
  });
});
