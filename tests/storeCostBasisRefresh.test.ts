import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
  invalidateMcpAdapter: vi.fn(),
}));

import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { createPlacedOrder, transitionOrder } from '../src/core/orders/orderLifecycle.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { BrokerOrder, PlacedOrder } from '../src/core/types/orders.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';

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

function makeFakeAdapter(overrides: Record<string, unknown> = {}) {
  return {
    isConnected: () => true,
    connect: async () => true,
    fetchSnapshot: async () =>
      makeSnapshot({
        positions: [{ symbol: 'AAPL', quantity: 10, lastPrice: 205, currentValue: 2050 }],
        lastUpdated: '2026-11-24T11:00:00.000Z',
      }),
    getDiscoveredOrderTools: () => [] as string[],
    fetchOpenOrders: async () => [] as BrokerOrder[],
    supportsOpenOrders: () => false,
    supportsCancelOrder: () => false,
    cancelOrder: async () => false,
    executeOrderBatch: async () => [],
    ...overrides,
  };
}

function makeTrade(): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 2,
    notionalValue: 400,
    estimatedPrice: 200,
    currentWeight: 0.2,
    projectedWeight: 0.24,
    reason: 'Underweight',
    isFractional: false,
    status: 'PENDING',
    orderType: 'limit',
    limitPrice: 200,
  };
}

function makePendingOrder(): PlacedOrder {
  const base = createPlacedOrder({
    id: 'ord-1',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    limitPrice: 200,
    origin: 'byoe',
    brokerServerId: 'server-1',
    placedAt: '2026-11-24T10:00:00.000Z',
  });
  return {
    ...transitionOrder(transitionOrder(base, 'placed', '2026-11-24T10:00:00.000Z'), 'pending', '2026-11-24T10:00:00.000Z'),
    brokerOrderId: 'broker-123',
  };
}

describe('store: cost basis survives an MCP refresh', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
    useByoeStore.setState({
      brokerAccounts: [makeServer()],
      snapshots: { 'server-1': makeSnapshot() },
      orders: [],
      orderSync: {},
      activeBrokerId: 'server-1',
      mcpConnectionStatus: { 'server-1': 'connected' },
    });
  });

  it('keeps the stored per-share cost basis when the fresh snapshot reports none', async () => {
    vi.mocked(getMcpAdapter).mockReturnValue(makeFakeAdapter() as never);
    const ok = await useByoeStore.getState().refreshMcpSnapshot('server-1');
    expect(ok).toBe(true);
    const snapshot = useByoeStore.getState().snapshots['server-1'];
    expect(snapshot.positions[0].costBasis).toBe(150);
    expect(snapshot.positions[0].lastPrice).toBe(205);
  });

  it('merges a broker open order as external and reports the sync as ok', async () => {
    const brokerOrder: BrokerOrder = {
      brokerOrderId: 'broker-999',
      symbol: 'MSFT',
      side: 'BUY',
      orderType: 'limit',
      quantity: 5,
      filledQuantity: 0,
      limitPrice: 400,
      status: 'WORKING',
      createdAt: '2026-11-24T09:00:00.000Z',
      updatedAt: '2026-11-24T09:00:00.000Z',
      raw: {},
    };
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({
        fetchOpenOrders: async () => [brokerOrder],
        getDiscoveredOrderTools: () => ['get_equity_orders'],
      }) as never,
    );
    const result = await useByoeStore.getState().syncOpenOrders('server-1');
    expect(result?.supported).toBe(true);
    expect(result?.toolName).toBe('get_equity_orders');
    const orders = useByoeStore.getState().orders;
    expect(orders).toHaveLength(1);
    expect(orders[0].origin).toBe('external');
    expect(orders[0].symbol).toBe('MSFT');
    expect(orders[0].status).toBe('pending');
    expect(useByoeStore.getState().orderSync['server-1'].status).toBe('ok');
  });

  it('reports unsupported when the server exposes no open-orders tool', async () => {
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({
        fetchOpenOrders: async () => {
          throw new Error('This server does not expose an open-orders tool.');
        },
      }) as never,
    );
    const result = await useByoeStore.getState().syncOpenOrders('server-1');
    expect(result?.supported).toBe(false);
    expect(useByoeStore.getState().orderSync['server-1'].status).toBe('unsupported');
    expect(useByoeStore.getState().orders).toHaveLength(0);
  });

  it('records an accepted batch order as pending with the broker order id', async () => {
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({
        executeOrderBatch: async () => [{ orderId: 'broker-abc', symbol: 'AAPL', status: 'ACCEPTED' }],
      }) as never,
    );
    const result = await useByoeStore.getState().executeMcpOrderBatch('server-1', [makeTrade()]);
    expect(result.ok).toBe(true);
    const orders = useByoeStore.getState().orders;
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe('pending');
    expect(orders[0].brokerOrderId).toBe('broker-abc');
    expect(orders[0].origin).toBe('byoe');
    expect(orders[0].limitPrice).toBe(200);
  });

  it('records a dry-run batch as placed, never pending', async () => {
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({
        executeOrderBatch: async () => [{ orderId: '', symbol: 'AAPL', status: 'DRY_RUN', dryRun: true }],
      }) as never,
    );
    const result = await useByoeStore.getState().executeMcpOrderBatch('server-1', [makeTrade()]);
    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    const orders = useByoeStore.getState().orders;
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe('placed');
    expect(orders[0].dryRun).toBe(true);
  });

  it('cancels a working order through the adapter and records it cancelled', async () => {
    useByoeStore.setState({ orders: [makePendingOrder()] });
    vi.mocked(getMcpAdapter).mockReturnValue(
      makeFakeAdapter({ supportsCancelOrder: () => true, cancelOrder: async () => true }) as never,
    );
    const result = await useByoeStore.getState().cancelOrder('ord-1');
    expect(result.ok).toBe(true);
    expect(useByoeStore.getState().orders[0].status).toBe('cancelled');
  });

  it('refuses to cancel when the server exposes no cancel tool', async () => {
    useByoeStore.setState({ orders: [makePendingOrder()] });
    vi.mocked(getMcpAdapter).mockReturnValue(makeFakeAdapter() as never);
    const result = await useByoeStore.getState().cancelOrder('ord-1');
    expect(result.ok).toBe(false);
    expect(useByoeStore.getState().orders[0].status).toBe('pending');
  });
});
