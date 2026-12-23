/** Orders slice: the placed-order log, open-order sync/polling, trade-store info, and backup/restore + CSV audit exports. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../../core/demo.js';
import { getMcpAdapter } from '../../../core/broker/mcpAdapterInstances.js';
import { DEFAULT_STATE, LocalStoreManager, AppStateData, applyBrokerSeed } from '../../../core/storage/localStore.js';
import { buildBackupData, type BackupTables, parseBackup, serializeBackup, summarizeBackup } from '../../../core/storage/backup.js';
import { ordersFillsCsv, rebalancePlansCsv } from '../../../core/storage/csvExport.js';
import { fetchStorageInfo, getTradeStore, getTradeStoreBackend } from '../../../core/storage/tradeStore.js';
import { isWorkingOrder, mergeExternalOrders, transitionOrder } from '../../../core/orders/orderLifecycle.js';
import { checkTradesAgainstQuotes } from '../../../core/orders/midpoint.js';
import { createOrderPoller, ORDER_POLL_INTERVAL_MS, type OrderPoller } from '../../../core/orders/orderPoller.js';
import type { BrokerOrder, OpenOrdersSyncResult } from '../../../core/types/orders.js';
import { OPEN_ORDER_TOOL_CANDIDATES, isDataSourceConnection } from '../../../core/types/broker.js';
import { buildAppStateData, hydrateOrdersFromTradeStore, persistOrdersToTradeStore } from '../storePersistence.js';
import { migrateSnapshotsLots } from '../../../core/rebalancing/taxLots.js';
import type { ByoeStoreState } from '../types.js';

export type OrdersSlice = Pick<ByoeStoreState, 'orders' | 'orderSync' | 'orderPolling' | 'tradeStoreBackend' | 'storageInfo' | 'checkMidpointForTrades' | 'refreshStorageInfo' | 'exportBackupJson' | 'exportOrdersFillsCsv' | 'exportRebalancePlansCsv' | 'exportOrdersAndPlansCsvs' | 'restoreBackupJson' | 'startOrderPolling' | 'stopOrderPolling' | 'syncOpenOrders' | 'cancelOrder'>;

// The background order poller (feature #5). Module-level so start/stop
// survive across store reads; the store mirrors its status in orderPolling.
let orderPoller: OrderPoller | null = null;

export const createOrdersSlice: StateCreator<ByoeStoreState, [], [], OrdersSlice> = (set, get) => ({
  orders: [],

  orderSync: {},

  orderPolling: { active: false, intervalMs: ORDER_POLL_INTERVAL_MS, lastPolledAt: null },

  tradeStoreBackend: getTradeStoreBackend(),

  storageInfo: null,

  checkMidpointForTrades: async (serverId, trades) => { if (isDemoMode()) return checkTradesAgainstQuotes(trades, async () => null);
    const server = get().brokerAccounts.find((b) => b.id === serverId);
    if (!server || server.type !== 'mcp') {
      // No MCP broker to ask for quotes: every trade is reported as unknown,
      // so the order is never blocked on a guess.
      return checkTradesAgainstQuotes(trades, async () => null);
    }
    const adapter = getMcpAdapter(server);
    return checkTradesAgainstQuotes(trades, (symbol) => adapter.fetchQuote(symbol));
  },

  refreshStorageInfo: async () => {


    set({ storageInfo: await fetchStorageInfo() });


  },

  exportBackupJson: async () => {


    const tables = await getTradeStore().exportBackup();


    return serializeBackup(buildBackupData(tables, buildAppStateData(get())));


  },

  exportOrdersFillsCsv: async (tables?: BackupTables) => {
    const backup = tables ?? (await getTradeStore().exportBackup());
    return ordersFillsCsv(backup.orders, backup.fills, backup.costBasis);
  },

  exportRebalancePlansCsv: async (tables?: BackupTables) => {
    const backup = tables ?? (await getTradeStore().exportBackup());
    return rebalancePlansCsv(backup.plans, backup.orders, backup.fills);
  },

  // Both CSV exports share one exportBackup() read instead of each doing
  // a full database read of its own.

  exportOrdersAndPlansCsvs: async () => {
    const tables = await getTradeStore().exportBackup();
    return {
      ordersFillsCsv: ordersFillsCsv(tables.orders, tables.fills, tables.costBasis),
      rebalancePlansCsv: rebalancePlansCsv(tables.plans, tables.orders, tables.fills),
    };
  },

  restoreBackupJson: async (text) => { if (isDemoMode()) throw new Error(DEMO_DISABLED_MESSAGE);


    // Validate first: a bad file must not touch the database or local state.


    const data = parseBackup(text);


    await getTradeStore().restoreBackup(data.tables);


    const localState: AppStateData = { ...DEFAULT_STATE, ...data.localState };

    // Backup validation rebuilds positions from known fields only, so it
    // drops `lots` (and the tax settings, which it does not validate):
    // a restored backup therefore loads with lots synthesised from the
    // average cost basis — the same migration as the state load path —
    // and the tax settings fall back to their defaults. Lot detail in a
    // backup is lost until backup.ts validates lots (see the Tax report
    // notes); the average basis — and so every realised-gain total —
    // stays exact.
    // Seed rules apply to restores too: an old backup must not
    // resurrect retired seeded entries (the local Alpaca entry, the
    // TickerInside broker card) that the upgrade already pruned.
    const restoredState: AppStateData = applyBrokerSeed({
      ...localState,
      snapshots: migrateSnapshotsLots(localState.snapshots),
      taxRealizedGains: localState.taxRealizedGains ?? [],
    });

    // A restore replaces ALL local data by explicit user action, so it
    // also clears a core-state corruption block (M1): the corrupt blob
    // is about to be overwritten by the restored state.
    LocalStoreManager.clearSaveBlock();

    set({

      coreStateError: null,

      coreStateHydrated: true,

      recipes: localState.recipes,


      activeRecipeId: localState.activeRecipeId ?? undefined,


      brokerAccounts: restoredState.brokerAccounts,


      snapshots: restoredState.snapshots,


      sleeves: localState.sleeves,


      washSaleRecentPurchases: localState.washSaleRecentPurchases,


      reconciliationHistory: localState.reconciliationHistory,

      taxRealizedGains: restoredState.taxRealizedGains ?? [],

      lotSelectionMethod: localState.settings.lotSelectionMethod ?? 'fifo',

      assumedMarginalTaxRatePercent: localState.settings.assumedMarginalTaxRatePercent ?? 22,


      autoReconcileReport: localState.firstConnectReconcileReport,


    });


    LocalStoreManager.saveState(restoredState);


    const orders = await hydrateOrdersFromTradeStore();


    set({ orders });


    return summarizeBackup(data);


  },

  startOrderPolling: () => { if (isDemoMode()) return;
    if (orderPoller?.active) return;
    orderPoller = createOrderPoller({
      intervalMs: ORDER_POLL_INTERVAL_MS,
    getTargets: () =>
      get()
      // Data sources have no orders and are never polled.
      .brokerAccounts.filter((b) => b.type === 'mcp' && !isDataSourceConnection(b))
      .map((b) => ({
        serverId: b.id,
        connected: getMcpAdapter(b).isConnected(),
        hasOpenOrders: get().orders.some((o) => o.brokerServerId === b.id && isWorkingOrder(o)),
      })),
    // Skip ticks while the app is hidden; the poller still runs a full
    // discovery sync at least once per hour or every 10th tick. There is
    // no market-hours source in the codebase, so isMarketOpen is left
    // unwired (the poller supports it for a future market-hours feed).
    isHidden: () => typeof document !== 'undefined' && document.hidden,
      syncServer: (serverId) => get().syncOpenOrders(serverId, { connectIfNeeded: false }),
      onPollComplete: (polledAt) => {
        set((state) => ({ orderPolling: { ...state.orderPolling, lastPolledAt: polledAt } }));
      },
    });
    orderPoller.start();
    set((state) => ({ orderPolling: { ...state.orderPolling, active: true } }));
    void orderPoller.pollNow();
  },

  stopOrderPolling: () => {
    orderPoller?.stop();
    orderPoller = null;
    set((state) => ({ orderPolling: { ...state.orderPolling, active: false } }));
  },

  syncOpenOrders: async (id, options) => { if (isDemoMode()) return null;
    const server = get().brokerAccounts.find((b) => b.id === id);
    if (!server || server.type !== 'mcp' || isDataSourceConnection(server)) return null;
    set((state) => ({
      orderSync: {
        ...state.orderSync,
        [id]: {
          status: 'syncing',
          lastSyncedAt: state.orderSync[id]?.lastSyncedAt ?? null,
          lastError: null,
          toolName: state.orderSync[id]?.toolName ?? null,
          supported: state.orderSync[id]?.supported ?? null,
        },
      },
    }));
    const syncedAt = new Date().toISOString();
    const fail = (reason: string, unsupported: boolean): OpenOrdersSyncResult => {
      set((state) => ({
        orderSync: {
          ...state.orderSync,
          [id]: { status: unsupported ? 'unsupported' : 'error', lastSyncedAt: syncedAt, lastError: reason, toolName: null, supported: false },
        },
      }));
      return { supported: false, toolName: null, orders: [], syncedAt, reason };
    };
    try {
      const adapter = getMcpAdapter(server);
      if (!adapter.isConnected()) {
        // Polling must not connect a server by itself: skip it instead.
        if (options?.connectIfNeeded === false) return null;
        const connected = await get().connectMcpServer(id);
        if (!connected) return fail('Could not connect to the broker server to fetch open orders.', false);
      }
      const brokerOrders: BrokerOrder[] = await adapter.fetchOpenOrders();
      const toolName =
        adapter.getDiscoveredOrderTools().find((tool) => OPEN_ORDER_TOOL_CANDIDATES.includes(tool)) ?? null;
      const merged = mergeExternalOrders(get().orders, brokerOrders, id, syncedAt);
      set((state) => ({
        orders: merged.orders,
        orderSync: {
          ...state.orderSync,
          [id]: { status: 'ok', lastSyncedAt: syncedAt, lastError: null, toolName, supported: true },
        },
      }));
      void persistOrdersToTradeStore([...merged.added, ...merged.updated]);
      return { supported: true, toolName, orders: brokerOrders, syncedAt, reason: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Open-order sync failed.';
      return fail(message, /does not expose an open-orders tool/i.test(message));
    }
  },

  cancelOrder: async (orderId) => { if (isDemoMode()) return { ok: false, message: DEMO_DISABLED_MESSAGE };
    const order = get().orders.find((o) => o.id === orderId);
    if (!order) return { ok: false, message: 'Order not found.' };
    if (order.status !== 'pending' && order.status !== 'partially-filled') {
      return { ok: false, message: 'Only a working (pending) order can be cancelled.' };
    }
    if (!order.brokerOrderId) {
      return { ok: false, message: 'This order has no broker order id, so it cannot be cancelled at the broker.' };
    }
    const server = order.brokerServerId
      ? get().brokerAccounts.find((b) => b.id === order.brokerServerId)
      : undefined;
    if (!server || server.type !== 'mcp') {
      return { ok: false, message: 'The broker server for this order is not available.' };
    }
    const adapter = getMcpAdapter(server);
    if (!adapter.supportsCancelOrder()) {
      return { ok: false, message: 'This server does not expose a cancel-order tool, so the order cannot be cancelled from BYOE.' };
    }
    const ok = await adapter.cancelOrder(order.brokerOrderId);
    if (!ok) {
      return { ok: false, message: 'The broker did not confirm the cancellation. Check the broker directly.' };
    }
    const cancelled = transitionOrder(order, 'cancelled');
    set((state) => ({ orders: state.orders.map((o) => (o.id === orderId ? cancelled : o)) }));
    void persistOrdersToTradeStore([cancelled]);
    return { ok: true };
  },
});
