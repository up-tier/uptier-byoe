/** Brokers slice: registered broker accounts, the active broker/sleeve selection, account snapshots, and CSV snapshot import. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { isDemoMode } from '../../../core/demo.js';
import { BrokerConnectionConfig, isDataSourceConnection } from '../../../core/types/broker.js';
import { parseBrokerageCsv } from '../../../core/broker/csvFallbackAdapter.js';
import { grandfatherFirstConnectReconcile } from '../../../core/broker/firstConnectReconcile.js';
import { SEEDED_BROKER_VERSION } from '../../../core/storage/localStore.js';
import { preserveCostBasis } from '../../../core/storage/costBasis.js';
import { persistSnapshotToTradeStore, saveCurrentState } from '../storePersistence.js';
import { initialSaved } from '../initialState.js';
import type { ByoeStoreState } from '../types.js';

export type BrokersSlice = Pick<ByoeStoreState, 'brokerAccounts' | 'seededBrokerVersion' | 'activeBrokerId' | 'activeSleeveId' | 'snapshots' | 'getActiveSnapshot' | 'getActiveBrokerSnapshot' | 'setActiveBroker' | 'setActiveSleeveId' | 'importCsvSnapshot'>;

export const createBrokersSlice: StateCreator<ByoeStoreState, [], [], BrokersSlice> = (set, get) => ({
  brokerAccounts: initialSaved.brokerAccounts.map((server) => grandfatherFirstConnectReconcile(server)),

    seededBrokerVersion: initialSaved.seededBrokerVersion ?? SEEDED_BROKER_VERSION,

  activeBrokerId:
    initialSaved.activeBrokerId &&
    initialSaved.brokerAccounts.some((server) => server.id === initialSaved.activeBrokerId)
      ? initialSaved.activeBrokerId
      : initialSaved.brokerAccounts[0]?.id || '',

  activeSleeveId: null,

  snapshots: initialSaved.snapshots,

  getActiveSnapshot: () => {
    const { snapshots, activeBrokerId } = get();
    return snapshots[activeBrokerId] || Object.values(snapshots)[0];
  },

  getActiveBrokerSnapshot: () => {
    const { snapshots, activeBrokerId } = get();
    return snapshots[activeBrokerId];
  },

  setActiveBroker: (id) => {
    const account = get().brokerAccounts.find((b) => b.id === id);
    if (account && isDataSourceConnection(account)) {
      throw new Error(`${account.name} is a read-only data source and cannot be the active broker.`);
    }
    set({ activeBrokerId: id, activeSleeveId: null });
    saveCurrentState(get());
  },

  setActiveSleeveId: (sleeveId) => {
    if (sleeveId !== null && !get().sleeves.some((s) => s.id === sleeveId)) return;
    set({ activeSleeveId: sleeveId });
  },

  // ---- MCP registry ----

  importCsvSnapshot: (csvText, brokerName = 'Imported Account') => { if (isDemoMode()) return; // Demo mode keeps the sample portfolio; CSV imports are disabled.
    const parsed = parseBrokerageCsv(csvText, brokerName);
    const newBrokerId = `csv-broker-${Date.now()}`;
    const newConfig: BrokerConnectionConfig = {
      id: newBrokerId,
      name: `${parsed.brokerName} (CSV Import)`,
      type: 'csv-fallback',
      supportsFractional: false,
      isActive: true,
      lastConnected: new Date().toISOString(),
    };

    // Keep per-share cost basis already known for this brokerage (from an
    // earlier import of the same broker) when the new CSV reports none.
    const previousForBroker = Object.values(get().snapshots).find(
      (existing) => existing.brokerName === parsed.brokerName,
    );
    const snapshot = preserveCostBasis(previousForBroker, parsed);
    set((state) => ({
      brokerAccounts: [newConfig, ...state.brokerAccounts],
      activeBrokerId: newBrokerId,
      snapshots: {
        ...state.snapshots,
        [newBrokerId]: snapshot,
      },
      activeTab: 'rebalance',
    }));
    void persistSnapshotToTradeStore(newBrokerId, snapshot);
    saveCurrentState(get());
    get().showToast('Brokerage CSV Imported', `Loaded ${parsed.positions.length} positions and $${parsed.totalCash.toLocaleString()} cash from ${parsed.brokerName}.`);
  },
});
