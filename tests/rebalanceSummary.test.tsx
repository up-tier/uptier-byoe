import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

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

describe('Rebalance compact account summary', () => {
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

  it('shows all four figures in one compact strip with drift monitoring below it', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    const summaryStart = html.indexOf('data-testid="rebalance-summary"');
    expect(summaryStart).toBeGreaterThan(-1);
    const driftStart = html.indexOf('Drift monitoring');
    expect(driftStart).toBeGreaterThan(summaryStart);
    const summary = html.slice(summaryStart, driftStart);

    for (const label of [
      'Total Account Value',
      'Reserved Cash Buffer',
      'Deployable Purchasing Power',
      'Projected Residual Cash',
    ]) {
      expect(summary).toContain(label);
    }
    expect(summary).toContain('$10,000.00');
    const figures = summary.match(/\$\d[\d,]*\.\d{2}/g) ?? [];
    expect(figures).toHaveLength(4);
    expect(summary).toContain('flex flex-wrap gap-2');

    expect(html).toContain('Drift monitoring');
  });
});

describe('RebalanceView empty portfolio', () => {
  const emptySnapshot: AccountSnapshot = {
    ...sampleSnapshot,
    positions: [],
    settledCash: 10000,
    totalCash: 10000,
    totalInvestedEquity: 0,
    totalAccountValue: 10000,
  };

  function approveButtonTag(html: string): string {
    const approveAt = html.indexOf('Approve &amp; Dispatch');
    expect(approveAt).toBeGreaterThan(-1);
    const buttonAt = html.lastIndexOf('<button', approveAt);
    expect(buttonAt).toBeGreaterThan(-1);
    const closeAt = html.indexOf('>', buttonAt);
    expect(closeAt).toBeGreaterThan(buttonAt);
    return html.slice(buttonAt, closeAt);
  }

  beforeEach(() => {
    useByoeStore.setState({
      recipes: [sampleRecipe],
      activeRecipeId: 'rec-1',
      snapshots: { 'acc-1': emptySnapshot },
      activeBrokerId: 'acc-1',
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
      targetPriceLookup: { AAPL: 200, MSFT: 400, SCHD: 100 },
      targetQuotesLoading: false,
      rebalanceMode: 'full',
    });
  });

  it('shows the empty-portfolio banner and cash-funded BUY orders when prices are available', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('data-testid="empty-portfolio-banner"');
    expect(html).toContain('No holdings yet — buying from cash');
    expect(html).toContain('Review Orders');
    expect(html).toContain('Buy orders');
    expect(html).not.toContain('No BUY orders required.');
    const tag = approveButtonTag(html);
    expect(tag).not.toMatch(/\sdisabled/);
    expect(tag).toContain('title="Review the order summary, then confirm to dispatch."');
  });

  it('lists the skipped targets and disables Approve when no target can be priced', () => {
    useByoeStore.setState({ targetPriceLookup: {} });
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('No price available for AAPL');
    expect(html).toContain('No price available for MSFT');
    expect(html).toContain('No price available for SCHD');
    const tag = approveButtonTag(html);
    expect(tag).toMatch(/\sdisabled/);
    expect(tag).toContain('title="No trades to dispatch."');
  });

  it('says it is fetching target prices while the quote refresh is running', () => {
    useByoeStore.setState({ targetPriceLookup: {}, targetQuotesLoading: true });
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Fetching prices for the targets this account does not hold yet…');
  });
});
