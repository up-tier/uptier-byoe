import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
  invalidateMcpAdapter: vi.fn(),
}));

const fakePoller = {
  active: false,
  start: vi.fn(),
  stop: vi.fn(),
  pollNow: vi.fn(async () => undefined),
  lastPolledAt: null as string | null,
  backoffMultiplier: 1,
  skippedTicks: 0,
};

vi.mock('../src/core/orders/orderPoller.js', () => ({
  createOrderPoller: vi.fn(() => fakePoller),
  ORDER_POLL_INTERVAL_MS: 60_000,
}));

import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import { createOrderPoller } from '../src/core/orders/orderPoller.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { PlacedOrder } from '../src/core/types/orders.js';

function makeServer(id: string): BrokerConnectionConfig {
  return {
    id,
    name: id,
    type: 'mcp',
    endpointUrl: 'https://agent.example.com/mcp',
    supportsFractional: true,
    dryRun: true,
    firstConnectReconcile: { status: 'skipped', at: '2026-11-24T00:00:00.000Z' },
  };
}

function makeOrder(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    id: 'order-1',
    brokerOrderId: 'BRK-1',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    filledQuantity: 0,
    limitPrice: 99.25,
    status: 'pending',
    origin: 'byoe',
    dryRun: false,
    brokerServerId: 'server-1',
    planId: 'plan-1',
    placedAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    expiresAt: null,
    note: null,
    ...overrides,
  };
}

describe('store: startOrderPolling wires hasOpenOrders and isHidden (#7)', () => {
  beforeEach(() => {
    vi.mocked(createOrderPoller).mockClear();
    fakePoller.start.mockClear();
    fakePoller.pollNow.mockClear();
    vi.mocked(getMcpAdapter).mockReturnValue({ isConnected: () => true } as never);
    useByoeStore.setState({
      brokerAccounts: [makeServer('server-1'), makeServer('server-2')],
      orders: [
        makeOrder({ id: 'order-1', brokerServerId: 'server-1', status: 'pending', dryRun: false }),
        makeOrder({ id: 'order-2', brokerServerId: 'server-2', status: 'filled', dryRun: false }),
        makeOrder({ id: 'order-3', brokerServerId: 'server-2', status: 'pending', dryRun: true }),
      ],
      orderSync: {},
    });
  });

  it('passes per-server hasOpenOrders and an isHidden check to the poller', () => {
    useByoeStore.getState().startOrderPolling();
    expect(vi.mocked(createOrderPoller)).toHaveBeenCalledTimes(1);
    const deps = vi.mocked(createOrderPoller).mock.calls[0][0];
    expect(deps.getTargets()).toEqual([
      { serverId: 'server-1', connected: true, hasOpenOrders: true },
      { serverId: 'server-2', connected: true, hasOpenOrders: false },
    ]);
    expect(typeof deps.isHidden).toBe('function');
    expect(deps.isHidden()).toBe(false);
    expect(fakePoller.start).toHaveBeenCalledTimes(1);
    expect(fakePoller.pollNow).toHaveBeenCalledTimes(1);
    useByoeStore.getState().stopOrderPolling();
  });

  it('reports no open orders when every order is filled or dry-run', () => {
    useByoeStore.setState({
      orders: [
        makeOrder({ id: 'order-2', brokerServerId: 'server-1', status: 'filled', dryRun: false }),
        makeOrder({ id: 'order-3', brokerServerId: 'server-2', status: 'pending', dryRun: true }),
      ],
    });
    useByoeStore.getState().startOrderPolling();
    const deps = vi.mocked(createOrderPoller).mock.calls[0][0];
    expect(deps.getTargets()).toEqual([
      { serverId: 'server-1', connected: true, hasOpenOrders: false },
      { serverId: 'server-2', connected: true, hasOpenOrders: false },
    ]);
    useByoeStore.getState().stopOrderPolling();
  });
});
