import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RecentPurchase } from '../src/core/rebalancing/washSale.js';

const STORAGE_KEY = 'uptier_byoe_state_v2'; // M1: state moved to the v2 key (encrypted when a keychain is available; plaintext fallback in tests, which have no vault bridge)
const PURCHASE: RecentPurchase = { symbol: 'AAPL', quantity: 10, date: '2026-11-20', price: 200 };

function installStorageStub(): Map<string, string> {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, String(value));
    },
    removeItem: (key: string) => {
      backing.delete(key);
    },
    clear: () => {
      backing.clear();
    },
    get length() {
      return backing.size;
    },
    key: (index: number) => [...backing.keys()][index] ?? null,
  };
  vi.stubGlobal('window', {} as unknown as Window & typeof globalThis);
  vi.stubGlobal('localStorage', storage as unknown as Storage);
  return backing;
}

describe('store persistence (#14): rebalance mode and wash-sale purchases survive a reload', () => {
  let backing: Map<string, string>;

  beforeEach(() => {
    backing = installStorageStub();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reloads the rebalance mode and wash-sale purchases saved by the setters', async () => {
  const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const { LocalStoreManager } = await import('../src/core/storage/localStore.js');
    useByoeStore.setState({ rebalanceMode: 'tax-smart', washSaleRecentPurchases: [] });
    const store = useByoeStore.getState();
    store.setRebalanceMode('full');
    store.addWashSalePurchase(PURCHASE);
    expect(useByoeStore.getState().rebalanceMode).toBe('full');
    expect(useByoeStore.getState().washSaleRecentPurchases).toEqual([PURCHASE]);
    expect(backing.has(STORAGE_KEY)).toBe(true);

    const saved = LocalStoreManager.loadState();
    expect(saved.settings.defaultMode).toBe('full');
    expect(saved.washSaleRecentPurchases).toEqual([PURCHASE]);

    vi.resetModules();
    const reloaded = (await import('../src/ui/store/useByoeStore.js')).useByoeStore;
    expect(reloaded.getState().rebalanceMode).toBe('full');
    expect(reloaded.getState().washSaleRecentPurchases).toEqual([PURCHASE]);
  });

  it('reloads an empty wash-sale list after clearWashSalePurchases, keeping the mode', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    useByoeStore.setState({ rebalanceMode: 'tax-smart', washSaleRecentPurchases: [] });
    const store = useByoeStore.getState();
    store.setRebalanceMode('full');
    store.addWashSalePurchase(PURCHASE);
    store.clearWashSalePurchases();
    expect(useByoeStore.getState().washSaleRecentPurchases).toEqual([]);
    vi.resetModules();
    const reloaded = (await import('../src/ui/store/useByoeStore.js')).useByoeStore;
    expect(reloaded.getState().rebalanceMode).toBe('full');
    expect(reloaded.getState().washSaleRecentPurchases).toEqual([]);
  });
});

describe('store persistence: active broker survives a reload', () => {
  let backing: Map<string, string>;

  beforeEach(() => {
    backing = installStorageStub();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reloads the active broker saved by setActiveBroker instead of the first broker', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const store = useByoeStore.getState();
    expect(store.brokerAccounts.some((b) => b.id === 'alpaca-hosted-paper')).toBe(true);
    expect(store.brokerAccounts[0]?.id).toBe('robinhood-mcp');
    store.setActiveBroker('alpaca-hosted-paper');
    expect(backing.has(STORAGE_KEY)).toBe(true);
    vi.resetModules();
    const reloaded = (await import('../src/ui/store/useByoeStore.js')).useByoeStore;
    expect(reloaded.getState().activeBrokerId).toBe('alpaca-hosted-paper');
  });

  it('falls back to the first broker when the saved active broker no longer exists', async () => {
    const { LocalStoreManager } = await import('../src/core/storage/localStore.js');
    const saved = LocalStoreManager.loadState();
    backing.set(STORAGE_KEY, JSON.stringify({ ...saved, activeBrokerId: 'no-such-broker' }));
    vi.resetModules();
    const reloaded = (await import('../src/ui/store/useByoeStore.js')).useByoeStore;
    expect(reloaded.getState().activeBrokerId).toBe(reloaded.getState().brokerAccounts[0]?.id);
    expect(reloaded.getState().activeBrokerId).toBe('robinhood-mcp');
  });
});
