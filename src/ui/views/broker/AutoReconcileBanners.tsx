import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useByoeStore } from '../../store/useByoeStore.js';

// The first-connect auto-reconcile banners from BrokerConnectView. All
// of their data comes straight from the store, so they take no props.
export const AutoReconcileBanners: React.FC = () => {
  const autoReconcileReport = useByoeStore((s) => s.autoReconcileReport);
  const autoReconcileError = useByoeStore((s) => s.autoReconcileError);
  const dismissAutoReconcile = useByoeStore((s) => s.dismissAutoReconcile);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  return (
    <>
    {autoReconcileReport && (
      <div
        role="status"
        className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900"
      >
        <RefreshCw className="w-4 h-4 mt-0.5 shrink-0" />
        <span className="flex-1">
          First connect to {autoReconcileReport.serverName}: the auto-reconcile is ready —{' '}
          {autoReconcileReport.report.summary.matched} matched,{' '}
          {autoReconcileReport.report.summary.mismatched} mismatched,{' '}
          {autoReconcileReport.report.summary.unplanned} unplanned,{' '}
          {autoReconcileReport.report.summary.missing} missing.
          {autoReconcileReport.baselineAdopted
            ? ' No local holdings yet, so the live snapshot was adopted as the baseline.'
            : ' Nothing was applied yet — review it in the Reconcile tab.'}
        </span>
        <button
          onClick={() => setActiveTab('reconcile')}
          className="shrink-0 rounded-lg bg-emerald-500 px-3 py-1 text-xs font-medium text-slate-950 hover:opacity-90"
        >
          Review in Reconcile
        </button>
        <button
          onClick={() => dismissAutoReconcile(autoReconcileReport.serverId)}
          aria-label="Dismiss auto-reconcile report"
          className="shrink-0 rounded-lg border border-sky-200 px-2 py-1 text-xs hover:bg-white/10"
        >
          Dismiss
        </button>
      </div>
    )}
    {autoReconcileError && (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
      >
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
        <span className="flex-1">
          First connect to {autoReconcileError.serverName}: the auto-reconcile could not run —{' '}
          {autoReconcileError.message} It will be retried on the next connect.
        </span>
        <button
          onClick={() => dismissAutoReconcile(autoReconcileError.serverId)}
          aria-label="Dismiss auto-reconcile error"
          className="shrink-0 rounded-lg border border-red-200 px-2 py-1 text-xs hover:bg-white/10"
        >
          Dismiss
        </button>
      </div>
    )}
    </>
  );
};
