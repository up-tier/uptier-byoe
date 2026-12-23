import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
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

function renderRebalanceView() {
  return renderToStaticMarkup(<RebalanceView />);
}

function recentPurchasesSection(html: string) {
  const start = html.lastIndexOf('<div', html.indexOf('Recent purchases (for the wash-sale check)'));
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('rebalance-trade-filter', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function sectionBetween(source: string, startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

function recentPurchasesSourceSection() {
  const source = readFileSync(new URL('../src/ui/views/RebalanceView.tsx', import.meta.url), 'utf8');
  return sectionBetween(source, 'Recent purchases (for the wash-sale check)', 'Within threshold');
}

describe('rebalance Recent purchases contrast', () => {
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

  it('renders the section on a theme card, not a hardcoded white card', () => {
    const section = recentPurchasesSection(renderRebalanceView());
    expect(section).toContain('bg-surface-card');
    expect(section).toContain('border-surface-border');
    expect(section).not.toContain('bg-white');
    expect(section).not.toContain('border-slate-200');
    expect(section).toContain('text-text-primary');
    expect(section).toContain('text-text-muted');
  });

  it('gives the purchase form fields readable theme text', () => {
    const section = recentPurchasesSection(renderRebalanceView());
    const inputs = section.match(/<input[^>]*>/g) ?? [];
    expect(inputs.length).toBe(3);
    for (const input of inputs) {
      expect(input).toContain('bg-surface-input');
      expect(input).toContain('text-text-primary');
    }
  });

  it('keeps the Add purchase button dark with white text', () => {
    const section = recentPurchasesSection(renderRebalanceView());
    const addAt = section.indexOf('Add purchase');
    expect(addAt).toBeGreaterThan(-1);
    const addButton = section.slice(Math.max(0, addAt - 200), addAt);
    expect(addButton).toContain('bg-slate-900');
    expect(addButton).toContain('text-white');
  });

  it('gives the Clear button and recorded-purchase list readable theme text', () => {
    // The list and Clear button only render once a purchase is recorded, which
    // the view reads through a selector that a static render cannot see past
    // its initial state, so assert their classes in the view source instead.
    const section = recentPurchasesSourceSection();
    expect(section).not.toContain('bg-white');
    const clearAt = section.indexOf('Clear</button>');
    expect(clearAt).toBeGreaterThan(-1);
    const clearButton = section.slice(Math.max(0, clearAt - 300), clearAt);
    expect(clearButton).toContain('bg-surface-input');
    // Readable *theme* text: the ghost-button default is text-text-secondary
    // (button-text rule); primary is equally readable, so accept either token.
    expect(clearButton).toMatch(/text-text-(primary|secondary)/);
    expect(clearButton).not.toContain('border-slate-300');
    expect(section).toContain('<ul className="mt-2 space-y-1 text-xs text-text-secondary">');
    expect(section).not.toContain('text-slate-700');
  });
});
