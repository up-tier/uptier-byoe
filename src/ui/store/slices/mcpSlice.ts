/** MCP slice: broker-server registry, connection lifecycle, snapshot refresh, and first-connect auto-reconcile. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../../core/demo.js';
import { BrokerConnectionConfig, isDataSourceConnection, isDryRunEnabled } from '../../../core/types/broker.js';
import { getSleeveBrokerBlockedMessage } from '../../../core/rebalancing/sleeves.js';
import { normalizeMcpServer, validateMcpServer } from '../../../core/broker/mcpRegistry.js';
import { getMcpAdapter, invalidateMcpAdapter } from '../../../core/broker/mcpAdapterInstances.js';
import { dismissFirstConnectReconcile, markFirstConnectReconcileApplied, recordFirstConnect, runFirstConnectReconcile, shouldAttemptFirstConnectReconcile } from '../../../core/broker/firstConnectReconcile.js';
import { AUTO_RECONNECT_TIMEOUT_MS, shouldAutoReconnect, withTimeout } from '../../../core/broker/autoReconnect.js';
import { deleteMcpEnv, hasMcpEnv, saveMcpEnv } from '../../../core/security/mcpEnvStore.js';
import { preserveCostBasis } from '../../../core/storage/costBasis.js';
import { createPlacedOrder, transitionOrder } from '../../../core/orders/orderLifecycle.js';
import type { PlacedOrder } from '../../../core/types/orders.js';
import { persistOrdersToTradeStore, persistSnapshotToTradeStore, saveCurrentState } from '../storePersistence.js';
import { initialSaved } from '../initialState.js';
import type { ByoeStoreState } from '../types.js';

export type McpSlice = Pick<ByoeStoreState, 'autoReconcileReport' | 'autoReconcileError' | 'mcpConnectionStatus' | 'mcpConnectionErrors' | 'setMcpConnectionStatus' | 'tickerInsideStatus' | 'setTickerInsideStatus' | 'addMcpServer' | 'updateMcpServer' | 'setMcpServerDryRun' | 'confirmTradingForServer' | 'executeMcpOrderBatch' | 'removeMcpServer' | 'connectMcpServer' | 'disconnectMcpServer' | 'setMcpServerReconnectOnLaunch' | 'autoReconnectPreviouslyConnectedServers' | 'testMcpServer' | 'refreshMcpSnapshot' | 'dismissAutoReconcile' | 'markAutoReconcileApplied'> & CashAlertSliceState;

/**
 * A cash-balance increase spotted on a snapshot refresh (feature #3).
 *
 * The app only sees the balance rise — it cannot tell a deposit from a
 * dividend, a distribution, or sale proceeds settling, so the copy that
 * surfaces this must say "new cash" and nothing more specific.
 *
 * Slice-local state, declared here rather than in ../types.ts: it is
 * runtime-only (never persisted — buildAppStateData picks explicit
 * fields) and exists only until the user deploys or dismisses it.
 */
export interface CashAlert {
  id: string;
  brokerId: string;
  brokerName: string;
  /** Cash in the account just before the increase was first spotted. */
  baselineCash: number;
  /** New cash still in the account (totalCash − baselineCash), in dollars. */
  newCashAmount: number;
  /** Total cash in the account when the alert was last updated. */
  totalCash: number;
  detectedAt: string;
}

/** Slice-local cash-alert state + actions (see CashAlert above). */
interface CashAlertSliceState {
  cashAlerts: CashAlert[];
  dismissCashAlert: (id: string) => void;
  /** Prefill the deploy amount, switch to cash-flow-first, open Rebalance. */
  deployCashAlert: (id: string) => void;
  /**
   * Current alerts, read through a getter (like getCalculatedPlan /
   * getActiveBrokerSnapshot): a plain value selector goes through
   * zustand's getInitialState() server snapshot under static rendering,
   * so it would miss alerts recorded after store creation.
   */
  getCashAlerts: () => CashAlert[];
}

/** Cash increases at or below this size are rounding noise, not new money. */
export const NEW_CASH_ALERT_THRESHOLD_DOLLARS = 1;

/**
 * Pure detection: the newly arrived cash when `nextTotalCash` exceeds
 * `previousTotalCash` by more than the threshold, else null.
 * `previousTotalCash` null/undefined means "no baseline yet" (the first
 * snapshot for an account) — never an alert. Decreases are silent.
 */
export function detectNewCash(
  previousTotalCash: number | null | undefined,
  nextTotalCash: number,
): number | null {
  if (previousTotalCash === null || previousTotalCash === undefined) return null;
  const increase = nextTotalCash - previousTotalCash;
  if (increase <= NEW_CASH_ALERT_THRESHOLD_DOLLARS) return null;
  return Math.round(increase * 100) / 100;
}

/**
 * Pure reconciliation: re-derive a live alert from the latest total cash.
 * Returns the updated alert, or null when the new cash that prompted it
 * is gone (spent, withdrawn, or deployed) — the alert must not outlive
 * the money it describes.
 */
export function reconcileCashAlert(alert: CashAlert, totalCash: number): CashAlert | null {
  const outstanding = Math.round((totalCash - alert.baselineCash) * 100) / 100;
  if (outstanding <= NEW_CASH_ALERT_THRESHOLD_DOLLARS) return null;
  return { ...alert, newCashAmount: outstanding, totalCash };
}

/** Stable empty list for selectors when the slice state is absent. */
const EMPTY_CASH_ALERTS: CashAlert[] = [];

/** Read the slice-local cash alerts from the combined store state. */
function readCashAlerts(state: ByoeStoreState): CashAlert[] {
  return (state as unknown as CashAlertSliceState).cashAlerts ?? EMPTY_CASH_ALERTS;
}

/** Typed selectors for the cash-alert slice state (declared in this file). */
export function selectCashAlerts(state: ByoeStoreState): CashAlert[] {
  return readCashAlerts(state);
}

export function selectDismissCashAlert(state: ByoeStoreState): (id: string) => void {
  return (state as unknown as CashAlertSliceState).dismissCashAlert ?? (() => {});
}

export function selectDeployCashAlert(state: ByoeStoreState): (id: string) => void {
  return (state as unknown as CashAlertSliceState).deployCashAlert ?? (() => {});
}

/** Typed selector for the getCashAlerts getter (see CashAlertSliceState). */
export function selectGetCashAlerts(state: ByoeStoreState): () => CashAlert[] {
  return (state as unknown as CashAlertSliceState).getCashAlerts ?? (() => EMPTY_CASH_ALERTS);
}

/** The in-flight auto-reconnect run, if any; a second caller joins it instead of starting another. */
let autoReconnectRun: Promise<void> | null = null;

export const createMcpSlice: StateCreator<ByoeStoreState, [], [], McpSlice> = (set, get) => ({
  autoReconcileReport: initialSaved.firstConnectReconcileReport ?? null,

  autoReconcileError: null,

  // New-cash alerts (feature #3): runtime-only, one per broker, until
  // the user deploys or dismisses. See CashAlert above.
  cashAlerts: [],

  getCashAlerts: () => readCashAlerts(get()),

  dismissCashAlert: (id) => {
    set({
      cashAlerts: readCashAlerts(get()).filter((a) => a.id !== id),
    } as unknown as Partial<ByoeStoreState>);
  },

  deployCashAlert: (id) => {
    const alert = readCashAlerts(get()).find((a) => a.id === id);
    if (!alert) return;
    // One click: prefill the deploy amount with the detected new cash,
    // switch the planner to cash-flow-first, and open Smart Rebalance.
    // The user still reviews and approves the plan — nothing trades here.
    get().setCashFlowCashToDeploy(alert.newCashAmount);
    get().setRebalanceMode('cash-flow-first');
    get().setActiveBroker(alert.brokerId);
    get().setActiveTab('rebalance');
    set({
      cashAlerts: readCashAlerts(get()).filter((a) => a.id !== id),
    } as unknown as Partial<ByoeStoreState>);
  },

  mcpConnectionStatus: {},

  mcpConnectionErrors: {},

  setMcpConnectionStatus: (id, status, error = null) => {
    set((s) => ({
      mcpConnectionStatus: { ...s.mcpConnectionStatus, [id]: status },
      mcpConnectionErrors: { ...s.mcpConnectionErrors, [id]: error },
    }));
  },

  tickerInsideStatus: { state: 'off', lastError: null, lastConnectedAt: null },

  setTickerInsideStatus: (status) => {
    set({ tickerInsideStatus: status });
  },

    // ---- Backtest ----

  addMcpServer: async (input, env) => { if (isDemoMode()) return { ok: false, errors: [DEMO_DISABLED_MESSAGE] };
    const errors = validateMcpServer(input);
    if (errors.length > 0) return { ok: false, errors };
    const normalized = normalizeMcpServer(input);
    const duplicate = get().brokerAccounts.find(
      (b) =>
        b.name.toLowerCase() === normalized.name.toLowerCase() ||
        (normalized.endpointUrl && b.endpointUrl === normalized.endpointUrl),
    );
    if (duplicate) {
      return { ok: false, errors: ['A server with the same name or endpoint is already registered.'] };
    }
    // Save env vars first so a failed vault write cannot leave a registered server with no secrets.
      if (env && Object.keys(env).length > 0) {
            try {
                    await saveMcpEnv(normalized.id, env);
            } catch (error) {
                    return { ok: false, errors: [error instanceof Error ? error.message : 'Could not save the environment variables.'] };
            }
      }
      set((s) => ({ brokerAccounts: [...s.brokerAccounts, normalized] }));
    saveCurrentState(get());
    return { ok: true, id: normalized.id };
  },

  updateMcpServer: async (id, patch, env) => { if (isDemoMode()) return { ok: false, errors: [DEMO_DISABLED_MESSAGE] };
    const existing = get().brokerAccounts.find((b) => b.id === id);
    if (!existing || existing.type !== 'mcp') return { ok: false, errors: ['Server not found.'] };
    const merged = normalizeMcpServer({ ...existing, ...patch, id }, existing);
    const errors = validateMcpServer(merged);
    if (errors.length > 0) return { ok: false, errors };
    // Save env first so a failed vault write leaves the server unchanged.
      // Only attempt the save when there is env to write or stored env to clear,
      // so a plain rename in the web preview does not fail on the missing bridge.
      if (env && (Object.keys(env).length > 0 || (await hasMcpEnv(id)))) {
            try {
                    await saveMcpEnv(id, env);
            } catch (error) {
                    return { ok: false, errors: [error instanceof Error ? error.message : 'Could not save the environment variables.'] };
            }
      }
      await invalidateMcpAdapter(id);
    set((s) => ({ brokerAccounts: s.brokerAccounts.map((b) => (b.id === id ? merged : b)) }));
    saveCurrentState(get());
    return { ok: true };
  },

  setMcpServerDryRun: async (id, dryRun) => {
    const patch: Partial<BrokerConnectionConfig> = dryRun
      ? { dryRun, tradingConfirmed: false }
      : { dryRun };
    return get().updateMcpServer(id, patch);
  },

  confirmTradingForServer: async (id) => {
    return get().updateMcpServer(id, { tradingConfirmed: true });
  },

  executeMcpOrderBatch: async (id, trades) => { if (isDemoMode()) return { ok: false, results: [], message: DEMO_DISABLED_MESSAGE };
    const server = get().brokerAccounts.find((b) => b.id === id);
    if (!server || server.type !== 'mcp') {
      return { ok: false, results: [], message: 'Server not found.' };
    }
    if (trades.length === 0) {
      return { ok: true, dryRun: isDryRunEnabled(server), results: [], message: 'No trades to place.' };
    }
    // A strategy's orders go to its assigned broker only. If that broker is
    // not connected, refuse here (with the action to take) instead of letting
    // the adapter connect on demand or, worse, routing to another broker.
    if (get().mcpConnectionStatus[id] !== 'connected') {
      return {
        ok: false,
        results: [],
        message: getSleeveBrokerBlockedMessage(server.name),
      };
    }
    const dryRun = isDryRunEnabled(server);
    if (!dryRun && !server.tradingConfirmed) {
      return {
        ok: false,
        needsConfirmation: true,
        dryRun: false,
        results: [],
        message:
          'This would be the first real (non-dry-run) order for ' +
          server.name +
          '. Confirm in the Broker tab that you want to place a real order with this server before sending it.',
      };
    }
    const adapter = getMcpAdapter(server);
    const results = await adapter.executeOrderBatch(trades);
    // Record every submitted trade in the order log. Placed is not filled:
    // an accepted order sits pending until the broker reports a fill, a
    // dry-run order never leaves the app, and a rejected order is failed.
    const now = new Date().toISOString();
    const placedOrders: PlacedOrder[] = trades.map((trade, index) => {
      const result = results[index];
      const base = createPlacedOrder({
        id: `ord-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 8)}`,
        symbol: trade.symbol,
        side: trade.side,
        orderType: trade.orderType ?? 'limit',
        quantity: trade.shares,
        limitPrice: trade.limitPrice ?? null,
        origin: 'byoe',
        dryRun,
        brokerServerId: id,
        planId: null,
        placedAt: now,
      });
      const submitted = transitionOrder(base, 'placed', now);
      if (!result) return transitionOrder(submitted, 'failed', now);
      if (result.status === 'ACCEPTED') {
        return {
          ...transitionOrder(submitted, 'pending', now),
          brokerOrderId: result.orderId || null,
          filledQuantity: result.filledQuantity ?? 0,
          note: result.message ?? null,
        };
      }
      if (result.status === 'DRY_RUN') {
        return { ...submitted, note: 'Dry-run simulation; no order was placed at the broker.' };
      }
      return { ...transitionOrder(submitted, 'failed', now), note: result.message ?? 'The broker rejected the order.' };
    });
    set((state) => ({ orders: [...state.orders, ...placedOrders] }));
    void persistOrdersToTradeStore(placedOrders);
    return { ok: true, dryRun, results };
  },

  removeMcpServer: async (id) => { if (isDemoMode()) return;
    await invalidateMcpAdapter(id);
    deleteMcpEnv(id);
    set((s) => {
      const brokerAccounts = s.brokerAccounts.filter((b) => b.id !== id);
      const snapshots = { ...s.snapshots };
      delete snapshots[id];
      const mcpConnectionStatus = { ...s.mcpConnectionStatus };
      delete mcpConnectionStatus[id];
      const mcpConnectionErrors = { ...s.mcpConnectionErrors };
      delete mcpConnectionErrors[id];
      return {
        brokerAccounts,
        snapshots,
        activeBrokerId: s.activeBrokerId === id ? brokerAccounts[0]?.id ?? '' : s.activeBrokerId,
        mcpConnectionStatus,
        mcpConnectionErrors,
      };
    });
    saveCurrentState(get());
  },

  connectMcpServer: async (id, options) => { if (isDemoMode()) return false; // Demo mode never connects to a broker.
    const server = get().brokerAccounts.find((b) => b.id === id);
    if (!server || server.type !== 'mcp') return false;
    const adapter = getMcpAdapter(server);
    const ok = await adapter.connect({ allowInteractiveAuth: options?.allowInteractiveAuth ?? true });
    if (!ok) {
      get().setMcpConnectionStatus(id, 'error', adapter.getLastError());
      const failed = { ...server, lastSyncError: adapter.getLastError() ?? 'Connection failed.' };
      set((state) => ({ brokerAccounts: state.brokerAccounts.map((b) => (b.id === id ? failed : b)) }));
      saveCurrentState(get());
      return false;
    }
    const recorded = recordFirstConnect(server);
    get().setMcpConnectionStatus(id, 'connected');
    const updated = {
      ...recorded.server,
      lastConnected: new Date().toISOString(),
      // A successful connect enables reconnect on launch, unless the user
      // explicitly opted this server out (then the opt-out stands).
      reconnectOnLaunch: server.reconnectOnLaunch ?? true,
      lastSyncError: null,
      discoveredOrderTools: adapter.getDiscoveredOrderTools(),
    };
    set((s) => ({ brokerAccounts: s.brokerAccounts.map((b) => (b.id === id ? updated : b)) }));
    saveCurrentState(get());
    return true;
  },

  disconnectMcpServer: async (id) => {
    await invalidateMcpAdapter(id);
    get().setMcpConnectionStatus(id, 'disconnected');
    // A deliberate disconnect opts this server out of reconnect on launch.
    // It stays off until the user turns it back on from the server's card.
    set((state) => ({
      brokerAccounts: state.brokerAccounts.map((b) =>
        b.id === id ? { ...b, reconnectOnLaunch: false } : b,
      ),
    }));
    saveCurrentState(get());
  },

  setMcpServerReconnectOnLaunch: (id, enabled) => {
    set((state) => ({
      brokerAccounts: state.brokerAccounts.map((b) =>
        b.id === id ? { ...b, reconnectOnLaunch: enabled } : b,
      ),
    }));
    saveCurrentState(get());
  },

  autoReconnectPreviouslyConnectedServers: async (options) => {
    if (autoReconnectRun) return autoReconnectRun;
    autoReconnectRun = (async () => {
      const timeoutMs = options?.timeoutMs ?? AUTO_RECONNECT_TIMEOUT_MS;
      const candidates = get().brokerAccounts.filter(
        (server) => server.type === 'mcp' && shouldAutoReconnect(server),
      );
      for (const server of candidates) {
        if (get().mcpConnectionStatus[server.id] === 'connected') continue;
        try {
          await withTimeout(
            get().connectMcpServer(server.id, { allowInteractiveAuth: false }),
            timeoutMs,
            `Reconnect timed out after ${timeoutMs / 1000} seconds.`,
          );
        } catch (error) {
          // connectMcpServer already leaves a failed server in Error with
          // its message; only a timeout reaches here without one.
          const message = error instanceof Error ? error.message : 'Reconnect failed.';
          get().setMcpConnectionStatus(server.id, 'error', message);
          set((state) => ({
            brokerAccounts: state.brokerAccounts.map((b) =>
              b.id === server.id ? { ...b, lastSyncError: message } : b,
            ),
          }));
          saveCurrentState(get());
        }
      }
    })();
    try {
      await autoReconnectRun;
    } finally {
      autoReconnectRun = null;
    }
  },

  testMcpServer: async (id) => {
    const ok = await get().connectMcpServer(id);
    if (ok) await get().disconnectMcpServer(id);
    return ok;
  },

  refreshMcpSnapshot: async (id) => {
    const server = get().brokerAccounts.find((b) => b.id === id);
    if (!server || server.type !== 'mcp' || isDataSourceConnection(server)) return false;
    // Local holdings as they stood before this refresh; the live snapshot
    // below replaces them, so capture them now for the first-connect
    // reconcile (and for the no-local-holdings baseline case).
    const previousPositions =
      get().snapshots[id]?.positions ?? get().getActiveSnapshot()?.positions ?? [];
    // Baseline for new-cash detection: the cash level the stored
    // snapshot shows before this refresh replaces it.
    const previousSnapshot = get().snapshots[id] ?? null;
    const adapter = getMcpAdapter(server);
    if (!adapter.isConnected()) {
      const ok = await get().connectMcpServer(id);
      if (!ok) return false;
    }
    try {
      const freshSnapshot = await adapter.fetchSnapshot();
      // A refresh must never erase cost basis the broker stops reporting:
      // keep the per-share cost basis already stored for each symbol.
      const snapshot = preserveCostBasis(get().snapshots[id], freshSnapshot);
      const now = new Date().toISOString();
      const current = get().brokerAccounts.find((b) => b.id === id) ?? server;
      const healthy = {
        ...current,
        lastSyncAt: now,
        lastSyncError: null,
        lastSnapshotAccountId: snapshot.accountId,
        lastSnapshotAccountName: snapshot.brokerName,
        discoveredOrderTools: adapter.getDiscoveredOrderTools(),
      };
      set((state) => ({
        snapshots: { ...state.snapshots, [id]: snapshot },
        activeBrokerId: id,
        brokerAccounts: state.brokerAccounts.map((b) => (b.id === id ? healthy : b)),
      }));
      saveCurrentState(get());
      void persistSnapshotToTradeStore(id, snapshot);
      // New-cash detection (feature #3): the app only sees the cash
      // balance rise — a deposit, dividend, distribution, or sale
      // proceeds settling all look the same, so the alert says "new
      // cash" and never claims which one it was. The stored snapshot is
      // the last-seen baseline, so a later refresh at the same cash
      // level does not re-alert; a live alert is re-derived from the
      // fresh total, so it shrinks or clears itself when the money is
      // spent, withdrawn, or deployed. Demo mode never refreshes, but
      // guard anyway: the demo portfolio is fixed sample data.
      if (!isDemoMode()) {
        const previousCash = previousSnapshot?.totalCash ?? null;
        const freshCash = snapshot.totalCash;
        let alerts = readCashAlerts(get());
        const existing = alerts.find((a) => a.brokerId === id);
        let changed = false;
        if (existing) {
          const reconciled = reconcileCashAlert(existing, freshCash);
          if (reconciled) {
            if (reconciled.newCashAmount !== existing.newCashAmount) {
              alerts = alerts.map((a) => (a.id === existing.id ? reconciled : a));
              changed = true;
            }
          } else {
            alerts = alerts.filter((a) => a.id !== existing.id);
            changed = true;
          }
        }
        const increase = detectNewCash(previousCash, freshCash);
        if (increase !== null) {
          const current = alerts.find((a) => a.brokerId === id);
          const alert: CashAlert = current
            ? { ...current, detectedAt: now }
            : {
                id: `cash-${id}-${Date.now().toString(36)}`,
                brokerId: id,
                brokerName: snapshot.brokerName,
                baselineCash: previousCash ?? freshCash - increase,
                newCashAmount: increase,
                totalCash: freshCash,
                detectedAt: now,
              };
          alerts = current
            ? alerts.map((a) => (a.id === current.id ? alert : a))
            : [...alerts, alert];
          set({ cashAlerts: alerts } as unknown as Partial<ByoeStoreState>);
          // Same notification path as drift alerts (see
          // driftSchedulerRuntime.ts): showToast raises the in-app
          // banner and fires the OS notification. The actionable
          // Deploy button lives on the Dashboard banner — toasts
          // carry no actions.
          get().showToast(
            `New cash in ${snapshot.brokerName}`,
            `$${alert.newCashAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} available to deploy. Open Smart Rebalance to review the deploy plan — no money moves until you approve it.`,
          );
        } else if (changed) {
          set({ cashAlerts: alerts } as unknown as Partial<ByoeStoreState>);
        }
      }
      // First successful connect for this server: reconcile against the
      // snapshot just fetched and surface the report. Nothing is applied.
      const reconciling = get().brokerAccounts.find((b) => b.id === id) ?? healthy;
      if (shouldAttemptFirstConnectReconcile(reconciling)) {
        const sourceName = `Live snapshot (${snapshot.brokerName})`;
        const alreadyAppliedKeys = get()
          .reconciliationHistory.filter((record) => record.sourceName === sourceName)
          .flatMap((record) => record.appliedKeys);
        const outcome = runFirstConnectReconcile({
          server: reconciling,
          snapshot,
          previousPositions,
          alreadyAppliedKeys,
        });
        if (outcome.outcome === 'ready') {
          set((s) => ({
            brokerAccounts: s.brokerAccounts.map((b) => (b.id === id ? outcome.server : b)),
            autoReconcileReport: outcome.report,
            autoReconcileError: null,
          }));
        } else if (outcome.outcome === 'error') {
          set((s) => ({
            brokerAccounts: s.brokerAccounts.map((b) => (b.id === id ? outcome.server : b)),
            autoReconcileError: {
              serverId: id,
              serverName: reconciling.name,
              message: outcome.error,
              at: new Date().toISOString(),
            },
          }));
        }
        saveCurrentState(get());
      }
      // Prices for targets the account does not hold yet, so an empty
      // portfolio can propose buys from cash. Fire-and-forget: the quote
      // refresh updates the plan when it lands.
      void get().refreshTargetQuotes(id);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      get().setMcpConnectionStatus(id, 'error', message);
      const failed = { ...server, lastSyncError: message };
      set((state) => ({ brokerAccounts: state.brokerAccounts.map((b) => (b.id === id ? failed : b)) }));
      saveCurrentState(get());
      return false;
    }
  },

  dismissAutoReconcile: (serverId) => {
    const state = get();
    const targetId =
      serverId ?? state.autoReconcileReport?.serverId ?? state.autoReconcileError?.serverId;
    if (!targetId) return;
    const server = state.brokerAccounts.find((b) => b.id === targetId);
    set((s) => ({
      brokerAccounts: server
        ? s.brokerAccounts.map((b) => (b.id === targetId ? dismissFirstConnectReconcile(server) : b))
        : s.brokerAccounts,
      autoReconcileReport:
        s.autoReconcileReport?.serverId === targetId ? null : s.autoReconcileReport,
      autoReconcileError:
        s.autoReconcileError?.serverId === targetId ? null : s.autoReconcileError,
    }));
    saveCurrentState(get());
  },

  markAutoReconcileApplied: (serverId) => {
    const server = get().brokerAccounts.find((b) => b.id === serverId);
    if (!server) return;
    set((s) => ({
      brokerAccounts: s.brokerAccounts.map((b) =>
        b.id === serverId ? markFirstConnectReconcileApplied(server) : b,
      ),
      autoReconcileReport:
        s.autoReconcileReport?.serverId === serverId ? null : s.autoReconcileReport,
    }));
    saveCurrentState(get());
  },
});
