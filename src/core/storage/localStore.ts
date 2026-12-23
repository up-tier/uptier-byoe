import { Recipe } from '../types/recipe.js';
import { AccountSnapshot } from '../types/portfolio.js';
import { BrokerConnectionConfig } from '../types/broker.js';
import { applyDryRunDefault, createAlpacaHostedPaperRegistration, createMoomooRegistration, createRobinhoodRegistration, TICKERINSIDE_MCP_SERVER_ID } from '../broker/mcpRegistry.js';
import type { Sleeve } from '../types/sleeve.js';
import { RebalancePlan } from '../types/rebalance.js';
import type { RecentPurchase } from '../rebalancing/washSale.js';
import type { ReconciliationRecord } from '../types/reconcile.js';
import { getDemoAppStateData, isDemoMode } from '../demo.js';
import {
  decryptStateJson,
  encryptStateJson,
  getOrCreateStateKey,
  isEncryptedStateBlob,
  isStateEncryptionAvailable,
} from './stateEncryption.js';
import type { FirstConnectReconcileReport } from '../broker/firstConnectReconcile.js';
import type { DriftCheckRecord } from '../rebalancing/drift.js';
import type { LotSelectionMethod, RealizedGainRecord } from '../types/rebalance.js';
import type {
  AcceptedHarvestRecord,
  DismissedHarvestRecord,
  TaxLossHarvestProposal,
} from '../rebalancing/taxLossHarvest.js';
import {
  DEFAULT_ASSUMED_MARGINAL_TAX_RATE_PERCENT,
  DEFAULT_LOT_SELECTION_METHOD,
  migrateSnapshotsLots,
} from '../rebalancing/taxLots.js';


export interface AppStateData {
  /** Saved AI stock-analysis reports (optional: older saves have none). */
  analysisReports?: import('../analysis/types.js').AnalysisReport[];
  recipes: Recipe[];
  activeRecipeId: string | null;
  /** The broker shown on the Dashboard and used for orders; restored on launch. */
  activeBrokerId?: string;
  brokerAccounts: BrokerConnectionConfig[];
  seededBrokerVersion?: number;
  snapshots: Record<string, AccountSnapshot>;
  sleeves: Sleeve[];
  washSaleRecentPurchases?: RecentPurchase[];
  reconciliationHistory?: ReconciliationRecord[];
  /** Realised gains/losses recorded when reconciles applied sells. */
  taxRealizedGains?: RealizedGainRecord[];
  /** Tax-loss harvesting (optional: state saved before TLH existed has none). */
  tlhProposals?: TaxLossHarvestProposal[];
  tlhLastScanAt?: string | null;
  tlhAcceptedHarvests?: AcceptedHarvestRecord[];
  tlhDismissedProposals?: DismissedHarvestRecord[];
  firstConnectReconcileReport?: FirstConnectReconcileReport | null;
  auditLogs: RebalancePlan[];
  lastDriftCheck?: DriftCheckRecord | null;
  settings: {
    driftSchedulerEnabled: boolean;
    driftSchedulerFrequency: 'daily' | 'weekly' | 'hourly';
    marketHoursOnly: boolean;
    trayEnabled: boolean;
    defaultMode: 'tax-smart' | 'full' | 'cash-flow-first';
    /**
     * Global default drift threshold for the rebalance gate, in percentage
     * points (see src/core/rebalancing/drift.ts). A sleeve's own drift band
     * overrides it. Defaults to 5 when unset.
     */
    defaultDriftThresholdPercent?: number;
    supportsFractional: boolean;
    /**
     * UI colour theme (two themes: 'dark' is the default and the app's
     * original look; 'light' is the light counterpart). Optional: state
     * saved before the theme setting existed has no value, and the store
     * falls back to the boot-cache theme (see ui/components/theme.ts).
     */
    theme?: 'light' | 'dark';
    /**
     * Which tax lots a sale consumes: 'fifo' (default, oldest first),
     * 'highest-cost' (most expensive first), or 'specific' (named lots,
     * picked per sell in the Rebalance view; session-only picks).
     * Optional: state saved before the setting existed has no value and
     * defaults to 'fifo'.
     */
    lotSelectionMethod?: LotSelectionMethod;
    /**
     * Assumed marginal tax rate (percent) for the Tax report's
     * estimated-tax-saved figure. A user-editable assumption, not a
     * tax calculation. Defaults to 22 when unset.
     */
    assumedMarginalTaxRatePercent?: number;
    /** Tax-loss harvesting settings (optional: default off when unset). */
    tlhEnabled?: boolean;
    tlhMinLossDollars?: number;
    tlhMinDeclinePercent?: number;
    /**
     * AI stock-analysis provider/model choice. The API key itself is
     * never in app state: it lives only in the OS secure vault.
     */
    aiAnalysis?: import('../analysis/types.js').AiAnalysisSettings;
  };
}


export const SEEDED_BROKER_VERSION = 7;
// Ids of seeded broker entries retired in a later seed version; on
// upgrade, applyBrokerSeed removes them from existing installs.
export const RETIRED_SEEDED_BROKER_IDS: readonly string[] = [
  'alpaca-mcp',
  // TickerInside is a built-in data source, not a broker: it connects
  // automatically at startup and is no longer seeded as a broker entry
  // (see ui/store/tickerInsideRuntime.ts). Existing installs have the
  // seeded entry pruned on upgrade.
  TICKERINSIDE_MCP_SERVER_ID,
];

// Retention caps for the single-key localStorage write (#4). Audit logs and
// reconciliation history otherwise grow without bound inside the one JSON
// blob that is stringified on every save; trimming here keeps the persisted
// payload bounded without changing the in-memory state.
export const MAX_AUDIT_LOGS = 50;
export const MAX_RECONCILIATION_HISTORY = 100;
export const MAX_TAX_REALIZED_GAINS = 500;
export const MAX_TLH_HISTORY = 200;


// Seeded broker registrations are merged once per upgrade. TickerInside
// is deliberately not seeded here: it is a built-in data source that
// connects automatically at startup, separate from the broker list.
export function getSeededBrokerAccounts(): BrokerConnectionConfig[] {
    return [createRobinhoodRegistration(), createAlpacaHostedPaperRegistration(), createMoomooRegistration()];
}


export function applyBrokerSeed(state: AppStateData): AppStateData {
    if (state.seededBrokerVersion === SEEDED_BROKER_VERSION) return state;
    const existingIds = new Set(state.brokerAccounts.map((account) => account.id));
    const seeded = getSeededBrokerAccounts();
    const missing = seeded.filter((account) => !existingIds.has(account.id));
    const pruned = state.brokerAccounts.filter(
      (account) => !RETIRED_SEEDED_BROKER_IDS.includes(account.id),
    );
    const brokerAccounts = missing.length > 0 ? [...pruned, ...missing] : pruned;
    return {
      ...state,
      brokerAccounts,
      // A retired entry cannot stay the active broker.
      activeBrokerId:
        state.activeBrokerId &&
        RETIRED_SEEDED_BROKER_IDS.includes(state.activeBrokerId)
          ? brokerAccounts[0]?.id
          : state.activeBrokerId,
      seededBrokerVersion: SEEDED_BROKER_VERSION,
    };
}


export const DEFAULT_STATE: AppStateData = {
  lastDriftCheck: null,
    seededBrokerVersion: SEEDED_BROKER_VERSION,
  recipes: [
    {
      id: 'default-tech-dividend',
      name: 'Tech & Dividend Barbell',
      description: 'Balanced basket pairing high-cash-flow tech innovators with stable dividend compounders.',
      targetWeights: [
        { symbol: 'AAPL', name: 'Apple Inc.', weight: 20.0, isExcluded: false },
        { symbol: 'MSFT', name: 'Microsoft Corp.', weight: 20.0, isExcluded: false },
        { symbol: 'NVDA', name: 'NVIDIA Corp.', weight: 20.0, isExcluded: false },
        { symbol: 'SCHD', name: 'Schwab US Dividend Equity ETF', weight: 20.0, isExcluded: false },
        { symbol: 'AVGO', name: 'Broadcom Inc.', weight: 20.0, isExcluded: false },
      ],
      driftBand: { thresholdPercent: 2.0 },
      cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
      excludedHoldings: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ],
  activeRecipeId: 'default-tech-dividend',
  sleeves: [],
  brokerAccounts: [
    createRobinhoodRegistration(),
    createAlpacaHostedPaperRegistration(),
    createMoomooRegistration(),
    {
      id: 'mock-fidelity-csv',
      name: 'Fidelity Investments (CSV Fallback)',
      type: 'csv-fallback',
      supportsFractional: true,
      isActive: true,
      lastConnected: new Date().toISOString(),
    },
  ],
  snapshots: {},
  washSaleRecentPurchases: [],
  reconciliationHistory: [],
  taxRealizedGains: [],
  tlhProposals: [],
  tlhLastScanAt: null,
  tlhAcceptedHarvests: [],
  tlhDismissedProposals: [],
  firstConnectReconcileReport: null,
  auditLogs: [],
  settings: {
    driftSchedulerEnabled: true,
    defaultDriftThresholdPercent: 5,
    driftSchedulerFrequency: 'daily',
    marketHoursOnly: true,
    trayEnabled: false,
    defaultMode: 'tax-smart',
    supportsFractional: false,
    lotSelectionMethod: DEFAULT_LOT_SELECTION_METHOD,
    assumedMarginalTaxRatePercent: DEFAULT_ASSUMED_MARGINAL_TAX_RATE_PERCENT,
    tlhEnabled: false,
    tlhMinLossDollars: 100,
    tlhMinDeclinePercent: 5,
  },
};


/**
 * Storage keys. The v1 key held the pre-encryption plaintext state; the
 * v2 key holds the current state — an AES-256-GCM envelope when a
 * keychain is available, plaintext JSON when it is not (see
 * stateEncryption.ts and the mode reporting below). There is NO
 * migration from v1: the user is the app's only tester and wipes old
 * data on upgrade, so a v1 blob is deleted unread (see wipeLegacyState).
 */
export const LEGACY_STATE_STORAGE_KEY = 'uptier_byoe_state_v1';
export const STATE_STORAGE_KEY = 'uptier_byoe_state_v2';

/** How the core state is currently persisted. */
export type CoreStateStorageMode = 'encrypted' | 'plaintext-fallback';

/** Result of the async (authoritative) core-state load. */
export type CoreStateLoadResult =
  | { status: 'ok'; state: AppStateData; mode: CoreStateStorageMode }
  | { status: 'corrupt'; error: string; mode: CoreStateStorageMode };

// ---------------------------------------------------------------------------
// Module-level persistence state (M1).
//
// `savesBlocked` is the corruption latch: once a stored v2 blob fails to
// decrypt or parse, NO save may overwrite it (the S1 lesson from the
// secure vault). The blob stays untouched until the user explicitly
// resets (resetCorruptState) or restores a backup (clearSaveBlock via
// the restore flow).
// ---------------------------------------------------------------------------
let savesBlocked = false;
let saveBlockError: string | null = null;
let currentStorageMode: CoreStateStorageMode = 'plaintext-fallback';

export function getCoreStateStorageMode(): CoreStateStorageMode {
  return currentStorageMode;
}

export function isCoreStateSaveBlocked(): boolean {
  return savesBlocked;
}

export function getCoreStateSaveBlockError(): string | null {
  return saveBlockError;
}

function blockSaves(error: string): void {
  savesBlocked = true;
  saveBlockError = error;
}

/** A successful authoritative load proves the blob readable: clear any latch an earlier failed attempt set. */
function unblockSaves(): void {
  savesBlocked = false;
  saveBlockError = null;
}

/** Merge a parsed blob over the defaults and apply the broker seeding. */
function normalizeState(parsed: Partial<AppStateData>): { state: AppStateData; seededChanged: boolean } {
  const brokerAccounts = (parsed.brokerAccounts ?? DEFAULT_STATE.brokerAccounts).map(
    (account: BrokerConnectionConfig) => applyDryRunDefault(account),
  );
  const seeded = applyBrokerSeed({
    ...DEFAULT_STATE,
    ...parsed,
    brokerAccounts,
    seededBrokerVersion: parsed.seededBrokerVersion,
    // Lot migration: positions saved before lots existed get one lot
    // synthesised from their average cost basis (see taxLots). This runs
    // on every load, so old state and old backups both come up with lots.
    snapshots: migrateSnapshotsLots(parsed.snapshots ?? DEFAULT_STATE.snapshots),
    taxRealizedGains: parsed.taxRealizedGains ?? [],
    tlhProposals: parsed.tlhProposals ?? [],
    tlhLastScanAt: parsed.tlhLastScanAt ?? null,
    tlhAcceptedHarvests: parsed.tlhAcceptedHarvests ?? [],
    tlhDismissedProposals: parsed.tlhDismissedProposals ?? [],
  });
  return {
    state: seeded,
    seededChanged:
      seeded.seededBrokerVersion !== parsed.seededBrokerVersion ||
      seeded.brokerAccounts.length !== brokerAccounts.length,
  };
}

/** The retention-trimmed copy that is actually persisted. */
function trimState(state: AppStateData): AppStateData {
  return {
    ...state,
    auditLogs: (state.auditLogs ?? []).slice(-MAX_AUDIT_LOGS),
    reconciliationHistory: state.reconciliationHistory?.slice(-MAX_RECONCILIATION_HISTORY),
    taxRealizedGains: state.taxRealizedGains?.slice(-MAX_TAX_REALIZED_GAINS),
    tlhProposals: state.tlhProposals?.slice(-MAX_TLH_HISTORY),
    tlhAcceptedHarvests: state.tlhAcceptedHarvests?.slice(-MAX_TLH_HISTORY),
    tlhDismissedProposals: state.tlhDismissedProposals?.slice(-MAX_TLH_HISTORY),
    analysisReports: state.analysisReports?.slice(-50),
  };
}

function readRawBlob(): string | null {
  try {
    return localStorage.getItem(STATE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeRawBlob(value: string, trimmed: AppStateData): void {
  try {
    localStorage.setItem(STATE_STORAGE_KEY, value);
  } catch {
    // Quota (or any write failure): retry once with the unbounded histories
    // dropped entirely, so a full audit log cannot lose the whole save.
    // (For an encrypted save the caller pre-serializes the trimmed state;
    // the retry re-serializes as plaintext-mode JSON only when the value
    // was plaintext — encrypted retries are handled by saveStateAsync.)
    if (!isEncryptedStateBlob(value)) {
      try {
        localStorage.setItem(
          STATE_STORAGE_KEY,
          JSON.stringify({ ...trimmed, auditLogs: [], reconciliationHistory: [] }),
        );
        return;
      } catch (retryError) {
        console.error('Failed to save BYOE state to localStorage', retryError);
        return;
      }
    }
    console.error('Failed to save BYOE state to localStorage (quota or write error).');
  }
}

// ---------------------------------------------------------------------------
// Async save queue (encrypted saves are async: vault + WebCrypto).
//
// Every save funnels through this chain so ciphertexts can never
// interleave. It is last-write-wins: a job that has been superseded by a
// newer one before it starts is skipped, and its waiter resolves when the
// newer write lands. Errors are logged, never thrown into callers — a
// failed save must not break order placement (the trade-store pattern).
// ---------------------------------------------------------------------------
interface QueuedSave {
  seq: number;
  state: AppStateData;
  waiters: { resolve: () => void }[];
}
let saveSeq = 0;
let saveRunning = false;
let queuedSave: QueuedSave | null = null;
const supersededWaiters: { resolve: () => void }[] = [];

// ---------------------------------------------------------------------------
// Save debounce (OPT-1, second review).
//
// The queue above only collapses saves while a write is in flight, and a
// stringify + AES-GCM encrypt of the whole state blob is fast — so a
// burst of fine-grained actions (recipe editing fires one save per field
// change) still paid ~one full serialize+encrypt per action. Saves now
// sit in a pending slot for a short trailing window first: each new save
// replaces the pending state (last-write-wins, exactly like the queue)
// and restarts the timer, so a burst costs ONE write of the final state.
//
// Durability is unchanged: flushStateSaves() commits any pending save
// into the queue immediately and waits for the drain, so the points
// that need the write now (quit, backup, tests, corrupt-state reset)
// observe the same semantics as before the debounce existed.
// ---------------------------------------------------------------------------
export const STATE_SAVE_DEBOUNCE_MS = 300;
let pendingSave: QueuedSave | null = null;
let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null;

/** Move the debounced pending save (if any) into the write queue now. */
function commitPendingSave(): void {
  if (pendingSaveTimer) {
    clearTimeout(pendingSaveTimer);
    pendingSaveTimer = null;
  }
  if (!pendingSave) return;
  const job = pendingSave;
  pendingSave = null;
  if (queuedSave) {
    // A save is already waiting in the queue: it is superseded by this
    // fresher one, and its waiters resolve with this write (as before).
    supersededWaiters.push(...queuedSave.waiters);
  }
  queuedSave = job;
  void runSaveQueue();
}

async function runSaveQueue(): Promise<void> {
  if (saveRunning) return;
  saveRunning = true;
  try {
    while (queuedSave) {
      const job = queuedSave;
      queuedSave = null;
      try {
        await writeStateNow(job.state);
      } catch (error) {
        console.error('Failed to save BYOE state', error);
      }
      for (const waiter of job.waiters) waiter.resolve();
      for (const waiter of supersededWaiters.splice(0)) waiter.resolve();
    }
  } finally {
    saveRunning = false;
  }
}

async function writeStateNow(state: AppStateData): Promise<void> {
  if (isDemoMode()) return; // Demo mode never saves anything.
  if (typeof window === 'undefined') return;
  if (savesBlocked) {
    console.error('BYOE state save skipped: stored state is corrupt and saves are blocked until it is reset.', saveBlockError);
    return;
  }
  const trimmed = trimState(state);
  if (isStateEncryptionAvailable()) {
    currentStorageMode = 'encrypted';
    const key = await getOrCreateStateKey();
    const json = JSON.stringify(trimmed);
    try {
      localStorage.setItem(STATE_STORAGE_KEY, await encryptStateJson(json, key));
    } catch {
      // Quota retry with histories dropped, as in plaintext mode.
      const slim = { ...trimmed, auditLogs: [], reconciliationHistory: [] };
      localStorage.setItem(STATE_STORAGE_KEY, await encryptStateJson(JSON.stringify(slim), key));
    }
    return;
  }
  currentStorageMode = 'plaintext-fallback';
  writeRawBlob(JSON.stringify(trimmed), trimmed);
}

/** Resolves when every save queued so far has been written (or skipped). */
export function flushStateSaves(): Promise<void> {
  // A save still inside its debounce window is a queued save for
  // durability purposes: commit it now rather than waiting out the timer.
  commitPendingSave();
  if (!queuedSave && !saveRunning) return Promise.resolve();
  return new Promise((resolve) => {
    supersededWaiters.push({ resolve });
    void runSaveQueue();
  });
}

export class LocalStoreManager {
  /**
   * Delete the pre-encryption plaintext blob (v1) UNREAD. There is no
   * migration by design: pre-encryption test data is intentionally
   * discarded (the user wipes old data on upgrade). Demo mode is exempt
   * — a demo visit must never delete a real saved state on the same
   * origin.
   */
  static wipeLegacyState(): void {
    if (isDemoMode()) return;
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(LEGACY_STATE_STORAGE_KEY);
    } catch {
      // Best effort: a storage that refuses removal must not break boot.
    }
  }

  /** True when the authoritative load must be the async one (encrypted mode). */
  static needsAsyncLoad(): boolean {
    return !isDemoMode() && typeof window !== 'undefined' && isStateEncryptionAvailable();
  }

  /**
   * Synchronous load. In demo mode this returns the demo state; in
   * plaintext-fallback mode (web preview, no keychain, tests) it reads
   * the v2 blob synchronously, exactly as the pre-encryption load did.
   * In encrypted mode a synchronous decrypt is impossible (vault +
   * WebCrypto are async), so this returns DEFAULT_STATE and the store's
   * bootstrap (loadStateAsync + hydrateCoreState) replaces it before
   * the UI is usable.
   */
  static loadState(): AppStateData { if (isDemoMode()) return { ...DEFAULT_STATE, ...getDemoAppStateData(), seededBrokerVersion: SEEDED_BROKER_VERSION }; // Demo mode never loads saved state: fixed sample state only.
    if (typeof window === 'undefined') return DEFAULT_STATE;
    LocalStoreManager.wipeLegacyState();
    if (isStateEncryptionAvailable()) {
      currentStorageMode = 'encrypted';
      return DEFAULT_STATE;
    }
    currentStorageMode = 'plaintext-fallback';
    try {
      const serialized = readRawBlob();
      if (!serialized) return DEFAULT_STATE;
      if (isEncryptedStateBlob(serialized)) {
        // An encrypted blob exists but the keychain is unavailable right
        // now: it cannot be read, and the next save must not overwrite
        // it with a fresh plaintext state. Block saves until the async
        // load (or a keychain returning) resolves this.
        blockSaves('Saved state is encrypted, but the OS keychain is unavailable, so it cannot be read or overwritten.');
        return DEFAULT_STATE;
      }
      const { state: seeded, seededChanged } = normalizeState(JSON.parse(serialized));
      if (seededChanged) LocalStoreManager.saveState(seeded);
      return seeded;
    } catch {
      return DEFAULT_STATE;
    }
  }

  /**
   * The authoritative async load, used by the store bootstrap.
   *
   * - No blob: fresh state (mode reports whether saves will encrypt).
   * - Encrypted blob: decrypt with the vault-held key, normalize, and
   *   re-save if broker seeding changed anything.
   * - Plaintext blob (written in fallback mode): parsed and used; when a
   *   keychain IS available the state is re-saved encrypted, so the
   *   plaintext copy does not linger. (This is a mode upgrade of the
   *   current format, not a migration of the legacy v1 data, which is
   *   wiped unread.)
   * - Undecryptable/unparseable blob: { status: 'corrupt' } — the blob
   *   is left untouched and saves are blocked until explicit reset.
   */
  static async loadStateAsync(): Promise<CoreStateLoadResult> {
    if (isDemoMode()) {
      return { status: 'ok', state: LocalStoreManager.loadState(), mode: 'plaintext-fallback' };
    }
    if (typeof window === 'undefined') {
      return { status: 'ok', state: DEFAULT_STATE, mode: 'plaintext-fallback' };
    }
    LocalStoreManager.wipeLegacyState();
    const encrypted = isStateEncryptionAvailable();
    currentStorageMode = encrypted ? 'encrypted' : 'plaintext-fallback';
    const serialized = readRawBlob();
    if (!serialized) { unblockSaves(); return { status: 'ok', state: DEFAULT_STATE, mode: currentStorageMode }; }
    if (isEncryptedStateBlob(serialized)) {
      if (!encrypted) {
        const error = 'Saved state is encrypted, but the OS keychain is unavailable, so it cannot be read. Your saved data was left untouched.';
        blockSaves(error);
        return { status: 'corrupt', error, mode: 'plaintext-fallback' };
      }
      try {
        const key = await getOrCreateStateKey();
        const json = await decryptStateJson(serialized, key);
        const { state, seededChanged } = normalizeState(JSON.parse(json));
        unblockSaves();
        if (seededChanged) await LocalStoreManager.saveStateAsync(state);
        return { status: 'ok', state, mode: 'encrypted' };
      } catch (error) {
        const message =
          'Saved state could not be decrypted or read (' +
          (error instanceof Error ? error.message : String(error)) +
          '). Your saved data was left untouched and nothing new will be saved over it.';
        blockSaves(message);
        return { status: 'corrupt', error: message, mode: 'encrypted' };
      }
    }
    // Plaintext fallback blob.
    try {
      const { state, seededChanged } = normalizeState(JSON.parse(serialized));
      unblockSaves();
      if (encrypted) {
        // Mode upgrade: replace the plaintext copy with ciphertext now.
        await LocalStoreManager.saveStateAsync(state);
      } else if (seededChanged) {
        LocalStoreManager.saveState(state);
      }
      return { status: 'ok', state, mode: currentStorageMode };
    } catch {
      const message = 'Saved state is corrupt (not valid JSON) and was left untouched. Nothing new will be saved over it.';
      blockSaves(message);
      return { status: 'corrupt', error: message, mode: currentStorageMode };
    }
  }

  /**
   * Synchronous save entry point (existing callers). In plaintext mode
   * the write lands immediately, as before; in encrypted mode it is
   * handed to the async save queue (fire-and-log). Blocked entirely
   * while a corrupt blob is latched.
   */
  static saveState(state: AppStateData): void { if (isDemoMode()) return; // Demo mode never saves anything.
    if (typeof window === 'undefined') return;
    LocalStoreManager.wipeLegacyState();
    if (savesBlocked) {
      console.error('BYOE state save skipped: stored state is corrupt and saves are blocked until it is reset.', saveBlockError);
      return;
    }
    if (isStateEncryptionAvailable()) {
      currentStorageMode = 'encrypted';
      void LocalStoreManager.saveStateAsync(state);
      return;
    }
    currentStorageMode = 'plaintext-fallback';
    writeRawBlob(JSON.stringify(trimState(state)), trimState(state));
  }

  /**
   * Queue an async save (last-write-wins, debounced — see the pending
   * slot above). The returned promise resolves once this state — or a
   * newer one that superseded it — has been written. It never rejects:
   * failures are logged.
   */
  static saveStateAsync(state: AppStateData): Promise<void> {
    if (isDemoMode() || typeof window === 'undefined') return Promise.resolve();
    LocalStoreManager.wipeLegacyState();
    const seq = ++saveSeq;
    return new Promise((resolve) => {
      if (pendingSave) {
        // Superseded inside the debounce window before it ever reached
        // the queue: its waiters resolve with the newer write, which is
        // strictly fresher (the same contract the queue has always had).
        supersededWaiters.push(...pendingSave.waiters);
      }
      pendingSave = { seq, state, waiters: [{ resolve }] };
      if (pendingSaveTimer) clearTimeout(pendingSaveTimer);
      pendingSaveTimer = setTimeout(commitPendingSave, STATE_SAVE_DEBOUNCE_MS);
    });
  }

  /** Wait until the save queue has drained (tests, explicit flushes). */
  static flushSaves(): Promise<void> {
    return flushStateSaves();
  }

  /**
   * Explicit user recovery from a corrupt blob: delete the v2 blob,
   * clear the save block, and start from the default state. Only ever
   * called from a deliberate user action (the corruption screen's reset
   * button, or a backup restore replacing all data).
   */
  static async resetCorruptState(): Promise<AppStateData> {
    try {
      localStorage.removeItem(STATE_STORAGE_KEY);
    } catch {
      // Removal failure still unblocks in memory; the next save will
      // overwrite whatever remains.
    }
    savesBlocked = false;
    saveBlockError = null;
    await LocalStoreManager.saveStateAsync(DEFAULT_STATE);
    await flushStateSaves();
    return DEFAULT_STATE;
  }

  /**
   * A backup restore replaces ALL local data by explicit user action,
   * so it also clears a corruption block (the corrupt blob is about to
   * be overwritten by the restored state anyway).
   */
  static clearSaveBlock(): void {
    savesBlocked = false;
    saveBlockError = null;
  }
}
