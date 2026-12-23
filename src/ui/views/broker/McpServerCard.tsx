import React from 'react';
import { Pencil, Plug, PlugZap, RefreshCw, Trash2 } from 'lucide-react';
import { useByoeStore } from '../../store/useByoeStore.js';
import { getSleeveBrokerIds } from '../../../core/rebalancing/sleeves.js';
import { describeMcpServer } from '../../../core/broker/mcpRegistry.js';
import { isDemoMode } from '../../../core/demo.js';
import { shouldAutoReconnect } from '../../../core/broker/autoReconnect.js';
import {
  getTradingCapability,
  isDataSourceConnection,
  isDryRunEnabled,
} from '../../../core/types/broker.js';
import type { BrokerConnectionConfig } from '../../../core/types/broker.js';
import { formatDateTime } from '../../components/format.js';
import { formatCurrency, statusLabel } from './brokerConnectShared.js';

// One MCP server card (Connection/Info tabs, snapshot, actions) from
// BrokerConnectView. Per-server store data is selected here; the view
// passes the shared busy/tab state and the server action handlers.
interface McpServerCardProps {
  server: BrokerConnectionConfig;
  busy: string | null;
  syncingServerId: string | null;
  mcpTabFor: (id: string) => 'connection' | 'info';
  setMcpCardTab: React.Dispatch<React.SetStateAction<Record<string, 'connection' | 'info'>>>;
  setDryRunTarget: (server: BrokerConnectionConfig | null) => void;
  onConnect: (server: BrokerConnectionConfig) => void;
  onTest: (server: BrokerConnectionConfig) => void;
  onDisconnect: (server: BrokerConnectionConfig) => void;
  onRefresh: (server: BrokerConnectionConfig) => void;
  onSyncOrders: (id: string) => Promise<void>;
  onEdit: (server: BrokerConnectionConfig) => Promise<void>;
  onDelete: (server: BrokerConnectionConfig) => Promise<void>;
}

export const McpServerCard: React.FC<McpServerCardProps> = ({
  server,
  busy,
  syncingServerId,
  mcpTabFor,
  setMcpCardTab,
  setDryRunTarget,
  onConnect,
  onTest,
  onDisconnect,
  onRefresh,
  onSyncOrders,
  onEdit,
  onDelete,
}) => {
  const sleeves = useByoeStore((s) => s.sleeves);
  const activeBrokerId = useByoeStore((s) => s.activeBrokerId);
  const snapshots = useByoeStore((s) => s.snapshots);
  const mcpConnectionStatus = useByoeStore((s) => s.mcpConnectionStatus);
  const mcpConnectionErrors = useByoeStore((s) => s.mcpConnectionErrors);
  const orders = useByoeStore((s) => s.orders);
  const orderSync = useByoeStore((s) => s.orderSync);
  const setMcpServerReconnectOnLaunch = useByoeStore((s) => s.setMcpServerReconnectOnLaunch);
  const isAnyBusy = (serverId: string) => busy !== null && busy.startsWith(serverId + ':');
              const status = mcpConnectionStatus[server.id] ?? 'disconnected';
              const error = mcpConnectionErrors[server.id];
              const isBusy = (action: string) => busy === `${server.id}:${action}`;
              const isActive = server.id === activeBrokerId;
              const assignedSleeves = sleeves.filter((sleeve) => getSleeveBrokerIds(sleeve).includes(server.id));
    const cardTab = mcpTabFor(server.id);
    const cardSnapshot = snapshots[server.id];
  return (
                <div key={server.id} id={`mcp-server-${server.id}`} className="border border-surface-border rounded-xl p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-text-primary">{server.name}</span>
                        {isActive && (
                          <span className="text-xs font-medium rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 px-2 py-0.5">Active</span>
                        )}
                        {server.tradingMode === 'paper' && (
                          <span className="text-xs font-medium rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 px-2 py-0.5">Paper trading</span>
                        )}
                        {server.tradingMode === 'live' && (
                          <span className="text-xs font-medium rounded-full bg-red-500/10 text-red-700 dark:text-red-300 px-2 py-0.5">Live trading</span>
                        )}
                        <span className="text-xs rounded-full bg-surface-elevated text-text-muted px-2 py-0.5">
                          {server.transport === 'stdio'
                            ? 'stdio'
                            : server.transport === 'sse'
                              ? 'SSE'
                              : 'Streamable HTTP'}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-medium rounded-full px-2 py-0.5 ${
                            status === 'connected'
                              ? 'bg-emerald-500/10 text-emerald-700'
                              : status === 'error'
                                ? 'bg-red-500/10 text-red-700'
                                : 'bg-surface-elevated text-text-muted'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full ${
                              status === 'connected'
                                ? 'bg-emerald-500'
                                : status === 'error'
                                  ? 'bg-red-500'
                                  : 'bg-surface-muted'
                            }`}
                          />
                          {statusLabel(status)}
                        </span>
                      </div>
                      {(server.accountFilter || server.lastConnected) && (
                        <p className="text-xs text-text-muted mt-1">
                          {server.accountFilter ? `Account filter: ${server.accountFilter}` : ''}
                          {server.accountFilter && server.lastConnected ? ' · ' : ''}{server.lastConnected ? `Last connected ${formatDateTime(server.lastConnected)}` : ''}
                        </p>
                      )}
                      {status === 'error' && error && (
                        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2 mt-2">{error}</p>
                      )}
        <div role="tablist" aria-label={`${server.name} sections`} className="mt-3 flex gap-1 border-b border-surface-border">
          <button
            type="button"
            role="tab"
            aria-selected={cardTab === 'connection'}
            onClick={() => setMcpCardTab((prev) => ({ ...prev, [server.id]: 'connection' }))}
            className={cardTab === 'connection' ? 'border-b-2 border-emerald-500 px-3 py-1.5 text-sm font-semibold text-text-primary' : 'px-3 py-1.5 text-sm font-medium text-text-muted hover:text-text-primary'}
            >
            Connection
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={cardTab === 'info'}
            onClick={() => setMcpCardTab((prev) => ({ ...prev, [server.id]: 'info' }))}
            className={cardTab === 'info' ? 'border-b-2 border-emerald-500 px-3 py-1.5 text-sm font-semibold text-text-primary' : 'px-3 py-1.5 text-sm font-medium text-text-muted hover:text-text-primary'}
            >
            Info
          </button>
        </div>
        {(cardTab === 'info' || !isDataSourceConnection(server)) && (<div className="mt-3 space-y-2 rounded-lg border border-surface-border bg-surface-elevated p-3 text-sm text-text-secondary">
          {cardTab === 'info' && (<>
            <p className="text-sm text-text-muted font-mono break-all mt-1">{describeMcpServer(server)}</p>
            {server.notes && <p className="text-sm text-text-muted mt-1">{server.notes}</p>}
            <p className="text-xs text-text-muted mt-1">
              {server.requiresAuth ? (server.transport === 'stdio' ? 'Requires API keys (env vars) · ' : 'Requires OAuth sign-in · ') : ''}
              {server.supportsFractional ? 'Fractional shares' : 'Whole shares only'}
            </p>
            {server.requiresAuth && server.transport !== 'stdio' && (
              <p className="text-xs text-text-muted mt-1">
                Connecting opens {server.name}&apos;s sign-in page in your browser — sign in there, then return to the app.
              </p>
            )}
            <p className="text-xs text-text-muted mt-1">
              Strategies on this broker:{' '}
              {assignedSleeves.length > 0
                ? assignedSleeves.map((sleeve) => sleeve.name).join(', ')
                : 'None yet — assign a strategy to this broker in the Rebalance tab.'}
            </p>
          </>)}
          {!isDataSourceConnection(server) && (
          <div className="flex flex-wrap items-center gap-2">
            {cardTab === 'info' && (<><span className="font-semibold text-text-primary">Dry-run mode:</span>
            <span>{isDryRunEnabled(server) ? 'ON — orders are simulated, nothing is placed' : 'OFF — real orders can be placed'}</span></>)}
            {cardTab === 'connection' && (<><button
              type="button"
              onClick={() => setDryRunTarget(server)}
              disabled={isBusy('dryrun')}
              className="ml-auto rounded-lg border border-surface-border bg-surface-card px-2 py-1 text-xs font-semibold text-text-secondary hover:bg-surface-hover disabled:opacity-50"
            >
              {isDryRunEnabled(server) ? 'Turn dry-run off' : 'Turn dry-run on'}
            </button></>)}
          </div>
          )}
        {cardTab === 'info' && isDataSourceConnection(server) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-text-primary">Holdings data only:</span>
            <span>No account, no orders, no dry-run. Holdings are fetched on demand when copying ETFs.</span>
          </div>
        )}
          {cardTab === 'info' && (<div>
            <span className="font-semibold text-text-primary">Trading: </span>
            {server.discoveredOrderTools === undefined || server.discoveredOrderTools === null ? (
              <span>Not yet discovered — connect to this server to see whether it can trade.</span>
            ) : (
              <span>{getTradingCapability(server.discoveredOrderTools).reason}</span>
            )}
          </div>)}
          {cardTab === 'connection' && !isDataSourceConnection(server) && (<>
          <div>
            <span className="font-semibold text-text-primary">Last successful sync: </span>
            <span>{server.lastSyncAt ? formatDateTime(server.lastSyncAt) : 'Never synced — no successful snapshot yet, so this server is not shown as healthy.'}</span>
          </div>
          <div>
            <span className="font-semibold text-text-primary">Last error: </span>
            <span>{server.lastSyncError ?? 'None recorded'}</span>
          </div>
          <div>
            <span className="font-semibold text-text-primary">Snapshot account: </span>
            <span>
              {server.lastSnapshotAccountId
                ? server.lastSnapshotAccountName
                  ? server.lastSnapshotAccountName + ' (' + server.lastSnapshotAccountId + ')'
                  : server.lastSnapshotAccountId
                : 'No snapshot yet'}
            </span>
          </div>
          </>)}
          {cardTab === 'info' && !isDryRunEnabled(server) && !server.tradingConfirmed && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-amber-900">
              Warning: dry-run is OFF for this server, but the first real order has not been confirmed yet. The first real order will ask for confirmation before it is sent — it will not be sent silently.
            </p>
          )}
          {cardTab === 'info' && !isDryRunEnabled(server) && server.tradingConfirmed && (
            <p className="text-amber-900 dark:text-amber-300">Real trading was confirmed for this server. Turn dry-run back on to simulate orders again.</p>
          )}
{cardTab === 'connection' && !isDataSourceConnection(server) && server.type === 'mcp' && (
  <div className="mt-3 rounded-xl border border-surface-border bg-surface-elevated p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-sm font-bold text-text-primary">Open orders</h4>
      <button
        type="button"
        onClick={() => void onSyncOrders(server.id)}
        disabled={syncingServerId === server.id}
        className="rounded-lg border border-surface-border bg-surface-card px-2 py-1 text-xs font-semibold text-text-secondary hover:bg-surface-hover disabled:opacity-50"
      >
        {syncingServerId === server.id ? 'Syncing…' : 'Sync open orders'}
      </button>
    </div>
    {(() => {
      const sync = orderSync[server.id];
      const serverOrders = orders.filter((o) => o.brokerServerId === server.id);
      const externalCount = serverOrders.filter((o) => o.origin === 'external').length;
      if (!sync || sync.status === 'idle') {
        return <p className="mt-1 text-xs text-text-muted">Open orders have not been synced for this server yet. Sync to count orders placed outside BYOE toward your holdings.</p>;
      }
      if (sync.status === 'syncing') {
        return <p className="mt-1 text-xs text-text-muted">Syncing open orders…</p>;
      }
      if (sync.status === 'unsupported') {
        return <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Open orders unknown for this server: it does not expose an open-orders tool, so BYOE cannot confirm there are no open orders.</p>;
      }
      if (sync.status === 'error') {
        return <p className="mt-1 text-xs text-red-700 dark:text-red-300">Open-order sync failed: {sync.lastError ?? 'unknown error'}</p>;
      }
      return (
        <p className="mt-1 text-xs text-text-muted">
          Last synced {sync.lastSyncedAt ? formatDateTime(sync.lastSyncedAt) : 'never'}{sync.toolName ? ` via ${sync.toolName}` : ''} — {serverOrders.length} open order{serverOrders.length === 1 ? '' : 's'} for this server{externalCount > 0 ? `, ${externalCount} placed outside BYOE` : ''}.
        </p>
      );
    })()}
  </div>
)}
        </div>
        )}
        {cardTab === 'connection' && isDataSourceConnection(server) && (
          <div className="mt-3 space-y-2 rounded-lg border border-surface-border bg-surface-elevated p-3 text-sm text-text-secondary">
            <p>
              <span className="font-semibold text-text-primary">Endpoint: </span>
              <span className="font-mono break-all">{describeMcpServer(server)}</span>
            </p>
            <p>Holdings data only: No account, no orders, no dry-run. Holdings are fetched on demand when copying ETFs.</p>
            <p>
              <span className="font-semibold text-text-primary">Connection: </span>
              {statusLabel(status)}
              {status !== 'connected' && ' — use Test below to check this endpoint.'}
            </p>
          </div>
        )}
        {cardTab === 'connection' && cardSnapshot && (
          <div className="rounded-xl border border-surface-border bg-surface-card p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-sm font-bold text-text-primary">Snapshot</h4>
              <span className="text-xs text-text-muted">Updated {formatDateTime(cardSnapshot.lastUpdated)}</span>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-3">
              <div>
                <p className="text-xs text-text-muted">Total value</p>
                <p className="font-semibold text-text-primary">{formatCurrency(cardSnapshot.totalAccountValue)}</p>
              </div>
              <div>
                <p className="text-xs text-text-muted">Invested</p>
                <p className="font-semibold text-text-primary">{formatCurrency(cardSnapshot.totalInvestedEquity)}</p>
              </div>
              <div>
                <p className="text-xs text-text-muted">Cash</p>
                <p className="font-semibold text-text-primary">{formatCurrency(cardSnapshot.totalCash)}</p>
              </div>
            </div>
            <ul className="mt-2 space-y-1">
              {cardSnapshot.positions.map((position) => (
                <li key={position.symbol} className="flex justify-between text-sm text-text-secondary">
                  <span>
                    {position.symbol} · {position.quantity}
                  </span>
                  <span>{formatCurrency(position.currentValue)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-text-muted">
              Settled cash {formatCurrency(cardSnapshot.settledCash)} · Unsettled{' '}
              {formatCurrency(cardSnapshot.unsettledCash)}
            </p>
          </div>
        )}

                    </div>
                  </div>
                  {cardTab === 'connection' && (<div className="mt-3 flex flex-wrap gap-2">
                    {status === 'connected' ? (
                      <>
                        {!isDataSourceConnection(server) && (
                        <button onClick={() => onRefresh(server)} disabled={isBusy('refresh')} className="inline-flex items-center gap-1 rounded-lg border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50">
                          <RefreshCw className="w-4 h-4" /> Refresh
                        </button>
                        )}
                        <button onClick={() => onDisconnect(server)} disabled={isBusy('disconnect')} className="inline-flex items-center gap-1 rounded-lg border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50">
                          <Plug className="w-4 h-4" /> Disconnect
                        </button>
                      </>
                    ) : (
                      <button onClick={() => onConnect(server)} disabled={isDemoMode() || isBusy('connect')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-sm font-medium text-slate-950 hover:opacity-90 disabled:opacity-50">
                        <PlugZap className="w-4 h-4" /> {isBusy('connect') ? 'Connecting…' : 'Connect'}
                      </button>
                    )}
                    <button onClick={() => onTest(server)} disabled={isDemoMode() || isBusy('test')} className="rounded-lg border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50">
                      Test
                    </button>
{isActive && (<span className="self-center text-xs text-text-muted">Already active</span>)}
                    <button onClick={() => void onEdit(server)} disabled={isDemoMode() || isAnyBusy(server.id)} className="inline-flex items-center gap-1 rounded-lg border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50" aria-label={`Edit ${server.name}`}>
                      <Pencil className="w-4 h-4" /> Edit
                    </button>
                    <button onClick={() => void onDelete(server)} disabled={isDemoMode() || isBusy('delete')} className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300 px-3 py-1.5 text-sm hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50" aria-label={`Delete ${server.name}`}>
                      <Trash2 className="w-4 h-4" /> Delete
                    </button>
      <label className="flex basis-full cursor-pointer items-start gap-2 pt-1 text-sm text-text-secondary">
        <input
          type="checkbox"
          checked={shouldAutoReconnect(server)}
          onChange={(e) => setMcpServerReconnectOnLaunch(server.id, e.target.checked)}
          className="mt-0.5"
        />
        <span>
          Reconnect on launch
          <span className="block text-xs text-text-muted">
            Reconnects this server automatically when the app starts, using its saved sign-in. It never opens a browser sign-in.
          </span>
        </span>
      </label>
                  </div>)}
                </div>
  );
};
