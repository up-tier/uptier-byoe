import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
  invalidateMcpAdapter: vi.fn(),
}));

const fakeTradeStore = vi.hoisted(() => ({
  saveSnapshot: vi.fn(async () => undefined),
  setCostBasis: vi.fn(async () => undefined),
  saveSnapshotWithCostBasis: vi.fn(async () => undefined),
  getSnapshot: vi.fn(async () => null),
  getCostBasis: vi.fn(async () => ({})),
  listOrders: vi.fn(async () => []),
}));

vi.mock('../src/core/storage/tradeStore.js', () => ({
  getTradeStore: () => fakeTradeStore,
  getTradeStoreBackend: () => 'localstorage-web' as const,
  fetchStorageInfo: vi.fn(async () => ({ backend: 'localstorage-web', detail: 'test', sqliteAvailable: false })),
}));

import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { BrokerOrder } from '../src/core/types/orders.js';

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
    cashSweepFunds: [],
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

function makeFakeAdapter() {
  return {
    isConnected: () => true,
    connect: async () => true,
    fetchSnapshot: async () =>
      makeSnapshot({
        positions: [
          { symbol: 'AAPL', quantity: 10, lastPrice: 205, currentValue: 2050 },
          { symbol: 'MSFT', quantity: 5, lastPrice: 300, currentValue: 1500, costBasis: 300 },
          { symbol: 'GOOG', quantity: 2, lastPrice: 100, currentValue: 200 },
        ],
        lastUpdated: '2026-11-24T11:00:00.000Z',
      }),
    getDiscoveredOrderTools: () => [] as string[],
    fetchOpenOrders: async () => [] as BrokerOrder[],
    supportsOpenOrders: () => false,
    supportsCancelOrder: () => false,
    cancelOrder: async () => false,
    executeOrderBatch: async () => [],
  };
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('store: snapshot sync uses the batch cost-basis write (#2)', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
    fakeTradeStore.saveSnapshot.mockClear();
    fakeTradeStore.setCostBasis.mockClear();
    fakeTradeStore.saveSnapshotWithCostBasis = vi.fn(async () => undefined);
    useByoeStore.setState({
      brokerAccounts: [makeServer()],
      snapshots: { 'server-1': makeSnapshot() },
      orders: [],
      orderSync: {},
      activeBrokerId: 'server-1',
      mcpConnectionStatus: { 'server-1': 'connected' },
    });
  });

  it('writes the snapshot and its cost basis in one batch call, with the same values as the per-position writes', async () => {
    vi.mocked(getMcpAdapter).mockReturnValue(makeFakeAdapter() as never);
    const ok = await useByoeStore.getState().refreshMcpSnapshot('server-1');
    expect(ok).toBe(true);
    await flushAsync();
    expect(fakeTradeStore.saveSnapshotWithCostBasis).toHaveBeenCalledTimes(1);
    expect(fakeTradeStore.saveSnapshotWithCostBasis).toHaveBeenCalledWith(
      'server-1',
      expect.objectContaining({ accountId: 'acct-1' }),
      { AAPL: 150, MSFT: 300 },
    );
    expect(fakeTradeStore.saveSnapshot).not.toHaveBeenCalled();
    expect(fakeTradeStore.setCostBasis).not.toHaveBeenCalled();
    const snapshot = useByoeStore.getState().snapshots['server-1'];
    expect(snapshot.positions.find((p) => p.symbol === 'AAPL')?.costBasis).toBe(150);
    expect(snapshot.positions.find((p) => p.symbol === 'MSFT')?.costBasis).toBe(300);
  });

  it('falls back to saveSnapshot plus one setCostBasis per position when the batch op is absent', async () => {
    fakeTradeStore.saveSnapshotWithCostBasis = undefined as never;
    vi.mocked(getMcpAdapter).mockReturnValue(makeFakeAdapter() as never);
    const ok = await useByoeStore.getState().refreshMcpSnapshot('server-1');
    expect(ok).toBe(true);
    await flushAsync();
    expect(fakeTradeStore.saveSnapshot).toHaveBeenCalledTimes(1);
    expect(fakeTradeStore.setCostBasis).toHaveBeenCalledTimes(2);
    expect(fakeTradeStore.setCostBasis).toHaveBeenCalledWith('AAPL', 150);
    expect(fakeTradeStore.setCostBasis).toHaveBeenCalledWith('MSFT', 300);
  });
});
