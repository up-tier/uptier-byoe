import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteTradeStore, createFilePersistence } from '../src/core/storage/sqliteStore';
import type { PlacedOrder } from '../src/core/types/orders';
import type { RebalancePlan } from '../src/core/types/rebalance';
import type { AccountSnapshot } from '../src/core/types/portfolio';

/**
 * Batched SQLite writes, retention caps, and the dirty flag (#2, #3, #13):
 * saveOrders / saveSnapshotWithCostBasis write a batch in one persist,
 * listOrders takes a limit, plans and snapshots are capped, and opening
 * and closing an unchanged database does not rewrite its file.
 */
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

function makePlan(overrides: Partial<RebalancePlan> = {}): RebalancePlan {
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
    ...overrides,
  };
}

async function withTempStore<T>(fn: (store: SqliteTradeStore) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-batch-'));
  try {
    const file = join(dir, 'uptier-byoe.sqlite');
    const store = new SqliteTradeStore(createFilePersistence(file));
    await store.open();
    try {
      return await fn(store);
    } finally {
      await store.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('SqliteTradeStore batch writes (#2)', () => {
  it('saveOrders persists a batch of orders in one call', async () => {
    await withTempStore(async (store) => {
      await store.saveOrders([
        makeOrder({ id: 'ord-1', placedAt: '2026-11-24T10:00:00.000Z' }),
        makeOrder({ id: 'ord-2', symbol: 'MSFT', placedAt: '2026-11-24T10:01:00.000Z' }),
        makeOrder({ id: 'ord-3', symbol: 'NVDA', placedAt: '2026-11-24T10:02:00.000Z' }),
      ]);
      const orders = await store.listOrders();
      expect(orders).toHaveLength(3);
      expect(orders.map((o) => o.id).sort()).toEqual(['ord-1', 'ord-2', 'ord-3']);
    });
  });

  it('saveOrders upserts an order that already exists', async () => {
    await withTempStore(async (store) => {
      await store.saveOrders([makeOrder({ id: 'ord-1' })]);
      await store.saveOrders([makeOrder({ id: 'ord-1', status: 'filled', filledQuantity: 10 })]);
      const orders = await store.listOrders();
      expect(orders).toHaveLength(1);
      expect(orders[0].status).toBe('filled');
      expect(orders[0].filledQuantity).toBe(10);
    });
  });

  it('saveSnapshotWithCostBasis persists a snapshot and its cost basis together', async () => {
    await withTempStore(async (store) => {
      await store.saveSnapshotWithCostBasis('server-1', makeSnapshot(), { AAPL: 150, MSFT: 80 });
      expect(await store.listSnapshots('server-1')).toEqual([makeSnapshot()]);
      expect(await store.getCostBasis('AAPL')).toBe(150);
      expect(await store.getCostBasis('MSFT')).toBe(80);
      expect(await store.getCostBasis('SCHD')).toBeNull();
    });
  });

  it('listOrders(limit) returns only the newest N orders', async () => {
    await withTempStore(async (store) => {
      await store.saveOrders([
        makeOrder({ id: 'ord-1', placedAt: '2026-11-24T10:00:00.000Z' }),
        makeOrder({ id: 'ord-2', placedAt: '2026-11-24T10:01:00.000Z' }),
        makeOrder({ id: 'ord-3', placedAt: '2026-11-24T10:02:00.000Z' }),
      ]);
      const newest = await store.listOrders(2);
      expect(newest).toHaveLength(2);
      expect(newest.map((o) => o.id)).toEqual(['ord-3', 'ord-2']);
    });
  });

  it('recordFill still finds its order by id', async () => {
    await withTempStore(async (store) => {
      await store.saveOrder(makeOrder());
      await store.recordFill({
        id: 'fill-1',
        orderId: 'ord-1',
        brokerOrderId: 'broker-123',
        symbol: 'AAPL',
        side: 'BUY',
        quantity: 4,
        price: 199,
        filledAt: '2026-11-24T10:05:00.000Z',
      });
      const orders = await store.listOrders();
      expect(orders).toHaveLength(1);
      expect(orders[0].status).toBe('partially-filled');
      expect(orders[0].filledQuantity).toBe(4);
    });
  });
});

describe('SqliteTradeStore retention caps (#13)', () => {
  it('retains at most 200 plans, dropping the oldest', async () => {
    await withTempStore(async (store) => {
      const base = Date.parse('2026-11-24T10:00:00.000Z');
      for (let i = 0; i < 205; i += 1) {
        await store.savePlan(
          makePlan({ id: `plan-${i}`, timestamp: new Date(base + i * 1000).toISOString() }),
        );
      }
      const plans = await store.listPlans();
      expect(plans).toHaveLength(200);
      expect(plans[0].id).toBe('plan-204');
      expect(plans.some((p) => p.id === 'plan-0')).toBe(false);
    });
  });

  it('retains at most 100 snapshots per broker', async () => {
    await withTempStore(async (store) => {
      const base = Date.parse('2026-11-24T10:00:00.000Z');
      for (let i = 0; i < 105; i += 1) {
        await store.saveSnapshot(
          'server-1',
          makeSnapshot({ lastUpdated: new Date(base + i * 1000).toISOString() }),
        );
      }
      for (let i = 0; i < 3; i += 1) {
        await store.saveSnapshot(
          'server-2',
          makeSnapshot({ lastUpdated: new Date(base + i * 1000).toISOString() }),
        );
      }
      const first = await store.listSnapshots('server-1');
      expect(first).toHaveLength(100);
      expect(first[0].lastUpdated).toBe(new Date(base + 104 * 1000).toISOString());
      expect(await store.listSnapshots('server-2')).toHaveLength(3);
    });
  });
});

describe('SqliteTradeStore dirty flag (#2)', () => {
  it('does not rewrite the file when it is opened and closed without changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-batch-'));
    try {
      const file = join(dir, 'uptier-byoe.sqlite');
      const store = new SqliteTradeStore(createFilePersistence(file));
      await store.open();
      await store.saveOrder(makeOrder());
      await store.close();
      const before = await readFile(file);
      const reopened = new SqliteTradeStore(createFilePersistence(file));
      await reopened.open();
      await reopened.close();
      const after = await readFile(file);
      expect(after.equals(before)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
