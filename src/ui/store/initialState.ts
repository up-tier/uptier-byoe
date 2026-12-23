/**
 * The persisted state the store starts from, loaded once at module
 * scope (as it was when this lived in useByoeStore.ts). Every slice
 * reads its initial values from here.
 *
 * Since M1 (core-state encryption) this synchronous load is only the
 * *starting* state: in plaintext-fallback mode (web preview, no
 * keychain, tests) LocalStoreManager.loadState() reads the v2 blob
 * synchronously and this IS the saved state. In encrypted mode a sync
 * decrypt is impossible (vault + WebCrypto are async), so loadState()
 * returns DEFAULT_STATE here and the store bootstrap
 * (hydrateCoreState in slices/persistenceSlice.ts) loads, decrypts and
 * hydrates the real saved state before the UI is usable — App.tsx
 * gates on `coreStateHydrated`.
 */
import { LocalStoreManager } from '../../core/storage/localStore.js';

export const initialSaved = LocalStoreManager.loadState();
