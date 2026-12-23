/**
 * OPT-1 (second review): the async state-save path is debounced.
 *
 * Encrypted saves used to pay one full serialize + AES-GCM encrypt per
 * store action (recipe editing fires one save per field change) because
 * the last-write-wins queue only collapses saves while a write is in
 * flight. Saves now sit in a pending slot for STATE_SAVE_DEBOUNCE_MS:
 * a burst costs one write of the final state, while flushStateSaves()
 * still commits a pending save immediately (the durability contract
 * quit / backup / tests rely on).
 *
 * Harness mirrors tests/stateEncryption.test.ts: fake vault bridge +
 * in-memory localStorage, module state reset per scenario.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppStateData } from '../src/core/storage/localStore.js';

const V2_KEY = 'uptier_byoe_state_v2';

let writeCount = 0;

function installLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === V2_KEY) writeCount += 1;
      backing.set(key, String(value));
    },
    removeItem: (key: string) => { backing.delete(key); },
    clear: () => { backing.clear(); },
    get length() { return backing.size; },
    key: (index: number) => [...backing.keys()][index] ?? null,
  } as unknown as Storage;
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', {
    byoeApi: {
      isEncryptionAvailable: true,
      secureVaultSet: async (key: string, value: string) => { vault.set(key, value); },
      secureVaultGet: async (key: string) => vault.get(key) ?? null,
      secureVaultDelete: async (key: string) => { vault.delete(key); },
    },
    localStorage: storage,
  } as unknown as Window & typeof globalThis);
  return backing;
}

const vault = new Map<string, string>();

async function stateWithRecipe(id: string): Promise<AppStateData> {
  const { DEFAULT_STATE } = await import('../src/core/storage/localStore.js');
  return {
    ...DEFAULT_STATE,
    recipes: [{ ...DEFAULT_STATE.recipes[0], id, name: `Recipe ${id}` }],
    activeRecipeId: id,
    auditLogs: [],
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  vault.clear();
  writeCount = 0;
});

describe('debounced state saves', () => {
  it('coalesces a burst of saves into one write of the final state', async () => {
    const backing = installLocalStorage();
    vi.useFakeTimers();
    vi.resetModules();
    const { LocalStoreManager, STATE_SAVE_DEBOUNCE_MS } = await import('../src/core/storage/localStore.js');
    expect(STATE_SAVE_DEBOUNCE_MS).toBeGreaterThanOrEqual(250);
    expect(STATE_SAVE_DEBOUNCE_MS).toBeLessThanOrEqual(500);

    const saves: Promise<void>[] = [];
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) {
      saves.push(LocalStoreManager.saveStateAsync(await stateWithRecipe(id)));
    }
    // Nothing is written while the burst is still inside the window.
    await vi.advanceTimersByTimeAsync(STATE_SAVE_DEBOUNCE_MS - 1);
    expect(backing.has(V2_KEY)).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(saves);
    expect(writeCount).toBe(1);

    vi.useRealTimers();
    const loaded = await LocalStoreManager.loadStateAsync();
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') throw new Error('unreachable');
    expect(loaded.state.activeRecipeId).toBe('r5');
  });

  it('flushSaves() commits a pending save immediately, without waiting out the debounce', async () => {
    const backing = installLocalStorage();
    vi.useFakeTimers();
    vi.resetModules();
    const { LocalStoreManager } = await import('../src/core/storage/localStore.js');

    const pending = LocalStoreManager.saveStateAsync(await stateWithRecipe('flushed'));
    const flush = LocalStoreManager.flushSaves();
    // No timer advance: the flush itself must drive the write. The
    // encrypt is real async crypto, so let microtasks run.
    await vi.advanceTimersByTimeAsync(0);
    await flush;
    await pending;
    expect(backing.get(V2_KEY)).toBeTruthy();
    expect(writeCount).toBe(1);
  });

  it('a superseded save still resolves, and only the newer state lands', async () => {
    installLocalStorage();
    vi.useFakeTimers();
    vi.resetModules();
    const { LocalStoreManager, STATE_SAVE_DEBOUNCE_MS } = await import('../src/core/storage/localStore.js');

    const first = LocalStoreManager.saveStateAsync(await stateWithRecipe('old'));
    const second = LocalStoreManager.saveStateAsync(await stateWithRecipe('new'));
    await vi.advanceTimersByTimeAsync(STATE_SAVE_DEBOUNCE_MS);
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(writeCount).toBe(1);

    vi.useRealTimers();
    const loaded = await LocalStoreManager.loadStateAsync();
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') throw new Error('unreachable');
    expect(loaded.state.activeRecipeId).toBe('new');
  });

  it('saves spaced beyond the window each write once (debounce is not a throttle-to-one)', async () => {
    installLocalStorage();
    vi.useFakeTimers();
    vi.resetModules();
    const { LocalStoreManager, STATE_SAVE_DEBOUNCE_MS } = await import('../src/core/storage/localStore.js');

    const first = LocalStoreManager.saveStateAsync(await stateWithRecipe('a'));
    await vi.advanceTimersByTimeAsync(STATE_SAVE_DEBOUNCE_MS);
    await first;
    const second = LocalStoreManager.saveStateAsync(await stateWithRecipe('b'));
    await vi.advanceTimersByTimeAsync(STATE_SAVE_DEBOUNCE_MS);
    await second;
    expect(writeCount).toBe(2);
  });
});
