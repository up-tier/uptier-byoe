import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

// Specific-lot picker (competitive review #4): what the user sees under a
// SELL row. Static markup only: the repo has no DOM test library (see
// rebalanceClarity.test.tsx). Picking is driven through the store setters,
// the same path the checkboxes call.
const recipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

function snapshotWithLots(): AccountSnapshot {
  return {
    accountId: 'acc-1',
    brokerName: 'Robinhood',
    settledCash: 2000.0,
    unsettledCash: 0.0,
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
}

const HIGH_COST_LOT = 'AAPL|2025-01-10|210';

function install(snapshot: AccountSnapshot) {
  useByoeStore.setState({
    recipes: [recipe],
    activeRecipeId: 'rec-1',
    snapshots: { 'acc-1': snapshot },
    activeBrokerId: 'acc-1',
    sleeves: [],
    brokerAccounts: [],
    rebalanceMode: 'full',
    lotSelectionMethod: 'specific',
    specificLotIds: [],
    washSaleRecentPurchases: [],
    driftThresholdPercent: 5,
    lastDriftCheck: null,
  });
}

describe('specific-lot picker in the Rebalance view', () => {
  beforeEach(() => {
    install(snapshotWithLots());
  });

  it('renders the picker under a sell only when the lot method is specific', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Sell orders');
    expect(html).toContain('Pick lots for this sale');
    // Both lots, with cost and date, and the per-lot gain/loss at $200.
    expect(html).toContain('cost $150.00/share');
    expect(html).toContain('bought 2023-01-10');
    expect(html).toContain('cost $210.00/share');
    expect(html).toContain('bought 2025-01-10');
    // No picks yet: FIFO, so the sale realises +$500 on the 2023 lot.
    expect(html).toContain('Realised gain/loss for this sale:');
    expect(html).toContain('+$500.00');
    // …and nothing is picked.
    expect(html).not.toContain('Pick order');
  });

  it('does not render the picker when the lot method is not specific', () => {
    useByoeStore.getState().setLotSelectionMethod('fifo');
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Sell orders');
    expect(html).not.toContain('Pick lots for this sale');
    expect(html).not.toContain('Realised gain/loss for this sale:');
  });

  it('picking the high-cost lot changes the shown realised gain/loss', () => {
    useByoeStore.getState().setSpecificLotIdsForSymbol('AAPL', [HIGH_COST_LOT]);
    const html = renderToStaticMarkup(<RebalanceView />);
    // (200 - 210) * 10 = -$100, and the pick-order badge marks it first.
    // (The unpicked $150 lot still shows its own +$500.00 full-lot figure
    // in its row — only the sale summary below moves.)
    expect(html).toContain('Realised gain/loss for this sale:');
    expect(html).toContain('>-$100.00<');
    expect(html).toContain('Pick order 1');
  });

  it('shows a note instead of a picker when the holding has one lot', () => {
    const snapshot = snapshotWithLots();
    snapshot.positions = snapshot.positions.map((p) =>
      p.symbol === 'AAPL' ? { ...p, costBasis: 190, lots: undefined } : p,
    );
    install(snapshot);
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Sell orders');
    expect(html).toContain('One lot — nothing to pick');
    expect(html).not.toContain('Pick lots for this sale');
  });

  it('shows a note instead of a picker when no lot detail is known', () => {
    const snapshot = snapshotWithLots();
    snapshot.positions = snapshot.positions.map((p) =>
      p.symbol === 'AAPL' ? { ...p, costBasis: undefined, lots: undefined } : p,
    );
    install(snapshot);
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Sell orders');
    expect(html).toContain('No lot detail for this holding — sale uses the average cost');
    expect(html).not.toContain('Pick lots for this sale');
  });
});
