import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  GitCompareArrows,
  History,
  RefreshCw,
  Scale,
  Trash2,
} from 'lucide-react';
import { useByoeStore } from '../store/useByoeStore.js';

import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { DisabledReason } from '../components/primitives.js';
import { formatDateTime, formatMoney } from '../components/format.js';
import { CsvExpectedColumns } from '../components/CsvExpectedColumns.js';
import { CsvImportReport } from '../components/CsvImportReport.js';
import {
  POSITIONS_CSV_SPEC,
  TRANSACTIONS_CSV_SPEC,
  type CsvImportResult,
} from '../../core/csvImport.js';
import {
  parsePositionsSnapshotDetailed,
  parseTransactionsCsvDetailed,
  reconcile,
} from '../../core/rebalancing/reconcile.js';
import type { AccountSnapshot } from '../../core/types/portfolio.js';
import type { ExternalTransaction, ReconciliationReport } from '../../core/types/reconcile.js';

const SAMPLE_CSV = [
  'date,symbol,side,quantity,price,fees,id',
  '2026-11-20,VOO,buy,2,500.00,1.00,tx-sample-1',
  '2026-11-21,QQQ,sell,1,410.00,,tx-sample-2',
  '',
].join('\n');

function statusBadge(status: string) {
  const styles: Record<string, string> = {
    matched: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    partial: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    unplanned: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
    missing: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
  };
  return (
    <span className={'inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ' + (styles[status] ?? 'bg-slate-500/15 text-text-secondary border-slate-500/30')}>
      {status}
    </span>
  );
}

export function ReconcileView() {
  const getActiveBrokerSnapshot = useByoeStore((s) => s.getActiveBrokerSnapshot);
  const getCalculatedPlan = useByoeStore((s) => s.getCalculatedPlan);
  const applyReconciliation = useByoeStore((s) => s.applyReconciliation);
  const reconciliationHistory = useByoeStore((s) => s.reconciliationHistory);
  const clearReconciliationHistory = useByoeStore((s) => s.clearReconciliationHistory);
  const refreshMcpSnapshot = useByoeStore((s) => s.refreshMcpSnapshot);
  const activeBrokerId = useByoeStore((s) => s.activeBrokerId);
  const autoReconcileReport = useByoeStore((s) => s.autoReconcileReport);
  const autoReconcileError = useByoeStore((s) => s.autoReconcileError);
  const dismissAutoReconcile = useByoeStore((s) => s.dismissAutoReconcile);
  const markAutoReconcileApplied = useByoeStore((s) => s.markAutoReconcileApplied);

  const [transactions, setTransactions] = useState<ExternalTransaction[] | null>(null);
  const [positions, setPositions] = useState<AccountSnapshot | null>(null);
  const [transactionsFile, setTransactionsFile] = useState('');
  const [transactionsReport, setTransactionsReport] = useState<CsvImportResult<ExternalTransaction> | null>(null);
  const [positionsFile, setPositionsFile] = useState('');
  const [positionsReport, setPositionsReport] = useState<CsvImportResult<AccountSnapshot> | null>(null);
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);
  const [liveLoading, setLiveLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [reportFilter, setReportFilter] = useState('');
  const [holdingsSort, setHoldingsSort] = useState<'symbol' | 'value'>('symbol');

  // A first-connect auto-reconcile report prepared by the store is surfaced
  // here with the same summary, mismatches and corrected holdings as a
  // manual reconcile. Nothing is applied until the user presses
  // "Apply corrections".
  const isAutoReport =
    report !== null && autoReconcileReport !== null && report === autoReconcileReport.report;

  useEffect(() => {
    if (!autoReconcileReport) return;
    if (report === null || report === autoReconcileReport.report) {
      setReport(autoReconcileReport.report);
      setApplied(false);
      setError(null);
    }
  }, [autoReconcileReport, report]);

  const snapshot = getActiveBrokerSnapshot();
  const plan = getCalculatedPlan();
  const appliedKeys = reconciliationHistory.flatMap((r) => r.appliedKeys);
  const expectedHoldings = snapshot?.positions ?? [];
  const plannedTrades = plan?.trades ?? [];

  function readFile(file: File, kind: 'transactions' | 'positions') {
    setError(null);
    setApplied(false);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result ?? '');
        if (kind === 'transactions') {
          const result = parseTransactionsCsvDetailed(text);
          setTransactionsReport(result);
          if (result.prevalidationIssues.length > 0) {
            setTransactions(null);
            setTransactionsFile('');
            setError('Transactions CSV: ' + result.prevalidationIssues[0].message);
            return;
          }
          if (result.errors.length > 0) {
            setTransactions(null);
            setTransactionsFile('');
            setError(
              `Transactions CSV has ${result.errors.length} bad row${result.errors.length === 1 ? '' : 's'} — nothing was imported. See the row errors below.`,
            );
            return;
          }
          setTransactions(result.items);
          setTransactionsFile(file.name + ' (' + result.items.length + ' transactions)');
        } else {
          const result = parsePositionsSnapshotDetailed(text);
          setPositionsReport(result);
          if (result.prevalidationIssues.length > 0) {
            setPositions(null);
            setPositionsFile('');
            setError('Positions CSV: ' + result.prevalidationIssues[0].message);
            return;
          }
          if (result.items.length === 0) {
            setPositions(null);
            setPositionsFile('');
            setError('Positions CSV: no usable positions were found. See the errors below.');
            return;
          }
          setPositions(result.items[0]);
          setPositionsFile(file.name + ' (' + result.items[0].positions.length + ' positions)');
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not read ' + file.name + '.');
      }
    };
    reader.onerror = () => setError('Could not read ' + file.name + '.');
    reader.readAsText(file);
  }
  function runReconcile(positionsOverride?: AccountSnapshot | null, sourceName?: string) {
    setError(null);
    setApplied(false);
  setReconciling(true);
  window.setTimeout(() => {
    try {
      const result = reconcile(
        { holdings: expectedHoldings, plannedTrades },
        {
          transactions: transactions ?? [],
          positions: positionsOverride !== undefined ? positionsOverride : positions,
          sourceName: sourceName ?? (transactionsFile || positionsFile || 'External activity'),
        },
        { alreadyAppliedKeys: appliedKeys },
      );
      setReport(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reconciliation failed.');
  } finally {
    setReconciling(false);
  }
  }, 0);
  }

  async function reconcileLive() {
    setError(null);
    setApplied(false);
    setLiveLoading(true);
    try {
      if (!activeBrokerId) throw new Error('No active broker account. Connect a broker first.');
      await refreshMcpSnapshot(activeBrokerId);
      const live = getActiveBrokerSnapshot();
      if (!live) throw new Error('The live snapshot returned no positions.');
      runReconcile(live, 'Live snapshot (' + live.brokerName + ')');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Live snapshot failed.');
    } finally {
      setLiveLoading(false);
    }
  }

  function downloadSample() {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'byoe-transactions-sample.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleApply() {
    if (!report) return;
    applyReconciliation(report, report.sourceName);
    if (isAutoReport && autoReconcileReport) {
      markAutoReconcileApplied(autoReconcileReport.serverId);
    }
    setApplied(true);
  }

  function handleDismissAutoReport() {
    if (autoReconcileReport) {
      dismissAutoReconcile(autoReconcileReport.serverId);
    }
    setReport(null);
    setApplied(false);
  }

  const canApply = report !== null && !applied && (report.newTransactions.length > 0 || report.positionMismatches.length > 0 || report.correctedHoldings.length > 0);
  const alreadyAppliedAll = report !== null && report.newTransactions.length === 0 && report.alreadyAppliedKeys.length > 0;
  const reportQuery = reportFilter.trim().toUpperCase();
  const filteredTransactions = report ? (reportQuery ? report.transactions.filter((m) => m.transaction.symbol.toUpperCase().includes(reportQuery)) : report.transactions) : [];
  const filteredPlanned = report ? (reportQuery ? report.planned.filter((m) => m.plannedTrade.symbol.toUpperCase().includes(reportQuery)) : report.planned) : [];
  const filteredMismatches = report ? (reportQuery ? report.positionMismatches.filter((m) => m.symbol.toUpperCase().includes(reportQuery)) : report.positionMismatches) : [];
  const filteredHoldings = report ? [...(reportQuery ? report.correctedHoldings.filter((h) => h.symbol.toUpperCase().includes(reportQuery)) : report.correctedHoldings)].sort((a, b) => (holdingsSort === 'value' ? b.currentValue - a.currentValue : a.symbol.localeCompare(b.symbol))) : [];

  return (
    <div className="space-y-6 p-6 text-text-primary">
            
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
                <GitCompareArrows className="h-6 w-6" /> Reconcile
        </h1>
        <p className="mt-1 text-sm text-text-muted">
          Compare what BYOE expects with what actually happened at your broker. Import a
          transactions CSV and/or a positions snapshot, review the report, then explicitly
          apply the corrections. Nothing is applied on import.
        </p>
    {isAutoReport && autoReconcileReport && (
      <div
        role="status"
        className="rounded-md border border-sky-200 bg-sky-50 dark:border-sky-800 dark:bg-sky-950 px-4 py-3 text-sm text-sky-900 dark:text-sky-200"
      >
        <p className="flex items-center gap-2 font-medium">
          <CheckCircle2 className="h-4 w-4" /> First connect to {autoReconcileReport.serverName}
        </p>
        <p className="mt-1">
          BYOE automatically reconciled the live snapshot from this server's first
          successful connect. Review the report below — nothing has been applied yet.
          {autoReconcileReport.report.baselineAdopted &&
            ' No local holdings were recorded yet, so the live snapshot was adopted as the baseline.'}
        </p>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={handleApply}
            disabled={!canApply}
            className="rounded-md bg-sky-600 px-3 py-1.5 font-medium text-slate-950 hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Apply corrections
          </button>
          <button
            type="button"
            onClick={() => setConfirmDismiss(true)}
            className="rounded-md border border-sky-700 px-3 py-1.5 text-sky-100 hover:bg-sky-900"
          >
            Dismiss
          </button>
        </div>
      </div>
    )}
    {autoReconcileError && !isAutoReport && (
      <div
        role="alert"
        className="rounded-md border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950 px-4 py-3 text-sm text-red-900 dark:text-red-200"
      >
        <p className="flex items-center gap-2 font-medium">
          <AlertTriangle className="h-4 w-4" /> First-connect reconcile failed for {autoReconcileError.serverName}
        </p>
        <p className="mt-1">{autoReconcileError.message}</p>
        <p className="mt-1">Nothing was marked as reconciled. It will be retried on the next connect.</p>
        <button
          type="button"
          onClick={() => dismissAutoReconcile(autoReconcileError.serverId)}
          className="mt-3 rounded-md border border-red-700 px-3 py-1.5 text-red-100 hover:bg-red-900"
        >
          Dismiss
        </button>
      </div>
    )}
        <p className="mt-1 text-sm text-text-muted">
          Expected state: {expectedHoldings.length} holdings, {plannedTrades.length} planned trades
          {snapshot ? ' from ' + snapshot.brokerName : ' (no snapshot loaded yet)'}.
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-900 dark:text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-surface-border bg-surface-card p-4">
          <h2 className="font-medium">External transactions (CSV)</h2>
          <CsvExpectedColumns spec={TRANSACTIONS_CSV_SPEC} example="date,symbol,side,quantity,price,fees,id" />
          <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-md bg-surface-elevated px-3 py-2 text-sm hover:bg-surface-hover">
            <FileUp className="h-4 w-4" /> Choose transactions file
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f, 'transactions'); }} />
          </label>
          <button onClick={downloadSample} className="ml-2 inline-flex items-center gap-2 rounded-md bg-surface-elevated px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover">
            <Download className="h-4 w-4" /> Sample CSV
          </button>
          {transactionsFile && <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-300">{transactionsFile}</p>}
          <CsvImportReport result={transactionsReport} failWholeFile />
        </div>
        <div className="rounded-lg border border-surface-border bg-surface-card p-4">
          <h2 className="font-medium">Positions snapshot</h2>
          <p className="mt-1 text-sm text-text-muted">A positions CSV (the same shape as the CSV fallback import) or a JSON AccountSnapshot.</p>
          <CsvExpectedColumns spec={POSITIONS_CSV_SPEC} example="Symbol,Quantity,Last Price,Current Value,Cost Basis" note="A JSON AccountSnapshot is also accepted." />
          <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-md bg-surface-elevated px-3 py-2 text-sm hover:bg-surface-hover">
            <FileUp className="h-4 w-4" /> Choose positions file
            <input type="file" accept=".csv,.json,text/csv,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f, 'positions'); }} />
          </label>
          <button onClick={reconcileLive} disabled={liveLoading} className="ml-2 inline-flex items-center gap-2 rounded-md bg-surface-elevated px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50">
            <RefreshCw className="h-4 w-4" /> {liveLoading ? 'Fetching live snapshot…' : 'Reconcile against live MCP snapshot'}
          </button>
          {positionsFile && <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-300">{positionsFile}</p>}
          <CsvImportReport result={positionsReport} />
        </div>
      </div>

      <div>
        <button onClick={() => runReconcile()} disabled={(!transactions && !positions) || reconciling} title={!transactions && !positions ? 'Choose a transactions CSV or a positions snapshot first' : reconciling ? 'Reconciling...' : 'Run the reconciliation'} aria-disabled={(!transactions && !positions) || reconciling} className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-500 disabled:opacity-50">
          <Scale className="h-4 w-4" /> {reconciling ? 'Reconciling...' : 'Run reconcile'}
        </button>
      {!transactions && !positions && !reconciling && (
        <DisabledReason reason="Choose a transactions CSV or a positions snapshot first." />
      )}
        {report && (
          <button onClick={handleApply} disabled={!canApply} className="ml-2 inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">
            <CheckCircle2 className="h-4 w-4" /> Apply corrections to holdings
          </button>
        )}
        {applied && <span className="ml-3 inline-flex items-center gap-1 text-sm text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4" /> Corrections applied and saved.</span>}
        {alreadyAppliedAll && <span className="ml-3 text-sm text-amber-700 dark:text-amber-300">All transactions in this file were already applied — nothing to apply again.</span>}
      </div>

      {report && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {([['Matched', report.summary.matched], ['Partial', report.summary.partial], ['Unplanned', report.summary.unplanned], ['Missing planned', report.summary.missing], ['Position mismatches', report.summary.mismatched]] as const).map(([label, value]) => (
              <div key={label} className="rounded-lg border border-surface-border bg-surface-card p-3">
                <div className="text-2xl font-semibold">{value}</div>
                <div className="text-xs text-text-muted">{label}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-medium text-text-muted" htmlFor="reconcile-report-filter">Filter report by ticker</label>
            <input id="reconcile-report-filter" value={reportFilter} onChange={(e) => setReportFilter(e.target.value.toUpperCase())} placeholder="e.g. VOO" aria-label="Filter report by ticker" className="w-32 rounded-lg border border-surface-border bg-surface-card px-2 py-1 text-xs" />
            <label className="text-xs font-medium text-text-muted" htmlFor="reconcile-holdings-sort">Holdings sort</label>
            <select id="reconcile-holdings-sort" value={holdingsSort} onChange={(e) => setHoldingsSort(e.target.value as 'symbol' | 'value')} className="rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-xs text-text-primary">
              <option value="symbol">Symbol A-Z</option>
              <option value="value">Value largest first</option>
            </select>
          </div>
          <p className="text-sm text-text-muted">Source: {report.sourceName} · {report.newTransactions.length} new transactions · {report.alreadyAppliedKeys.length} already applied · cash delta {formatMoney(report.correctedCashDelta)}</p>

          <div className="rounded-lg border border-surface-border bg-surface-card p-4">
            <h2 className="font-medium">External transactions</h2>
            {filteredTransactions.length === 0 ? <p className="mt-2 text-sm text-text-muted">{report.transactions.length === 0 ? 'No new transactions to match.' : 'No transactions match this filter.'}</p> : (
              <div className="overflow-x-auto"><table className="mt-2 w-full text-sm">
                <thead><tr className="text-left text-text-muted"><th className="py-1">Date</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Price</th><th>Status</th><th>Reason</th></tr></thead>
                <tbody>
                  {filteredTransactions.map((m) => (
                    <tr key={m.dedupeKey} className="border-t border-surface-border">
                      <td className="py-1">{m.transaction.date}</td><td>{m.transaction.symbol}</td><td>{m.transaction.side}</td>
                      <td>{m.transaction.quantity}</td><td>{formatMoney(m.transaction.price)}</td>
                      <td>{statusBadge(m.status)}</td><td className="text-text-muted">{m.reasons.join(' ') || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-surface-border bg-surface-card p-4">
            <h2 className="font-medium">Planned trades</h2>
            {filteredPlanned.length === 0 ? <p className="mt-2 text-sm text-text-muted">{report.planned.length === 0 ? 'No planned trades in the current plan.' : 'No planned trades match this filter.'}</p> : (
              <div className="overflow-x-auto"><table className="mt-2 w-full text-sm">
                <thead><tr className="text-left text-text-muted"><th className="py-1">Symbol</th><th>Side</th><th>Planned</th><th>Matched</th><th>Status</th><th>Reason</th></tr></thead>
                <tbody>
                  {filteredPlanned.map((m) => (
                    <tr key={m.plannedTrade.id} className="border-t border-surface-border">
                      <td className="py-1">{m.plannedTrade.symbol}</td><td>{m.plannedTrade.side}</td>
                      <td>{m.plannedTrade.shares}</td><td>{m.matchedQuantity}</td>
                      <td>{statusBadge(m.status)}</td><td className="text-text-muted">{m.reasons.join(' ') || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>

          {report.positionMismatches.length > 0 && (
            <div className="rounded-lg border border-surface-border bg-surface-card p-4">
              <h2 className="font-medium">Position mismatches</h2>
              {filteredMismatches.length === 0 ? (
                <p className="mt-2 text-sm text-text-muted">No position mismatches match this filter.</p>
              ) : (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-text-secondary">{filteredMismatches.map((m, i) => <li key={i}><strong>{m.symbol}</strong> ({m.field}): {m.reason}</li>)}</ul>
              )}
            </div>
          )}

          <div className="rounded-lg border border-surface-border bg-surface-card p-4">
            <h2 className="font-medium">Corrected holdings after applying external activity</h2>
            {filteredHoldings.length === 0 ? <p className="mt-2 text-sm text-text-muted">No holdings match this filter.</p> : (<div className="overflow-x-auto"><table className="mt-2 w-full text-sm">
              <thead><tr className="text-left text-text-muted"><th className="py-1">Symbol</th><th>Qty</th><th>Last price</th><th>Cost basis / share</th><th>Value</th></tr></thead>
              <tbody>
                {filteredHoldings.map((h) => (
                  <tr key={h.symbol} className="border-t border-surface-border">
                    <td className="py-1">{h.symbol}</td><td>{h.quantity}</td><td>{formatMoney(h.lastPrice)}</td>
                    <td>{formatMoney(h.costBasisPerShare)}</td><td>{formatMoney(h.currentValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>)}
          </div>
        </div>
      )}

    <ConfirmDialog open={confirmDismiss} title="Dismiss this report?" confirmLabel="Dismiss report" onConfirm={() => { setConfirmDismiss(false); handleDismissAutoReport(); }} onCancel={() => setConfirmDismiss(false)}>
      <p>Dismiss this auto-reconcile report? You can run a new reconcile from the files above at any time.</p>
    </ConfirmDialog>
    <ConfirmDialog open={confirmClearHistory} title="Clear reconciliation history?" confirmLabel="Clear history" danger onConfirm={() => { setConfirmClearHistory(false); clearReconciliationHistory(); }} onCancel={() => setConfirmClearHistory(false)}>
      <p>Clear the reconciliation history? The corrections already applied stay in your holdings, but the dedupe keys are deleted, so re-running the same file could apply the same transactions again.</p>
    </ConfirmDialog>
      <div className="rounded-lg border border-surface-border bg-surface-card p-4">
        <h2 className="flex items-center gap-2 font-medium"><History className="h-4 w-4" /> Reconciliation history</h2>
        {reconciliationHistory.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">No reconciliations applied yet. Applied corrections are stored locally so re-running the same file does not double-apply.</p>
        ) : (
          <>
            <ul className="mt-2 space-y-2 text-sm">
              {[...reconciliationHistory].reverse().map((r) => (
                <li key={r.id} className="rounded border border-surface-border p-2">
                  <span className="font-medium">{formatDateTime(r.appliedAt)}</span> · {r.sourceName} · {r.transactionCount} transactions applied
                  · {r.unplannedCount} unplanned · {r.missingCount} missing · {r.appliedKeys.length} dedupe keys
                </li>
              ))}
            </ul>
            <button onClick={() => setConfirmClearHistory(true)} className="mt-3 inline-flex items-center gap-2 rounded-md bg-surface-elevated px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover">
              <Trash2 className="h-4 w-4" /> Clear history
            </button>
          </>
        )}
      </div>
    </div>
  );
}
