import { describe, expect, it, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { SleeveCreateForm } from '../src/ui/components/SleeveCreateForm.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Sleeve } from '../src/core/types/sleeve.js';

// Same account, recipe and snapshot as tests/rebalanceSummary.test.tsx: a
// $10,000 account ($6,000 AAPL + $2,000 MSFT + $2,000 cash) on the
// Growth & Dividend recipe (AAPL 40 / MSFT 30 / SCHD 30, 1% cash reserve).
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
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

// A 50% sleeve holding AAPL 60 / MSFT 40: $8,000 of positions plus $1,000
// of the cash, so the sleeve is worth $9,000.
const growthSleeve: Sleeve = {
  id: 'sleeve-growth',
  name: 'Growth',
  accountId: 'acc-1',
  brokerIds: ['acc-1'],
  recipeId: 'rec-1',
  targetWeights: [
    { symbol: 'AAPL', weight: 60 },
    { symbol: 'MSFT', weight: 40 },
  ],
  allocationPercent: 50,
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

const seedStore = () => {
  useByoeStore.setState({
    recipes: [sampleRecipe],
    activeRecipeId: 'rec-1',
    snapshots: { 'acc-1': sampleSnapshot },
    activeBrokerId: 'acc-1', rebalanceMode: 'full', targetPriceLookup: { AAPL: 200, MSFT: 400, SCHD: 100 }, targetQuotesLoading: false,
    sleeves: [],
    activeSleeveId: null,
    brokerAccounts: [],
    driftThresholdPercent: 5,
    lastDriftCheck: null,
  });
};

/** The four money figures of the summary strip, in strip order. */
const summaryFigures = (html: string): string[] => {
  const start = html.indexOf('data-testid="rebalance-summary"');
  const end = html.indexOf('Drift monitoring', start);
  return html.slice(start, end).match(/\$\d[\d,]*\.\d{2}/g) ?? [];
};

describe('sleeve picker at the top of Smart Rebalance', () => {
  beforeEach(() => { seedStore(); for (const sleeve of useByoeStore.getState().sleeves) useByoeStore.getState().removeSleeve(sleeve.id); useByoeStore.getState().addSleeve(growthSleeve); });

  it('renders the picker above the summary strip and drops the old sleeve section', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    const pickerAt = html.indexOf('data-testid="rebalance-sleeve-picker"');
    const summaryAt = html.indexOf('data-testid="rebalance-summary"');
    expect(pickerAt).toBeGreaterThan(-1);
    expect(summaryAt).toBeGreaterThan(-1);
    expect(pickerAt).toBeLessThan(summaryAt);
    expect(html).toContain('Total portfolio');
    expect(html).toContain('Growth (50%)');
    expect(html).toContain('New sleeve');
    expect(html).toContain('Delete sleeve');
    expect(html).not.toContain('Account sleeves');
    expect(html).not.toContain('Add a sleeve');
  });

  it('shows the whole-account figures for Total portfolio', () => {
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(summaryFigures(html)).toEqual(['$10,000.00', '$100.00', '$3,900.00', '$300.00']); // targets are a share of the $9,900 investable total after the 1% cash buffer; whole shares are the default (no broker is configured in this seed), so rounding leaves more cash uninvested than the old fractional figures ($3,940.00 / $100.00)
  });

  it('refreshes the summary figures to the selected sleeve', () => {
    useByoeStore.getState().setActiveSleeveId(useByoeStore.getState().sleeves.find((s) => s.name === 'Growth')?.id ?? null);
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(summaryFigures(html)).toEqual(['$9,000.00', '$90.00', '$1,510.00', '$400.00']); // targets are a share of the $8,910 investable sleeve total after the 1% buffer; whole-share default, as above (was $1,564.00 / $90.00 fractional)
    expect(html).toContain('Growth — 50% of the account');
    expect(html).toContain('sleeve value $9,000');
  });
});

describe('SleeveCreateForm', () => {
  it('asks only for the sleeve itself and inherits the active broker and recipe', () => {
    const html = renderToStaticMarkup(
      <SleeveCreateForm
        recipe={sampleRecipe}
        brokerLabel="Robinhood"
        error={null}
        onCreate={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain('Inherits the active broker (Robinhood) and the active recipe (Growth &amp; Dividend).');
    expect(html).toContain('Sleeve name');
    expect(html).toContain('Allocation (%)');
    expect(html).toContain('Target weight for AAPL (%)');
    expect(html).toContain('Target weight for MSFT (%)');
    expect(html).toContain('Target weight for SCHD (%)');
    expect(html).toContain('Drift threshold (%)');
    expect(html).toContain('2 (recipe default)');
    expect(html).toContain('Create sleeve');
    // No Broker or Recipe selector: the form has no <select> at all.
    expect(html).not.toContain('<select');
    // Target weights start from the active recipe.
    expect(html).toContain('value="40"');
    expect(html).toContain('value="30"');
  });
});

describe('sleeve create and delete in the store', () => {
  beforeEach(() => { seedStore(); for (const sleeve of useByoeStore.getState().sleeves) useByoeStore.getState().removeSleeve(sleeve.id); });

  it('creates a sleeve on the active broker and recipe, with a drift override', () => {
    const created = useByoeStore.getState().addSleeve({
      name: 'Income',
      accountId: 'acc-1',
      brokerIds: ['acc-1'],
      recipeId: 'rec-1',
      targetWeights: [
        { symbol: 'AAPL', weight: 50 },
        { symbol: 'MSFT', weight: 50 },
      ],
      allocationPercent: 25,
      driftBand: { thresholdPercent: 3 },
    });
    expect(created.name).toBe('Income');
    expect(created.accountId).toBe('acc-1');
    expect(created.recipeId).toBe('rec-1');
    expect(created.allocationPercent).toBe(25);
    expect(created.driftBand?.thresholdPercent).toBe(3);
    expect(useByoeStore.getState().sleeves).toHaveLength(1);
  });

  it('falls back to Total portfolio when the selected sleeve is deleted', () => {
    const created = useByoeStore.getState().addSleeve(growthSleeve); useByoeStore.getState().setActiveSleeveId(created.id); expect(useByoeStore.getState().activeSleeveId).toBe(created.id);
    useByoeStore.getState().removeSleeve(created.id);
    expect(useByoeStore.getState().sleeves).toHaveLength(0);
    expect(useByoeStore.getState().activeSleeveId).toBeNull();
  });
});
