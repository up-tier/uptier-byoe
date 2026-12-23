import React, { type Dispatch, type SetStateAction } from 'react';
import { useByoeStore } from '../../store/useByoeStore.js';
import { FieldError } from '../../components/primitives.js';
import { isOsEncryptionAvailable } from '../../../core/security/mcpEnvStore.js';
import { isStdioSupported } from '../../../core/broker/stdioBridge.js';
import type { McpTransport } from '../../../core/types/broker.js';
import { emptyForm, type BrokerViewNotice } from './brokerConnectShared.js';
import type { UseMcpServerFormResult } from './useMcpServerForm.js';

// The register/edit MCP server form from BrokerConnectView. All state
// and handlers come from useMcpServerForm (the `api` prop); `busy` /
// `runBusy` / `setNotice` are only for the form's own Test-connection
// button.
interface McpServerFormProps {
  api: UseMcpServerFormResult;
  busy: string | null;
  runBusy: (id: string, fn: () => Promise<void>) => Promise<void>;
  setNotice: Dispatch<SetStateAction<BrokerViewNotice | null>>;
}

export const McpServerForm: React.FC<McpServerFormProps> = ({ api, busy, runBusy, setNotice }) => {
  const {
    editingId,
    setEditingId,
    setReturnToServerId,
    formRef,
    nameInputRef,
    form,
    setForm,
    formErrors,
    setFormErrors,
    applyTemplate,
    fieldError,
    saving,
    setShowForm,
    handleSave,
  } = api;
  return (
        <div className="bg-surface-card border border-surface-border rounded-2xl p-5" ref={formRef}>
          <h2 className="text-lg font-semibold text-text-primary mb-4">
            {editingId ? `Edit ${form.name || 'MCP server'}` : 'Register MCP server'}
          </h2>
          {formErrors.length > 0 && (
            <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
              <ul className="list-disc pl-5">
                {formErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Server templates">
                <span className="text-sm text-text-muted">Start from a template:</span>
                <button type="button" onClick={() => applyTemplate('alpaca-hosted-paper')} className="rounded-full border border-surface-border bg-surface-card px-3 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover">Alpaca (hosted, paper)</button>
                <button type="button" onClick={() => applyTemplate('moomoo')} className="rounded-full border border-surface-border bg-surface-card px-3 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover">Moomoo (paper)</button>
                <button type="button" onClick={() => applyTemplate('robinhood')} className="rounded-full border border-surface-border bg-surface-card px-3 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover">Robinhood</button>
              </div>
              <span className="text-sm font-medium text-text-secondary">Name</span>
              <input ref={nameInputRef} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Robinhood" className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary" />
            </label>
            <FieldError message={fieldError('name')} />
            <label className="block">
              <span className="text-sm font-medium text-text-secondary">Transport</span>
              <select value={form.transport} onChange={(e) => setForm({ ...form, transport: e.target.value as McpTransport })} className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary">
                <option value="streamable-http">Streamable HTTP</option>
                <option value="sse">SSE</option>
                <option value="stdio">stdio</option>
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-secondary">Trading mode</span>
              <select value={form.tradingMode} onChange={(e) => setForm({ ...form, tradingMode: e.target.value as '' | 'paper' | 'live' })} className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary">
                <option value="">Not specified</option>
                <option value="paper">Paper trading</option>
                <option value="live">Live trading</option>
              </select>
              <span className="mt-1 block text-xs text-text-muted">Paper means orders go to a paper or simulated account. For a manually registered Alpaca stdio server, the server follows ALPACA_PAPER_TRADE, so keep this label in agreement with that env var. The hosted Alpaca paper entry always uses the paper endpoint. For Moomoo, paper mode uses the SIMULATE (paper) account tools (sim_trade_*). Live is opt-in only.</span>
            </label>
            {form.transport === 'stdio' ? (
              <>
                <label className="block">
                  <span className="text-sm font-medium text-text-secondary">Command</span>
                  <input value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="npx" className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary" />
                </label>
                <FieldError message={fieldError('command')} />
                <label className="block">
                  <span className="text-sm font-medium text-text-secondary">Arguments (space separated)</span>
                  <input value={form.argsText} onChange={(e) => setForm({ ...form, argsText: e.target.value })} placeholder="-y my-mcp-server" className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary" />
                </label>
                <FieldError message={fieldError('argument')} />
              {isStdioSupported() ? (
                <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 md:col-span-2">
                  Stdio servers are started by the desktop app: it runs the command in the background and streams its messages through a secure channel. Only use commands you trust; the command runs on your machine.
                </p>
              ) : (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 md:col-span-2">
                  Stdio servers cannot be started in this web preview: the browser cannot spawn processes. In the desktop app they are started by Electron main. Use Streamable HTTP or SSE for a server you want to connect to now.
                </p>
              )}
              </>
            ) : (
          <>
              <label className="block md:col-span-2">
                <span className="text-sm font-medium text-text-secondary">Endpoint URL</span>
                <input value={form.endpointUrl} onChange={(e) => setForm({ ...form, endpointUrl: e.target.value })} placeholder="https://agent.robinhood.com/mcp/trading" className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary font-mono" />
              </label>
              <FieldError message={fieldError('endpoint')} />
          </>
            )}
            <label className="block">
              <span className="text-sm font-medium text-text-secondary">Account filter (optional)</span>
              <input value={form.accountFilter} onChange={(e) => setForm({ ...form, accountFilter: e.target.value })} placeholder="All accounts" className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary" />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-secondary">Notes (optional)</span>
              <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="What this server is for" className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary" />
            </label>
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <input type="checkbox" checked={form.requiresAuth} onChange={(e) => setForm({ ...form, requiresAuth: e.target.checked })} />
              Requires authentication
            </label>
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <input type="checkbox" checked={form.supportsFractional} onChange={(e) => setForm({ ...form, supportsFractional: e.target.checked })} />
              Supports fractional shares
            </label>
        <label className="flex items-center gap-2 text-sm text-text-secondary" title="When this server connects for the first time, reconcile its live snapshot and show the report in the Reconcile tab. Corrections are never applied automatically.">
        <input type="checkbox" checked={form.autoReconcileOnFirstConnect} onChange={(e) => setForm({ ...form, autoReconcileOnFirstConnect: e.target.checked })} />
        Auto-reconcile on first connect
        </label>
            {form.transport === 'stdio' && (
              <label className="block md:col-span-2">
                <span className="text-sm font-medium text-text-secondary">Environment variables (optional, one KEY=VALUE per line)</span>
                <textarea value={form.envText} onChange={(e) => setForm({ ...form, envText: e.target.value })} placeholder="API_KEY=..." rows={3} className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary font-mono" />
                <span className="text-xs text-text-muted">
                  Stored encrypted, never shown again. Stored values are shown as ********. When editing, leave a masked value unchanged to keep the
                  stored value, or type a new value to replace it; delete a line to remove that variable.
                  {!isOsEncryptionAvailable() &&
                    ' In this web preview there is no OS encryption, so values are only obfuscated — enter secrets in the desktop app instead.'}
                </span>
              </label>
            )}
          </div>
          <div className="flex gap-2 mt-4">
            {editingId ? (
              <button type="button" onClick={() => void runBusy(`${editingId}:test`, async () => { const ok = await useByoeStore.getState().testMcpServer(editingId); setNotice(ok ? { kind: 'success', message: `Test connection to ${form.name || editingId} succeeded.` } : { kind: 'error', message: `Test connection to ${form.name || editingId} failed.` }); })} disabled={saving || busy === `${editingId}:test`} className="rounded-lg border border-surface-border px-4 py-2 text-sm text-text-secondary hover:bg-surface-hover">Test connection</button>
            ) : (
              <span className="text-xs text-text-muted">Save the server first, then test the connection.</span>
            )}
            <button onClick={() => void handleSave()} disabled={saving} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 hover:opacity-90 disabled:opacity-50">
              {saving ? 'Saving…' : editingId ? 'Save changes' : 'Register server'}
            </button>
            <button onClick={() => { setReturnToServerId(editingId); setShowForm(false); setEditingId(undefined); setForm(emptyForm); setFormErrors([]); }} className="rounded-lg border border-surface-border px-4 py-2 text-sm text-text-secondary hover:bg-surface-hover">
              Cancel
            </button>
          </div>
        </div>
  );
};
