/**
 * Persistence for the store: the trade-store sync (orders and snapshots,
 * SQLite in Electron, localStorage in the web preview) and the
 * localStorage snapshot of the store itself (buildAppStateData /
 * saveCurrentState). Extracted from useByoeStore.ts so the store file
 * stays focused on state and actions; nothing here reads the store.
 */

import { getTradeStore } from '../../core/storage/tradeStore.js';
import { LocalStoreManager } from '../../core/storage/localStore.js';
import type { AppStateData } from '../../core/storage/localStore.js';
import { migrateSnapshotsLots } from '../../core/rebalancing/taxLots.js';
import { grandfatherFirstConnectReconcile } from '../../core/broker/firstConnectReconcile.js';
import { migrateSleevesBrokerIds } from '../../core/rebalancing/sleeves.js';
import { DEFAULT_DRIFT_THRESHOLD_PP, isValidDriftThresholdPp } from '../../core/rebalancing/drift.js';
import {
  DEFAULT_TLH_MIN_DECLINE_PERCENT,
  DEFAULT_TLH_MIN_LOSS_DOLLARS,
} from '../../core/rebalancing/taxLossHarvest.js';
import { SEEDED_BROKER_VERSION } from '../../core/storage/localStore.js';
import type { AccountSnapshot } from '../../core/types/portfolio.js';
import type { PlacedOrder } from '../../core/types/orders.js';
import type { ByoeStoreState } from './useByoeStore.js';

/**
 * Persist orders to the trade store (SQLite in Electron, localStorage in the
 * web preview). Failures are logged, never thrown: the trade log must not
 * break order placement or snapshot refreshes.
 */
export async function persistOrdersToTradeStore(orders: PlacedOrder[]): Promise<void> {
  try {
    const store = getTradeStore();
    if (store.saveOrders) await store.saveOrders(orders); else for (const order of orders) await store.saveOrder(order);
  } catch (error) {
    console.error('[byoe] Could not persist orders to the trade store.', error);
  }
}

export async function persistSnapshotToTradeStore(brokerServerId: string, snapshot: AccountSnapshot): Promise<void> {
  try {
    const store = getTradeStore();
    const costBasis: Record<string, number> = {};
    for (const position of snapshot.positions) {
      if (position.costBasis !== undefined && position.costBasis !== null) {
        costBasis[position.symbol] = position.costBasis;
      }
    }
    // One transaction and one persist when the store supports the batch op
    // (all three stores do); stores without it keep the per-position writes.
    if (store.saveSnapshotWithCostBasis) {
      await store.saveSnapshotWithCostBasis(brokerServerId, snapshot, costBasis);
      return;
    }
    await store.saveSnapshot(brokerServerId, snapshot);
    for (const [symbol, basis] of Object.entries(costBasis)) {
      await store.setCostBasis(symbol, basis);
    }
  } catch (error) {
    console.error('[byoe] Could not persist the snapshot to the trade store.', error);
  }
}

/** Load the persisted order log into the store on startup. */
export async function hydrateOrdersFromTradeStore(): Promise<PlacedOrder[]> {
  try {
    return await getTradeStore().listOrders();
  } catch (error) {
    console.error('[byoe] Could not load orders from the trade store.', error);
    return [];
  }
}

export function buildAppStateData(state: ByoeStoreState): AppStateData {
  return {
    recipes: state.recipes,
    activeRecipeId: state.activeRecipeId,
    activeBrokerId: state.activeBrokerId,
    brokerAccounts: state.brokerAccounts,
      seededBrokerVersion: state.seededBrokerVersion,
    snapshots: state.snapshots,
    sleeves: state.sleeves,
  washSaleRecentPurchases: state.washSaleRecentPurchases,
  reconciliationHistory: state.reconciliationHistory,
  taxRealizedGains: state.taxRealizedGains,
  tlhProposals: state.tlhProposals,
  tlhLastScanAt: state.tlhLastScanAt,
  tlhAcceptedHarvests: state.tlhAcceptedHarvests,
  tlhDismissedProposals: state.tlhDismissedProposals,
  analysisReports: state.analysisReports,
  firstConnectReconcileReport: state.autoReconcileReport,
  lastDriftCheck: state.lastDriftCheck,
    auditLogs: [],
    settings: {
      driftSchedulerEnabled: state.driftSchedulerEnabled,
      driftSchedulerFrequency: state.driftSchedulerFrequency,
      marketHoursOnly: state.marketHoursOnly,
    trayEnabled: state.trayEnabled,
      defaultMode: state.rebalanceMode,
      defaultDriftThresholdPercent: state.driftThresholdPercent,
      supportsFractional: false,
      theme: state.theme,
      lotSelectionMethod: state.lotSelectionMethod,
      assumedMarginalTaxRatePercent: state.assumedMarginalTaxRatePercent,
      tlhEnabled: state.tlhEnabled,
      tlhMinLossDollars: state.tlhMinLossDollars,
      tlhMinDeclinePercent: state.tlhMinDeclinePercent,
      aiAnalysis: state.aiAnalysisSettings,
    },
  };
}

export function saveCurrentState(state: ByoeStoreState) {
  LocalStoreManager.saveState(buildAppStateData(state));
}

/**
 * Map a loaded AppStateData onto the store fields the slices hydrate
 * from `initialSaved` at module scope. This MUST mirror the slices'
 * initial-value derivations exactly (brokersSlice's grandfathering and
 * active-broker fallback, rebalanceSlice's sleeve broker migration,
 * settingsSlice's drift-threshold validation): the async bootstrap
 * (persistenceSlice.hydrateCoreState) applies this patch over the
 * default starting state in encrypted mode, where the module-scope
 * sync load could not read the saved state.
 */
export function appStateDataToStorePatch(data: AppStateData): Partial<ByoeStoreState> {
  const brokerAccounts = data.brokerAccounts.map((server) => grandfatherFirstConnectReconcile(server));
  return {
    recipes: data.recipes,
    activeRecipeId: data.activeRecipeId || data.recipes[0]?.id || '',
    brokerAccounts,
    seededBrokerVersion: data.seededBrokerVersion ?? SEEDED_BROKER_VERSION,
    activeBrokerId:
      data.activeBrokerId && data.brokerAccounts.some((server) => server.id === data.activeBrokerId)
        ? data.activeBrokerId
        : data.brokerAccounts[0]?.id || '',
    snapshots: migrateSnapshotsLots(data.snapshots),
    autoReconcileReport: data.firstConnectReconcileReport ?? null,
    washSaleRecentPurchases: data.washSaleRecentPurchases ?? [],
    reconciliationHistory: data.reconciliationHistory ?? [],
    // Lot migration (see localStore.normalizeState): the async hydrate
    // path applies it here too, so snapshots loaded from the encrypted
    // blob get synthesised lots even if the sync load never saw them.
    taxRealizedGains: data.taxRealizedGains ?? [],
    tlhProposals: data.tlhProposals ?? [],
    tlhLastScanAt: data.tlhLastScanAt ?? null,
    tlhAcceptedHarvests: data.tlhAcceptedHarvests ?? [],
    tlhDismissedProposals: data.tlhDismissedProposals ?? [],
    analysisReports: data.analysisReports ?? [],
    ...(data.settings.aiAnalysis ? { aiAnalysisSettings: data.settings.aiAnalysis } : {}),
    sleeves: migrateSleevesBrokerIds(
      data.sleeves ?? [],
      data.brokerAccounts.find((b) => b.type === 'mcp')?.id ?? data.brokerAccounts[0]?.id ?? '',
    ),
    rebalanceMode: data.settings.defaultMode,
    driftThresholdPercent: isValidDriftThresholdPp(data.settings.defaultDriftThresholdPercent)
      ? (data.settings.defaultDriftThresholdPercent as number)
      : DEFAULT_DRIFT_THRESHOLD_PP,
    driftSchedulerEnabled: data.settings.driftSchedulerEnabled ?? true,
    driftSchedulerFrequency: data.settings.driftSchedulerFrequency ?? 'daily',
    marketHoursOnly: data.settings.marketHoursOnly ?? true,
    trayEnabled: data.settings.trayEnabled ?? false,
    lotSelectionMethod: data.settings.lotSelectionMethod ?? 'fifo',
    assumedMarginalTaxRatePercent: data.settings.assumedMarginalTaxRatePercent ?? 22,
    tlhEnabled: data.settings.tlhEnabled ?? false,
    tlhMinLossDollars: data.settings.tlhMinLossDollars ?? DEFAULT_TLH_MIN_LOSS_DOLLARS,
    tlhMinDeclinePercent: data.settings.tlhMinDeclinePercent ?? DEFAULT_TLH_MIN_DECLINE_PERCENT,
    // Theme: only a stored 'light'/'dark' overrides the boot value (the
    // boot-cache theme the slice initialised from); older saves have no
    // theme key and keep it.
    ...(data.settings.theme === 'light' || data.settings.theme === 'dark'
      ? { theme: data.settings.theme }
      : {}),
    lastDriftCheck: data.lastDriftCheck ?? null,
  };
}
