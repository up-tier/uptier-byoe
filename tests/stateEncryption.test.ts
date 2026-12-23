/**
 * M1: core app state encryption at rest.
 *
 * The core state (AppStateData) is stored under `uptier_byoe_state_v2`:
 * an AES-256-GCM envelope (stateEncryption.ts) when the Electron vault
 * bridge + OS keychain are available, plaintext JSON otherwise (the
 * disclosed fallback). There is NO migration from the plaintext v1 key:
 * it is deleted unread.
 *
 * Harness notes (the async-load adaptation): tests run in Node with no
 * real Electron bridge, so a fake `window.byoeApi` vault (an in-memory
 * Map standing in for the safeStorage-backed vault in main) is installed
 * before the modules under test are imported, and module state (the
 * save-block latch, the cached state key) is reset between scenarios
 * with vi.resetModules() + dynamic import — the same pattern the older
 * store tests use for the sync load.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppStateData } from '../src/core/storage/localStore.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const V1_KEY = 'uptier_byoe_state_v1';
const V2_KEY = 'uptier_byoe_state_v2';
const VAULT_STATE_KEY = 'state:core-state-key';

let activeStorage: Storage;

function installLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  activeStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, String(value)); },
    removeItem: (key: string) => { backing.delete(key); },
    clear: () => { backing.clear(); },
    get length() { return backing.size; },
    key: (index: number) => [...backing.keys()][index] ?? null,
  } as unknown as Storage;
  vi.stubGlobal('localStorage', activeStorage);
  return backing;
}

/** Window with a fake vault bridge whose keychain IS available. */
function installVaultWindow(): Map<string, string> {
  const vault = new Map<string, string>();
  const byoeApi = {
    isEncryptionAvailable: true,
    secureVaultSet: async (key: string, value: string) => { vault.set(key, value); },
    secureVaultGet: async (key: string) => vault.get(key) ?? null,
    secureVaultDelete: async (key: string) => { vault.delete(key); },
  };
  vi.stubGlobal('window', { byoeApi, localStorage: activeStorage } as unknown as Window & typeof globalThis);
  return vault;
}

/** Window with no bridge at all (web preview / plain Node). */
function installPlainWindow(): void {
  vi.stubGlobal('window', { localStorage: activeStorage } as unknown as Window & typeof globalThis);
}

const SNAPSHOT: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [{ symbol: 'AAPL', quantity: 30, lastPrice: 200, currentValue: 6000 }],
  totalCash: 2000,
  totalInvestedEquity: 6000,
  totalAccountValue: 8000,
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

async function representativeState(): Promise<AppStateData> {
  const { DEFAULT_STATE } = await import('../src/core/storage/localStore.js');
  return {
    ...DEFAULT_STATE,
    recipes: [
      {
        ...DEFAULT_STATE.recipes[0],
        id: 'recipe-secret',
        name: 'Confidential Recipe Name',
      },
    ],
    activeRecipeId: 'recipe-secret',
    snapshots: { 'robinhood-mcp': SNAPSHOT },
    auditLogs: [],
    settings: { ...DEFAULT_STATE.settings, defaultMode: 'full' },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('stateEncryption envelope', () => {
  it('round-trips a JSON string and never contains the plaintext', async () => {
    const { generateDatabaseKey } = await import('../src/core/storage/dbEncryption.js');
    const { encryptStateJson, decryptStateJson, isEncryptedStateBlob } = await import(
      '../src/core/storage/stateEncryption.js'
    );
    const key = await generateDatabaseKey();
    const json = JSON.stringify({ secret: 'Confidential Recipe Name', n: 42 });
    const blob = await encryptStateJson(json, key);
    expect(isEncryptedStateBlob(blob)).toBe(true);
    expect(blob).not.toContain('Confidential');
    await expect(decryptStateJson(blob, key)).resolves.toBe(json);
    // A wrong key fails AES-GCM authentication.
    const otherKey = await generateDatabaseKey();
    await expect(decryptStateJson(blob, otherKey)).rejects.toThrow();
    // Two encryptions of the same JSON differ (fresh IV per save).
    await expect(encryptStateJson(json, key)).resolves.not.toBe(blob);
  });
});

describe('LocalStoreManager encrypted mode (fake vault)', () => {
  it('saves ciphertext under v2, holds the key only in the vault, and loads it back exactly', async () => {
    const backing = installLocalStorage();
    const vault = installVaultWindow();
    vi.resetModules();
    const { LocalStoreManager, DEFAULT_STATE } = await import('../src/core/storage/localStore.js');
    const state = await representativeState();

    await LocalStoreManager.saveStateAsync(state);
    await LocalStoreManager.flushSaves();

    const blob = backing.get(V2_KEY);
    expect(blob).toBeTruthy();
    expect(blob!.startsWith('UPSTATE1:')).toBe(true);
    expect(blob).not.toContain('Confidential Recipe Name');
    // The key lives in the vault under the state: family — and nowhere in localStorage.
    const vaultKey = vault.get(VAULT_STATE_KEY);
    expect(vaultKey).toBeTruthy();
    expect(atob(vaultKey!)).toHaveLength(32);
    expect(blob).not.toContain(vaultKey!);

    const loaded = await LocalStoreManager.loadStateAsync();
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') throw new Error('unreachable');
    expect(loaded.mode).toBe('encrypted');
    // The decrypted persisted shape is exactly AppStateData: no fields
    // added (no envelope artefacts) and none lost.
    expect(Object.keys(loaded.state).sort()).toEqual(Object.keys(state).sort());
    expect(loaded.state.recipes).toEqual(state.recipes);
    expect(loaded.state.snapshots).toEqual(state.snapshots);
    expect(loaded.state.settings).toEqual(state.settings);
    expect(loaded.state.brokerAccounts.map((b) => b.id)).toEqual(
      DEFAULT_STATE.brokerAccounts.map((b) => b.id),
    );
  });

  it('wipes the legacy v1 plaintext key unread (no migration)', async () => {
    const backing = installLocalStorage();
    installVaultWindow();
    const legacy = { ...(await representativeState()), recipes: [{ id: 'legacy', name: 'LEGACY-SECRET' }] };
    backing.set(V1_KEY, JSON.stringify(legacy));
    vi.resetModules();
    const { LocalStoreManager, DEFAULT_STATE } = await import('../src/core/storage/localStore.js');

    const loaded = await LocalStoreManager.loadStateAsync();
    expect(backing.has(V1_KEY)).toBe(false);
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') throw new Error('unreachable');
    // The legacy data was NOT loaded: fresh defaults, not the v1 content.
    expect(loaded.state.recipes.map((r) => r.name)).toEqual(DEFAULT_STATE.recipes.map((r) => r.name));
    expect(JSON.stringify(loaded.state)).not.toContain('LEGACY-SECRET');
  });

  it('a corrupt v2 blob blocks saves, is preserved untouched, and reset recovers', async () => {
    const backing = installLocalStorage();
    installVaultWindow();
    vi.resetModules();
    const { LocalStoreManager, isCoreStateSaveBlocked } = await import('../src/core/storage/localStore.js');
    const state = await representativeState();
    await LocalStoreManager.saveStateAsync(state);
    await LocalStoreManager.flushSaves();
    const goodBlob = backing.get(V2_KEY)!;
    // Tamper with the ciphertext: AES-GCM authentication must fail.
    const tampered = goodBlob.slice(0, 40) + (goodBlob[40] === 'A' ? 'B' : 'A') + goodBlob.slice(41);
    backing.set(V2_KEY, tampered);

    const loaded = await LocalStoreManager.loadStateAsync();
    expect(loaded.status).toBe('corrupt');
    expect(isCoreStateSaveBlocked()).toBe(true);
    expect(backing.get(V2_KEY)).toBe(tampered);

    // A save while blocked must NOT overwrite the corrupt blob.
    await LocalStoreManager.saveStateAsync({ ...(await representativeState()), activeRecipeId: 'other' });
    await LocalStoreManager.flushSaves();
    expect(backing.get(V2_KEY)).toBe(tampered);

    // Explicit reset: blob replaced with a fresh readable state, saves unblocked.
    const fresh = await LocalStoreManager.resetCorruptState();
    expect(isCoreStateSaveBlocked()).toBe(false);
    expect(backing.get(V2_KEY)).not.toBe(tampered);
    const reloaded = await LocalStoreManager.loadStateAsync();
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') throw new Error('unreachable');
    expect(reloaded.state.recipes.map((r) => r.id)).toEqual(fresh.recipes.map((r) => r.id));
  });
});

describe('LocalStoreManager plaintext fallback (no vault bridge)', () => {
  it('stores plaintext JSON under v2 and reports plaintext-fallback mode', async () => {
    const backing = installLocalStorage();
    installPlainWindow();
    vi.resetModules();
    const { LocalStoreManager, getCoreStateStorageMode } = await import('../src/core/storage/localStore.js');
    const state = await representativeState();

    LocalStoreManager.saveState(state);
    const blob = backing.get(V2_KEY);
    expect(blob).toBeTruthy();
    expect(blob!.startsWith('{')).toBe(true);
    expect(getCoreStateStorageMode()).toBe('plaintext-fallback');

    const loaded = await LocalStoreManager.loadStateAsync();
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') throw new Error('unreachable');
    expect(loaded.mode).toBe('plaintext-fallback');
    expect(loaded.state.recipes).toEqual(state.recipes);
    expect(loaded.state.settings.defaultMode).toBe('full');
    // The sync load (module-scope path) sees the same state.
    expect(LocalStoreManager.loadState().recipes).toEqual(state.recipes);
  });
});

describe('store bootstrap hydration (encrypted mode)', () => {
  it('hydrates the store from the encrypted blob and gates on coreStateHydrated', async () => {
    const backing = installLocalStorage();
    installVaultWindow();
    vi.resetModules();
    // Seed an encrypted saved state through the manager, then reboot the store.
    const { LocalStoreManager } = await import('../src/core/storage/localStore.js');
    const state = await representativeState();
    await LocalStoreManager.saveStateAsync(state);
    await LocalStoreManager.flushSaves();
    expect(backing.get(V2_KEY)!.startsWith('UPSTATE1:')).toBe(true);

    vi.resetModules();
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    await useByoeStore.getState().hydrateCoreState();
    const hydrated = useByoeStore.getState();
    expect(hydrated.coreStateHydrated).toBe(true);
    expect(hydrated.coreStateError).toBeNull();
    expect(hydrated.coreStateStorageMode).toBe('encrypted');
    expect(hydrated.recipes.map((r) => r.name)).toContain('Confidential Recipe Name');
    expect(hydrated.activeRecipeId).toBe('recipe-secret');
    expect(hydrated.snapshots['robinhood-mcp']).toEqual(SNAPSHOT);
    expect(hydrated.rebalanceMode).toBe('full');

    // A store action now saves encrypted through the queue.
    hydrated.setRebalanceMode('tax-smart');
    const { LocalStoreManager: manager2 } = await import('../src/core/storage/localStore.js');
    await manager2.flushSaves();
    expect(backing.get(V2_KEY)!.startsWith('UPSTATE1:')).toBe(true);
    const reloaded = await manager2.loadStateAsync();
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') throw new Error('unreachable');
    expect(reloaded.state.settings.defaultMode).toBe('tax-smart');
  });
});
