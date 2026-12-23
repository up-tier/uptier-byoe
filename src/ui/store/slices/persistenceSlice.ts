/** Persistence slice: the M1 core-state bootstrap — async load/decrypt of the saved AppStateData and hydration of the store, plus the corruption latch the UI gates on. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { isDemoMode } from '../../../core/demo.js';
import {
  LocalStoreManager,
  getCoreStateStorageMode,
} from '../../../core/storage/localStore.js';
import { appStateDataToStorePatch } from '../storePersistence.js';
import type { ByoeStoreState } from '../types.js';

export type PersistenceSlice = Pick<ByoeStoreState, 'coreStateHydrated' | 'coreStateError' | 'coreStateStorageMode' | 'hydrateCoreState' | 'resetCorruptCoreState'>;

/** The in-flight bootstrap, if any; a second caller joins it instead of starting another. */
let bootstrapRun: Promise<void> | null = null;

export const createPersistenceSlice: StateCreator<ByoeStoreState, [], [], PersistenceSlice> = (set, get) => ({
  // In demo and plaintext-fallback modes the module-scope sync load
  // already read the saved state, so there is nothing to wait for.
  // Only encrypted mode starts unhydrated (defaults in the slices,
  // real state applied by hydrateCoreState below).
  coreStateHydrated: !LocalStoreManager.needsAsyncLoad(),

  coreStateError: null,

  coreStateStorageMode: getCoreStateStorageMode(),

  hydrateCoreState: async () => {
    if (get().coreStateHydrated && !get().coreStateError) return;
    if (bootstrapRun) return bootstrapRun;
    bootstrapRun = (async () => {
      if (isDemoMode()) {
        set({ coreStateHydrated: true, coreStateStorageMode: getCoreStateStorageMode() });
        return;
      }
      const result = await LocalStoreManager.loadStateAsync();
      if (result.status === 'corrupt') {
        // The blob is preserved and saves are blocked (localStore.ts).
        // The store stays on defaults behind App.tsx's error gate; the
        // only ways forward are the user's explicit reset or a backup
        // restore.
        set({ coreStateError: result.error, coreStateStorageMode: result.mode });
        return;
      }
      set({
        ...appStateDataToStorePatch(result.state),
        coreStateHydrated: true,
        coreStateError: null,
        coreStateStorageMode: result.mode,
      });
    })();
    try {
      await bootstrapRun;
    } finally {
      bootstrapRun = null;
    }
  },

  resetCorruptCoreState: async () => {
    const fresh = await LocalStoreManager.resetCorruptState();
    set({
      ...appStateDataToStorePatch(fresh),
      coreStateHydrated: true,
      coreStateError: null,
      coreStateStorageMode: getCoreStateStorageMode(),
    });
  },
});
