/**
 * Two-theme pass: the colour theme is a persisted app setting.
 *
 * Dark is the default (the app's original look). setTheme updates the
 * store, applies the theme to the document root (via applyTheme, which
 * also refreshes the localStorage boot cache main.tsx reads before
 * hydration), and persists settings.theme inside AppStateData. Hydration
 * maps a saved theme back onto the store; saves written before the
 * setting existed (no theme key) leave the boot value untouched.
 *
 * Harness mirrors tests/storeSliceSplit.test.ts (in-memory localStorage,
 * no vault bridge, so core state uses the plaintext fallback path).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'uptier_byoe_state_v2';

function installStorageStub(): Map<string, string> {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, String(value)); },
    removeItem: (key: string) => { backing.delete(key); },
    clear: () => { backing.clear(); },
    get length() { return backing.size; },
    key: (index: number) => [...backing.keys()][index] ?? null,
  };
  vi.stubGlobal('window', {} as unknown as Window & typeof globalThis);
  vi.stubGlobal('localStorage', storage as unknown as Storage);
  // applyTheme toggles the class on the document root; record the calls.
  const toggle = vi.fn();
  vi.stubGlobal('document', { documentElement: { classList: { toggle } } });
  return backing;
}

describe('theme setting (two-theme pass)', () => {
  let backing: Map<string, string>;
  beforeEach(() => { backing = installStorageStub(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('defaults the store theme to dark with no saved state', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    expect(useByoeStore.getState().theme).toBe('dark');
  });

  it('setTheme updates the store, applies the theme and persists settings.theme', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const { flushStateSaves } = await import('../src/core/storage/localStore.js');
    useByoeStore.getState().setTheme('light');
    expect(useByoeStore.getState().theme).toBe('light');
    // Boot cache refreshed so the next launch paints light from frame one.
    expect(backing.get('uptier-theme')).toBe('light');
    await flushStateSaves();
    const raw = backing.get(STORAGE_KEY);
    expect(raw).toBeTruthy();
    const saved = JSON.parse(raw as string);
    expect(saved.settings.theme).toBe('light');
  });

  it('buildAppStateData carries the theme and the hydration patch reads it back', async () => {
    const { buildAppStateData, appStateDataToStorePatch } = await import('../src/ui/store/storePersistence.js');
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const data = buildAppStateData({ ...useByoeStore.getState(), theme: 'light' });
    expect(data.settings.theme).toBe('light');
    expect(appStateDataToStorePatch(data).theme).toBe('light');
  });

  it('hydration patch leaves the theme untouched when the save predates the setting', async () => {
    const { appStateDataToStorePatch } = await import('../src/ui/store/storePersistence.js');
    const { DEFAULT_STATE } = await import('../src/core/storage/localStore.js');
    const legacy = structuredClone(DEFAULT_STATE);
    delete legacy.settings.theme;
    expect(appStateDataToStorePatch(legacy)).not.toHaveProperty('theme');
  });
});
