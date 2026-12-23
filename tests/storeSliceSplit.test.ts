/**
 * Slice-split pins (A1): the composed useByoeStore must expose exactly the
 * same state keys as the pre-split single-file store, and a cross-slice
 * action sequence must persist the same AppStateData shape under the same
 * localStorage key.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RecentPurchase } from '../src/core/rebalancing/washSale.js';

const STORAGE_KEY = 'uptier_byoe_state_v2'; // M1: state moved to the v2 key (encrypted when a keychain is available; plaintext fallback in tests, which have no vault bridge)
const PURCHASE: RecentPurchase = { symbol: 'AAPL', quantity: 10, date: '2026-11-20', price: 200 };

const EXPECTED_STATE_KEYS = [
  'activeBrokerId',
  'activeRecipeId',
  'activeSleeveId',
  'activeTab',
  'addAnalysisReport',
  'addHoldingToActiveRecipe',
  'addMcpServer',
  'addSleeve',
  'addWashSalePurchase',
  'aiAnalysisSettings',
  'analysisReports',
  'applyReconciliation',
  'assumedMarginalTaxRatePercent',
  'autoReconcileError',
  'autoReconcileReport',
  'autoReconnectPreviouslyConnectedServers',
  'backtestFetchNote',
  'backtestResult',
  'backtestSourceLines',
  'brokerAccounts',
  'cancelOrder',
  // Cash alerts (#3): deploy/dismiss/get cash alerts.
  'cashAlerts',
  'cashFlowCashToDeploy',
  // M1 additions (persistence slice): bootstrap hydration + corruption gate.
  'coreStateError',
  'coreStateHydrated',
  'coreStateStorageMode',
  'checkMidpointForTrades',
  'clearReconciliationHistory',
  'clearWashSalePurchases',
  'confirmTradingForServer',
  'connectMcpServer',
  'createNewRecipe',
  'deleteAnalysisReport',
  'deleteRecipe',
  'deployCashAlert',
  'disconnectMcpServer',
  'dismissAutoReconcile',
  'dismissCashAlert',
  'dismissDriftAlert',
  'driftAlert',
  'driftSchedulerEnabled',
  'driftSchedulerFrequency',
  'driftThresholdPercent',
  'equalizeActiveRecipe',
  'executeMcpOrderBatch',
  'exportBackupJson',
  'exportOrdersAndPlansCsvs',
  'exportOrdersFillsCsv',
  'exportRebalancePlansCsv',
  'getActiveBrokerSnapshot',
  'getActiveRecipe',
  'getActiveSnapshot',
  'getCalculatedPlan',
  'getCashAlerts',
  'getSleevePlans',
  'hydrateCoreState',
  'importCsvSnapshot',
  // Recipe sharing (#7): import a shared recipe file as a new recipe.
  'importRecipe',
  'lastDriftCheck',
  'lotSelectionMethod',
  'markAutoReconcileApplied',
  'markTradeComplete',
  'marketHoursOnly',
  'mcpConnectionErrors',
  'mcpConnectionStatus',
  'normalizeActiveRecipe',
  'orderPolling',
  'orderSync',
  'orders',
  'rebalanceMode',
  'recipes',
  'reconciliationHistory',
  'refreshMcpSnapshot',
  'refreshStorageInfo',
  'resetCorruptCoreState',
  'refreshTargetQuotes',
  'removeHoldingFromActiveRecipe',
  'removeMcpServer',
  'removeSleeve',
  'restoreBackupJson',
  'runDriftCheck',
  'seededBrokerVersion',
  'setActiveBroker',
  'setActiveRecipe',
  'setActiveSleeveId',
  'setActiveTab',
  'setAiAnalysisSettings',
  'setAssumedMarginalTaxRatePercent',
  'setBacktestFetchNote',
  'setBacktestResult',
  'setBacktestSourceLines',
  'setCashFlowCashToDeploy',
  'setDefaultDriftThreshold',
  'setLotSelectionMethod',
  'setMcpConnectionStatus',
  'setMcpServerDryRun',
  'setMcpServerReconnectOnLaunch',
  'setRebalanceMode',
  'setSleeveDriftThreshold',
  // Specific lots (#4): session-only picks + setters (never persisted).
  'setSpecificLotIds',
  'setSpecificLotIdsForSymbol',
  // Theme additions (two-theme pass): the persisted colour theme + setter.
  'setTheme',
  // TickerInside data source: runtime-only startup-connection status.
  'setTickerInsideStatus',
  'showToast',
  'sleeves',
  'snapshots',
  // Specific lots (#4): session-only picks (see setSpecificLotIds above).
  'specificLotIds',
  // CLN-1 additions (second review): drift-scheduler lifecycle actions.
  'startDriftScheduler',
  'startOrderPolling',
  'stopDriftScheduler',
  'stopOrderPolling',
  'storageInfo',
  'syncOpenOrders',
  'targetPriceLookup',
  'targetQuoteError',
  'targetQuoteSource',
  'targetQuotesLoading',
  // Tax-loss harvesting (#1): scan settings, proposals, and the accepted/dismissed records.
  'dismissTlhProposal',
  'getTlhEstimate',
  'recordTlhHarvest',
  'runTlhScan',
  'setTlhEnabled',
  'setTlhMinDeclinePercent',
  'setTlhMinLossDollars',
  // Tax lots (#4): realised-gain records + lot-selection settings.
  'taxRealizedGains',
  'testMcpServer',
  'theme',
  'tickerInsideStatus',
  'tlhAcceptedHarvests',
  'tlhDismissedProposals',
  'tlhEnabled',
  'tlhLastScanAt',
  'tlhLastScanSkipped',
  'tlhMinDeclinePercent',
  'tlhMinLossDollars',
  'tlhProposals',
  'toggleHoldingExclusion',
  'tradeStoreBackend',
  'trayEnabled',
  'updateActiveRecipe',
  'updateCashBuffer',
  'updateDriftThreshold',
  'updateMcpServer',
  'updateSettings',
  'updateSleeve',
  'washSaleRecentPurchases',
];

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
  return backing;
}

describe('store slice split: public API and persistence are unchanged', () => {
  let backing: Map<string, string>;
  beforeEach(() => { backing = installStorageStub(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('exposes exactly the pre-split state keys (fields + actions)', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const keys = Object.keys(useByoeStore.getState()).sort();
    expect(keys).toEqual([...EXPECTED_STATE_KEYS].sort());
  });

  it('persists the identical AppStateData shape after a cross-slice action sequence', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const store = useByoeStore.getState();
    store.createNewRecipe('Split Test', [{ symbol: 'VTI', weight: 100 }]);
    store.setRebalanceMode('full');
    store.addWashSalePurchase(PURCHASE);
    store.updateSettings({ trayEnabled: true });
    store.setDefaultDriftThreshold(7);
    store.setTheme('light');

    const raw = backing.get(STORAGE_KEY);
    expect(raw).toBeTruthy();
    const saved = JSON.parse(raw as string);
    expect(Object.keys(saved).sort()).toEqual([
      'activeBrokerId', 'activeRecipeId', 'analysisReports', 'auditLogs',
      'brokerAccounts',
      'firstConnectReconcileReport', 'lastDriftCheck', 'recipes',
      'reconciliationHistory', 'seededBrokerVersion', 'settings', 'sleeves',
      'snapshots', 'taxRealizedGains', 'tlhAcceptedHarvests',
      'tlhDismissedProposals', 'tlhLastScanAt', 'tlhProposals',
      'washSaleRecentPurchases',
    ]);
    expect(saved.recipes[0].name).toBe('Split Test');
    expect(saved.settings.defaultMode).toBe('full');
    expect(saved.settings.trayEnabled).toBe(true);
    expect(saved.settings.defaultDriftThresholdPercent).toBe(7);
    // Two-theme pass: settings.theme is the one additive settings key.
    expect(saved.settings.theme).toBe('light');
    // Tax lots (#4): lot method + assumed rate persist with the settings.
    expect(saved.settings.lotSelectionMethod).toBe('fifo');
    expect(saved.settings.assumedMarginalTaxRatePercent).toBe(22);
    // Tax-loss harvesting (#1): TLH settings + records persist (defaults off/empty).
    expect(saved.settings.tlhEnabled).toBe(false);
    expect(saved.settings.tlhMinLossDollars).toBe(100);
    expect(saved.settings.tlhMinDeclinePercent).toBe(5);
    expect(saved.tlhProposals).toEqual([]);
    expect(saved.tlhLastScanAt).toBeNull();
    expect(saved.tlhAcceptedHarvests).toEqual([]);
    expect(saved.tlhDismissedProposals).toEqual([]);
    expect(saved.taxRealizedGains).toEqual([]);
    expect(saved.washSaleRecentPurchases).toEqual([PURCHASE]);
  });
});
