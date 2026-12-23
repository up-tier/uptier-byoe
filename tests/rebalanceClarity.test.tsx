import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

// Tax-smart default mode, cash on hand, one underweight holding: the plan
// buys the underweight holding from idle cash with no sells, so the single
// "Review Orders" section holds a buy table funded by cash on hand.
const sampleRecipe: Recipe = {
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

const sampleSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000.0,
  unsettledCash: 0.0,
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

describe('Rebalance clarity: inflow buys and copy action', () => {
  beforeEach(() => {
    useByoeStore.setState({
      recipes: [sampleRecipe],
      activeRecipeId: 'rec-1',
      snapshots: { 'acc-1': sampleSnapshot },
      activeBrokerId: 'acc-1',
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
    });
  });

  it('explains that inflow buys are funded by the cash already in the account', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Review Orders');
    expect(html).toContain('Buy orders');
    expect(html).toContain('funded by the cash already in this account');
    expect(html).toContain('no sells were needed to fund these buys');
  });

  it('labels the per-trade copy button as copying to the clipboard', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Copy trade instruction for MSFT to clipboard');
    expect(html).toContain('>Copy<');
  });

  it('shows the Check drift button idle (not stuck checking)', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Check drift');
    expect(html).not.toContain('Checking…');
  });
});
