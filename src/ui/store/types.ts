/**
 * The store's public shape: every state field and action exposed by
 * useByoeStore, plus the AssignedSleevePlan result type. The slices under
 * ./slices/ each implement a Pick<> of this interface, and the composition
 * root in ../useByoeStore.ts reassembles them — this interface is the
 * contract that keeps the public API unchanged.
 */
import { Recipe, AssetWeight, DirectIndexConfig, EtfBlendConfig } from '../../core/types/recipe.js';
import { AccountSnapshot } from '../../core/types/portfolio.js';
import { BrokerConnectionConfig, MCPOrderResult } from '../../core/types/broker.js';
import { McpConnectionStatus } from '../../core/types/broker.js';
import { PlannedTrade, RebalanceMode, RebalancePlan, type LotSelectionMethod, type RealizedGainRecord } from '../../core/types/rebalance.js';
import type { BacktestResult } from '../../core/backtest/backtester.js';
import { type DriftCheckRecord } from '../../core/rebalancing/drift.js';
import type { RecentPurchase } from '../../core/rebalancing/washSale.js';
import type { Sleeve, SleeveInput } from '../../core/types/sleeve.js';
import { type SleevePlan } from '../../core/rebalancing/sleeves.js';
import { type FirstConnectReconcileError, type FirstConnectReconcileReport } from '../../core/broker/firstConnectReconcile.js';
import { type BackupTables, type BackupSummary } from '../../core/storage/backup.js';
import { type StorageInfo, type TradeStoreBackend } from '../../core/storage/tradeStore.js';
import { type MidpointCheckResult } from '../../core/orders/midpoint.js';
import type { CoreStateStorageMode } from '../../core/storage/localStore.js';
import type { OpenOrdersSyncResult, OrderSyncState, PlacedOrder } from '../../core/types/orders.js';
import type { ReconciliationRecord, ReconciliationReport } from '../../core/types/reconcile.js';
import type { AcceptedHarvestRecord, DismissedHarvestRecord, SkippedHarvestCandidate, TaxLossHarvestProposal, TaxLossHarvestScanResult } from '../../core/rebalancing/taxLossHarvest.js';

/**
 * A sleeve plan routed to the broker it will trade on.
 *
 * `getSleevePlans` returns one entry per sleeve. A sleeve whose assigned
 * broker has no snapshot (not connected / never synced) is `blocked`
 * instead of silently being planned against another broker's holdings.
 * Ready entries carry the broker that produced the plan, so order
 * placement can send the trades to that broker only.
 */
export type AssignedSleevePlan =
  | { status: 'ready'; sleeve: Sleeve; plan: SleevePlan; brokerId: string; brokerName: string }
  | { status: 'blocked'; sleeve: Sleeve; brokerId: string; brokerName: string; reason: string };

export interface ByoeStoreState {
  // Navigation
  activeTab: 'dashboard' | 'recipes' | 'brokers' | 'rebalance' | 'orders' | 'reconcile' | 'backtest' | 'analytics' | 'stock-analysis' | 'tax' | 'tax-harvest' | 'settings' | 'data-exports' | 'ai-settings';
  setActiveTab: (tab: ByoeStoreState['activeTab']) => void;

  // Recipes
  recipes: Recipe[];
  activeRecipeId: string;
  getActiveRecipe: () => Recipe;
  setActiveRecipe: (id: string) => void;
  updateActiveRecipe: (updater: (recipe: Recipe) => Recipe) => void;
  normalizeActiveRecipe: () => void;
  equalizeActiveRecipe: () => void;
  addHoldingToActiveRecipe: (symbol: string, weight?: number) => void;
  removeHoldingFromActiveRecipe: (symbol: string) => void;
  toggleHoldingExclusion: (symbol: string) => void;
  updateCashBuffer: (reservePercent: number) => void;
  updateDriftThreshold: (thresholdPercent: number) => void;
  createNewRecipe: (name: string, targetWeights: AssetWeight[], excluded?: string[], templateId?: string, mirror?: EtfBlendConfig, directIndex?: DirectIndexConfig) => string;
  deleteRecipe: (id: string) => void;

  // Broker Accounts & Snapshots
  brokerAccounts: BrokerConnectionConfig[];
    seededBrokerVersion: number;
  activeBrokerId: string;
  snapshots: Record<string, AccountSnapshot>;
  getActiveSnapshot: () => AccountSnapshot | undefined;
  /**
   * The active broker snapshot only, with no fallback to
    * another broker snapshot. Undefined when the active broker
     * has no snapshot yet.
      */
  getActiveBrokerSnapshot: () => AccountSnapshot | undefined;
  setActiveBroker: (id: string) => void;   /**    * Id of the sleeve the top bar scopes the Rebalance view to, or null for    * the default sleeve: the whole account at 100%.    */   activeSleeveId: string | null;   setActiveSleeveId: (sleeveId: string | null) => void;
  importCsvSnapshot: (csvText: string, brokerName?: string) => void;

  // MCP registry: live connection status is runtime-only, but connection
  // health (last sync, last error, snapshot account) is persisted on the
  // BrokerConnectionConfig record itself, so it survives reloads.
  mcpConnectionStatus: Record<string, McpConnectionStatus>;
  mcpConnectionErrors: Record<string, string | null>;
  /**
   * TickerInside built-in data source: runtime-only connection status
   * for the automatic startup connection (never persisted, never a
   * broker entry). Shown in Settings › Data sources.
   */
  tickerInsideStatus: {
    state: 'off' | 'connecting' | 'connected' | 'error';
    lastError: string | null;
    lastConnectedAt: string | null;
  };
  setTickerInsideStatus: (status: ByoeStoreState['tickerInsideStatus']) => void;
  addMcpServer: (
    input: Partial<BrokerConnectionConfig>,
    env?: Record<string, string>,
  ) => Promise<{ ok: boolean; errors?: string[]; id?: string }>;
  updateMcpServer: (
    id: string,
    patch: Partial<BrokerConnectionConfig>,
    env?: Record<string, string>,
  ) => Promise<{ ok: boolean; errors?: string[] }>;
  setMcpServerDryRun: (id: string, dryRun: boolean) => Promise<{ ok: boolean; errors?: string[] }>;
  confirmTradingForServer: (id: string) => Promise<{ ok: boolean; errors?: string[] }>;
  executeMcpOrderBatch: (
    id: string,
    trades: PlannedTrade[],
  ) => Promise<{
    ok: boolean;
    needsConfirmation?: boolean;
    dryRun?: boolean;
    results: MCPOrderResult[];
    message?: string;
  }>;
  removeMcpServer: (id: string) => Promise<void>;
  setMcpConnectionStatus: (id: string, status: McpConnectionStatus, error?: string | null) => void;
  connectMcpServer: (id: string, options?: { allowInteractiveAuth?: boolean }) => Promise<boolean>;
  disconnectMcpServer: (id: string) => Promise<void>;
  setMcpServerReconnectOnLaunch: (id: string, enabled: boolean) => void;
  /**
   * Reconnect, in the background, every MCP server that was connected when
   * the app last ran (see shouldAutoReconnect). Sequential, one per-server
   * timeout, never interactive OAuth; a failure leaves that server in
   * Error and never blocks startup or the other servers.
   */
  autoReconnectPreviouslyConnectedServers: (options?: { timeoutMs?: number }) => Promise<void>;
  testMcpServer: (id: string) => Promise<boolean>;

  // Backtest: the latest run and its price-source provenance. Runtime-only
  // (like mcpConnectionStatus): held in the store so the result survives
  // a tab switch, but never persisted to disk.
  backtestResult: BacktestResult | null;
  backtestSourceLines: string[];
  backtestFetchNote: string | null;
  setBacktestResult: (result: BacktestResult | null) => void;
  setBacktestSourceLines: (lines: string[]) => void;
  setBacktestFetchNote: (note: string | null) => void;
  // Prices for recipe targets the account does not hold yet, fetched from
  // the broker's own quote tool so an empty portfolio can propose buys
  // from cash. Runtime-only (like backtestResult) held in the store so
  // the plan survives a tab switch, but never persisted to disk.
  targetPriceLookup: Record<string, number>;
  targetQuotesLoading: boolean;
    targetQuoteError: string | null;
    targetQuoteSource: Record<string, string>;
  /**
   * Fetch live prices for the active recipe's targets the account does not
   * hold yet, from the connected MCP servers. A target with no
   * quote stays unpriced (never invented); a failed re-fetch leaves a
   * previously fetched price in place. When every target fails, targetQuoteError is set. No-op when there is no recipe or
   * snapshot, or the broker is not a connected MCP broker.
   */
  refreshTargetQuotes: (serverId?: string) => Promise<void>;
  refreshMcpSnapshot: (id: string) => Promise<boolean>;
  /** First-connect auto-reconcile report waiting for review (null when none). */
  autoReconcileReport: FirstConnectReconcileReport | null;
  /** First-connect auto-reconcile failure for a server (null when none). */
  autoReconcileError: FirstConnectReconcileError | null;
  dismissAutoReconcile: (serverId?: string) => void;
  markAutoReconcileApplied: (serverId: string) => void;

  // Orders (limit-order lifecycle, persisted in the trade store)
  orders: PlacedOrder[];
  orderSync: Record<string, OrderSyncState>;
  /** Background order-status polling (feature #5). */
  orderPolling: { active: boolean; intervalMs: number; lastPolledAt: string | null };
  tradeStoreBackend: TradeStoreBackend;
  storageInfo: StorageInfo | null;
  syncOpenOrders: (id: string, options?: { connectIfNeeded?: boolean }) => Promise<OpenOrdersSyncResult | null>;
  /** Start polling open orders in the background (feature #5). */
  startOrderPolling: () => void;
  /** Stop polling open orders in the background (feature #5). */
  stopOrderPolling: () => void;
  refreshStorageInfo: () => Promise<void>;
  exportBackupJson: () => Promise<string>;
  /** Export the orders/fills audit log as CSV (feature #4). */
  exportOrdersFillsCsv: (tables?: BackupTables) => Promise<string>;
  /** Export the rebalance-plan audit log as CSV (feature #4). */
  exportRebalancePlansCsv: (tables?: BackupTables) => Promise<string>;
  /** Export both audit CSVs from a single exportBackup() read. */
  exportOrdersAndPlansCsvs: () => Promise<{ ordersFillsCsv: string; rebalancePlansCsv: string }>;
  restoreBackupJson: (text: string) => Promise<BackupSummary>;
  cancelOrder: (orderId: string) => Promise<{ ok: boolean; message?: string }>;
  /** Check each trade's limit price against the broker's current bid/ask quote. */
  checkMidpointForTrades: (serverId: string, trades: PlannedTrade[]) => Promise<MidpointCheckResult[]>;


  // Rebalance Engine
  rebalanceMode: RebalanceMode;
  setRebalanceMode: (mode: RebalanceMode) => void; cashFlowCashToDeploy: number | null; setCashFlowCashToDeploy: (amount: number | null) => void;
  /**
   * Specific-lot picks for the per-trade lot picker (competitive review
   * #4): ordered lot ids, in pick order, across all sells. Lot ids embed
   * the symbol, so one global list works across sells. Session-only —
   * like cashFlowCashToDeploy, never written to AppStateData: a pick is
   * only meaningful against the snapshot it was made from, and the plan
   * getters ignore ids that no longer exist in the active snapshot.
   */
  specificLotIds: string[];
  setSpecificLotIds: (ids: string[]) => void;
  /** Replace just this symbol's entries in specificLotIds, keeping the rest. */
  setSpecificLotIdsForSymbol: (symbol: string, ids: string[]) => void;
  washSaleRecentPurchases: RecentPurchase[];
  sleeves: Sleeve[];
  addSleeve: (input: SleeveInput) => Sleeve;
  updateSleeve: (id: string, updates: Partial<SleeveInput>) => void;
  removeSleeve: (id: string) => void;
  getSleevePlans: (accountId?: string) => AssignedSleevePlan[];
  addWashSalePurchase: (purchase: RecentPurchase) => void;
  clearWashSalePurchases: () => void;
  reconciliationHistory: ReconciliationRecord[];
  applyReconciliation: (report: ReconciliationReport, sourceName: string) => void;
  clearReconciliationHistory: () => void;
  /** Realised gains/losses recorded when reconciles applied sells (Tax report source). */
  taxRealizedGains: RealizedGainRecord[];
  getCalculatedPlan: () => RebalancePlan | null;
  markTradeComplete: (tradeId: string) => void;

  // System & Notifications
  driftAlert: string | null;
  dismissDriftAlert: () => void;
  /**
   * Global default drift threshold for the rebalance gate, in percentage
   * points (see src/core/rebalancing/drift.ts). A sleeve's own drift band
   * overrides it. Default 5.
   */
  driftThresholdPercent: number;
  driftSchedulerEnabled: boolean;
  driftSchedulerFrequency: 'daily' | 'weekly' | 'hourly';
  marketHoursOnly: boolean;
  trayEnabled: boolean;
  /**
   * UI colour theme: 'dark' (default, the app's original look) or 'light'.
   * Persisted as AppStateData settings.theme via setTheme, which also
   * applies it to the document root (see ui/components/theme.ts).
   */
  theme: 'light' | 'dark';
  setTheme: (theme: 'light' | 'dark') => void;
  /**
   * Which tax lots a sale consumes: 'fifo' (default, oldest first),
   * 'highest-cost' (most expensive first), or 'specific' (named lots;
   * picked per trade in the Rebalance view, stored session-only as
   * specificLotIds). Drives the rebalancer, the wash-sale guard and reconcile.
   */
  lotSelectionMethod: LotSelectionMethod;
  setLotSelectionMethod: (method: LotSelectionMethod) => void;
  /**
   * Assumed marginal tax rate (percent) for the Tax report's
   * estimated-tax-saved figure. A user-editable assumption, not a tax
   * calculation. Default 22.
   */
  assumedMarginalTaxRatePercent: number;
  setAssumedMarginalTaxRatePercent: (ratePercent: number) => void;
  /** Last drift check persisted by runDriftCheck (as-of date + prices used). */
  lastDriftCheck: DriftCheckRecord | null;
  setDefaultDriftThreshold: (thresholdPercent: number) => void;
  updateSettings: (patch: { driftSchedulerEnabled?: boolean; driftSchedulerFrequency?: 'daily' | 'weekly' | 'hourly'; marketHoursOnly?: boolean; trayEnabled?: boolean }) => void;
  /** Set a sleeve's own threshold (pp); null clears it back to the global default. */
  setSleeveDriftThreshold: (sleeveId: string, thresholdPercent: number | null) => void;
  /**
   * Run a drift check against the active broker snapshot, persist it as
   * lastDriftCheck, and return the record. Returns null when the active broker has no
   * snapshot yet (nothing to check drift against); a stored check from another broker is cleared.
   */
  runDriftCheck: () => DriftCheckRecord | null;
  showToast: (title: string, body: string) => void;
  /**
   * Background drift scheduler lifecycle (driftSchedulerRuntime.ts):
   * App.tsx starts it after core-state hydration and stops it on
   * unmount; updateSettings re-syncs it on every scheduler-settings
   * change so the Settings toggles are live.
   */
  startDriftScheduler: () => void;
  stopDriftScheduler: () => void;

  // Tax-loss harvesting (competitive review #1): a scheduled scan for
  // positions sitting on a loss, proposing a sell + substitute buy for
  // explicit user approval. Scan only — nothing here trades; an approved
  // proposal is dispatched through the existing executeMcpOrderBatch
  // path from the Tax-Loss Harvest view.
  /**
   * Scheduled harvesting is off by default. The view shows the
   * estimated benefit of the current holdings before the user enables
   * it (getTlhEstimate), so the toggle is an informed choice.
   */
  tlhEnabled: boolean;
  /** Minimum harvestable loss (dollars) for a proposal. Default 100. */
  tlhMinLossDollars: number;
  /** Minimum decline (percent of cost basis) for a proposal. Default 5. */
  tlhMinDeclinePercent: number;
  setTlhEnabled: (enabled: boolean) => void;
  /** AI stock analysis: provider/model choice (key lives in the vault). */
  aiAnalysisSettings: import('../../core/analysis/types.js').AiAnalysisSettings;
  setAiAnalysisSettings: (settings: import('../../core/analysis/types.js').AiAnalysisSettings) => void;
  /** Saved AI analysis reports, newest last, capped at 50. */
  analysisReports: import('../../core/analysis/types.js').AnalysisReport[];
  addAnalysisReport: (report: import('../../core/analysis/types.js').AnalysisReport) => void;
  deleteAnalysisReport: (id: string) => void;
  setTlhMinLossDollars: (dollars: number) => void;
  setTlhMinDeclinePercent: (percent: number) => void;
  /** Proposals from the last scan, awaiting approval or dismissal. */
  tlhProposals: TaxLossHarvestProposal[];
  /** When the last scan ran (null when no scan has run yet). */
  tlhLastScanAt: string | null;
  /** Losers the last scan skipped, with why (e.g. IRA, wash-sale-blocked). */
  tlhLastScanSkipped: SkippedHarvestCandidate[];
  /** Harvests the user approved and dispatched (symbol + date): the 31-day re-harvest guard. */
  tlhAcceptedHarvests: AcceptedHarvestRecord[];
  /** Proposals the user dismissed (symbol + date + loss): the re-proposal guard. */
  tlhDismissedProposals: DismissedHarvestRecord[];
  /**
   * Run the harvest scan over the current snapshots and store the
   * proposals (replacing the previous scan's). Returns null in demo
   * mode (scans never run there) or with no snapshots. With
   * notify, a toast reports new proposals — the scheduled-scan path.
   */
  runTlhScan: (options?: { notify?: boolean }) => TaxLossHarvestScanResult | null;
  /**
   * Dry-run scan over the current snapshots: what enabling the scan
   * would find right now, without storing proposals or notifying.
   * Powers the estimated-benefit line shown before the user enables it.
   */
  getTlhEstimate: () => { candidateCount: number; totalHarvestableLoss: number; estimatedTaxSaved: number };
  /**
   * Record an approved proposal after dispatch: it leaves the proposal
   * list, and a real (non-dry-run) dispatch adds it to the accepted
   * harvests so the same symbol is not re-harvested within 31 days.
   * A dry-run dispatch records nothing — nothing actually happened.
   */
  recordTlhHarvest: (proposal: TaxLossHarvestProposal, options: { dryRun: boolean }) => void;
  /** Dismiss a proposal: it leaves the list and is not re-proposed for 31 days unless its loss grows materially. */
  dismissTlhProposal: (proposalId: string) => void;

  // Core-state persistence (M1): the encrypted-at-rest bootstrap.
  /**
   * False only while the encrypted saved state is still loading
   * (encrypted mode boots from defaults and hydrates async). App.tsx
   * gates the main UI on this. Always true in demo/plaintext modes,
   * where the module-scope sync load already read the saved state.
   */
  coreStateHydrated: boolean;
  /**
   * Set when the stored state could not be decrypted/read. The blob is
   * preserved untouched and saves are blocked until the user resets
   * (resetCorruptCoreState) or restores a backup.
   */
  coreStateError: string | null;
  /** Whether the core state is encrypted at rest or plaintext fallback. */
  coreStateStorageMode: CoreStateStorageMode;
  /** Load + decrypt the saved state and hydrate the store (bootstrap). */
  hydrateCoreState: () => Promise<void>;
  /** Explicit user recovery from a corrupt saved state: wipe and restart from defaults. */
  resetCorruptCoreState: () => Promise<void>;
}
