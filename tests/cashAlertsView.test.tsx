/**
 * Feature #3: the Dashboard new-cash banner.
 *
 * The banner is the one-click deploy surface: it names the broker and
 * the new-cash amount, says plainly that the inflow could be a deposit,
 * dividend, or other inflow (the app cannot tell), and promises no money
 * moves until the user approves a plan. The click itself is covered by
 * the deployCashAlert store tests in cashAlerts.test.ts — this file pins
 * what the user sees. Static markup only: the repo has no DOM test
 * library (see rebalanceClarity.test.tsx).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
  invalidateMcpAdapter: vi.fn(),
}));

import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import { DashboardView } from '../src/ui/views/DashboardView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { selectCashAlerts, selectDismissCashAlert } from '../src/ui/store/slices/mcpSlice.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { BrokerOrder } from '../src/core/types/orders.js';
import type { Recipe } from '../src/core/types/recipe.js';

// showToast (the drift-notification path the cash alert reuses) reads
// window.byoeApi; the vitest node environment has no window, so define
// a bare one before any test triggers a toast (same pattern as
// driftSchedulerWiring.test.ts).
Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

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

function makeSnapshot(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    accountId: 'acct-1',
    brokerName: 'Robinhood',
    settledCash: 2000,
    unsettledCash: 0,
    totalAccountValue: 10000,
    totalInvestedEquity: 8000,
    totalCash: 2000,
    positions: [
      { symbol: 'AAPL', quantity: 30, lastPrice: 200.0, currentValue: 6000.0 },
      { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },
    ],
    cashSweeps: [],
    lastUpdated: '2026-11-26T15:30:00.000Z',
    ...overrides,
  };
}

function makeServer(): BrokerConnectionConfig {
  return {
    id: 'server-1',
    name: 'Robinhood',
    type: 'mcp',
    endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    supportsFractional: true,
    dryRun: true,
    firstConnectReconcile: { status: 'skipped', at: '2026-11-24T00:00:00.000Z' },
  };
}

function makeFakeAdapter(overrides: Record<string, unknown> = {}) {
  return {
    isConnected: () => true,
    connect: async () => true,
    fetchSnapshot: async () => makeSnapshot({ lastUpdated: '2026-11-24T11:00:00.000Z' }),
    getDiscoveredOrderTools: () => [] as string[],
    fetchOpenOrders: async () => [] as BrokerOrder[],
    supportsOpenOrders: () => false,
    supportsCancelOrder: () => false,
    cancelOrder: async () => false,
    executeOrderBatch: async () => [],
    ...overrides,
  };
}

describe('Dashboard new-cash banner', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
    useByoeStore.setState({
      brokerAccounts: [makeServer()],
      snapshots: { 'server-1': makeSnapshot() },
      recipes: [sampleRecipe],
      activeRecipeId: 'rec-1',
      activeBrokerId: 'server-1',
      mcpConnectionStatus: { 'server-1': 'connected' },
      driftAlert: null,
    });
    for (const alert of selectCashAlerts(useByoeStore.getState())) {
      selectDismissCashAlert(useByoeStore.getState())(alert.id);
    }
  });

  async function refreshWithCash(totalCash: number) {
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({ fetchSnapshot: async () => makeSnapshot({ totalCash }) }) as never,
    );
    return useByoeStore.getState().refreshMcpSnapshot('server-1');
  }

  it('shows the banner with the broker, amount, and deploy action', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    const html = renderToStaticMarkup(<DashboardView />);
    expect(html).toContain('New cash in Robinhood');
    expect(html).toContain('$500.00');
    expect(html).toContain('available to deploy');
    expect(html).toContain('Review deploy plan');
    expect(html).toContain('Dismiss cash alert');
  });

  it('never claims a deposit vs dividend distinction, and promises no money moves yet', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    const html = renderToStaticMarkup(<DashboardView />);
    expect(html).toContain('could be a deposit, dividend, or other inflow');
    expect(html).toContain('no money moves until you approve it');
    expect(html).not.toContain('dividend received');
    expect(html).not.toContain('deposit received');
  });

  it('shows nothing when there is no cash alert', () => {
    const html = renderToStaticMarkup(<DashboardView />);
    expect(html).not.toContain('New cash in');
    expect(html).not.toContain('Review deploy plan');
  });

  it('shows the banner even when no rebalance plan can be computed', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    // No recipes: getCalculatedPlan returns null, so the Dashboard
    // renders its "no account connected yet" branch — the alert must
    // still be visible there.
    useByoeStore.setState({ recipes: [], activeRecipeId: '' });
    const html = renderToStaticMarkup(<DashboardView />);
    expect(html).toContain('New cash in Robinhood');
    expect(html).toContain('Review deploy plan');
  });
});
