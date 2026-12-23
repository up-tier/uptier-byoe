import { useId, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { formatDateTime } from './format.js';
import type {
  DriftCheckRecord,
  HoldingDrift,
} from '../../core/rebalancing/drift.js';
import type { Sleeve } from '../../core/types/sleeve.js';

export interface DriftMonitorProps {
  report: DriftCheckRecord | null;
  sleeves: Sleeve[];
  lastDriftCheck: DriftCheckRecord | null;
  onSleeveThresholdChange: (sleeveId: string, pp: number | null) => void;
  onCheckDrift: () => void;
  /** True while a manual check is running (prices refresh + recompute). */
  checking?: boolean;
}

function formatPp(value: number | null): string {
  if (value === null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)} pp`;
}

function formatPercent(value: number | null): string {
  if (value === null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

function formatWeight(value: number | null): string {
  if (value === null) return '—';
  return `${value.toFixed(2)}%`;
}

/**
 * A number input that commits on blur (or Enter). Clearing it commits null,
 * which the caller treats as "use the global default" for a sleeve threshold.
 * An invalid entry shows an inline error and keeps the typed value.
 */
function ThresholdInput({
  value,
  placeholder,
  ariaLabel,
  onCommit,
}: {
  value: number | null;
  placeholder: string;
  ariaLabel: string;
  onCommit: (pp: number | null) => void;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    setLastValue(value);
    setText(value === null ? '' : String(value));
  }
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === '') {
      setError(null);
      if (value === null) {
        onCommit(null);
      } else {
        setText(String(value));
      }
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setError('Enter a number, for example 5.');
      return;
    }
    if (parsed < 0.5 || parsed > 100) {
      setError('Enter a threshold between 0.5 and 100 pp.');
      return;
    }
    setError(null);
    onCommit(parsed);
  };
  return (
    <span className="inline-flex flex-col">
    <input
      type="number"
      min={0.5}
      max={100}
      step={0.5}
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-invalid={error !== null}
      aria-describedby={error ? errorId : undefined}
      onChange={(e) => { setText(e.target.value); if (error) { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0.5 && v <= 100) setError(null); } }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={error ? 'w-20 border border-red-500 rounded-lg bg-surface-input px-2 py-1 text-sm' : 'w-20 border border-surface-border rounded-lg bg-surface-input px-2 py-1 text-sm'}
    />
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs font-medium text-red-600">{error}</p>
      )}
    </span>
  );
}

function HoldingDriftTable({ holdings }: { holdings: HoldingDrift[] }) {
  if (holdings.length === 0) {
    return <p className="text-sm text-text-muted">No holdings.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-text-muted">
            <th className="py-1 pr-2">Symbol</th>
            <th className="py-1 pr-2">Current %</th>
            <th className="py-1 pr-2">Target %</th>
            <th className="py-1 pr-2">Drift (pp)</th>
            <th className="py-1 pr-2">Drift (%)</th>
            <th className="py-1 pr-2">Status</th>
            <th className="py-1">Price</th>
          </tr>
        </thead>
        <tbody>
          {holdings.map((holding) => (
            <tr key={holding.symbol} className="border-t border-surface-border">
              <td className="py-1 pr-2 font-medium">{holding.symbol}</td>
              <td className="py-1 pr-2">{formatWeight(holding.currentWeightPercent)}</td>
              <td className="py-1 pr-2">{formatWeight(holding.targetWeightPercent)}</td>
              <td className="py-1 pr-2">
                {holding.driftPp === null ? 'drift unknown' : formatPp(holding.driftPp)}
              </td>
              <td className="py-1 pr-2">{formatPercent(holding.driftPercent)}</td>
              <td className="py-1 pr-2">
                {holding.driftPp === null ? (
                  <span className="text-amber-700 dark:text-amber-300">No price</span>
                ) : holding.isExcluded ? (
                  <span className="text-text-muted">Excluded</span>
                ) : holding.isOverThreshold ? (
                  <span className="text-red-700 dark:text-red-300">Over threshold</span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-300">Within threshold</span>
                )}
              </td>
              <td className="py-1">
                {holding.price === null ? 'No price' : `$${holding.price.toFixed(2)}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DriftMonitor({
  report,
  sleeves,
  lastDriftCheck,
  onSleeveThresholdChange,
  onCheckDrift,
  checking = false,
}: DriftMonitorProps) {
  const shown = report ?? lastDriftCheck;
  const globalThresholdPp = useByoeStore((s) => s.driftThresholdPercent);
  return (
    <section
      className="bg-surface-card border border-surface-border rounded-2xl px-6 py-4"
      aria-label="Drift monitoring"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Drift monitoring</h2>
          <p className="text-sm text-text-muted">
            Drift is the gap between a holding&apos;s current weight and its target weight,
            in percentage points (pp). A holding targeted at 20% that now sits at 27% has
            drifted +7 pp. The relative change is shown as % alongside it.
          </p>
        </div>
        <button
          type="button"
          onClick={onCheckDrift}
          disabled={checking}
          aria-busy={checking}
          className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-sm font-medium disabled:opacity-60 disabled:cursor-wait"
        >
          {checking ? 'Checking…' : 'Check drift'}
        </button>
      </div>

      {shown ? (
        <p className="mt-2 text-xs text-text-muted">
          Last checked {formatDateTime(shown.checkedAt)} · as of {shown.asOfDate} ·
          snapshot prices
        </p>
      ) : (
        <p className="mt-2 text-sm text-text-muted">
          No drift check yet — connect a broker or import a snapshot, then check drift.
        </p>
      )}

      {shown && (
        <div className="mt-4 space-y-4">
          {shown.recipe?.isEmptyPortfolio || shown.sleeves.some((s) => s.isEmptyPortfolio) ? (
      <p className="text-sm text-sky-700 dark:text-sky-300">
        No holdings yet — buying from cash. The plan below buys the recipe targets from the account's cash.
      </p>
    ) : shown.overallIsOverThreshold ? (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              Drift is over threshold — a rebalance is suggested below. Nothing runs
              automatically; review the plan and dispatch it yourself.
            </p>
          ) : (
            <p className="text-sm text-emerald-700 dark:text-emerald-300">Within threshold — no rebalance needed.</p>
          )}

          {shown.sleeves.map((sleeveDrift) => {
            const sleeve = sleeves.find((s) => s.id === sleeveDrift.sleeveId);
            return (
              <div
                key={sleeveDrift.sleeveId}
                className="border border-surface-border rounded-xl px-4 py-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-medium">
                      {sleeveDrift.sleeveName}
                      {sleeveDrift.brokerName ? ` · ${sleeveDrift.brokerName}` : ''}
                    </h3>
                    <p className="text-xs text-text-muted">
                      Threshold {sleeveDrift.thresholdPp} pp · max drift{' '}
                      {formatPp(sleeveDrift.maxAbsDriftPp)} ·{' '}
                      {sleeveDrift.isEmptyPortfolio ? (
                        <span className="text-sky-700 dark:text-sky-300">No holdings yet</span>
                      ) : sleeveDrift.isOverThreshold ? (
                        <span className="text-red-700 dark:text-red-300">Over threshold</span>
                      ) : (
                        <span className="text-emerald-700 dark:text-emerald-300">Within threshold</span>
                      )}
                    </p>
                  </div>
                  {sleeve && (
                    <label className="flex items-center gap-2 text-xs text-text-muted">
                      Sleeve threshold (pp)
                      <ThresholdInput
                        value={sleeve.driftBand?.thresholdPercent ?? null}
                        placeholder={String(globalThresholdPp)}
                        ariaLabel={`Drift threshold in percentage points for ${sleeveDrift.sleeveName}`}
                        onCommit={(pp) => onSleeveThresholdChange(sleeveDrift.sleeveId, pp)}
                      />
                      {sleeve.driftBand && (
                        <button
                          type="button"
                          onClick={() => onSleeveThresholdChange(sleeveDrift.sleeveId, null)}
                          className="text-xs underline"
                        >
                          Use global
                        </button>
                      )}
                    </label>
                  )}
                </div>
                {sleeveDrift.status === 'blocked' ? (
                  <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">
                    Drift unavailable: {sleeveDrift.blockedReason ?? 'sleeve is blocked.'}
                  </p>
                ) : (
                  <div className="mt-2">
                    <HoldingDriftTable holdings={sleeveDrift.holdings} />
                  </div>
                )}
              </div>
            );
          })}

          {shown.recipe && (
            <div className="border border-surface-border rounded-xl px-4 py-3">
              <h3 className="font-medium">Whole portfolio (active recipe)</h3>
              <p className="text-xs text-text-muted">
                Threshold {shown.recipe.thresholdPp} pp · max drift{' '}
                {formatPp(shown.recipe.maxAbsDriftPp)} ·{' '}
                {shown.recipe.isEmptyPortfolio ? (
                  <span className="text-sky-700 dark:text-sky-300">No holdings yet</span>
                ) : shown.recipe.isOverThreshold ? (
                  <span className="text-red-700 dark:text-red-300">Over threshold</span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-300">Within threshold</span>
                )}
              </p>
              <div className="mt-2">
                <HoldingDriftTable holdings={shown.recipe.holdings} />
              </div>
            </div>
          )}

          {shown.holdingsWithoutPrice.length > 0 && (
            <div className="border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 rounded-xl px-4 py-3">
              <h3 className="font-medium text-amber-800 dark:text-amber-200">Holdings without a price</h3>
              <p className="text-sm text-text-muted">
                No price available — drift unknown for these holdings. Prices come from the
                latest snapshot only; no price was invented.
              </p>
              <ul className="mt-1 list-disc list-inside text-sm">
                {shown.holdingsWithoutPrice.map((symbol) => (
                  <li key={symbol}>{symbol}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
