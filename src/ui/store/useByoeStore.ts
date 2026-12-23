/**
 * useByoeStore — the app's single zustand store, composed from domain
 * slices under ./slices/ (split from the former 1,526-line single file;
 * the public API is unchanged):
 *
 *   navigationSlice  active tab
 *   recipesSlice     recipes + active-recipe editors
 *   brokersSlice     broker accounts, active broker/sleeve, snapshots, CSV import
 *   mcpSlice         MCP server registry, connections, snapshot refresh, auto-reconcile
 *   backtestSlice    backtest result + target quotes (runtime-only)
 *   ordersSlice      order log, open-order sync/polling, backup/restore, audit CSVs
 *   rebalanceSlice   rebalance mode, sleeves, wash-sale, reconciliation, plan calculators
 *   settingsSlice    drift/scheduler/tray settings, drift checks, toasts
 *   persistenceSlice M1 core-state bootstrap: async load/decrypt + hydration
 *
 * The full public shape lives in ./types.ts (ByoeStoreState); each slice
 * implements a Pick<> of it and reads/writes the rest of the store through
 * the combined get()/set(), so cross-slice actions behave exactly as they
 * did in the single-file store. Slices call saveCurrentState
 * (./storePersistence.ts) at the same points the single-file store did,
 * writing the same AppStateData shape — since M1 it is stored encrypted
 * (AES-256-GCM, vault-held key) under the localStorage key
 * `uptier_byoe_state_v2` whenever a keychain is available, with a
 * disclosed plaintext fallback otherwise (see core/storage/localStore.ts).
 */
import { create } from 'zustand';
import { isDemoMode } from '../../core/demo.js';
import type { ByoeStoreState } from './types.js';
import { hydrateOrdersFromTradeStore } from './storePersistence.js';
import { createNavigationSlice } from './slices/navigationSlice.js';
import { createRecipesSlice } from './slices/recipesSlice.js';
import { createBrokersSlice } from './slices/brokersSlice.js';
import { createMcpSlice } from './slices/mcpSlice.js';
import { createBacktestSlice } from './slices/backtestSlice.js';
import { createOrdersSlice } from './slices/ordersSlice.js';
import { createRebalanceSlice } from './slices/rebalanceSlice.js';
import { createSettingsSlice } from './slices/settingsSlice.js';
import { createPersistenceSlice } from './slices/persistenceSlice.js';

// AssignedSleevePlan is a deliberate public re-export kept for API
// compatibility from the god-store split (see the split report);
// consumers may import store types from this module or from
// ./types.js interchangeably. knip.json's ignoreIssues entry for this
// file documents the same exception for the dead-code gate.
export type { AssignedSleevePlan, ByoeStoreState } from './types.js';

export const useByoeStore = create<ByoeStoreState>()((...a) => ({
  ...createNavigationSlice(...a),
  ...createRecipesSlice(...a),
  ...createBrokersSlice(...a),
  ...createMcpSlice(...a),
  ...createBacktestSlice(...a),
  ...createOrdersSlice(...a),
  ...createRebalanceSlice(...a),
  ...createSettingsSlice(...a),
  ...createPersistenceSlice(...a),
}));

// Bootstrap the core state (M1): in encrypted mode the saved state can
// only be loaded async (vault + WebCrypto), so hydrate it now; App.tsx
// gates the UI on coreStateHydrated. In demo/plaintext modes this is a
// no-op — the module-scope sync load already read the saved state.
if (!isDemoMode()) void useByoeStore.getState().hydrateCoreState();

// Load the persisted order log (SQLite in Electron, localStorage fallback in
// the web preview) into the store on startup.
if (!isDemoMode()) void hydrateOrdersFromTradeStore().then((orders) => {
  if (orders.length > 0) useByoeStore.setState({ orders });
});
void useByoeStore.getState().refreshStorageInfo();
