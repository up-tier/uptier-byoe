import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

// An empty Alpaca paper account ($100k cash, no holdings) on the seeded
// "Tech & Dividend Barbell" recipe, with no price fetched for any target.
// This is the state the maintainer hit: the recipe has targets, the portfolio is
// empty, and every target is unpriced, so no BUY order can be proposed.
// The view must say prices are missing (never "no rebalance needed") and
// must show the quote error instead of failing silently.
//
// renderToStaticMarkup does not run effects or clicks, so this file covers
// what the view renders. Fetching quotes on mount and on Check drift is
// covered at the store level in tests/targetQuoteFallback.test.ts, which
// proves refreshTargetQuotes (the function the view calls in both places)
// fetches, falls back across MCPs, retries after connect, and reports an
// all-targets failure.

const emptyRecipe: Recipe = {
  id: 'rec-empty',
  name: 'Tech & Dividend Barbell',
  targetWeights: [
    { symbol: 'AAPL', weight: 20.0 },
    { symbol: 'MSFT', weight: 20.0 },
    { symbol: 'NVDA', weight: 20.0 },
    { symbol: 'SCHD', weight: 20.0 },
    { symbol: 'AVGO', weight: 20.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

const emptySnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Alpaca',
  settledCash: 100000.0,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [],
  totalCash: 100000.0,
  totalInvestedEquity: 0,
  totalAccountValue: 100000.0,
  lastUpdated: '2026-12-01T12:00:00.000Z',
};

describe('RebalanceView with an empty account and no target prices', () => {
  beforeEach(() => {
    useByoeStore.setState({
      recipes: [emptyRecipe],
      activeRecipeId: 'rec-empty',
      snapshots: {},
      activeBrokerId: 'acc-1',
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
      targetPriceLookup: {},
      targetQuoteError: null,
      targetQuotesLoading: false,
    });
  });

  it('says prices are missing and shows the quote error instead of "no rebalance needed"', () => {
    useByoeStore.setState({
      snapshots: { 'acc-1': emptySnapshot },
      targetQuoteError:
        'Could not fetch prices for AAPL, MSFT, NVDA, SCHD, AVGO — the broker did not return quotes (tried Alpaca).',
    });
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Prices are missing: BUY orders cannot be priced yet.');
    expect(html).toContain(
      'No prices could be fetched for the recipe targets, so no BUY orders can be proposed yet.',
    );
    expect(html).toContain('Could not fetch prices for AAPL, MSFT, NVDA, SCHD, AVGO');
    expect(html).not.toContain('Within threshold — no rebalance needed');
  });
});
