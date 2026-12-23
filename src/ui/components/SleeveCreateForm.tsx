import { useState } from 'react';
import type { FormEvent } from 'react';
import type { AssetWeight, Recipe } from '../../core/types/recipe.js';
import { validatePositiveNumber } from './validation.js';

/**
 * Values collected by the new-sleeve form on the Rebalance view. Broker and
 * recipe are deliberately absent: a sleeve created here inherits the active
 * broker and the active recipe, so the form only asks for the sleeve itself.
 */
export interface SleeveCreateInput {
  name: string;
  allocationPercent: number;
  targetWeights: AssetWeight[];
  /** Drift threshold override in percentage points; null inherits the recipe default. */
  driftThresholdPercent: number | null;
}

interface SleeveCreateFormProps {
  recipe: Recipe;
  brokerLabel: string;
  error: string | null;
  onCreate: (input: SleeveCreateInput) => void;
  onCancel: () => void;
}

export function SleeveCreateForm({ recipe, brokerLabel, error, onCreate, onCancel }: SleeveCreateFormProps) {
  const [name, setName] = useState('');
  const [allocation, setAllocation] = useState('');
  const [weights, setWeights] = useState<Record<string, string>>(() =>
    Object.fromEntries(recipe.targetWeights.map((target) => [target.symbol, String(target.weight)])),
  );
  const [driftThreshold, setDriftThreshold] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Enter a sleeve name.');
      return;
    }
    const allocationCheck = validatePositiveNumber(allocation, 'Allocation', { min: 0, max: 100 });
    if (allocationCheck.error || allocationCheck.value === undefined) {
      setFormError(allocationCheck.error ?? 'Enter an allocation percent, 0 to 100.');
      return;
    }
    const targetWeights: AssetWeight[] = [];
    for (const target of recipe.targetWeights) {
      const raw = weights[target.symbol] ?? '';
      const weightCheck = validatePositiveNumber(raw, `Target weight for ${target.symbol}`, { min: 0, max: 100 });
      if (weightCheck.error || weightCheck.value === undefined) {
        setFormError(weightCheck.error ?? `Enter a valid target weight for ${target.symbol}.`);
        return;
      }
      targetWeights.push({ symbol: target.symbol, weight: weightCheck.value });
    }
    const totalWeight = targetWeights.reduce((sum, target) => sum + target.weight, 0);
    if (Math.abs(totalWeight - 100) > 0.01) {
      setFormError('Target weights must add up to 100%.');
      return;
    }
    let driftThresholdPercent: number | null = null;
    if (driftThreshold.trim() !== '') {
      const thresholdCheck = validatePositiveNumber(driftThreshold, 'Drift threshold', { min: 0, max: 100 });
      if (thresholdCheck.error || thresholdCheck.value === undefined) {
        setFormError(thresholdCheck.error ?? 'Enter a valid drift threshold, 0 to 100.');
        return;
      }
      driftThresholdPercent = thresholdCheck.value;
    }
    setFormError(null);
    onCreate({ name: trimmedName, allocationPercent: allocationCheck.value, targetWeights, driftThresholdPercent });
  };

  return (
    <form onSubmit={handleSubmit} aria-label="New sleeve" className="mt-4 space-y-3 rounded-xl border border-surface-border bg-surface-elevated p-4">
      <p className="text-sm text-text-muted">
        Inherits the active broker ({brokerLabel}) and the active recipe ({recipe.name}).
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm font-medium text-text-secondary">
          Sleeve name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-sm text-text-primary"
            placeholder="e.g. Growth"
            aria-label="Sleeve name"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-text-secondary">
          Allocation (%)
          <input
            value={allocation}
            onChange={(event) => setAllocation(event.target.value)}
            inputMode="decimal"
            className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-sm text-text-primary"
            placeholder="e.g. 50"
            aria-label="Allocation (%)"
          />
        </label>
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-text-secondary">Target weights (%)</legend>
        <p className="text-xs text-text-muted">
          Starting from the active recipe ({recipe.name}); edit the percentages. They must add up to 100%.
        </p>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {recipe.targetWeights.map((target) => (
            <label key={target.symbol} className="flex flex-col gap-1 text-sm font-medium text-text-secondary">
              {target.symbol}
              <input
                value={weights[target.symbol] ?? ''}
                onChange={(event) => setWeights((current) => ({ ...current, [target.symbol]: event.target.value }))}
                inputMode="decimal"
                className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-sm text-text-primary"
                aria-label={`Target weight for ${target.symbol} (%)`}
              />
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex flex-col gap-1 text-sm font-medium text-text-secondary">
        Drift threshold (%) — optional
        <input
          value={driftThreshold}
          onChange={(event) => setDriftThreshold(event.target.value)}
          inputMode="decimal"
          className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-sm text-text-primary"
          placeholder={`${recipe.driftBand.thresholdPercent} (recipe default)`}
          aria-label="Drift threshold (%)"
        />
      </label>
      {(formError ?? error) && (
        <p role="alert" className="text-sm text-red-600">
          {formError ?? error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
        >
          Create sleeve
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-sm font-medium text-text-secondary hover:bg-surface-hover"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
