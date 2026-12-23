import React, { useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../core/demo.js';
import { isDryRunEnabled } from '../../core/types/broker.js';
import { proposalToPlannedTrades, type TaxLossHarvestProposal } from '../../core/rebalancing/taxLossHarvest.js';
import { formatDate, formatDateTime, formatMoney, formatShares, formatTradeInstruction } from '../components/format.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { EmptyState } from '../components/primitives.js';
import { TrendingDown } from 'lucide-react';

/**
 * Tax-loss harvesting (competitive review #1): the Alphathena
 * "Morning Review" pattern. A scheduled scan (or Scan now) finds
 * positions sitting on a loss in taxable accounts and proposes selling
 * the loser and buying a substitute; the user approves or dismisses
 * each proposal explicitly. BYOE proposes, the user approves, and
 * execution is always manual through the existing Approve & Dispatch
 * flow (executeMcpOrderBatch) — nothing here trades on its own, and a
 * scheduled scan never dispatches.
 *
 * Every figure is an estimate from BYOE's own lot records — see the
 * disclaimers at the bottom of the view.
 */
export const TaxLossHarvestView: React.FC = () => {
  const tlhEnabled = useByoeStore((s) => s.tlhEnabled);
  const setTlhEnabled = useByoeStore((s) => s.setTlhEnabled);
  const tlhMinLossDollars = useByoeStore((s) => s.tlhMinLossDollars);
  const setTlhMinLossDollars = useByoeStore((s) => s.setTlhMinLossDollars);
  const tlhMinDeclinePercent = useByoeStore((s) => s.tlhMinDeclinePercent);
  const setTlhMinDeclinePercent = useByoeStore((s) => s.setTlhMinDeclinePercent);
  const proposals = useByoeStore((s) => s.tlhProposals);
  const tlhLastScanAt = useByoeStore((s) => s.tlhLastScanAt);
  const tlhLastScanSkipped = useByoeStore((s) => s.tlhLastScanSkipped);
  const tlhAcceptedHarvests = useByoeStore((s) => s.tlhAcceptedHarvests);
  const tlhDismissedProposals = useByoeStore((s) => s.tlhDismissedProposals);
  const runTlhScan = useByoeStore((s) => s.runTlhScan);
  const getTlhEstimate = useByoeStore((s) => s.getTlhEstimate);
  const recordTlhHarvest = useByoeStore((s) => s.recordTlhHarvest);
  const dismissTlhProposal = useByoeStore((s) => s.dismissTlhProposal);
  const assumedRate = useByoeStore((s) => s.assumedMarginalTaxRatePercent);
  const setAssumedRate = useByoeStore((s) => s.setAssumedMarginalTaxRatePercent);
  const brokerAccounts = useByoeStore((s) => s.brokerAccounts);
  const hasSnapshots = useByoeStore((s) => Object.keys(s.snapshots).length > 0);
  const executeMcpOrderBatch = useByoeStore((s) => s.executeMcpOrderBatch);
  const confirmTradingForServer = useByoeStore((s) => s.confirmTradingForServer);
  const addWashSalePurchase = useByoeStore((s) => s.addWashSalePurchase);
  const showToast = useByoeStore((s) => s.showToast);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);

  const [confirming, setConfirming] = useState<TaxLossHarvestProposal | null>(null);
  const [dispatching, setDispatching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);

  // Dry-run estimate over the current snapshots, shown before the user
  // enables the scan — what enabling would find right now.
  const estimate = getTlhEstimate();
  const confirmingBroker = confirming
    ? brokerAccounts.find((b) => b.id === confirming.brokerId)
    : undefined;
  const confirmingTrades = confirming ? proposalToPlannedTrades(confirming) : [];
  const confirmingDryRun = confirmingBroker ? isDryRunEnabled(confirmingBroker) : false;

  const handleScanNow = () => {
    if (isDemoMode()) {
      setNotice(DEMO_DISABLED_MESSAGE);
      return;
    }
    const result = runTlhScan();
    if (!result) {
      setNotice('Nothing to scan yet — connect a broker or import holdings first.');
      return;
    }
    setNotice(
      result.proposals.length === 0
        ? 'Scan complete — no positions above your thresholds.'
        : `Scan complete — ${result.proposals.length} harvest proposal${result.proposals.length === 1 ? '' : 's'} below.`,
    );
  };

  const handleDispatch = async (proposal: TaxLossHarvestProposal) => {
    if (isDemoMode()) {
      setNotice(DEMO_DISABLED_MESSAGE);
      return;
    }
    const broker = brokerAccounts.find((b) => b.id === proposal.brokerId);
    if (!broker || broker.type !== 'mcp') {
      setNotice(
        `No MCP broker server for ${proposal.brokerName}. Connect a broker in the Broker tab first — a harvest can only be dispatched to the account that holds it.`,
      );
      return;
    }
    const trades = proposalToPlannedTrades(proposal);
    if (trades.length === 0) {
      setNotice('Nothing to dispatch for this proposal.');
      return;
    }
    setDispatching(true);
    try {
      const outcome = await executeMcpOrderBatch(broker.id, trades);
      if (outcome.needsConfirmation) {
        setAwaitingConfirmation(true);
        setNotice(outcome.message ?? 'Confirmation required before the first real order.');
        return;
      }
      setAwaitingConfirmation(false);
      if (!outcome.ok) {
        setNotice(outcome.message ?? 'Dispatch failed.');
        return;
      }
      recordTlhHarvest(proposal, { dryRun: outcome.dryRun ?? false });
      if (outcome.dryRun) {
        setNotice(
          `Dry run — no order was placed. ${trades.length} trade${trades.length === 1 ? '' : 's'} simulated for ${broker.name}. The proposal stays listed: nothing was actually harvested.`,
        );
        showToast('Dry run complete', 'No order was placed. Simulated results are shown in the Orders tab.');
      } else {
        // The replacement buy is a real purchase now: record it so the
        // wash-sale guard knows the substitute was bought within 30
        // days if it is sold at a loss. The sell is recorded by
        // recordTlhHarvest (31-day re-harvest guard).
        if (proposal.replacementSymbol && proposal.replacementShares) {
          addWashSalePurchase({
            symbol: proposal.replacementSymbol,
            quantity: proposal.replacementShares,
            date: new Date().toISOString(),
          });
        }
        setNotice(
          `Orders placed with ${broker.name} as limit orders. Placed is not filled: they stay pending until the broker fills them. See the Orders tab.`,
        );
        showToast('Harvest dispatched', `Sell ${proposal.symbol} + buy ${proposal.replacementSymbol ?? '—'} sent to ${broker.name}.`);
      }
    } finally {
      setDispatching(false);
    }
  };

  const handleConfirmTrading = async () => {
    if (!confirmingBroker) return;
    await confirmTradingForServer(confirmingBroker.id);
    setAwaitingConfirmation(false);
    setNotice(
      `Real trading confirmed for ${confirmingBroker.name}. Press Approve & Dispatch again to send the real order.`,
    );
  };

  if (!hasSnapshots) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold">
            <TrendingDown className="h-5 w-5" /> Tax-Loss Harvest
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            Proactive tax-loss harvesting: scheduled scans find positions sitting on a loss in taxable accounts and
            propose selling the loser and buying a substitute. Nothing trades without your approval.
          </p>
        </div>
        <EmptyState
          title="No account to scan yet"
          body="Connect a broker through an MCP server or import a brokerage CSV to scan for harvestable losses."
          actionLabel="Go to Broker Connections"
          onAction={() => setActiveTab('brokers')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <TrendingDown className="h-5 w-5" /> Tax-Loss Harvest
        </h1>
        <p className="mt-1 text-sm text-text-secondary">
          Scheduled scans find positions sitting on a loss in taxable accounts and propose selling the loser and
          buying a substitute — the Alphathena &ldquo;Morning Review&rdquo; pattern. BYOE proposes, you approve, and
          execution is always manual through the existing Approve &amp; Dispatch flow. Nothing here trades on its
          own, and a scheduled scan never dispatches.
        </p>
      </div>

      {isDemoMode() && (
        <p role="status" className="rounded-xl border border-surface-border bg-surface-card p-4 text-sm text-text-secondary">
          Tax-loss harvesting is disabled in the demo — it runs on a fixed sample portfolio. The settings and the
          estimated benefit below are shown as they would appear with a connected account.
        </p>
      )}

      <section aria-label="Harvest settings" className="rounded-xl border border-surface-border bg-surface-card p-4">
        <h2 className="text-sm font-semibold">Harvest settings</h2>
        <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={tlhEnabled}
            disabled={isDemoMode()}
            onChange={(event) => setTlhEnabled(event.target.checked)}
            className="mt-1"
          />
          <span>
            <span className="font-medium">Enable scheduled tax-loss harvesting</span>
            <span className="block text-xs text-text-muted">
              Runs on the drift-scheduler cadence (Settings › Background Drift Scan Scheduler) and notifies you when
              a proposal is ready. Scan only — proposals wait here for your approval.
            </span>
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-4">
          <label className="text-sm font-medium">
            Minimum loss ($)
            <input
              type="number"
              min={0}
              step={10}
              value={tlhMinLossDollars}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) setTlhMinLossDollars(value);
              }}
              className="mt-1 block w-28 rounded-lg border border-surface-border bg-surface px-2 py-1 text-sm"
              aria-label="Minimum loss in dollars"
            />
          </label>
          <label className="text-sm font-medium">
            Minimum decline (%)
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              value={tlhMinDeclinePercent}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) setTlhMinDeclinePercent(value);
              }}
              className="mt-1 block w-28 rounded-lg border border-surface-border bg-surface px-2 py-1 text-sm"
              aria-label="Minimum decline percent"
            />
          </label>
          <label className="text-sm font-medium">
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
              className="mt-1 block w-28 rounded-lg border border-surface-border bg-surface px-2 py-1 text-sm"
              aria-label="Assumed marginal tax rate percent"
            />
          </label>
        </div>
        <p className="mt-3 text-sm" data-testid="tlh-estimate">
          {estimate.candidateCount === 0 ? (
            <>No positions currently show harvestable losses above your thresholds.</>
          ) : (
            <>
              {estimate.candidateCount} position{estimate.candidateCount === 1 ? '' : 's'} currently show{' '}
              {formatMoney(estimate.totalHarvestableLoss)} of harvestable losses; at your assumed {assumedRate}% rate
              that&apos;s ~{formatMoney(estimate.estimatedTaxSaved)} estimated tax saved.
            </>
          )}{' '}
          <span className="text-xs text-text-muted">Estimate — not tax advice.</span>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleScanNow}
            disabled={isDemoMode()}
            className="rounded-lg bg-emerald-500/20 px-4 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-500/30 disabled:opacity-50 dark:text-emerald-300"
          >
            Scan now
          </button>
          {tlhLastScanAt && (
            <span className="text-xs text-text-muted">Last scan: {formatDateTime(tlhLastScanAt)}</span>
          )}
        </div>
      </section>

      {notice && (
        <p role="status" className="rounded-xl border border-surface-border bg-surface-card p-4 text-sm text-text-secondary">
          {notice}
        </p>
      )}

      {awaitingConfirmation && confirmingBroker && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/15 p-4 text-sm">
          <p>
            This would be the first real (non-dry-run) order for {confirmingBroker.name}. Confirm in the Broker tab
            that you want to place a real order with this server before sending it.
          </p>
          <button
            type="button"
            onClick={() => { void handleConfirmTrading(); }}
            className="mt-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-amber-950"
          >
            Confirm real trading for {confirmingBroker.name}
          </button>
        </div>
      )}

      <section aria-label="Harvest proposals">
        <h2 className="text-sm font-semibold">Proposals {proposals.length > 0 ? `(${proposals.length})` : ''}</h2>
        {proposals.length === 0 ? (
          <div className="mt-2">
            <EmptyState
              title="No harvest proposals right now"
              body={
                tlhEnabled
                  ? 'The last scan found nothing above your thresholds. Lower the minimums or run Scan now to check again.'
                  : 'Enable scheduled harvesting above, or run Scan now — proposals appear here for your approval, and nothing trades until you approve one.'
              }
            />
          </div>
        ) : (
          <ul className="mt-3 space-y-3">
            {proposals.map((proposal) => (
              <li key={proposal.id} className="rounded-xl border border-surface-border bg-surface-card p-4" data-testid={`tlh-proposal-${proposal.symbol}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold">
                    Sell {formatShares(proposal.shares)} {proposal.symbol}
                    <span className="ml-2 text-xs font-normal text-text-muted">
                      {proposal.brokerName} · {formatShares(proposal.shares)} @ {formatMoney(proposal.currentPrice)} · cost {formatMoney(proposal.costBasisPerShare)}/share
                    </span>
                  </p>
                  <p className="text-sm font-semibold text-red-600 dark:text-red-400" data-testid={`tlh-loss-${proposal.symbol}`}>
                    −{formatMoney(proposal.harvestableLoss)} ({proposal.declinePercent}% down)
                  </p>
                </div>
                <p className="mt-1 text-sm text-text-secondary">
                  {proposal.replacementSymbol && proposal.replacementShares !== undefined && proposal.replacementPrice !== undefined ? (
                    <>
                      Buy {formatShares(proposal.replacementShares)} {proposal.replacementSymbol} @{' '}
                      {formatMoney(proposal.replacementPrice)} (~{formatMoney(proposal.replacementNotional ?? 0)}) with the{' '}
                      {formatMoney(proposal.proceeds)} proceeds.
                    </>
                  ) : (
                    <>{proposal.saleOnlyReason}</>
                  )}
                </p>
                <p className="mt-1 text-xs text-text-muted">
                  Estimated tax saved: {formatMoney(proposal.estimatedTaxSaved)} at your assumed {assumedRate}% rate.{' '}
                  {proposal.replacementSymbol
                    ? `Hold ${proposal.replacementSymbol} until ${formatDate(proposal.holdSubstituteUntil)} before switching back to ${proposal.symbol}.`
                    : ''}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={isDemoMode() || dispatching}
                    onClick={() => setConfirming(proposal)}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Approve &amp; dispatch
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissTlhProposal(proposal.id)}
                    className="rounded-lg border border-surface-border px-4 py-2 text-sm text-text-secondary hover:bg-surface-hover"
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {tlhLastScanSkipped.length > 0 && (
        <section aria-label="Positions skipped by the last scan" className="rounded-xl border border-surface-border bg-surface-card p-4">
          <h2 className="text-sm font-semibold">Skipped by the last scan</h2>
          <ul className="mt-2 space-y-1 text-sm text-text-secondary">
            {tlhLastScanSkipped.map((skipped) => (
              <li key={`${skipped.symbol}-${skipped.brokerId}-${skipped.reason}`}>
                <span className="font-medium">{skipped.symbol}</span> ({skipped.brokerName}) — {skipped.detail}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(tlhAcceptedHarvests.length > 0 || tlhDismissedProposals.length > 0) && (
        <section aria-label="Harvest history" className="rounded-xl border border-surface-border bg-surface-card p-4">
          <h2 className="text-sm font-semibold">History</h2>
          {tlhAcceptedHarvests.length > 0 && (
            <>
              <h3 className="mt-3 text-sm font-medium">Harvested</h3>
              <ul className="mt-1 space-y-1 text-sm text-text-secondary">
                {tlhAcceptedHarvests.map((record, index) => (
                  <li key={`${record.symbol}-${record.harvestedAt}-${index}`}>
                    {record.symbol} — {formatMoney(record.lossAmount)} loss harvested {formatDate(record.harvestedAt)}
                    {record.replacementSymbol ? ` → ${record.replacementSymbol}` : ''}. Not re-harvested within 31 days.
                  </li>
                ))}
              </ul>
            </>
          )}
          {tlhDismissedProposals.length > 0 && (
            <>
              <h3 className="mt-3 text-sm font-medium">Dismissed</h3>
              <p className="mt-1 text-xs text-text-muted">
                A dismissed loser is not re-proposed for 31 days unless its loss grows by more than 20%.
              </p>
              <ul className="mt-1 space-y-1 text-sm text-text-secondary">
                {tlhDismissedProposals.map((record, index) => (
                  <li key={`${record.symbol}-${record.dismissedAt}-${index}`}>
                    {record.symbol} — {formatMoney(record.lossAmount)} loss dismissed {formatDate(record.dismissedAt)}.
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <p className="text-xs text-text-muted">
        Estimate — not tax advice. BYOE tracks lots and reports what its own records imply; it does not give tax
        advice, and your broker&apos;s 1099-B is the authoritative record of your realised gains and losses.
      </p>
      <p className="text-xs text-text-muted">
        Wash-sale rules span accounts BYOE can&apos;t see — a spouse&apos;s account, an IRA or a 401(k) — so a harvest
        BYOE proposes can still be a wash sale elsewhere. Substitutes are suggestions, not a claim that any pair is
        or is not &ldquo;substantially identical&rdquo; under IRS rules; that determination is fact-specific and you
        should check it for your own situation. Harvesting only pays in taxable accounts: Roth and Traditional IRAs
        are never scanned.
      </p>

      <ConfirmDialog
        open={confirming !== null}
        title={`Approve & Dispatch ${confirmingDryRun ? '(Dry-run)' : '(Live)'}`}
        confirmLabel={confirmingDryRun ? 'Dispatch (Dry-run)' : 'Dispatch (Live)'}
        busy={dispatching}
        onConfirm={() => {
          if (!confirming) return;
          const proposal = confirming;
          setConfirming(null);
          void handleDispatch(proposal);
        }}
        onCancel={() => setConfirming(null)}
      >
        {confirming && (
          <div className="space-y-2">
            <p>
              {confirmingDryRun
                ? `Dry-run is ON for ${confirming.brokerName} — this will simulate these trades; no order will be placed.`
                : `Dry-run is OFF for ${confirming.brokerName} — this will place real limit orders. They stay pending until the broker fills them.`}
            </p>
            <ul className="space-y-1">
              {confirmingTrades.map((trade) => (
                <li key={trade.id}>{formatTradeInstruction(trade)}</li>
              ))}
            </ul>
            {confirming.replacementSymbol && (
              <p>
                Hold {confirming.replacementSymbol} until {formatDate(confirming.holdSubstituteUntil)} before
                switching back to {confirming.symbol}.
              </p>
            )}
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
};
