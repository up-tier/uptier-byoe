import { describe, expect, it, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Header } from '../src/ui/components/layout/Header.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

// Same drifted 60/40 vs 40/30/30 recipe and snapshot as driftMonitor.test.tsx:
// AAPL is 20 points over target, so the plan is over the 2% drift band.
const driftedRecipe: Recipe = {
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

const driftedSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000.0,
  unsettledCash: 0,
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

const flatRecipe: Recipe = {
  ...driftedRecipe,
  id: 'rec-flat',
  targetWeights: [
    { symbol: 'AAA', weight: 50 },
    { symbol: 'BBB', weight: 50 },
  ],
};

const flatSnapshot: AccountSnapshot = {
  ...driftedSnapshot,
  positions: [
    { symbol: 'AAA', quantity: 50, lastPrice: 100, currentValue: 5000 },
    { symbol: 'BBB', quantity: 50, lastPrice: 100, currentValue: 5000 },
  ],
  totalCash: 0,
  totalInvestedEquity: 10000,
  totalAccountValue: 10000,
};

/**
 * The drift status pill is the top-bar button labelled
 * "Drift status - open Smart Rebalance". Return its inner markup so the
 * assertions below only see the pill, never the rest of the header.
 */
function renderDriftPill(): string {
  const html = renderToStaticMarkup(<Header />);
  const labelAt = html.indexOf('aria-label="Drift status - open Smart Rebalance"');
  expect(labelAt).toBeGreaterThan(-1);
  const openAt = html.indexOf('>', labelAt);
  const closeAt = html.indexOf('</button>', openAt);
  expect(openAt).toBeGreaterThan(labelAt);
  expect(closeAt).toBeGreaterThan(openAt);
  return html.slice(openAt + 1, closeAt);
}

describe('header drift status pill', () => {
  beforeEach(() => {
    useByoeStore.setState({
      recipes: [driftedRecipe, flatRecipe],
      activeRecipeId: 'rec-1',
      snapshots: {},
      activeBrokerId: 'acc-1',
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
    });
  });

  it('shows a yellow pulsing "Drift found" pill with no numbers when drift is over threshold', () => {
    useByoeStore.setState({
      activeRecipeId: 'rec-1',
      snapshots: { 'acc-1': driftedSnapshot },
    });
    const pill = renderDriftPill();
    expect(pill).toContain('Drift found');
    expect(pill).not.toContain('Balanced');
    expect(pill).not.toContain('Drift Alert');
    expect(pill).not.toContain('Max Drift');
    expect(pill).not.toContain('%');
    expect(pill).toContain('animate-pulse');
    expect(pill).toContain('text-amber-400');
  });

  it('shows a green "Balanced" pill with no numbers when drift is within threshold', () => {
    useByoeStore.setState({
      activeRecipeId: 'rec-flat',
      snapshots: { 'acc-1': flatSnapshot },
    });
    const pill = renderDriftPill();
    expect(pill).toContain('Balanced');
    expect(pill).not.toContain('Drift found');
    expect(pill).not.toContain('Drift Alert');
    expect(pill).not.toContain('Max Drift');
    expect(pill).not.toContain('%');
    expect(pill).not.toContain('animate-pulse');
    expect(pill).toContain('text-emerald-400');
  });

  it('shows a grey neutral pill with no drift claim when there is no snapshot yet', () => {
    const pill = renderDriftPill();
    expect(pill).toContain('No account connected');
    expect(pill).not.toContain('Balanced');
    expect(pill).not.toContain('Drift found');
    expect(pill).not.toContain('animate-pulse');
    // Two-theme pass: the neutral pill icon uses the muted text token
    // instead of raw text-slate-400.
    expect(pill).toContain('text-text-muted');
  });

  it('keeps the pill as the button that opens Smart Rebalance', () => {
    useByoeStore.setState({
      activeRecipeId: 'rec-1',
      snapshots: { 'acc-1': driftedSnapshot },
    });
    const html = renderToStaticMarkup(<Header />);
    expect(html).toContain('aria-label="Drift status - open Smart Rebalance"');
  });
});
