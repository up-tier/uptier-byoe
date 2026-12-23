import React, { useState } from 'react';
import { AlertTriangle, Cpu, Link2, Plus, ShieldCheck, X } from 'lucide-react';
import { useByoeStore } from '../store/useByoeStore.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { EmptyState } from '../components/primitives.js';
import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../core/demo.js';
import { isDataSourceConnection, isDryRunEnabled } from '../../core/types/broker.js';
import type { BrokerConnectionConfig } from '../../core/types/broker.js';
import { AutoReconcileBanners } from './broker/AutoReconcileBanners.js';
import { CsvImporter } from './broker/CsvImporter.js';
import { McpServerCard } from './broker/McpServerCard.js';
import { McpServerForm } from './broker/McpServerForm.js';
import { useMcpServerForm } from './broker/useMcpServerForm.js';
import { emptyForm, type BrokerViewNotice } from './broker/brokerConnectShared.js';

export const BrokerConnectView: React.FC = () => {
  const brokerAccounts = useByoeStore((s) => s.brokerAccounts);
  const removeMcpServer = useByoeStore((s) => s.removeMcpServer);
  const setMcpServerDryRun = useByoeStore((s) => s.setMcpServerDryRun);
  const connectMcpServer = useByoeStore((s) => s.connectMcpServer);
  const disconnectMcpServer = useByoeStore((s) => s.disconnectMcpServer);
  const testMcpServer = useByoeStore((s) => s.testMcpServer);
  const refreshMcpSnapshot = useByoeStore((s) => s.refreshMcpSnapshot);
  const syncOpenOrders = useByoeStore((s) => s.syncOpenOrders);
  const [notice, setNotice] = useState<BrokerViewNotice | null>(null);
  const serverForm = useMcpServerForm(setNotice);
  const {
    showForm,
    setShowForm,
    editingId,
    setEditingId,
    setForm,
    setFormErrors,
    startAdd,
    startEdit,
  } = serverForm;

  const [busy, setBusy] = useState<string | null>(null);
  const [deleteServer, setDeleteServer] = useState<BrokerConnectionConfig | null>(null);
  const [dryRunTarget, setDryRunTarget] = useState<BrokerConnectionConfig | null>(null);
const [syncingServerId, setSyncingServerId] = useState<string | null>(null);
  const [mcpCardTab, setMcpCardTab] = useState<Record<string, 'connection' | 'info'>>({});
  const mcpTabFor = (id: string) => mcpCardTab[id] ?? 'connection';
const handleSyncOrders = async (id: string) => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
  setSyncingServerId(id);
  try {
    await syncOpenOrders(id);
  } finally {
    setSyncingServerId(null);
  }
};

  const mcpServers = brokerAccounts.filter((b) => b.type === 'mcp');

  const handleDelete = async (server: BrokerConnectionConfig) => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
  setDeleteServer(server);
  };

  const runBusy = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const lastErrorFor = (id: string) => useByoeStore.getState().mcpConnectionErrors[id];

  const handleConnect = async (server: BrokerConnectionConfig) => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
      const ok = await connectMcpServer(server.id);
      if (!ok) {
        setNotice({
          kind: 'error',
          message: `Could not connect to ${server.name}: ${lastErrorFor(server.id) ?? 'unknown error'}`,
        });
        return;
      }
    if (isDataSourceConnection(server)) {
      setNotice({
        kind: 'success',
        message: `Connected to ${server.name}. Holdings data is fetched on demand when copying ETFs.`,
      });
      return;
    }
      const refreshed = await refreshMcpSnapshot(server.id);
      setNotice({
        kind: 'success',
        message: refreshed
          ? `Connected to ${server.name} and loaded its snapshot.`
          : `Connected to ${server.name}, but the snapshot could not be loaded.`,
      });
  };

  const handleTest = (server: BrokerConnectionConfig) => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
    runBusy(`${server.id}:test`, async () => {
      const ok = await testMcpServer(server.id);
      setNotice(
        ok
          ? { kind: 'success', message: `Test connection to ${server.name} succeeded.` }
          : {
              kind: 'error',
              message: `Test connection to ${server.name} failed: ${lastErrorFor(server.id) ?? 'unknown error'}`,
            },
      );
    });
  };

  const handleDisconnect = (server: BrokerConnectionConfig) =>
    runBusy(`${server.id}:disconnect`, async () => {
      await disconnectMcpServer(server.id);
      setNotice({ kind: 'success', message: `Disconnected ${server.name}.` });
    });

  const handleRefresh = (server: BrokerConnectionConfig) =>
    runBusy(`${server.id}:refresh`, async () => {
      const ok = await refreshMcpSnapshot(server.id);
      setNotice(
        ok
          ? { kind: 'success', message: `Snapshot refreshed for ${server.name}.` }
          : { kind: 'error', message: `Could not refresh the snapshot for ${server.name}.` },
      );
    });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-text-primary flex items-center gap-2">
          <Cpu className="w-6 h-6 text-emerald-700 dark:text-emerald-400" /> Broker Connections
        </h1>
        <p className="text-text-muted mt-1">
          Register MCP servers to connect brokerages, or import a brokerage CSV as a fallback. {isDemoMode() ? DEMO_DISABLED_MESSAGE : ''}
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${
            notice.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {notice.kind === 'error' && <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />}
          <span className="flex-1">{notice.message}</span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss message">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <AutoReconcileBanners />
      <div className="bg-surface-card border border-surface-border rounded-2xl p-5">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
            <ConfirmDialog open={deleteServer !== null} title="Delete MCP server?" confirmLabel="Delete" danger onConfirm={async () => { if (!deleteServer) return; setBusy(`${deleteServer.id}:delete`); await removeMcpServer(deleteServer.id); setBusy(null); setNotice({ kind: 'success', message: `Deleted ${deleteServer.name}.` }); if (editingId === deleteServer.id) { setEditingId(undefined); setShowForm(false); } setDeleteServer(null); }} onCancel={() => setDeleteServer(null)}>
              <p>{deleteServer ? `Delete the MCP server "${deleteServer.name}"? Its stored environment variables will also be deleted. This cannot be undone.` : 'Delete this MCP server?'}</p>
            </ConfirmDialog>
            <ConfirmDialog open={dryRunTarget !== null} title={dryRunTarget && isDryRunEnabled(dryRunTarget) ? 'Turn dry-run off?' : 'Turn dry-run on?'} confirmLabel={dryRunTarget && isDryRunEnabled(dryRunTarget) ? 'Turn dry-run off (go live)' : 'Turn dry-run on'} danger={!!(dryRunTarget && isDryRunEnabled(dryRunTarget))} onConfirm={async () => { if (!dryRunTarget) return; setBusy(`${dryRunTarget.id}:dryrun`); await setMcpServerDryRun(dryRunTarget.id, !isDryRunEnabled(dryRunTarget)); setBusy(null); setDryRunTarget(null); }} onCancel={() => setDryRunTarget(null)}>
              <p>{dryRunTarget && isDryRunEnabled(dryRunTarget) ? `Dry-run is ON for ${dryRunTarget.name}. Turning it off means Approve & Dispatch will place real live orders.` : dryRunTarget ? `Dry-run is OFF for ${dryRunTarget.name}. Turning it on means orders will be simulated and nothing will be placed.` : ''}</p>
            </ConfirmDialog>
            <Link2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400" /> MCP Servers
          </h2>
          <button
            disabled={isDemoMode()} onClick={startAdd}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-2 text-sm font-medium text-slate-950 hover:opacity-90"
          >
            <Plus className="w-4 h-4" /> Register MCP server
          </button>
        </div>
        <p className="text-sm text-text-muted mb-4">
          Each server is a remote MCP endpoint (Streamable HTTP or SSE) or a local stdio command.
          Robinhood is pre-registered as the first server, Alpaca (hosted, paper) as the second, and Moomoo as the third (paper-first). Connecting to Robinhood signs you in on
          Robinhood's own page and reads your accounts through its official Trading MCP server. Alpaca (hosted, paper) is paper trading by default: it runs on Alpaca's hosted server and signs in with OAuth.
          It needs no API keys and no local install. It trades on your Alpaca paper account, never live.
        </p>
        {mcpServers.length === 0 ? (
          <EmptyState title="No MCP servers registered yet" body="Register a broker server, or import a brokerage CSV as a fallback." actionLabel="Register a server" onAction={() => { setShowForm(true); setEditingId(undefined); setForm(emptyForm); setFormErrors([]); }} />
        ) : (
          <div className="space-y-3">
            {mcpServers.map((server) => (
            <McpServerCard
              key={server.id}
              server={server}
              busy={busy}
              syncingServerId={syncingServerId}
              mcpTabFor={mcpTabFor}
              setMcpCardTab={setMcpCardTab}
              setDryRunTarget={setDryRunTarget}
              onConnect={handleConnect}
              onTest={handleTest}
              onDisconnect={handleDisconnect}
              onRefresh={handleRefresh}
              onSyncOrders={handleSyncOrders}
              onEdit={startEdit}
              onDelete={handleDelete}
            />
          ))}
          </div>
        )}
      </div>

      {showForm && (
        <McpServerForm api={serverForm} busy={busy} runBusy={runBusy} setNotice={setNotice} />
      )}

      <CsvImporter setNotice={setNotice} />

      <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-4 flex gap-3">
        <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <div>
          <h3 className="font-semibold text-text-primary">Your brokerage data never leaves this machine</h3>
          <p className="text-sm text-text-secondary mt-1">
            Brokerage snapshots and MCP registrations are stored locally. In the Electron app,
            OAuth tokens and stdio environment variables are encrypted with your operating
            system&apos;s secure storage. No credentials are ever sent to Uptier&apos;s servers.
          </p>
        </div>
      </div>
    </div>
  );
};
