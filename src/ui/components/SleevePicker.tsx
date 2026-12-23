import { useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { SleeveCreateForm, type SleeveCreateInput } from './SleeveCreateForm.js';
import { validateAllocationTotal } from './validation.js';
import { canBeStrategyBroker } from '../../core/types/broker.js';
import { resolveDefaultSleeveBrokerId } from '../../core/rebalancing/sleeves.js';

/**
 * The single sleeve picker for Smart Rebalance. It sits at the top of the
 * view, above the summary strip: a dropdown for the sleeve in scope
 * ("Total portfolio" plus the created sleeves), with New sleeve and Delete
 * sleeve beside it. Picking a sleeve changes the shared activeSleeveId, so
 * the summary, drift report and plan below all follow the selected sleeve.
 */
export function SleevePicker() {
  useByoeStore((s) => s.sleeves); const sleeves = useByoeStore.getState().sleeves; // subscribe for re-renders; selector reads are stale in static markup
  useByoeStore((s) => s.activeSleeveId); const activeSleeveId = useByoeStore.getState().activeSleeveId;
  const setActiveSleeveId = useByoeStore((s) => s.setActiveSleeveId);
  const addSleeve = useByoeStore((s) => s.addSleeve);
  const removeSleeve = useByoeStore((s) => s.removeSleeve);
  const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  const getActiveBrokerSnapshot = useByoeStore((s) => s.getActiveBrokerSnapshot);
  const getSleevePlans = useByoeStore((s) => s.getSleevePlans);
  const brokerAccounts = useByoeStore((s) => s.brokerAccounts);
  const activeBrokerId = useByoeStore((s) => s.activeBrokerId);

  const recipe = getActiveRecipe();
  const snapshot = getActiveBrokerSnapshot();
  const activeSleeve = sleeves.find((sleeve) => sleeve.id === activeSleeveId) ?? null;
  const activeSleevePlan = activeSleeveId
    ? getSleevePlans().find((sleevePlan) => sleevePlan.sleeve.id === activeSleeveId)
    : undefined;
  const readySleevePlan = activeSleevePlan?.status === 'ready' ? activeSleevePlan.plan : null;
  const activeBroker = brokerAccounts.find((b) => b.id === activeBrokerId);
  const sleeveValueText = readySleevePlan
    ? ` · sleeve value $${readySleevePlan.sleeveSnapshot.totalAccountValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
    : '';

  const [showSleeveForm, setShowSleeveForm] = useState(false);
  const [confirmDeleteSleeve, setConfirmDeleteSleeve] = useState(false);
  const [sleeveError, setSleeveError] = useState<string | null>(null);

  // Registered MCP servers a sleeve can be assigned to. A sleeve trades on
  // exactly one of them; the form defaults to the active MCP server.
  const mcpServers = brokerAccounts.filter((b) => b.type === 'mcp' && canBeStrategyBroker(b));
  // The default must resolve to an MCP server id: activeBrokerId can point at
  // a CSV-import account (a CSV import makes its account active), which is
  // not an option here -- using it would create the sleeve on the CSV account.
  const effectiveSleeveBrokerId = resolveDefaultSleeveBrokerId(
    activeBrokerId,
    mcpServers.map((b) => b.id),
    snapshot?.accountId,
  );

  const handleAddSleeve = (input: SleeveCreateInput) => {
    if (!snapshot || !recipe) return;
    const totalError = validateAllocationTotal([
      ...sleeves.filter((s) => s.accountId === effectiveSleeveBrokerId).map((s) => s.allocationPercent),
      input.allocationPercent,
    ]);
    if (totalError) {
      setSleeveError(totalError);
      return;
    }
    try {
      addSleeve({
        name: input.name,
        accountId: effectiveSleeveBrokerId,
        brokerIds: [effectiveSleeveBrokerId],
        recipeId: recipe.id,
        targetWeights: input.targetWeights,
        allocationPercent: input.allocationPercent,
        ...(input.driftThresholdPercent !== null
          ? { driftBand: { thresholdPercent: input.driftThresholdPercent } }
          : {}),
      });
      setShowSleeveForm(false);
      setSleeveError(null);
    } catch (err) {
      setSleeveError(err instanceof Error ? err.message : 'Could not add sleeve.');
    }
  };

  const handleDeleteSleeve = () => {
    if (!activeSleeveId) return;
    removeSleeve(activeSleeveId);
    setConfirmDeleteSleeve(false);
  };

  return (
    <section
      aria-label="Sleeve"
      data-testid="rebalance-sleeve-picker"
      className="rounded-2xl border border-surface-border bg-surface-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium text-text-secondary">
          Sleeve
          <select
            aria-label="Sleeve"
            value={activeSleeveId ?? 'total'}
            onChange={(event) => setActiveSleeveId(event.target.value === 'total' ? null : event.target.value)}
            className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-sm text-text-primary"
          >
            <option value="total">Total portfolio</option>
            {sleeves.map((sleeve) => (
              <option key={sleeve.id} value={sleeve.id}>
                {sleeve.name} ({sleeve.allocationPercent}%)
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            setSleeveError(null);
            setShowSleeveForm((current) => !current);
          }}
          className="rounded-lg bg-emerald-500 px-3 py-1.5 text-sm font-semibold text-slate-950 hover:bg-emerald-600"
        >
          New sleeve
        </button>
        <button
          type="button"
          onClick={() => setConfirmDeleteSleeve(true)}
          disabled={!activeSleeveId}
          className="rounded-lg border border-red-300 dark:border-red-800 px-3 py-1.5 text-sm font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
        >
          Delete sleeve
        </button>
      </div>
      {activeSleeve && (
        <p className="mt-2 text-xs text-text-muted">
          {activeSleeve.name} — {activeSleeve.allocationPercent}% of the account{sleeveValueText}. The summary,
          drift report and plan below follow this sleeve.
        </p>
      )}
      {!activeSleeveId && sleeves.length > 0 && (
        <p className="mt-2 text-xs text-text-muted">
          Showing the total portfolio. Pick a sleeve to rebalance just that sleeve — the summary, drift report and
          plan below will follow it.
        </p>
      )}
      {showSleeveForm && recipe && (
        <SleeveCreateForm
          recipe={recipe}
          brokerLabel={activeBroker?.name ?? effectiveSleeveBrokerId}
          error={sleeveError}
          onCreate={handleAddSleeve}
          onCancel={() => setShowSleeveForm(false)}
        />
      )}
      <ConfirmDialog
        open={confirmDeleteSleeve}
        title={activeSleeve ? `Delete sleeve "${activeSleeve.name}"?` : 'Delete sleeve?'}
        confirmLabel="Delete sleeve"
        danger
        onConfirm={handleDeleteSleeve}
        onCancel={() => setConfirmDeleteSleeve(false)}
      >
        <p>
          This removes the sleeve from this account. Its holdings stay in the account — they just stop being
          rebalanced as a separate sleeve.
        </p>
      </ConfirmDialog>
    </section>
  );
}
