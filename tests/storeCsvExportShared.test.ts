import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ordersFillsCsv, rebalancePlansCsv } from '../src/core/storage/csvExport.js';
import type { BackupTables } from '../src/core/storage/backup.js';
import type { OrderFill, PlacedOrder } from '../src/core/types/orders.js';
import type { PlannedTrade, RebalancePlan } from '../src/core/types/rebalance.js';

const fakeTradeStore = vi.hoisted(() => ({
  exportBackup: vi.fn(async () => ({ orders: [], fills: [], plans: [], snapshots: [], costBasis: {} })),
  listOrders: vi.fn(async () => []),
  saveSnapshot: vi.fn(async () => undefined),
  setCostBasis: vi.fn(async () => undefined),
  saveSnapshotWithCostBasis: vi.fn(async () => undefined),
  getSnapshot: vi.fn(async () => null),
  getCostBasis: vi.fn(async () => ({})),
}));

vi.mock('../src/core/storage/tradeStore.js', () => ({
  getTradeStore: () => fakeTradeStore,
  getTradeStoreBackend: () => 'localstorage-web' as const,
  fetchStorageInfo: vi.fn(async () => ({ backend: 'localstorage-web', detail: 'test', sqliteAvailable: false })),
}));

import { useByoeStore } from '../src/ui/store/useByoeStore.js';

function order(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    id: 'order-1',
    brokerOrderId: 'BRK-1',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    filledQuantity: 6,
    limitPrice: 99.25,
    status: 'partially-filled',
    origin: 'byoe',
    dryRun: false,
    brokerServerId: 'robinhood-mcp',
    planId: 'plan-1',
    placedAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:05:00.000Z',
    expiresAt: null,
    note: 'rebalance buy',
    ...overrides,
  };
}

function fill(overrides: Partial<OrderFill> = {}): OrderFill {
  return {
    id: 'fill-1',
    orderId: 'order-1',
    brokerOrderId: 'BRK-1',
    symbol: 'AAPL',
    side: 'BUY',
    quantity: 4,
    price: 99.2,
    filledAt: '2026-11-24T10:01:00.000Z',
    ...overrides,
  };
}

function trade(overrides: Partial<PlannedTrade> = {}): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 10,
    notionalValue: 992.5,
    estimatedPrice: 99.25,
    orderType: 'limit',
    limitPrice: 99.25,
    currentWeight: 0,
    projectedWeight: 0,
    reason: 'rebalance',
    ...overrides,
  };
}

function plan(trades: PlannedTrade[]): RebalancePlan {
  return {
    id: 'plan-1',
    timestamp: '2026-11-24T09:00:00.000Z',
    mode: 'tax-smart',
    totalAccountValue: 10000,
    trades,
  } as unknown as RebalancePlan;
}

const TABLES: BackupTables = {
  orders: [order()],
  fills: [fill(), fill({ id: 'fill-2', quantity: 2, price: 99.3, filledAt: '2026-11-24T10:02:00.000Z' })],
  plans: [plan([trade()])],
  snapshots: [],
  costBasis: { AAPL: 95.5 },
};

describe('store: both CSV exports share one exportBackup() read (#9)', () => {
  beforeEach(() => {
    fakeTradeStore.exportBackup.mockClear();
    fakeTradeStore.exportBackup.mockImplementation(async () => TABLES);
  });

  it('exportOrdersAndPlansCsvs calls exportBackup once and matches the builders', async () => {
    const both = await useByoeStore.getState().exportOrdersAndPlansCsvs();
    expect(fakeTradeStore.exportBackup).toHaveBeenCalledTimes(1);
    expect(both.ordersFillsCsv).toBe(ordersFillsCsv(TABLES.orders, TABLES.fills, TABLES.costBasis));
    expect(both.rebalancePlansCsv).toBe(rebalancePlansCsv(TABLES.plans, TABLES.orders, TABLES.fills));
    expect(both.ordersFillsCsv).toContain('fill-1,4,99.2');
    expect(both.rebalancePlansCsv).toContain('plan-1,2026-11-24T09:00:00.000Z,tax-smart,10000,AAPL');
  });

  it('each CSV export reuses passed tables without another exportBackup() call', async () => {
    const state = useByoeStore.getState();
    const ordersCsv = await state.exportOrdersFillsCsv(TABLES);
    const plansCsv = await state.exportRebalancePlansCsv(TABLES);
    expect(fakeTradeStore.exportBackup).not.toHaveBeenCalled();
    expect(ordersCsv).toBe(ordersFillsCsv(TABLES.orders, TABLES.fills, TABLES.costBasis));
    expect(plansCsv).toBe(rebalancePlansCsv(TABLES.plans, TABLES.orders, TABLES.fills));
  });

  it('each CSV export still fetches once when no tables are passed', async () => {
    const state = useByoeStore.getState();
    await state.exportOrdersFillsCsv();
    await state.exportRebalancePlansCsv();
    expect(fakeTradeStore.exportBackup).toHaveBeenCalledTimes(2);
  });
});
