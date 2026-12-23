import React from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import {
  selectDeployCashAlert,
  selectDismissCashAlert,
  selectGetCashAlerts,
} from '../store/slices/mcpSlice.js';
import { AllocationBar } from '../components/AllocationBar.js';
import { formatBrokerLabel, useActiveBrokerOption } from '../components/BrokerSelector.js';
import {
  Wallet,
  Coins,
  LineChart,
  ArrowRight,
  ShieldAlert,
  CheckCircle2,
  Lock,
  X,
} from 'lucide-react';

/**
 * New-cash alerts (feature #3): one banner per broker with a cash
 * increase spotted on a snapshot refresh. "Review deploy plan" is the
 * one-click deploy: it prefills the detected new cash, switches Smart
 * Rebalance to cash-flow-first, and opens it — the user still reviews
 * and approves the plan, and no money moves until then. The copy says
 * "new cash" only: the app cannot tell a deposit from a dividend or
 * other inflow.
 */
const CashAlertsBanner: React.FC = () => {
  // Read through the getCashAlerts getter (not a value selector): under
  // static rendering a value selector sees zustand's initial-state
  // snapshot and would miss alerts recorded after store creation.
  const getCashAlerts = useByoeStore((s) => selectGetCashAlerts(s));
  const cashAlerts = getCashAlerts();
  const dismissCashAlert = useByoeStore((s) => selectDismissCashAlert(s));
  const deployCashAlert = useByoeStore((s) => selectDeployCashAlert(s));
  if (cashAlerts.length === 0) return null;
  return (
    <div className="space-y-3">
      {cashAlerts.map((alert) => (
        <div
          key={alert.id}
          role="status"
          className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-start justify-between gap-4"
        >
          <div className="flex items-start space-x-3">
            <Coins className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-text-primary">
                New cash in {alert.brokerName}: $
                {alert.newCashAmount.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{' '}
                available to deploy
              </p>
              <p className="text-xs text-text-muted mt-1">
                Your cash balance increased — this could be a deposit, dividend, or other
                inflow. Review the deploy plan in Smart Rebalance; no money moves until
                you approve it.
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            <button
              onClick={() => deployCashAlert(alert.id)}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs font-semibold transition"
            >
              Review deploy plan
            </button>
            <button
              onClick={() => dismissCashAlert(alert.id)}
              aria-label="Dismiss cash alert"
              className="p-1.5 rounded-lg hover:bg-emerald-500/20 text-text-muted transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

export const DashboardView: React.FC = () => {
  const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  const getActiveBrokerSnapshot = useByoeStore(s => s.getActiveBrokerSnapshot);
  const getCalculatedPlan = useByoeStore((s) => s.getCalculatedPlan);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const activeBroker = useActiveBrokerOption();

  const recipe = getActiveRecipe();
  const snapshot = getActiveBrokerSnapshot();
  const plan = getCalculatedPlan();
  const brokerLabel = activeBroker ? formatBrokerLabel(activeBroker) : snapshot?.brokerName;

  if (!snapshot || !plan) {
    return (
      <div className="space-y-6">
        <CashAlertsBanner />
        <div className="p-6 rounded-2xl bg-surface-card border border-surface-border text-center">
          <h2 className="text-lg font-semibold text-text-primary">No account connected yet</h2>
          <p className="text-sm text-text-muted mt-2">
            Connect a broker through an MCP server or import a brokerage CSV to see your portfolio here.
          </p>
          <button
            onClick={() => setActiveTab('brokers')}
            className="mt-4 px-4 py-2 rounded-lg bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-sm font-medium hover:bg-emerald-500/30 transition"
          >
            Go to Broker Connections
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <CashAlertsBanner />
      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Total Value */}
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex items-center justify-between text-text-muted text-xs mb-2">
            <span>Total Account Value</span>
            <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="text-2xl font-bold text-text-primary tracking-tight font-mono">
            ${snapshot.totalAccountValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-text-muted mt-1">
            Broker: <span className="text-text-secondary font-medium">{brokerLabel ?? snapshot.brokerName}</span>
          </div>
        </div>

        {/* Total Cash & Sweeps */}
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex items-center justify-between text-text-muted text-xs mb-2">
            <span>Cash & Money Market</span>
            <Coins className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          </div>
          <div className="text-2xl font-bold text-blue-600 dark:text-blue-400 tracking-tight font-mono">
            ${snapshot.totalCash.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-text-muted mt-1 truncate">
            {snapshot.cashSweeps.length > 0 ? (
              <span>Sweeps: {snapshot.cashSweeps.map((c) => `${c.symbol} ($${c.balance})`).join(', ')}</span>
            ) : (
              <span>Settled cash reserve</span>
            )}
          </div>
        </div>

        {/* Invested Equity */}
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex items-center justify-between text-text-muted text-xs mb-2">
            <span>Invested Equity</span>
            <LineChart className="w-4 h-4 text-purple-600 dark:text-purple-400" />
          </div>
          <div className="text-2xl font-bold text-purple-600 dark:text-purple-300 tracking-tight font-mono">
            ${snapshot.totalInvestedEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-text-muted mt-1">
            {snapshot.positions.length} active positions
          </div>
        </div>

        {/* Drift Status */}
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex items-center justify-between text-text-muted text-xs mb-2">
            <span>Max Portfolio Drift</span>
            {plan.isBalanced ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            )}
          </div>
          <div className={`text-2xl font-bold tracking-tight font-mono ${
            plan.isBalanced ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
          }`}>
            {plan.maxDriftPercent}%
          </div>
          <div className="text-[11px] text-text-muted mt-1">
            Threshold: ±{recipe.driftBand.thresholdPercent}% band
          </div>
        </div>
      </div>

      {/* Target vs Actual Table */}
      <div className="rounded-2xl bg-surface-card border border-surface-border overflow-hidden">
        <div className="px-6 py-4 border-b border-surface-border flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">Target vs. Actual Allocations</h3>
            <p className="text-xs text-text-muted mt-0.5">
              Live tracking against "{recipe.name}" with {recipe.cashBuffer.reservePercent}% cash buffer. <button type="button" onClick={() => setActiveTab('analytics')} className="text-emerald-700 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-300 underline">Open Analytics</button>
            </p>
          </div>
          <button
            onClick={() => setActiveTab('rebalance')}
            className="flex items-center space-x-2 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs font-semibold transition"
          >
            <span>Review Rebalance Plan</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-elevated text-text-muted border-b border-surface-border">
              <tr>
                <th className="px-6 py-3 font-semibold">Asset</th>
                <th className="px-4 py-3 font-semibold text-right">Target %</th>
                <th className="px-4 py-3 font-semibold text-right">Actual %</th>
                <th className="px-6 py-3 font-semibold">Allocation Bar</th>
                <th className="px-4 py-3 font-semibold text-right">Drift</th>
                <th className="px-4 py-3 font-semibold text-right">Target Value</th>
                <th className="px-4 py-3 font-semibold text-right">Current Value</th>
                <th className="px-4 py-3 font-semibold text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-border/50 text-text-secondary">
              {plan.drifts.map((d) => {
                const isOver = d.driftPercent > recipe.driftBand.thresholdPercent;
                const isUnder = d.driftPercent < -recipe.driftBand.thresholdPercent;

                return (
                  <tr key={d.symbol} className="hover:bg-surface-hover/40 transition">
                    <td className="px-6 py-3 font-mono font-medium text-text-primary">
                      <div className="flex items-center space-x-2">
                        <span>{d.symbol}</span>
                        {d.isExcluded && (
                          <span
                            title="Excluded / Employer RSU (Do Not Touch)"
                            className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-400 text-[10px] border border-amber-300 dark:border-amber-800/40"
                          >
                            <Lock className="w-2.5 h-2.5" />
                            <span>RSU</span>
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-text-secondary">
                      {d.targetWeight.toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold">
                      {d.actualWeight.toFixed(1)}%
                    </td>
                    <td className="px-6 py-3 w-48">
                      <AllocationBar value={d.actualWeight} target={d.targetWeight} />
                    </td>
                    <td className={`px-4 py-3 text-right font-mono font-semibold ${
                      isOver ? 'text-amber-700 dark:text-amber-400' : isUnder ? 'text-blue-700 dark:text-blue-400' : 'text-text-muted'
                    }`}>
                      {d.driftPercent > 0 ? `+${d.driftPercent.toFixed(1)}%` : `${d.driftPercent.toFixed(1)}%`}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-text-muted">
                      ${d.targetValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-text-secondary">
                      ${d.currentValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                        d.isExcluded
                          ? 'bg-surface-card text-text-muted border-surface-border'
                          : isOver
                          ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/50'
                          : isUnder
                          ? 'bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800/50'
                          : 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50'
                      }`}>
                        {d.isExcluded ? 'Protected' : isOver ? 'Overweight' : isUnder ? 'Underweight' : 'Target'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
