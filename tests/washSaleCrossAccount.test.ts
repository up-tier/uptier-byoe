import { describe, expect, it } from 'vitest';
import { reconcile } from '../src/core/rebalancing/reconcile.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';

const BROKER_A = 'xacc-broker-a';
const BROKER_B = 'xacc-broker-b';

/** ISO date (YYYY-MM-DD) `days` days before today. */
function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function snapshotA(): AccountSnapshot {
  return {
    accountId: BROKER_A,
    brokerName: 'Alpaca',
    settledCash: 0,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [
      { symbol: 'VOO', quantity: 40, lastPrice: 200, currentValue: 8000, costBasis: 250 },
      { symbol: 'VTI', quantity: 10, lastPrice: 200, currentValue: 2000, costBasis: 200 },
    ],
    totalCash: 0,
    totalInvestedEquity: 10000,
    totalAccountValue: 10000,
    lastUpdated: '2026-11-23T00:00:00.000Z',
  };
}

function snapshotB(lotPurchaseDate: string): AccountSnapshot {
  return {
    accountId: BROKER_B,
    brokerName: 'Fidelity',
    settledCash: 0,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [
      {
        symbol: 'VOO',
        quantity: 5,
        lastPrice: 200,
        currentValue: 1000,
        costBasis: 210,
        lots: [{ symbol: 'VOO', quantity: 5, costBasisPerShare: 210, purchaseDate: lotPurchaseDate }],
      },
    ],
    totalCash: 0,
    totalInvestedEquity: 1000,
    totalAccountValue: 1000,
    lastUpdated: '2026-11-23T00:00:00.000Z',
  };
}

function install(brokerA: AccountSnapshot | null, brokerB: AccountSnapshot | null) {
  useByoeStore.setState((state) => {
    const snapshots = { ...state.snapshots };
    if (brokerA) snapshots[BROKER_A] = brokerA;
    else delete snapshots[BROKER_A];
    if (brokerB) snapshots[BROKER_B] = brokerB;
    else delete snapshots[BROKER_B];
    return {
      snapshots,
      activeBrokerId: BROKER_A,
      brokerAccounts: [
        { id: BROKER_A, name: 'Alpaca', type: 'mcp' },
        { id: BROKER_B, name: 'Fidelity', type: 'mcp' },
      ],
    };
  });
  useByoeStore.getState().createNewRecipe('XAcc Test', [
    { symbol: 'VOO', weight: 50 },
    { symbol: 'VTI', weight: 50 },
  ]);
  useByoeStore.getState().setRebalanceMode('full');
  useByoeStore.getState().clearWashSalePurchases();
}

describe('cross-account wash-sale coordination in the store', () => {
  it('a lot bought recently at another broker blocks the loss sale at the active broker', () => {
    // Without broker B the plan sells VOO at a loss (cost 250, price 200).
    install(snapshotA(), null);
    const unblocked = useByoeStore.getState().getCalculatedPlan();
    expect(unblocked).not.toBeNull();
    expect(unblocked?.sellOrders.map((t) => t.symbol)).toContain('VOO');

    // Broker B holds a VOO lot bought 10 days ago: a repurchase even
    // though no transaction record exists for it.
    install(snapshotA(), snapshotB(daysAgo(10)));
    const blocked = useByoeStore.getState().getCalculatedPlan();
    expect(blocked).not.toBeNull();
    expect(blocked?.sellOrders.map((t) => t.symbol)).not.toContain('VOO');
    const decision = blocked?.washSaleDecisions?.find((d) => d.symbol === 'VOO' && d.side === 'SELL');
    expect(decision?.action).toBe('blocked');
    expect(decision?.reason).toContain('Fidelity');
    expect(decision?.reason).toContain('accounts not connected to BYOE');
  });

  it('an old lot at another broker does not block the loss sale', () => {
    install(snapshotA(), snapshotB(daysAgo(60)));
    const plan = useByoeStore.getState().getCalculatedPlan();
    expect(plan).not.toBeNull();
    expect(plan?.sellOrders.map((t) => t.symbol)).toContain('VOO');
  });

  it('a buy reconciled at broker B blocks a loss sale at broker A', () => {
    install(snapshotA(), snapshotB(daysAgo(60)));
    // Reconcile a VOO buy at broker B, 10 days ago.
    useByoeStore.setState({ activeBrokerId: BROKER_B });
    const report = reconcile(
      { holdings: [], plannedTrades: [] },
      {
        transactions: [{ date: daysAgo(10), symbol: 'VOO', side: 'buy', quantity: 5, price: 200 }],
        sourceName: 'Fidelity csv',
      },
    );
    useByoeStore.getState().applyReconciliation(report, 'Fidelity csv');

    // The buy landed in the global purchase history with its account.
    const purchases = useByoeStore.getState().washSaleRecentPurchases;
    expect(purchases).toContainEqual(
      expect.objectContaining({ symbol: 'VOO', accountId: BROKER_B, accountName: 'Fidelity' }),
    );

    // Back at broker A, the loss sale is blocked and names Fidelity.
    useByoeStore.setState({ activeBrokerId: BROKER_A });
    const blocked = useByoeStore.getState().getCalculatedPlan();
    expect(blocked?.sellOrders.map((t) => t.symbol)).not.toContain('VOO');
    const decision = blocked?.washSaleDecisions?.find((d) => d.symbol === 'VOO' && d.side === 'SELL');
    expect(decision?.action).toBe('blocked');
    expect(decision?.reason).toContain('Fidelity');
    expect(decision?.reason).toContain('accounts not connected to BYOE');
  });

  it('a buy reconciled at broker B more than 30 days ago allows the loss sale at broker A', () => {
    install(snapshotA(), snapshotB(daysAgo(60)));
    useByoeStore.setState({ activeBrokerId: BROKER_B });
    const report = reconcile(
      { holdings: [], plannedTrades: [] },
      {
        transactions: [{ date: daysAgo(60), symbol: 'VOO', side: 'buy', quantity: 5, price: 200 }],
        sourceName: 'Fidelity csv',
      },
    );
    useByoeStore.getState().applyReconciliation(report, 'Fidelity csv');
    useByoeStore.setState({ activeBrokerId: BROKER_A });
    const plan = useByoeStore.getState().getCalculatedPlan();
    expect(plan?.sellOrders.map((t) => t.symbol)).toContain('VOO');
    expect(plan?.washSaleDecisions?.find((d) => d.symbol === 'VOO' && d.side === 'SELL')?.action).toBe('allowed');
  });
});
