import React, { useEffect, useRef, useState } from 'react';
import type { MidpointCheckResult } from '../../core/orders/midpoint.js';
import { useByoeStore } from '../store/useByoeStore.js';
import { computeDriftReport, shouldProposeRebalance } from '../../core/rebalancing/drift.js';
import { getPositionLots } from '../../core/rebalancing/taxLots.js';
import { SpecificLotPicker } from '../components/SpecificLotPicker.js';
import { DriftMonitor } from '../components/DriftMonitor.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { DisabledReason } from '../components/primitives.js';

import { formatMoney, datedFilename, formatTradeInstruction } from '../components/format.js';
import { validateTicker, validatePositiveNumber } from '../components/validation.js';
import { isDryRunEnabled, type MCPOrderResult } from '../../core/types/broker.js';
import { SleevePicker } from '../components/SleevePicker.js'; import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../core/demo.js';
import {
  Scale,
  
  ArrowDownCircle,
  ArrowUpCircle,
  Copy,
  Download,
  Send,
  Info,
  ShieldCheck,
  Check,
} from 'lucide-react';

export const RebalanceView: React.FC = () => {
const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  const getActiveBrokerSnapshot = useByoeStore((s) => s.getActiveBrokerSnapshot);
  const rebalanceMode = useByoeStore((s) => s.rebalanceMode);
  const cashFlowCashToDeploy = useByoeStore((s) => s.cashFlowCashToDeploy); const setCashFlowCashToDeploy = useByoeStore((s) => s.setCashFlowCashToDeploy);
  const getCalculatedPlan = useByoeStore((s) => s.getCalculatedPlan);
  // Subscribe so the view re-renders when the method changes. Read the
  // flag from getState(): selector reads are stale in static markup (the
  // same pattern as targetQuotesLoading below).
  useByoeStore((s) => s.lotSelectionMethod);
  const lotSelectionMethod = useByoeStore.getState().lotSelectionMethod;
  const washSaleRecentPurchases = useByoeStore((s) => s.washSaleRecentPurchases);
  const addWashSalePurchase = useByoeStore((s) => s.addWashSalePurchase);
  const clearWashSalePurchases = useByoeStore((s) => s.clearWashSalePurchases);
  const sleeves = useByoeStore((s) => s.sleeves);
  const getSleevePlans = useByoeStore((s) => s.getSleevePlans);
  const driftThresholdPercent = useByoeStore((s) => s.driftThresholdPercent);
  const lastDriftCheck = useByoeStore((s) => s.lastDriftCheck);
  const setSleeveDriftThreshold = useByoeStore((s) => s.setSleeveDriftThreshold);
  const runDriftCheck = useByoeStore((s) => s.runDriftCheck);
  const refreshTargetQuotes = useByoeStore((s) => s.refreshTargetQuotes);
  // Subscribe so the view re-renders while quotes are being fetched. Read the
  // flag from getState(): selector reads are stale in static markup.
  useByoeStore((s) => s.targetQuotesLoading);
  const targetQuotesLoading = useByoeStore.getState().targetQuotesLoading;
  // Same subscribe-then-read pattern as targetQuotesLoading, so the error notice appears as soon as a refresh fails for every target.
  useByoeStore((s) => s.targetQuoteError);
  const targetQuoteError = useByoeStore.getState().targetQuoteError;
  // The quote effect below retries when the active broker connects after
  // this view first mounted.
  const activeBrokerStatus = useByoeStore((s) => s.mcpConnectionStatus[s.activeBrokerId]);
  const brokerAccounts = useByoeStore((s) => s.brokerAccounts);
  const activeBrokerId = useByoeStore((s) => s.activeBrokerId);
  useByoeStore((s) => s.activeSleeveId); const activeSleeveId = useByoeStore.getState().activeSleeveId;
  const executeMcpOrderBatch = useByoeStore((s) => s.executeMcpOrderBatch);
  const checkMidpointForTrades = useByoeStore((s) => s.checkMidpointForTrades);
  const confirmTradingForServer = useByoeStore((s) => s.confirmTradingForServer);
  const markTradeComplete = useByoeStore((s) => s.markTradeComplete);
  const showToast = useByoeStore((s) => s.showToast);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);

  const recipe = getActiveRecipe();
  const snapshot = getActiveBrokerSnapshot();
  const wholeAccountPlan = getCalculatedPlan();
  const sleevePlans = getSleevePlans();
  const activeSleevePlan = activeSleeveId ? sleevePlans.find((sp) => sp.sleeve.id === activeSleeveId) : undefined;
  const activeSleeveReadyPlan = activeSleevePlan?.status === 'ready' ? activeSleevePlan.plan.plan : null;
  const plan = activeSleeveId ? activeSleeveReadyPlan : wholeAccountPlan;
  const visibleSleevePlans = activeSleeveId ? sleevePlans.filter((sp) => sp.sleeve.id === activeSleeveId) : sleevePlans;
  const visibleSleeves = activeSleeveId ? sleeves.filter((s) => s.id === activeSleeveId) : sleeves;
  const [overrideGate, setOverrideGate] = useState(false); const [depositError, setDepositError] = useState<string | null>(null);
  const driftReport = snapshot
    ? computeDriftReport({
        sleevePlans: visibleSleevePlans.flatMap((sp) =>
          sp.status === 'ready'
            ? [{ plan: sp.plan, brokerId: sp.brokerId, brokerName: sp.brokerName }]
            : [],
        ),
        blockedSleeves: visibleSleevePlans.flatMap((sp) =>
          sp.status === 'blocked'
            ? [{ sleeveId: sp.sleeve.id, sleeveName: sp.sleeve.name, reason: sp.reason }]
            : [],
        ),
        sleeves: visibleSleeves,
        recipePlan: activeSleeveId ? null : plan,
        recipe,
        snapshot,
        globalThresholdPp: driftThresholdPercent,
      })
    : null;
  const availableCashForDeposit = snapshot ? Math.max(0, snapshot.totalCash - (plan?.reservedCashBuffer ?? 0)) : 0; const cashFlowActive = rebalanceMode === 'cash-flow-first' && (cashFlowCashToDeploy ?? availableCashForDeposit) > 0; const tradesGated = !shouldProposeRebalance(driftReport) && !overrideGate && !cashFlowActive;
const isEmptyPortfolio = !!snapshot && snapshot.positions.length === 0 && (snapshot.totalCash ?? 0) > 0;
const hasNoTrades = !plan || plan.trades.length === 0;
  const maxDriftPp = driftReport
    ? Math.max(
        0,
        ...driftReport.sleeves.map((s) => s.maxAbsDriftPp),
        driftReport.recipe ? driftReport.recipe.maxAbsDriftPp : 0,
      )
    : 0;
  const lastCheckedSnapshotRef = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const key = `${snapshot.accountId}:${snapshot.lastUpdated}`;
    if (lastCheckedSnapshotRef.current === key) return;
    lastCheckedSnapshotRef.current = key;
    runDriftCheck();
  }, [snapshot, runDriftCheck]);

  useEffect(() => {
    if (!snapshot || !recipe) return;
    void refreshTargetQuotes();
  }, [snapshot, recipe, refreshTargetQuotes, activeBrokerStatus]);
// Check drift re-fetches prices first: drift is meaningless while the
  // targets this account does not hold yet have no price. The button shows
  // a busy state while it runs and toasts the outcome, so a check that
  // changes nothing (same prices, same sample data in the demo) still
  // visibly did something.
  const [checkingDrift, setCheckingDrift] = useState(false);
  const handleCheckDrift = async () => {
    setCheckingDrift(true);
    try {
      await refreshTargetQuotes();
      const record = runDriftCheck();
      if (!record) {
        showToast('Drift check complete', 'No snapshot for the active broker — nothing to check.');
        return;
      }
      const breached = new Set([
        ...record.sleeves.flatMap((s) => s.breachedSymbols),
        ...(record.recipe?.breachedSymbols ?? []),
      ]);
      showToast(
        'Drift check complete',
        record.overallIsOverThreshold
          ? `${breached.size} holding${breached.size === 1 ? '' : 's'} over threshold — rebalance suggested below.`
          : 'Within threshold — no rebalance needed.',
      );
    } finally {
      setCheckingDrift(false);
    }
  };
  

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [completedTrades, setCompletedTrades] = useState<Set<string>>(new Set());
  const [purchaseSymbol, setPurchaseSymbol] = useState('');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [purchaseQuantity, setPurchaseQuantity] = useState('');
const [washSaleError, setWashSaleError] = useState<string | null>(null);
const [washSaleField, setWashSaleField] = useState<'symbol' | 'quantity' | 'date' | null>(null);
  const [orderResults, setOrderResults] = useState<MCPOrderResult[] | null>(null);
  const handleAddWashSalePurchase = () => {
  const symbol = purchaseSymbol.trim().toUpperCase();
  const tickerError = validateTicker(symbol);
  if (tickerError) {
    setWashSaleError(tickerError);
    setWashSaleField('symbol');
    return;
  }
  if (!purchaseDate) {
    setWashSaleError('Enter the purchase date.');
    setWashSaleField('date');
    return;
  }
  const purchaseTime = new Date(purchaseDate + 'T00:00:00').getTime();
  if (purchaseTime > Date.now()) {
    setWashSaleError('The purchase date cannot be in the future.');
    setWashSaleField('date');
    return;
  }
  if (Date.now() - purchaseTime > 30 * 24 * 60 * 60 * 1000) {
    setWashSaleError('The wash-sale window is 30 days. Enter a purchase from the last 30 days.');
    setWashSaleField('date');
    return;
  }
  const qty = validatePositiveNumber(purchaseQuantity, 'Shares', { min: 0 });
  if (qty.error || qty.value === undefined || qty.value === 0) {
    setWashSaleError(qty.error ?? 'Enter a number of shares greater than 0.');
    setWashSaleField('quantity');
    return;
  }
  addWashSalePurchase({ symbol, quantity: qty.value, date: purchaseDate });
  setPurchaseSymbol('');
  setPurchaseQuantity('');
  setWashSaleError(null);
  setWashSaleField(null);
};

  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [confirmDispatch, setConfirmDispatch] = useState(false);
  const [tradeFilter, setTradeFilter] = useState('');
  const [tradeSort, setTradeSort] = useState<'symbol' | 'notional'>('symbol');
  const [midpointChecks, setMidpointChecks] = useState<MidpointCheckResult[] | null>(null);
  const [midpointConfirmed, setMidpointConfirmed] = useState(false);
  const [midpointChecking, setMidpointChecking] = useState(false);
  const activeBroker = brokerAccounts.find((b) => b.id === activeBrokerId);
    const tradeSignature = plan ? plan.trades.map((t) => `${t.symbol}:${t.side}:${t.shares}:${t.limitPrice ?? ''}`).join('|') : '';
  useEffect(() => {
    setMidpointChecks(null);
    setMidpointConfirmed(false);
  }, [tradeSignature]);

const handleDispatch = async () => { if (isDemoMode()) { setOrderNotice(DEMO_DISABLED_MESSAGE); return; }
    if (!plan) return;
    if (!activeBroker || activeBroker.type !== 'mcp') {
      setOrderNotice('No active MCP broker server. Connect a broker in the Broker tab first.');
      return;
    }
    if (plan.trades.length === 0) {
      setOrderNotice('No trades to dispatch.');
      return;
    }
    // Midpoint / bid-ask protection: check the limit prices against the
    // broker's current quotes before dispatching. A far-from-midpoint trade
    // needs the explicit confirmation below; a missing quote never blocks.
    setMidpointChecking(true);
    let checks: MidpointCheckResult[];
    try {
      checks = await checkMidpointForTrades(activeBroker.id, plan.trades);
    } finally {
      setMidpointChecking(false);
    }
    setMidpointChecks(checks);
    if (checks.some((c) => c.check.level === 'far') && !midpointConfirmed) {
      setOrderNotice('One or more limit prices are far from the midpoint - review the warning below and confirm to dispatch them unchanged.');
      return;
    }
    setDispatching(true);
    try {
      const outcome = await executeMcpOrderBatch(activeBroker.id, plan.trades);
      if (outcome.needsConfirmation) {
        setAwaitingConfirmation(true);
        setOrderNotice(outcome.message ?? 'Confirmation required before the first real order.');
        return;
      }
      setAwaitingConfirmation(false);
      setOrderResults(outcome.results);
      if (outcome.dryRun) {
        setOrderNotice('Dry run - no order was placed. ' + plan.trades.length + ' trade(s) were simulated for ' + activeBroker.name + '.');
        showToast('Dry run complete', 'No order was placed. Simulated results are shown below.');
      } else {
        setOrderNotice('Orders placed with ' + activeBroker.name + ' as limit orders. Placed is not filled: they stay pending until the broker fills them. See results below and the Orders tab.');
        showToast('Order Batch Dispatched', 'Batch sent to ' + activeBroker.name + '.');
      }
    } finally {
      setDispatching(false);
    }
  };
  const handleConfirmTrading = async () => {
    if (!activeBroker) return;
    await confirmTradingForServer(activeBroker.id);
    setAwaitingConfirmation(false);
    setOrderNotice('Real trading confirmed for ' + activeBroker.name + '. Press Approve & Dispatch again to send the real order.');
  };


  if (!snapshot || !plan) {
    return (
      <div className="space-y-6">
                
        <div className="p-6 rounded-2xl bg-surface-card border border-surface-border text-center">
          <h2 className="text-lg font-semibold text-text-primary">No account to rebalance yet</h2>
          <p className="text-sm text-text-muted mt-2">
            Connect a broker through an MCP server or import a brokerage CSV to calculate a rebalance plan.
          </p>
          <button
            onClick={() => setActiveTab('brokers')}
            className="mt-4 px-4 py-2 rounded-lg bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 text-sm font-medium hover:bg-emerald-500/30 transition"
          >
            Go to Broker Connections
          </button>

        </div>
      </div>
    );
  }

  const handleCopyOrder = (trade: any) => {
    const text = formatTradeInstruction(trade);
    navigator.clipboard.writeText(text);
    setCopiedId(trade.id);
    setTimeout(() => setCopiedId(null), 2000);
    showToast('Copied to Clipboard', text);
  };

  const handleCopyAllChecklist = () => {
    let checklist = `UPTIER BYOE REBALANCE CHECKLIST - ${new Date().toLocaleDateString()}\n`;
    checklist += `Recipe: ${recipe.name} | Broker: ${snapshot.brokerName}\n`;
    checklist += `Mode: ${plan.mode.toUpperCase()} | Total Value: $${plan.totalAccountValue.toLocaleString()}\n\n`;

    if (plan.sellOrders.length > 0) {
      checklist += `--- SELL ORDERS (EXECUTE FIRST — UNLOCK CASH) ---\n`;
      plan.sellOrders.forEach((o, i) => {
        checklist += `${i + 1}. ${formatTradeInstruction(o)}\n`;
      });
      checklist += `\n`;
    }

    if (plan.buyOrders.length > 0) {
      checklist += `--- BUY ORDERS (DEPLOY CASH) ---\n`;
      plan.buyOrders.forEach((o, i) => {
        checklist += `${i + 1}. ${formatTradeInstruction(o)}\n`;
      });
      checklist += `\n`;
    }

    checklist += `Cash Buffer Reserved: $${plan.reservedCashBuffer}\n`;
    checklist += `Projected Residual Cash: $${plan.projectedResidualCash}\n`;

    navigator.clipboard.writeText(checklist);
    showToast('Checklist Copied', 'All sequential trades copied to clipboard.');
  };

  const handleExportCsv = () => {
    let csv = `Phase,Action,Symbol,Shares,EstimatedPrice,NotionalValue,CurrentWeight,ProjectedWeight,Reason\n`;
    plan.sellOrders.forEach((o) => {
      csv += `1,SELL,${o.symbol},${o.shares},${o.estimatedPrice},${o.notionalValue},${o.currentWeight}%,${o.projectedWeight}%,"${o.reason}"\n`;
    });
    plan.buyOrders.forEach((o) => {
      csv += `2,BUY,${o.symbol},${o.shares},${o.estimatedPrice},${o.notionalValue},${o.currentWeight}%,${o.projectedWeight}%,"${o.reason}"\n`;
    });

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = datedFilename('rebalance-plan');
    a.click();
    URL.revokeObjectURL(url);
    showToast('CSV Exported', 'Trade checklist exported successfully.');
  };

  const toggleTradeDone = (id: string) => {
    setCompletedTrades((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
        markTradeComplete(id);
      }
      return next;
    });
  };
  return (    <div className="space-y-6">
          
          <SleevePicker />
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-text-primary">Smart Rebalance Engine & Guardrails</h2>
              <p className="text-xs text-text-muted mt-0.5">
                Human-in-the-loop trade sequencer. Sells are queued first to free up settled cash before buying.
              </p>
            </div>
          </div>

        </div>

        {/* Mode Explanatory Notice */}
        <div className={`p-3.5 rounded-xl border text-xs flex items-start space-x-2.5 ${
          rebalanceMode === 'tax-smart'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/20 dark:border-emerald-800/40 dark:text-emerald-300'
            : rebalanceMode === 'cash-flow-first' ? 'bg-violet-50 border-violet-200 text-violet-800 dark:bg-violet-950/20 dark:border-violet-800/40 dark:text-violet-300' : 'bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-950/20 dark:border-blue-800/40 dark:text-blue-300'
        }`}>
          <Info className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            {rebalanceMode === 'cash-flow-first' ? (<span><strong>Cash-Flow-First Mode Active:</strong> Deploys your cash into underweight holdings only. No sells unless a holding is so overweight that buys alone cannot bring it within tolerance — any forced sell is listed with its reason.</span>) : rebalanceMode === 'tax-smart' ? (
              <span>
                <strong>Tax-Smart Mode Active:</strong> Incoming cash ($
                {snapshot.totalCash.toLocaleString()}) is deployed exclusively into underweight stocks.
                Zero SELL orders will be generated, preserving your long-term capital gains and avoiding taxable events.
              </span>
            ) : (
              <span>
                <strong>Full Rebalance Mode Active:</strong> Trims overweight winners and reallocates proceeds into underweight holdings.
                Orders are deterministically sequenced: <strong>SELL orders execute first</strong> to unlock settled purchasing power before BUY orders dispatch.
              </span>
            )}
          </div>
        </div>
      </div>

      {rebalanceMode === 'cash-flow-first' && (<div className="rounded-xl border border-violet-300 dark:border-violet-800/40 bg-violet-100/60 dark:bg-violet-950/20 p-4"><label htmlFor="cash-flow-deposit" className="block text-xs font-semibold text-violet-800 dark:text-violet-200">Cash to deploy ($)</label><input key={rebalanceMode} id="cash-flow-deposit" type="number" min={0} step={0.01} defaultValue={cashFlowCashToDeploy ?? availableCashForDeposit} onChange={(event) => { const raw = event.target.value; if (raw === '') { setDepositError(null); setCashFlowCashToDeploy(null); return; } const { value, error } = validatePositiveNumber(raw, 'Cash to deploy', { min: 0 }); if (error) { setDepositError(error); return; } setDepositError(null); setCashFlowCashToDeploy(value ?? 0); }} className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary" /><p className="mt-1 text-xs text-text-muted">Defaults to available cash (${availableCashForDeposit.toLocaleString(undefined, { minimumFractionDigits: 2 })}). Enter a deposit to deploy new money instead.</p>{depositError && <p className="mt-1 text-xs text-red-700 dark:text-red-400">{depositError}</p>}</div>)} {/* Compact account summary strip - DriftMonitor below gets the full width */}
      <div data-testid="rebalance-summary" className="flex flex-wrap gap-2">
        <div className="min-w-[160px] flex-1 rounded-lg border border-surface-border bg-surface-card px-3 py-2">
          <span className="block text-[11px] text-text-muted">Total Account Value</span>
          <span className="text-sm font-bold font-mono text-text-primary">
            ${plan.totalAccountValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>

  
        <div className="min-w-[160px] flex-1 rounded-lg border border-surface-border bg-surface-card px-3 py-2">
          <span className="block text-[11px] text-text-muted">
            Reserved Cash Buffer ({plan.cashBufferPercent}%)
          </span>
          <span className="text-sm font-bold font-mono text-text-secondary">
            ${plan.reservedCashBuffer.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>

        <div className="min-w-[160px] flex-1 rounded-lg border border-surface-border bg-surface-card px-3 py-2">
          <span className="block text-[11px] text-text-muted">Deployable Purchasing Power</span>
          <span className="text-sm font-bold font-mono text-emerald-700 dark:text-emerald-400">
            ${plan.availableCashToDeploy.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>

        <div className="min-w-[160px] flex-1 rounded-lg border border-surface-border bg-surface-card px-3 py-2">
          <span className="block text-[11px] text-text-muted">Projected Residual Cash</span>
          <span className="text-sm font-bold font-mono text-blue-700 dark:text-blue-400">
            ${plan.projectedResidualCash.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>
  
      </div>

    {targetQuoteError && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-50 dark:bg-red-950/20 px-4 py-3 text-sm text-red-800 dark:text-red-200">{targetQuoteError}</p>}
    <DriftMonitor
      report={driftReport}
      sleeves={visibleSleeves}
      lastDriftCheck={lastDriftCheck}
      onSleeveThresholdChange={setSleeveDriftThreshold}
  onCheckDrift={handleCheckDrift}
  checking={checkingDrift}
  />

  {isEmptyPortfolio && (
    <div data-testid="empty-portfolio-banner" className="rounded-xl border border-sky-500/40 bg-sky-50 dark:bg-sky-950/20 px-4 py-3">
      <h3 className="text-sm font-semibold text-sky-800 dark:text-sky-200">No holdings yet — buying from cash</h3>
      <p className="mt-1 text-sm text-text-secondary">
        This account holds no positions. The plan below buys the recipe targets from the account's cash — no holdings are needed first.
      </p>
    </div>
  )}


      {rebalanceMode === 'cash-flow-first' && plan?.cashFlowSummary && (<div className="rounded-xl border border-violet-300 dark:border-violet-800/40 bg-violet-100/60 dark:bg-violet-950/20 p-4"><h3 className="text-sm font-semibold text-violet-800 dark:text-violet-200">Cash-flow-first summary</h3><p className="mt-1 text-sm text-text-secondary">Cash to deploy ${plan.cashFlowSummary.cashToDeploy.toLocaleString(undefined, { minimumFractionDigits: 2 })} · Deployed ${plan.cashFlowSummary.deployedCash.toLocaleString(undefined, { minimumFractionDigits: 2 })} · Not deployed ${plan.cashFlowSummary.undeployedCash.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>{plan.cashFlowSummary.noBuySymbols.length > 0 && (<p className="mt-1 text-xs text-text-muted">Already at or above target (no buy): {plan.cashFlowSummary.noBuySymbols.join(', ')}</p>)}{plan.cashFlowSummary.forcedSells.length > 0 ? (<ul className="mt-1 space-y-1 text-xs text-text-secondary">{plan.cashFlowSummary.forcedSells.map((forced) => (<li key={forced.symbol}><strong>{forced.symbol}</strong> — {forced.shares} shares (${forced.notionalValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}): {forced.reason}</li>))}</ul>) : (<p className="mt-1 text-xs text-text-muted">No forced sells — the buys alone were enough.</p>)}</div>)} {plan.washSaleDecisions && plan.washSaleDecisions.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <h3 className="text-sm font-bold text-amber-900">Wash-sale guard (30 days)</h3>
          <ul className="mt-2 space-y-1 text-xs text-amber-800">
            {plan.washSaleDecisions.map((decision) => (
              <li key={decision.tradeId + decision.action}>
                <span className="font-semibold">{decision.symbol} {decision.side}</span> - {decision.action}
                {decision.replacementSymbol ? ' - replacement proposed: ' + decision.replacementSymbol : ''} - {decision.reason}
              </li>
            ))}
          </ul>
          {plan.blockedTrades && plan.blockedTrades.length > 0 && (
            <p className="mt-2 text-xs font-semibold text-amber-900">Blocked trades are removed from the plan above: {plan.blockedTrades.map((t) => t.symbol + ' ' + t.side).join(', ')}</p>
          )}
        </div>
      )}
{plan.pendingOrdersApplied && plan.pendingOrdersApplied.length > 0 && (
  <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 p-3">
    <h3 className="text-sm font-bold text-sky-900">Pending orders already cover part of this plan</h3>
    <p className="mt-1 text-xs text-sky-800">
      Working pending orders for {plan.pendingOrdersApplied.join(', ')} were counted toward your holdings, so those trades were shrunk or skipped instead of being re-placed. See the Orders tab.
    </p>
  </div>
)}
{plan.excessPending && plan.excessPending.length > 0 && (
  <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
    <h3 className="text-sm font-bold text-amber-900">Pending orders exceed what this plan needs — review them</h3>
    <ul className="mt-1 space-y-1 text-xs text-amber-800">
      {plan.excessPending.map((excess) => (
        <li key={excess.symbol + excess.side}>
          {excess.symbol}: {excess.pendingQuantity} pending {excess.side === 'BUY' ? 'buy' : 'sell'} — {excess.excessQuantity} more than the plan needs. {excess.reason} Nothing was auto-cancelled.
        </li>
      ))}
    </ul>
  </div>
)}
      <div className="mt-4 rounded-xl border border-surface-border bg-surface-card p-3">
        <h3 className="text-sm font-bold text-text-primary">Recent purchases (for the wash-sale check)</h3>
        <p className="mt-1 text-xs text-text-muted">The guard checks planned repurchases in this plan and the purchases you list here. It does not have your broker purchase history, so add any purchase of a holding made in the last 30 days.</p>
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); handleAddWashSalePurchase(); }}>
          <input value={purchaseSymbol} onChange={(e) => { setPurchaseSymbol(e.target.value.toUpperCase()); setWashSaleField(null); setWashSaleError(null); }} placeholder="Symbol, e.g. VOO" aria-invalid={washSaleField === 'symbol'} className={washSaleField === 'symbol' ? 'w-32 rounded-lg border border-red-500 bg-surface-input px-2 py-1 text-xs text-text-primary placeholder:text-text-muted' : 'w-32 rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-xs text-text-primary placeholder:text-text-muted'} />
          <input type="date" value={purchaseDate} onChange={(e) => { setPurchaseDate(e.target.value); setWashSaleField(null); setWashSaleError(null); }} aria-invalid={washSaleField === 'date'} className={washSaleField === 'date' ? 'rounded-lg border border-red-500 bg-surface-input px-2 py-1 text-xs text-text-primary placeholder:text-text-muted' : 'rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-xs text-text-primary placeholder:text-text-muted'} />
          <input type="number" min="0" step="0.001" value={purchaseQuantity} onChange={(e) => { setPurchaseQuantity(e.target.value); setWashSaleField(null); setWashSaleError(null); }} placeholder="Shares" aria-invalid={washSaleField === 'quantity'} className={washSaleField === 'quantity' ? 'w-24 rounded-lg border border-red-500 bg-surface-input px-2 py-1 text-xs text-text-primary placeholder:text-text-muted' : 'w-24 rounded-lg border border-surface-border bg-surface-input px-2 py-1 text-xs text-text-primary placeholder:text-text-muted'} />
          <button type="submit" className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-bold text-white">Add purchase</button>
          {washSaleRecentPurchases.length > 0 && (<button type="button" onClick={clearWashSalePurchases} className="rounded-lg border border-surface-border bg-surface-input px-3 py-1 text-xs font-semibold text-text-secondary">Clear</button>)}
        </form>
        {washSaleError && (
          <p role="alert" className="mt-2 text-xs font-medium text-red-600">{washSaleError}</p>
        )}
        {washSaleRecentPurchases.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs text-text-secondary">
            {washSaleRecentPurchases.map((purchase, index) => (
              <li key={purchase.symbol + purchase.date + index}>{purchase.symbol} - {purchase.quantity} shares on {purchase.date}</li>
            ))}
          </ul>
        )}
      </div>
      
      {driftReport && !driftReport.overallIsOverThreshold && !cashFlowActive && (
      <div className="rounded-2xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/20 px-6 py-4">
        <p className="font-medium text-emerald-800 dark:text-emerald-200">{isEmptyPortfolio && plan.skippedTargets && plan.skippedTargets.length > 0 ? 'Prices are missing: BUY orders cannot be priced yet.' : 'Within threshold \u2014 no rebalance is needed.'}</p>
        <p className="mt-1 text-sm text-text-muted">
          {isEmptyPortfolio && plan.skippedTargets && plan.skippedTargets.length > 0 ? 'No prices could be fetched for the recipe targets, so no BUY orders can be proposed yet.' : 'Max drift is ' + maxDriftPp.toFixed(2) + ' pp, under the ' + driftReport.globalThresholdPp + ' pp threshold (as of ' + driftReport.asOfDate + '). No trades are proposed.'}
        </p>
        {!overrideGate ? (
          <button
            type="button"
            onClick={() => setOverrideGate(true)}
            className="mt-2 text-sm underline text-emerald-700 dark:text-emerald-300"
          >
            Review plan anyway
          </button>
        ) : (
          <p className="mt-1 text-sm text-text-muted">
            {plan.skippedTargets && plan.skippedTargets.length > 0 ? plan.skippedTargets.map((skipped) => skipped.reason).join(' ') : 'Showing the plan anyway \u2014 no rebalance is needed.'}
          </p>
        )}
      </div>
  
    )}

    {/* Review Orders: sells and buys in one section */}
    {!tradesGated && (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-text-primary">Review Orders</h2>
        <p className="mt-1 text-xs text-text-muted">
          {plan.sellOrders.length > 0
            ? 'Sell orders run first to unlock settled cash; buy orders are funded by the cash already in this account plus the sell proceeds.'
            : 'Buys are funded by the cash already in this account — underweight holdings are topped up from idle cash first, so no sells were needed to fund these buys.'}
        </p>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label htmlFor="rebalance-trade-filter" className="text-xs font-medium text-text-muted">Filter trades</label>
        <input id="rebalance-trade-filter" type="search" value={tradeFilter} onChange={(e) => setTradeFilter(e.target.value)} placeholder="Filter by ticker, e.g. VOO" aria-label="Filter trades by ticker" className="rounded border border-surface-border px-2 py-1 text-sm" />
        <label htmlFor="rebalance-trade-sort" className="text-xs font-medium text-text-muted">Sort</label>
        <select id="rebalance-trade-sort" value={tradeSort} onChange={(e) => setTradeSort(e.target.value as 'symbol' | 'notional')} aria-label="Sort trades" className="rounded border border-surface-border bg-surface-input px-2 py-1 text-sm text-text-primary">
          <option value="symbol">Ticker A–Z</option>
          <option value="notional">Largest first</option>
        </select>
      </div>
      {!tradesGated && plan.sellOrders.length > 0 && (
        <div className="rounded-2xl bg-surface-card border border-surface-border overflow-hidden">
          <div className="px-6 py-4 border-b border-surface-border bg-amber-50 dark:bg-amber-950/20 flex items-center justify-between">
            <div className="flex items-center space-x-2.5">
              <ArrowDownCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h3 className="text-sm font-bold text-amber-800 dark:text-amber-300">
                Sell orders
              </h3>
            </div>
            <span className="text-xs font-mono font-bold text-amber-700 dark:text-amber-400">
              {plan.sellOrders.length} order{plan.sellOrders.length > 1 ? 's' : ''}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-elevated text-text-muted border-b border-surface-border">
                <tr>
                  <th className="px-6 py-3 font-semibold">Reviewed</th>
                  <th className="px-4 py-3 font-semibold">Symbol</th>
                  <th className="px-4 py-3 font-semibold text-right">Shares</th>
                  <th className="px-4 py-3 font-semibold text-right">Est. Price</th>
                  <th className="px-4 py-3 font-semibold text-right">Limit</th>
                  <th className="px-4 py-3 font-semibold text-right">Est. Proceeds</th>
                  <th className="px-4 py-3 font-semibold text-center">Weight Shift</th>
                  <th className="px-6 py-3 font-semibold">Reason</th>
                  <th className="px-4 py-3 font-semibold text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border/50 text-text-secondary">
                {plan.sellOrders.filter((t) => t.symbol.toLowerCase().includes(tradeFilter.toLowerCase())).sort((a, b) => (tradeSort === 'symbol' ? a.symbol.localeCompare(b.symbol) : (b.notionalValue || 0) - (a.notionalValue || 0))).map((trade) => {
                  const isDone = completedTrades.has(trade.id);
                  const position = snapshot?.positions.find((p) => p.symbol.toUpperCase() === trade.symbol.toUpperCase());
                  const lots = position ? getPositionLots(position) : [];
                  return (
                    <React.Fragment key={trade.id}>
                    <tr
                      className={`transition ${isDone ? 'bg-slate-500/10' : 'hover:bg-surface-hover/40'}`}
                    >
                      <td className="px-6 py-3">
                        <input
                          type="checkbox"
                          checked={isDone}
                          aria-label={`Mark ${trade.symbol} as reviewed`}
                          onChange={() => toggleTradeDone(trade.id)}
                          className="accent-amber-500 rounded cursor-pointer"
                        />
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-text-primary">
                        {trade.symbol}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-amber-700 dark:text-amber-400">
                        {trade.shares}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-text-muted">
                        ${trade.estimatedPrice.toFixed(2)}
                      </td>
<td className="px-4 py-3 text-right font-mono text-sky-700 dark:text-sky-300">
  {trade.limitPrice ? `$${trade.limitPrice.toFixed(2)}` : '—'}
</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-text-primary">
                        +${trade.notionalValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </td>
                      <td className="px-4 py-3 text-center font-mono text-[11px] text-text-muted">
                        {trade.currentWeight}% →{' '}
                        <span className="text-amber-700 dark:text-amber-300 font-semibold">{trade.projectedWeight}%</span>
                      </td>
                      <td className="px-6 py-3 text-text-muted text-[11px]">{trade.reason}</td>
                      <td className="px-4 py-3 text-center">
                        <button
                          onClick={() => handleCopyOrder(trade)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-surface-card hover:bg-surface-hover text-text-secondary border border-surface-border transition text-xs font-medium"
                          title="Copy trade instruction to clipboard"
                          aria-label={`Copy trade instruction for ${trade.symbol} to clipboard`}
                        >
                          {copiedId === trade.id ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedId === trade.id ? 'Copied' : 'Copy'}
                        </button>
                      </td>
                    </tr>
                    {lotSelectionMethod === 'specific' && (
                      <tr className="bg-surface-elevated/40">
                        <td colSpan={9} className="px-6 py-3">
                          <SpecificLotPicker symbol={trade.symbol} lots={lots} sellPrice={trade.estimatedPrice} realizedGainLoss={trade.realizedGainLoss} />
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(
      <div className="rounded-2xl bg-surface-card border border-surface-border overflow-hidden">
        <div className="px-6 py-4 border-b border-surface-border bg-emerald-50 dark:bg-emerald-950/20 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <ArrowUpCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-sm font-bold text-emerald-800 dark:text-emerald-300">
              Buy orders
            </h3>
          </div>
          <span className="text-xs font-mono font-bold text-emerald-700 dark:text-emerald-400">
            {plan.buyOrders.length} order{plan.buyOrders.length > 1 ? 's' : ''}
          </span>
        </div>

        {plan.buyOrders.length === 0 ? (
          targetQuotesLoading ? (
            <div className="p-8 text-center text-text-muted text-xs">
              Fetching prices for the targets this account does not hold yet…
            </div>
          ) : plan.skippedTargets && plan.skippedTargets.length > 0 ? (
            <div className="p-8 text-left text-text-muted text-xs">
              <ul className="list-disc pl-5 space-y-1">
                {plan.skippedTargets.map((skipped) => (
                  <li key={skipped.symbol}>{skipped.reason}</li>
                ))}
              </ul>
            </div>
          ) : snapshot && snapshot.positions.length === 0 && (snapshot.totalCash ?? 0) <= 0 ? (
            <div className="p-8 text-center text-text-muted text-xs">
              No cash to deploy. Add cash to this account to buy the recipe targets.
            </div>
          ) : (
            <div className="p-8 text-center text-text-muted text-xs">
              No BUY orders required. Portfolio is already within configured drift thresholds.
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-elevated text-text-muted border-b border-surface-border">
                <tr>
                  <th className="px-6 py-3 font-semibold">Reviewed</th>
                  <th className="px-4 py-3 font-semibold">Symbol</th>
                  <th className="px-4 py-3 font-semibold text-right">Shares</th>
                  <th className="px-4 py-3 font-semibold text-right">Est. Price</th>
                  <th className="px-4 py-3 font-semibold text-right">Limit</th>
                  <th className="px-4 py-3 font-semibold text-right">Notional Cost</th>
                  <th className="px-4 py-3 font-semibold text-center">Weight Shift</th>
                  <th className="px-6 py-3 font-semibold">Reason</th>
                  <th className="px-4 py-3 font-semibold text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border/50 text-text-secondary">
                {plan.buyOrders.filter((t) => t.symbol.toLowerCase().includes(tradeFilter.toLowerCase())).sort((a, b) => (tradeSort === 'symbol' ? a.symbol.localeCompare(b.symbol) : (b.notionalValue || 0) - (a.notionalValue || 0))).map((trade) => {
                  const isDone = completedTrades.has(trade.id);
                  return (
                    <tr
                      key={trade.id}
                      className={`transition ${isDone ? 'bg-slate-500/10' : 'hover:bg-surface-hover/40'}`}
                    >
                      <td className="px-6 py-3">
                        <input
                          type="checkbox"
                          checked={isDone}
                          aria-label={`Mark ${trade.symbol} as reviewed`}
                          onChange={() => toggleTradeDone(trade.id)}
                          className="accent-emerald-500 rounded cursor-pointer"
                        />
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-text-primary">
                        {trade.symbol}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {trade.shares}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-text-muted">
                        ${trade.estimatedPrice.toFixed(2)}
                      </td>
<td className="px-4 py-3 text-right font-mono text-sky-700 dark:text-sky-300">
  {trade.limitPrice ? `$${trade.limitPrice.toFixed(2)}` : '—'}
</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-text-primary">
                        -${trade.notionalValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </td>
                      <td className="px-4 py-3 text-center font-mono text-[11px] text-text-muted">
                        {trade.currentWeight}% →{' '}
                        <span className="text-emerald-700 dark:text-emerald-300 font-semibold">{trade.projectedWeight}%</span>
                      </td>
                      <td className="px-6 py-3 text-text-muted text-[11px]">{trade.reason}</td>
                      <td className="px-4 py-3 text-center">
                        <button
                          onClick={() => handleCopyOrder(trade)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-surface-card hover:bg-surface-hover text-text-secondary border border-surface-border transition text-xs font-medium"
                          title="Copy trade instruction to clipboard"
                          aria-label={`Copy trade instruction for ${trade.symbol} to clipboard`}
                        >
                          {copiedId === trade.id ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedId === trade.id ? 'Copied' : 'Copy'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}
    </div>
    )}

      <ConfirmDialog open={confirmDispatch} title={`Approve & Dispatch ${isDryRunEnabled(activeBroker) ? '(Dry-run)' : '(Live)'}`} confirmLabel={isDryRunEnabled(activeBroker) ? 'Dispatch (Dry-run)' : 'Dispatch (Live)'} onConfirm={() => { setConfirmDispatch(false); void handleDispatch(); }} onCancel={() => setConfirmDispatch(false)}>
        <p>Review the order summary before anything moves. The existing first-real-order confirmation and midpoint check still apply after this.</p>
        <dl className="mt-3 space-y-1 text-sm">
          <div className="flex justify-between"><dt>Orders</dt><dd className="font-semibold">{plan ? plan.sellOrders.length + plan.buyOrders.length : 0}</dd></div>
          <div className="flex justify-between"><dt>Estimated total</dt><dd className="font-semibold">{formatMoney(plan ? [...plan.sellOrders, ...plan.buyOrders].reduce((sum, t) => sum + (t.notionalValue || 0), 0) : 0)}</dd></div>
          <div className="flex justify-between"><dt>Broker</dt><dd>{activeBroker?.name ?? 'None selected'}</dd></div>
          <div className="flex justify-between"><dt>Mode</dt><dd>{isDryRunEnabled(activeBroker) ? 'Dry-run — simulated, no live order is placed' : 'Live — real limit orders, pending until filled'}</dd></div>
        </dl>
      </ConfirmDialog>
      {/* Execution Actions Toolbar */}
      <div className="p-4 rounded-2xl bg-surface-card border border-surface-border flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center space-x-2 text-xs text-text-muted">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <span>Human-in-the-Loop: Orders are never executed automatically without your confirmation.</span>{isDemoMode() && <span className="font-semibold text-amber-700 dark:text-amber-400">{DEMO_DISABLED_MESSAGE}</span>}
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={handleCopyAllChecklist}
            disabled={tradesGated}
            aria-disabled={tradesGated}
            title={tradesGated ? 'Unavailable: drift is below the rebalance threshold.' : 'Copy the full checklist to the clipboard.'}
            className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-surface-card hover:bg-surface-hover text-text-secondary text-xs font-semibold border border-surface-border transition"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Copy Checklist</span>
          </button>

          <button
            onClick={handleExportCsv}
            className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-surface-card hover:bg-surface-hover text-text-secondary text-xs font-semibold border border-surface-border transition"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>

          <button
            onClick={() => setConfirmDispatch(true)}
  disabled={isDemoMode() || tradesGated || dispatching || midpointChecking || hasNoTrades}
  aria-disabled={isDemoMode() || tradesGated || dispatching || midpointChecking || hasNoTrades}
  title={tradesGated ? 'Unavailable: drift is below the rebalance threshold and the gate override is off.' : dispatching ? 'Dispatching orders…' : midpointChecking ? 'Checking limit prices against the midpoint…' : hasNoTrades ? 'No trades to dispatch.' : 'Review the order summary, then confirm to dispatch.'}
            className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold text-xs transition shadow-sm"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Approve & Dispatch {isDryRunEnabled(activeBroker) ? '(Dry-run)' : '(Live)'}</span>
          </button>
      {orderNotice && (
        <p className="mt-3 rounded-xl border border-surface-border bg-surface-elevated px-3 py-2 text-xs text-text-secondary">{orderNotice}</p>
      )}
      {activeBroker && (
        <p className="mt-2 text-xs text-text-muted">
          {isDryRunEnabled(activeBroker)
            ? 'Dry-run is ON for ' + activeBroker.name + ' - Approve & Dispatch will simulate these trades; no order will be placed.'
            : 'Dry-run is OFF for ' + activeBroker.name + ' - Approve & Dispatch will place real limit orders. They stay pending until the broker fills them.'}
        </p>
      )}
      <DisabledReason reason={tradesGated ? 'Approve and Copy are unavailable: drift is below the rebalance threshold and the gate override is off.' : dispatching ? 'Dispatching orders…' : midpointChecking ? 'Checking limit prices against the midpoint…' : hasNoTrades ? 'No trades to dispatch.' : null} />
      <p className="mt-1 text-xs text-text-muted">Ticking a row marks it reviewed. A trade is only done when the broker confirms it.</p>
      {midpointChecks && midpointChecks.length > 0 && (
    <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3">
      <p className="text-sm font-semibold text-amber-900">Midpoint check - limit prices vs the current bid/ask</p>
      <ul className="mt-2 space-y-1 text-xs text-amber-800">
        {midpointChecks.map((result) => (
          <li key={result.trade.id}>
            <span className="font-semibold">{result.trade.symbol} {result.trade.side} {result.trade.shares} @ ${result.trade.limitPrice?.toFixed(2) ?? '—'}: </span>
            {result.check.message}
          </li>
        ))}
      </ul>
      {midpointChecks.some((c) => c.check.level === 'far') && (
        <label className="mt-2 flex items-start gap-2 text-xs font-semibold text-amber-900">
          <input type="checkbox" checked={midpointConfirmed} onChange={(e) => setMidpointConfirmed(e.target.checked)} className="mt-0.5" />
          <span>I understand these limit prices are far from the midpoint - dispatch them unchanged.</span>
        </label>
      )}
    </div>
  )}
  {awaitingConfirmation && (
        <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-900">First real order for this server - confirmation required</p>
          <p className="mt-1 text-xs text-amber-800">This will place real limit orders with {activeBroker ? activeBroker.name : 'the active broker'}. They stay pending until the broker fills them. It will not be sent silently. Confirm only if you intend to trade in the live account.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={handleConfirmTrading} className="rounded-xl bg-amber-600 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-amber-700">Yes, confirm real trading for this server</button>
            <button type="button" onClick={() => { setAwaitingConfirmation(false); setOrderNotice('Real order cancelled - nothing was sent.'); }} className="rounded-xl border border-surface-border bg-surface-card px-3 py-2 text-xs font-semibold text-text-secondary">Cancel - do not place</button>
          </div>
        </div>
      )}
      {orderResults && (
        <div className="mt-3 rounded-xl border border-surface-border bg-surface-card p-3">
          <h4 className="text-sm font-bold text-text-primary">Order results</h4>
          <ul className="mt-2 space-y-1 text-xs text-text-secondary">
            {orderResults.map((result) => (
              <li key={result.orderId + result.symbol}>
                <span className="font-semibold">{result.symbol}</span> - {result.status === 'ACCEPTED' ? 'ACCEPTED — placed, pending (not filled)' : result.status}
                {result.dryRun ? ' (dry run - no order placed)' : ''} - {result.message ?? ''}
              </li>
            ))}
          </ul>
        </div>
      )}
        </div>
      </div>
    </div>
  );
};
