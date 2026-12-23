import React, { useEffect, useRef, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { formatBrokerLabel, useActiveBrokerOption } from '../components/BrokerSelector.js';
import {
  actualVsTarget,
  performanceVsBenchmark,
  sectorBreakdown,
  sleeveOverlap,
} from '../../core/analytics/analytics.js';
import { fetchPriceHistories, sourceLabel } from '../../core/backtest/priceHistory.js';
import { runBacktestInWorker } from '../../core/backtest/runBacktestInWorker.js';
import { defaultBacktestRange } from '../../core/backtest/dateRangeSlider.js';
import type { PricePoint } from '../../core/backtest/backtester.js';
import { AllocationBar } from '../components/AllocationBar.js';
import { EmptyState } from '../components/primitives.js';
import { formatMoney } from '../components/format.js';
import { BarChart3, Layers, PieChart, RefreshCw, TrendingUp } from 'lucide-react';

export const AnalyticsView: React.FC = () => {
  const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  const getActiveBrokerSnapshot = useByoeStore(s => s.getActiveBrokerSnapshot);
  const sleeves = useByoeStore((s) => s.sleeves);
  const backtestResult = useByoeStore((s) => s.backtestResult);
  const backtestSourceLines = useByoeStore((s) => s.backtestSourceLines);
  const backtestFetchNote = useByoeStore((s) => s.backtestFetchNote);
  const setBacktestResult = useByoeStore((s) => s.setBacktestResult);
  const setBacktestSourceLines = useByoeStore((s) => s.setBacktestSourceLines);
  const setBacktestFetchNote = useByoeStore((s) => s.setBacktestFetchNote);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const activeBroker = useActiveBrokerOption();

  const recipe = getActiveRecipe();
  const snapshot = getActiveBrokerSnapshot();
  const brokerLabel = activeBroker ? formatBrokerLabel(activeBroker) : snapshot?.brokerName;
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const ranForRef = useRef<string | null>(null);

  const rows = recipe && snapshot ? actualVsTarget(recipe.targetWeights, snapshot.positions, snapshot.totalAccountValue) : [];
  const sectors = recipe && snapshot ? sectorBreakdown(rows, snapshot.totalAccountValue) : [];
  const overlaps = sleeveOverlap(sleeves);
  const comparison = backtestResult && backtestResult.series.length > 0 ? performanceVsBenchmark(backtestResult) : null;

  const runPerformance = async () => {
    if (!recipe) return;
    const range = defaultBacktestRange();
    const symbols = [...new Set([...recipe.targetWeights.map((w) => w.symbol.toUpperCase()), 'SPY', 'QQQ'])];
    setRunning(true);
    setRunError(null);
    try {
      const histories = await fetchPriceHistories(symbols, range.start, range.end);
      const prices = new Map<string, PricePoint[]>();
      const lines: string[] = [];
      const fallbacks: string[] = [];
      const unavailable: string[] = [];
      for (const symbol of symbols) {
        const history = histories.get(symbol);
        if (history && 'points' in history) {
          prices.set(symbol, history.points);
          lines.push(`${symbol}: ${sourceLabel(history.source)}${history.fromCache ? ' (local cache)' : ''}, as of ${history.asOf}`);
        } else {
          try {
            // Same per-ticker sample fallback as the Backtest view: sample
            // prices are only a fallback, so load the module on demand
            // instead of shipping it in the production bundle. Without
            // this, one failed fetch (e.g. a Yahoo 429 on the public demo)
            // left the whole comparison with no chart at all.
            const { samplePriceProvider } = await import('../../core/backtest/samplePrices.js');
            const sample = await samplePriceProvider().getPrices(symbol, range.start, range.end);
            prices.set(symbol, sample);
            fallbacks.push(symbol);
            lines.push(`${symbol}: Sample data — no real price history could be fetched for this ticker`);
          } catch {
            unavailable.push(symbol);
            lines.push(`${symbol}: no price history available`);
          }
        }
      }
      setBacktestSourceLines(lines);
      if (fallbacks.length > 0) {
        setBacktestFetchNote(
          'Real prices could not be fetched for ' +
            fallbacks.join(', ') +
            ', so those tickers use clearly labelled sample data. Real and sample prices are never mixed for a single ticker.',
        );
      } else {
        setBacktestFetchNote(null);
      }
      if (unavailable.length > 0) {
        setRunError(`No prices for ${unavailable.join(', ')}. The performance comparison needs every holding plus SPY and QQQ.`);
        return;
      }
      const result = await runBacktestInWorker(recipe, { start: range.start, end: range.end }, prices);
      setBacktestResult(result);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : 'The backtest could not run.');
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (!recipe || backtestResult || running) return;
    if (ranForRef.current === recipe.id) return;
    ranForRef.current = recipe.id;
    void runPerformance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe, backtestResult]);

  if (!recipe || !snapshot) {
    return (
        <div className="space-y-6">
        <EmptyState
          title="No account connected yet"
          body="Connect a broker or import a positions CSV to see analytics for your portfolio."
          actionLabel="Connect a broker"
          onAction={() => setActiveTab('brokers')}
        />
        </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-text-primary">Analytics</h2>
        <p className="text-sm text-text-muted">Local analytics for {recipe.name} at {brokerLabel} — computed from your recipe, snapshot, sleeves and the backtest price history. No data leaves the app.</p>
      </div>

      <section className="rounded-2xl border border-surface-border bg-surface-card p-5">
        <h3 className="flex items-center gap-2 text-base font-semibold text-text-primary"><BarChart3 className="h-4 w-4 text-sky-600 dark:text-sky-400" />Actual vs target allocation</h3>
        <p className="mt-1 text-xs text-text-muted">Actual weight is each holding&apos;s share of the total account value ({formatMoney(snapshot.totalAccountValue)}). Drift is actual minus target, in percentage points.</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-text-muted">
                <th className="pb-2 pr-3">Asset</th>
                <th className="pb-2 pr-3 text-right">Target</th>
                <th className="pb-2 pr-3 text-right">Actual</th>
                <th className="pb-2 pr-3">Allocation</th>
                <th className="pb-2 pr-3 text-right">Drift</th>
                <th className="pb-2 pr-3 text-right">Target value</th>
                <th className="pb-2 text-right">Current value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.symbol} className="border-t border-surface-border">
                  <td className="py-2 pr-3 font-medium text-text-primary">{row.symbol}{row.isExcluded ? ' (protected)' : ''}<span className="block text-xs font-normal text-text-muted">{row.sector}</span></td>
                  <td className="py-2 pr-3 text-right text-text-secondary">{row.targetWeight.toFixed(2)}%</td>
                  <td className="py-2 pr-3 text-right text-text-primary">{row.actualWeight.toFixed(2)}%</td>
                  <td className="py-2 pr-3"><AllocationBar value={row.actualWeight} target={row.targetWeight} /></td>
                  <td className={`py-2 pr-3 text-right font-medium ${row.driftPercent > 0 ? 'text-amber-700 dark:text-amber-400' : row.driftPercent < 0 ? 'text-sky-700 dark:text-sky-400' : 'text-text-muted'}`}>{row.driftPercent > 0 ? '+' : ''}{row.driftPercent.toFixed(2)}pp</td>
                  <td className="py-2 pr-3 text-right text-text-secondary">{formatMoney(row.targetValue)}</td>
                  <td className="py-2 text-right text-text-primary">{formatMoney(row.currentValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-surface-border bg-surface-card p-5">
        <h3 className="flex items-center gap-2 text-base font-semibold text-text-primary"><PieChart className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />Sector breakdown</h3>
        <p className="mt-1 text-xs text-text-muted">By current value. Funds are shown as Diversified. Sectors are never guessed — anything not in the template ticker map is Unknown.</p>
        <div className="mt-4 space-y-3">
          {sectors.map((sector) => (
            <div key={sector.sector}>
              <div className="flex items-baseline justify-between text-sm">
                <span className="font-medium text-text-primary">{sector.sector} <span className="text-xs font-normal text-text-muted">({sector.symbols.join(', ')})</span></span>
                <span className="text-text-secondary">{sector.weight.toFixed(2)}% · {formatMoney(sector.value)}</span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-card">
                <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, sector.weight)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-surface-border bg-surface-card p-5">
        <h3 className="flex items-center gap-2 text-base font-semibold text-text-primary"><Layers className="h-4 w-4 text-violet-600 dark:text-violet-400" />Overlap between sleeves</h3>
        <p className="mt-1 text-xs text-text-muted">Shared holdings between each pair of sleeves, as a percent of all distinct holdings in the pair.</p>
        {overlaps.length === 0 ? (
          <p className="mt-3 text-sm text-text-muted">No overlap between sleeves — no two sleeves hold the same symbol.</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {overlaps.map((overlap) => (
              <li key={`${overlap.sleeveAId}-${overlap.sleeveBId}`} className="flex items-baseline justify-between gap-3">
                <span className="text-text-secondary">{overlap.sleeveAName} × {overlap.sleeveBName} <span className="text-xs text-text-muted">({overlap.sharedSymbols.join(', ')})</span></span>
                <span className="font-semibold text-text-primary">{overlap.overlapPercent.toFixed(2)}%</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-surface-border bg-surface-card p-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-text-primary"><TrendingUp className="h-4 w-4 text-amber-600 dark:text-amber-400" />Performance vs SPY / QQQ</h3>
          <button type="button" onClick={() => { ranForRef.current = null; void runPerformance(); }} disabled={running} className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover disabled:opacity-50">
            <RefreshCw className="h-3.5 w-3.5" />{running ? 'Running…' : 'Run backtest'}
          </button>
        </div>
        <p className="mt-1 text-xs text-text-muted">Monthly-rebalanced backtest of {recipe.name} against buy-and-hold SPY and QQQ. No fees, taxes or slippage are included — a backtest is not a forecast.</p>
        {runError && <p className="mt-3 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-800 dark:text-red-300">{runError}</p>}
        {running && !comparison && <p className="mt-3 text-sm text-text-muted">Running the backtest…</p>}
        {comparison && (
          <>
            <p className="mt-3 text-xs text-text-muted">Period: {comparison.start} to {comparison.end}.</p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th className="pb-2 pr-3">Series</th>
                    <th className="pb-2 pr-3 text-right">Total return</th>
                    <th className="pb-2 pr-3 text-right">CAGR</th>
                    <th className="pb-2 pr-3 text-right">Max drawdown</th>
                    <th className="pb-2 pr-3 text-right">Volatility</th>
                    <th className="pb-2 pr-3 text-right">Sharpe</th>
                    <th className="pb-2 text-right">Portfolio excess</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-surface-border font-medium">
                    <td className="py-2 pr-3 text-text-primary">{comparison.portfolio.label}</td>
                    <td className="py-2 pr-3 text-right text-text-primary">{comparison.portfolio.totalReturnPct.toFixed(2)}%</td>
                    <td className="py-2 pr-3 text-right text-text-primary">{comparison.portfolio.cagrPct.toFixed(2)}%</td>
                    <td className="py-2 pr-3 text-right text-text-primary">-{comparison.portfolio.maxDrawdownPct.toFixed(2)}%</td>
                    <td className="py-2 pr-3 text-right text-text-primary">{comparison.portfolio.volatilityPct.toFixed(2)}%</td>
                    <td className="py-2 pr-3 text-right text-text-primary">{comparison.portfolio.sharpe.toFixed(2)}</td>
                    <td className="py-2 text-right text-text-muted">—</td>
                  </tr>
                  {comparison.benchmarks.map((benchmark) => (
                    <tr key={benchmark.label} className="border-t border-surface-border">
                      <td className="py-2 pr-3 text-text-secondary">{benchmark.label}</td>
                      <td className="py-2 pr-3 text-right text-text-secondary">{benchmark.totalReturnPct.toFixed(2)}%</td>
                      <td className="py-2 pr-3 text-right text-text-secondary">{benchmark.cagrPct.toFixed(2)}%</td>
                      <td className="py-2 pr-3 text-right text-text-secondary">-{benchmark.maxDrawdownPct.toFixed(2)}%</td>
                      <td className="py-2 pr-3 text-right text-text-secondary">{benchmark.volatilityPct.toFixed(2)}%</td>
                      <td className="py-2 pr-3 text-right text-text-secondary">{benchmark.sharpe.toFixed(2)}</td>
                      <td className={`py-2 text-right font-medium ${(benchmark.excessReturnPct ?? 0) > 0 ? 'text-emerald-700 dark:text-emerald-400' : (benchmark.excessReturnPct ?? 0) < 0 ? 'text-red-700 dark:text-red-400' : 'text-text-muted'}`}>{benchmark.excessReturnPct === null ? '—' : `${benchmark.excessReturnPct > 0 ? '+' : ''}${benchmark.excessReturnPct.toFixed(2)}pp`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {backtestSourceLines.length > 0 && (
              <div className="mt-3 text-xs text-text-muted">
                <p className="font-semibold text-text-secondary">Price sources</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {backtestSourceLines.map((line) => (<li key={line}>{line}</li>))}
                </ul>
              </div>
            )}
          </>
        )}
        {backtestFetchNote && <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">{backtestFetchNote}</p>}
      </section>
    </div>
  );
};
