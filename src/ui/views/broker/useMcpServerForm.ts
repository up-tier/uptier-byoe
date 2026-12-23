import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useByoeStore } from '../../store/useByoeStore.js';
import {
  buildEnvVarPrefillText,
  createAlpacaHostedPaperRegistration,
  createMoomooRegistration,
  createRobinhoodRegistration,
  validateMcpServer,
} from '../../../core/broker/mcpRegistry.js';
import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../../core/demo.js';
import { loadMcpEnv } from '../../../core/security/mcpEnvStore.js';
import { ENV_VALUE_MASK, mergeEnvForSave, parseEnvLines } from '../../../core/broker/mcpEnvText.js';
import type { BrokerConnectionConfig } from '../../../core/types/broker.js';
import { emptyForm, type BrokerViewNotice, type McpFormState } from './brokerConnectShared.js';

// State and handlers for the register/edit MCP server form, split out
// of BrokerConnectView. McpServerForm renders this state; the view
// itself uses startAdd/startEdit and the showForm/editingId state (the
// delete dialog and the empty-state action touch them too).
export function useMcpServerForm(
  setNotice: Dispatch<SetStateAction<BrokerViewNotice | null>>,
) {
  const addMcpServer = useByoeStore((s) => s.addMcpServer);
  const updateMcpServer = useByoeStore((s) => s.updateMcpServer);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined); const [returnToServerId, setReturnToServerId] = useState<string | undefined>(undefined);
  const formRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // When the form opens (register or edit), bring it into view and focus the
  // name field: the form renders below the server list, so without this it
  // opens below the fold and looks like nothing happened.
  useEffect(() => {
    if (!showForm) { if (returnToServerId) { document.getElementById(`mcp-server-${returnToServerId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); setReturnToServerId(undefined); } return; } // The form just closed: return to the server that was edited.
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    nameInputRef.current?.focus();
  }, [showForm, editingId, returnToServerId]);
  const [form, setForm] = useState<McpFormState>(emptyForm);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const applyTemplate = (which: 'alpaca-hosted-paper' | 'moomoo' | 'robinhood') => {
    const cfg = which === 'alpaca-hosted-paper' ? createAlpacaHostedPaperRegistration() : which === 'moomoo' ? createMoomooRegistration() : createRobinhoodRegistration();
    setForm({ ...emptyForm, name: cfg.name, transport: cfg.transport ?? (cfg.command ? 'stdio' : 'streamable-http'), command: cfg.command ?? '', argsText: (cfg.args ?? []).join(' '), endpointUrl: cfg.endpointUrl ?? '', envText: buildEnvVarPrefillText(cfg.name), tradingMode:  which === 'alpaca-hosted-paper' || which === 'moomoo' ? 'paper' : '' });
    setFormErrors([]);
  };
  const fieldError = (field: string) => formErrors.find((e) => e.toLowerCase().includes(field));
  const [saving, setSaving] = useState(false);

  const startAdd = () => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
    setEditingId(undefined);
    setForm(emptyForm);
    setFormErrors([]);
    setShowForm(true);
  };

  const startEdit = async (server: BrokerConnectionConfig) => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
    // Open the form synchronously, before any async work: the form used to
    // render only after `loadMcpEnv` resolved, below the server list and
    // with no scroll or feedback, so clicking Edit appeared to do nothing.
    // A failure in the env load must not prevent the form from opening.
    setEditingId(server.id);
    setForm({
      name: server.name,
      transport: server.transport ?? (server.command ? 'stdio' : 'streamable-http'),
      endpointUrl: server.endpointUrl ?? '',
      command: server.command ?? '',
      argsText: (server.args ?? []).join('\n'),
      accountFilter: server.accountFilter ?? '',
      notes: server.notes ?? '',
      requiresAuth: server.requiresAuth ?? false,
      supportsFractional: server.supportsFractional,
      autoReconcileOnFirstConnect: server.autoReconcileOnFirstConnect ?? true,
      tradingMode: server.tradingMode ?? '',
      // Stored env values are never shown again; keys are listed masked once
      // loaded, and a masked value keeps the stored value (see mergeEnvForSave).
      envText: '',
    });
    setFormErrors([]);
    setShowForm(true);
    try {
      const storedEnv = await loadMcpEnv(server.id);
      setForm((prev) => ({
        ...prev,
        envText: (() => { const storedKeys = Object.keys(storedEnv ?? {}); const typedKeys = new Set(Object.keys(parseEnvLines(prev.envText))); return [prev.envText, ...storedKeys.filter((key) => !typedKeys.has(key)).map((key) => key + '=' + ENV_VALUE_MASK)].filter((part) => part !== ''); })().join('\n') || (prev.envText.trim() !== '' ? prev.envText : buildEnvVarPrefillText(server.name, storedEnv)),
      }));
    } catch {
      setFormErrors([
        'Could not load the saved environment variables for this connection. The form is open — re-enter any values you want to change.',
      ]);
    }
  };

  const handleSave = async () => { if (isDemoMode()) { setFormErrors([DEMO_DISABLED_MESSAGE]); return; }
    const args = form.argsText.split(/\s+/).filter(Boolean);
    const input: Partial<BrokerConnectionConfig> = {
      name: form.name,
      transport: form.transport,
      endpointUrl: form.endpointUrl,
      command: form.command,
      args,
      accountFilter: form.accountFilter,
      notes: form.notes,
      requiresAuth: form.requiresAuth,
      supportsFractional: form.supportsFractional,
  autoReconcileOnFirstConnect: form.autoReconcileOnFirstConnect,
  tradingMode: form.tradingMode || undefined,
    };
    const errors = validateMcpServer(input);
    if (errors.length > 0) {
      setFormErrors(errors);
      return;
    }
    setSaving(true);
    try {
      const storedEnv = editingId ? await loadMcpEnv(editingId) : {};
      const parsedEnv = parseEnvLines(form.envText);
    const env = mergeEnvForSave(storedEnv ?? {}, parsedEnv);
      const result = editingId
        ? await updateMcpServer(editingId, input, env)
        : await addMcpServer(input, env);
      if (!result.ok) {
        setFormErrors(result.errors ?? ['Could not save this server.']);
        return;
      }
      setNotice({
        kind: 'success',
        message: (editingId ? `Updated ${form.name}.` : `Registered ${form.name}.`) + (form.transport === 'stdio' && form.requiresAuth && Object.keys(env).length === 0 ? ' No environment variables are stored for this server yet, so it cannot connect. Add its API keys and save again.' : ''),
      });
      setReturnToServerId(editingId); setShowForm(false);
      setEditingId(undefined);
      setForm(emptyForm);
      setFormErrors([]);
    } catch (error) {
          setFormErrors([error instanceof Error ? error.message : 'Could not save this server.']);
    } finally {
      setSaving(false);
    }
  };

  return {
    showForm,
    setShowForm,
    editingId,
    setEditingId,
    returnToServerId,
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
    startAdd,
    startEdit,
    handleSave,
  };
}

export type UseMcpServerFormResult = ReturnType<typeof useMcpServerForm>;
