import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElectronIpcTradeStore, LocalStorageTradeStore, storageInfoLabel } from '../src/core/storage/tradeStore';
import type { PlacedOrder } from '../src/core/types/orders';

// jsdom is not installed, so the node test environment has neither window
// nor localStorage. Install minimal stubs backed by a fresh Map per test.
beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  (globalThis as unknown as { window?: unknown }).window = {};
});

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
  delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
});

function makeOrder(id: string): PlacedOrder {
  return {
    id,
    brokerOrderId: null,
    symbol: 'SCHD',
    side: 'BUY',
    orderType: 'limit',
    quantity: 5,
    limitPrice: 25,
    status: 'pending',
    origin: 'byoe',
    dryRun: false,
    brokerServerId: null,
    planId: null,
    placedAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    expiresAt: null,
    note: null,
  };
}

describe('LocalStorageTradeStore (web-preview fallback)', () => {
  it('stores and lists orders without SQLite', async () => {
    const store = new LocalStorageTradeStore();
    await store.saveOrder(makeOrder('ord-1'));
    await store.saveOrder(makeOrder('ord-2'));
    const orders = await store.listOrders();
    expect(orders.map((o) => o.id)).toEqual(['ord-1', 'ord-2']);
  });

  it('updateOrder replaces the stored order in place', async () => {
    const store = new LocalStorageTradeStore();
    await store.saveOrder(makeOrder('ord-1'));
    await store.updateOrder(makeOrder('ord-1'));
    const orders = await store.listOrders();
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe('pending');
  });

  it('recordFill advances a partial fill and then a full fill', async () => {
    const store = new LocalStorageTradeStore();
    await store.saveOrder(makeOrder('ord-1'));
    await store.recordFill({
      id: 'fill-1', orderId: 'ord-1', brokerOrderId: null, symbol: 'SCHD',
      side: 'BUY', quantity: 2, price: 25, filledAt: '2026-11-24T10:05:00.000Z',
    });
    let orders = await store.listOrders();
    expect(orders[0].status).toBe('partially-filled');
    expect(orders[0].filledQuantity).toBe(2);
    await store.recordFill({
      id: 'fill-2', orderId: 'ord-1', brokerOrderId: null, symbol: 'SCHD',
      side: 'BUY', quantity: 3, price: 24.5, filledAt: '2026-11-24T10:10:00.000Z',
    });
    orders = await store.listOrders();
    expect(orders[0].status).toBe('filled');
    expect(orders[0].filledQuantity).toBe(5);
    expect(await store.listFills('ord-1')).toHaveLength(2);
  });

  it('stores cost basis per symbol', async () => {
    const store = new LocalStorageTradeStore();
    await store.setCostBasis('AAPL', 150);
    expect(await store.getCostBasis('AAPL')).toBe(150);
    expect(await store.getCostBasis('MSFT')).toBeNull();
  });
});

describe('unavailable encrypted store', () => {
  beforeEach(() => {
    // jsdom is not installed, so the node test environment has neither
    // window nor localStorage. Install minimal stubs backed by a fresh
    // Map per test; they are removed again in afterEach.
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    };
    (globalThis as unknown as { window?: unknown }).window = {};
    localStorage.clear();
  });

  afterEach(() => {
    delete (window as unknown as { byoeApi?: unknown }).byoeApi;
    delete (globalThis as unknown as { window?: unknown }).window;
    delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
  });

  it('labels the fallback as trade recording being unavailable', () => {
    const label = storageInfoLabel({
      mode: 'localstorage-fallback',
      encrypted: false,
      keychainAvailable: false,
    });
    expect(label).toMatch(/Trade recording unavailable/);
    expect(label).not.toMatch(/localStorage/i);
  });

  it('propagates an IPC failure instead of writing to localStorage', async () => {
    const failing = new Error('The SQLite trade/order log is not available in this Electron session.');
    (window as unknown as { byoeApi: unknown }).byoeApi = {
      tradeStoreInvoke: () => Promise.reject(failing),
    };
    const store = new ElectronIpcTradeStore();
    await expect(store.saveOrder(makeOrder('ord-1'))).rejects.toThrow(/not available/);
    expect(localStorage.getItem('uptier_byoe_trade_store_v1')).toBeNull();
  });
});
