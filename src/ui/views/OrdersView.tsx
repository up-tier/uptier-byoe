import React, { useMemo, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { formatDateTime, formatMoney as formatMoneyUsd } from '../components/format.js';
import { storageInfoLabel, tradeStoreBackendLabel } from '../../core/storage/tradeStore.js';

import { CANCEL_ORDER_TOOL_CANDIDATES, isDataSourceConnection } from '../../core/types/broker.js';
import type { BrokerConnectionConfig } from '../../core/types/broker.js';
import type { OrderStatus, PlacedOrder } from '../../core/types/orders.js';


type StatusFilter = 'all' | OrderStatus;

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'partially-filled', label: 'Partially filled' },
  { id: 'placed', label: 'Placed' },
  { id: 'filled', label: 'Filled' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'expired', label: 'Expired' },
  { id: 'failed', label: 'Failed' },
];

const STATUS_STYLES: Record<OrderStatus, string> = {
  planned: 'bg-surface-elevated text-text-muted',
    placed: 'bg-sky-100 text-sky-800',
  pending: 'bg-amber-100 text-amber-800',
  'partially-filled': 'bg-amber-100 text-amber-800',
  filled: 'bg-emerald-100 text-emerald-800',
  cancelled: 'bg-surface-hover text-text-muted',
  expired: 'bg-surface-hover text-text-muted',
  failed: 'bg-red-100 text-red-800',
};


function formatMoney(value: number | null): string {
  return value === null || value === undefined ? '—' : formatMoneyUsd(value);
}

/** True when the server is known to expose a cancel tool, false when it is
 * known not to, null when its tools have not been discovered yet. */
function serverCanCancel(server: BrokerConnectionConfig | undefined): boolean | null {
  if (!server) return false;
  if (!server.discoveredOrderTools) return null;
  return server.discoveredOrderTools.some((tool) => CANCEL_ORDER_TOOL_CANDIDATES.includes(tool));
}

export const OrdersView: React.FC = () => {
  useByoeStore((s) => s.orders);
    useByoeStore((s) => s.activeBrokerId);
  const { orders, activeBrokerId } = useByoeStore.getState();  
  const orderSync = useByoeStore((s) => s.orderSync);
  const orderPolling = useByoeStore((s) => s.orderPolling);
  const brokerAccounts = useByoeStore((s) => s.brokerAccounts);
  const syncOpenOrders = useByoeStore((s) => s.syncOpenOrders);
  const cancelOrder = useByoeStore((s) => s.cancelOrder);
  const tradeStoreBackend = useByoeStore((s) => s.tradeStoreBackend);
  const storageInfo = useByoeStore((s) => s.storageInfo);
  const coreStateStorageMode = useByoeStore((s) => s.coreStateStorageMode);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelMessage, setCancelMessage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
const [tickerFilter, setTickerFilter] = useState('');
const [orderSort, setOrderSort] = useState<'newest' | 'ticker' | 'largest'>('newest');

  // Data sources (e.g. a manually registered holdings feed) have no
  // orders: they never belong in the open-orders sync list or its
  // "open orders unknown" warnings.
  const mcpServers = useMemo(
    () => brokerAccounts.filter((b) => b.type === 'mcp' && !isDataSourceConnection(b)),
    [brokerAccounts],
  );
  const serverById = useMemo(
    () => new Map(brokerAccounts.map((b) => [b.id, b])),
    [brokerAccounts],
  );
  const brokerOrders = useMemo(
        () => (activeBrokerId ? orders.filter((o) => o.brokerServerId === activeBrokerId) : orders),
    [orders, activeBrokerId],
      );
  const visibleOrders = useMemo(() => {
  const sorted = [...brokerOrders].sort((a, b) => b.placedAt.localeCompare(a.placedAt));
  const byStatus = statusFilter === 'all' ? sorted : sorted.filter((o) => o.status === statusFilter);
  const query = tickerFilter.trim().toUpperCase();
  const filtered = query ? byStatus.filter((o) => o.symbol.toUpperCase().includes(query)) : byStatus;
  if (orderSort === 'ticker') return [...filtered].sort((a, b) => a.symbol.localeCompare(b.symbol));
  if (orderSort === 'largest') return [...filtered].sort((a, b) => b.quantity * (b.limitPrice ?? 0) - a.quantity * (a.limitPrice ?? 0));
  return filtered;
}, [brokerOrders, statusFilter, tickerFilter, orderSort]);
  const workingCount = useMemo(
    () => brokerOrders.filter((o) => o.status === 'pending' || o.status === 'partially-filled').length,
    [brokerOrders],
  );


  const handleSyncAll = async () => {
    if (syncing || mcpServers.length === 0) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const results = await Promise.all(mcpServers.map((server) => syncOpenOrders(server.id)));
      const synced = results.filter((r) => r?.supported).length;
      const unsupported = results.filter((r) => r && !r.supported).length;
      setSyncMessage(
        `Synced ${synced} of ${mcpServers.length} broker server${mcpServers.length === 1 ? '' : 's'}${unsupported > 0 ? `; ${unsupported} expose no open-orders tool, so their open orders are unknown` : ''}.`,
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleCancel = async (order: PlacedOrder) => {
    if (cancellingId) return;
    setCancellingId(order.id);
    try {
      const result = await cancelOrder(order.id);
      setCancelMessage(
        result.ok
          ? `Order ${order.symbol} cancelled at the broker.`
          : (result.message ?? 'Cancellation failed.'),
      );
    } finally {
      setCancellingId(null);
      setConfirmingId(null);
    }
  };

  return (
    <div className="space-y-6">
          
      <div>
        <h2 className="text-xl font-bold text-text-primary">Orders</h2>
        <p className="text-sm text-text-muted mt-1">
          Every order BYOE places — and every open order the broker reports — in one place. Placed is not
          filled: an order sits pending until the broker fills it, and holdings only change on a fill.
        </p>
        <p className="mt-2 text-xs text-text-muted">
          Order log: {tradeStoreBackendLabel(tradeStoreBackend)}. {storageInfo ? storageInfoLabel(storageInfo) : 'Checking storage encryption…'}
          <span className="block">
            App state (recipes, broker registrations, snapshots, settings): {coreStateStorageMode === 'encrypted'
              ? 'Encrypted at rest (AES-256-GCM; the key is held in the OS keychain via the secure vault).'
              : 'Not encrypted at rest — the OS keychain is unavailable on this machine (or this is the web preview).'}
          </span>
      <span className="mt-1 block text-xs text-text-muted">
        {orderPolling.active
          ? `Polling open orders every ${Math.round(orderPolling.intervalMs / 1000)}s${orderPolling.lastPolledAt ? ` - last poll ${new Date(orderPolling.lastPolledAt).toLocaleTimeString()}` : ' - no poll yet'}.`
          : 'Order polling is off - open orders update when you sync.'}
      </span>
        </p>
      </div>

      {mcpServers.map((server) => {
        const sync = orderSync[server.id];
        if (!sync || sync.status === 'ok' || sync.status === 'syncing') return null;
        return (
          <div key={server.id} className="rounded-xl border border-amber-300 bg-amber-50 p-3">
            <p className="text-sm font-semibold text-amber-900">Open orders unknown for {server.name}</p>
            <p className="mt-1 text-xs text-amber-800">
              {sync.status === 'unsupported'
                ? 'This server does not expose an open-orders tool, so BYOE cannot confirm there are no open orders. Orders placed outside BYOE would not be counted toward your holdings.'
                : `Open-order sync failed: ${sync.lastError ?? 'unknown error'}.`}
            </p>
          </div>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleSyncAll()}
          disabled={syncing || mcpServers.length === 0} title={syncing ? 'Syncing open orders' : mcpServers.length === 0 ? 'Register a broker server first' : 'Sync open orders from brokers'} aria-disabled={syncing || mcpServers.length === 0}
          className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-600 disabled:opacity-50"
        >
          {syncing ? 'Syncing…' : 'Sync open orders from brokers'}
        </button>
        {mcpServers.length === 0 && (
          <span className="text-xs text-text-muted">No MCP broker servers registered yet.</span>
        )}
        {syncMessage && <span className="text-xs text-text-muted">{syncMessage}</span>}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {STATUS_FILTERS.map((filter) => (
          <button
            key={filter.id}
            type="button"
            onClick={() => setStatusFilter(filter.id)}
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              statusFilter === filter.id
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'bg-surface-elevated text-text-muted hover:bg-surface-hover'
            }`}
          >
            {filter.label}
          </button>
        ))}
        <span className="ml-auto self-center text-xs text-text-muted">
          {workingCount} working (pending) order{workingCount === 1 ? '' : 's'} · {brokerOrders.length} total
        </span>
      </div>

      {cancelMessage && (
        <p className="rounded-xl border border-surface-border bg-surface-elevated px-3 py-2 text-xs text-text-secondary">{cancelMessage}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="text-xs font-medium text-text-muted" htmlFor="orders-ticker-filter">Filter by ticker</label>
        <input id="orders-ticker-filter" value={tickerFilter} onChange={(e) => setTickerFilter(e.target.value.toUpperCase())} placeholder="e.g. AAPL" aria-label="Filter orders by ticker" className="w-32 rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-xs text-text-primary" />
        <label className="text-xs font-medium text-text-muted" htmlFor="orders-sort">Sort</label>
        <select id="orders-sort" value={orderSort} onChange={(e) => setOrderSort(e.target.value as 'newest' | 'ticker' | 'largest')} className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-xs text-text-primary">
          <option value="newest">Newest first</option>
          <option value="ticker">Ticker A-Z</option>
          <option value="largest">Largest first</option>
        </select>
        {(tickerFilter || statusFilter !== 'all') && (
          <button type="button" onClick={() => { setTickerFilter(''); setStatusFilter('all'); }} className="rounded-full border border-surface-border px-3 py-1 text-xs font-medium text-text-muted hover:bg-surface-hover">Clear filters</button>
        )}
      </div>
      {visibleOrders.length === 0 ? (
        <div className="rounded-2xl border border-surface-border bg-surface-card p-6 text-center">
          <h3 className="text-base font-semibold text-text-primary">No orders yet</h3>
          <p className="mt-2 text-sm text-text-muted">
            {brokerOrders.length === 0
              ? 'Place a rebalance from the Rebalance tab, or sync open orders from a broker to see orders placed outside BYOE.'
              : 'No orders match this filter.'}
          </p>
          {brokerOrders.length === 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('rebalance')}
              className="mt-4 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-600"
            >
              Go to Rebalance
            </button>
          )}
        {brokerOrders.length > 0 && (tickerFilter || statusFilter !== 'all') && (
          <button type="button" onClick={() => { setTickerFilter(''); setStatusFilter('all'); }} className="mt-4 rounded-xl border border-surface-border px-4 py-2 text-xs font-bold text-text-secondary hover:bg-surface-hover">
            Clear filters
          </button>
        )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-surface-border bg-surface-card">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-elevated text-text-muted border-b border-surface-border">
              <tr>
                <th className="px-4 py-3 font-semibold">Symbol</th>
                <th className="px-4 py-3 font-semibold">Side</th>
                <th className="px-4 py-3 font-semibold text-right">Qty</th>
                <th className="px-4 py-3 font-semibold text-right">Filled</th>
                <th className="px-4 py-3 font-semibold text-right">Limit</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Origin</th>
                <th className="px-4 py-3 font-semibold">Broker order</th>
                <th className="px-4 py-3 font-semibold">Placed</th>
                <th className="px-4 py-3 font-semibold text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-border text-text-secondary">
              {visibleOrders.map((order) => {
                const isWorking = order.status === 'pending' || order.status === 'partially-filled';
                const server = order.brokerServerId ? serverById.get(order.brokerServerId) : undefined;
                const canCancel = serverCanCancel(server);
                const confirming = confirmingId === order.id;
                return (
                  <tr key={order.id}>
                    <td className="px-4 py-3 font-mono font-bold text-text-primary">{order.symbol}</td>
                    <td className="px-4 py-3">
                      <span className={order.side === 'BUY' ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>
                        {order.side === 'BUY' ? 'Buy' : 'Sell'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{order.quantity}</td>
                    <td className="px-4 py-3 text-right font-mono">{order.filledQuantity}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(order.limitPrice)}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLES[order.status]}`}>
                        {order.status}
                      </span>
                      {order.dryRun && <span className="ml-1 text-[11px] text-text-muted">(dry run)</span>}
                    </td>
                    <td className="px-4 py-3">
                      {order.origin === 'byoe' ? 'BYOE' : 'External'}
                      {server ? <span className="block text-[11px] text-text-muted">{server.name}</span> : null}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">{order.brokerOrderId ?? '—'}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{formatDateTime(order.placedAt)}</td>
                    <td className="px-4 py-3 text-center">
                      {isWorking && !confirming && (
                        <button
                          type="button"
                          disabled={!order.brokerOrderId || cancellingId === order.id || canCancel === false}
                          onClick={() => setConfirmingId(order.id)}
                          title={
                            !order.brokerOrderId
                              ? 'This order has no broker order id, so it cannot be cancelled at the broker.'
                              : canCancel === false
                                ? 'This server does not expose a cancel-order tool.'
                                : 'Cancel this order at the broker'
                          }
                          className="rounded-lg border border-red-300 bg-red-50 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      )}
                      {isWorking && confirming && (
                        <span className="inline-flex flex-col gap-1">
                          <span className="text-[11px] text-text-muted">
                            Cancel this {order.origin === 'external' ? 'external ' : ''}order at the broker? This cannot be undone.
                          </span>
                          <span className="inline-flex gap-1 justify-center">
                            <button
                              type="button"
                              disabled={cancellingId === order.id}
                              onClick={() => void handleCancel(order)}
                              className="rounded-lg bg-red-600 px-2 py-1 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                            >
                              {cancellingId === order.id ? 'Cancelling…' : 'Yes, cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingId(null)}
                              className="rounded-lg border border-surface-border bg-surface-card px-2 py-1 text-xs font-semibold text-text-secondary"
                            >
                              Keep it
                            </button>
                          </span>
                        </span>
                      )}
                      {!isWorking && <span className="text-text-muted">—</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
