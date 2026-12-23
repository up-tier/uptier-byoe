import React, { useEffect, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { getTradeStore } from '../../core/storage/tradeStore.js';
import type { RebalancePlan, WashSaleDecision } from '../../core/types/rebalance.js';
import { getPositionLots, summarizeRealizedGains, summarizeWashSaleDecisions } from '../../core/rebalancing/taxLots.js';
import { formatDate, formatMoney, formatShares } from '../components/format.js';
import { EmptyState } from '../components/primitives.js';
import { ReceiptText } from 'lucide-react';

/** The wash-sale decisions for one plan, for the detail list. */
function planBlockedDecisions(plan: RebalancePlan): WashSaleDecision[] {
  return (plan.washSaleDecisions ?? []).filter(
    (decision) => decision.action === 'blocked' || decision.action === 'replaced',
  );
}

const LOT_METHOD_COPY: Record<string, { label: string; help: string }> = {
  fifo: { label: 'FIFO — oldest first', help: 'Sells consume the oldest lots first. The default.' },
  'highest-cost': { label: 'Highest cost first', help: 'Sells consume the most expensive lots first, maximising the loss (or minimising the gain) on each sale.' },
  specific: { label: 'Specific lots', help: 'Sells consume lots you pick — choose them per sell in the Rebalance view. With no lots picked a sale consumes lots in FIFO order.' },
};

/**
 * Tax report: realised gains/losses year-to-date, harvested losses,
 * wash sales the guard blocked, and estimated tax saved. Tracking and
 * reporting only — nothing here places a trade or changes a plan.
 *
 * Every figure is an estimate from BYOE's own lot records: realised
 * gains come from reconciles that applied sells, and wash-sale blocks
 * come from saved rebalance plans. They can differ from the broker's
 * 1099-B, which is authoritative.
 */
export const TaxReportView: React.FC = () => {
  const taxRealizedGains = useByoeStore((s) => s.taxRealizedGains);
  const lotSelectionMethod = useByoeStore((s) => s.lotSelectionMethod);
  const setLotSelectionMethod = useByoeStore((s) => s.setLotSelectionMethod);
  const assumedRate = useByoeStore((s) => s.assumedMarginalTaxRatePercent);
  const setAssumedRate = useByoeStore((s) => s.setAssumedMarginalTaxRatePercent);
  const getActiveBrokerSnapshot = useByoeStore((s) => s.getActiveBrokerSnapshot);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);

  const [plans, setPlans] = useState<RebalancePlan[]>([]);
  const [plansError, setPlansError] = useState<string | null>(null);

  // Wash-sale blocks live on the saved plans in the trade store (they
  // are already persisted there); load them for the report. A failure
  // leaves the section empty rather than breaking the whole view.
  useEffect(() => {
    let cancelled = false;
    getTradeStore()
      .listPlans(200)
      .then((loaded) => {
        if (!cancelled) setPlans(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) setPlansError(error instanceof Error ? error.message : 'Could not load saved plans.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const year = new Date().getFullYear();
  const summary = summarizeRealizedGains(taxRealizedGains, year);
  const allTime = summarizeRealizedGains(taxRealizedGains);
  const ytdRecords = [...taxRealizedGains]
    .filter((record) => Number((record.date ?? '').slice(0, 4)) === year)
    .sort((a, b) => b.date.localeCompare(a.date));
  // Estimated tax saved: a net realised loss offsets gains taxed at the
  // assumed marginal rate. When the year is net positive there is no
  // loss to save tax with, so the estimate is zero.
  const estimatedTaxSaved = summary.netRealized < 0 ? -summary.netRealized * (assumedRate / 100) : 0;
  const washSummary = summarizeWashSaleDecisions(plans);
  const blockedDecisions = plans.flatMap((plan) =>
    planBlockedDecisions(plan).map((decision) => ({ plan, decision })),
  );
  const snapshot = getActiveBrokerSnapshot();
  const openLots = (snapshot?.positions ?? []).flatMap((position) =>
    getPositionLots(position).map((lot) => ({ position, lot })),
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <ReceiptText className="h-5 w-5" /> Tax Report
        </h1>
        <p className="mt-1 text-sm text-text-secondary">
          Realised gains and losses, harvested losses, and wash sales blocked — from your reconciled sales and saved
          rebalance plans. Estimates only, not tax advice. Figures can differ from your broker&apos;s 1099-B, which is
          authoritative — especially on wash sales, where the broker and BYOE can disagree about what counts as
          substantially identical.
        </p>
      </div>

      <section aria-label="Realised gains and losses year to date" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-surface-border bg-surface-card p-4">
          <p className="text-xs text-text-muted">Realised gains ({year})</p>
          <p className="mt-1 text-lg font-semibold text-emerald-600 dark:text-emerald-400" data-testid="tax-realized-gains">{formatMoney(summary.realizedGain)}</p>
        </div>
        <div className="rounded-xl border border-surface-border bg-surface-card p-4">
          <p className="text-xs text-text-muted">Realised losses ({year})</p>
          <p className="mt-1 text-lg font-semibold text-red-600 dark:text-red-400" data-testid="tax-realized-losses">{formatMoney(summary.realizedLoss)}</p>
        </div>
        <div className="rounded-xl border border-surface-border bg-surface-card p-4">
          <p className="text-xs text-text-muted">Net realised ({year})</p>
          <p className="mt-1 text-lg font-semibold" data-testid="tax-net-realized">{formatMoney(summary.netRealized)}</p>
          <p className="mt-1 text-xs text-text-muted">{summary.saleCount} sale{summary.saleCount === 1 ? '' : 's'} recorded</p>
        </div>
        <div className="rounded-xl border border-surface-border bg-surface-card p-4">
          <p className="text-xs text-text-muted">Estimated tax saved ({year})</p>
          <p className="mt-1 text-lg font-semibold text-emerald-600 dark:text-emerald-400" data-testid="tax-estimated-saved">{formatMoney(estimatedTaxSaved)}</p>
          <p className="mt-1 text-xs text-text-muted">
            Harvested losses {formatMoney(summary.harvestedLosses)} × assumed {assumedRate}% marginal rate
          </p>
        </div>
      </section>

      <p className="text-xs text-text-muted">
        Assumption: a net realised loss offsets gains that would otherwise be taxed at your assumed marginal rate of{' '}
        {assumedRate}%. No loss carryforward, state tax, or rate differences between short- and long-term gains are
        modelled. All-time net realised: {formatMoney(allTime.netRealized)} across {allTime.saleCount} sale
        {allTime.saleCount === 1 ? '' : 's'}.
      </p>

      <section aria-label="Wash sales blocked" className="rounded-xl border border-surface-border bg-surface-card p-4">
        <h2 className="text-sm font-semibold">Wash sales blocked</h2>
        <p className="mt-1 text-sm text-text-secondary">
          {washSummary.blockedCount + washSummary.replacedCount === 0
            ? 'No wash sale has been blocked in your saved rebalance plans.'
            : `${washSummary.blockedCount} sale${washSummary.blockedCount === 1 ? '' : 's'} blocked and ${washSummary.replacedCount} replaced with a different security, holding back ${formatMoney(washSummary.blockedLoss)} of losses that would otherwise have been harvested.`}
        </p>
        {plansError && <p className="mt-2 text-xs text-text-muted">Saved plans could not be loaded: {plansError}</p>}
        {blockedDecisions.length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {blockedDecisions.slice(0, 10).map(({ plan, decision }) => (
              <li key={decision.tradeId + plan.id} className="rounded-lg border border-surface-border p-3">
                <span className="font-medium">{decision.symbol}</span> — {decision.action === 'replaced' ? 'replaced' : 'blocked'}
                {decision.lossAmount !== undefined ? ` (${formatMoney(decision.lossAmount)} loss)` : ''}
                {decision.replacementSymbol ? ` → buy ${decision.replacementSymbol} instead` : ''} ·{' '}
                <span className="text-text-muted">{formatDate(plan.timestamp)}</span>
                <p className="mt-1 text-xs text-text-muted">{decision.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Realised sales year to date" className="rounded-xl border border-surface-border bg-surface-card p-4">
        <h2 className="text-sm font-semibold">Realised sales ({year})</h2>
        {ytdRecords.length === 0 ? (
          <div className="mt-2">
            <EmptyState
              title="No realised sales recorded yet"
              body="Sales are recorded when a reconcile applies them. Run Reconcile against your broker activity to record realised gains and losses here."
              actionLabel="Go to Reconcile"
              onAction={() => setActiveTab('reconcile')}
            />
          </div>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-text-muted">
                <th className="py-1 pr-2 font-medium">Date</th>
                <th className="py-1 pr-2 font-medium">Symbol</th>
                <th className="py-1 pr-2 text-right font-medium">Shares</th>
                <th className="py-1 pr-2 text-right font-medium">Proceeds</th>
                <th className="py-1 pr-2 text-right font-medium">Cost</th>
                <th className="py-1 text-right font-medium">Gain / loss</th>
              </tr>
            </thead>
            <tbody>
              {ytdRecords.map((record) => (
                <tr key={record.id} className="border-t border-surface-border">
                  <td className="py-2 pr-2">{formatDate(record.date)}</td>
                  <td className="py-2 pr-2 font-medium">{record.symbol}</td>
                  <td className="py-2 pr-2 text-right">{formatShares(record.quantity)}</td>
                  <td className="py-2 pr-2 text-right">{formatMoney(record.proceeds)}</td>
                  <td className="py-2 pr-2 text-right">{formatMoney(record.costBasis)}</td>
                  <td className={`py-2 text-right font-medium ${record.gainLoss < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                    {formatMoney(record.gainLoss)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-label="Open tax lots" className="rounded-xl border border-surface-border bg-surface-card p-4">
        <h2 className="text-sm font-semibold">Open tax lots</h2>
        <p className="mt-1 text-sm text-text-secondary">
          The lots a future sale would consume, per your lot-selection method below. A lot with no purchase date is a
          whole position carried over from before lot tracking.
        </p>
        {openLots.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">No holdings with a known cost basis yet.</p>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-text-muted">
                <th className="py-1 pr-2 font-medium">Symbol</th>
                <th className="py-1 pr-2 font-medium">Bought</th>
                <th className="py-1 pr-2 text-right font-medium">Shares</th>
                <th className="py-1 pr-2 text-right font-medium">Cost / share</th>
                <th className="py-1 text-right font-medium">Unrealised</th>
              </tr>
            </thead>
            <tbody>
              {openLots.map(({ position, lot }) => (
                <tr key={lot.id ?? `${lot.symbol}-${lot.costBasisPerShare}`} className="border-t border-surface-border">
                  <td className="py-2 pr-2 font-medium">{lot.symbol}</td>
                  <td className="py-2 pr-2">{lot.purchaseDate ? formatDate(lot.purchaseDate) : '—'}</td>
                  <td className="py-2 pr-2 text-right">{formatShares(lot.quantity)}</td>
                  <td className="py-2 pr-2 text-right">{formatMoney(lot.costBasisPerShare)}</td>
                  <td className="py-2 text-right">{formatMoney((position.lastPrice - lot.costBasisPerShare) * lot.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-label="Tax settings" className="rounded-xl border border-surface-border bg-surface-card p-4">
        <h2 className="text-sm font-semibold">Tax settings</h2>
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">Lot-selection method</legend>
          <p className="mt-1 text-xs text-text-muted">
            Which lots a sale consumes. It drives the rebalance plan&apos;s per-sell gain/loss, the wash-sale guard,
            and reconcile.
          </p>
          <div className="mt-2 space-y-2">
            {Object.entries(LOT_METHOD_COPY).map(([method, copy]) => (
              <label key={method} className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="lot-selection-method"
                  value={method}
                  checked={lotSelectionMethod === method}
                  onChange={() => setLotSelectionMethod(method as typeof lotSelectionMethod)}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium">{copy.label}</span>
                  <span className="block text-xs text-text-muted">{copy.help}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="mt-4 block text-sm font-medium">
          Assumed marginal tax rate (%)
          <input
            type="number"
            min={0}
            max={100}
            step={1}
            value={assumedRate}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value)) setAssumedRate(value);
            }}
            className="mt-1 block w-24 rounded-lg border border-surface-border bg-surface px-2 py-1 text-sm"
            aria-label="Assumed marginal tax rate percent"
          />
        </label>
        <p className="mt-1 text-xs text-text-muted">
          Used only for the estimated-tax-saved figure above. It is your assumption, not a rate BYOE looks up.
        </p>
      </section>

      <p className="text-xs text-text-muted">
        Estimate — not tax advice. BYOE tracks lots and reports what its own records imply; it does not give tax
        advice, and your broker&apos;s 1099-B is the authoritative record of your realised gains and losses.
      </p>
    </div>
  );
};
