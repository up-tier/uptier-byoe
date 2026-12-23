import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteTradeStore, createFilePersistence } from '../src/core/storage/sqliteStore';
import type { PlacedOrder, OrderFill } from '../src/core/types/orders';
import type { RebalancePlan } from '../src/core/types/rebalance';
import type { AccountSnapshot } from '../src/core/types/portfolio';

function makeOrder(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    id: 'ord-1',
    brokerOrderId: 'broker-123',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    filledQuantity: 0,
    limitPrice: 200,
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

function makeSnapshot(): AccountSnapshot {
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
  };
}

function makePlan(): RebalancePlan {
  return {
    id: 'plan-1',
    timestamp: '2026-11-24T10:00:00.000Z',
    mode: 'full',
    driftThresholdPercent: 2,
    cashBufferPercent: 1,
    totalAccountValue: 10000,
    reservedCashBuffer: 100,
    availableCashToDeploy: 1900,
    drifts: [],
    trades: [],
    sellOrders: [],
    buyOrders: [],
    projectedResidualCash: 100,
    maxDriftPercent: 0,
    isBalanced: true,
  };
}

describe('SqliteTradeStore', () => {
  it('persists an order across close and reopen (restart/reload)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-'));
    try {
      const file = join(dir, 'uptier-byoe.sqlite');
      const store = new SqliteTradeStore(createFilePersistence(file));
      await store.open();
      await store.saveOrder(makeOrder());
      await store.close();

      const header = await readFile(file);
      expect(header.subarray(0, 16).toString('latin1')).toBe('SQLite format 3\0');

      const reopened = new SqliteTradeStore(createFilePersistence(file));
      await reopened.open();
      const orders = await reopened.listOrders();
      expect(orders).toHaveLength(1);
      expect(orders[0]).toEqual(makeOrder());
      await reopened.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('persists plans, snapshots and cost basis across close and reopen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-'));
    try {
      const file = join(dir, 'uptier-byoe.sqlite');
      const store = new SqliteTradeStore(createFilePersistence(file));
      await store.open();
      await store.savePlan(makePlan());
      await store.saveSnapshot('server-1', makeSnapshot());
      await store.setCostBasis('AAPL', 150);
      await store.setCostBasis('MSFT', 80);
      await store.close();

      const reopened = new SqliteTradeStore(createFilePersistence(file));
      await reopened.open();
      expect(await reopened.listPlans()).toEqual([makePlan()]);
      expect(await reopened.listSnapshots('server-1')).toEqual([makeSnapshot()]);
      expect(await reopened.listSnapshots('server-2')).toEqual([]);
      expect(await reopened.getCostBasis('AAPL')).toBe(150);
      expect(await reopened.getCostBasis('MSFT')).toBe(80);
      expect(await reopened.getCostBasis('SCHD')).toBeNull();
      await reopened.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('recordFill advances the order from partially-filled to filled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-'));
    try {
      const file = join(dir, 'uptier-byoe.sqlite');
      const store = new SqliteTradeStore(createFilePersistence(file));
      await store.open();
      await store.saveOrder(makeOrder());
      const partial: OrderFill = {
        id: 'fill-1', orderId: 'ord-1', brokerOrderId: 'broker-123',
        symbol: 'AAPL', side: 'BUY', quantity: 4, price: 199, filledAt: '2026-11-24T10:05:00.000Z',
      };
      await store.recordFill(partial);
      let orders = await store.listOrders();
      expect(orders[0].status).toBe('partially-filled');
      expect(orders[0].filledQuantity).toBe(4);
      expect(await store.listFills('ord-1')).toEqual([partial]);

      await store.recordFill({
        id: 'fill-2', orderId: 'ord-1', brokerOrderId: 'broker-123',
        symbol: 'AAPL', side: 'BUY', quantity: 6, price: 198, filledAt: '2026-11-24T10:10:00.000Z',
      });
      orders = await store.listOrders();
      expect(orders[0].status).toBe('filled');
      expect(orders[0].filledQuantity).toBe(10);
      expect(await store.listFills()).toHaveLength(2);
      await store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('updateOrder overwrites status without dropping other fields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-'));
    try {
      const file = join(dir, 'uptier-byoe.sqlite');
      const store = new SqliteTradeStore(createFilePersistence(file));
      await store.open();
      await store.saveOrder(makeOrder());
      await store.updateOrder(makeOrder({ status: 'cancelled', updatedAt: '2026-11-24T11:00:00.000Z' }));
      const orders = await store.listOrders();
      expect(orders).toHaveLength(1);
      expect(orders[0].status).toBe('cancelled');
      expect(orders[0].symbol).toBe('AAPL');
      await store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
