/**
 * Feature #3: deposit & dividend cash alerts + one-click deploy.
 *
 * Pure detection (detectNewCash / reconcileCashAlert) plus the store
 * integration: a snapshot refresh that shows more cash records one
 * alert per broker, toasts through the drift-notification path
 * (showToast), and never re-alerts for the same increase. The alert
 * action prefills cashFlowCashToDeploy, switches to cash-flow-first,
 * and opens Smart Rebalance — nothing trades automatically.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
  invalidateMcpAdapter: vi.fn(),
}));

import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import {
  NEW_CASH_ALERT_THRESHOLD_DOLLARS,
  detectNewCash,
  reconcileCashAlert,
  selectCashAlerts,
  selectDeployCashAlert,
  selectDismissCashAlert,
  type CashAlert,
} from '../src/ui/store/slices/mcpSlice.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { BrokerOrder } from '../src/core/types/orders.js';

// showToast (the drift-notification path the cash alert reuses) reads
// window.byoeApi; the vitest node environment has no window, so define
// a bare one before any test triggers a toast (same pattern as
// driftSchedulerWiring.test.ts).
Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

describe('detectNewCash (pure)', () => {
  it('detects a cash increase above the threshold', () => {
    expect(detectNewCash(2000, 2500)).toBe(500);
    expect(detectNewCash(0, 250)).toBe(250);
  });

  it('ignores the very first snapshot for an account (no baseline)', () => {
    expect(detectNewCash(null, 2500)).toBeNull();
    expect(detectNewCash(undefined, 2500)).toBeNull();
  });

  it('ignores rounding-size increases at or below the threshold', () => {
    expect(detectNewCash(2000, 2000.5)).toBeNull();
    expect(detectNewCash(2000, 2000 + NEW_CASH_ALERT_THRESHOLD_DOLLARS)).toBeNull();
    expect(NEW_CASH_ALERT_THRESHOLD_DOLLARS).toBe(1);
  });

  it('detects an increase just above the threshold', () => {
    expect(detectNewCash(2000, 2001.01)).toBe(1.01);
  });

  it('ignores cash decreases (spending / withdrawal) silently', () => {
    expect(detectNewCash(2500, 2000)).toBeNull();
    expect(detectNewCash(2000, 2000)).toBeNull();
  });

  it('rounds the detected amount to whole cents', () => {
    expect(detectNewCash(2000, 2100.126)).toBe(100.13);
  });
});

describe('reconcileCashAlert (pure)', () => {
  const alert: CashAlert = {
    id: 'cash-server-1-abc',
    brokerId: 'server-1',
    brokerName: 'Robinhood',
    baselineCash: 2000,
    newCashAmount: 500,
    totalCash: 2500,
    detectedAt: '2026-12-07T00:00:00.000Z',
  };

  it('grows the outstanding amount when cash rises further', () => {
    expect(reconcileCashAlert(alert, 2600)?.newCashAmount).toBe(600);
  });

  it('shrinks the outstanding amount when some of the new cash leaves', () => {
    expect(reconcileCashAlert(alert, 2300)?.newCashAmount).toBe(300);
  });

  it('clears the alert when the new cash is gone', () => {
    expect(reconcileCashAlert(alert, 2000)).toBeNull();
    expect(reconcileCashAlert(alert, 2000.5)).toBeNull();
    expect(reconcileCashAlert(alert, 1900)).toBeNull();
  });
});

function makeSnapshot(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    accountId: 'acct-1',
    brokerName: 'Robinhood',
    settledCash: 2000,
    unsettledCash: 0,
    totalAccountValue: 10000,
    totalInvestedEquity: 8000,
    totalCash: 2000,
    positions: [{ symbol: 'AAPL', quantity: 10, lastPrice: 200, currentValue: 2000, costBasis: 150 }],
    cashSweeps: [],
    lastUpdated: '2026-11-24T10:00:00.000Z',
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

const alerts = () => selectCashAlerts(useByoeStore.getState());

describe('store: new-cash alerts on snapshot refresh', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
    useByoeStore.setState({
      brokerAccounts: [makeServer()],
      snapshots: { 'server-1': makeSnapshot() },
      orders: [],
      orderSync: {},
      activeBrokerId: 'server-1',
      mcpConnectionStatus: { 'server-1': 'connected' },
      driftAlert: null,
      rebalanceMode: 'tax-smart',
      cashFlowCashToDeploy: null,
      activeTab: 'dashboard',
    });
    // Slice-local alert state is not part of the typed setState shape;
    // clear it through the slice action instead of a cast.
    for (const alert of alerts()) selectDismissCashAlert(useByoeStore.getState())(alert.id);
  });

  afterEach(() => {
    delete process.env.VITE_DEMO_MODE;
  });

  async function refreshWithCash(totalCash: number) {
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({ fetchSnapshot: async () => makeSnapshot({ totalCash }) }) as never,
    );
    return useByoeStore.getState().refreshMcpSnapshot('server-1');
  }

  it('records an alert and toasts when cash rises on refresh', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    expect(alerts()).toHaveLength(1);
    const alert = alerts()[0];
    expect(alert.brokerId).toBe('server-1');
    expect(alert.brokerName).toBe('Robinhood');
    expect(alert.baselineCash).toBe(2000);
    expect(alert.newCashAmount).toBe(500);
    expect(alert.totalCash).toBe(2500);
    const toast = useByoeStore.getState().driftAlert;
    expect(toast).toContain('New cash in Robinhood');
    expect(toast).toContain('$500.00');
    expect(toast).toContain('no money moves until you approve it');
  });

  it('ignores the first snapshot for an account (no baseline)', async () => {
    useByoeStore.setState({ snapshots: {} });
    expect(await refreshWithCash(2500)).toBe(true);
    expect(alerts()).toHaveLength(0);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('ignores a rounding-size increase', async () => {
    expect(await refreshWithCash(2000.5)).toBe(true);
    expect(alerts()).toHaveLength(0);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('ignores a cash decrease', async () => {
    expect(await refreshWithCash(1500)).toBe(true);
    expect(alerts()).toHaveLength(0);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('does not re-alert on a later refresh at the same cash level', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    const firstId = alerts()[0].id;
    const firstToast = useByoeStore.getState().driftAlert;
    expect(await refreshWithCash(2500)).toBe(true);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].id).toBe(firstId);
    expect(useByoeStore.getState().driftAlert).toBe(firstToast);
  });

  it('grows the single alert when cash rises again before the user acts', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    expect(await refreshWithCash(2600)).toBe(true);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].newCashAmount).toBe(600);
    expect(alerts()[0].totalCash).toBe(2600);
  });

  it('shrinks the alert when some of the new cash leaves the account', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    expect(await refreshWithCash(2300)).toBe(true);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].newCashAmount).toBe(300);
  });

  it('clears the alert when the new cash is gone', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    expect(await refreshWithCash(2000)).toBe(true);
    expect(alerts()).toHaveLength(0);
  });

  it('does not alert in demo mode', async () => {
    process.env.VITE_DEMO_MODE = 'true';
    expect(await refreshWithCash(2500)).toBe(true);
    expect(alerts()).toHaveLength(0);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('deployCashAlert prefills, switches mode, and opens Rebalance', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    const id = alerts()[0].id;
    useByoeStore.setState({ activeBrokerId: '', activeTab: 'dashboard' });
    selectDeployCashAlert(useByoeStore.getState())(id);
    const state = useByoeStore.getState();
    expect(state.cashFlowCashToDeploy).toBe(500);
    expect(state.rebalanceMode).toBe('cash-flow-first');
    expect(state.activeTab).toBe('rebalance');
    expect(state.activeBrokerId).toBe('server-1');
    expect(alerts()).toHaveLength(0);
  });

  it('deployCashAlert ignores an unknown id', () => {
    selectDeployCashAlert(useByoeStore.getState())('cash-nope');
    const state = useByoeStore.getState();
    expect(state.cashFlowCashToDeploy).toBeNull();
    expect(state.rebalanceMode).toBe('tax-smart');
    expect(state.activeTab).toBe('dashboard');
  });

  it('dismissCashAlert removes the alert', async () => {
    expect(await refreshWithCash(2500)).toBe(true);
    selectDismissCashAlert(useByoeStore.getState())(alerts()[0].id);
    expect(alerts()).toHaveLength(0);
  });
});
