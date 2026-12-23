import React, { useEffect, useRef, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { type BacktestResult, type PricePoint } from '../../core/backtest/backtester.js';
import { runBacktestInWorker } from '../../core/backtest/runBacktestInWorker.js';
import { fetchPriceHistories, sourceLabel } from '../../core/backtest/priceHistory.js';
import {
  backtestSliderBounds,
  clampDateRange,
  defaultBacktestRange,
  type DateRange,
} from '../../core/backtest/dateRangeSlider.js';
import { DateRangeSlider } from '../components/DateRangeSlider.js';
import { DisabledReason, EmptyState, FieldError } from '../components/primitives.js';
import { datedFilename, downloadTextFile, formatMoney, formatMoney0 } from '../components/format.js';
import type { PriceHistory } from '../../core/backtest/priceHistory.js';

/** Annual risk-free rate used for the Sharpe ratio, shown in the UI. */
const RISK_FREE_RATE = 0.02;

function defaultStart(): string {
  return defaultBacktestRange().start;
}

function defaultEnd(): string {
  return defaultBacktestRange().end;
}

function shiftYears(dateStr: string, years: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const shifted = new Date(y + years, m - 1, d);
  const mm = String(shifted.getMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getDate()).padStart(2, '0');
  return `${shifted.getFullYear()}-${mm}-${dd}`;
}

function rebalanceLabel(rebalance: BacktestResult['rebalance']): string {
  if (rebalance === 'monthly') return 'Monthly rebalancing';
  if (rebalance === 'quarterly') return 'Quarterly rebalancing';
  return 'Buy and hold';
}

export const BacktestView: React.FC = () => {
  const recipes = useByoeStore((s) => s.recipes);
  const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const activeRecipe = getActiveRecipe();
  const [recipeId, setRecipeId] = useState('');
  const [start, setStart] = useState(defaultStart);
  const [end, setEnd] = useState(defaultEnd);
  // Slider bounds: the 10-year price-history window ending today. Fixed
  // for the lifetime of this tab so the handles never jump at midnight.
  const [bounds] = useState<DateRange>(() => backtestSliderBounds());

  /** Apply a slider-chosen range (already clamped by the slider). */
  const handleRangeChange = (range: DateRange): void => {
    setStart(range.start);
    setEnd(range.end);
    setActivePreset(null);
  };

  /**
   * Apply a typed date as-is while the user is typing, so digit-by-digit
   * editing works: a half-typed year is a complete-looking date below the
   * window, and clamping it mid-typing would snap the field to the window
   * edge. The range is clamped into the window when the field loses focus
   * and when the backtest runs.
   */
  const handleStartInput = (value: string): void => {
    setStart(value);
    setActivePreset(null);
  };

  /** Apply a typed end date; see handleStartInput. */
  const handleEndInput = (value: string): void => {
    setEnd(value);
    setActivePreset(null);
  };

  /** Clamp the range into the slider window once the user leaves a date field. */
  const handleDateBlur = (): void => {
    const next = clampDateRange(start || defaultStart(), end || defaultEnd(), bounds);
    setStart(next.start);
    setEnd(next.end);
  };

  const [capital, setCapital] = useState('10000');
const [capitalError, setCapitalError] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>('5y');
  const [showAllMonths, setShowAllMonths] = useState(false);
  const [exported, setExported] = useState(false);
  const [rebalance, setRebalance] = useState<'monthly' | 'quarterly' | 'none'>('monthly');
  // The latest run lives in the store, not in this view, so it survives
  // a tab switch (which unmounts this view) and is still here on return.
  const result = useByoeStore((s) => s.backtestResult);
  const setResult = useByoeStore((s) => s.setBacktestResult);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const sourceLines = useByoeStore((s) => s.backtestSourceLines);
  const setSourceLines = useByoeStore((s) => s.setBacktestSourceLines);
  const fetchNote = useByoeStore((s) => s.backtestFetchNote);
  const setFetchNote = useByoeStore((s) => s.setBacktestFetchNote);

  // The in-flight backtest run, if any. Aborted when the view unmounts
  // (tab switch) or the user presses Cancel, so a stale run cannot set
  // state after unmount or overwrite a newer result.
  const runControllerRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      runControllerRef.current?.abort();
    },
    [],
  );

  const selectedRecipe = recipes.find((r) => r.id === recipeId) ?? activeRecipe ?? recipes[0];

  const applyPreset = (preset: '1y' | '3y' | '5y' | '10y' | 'Max') => {
    const endDate = bounds.end;
    const startDate = preset === 'Max' || preset === '10y' ? bounds.start : shiftYears(endDate, -Number(preset.slice(0, -1)));
    const clamped = clampDateRange(startDate, endDate, bounds);
    setStart(clamped.start);
    setEnd(clamped.end);
    setActivePreset(preset);
  };

  const handleExportCsv = () => {
    if (!result) return;
    // Build the CSV in chunks instead of one giant string: a 10-year
    // monthly backtest is only ~120 rows, but the chunked loop keeps the
    // export from ever materialising the whole file at once.
    const chunks: string[] = [];
    chunks.push(['Date', ...result.series.map((s) => s.label)].join(','));
    const chunkSize = 60;
    for (let offset = 0; offset < result.dates.length; offset += chunkSize) {
      const rows = result.dates.slice(offset, offset + chunkSize).map((date, j) => {
        const i = offset + j;
        return [date, ...result.series.map((s) => s.values[i].toFixed(2))].join(',');
      });
      chunks.push(rows.join(String.fromCharCode(10)));
    }
    downloadTextFile(datedFilename('backtest-results'), chunks.join(String.fromCharCode(10)));
    setExported(true);
  };

  /** Cancel the in-flight backtest run, if any. */
  const handleCancel = (): void => {
    runControllerRef.current?.abort();
    runControllerRef.current = null;
    setRunning(false);
  };

  const handleRun = async () => {
    if (!selectedRecipe) return;
    const parsedCapital = Number(capital);
    if (!Number.isFinite(parsedCapital) || parsedCapital <= 0) {
      setCapitalError('Enter a starting capital greater than $0.');
      return;
    }
    setCapitalError(null);
    setError(null);
    setResult(null);
    setSourceLines([]);
    setFetchNote(null);
    setRunning(true);
    setShowAllMonths(false);
    setExported(false);
    // A new run cancels any run still in flight.
    runControllerRef.current?.abort();
    const controller = new AbortController();
    runControllerRef.current = controller;
    const { signal } = controller;
    try {
      // The range the slider and the date inputs agreed on, clamped into
      // the available window. The slider never runs a backtest on its own;
      // this is the point the chosen range is applied.
      const { start: startDate, end: endDate } = clampDateRange(
        start || defaultStart(),
        end || defaultEnd(),
        bounds,
      );
      const symbols = [
        ...new Set([
          ...selectedRecipe.targetWeights.map((w) => w.symbol.toUpperCase()),
          'SPY',
          'QQQ',
        ]),
      ];
      const histories = await fetchPriceHistories(symbols, startDate, endDate, { signal });
      const prices = new Map<string, PricePoint[]>();
      const lines: string[] = [];
      const fallbacks: string[] = [];
      const unavailable: string[] = [];
      for (const symbol of symbols) {
        const entry = histories.get(symbol);
        if (entry && 'points' in entry) {
          const history = entry as PriceHistory;
          prices.set(symbol, history.points);
          lines.push(
            `${symbol}: ${sourceLabel(history.source)}${history.fromCache ? ' (cached)' : ''} · as of ${history.asOf}`,
          );
        } else {
          try {
            // Sample prices are only a fallback: load the module on demand
            // instead of shipping it in the production bundle.
            const { samplePriceProvider } = await import('../../core/backtest/samplePrices.js');
            const sample = await samplePriceProvider().getPrices(symbol, startDate, endDate);
            prices.set(symbol, sample);
            fallbacks.push(symbol);
            lines.push(`${symbol}: Sample data — no real price history could be fetched for this ticker`);
          } catch {
            unavailable.push(symbol);
            lines.push(`${symbol}: no price history available`);
          }
        }
      }
      setSourceLines(lines);
      if (fallbacks.length > 0) {
        setFetchNote(
          'Real prices could not be fetched for ' +
            fallbacks.join(', ') +
            ', so those tickers use clearly labelled sample data. Real and sample prices are never mixed for a single ticker.',
        );
      }
      if (unavailable.length > 0) {
        throw new Error('No price history is available for ' + unavailable.join(', ') + ' in this date range.');
      }
      if (signal.aborted) return;
    // The computation runs in a Web Worker (or on the main thread when no
    // worker is available); the abort signal terminates it.
    const backtest = await runBacktestInWorker(
      selectedRecipe,
      {
        start: startDate,
        end: endDate,
        initialCapital: parsedCapital,
        rebalance,
        riskFreeRate: RISK_FREE_RATE,
      },
      prices,
      signal,
    );
    if (signal.aborted) return;
    setResult(backtest);
    } catch (err) {
      // A cancelled run is not an error: leave the previous state alone.
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      setError(err instanceof Error ? err.message : 'The backtest could not run.');
    } finally {
      if (runControllerRef.current === controller) {
        runControllerRef.current = null;
        setRunning(false);
      }
    }
  };

  const monthStart = result && !showAllMonths ? Math.max(0, result.dates.length - 12) : 0;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-text-primary">Backtest</h2>
        <p className="text-sm text-text-muted mt-1">
          Run a recipe against real historical prices and compare it with SPY and QQQ over the same period.
        </p>
      </div>
      <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3">
        <p className="text-sm text-amber-800">
          Real historical prices are fetched from Yahoo Finance (no API key) and cached locally for 24 hours.
          When a ticker has no real history, that ticker falls back to clearly labelled sample data instead of
          invented prices.
        </p>
      </div>
      <div className="rounded-2xl bg-surface-card border border-surface-border p-6 grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Date range presets">
            <span className="text-sm text-text-muted">Range:</span>
            {(['1y', '3y', '5y', '10y', 'Max'] as const).map((preset) => (
              <button key={preset} type="button" onClick={() => applyPreset(preset)} aria-pressed={activePreset === preset} className="rounded-full border border-surface-border bg-surface-card px-3 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover">
                {preset}
              </button>
            ))}
          </div>
          <DateRangeSlider
            bounds={bounds}
            start={start}
            end={end}
            onChange={handleRangeChange}
            disabled={running}
          />
        </div>
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Recipe</span>
          <select
            value={selectedRecipe?.id ?? ''}
            onChange={(e) => setRecipeId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary"
          >
            {recipes.map((recipe) => (
              <option key={recipe.id} value={recipe.id}>
                {recipe.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Start date</span>
          <input
            type="date"
            value={start}
            onChange={(e) => handleStartInput(e.target.value)}
            onBlur={handleDateBlur}
            className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary"
          />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-primary">End date</span>
          <input
            type="date"
            value={end}
            onChange={(e) => handleEndInput(e.target.value)}
            onBlur={handleDateBlur}
            className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary"
          />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Starting capital ($)</span>
          <input
            type="number"
            value={capital}
            onChange={(e) => { setCapital(e.target.value); if (capitalError) { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) setCapitalError(null); } }}
            min="1"
            step="100"
            aria-invalid={capitalError !== null}
            className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary"
          />
        </label>
        <FieldError message={capitalError} />
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Rebalancing</span>
          <select
            value={rebalance}
            onChange={(e) => setRebalance(e.target.value as 'monthly' | 'quarterly' | 'none')}
            className="mt-1 w-full rounded-lg border border-surface-border bg-surface-input px-3 py-2 text-sm text-text-primary"
          >
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="none">None (buy and hold)</option>
          </select>
        </label>
        <div className="flex flex-col items-start justify-end gap-1">
          <button
            onClick={handleRun}
            disabled={running || !selectedRecipe}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 disabled:opacity-50"
          >
            {running ? 'Fetching prices…' : 'Run backtest'}
          </button>
          {running && (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg border border-surface-border px-4 py-2 text-sm font-medium text-text-secondary hover:bg-surface-hover"
            >
              Cancel
            </button>
          )}
          {(running || !selectedRecipe) && (
            <DisabledReason reason={running ? 'Fetching prices...' : 'Create or choose a recipe first.'} />
          )}
        </div>
        <p className="text-xs text-text-muted md:col-span-2">
          Drag the date-range slider above, or type exact dates, to choose the range. The default is the
          last 5 years, within the last 10 years, and the backtest runs only when you press Run backtest.
          Assumptions: month-end closes, fractional shares, no fees, taxes or
          slippage. Real prices are Yahoo Finance adjusted closes, so splits and dividends are reflected; the
          Stooq fallback is split-adjusted only. A month with no price for a symbol carries the previous close
          forward. Sharpe uses a {(RISK_FREE_RATE * 100).toFixed(0)}% annual risk-free rate. Past performance is
          not a guarantee of future results.
        </p>
        {error && <p className="text-sm text-red-600 md:col-span-2">{error}</p>}
      </div>
      {fetchNote && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3">
          <p className="text-sm text-amber-800">{fetchNote}</p>
        </div>
      )}
      {sourceLines.length > 0 && (
        <div className="rounded-2xl bg-surface-card border border-surface-border px-6 py-4">
          <h3 className="font-semibold text-text-primary text-sm mb-2">Price sources</h3>
          <ul className="text-xs text-text-muted space-y-1">
            {sourceLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {!result && !running && !error && (
        <EmptyState
          title={selectedRecipe ? 'No backtest yet' : 'No recipe to backtest'}
          body={selectedRecipe ? 'Run a backtest to see how this recipe would have performed against SPY and QQQ.' : 'Create a recipe in Recipe Studio first, then come back to backtest it.'}
          actionLabel={selectedRecipe ? 'Run backtest' : 'Go to Recipe Studio'}
          onAction={() => { if (selectedRecipe) void handleRun(); else setActiveTab('recipes'); }}
        />
      )}
      {result && (
        <div className="rounded-2xl bg-surface-card border border-surface-border overflow-hidden">
          <div className="px-6 py-4 border-b border-surface-border">
            <h3 className="font-semibold text-text-primary">
              {result.recipeName} — {result.start} to {result.end}
            </h3>
            <p className="text-xs text-text-muted">
              Starting capital {formatMoney(result.initialCapital)}, {rebalanceLabel(result.rebalance)}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <button type="button" onClick={handleExportCsv} className="rounded-lg border border-surface-border bg-surface-card px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover">Export monthly values (CSV)</button>
              {exported && <span className="text-xs text-text-muted">Exported.</span>}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-text-muted border-b border-surface-border">
                  <th className="px-6 py-2">Series</th>
                  <th className="px-6 py-2">Final value</th>
                  <th className="px-6 py-2">Total return</th>
                  <th className="px-6 py-2">CAGR</th>
                  <th className="px-6 py-2">Max drawdown</th>
                  <th className="px-6 py-2">Volatility</th>
                  <th className="px-6 py-2">Sharpe (rf 2%)</th>
                  <th className="px-6 py-2">Turnover</th>
                  <th className="px-6 py-2">Trades</th>
                </tr>
              </thead>
              <tbody>
                {result.series.map((s) => (
                  <tr key={s.label} className="border-b border-surface-border last:border-0">
                    <td className="px-6 py-2 font-medium text-text-primary">{s.label}</td>
                    <td className="px-6 py-2 text-text-primary">
                      ${formatMoney0(s.finalValue)}
                    </td>
                    <td className="px-6 py-2 text-text-primary">{s.totalReturnPct.toFixed(2)}%</td>
                    <td className="px-6 py-2 text-text-primary">{s.cagrPct.toFixed(2)}%</td>
                    <td className="px-6 py-2 text-text-primary">-{s.maxDrawdownPct.toFixed(2)}%</td>
                    <td className="px-6 py-2 text-text-primary">{s.volatilityPct.toFixed(2)}%</td>
                    <td className="px-6 py-2 text-text-primary">{s.sharpe.toFixed(2)}</td>
                    <td className="px-6 py-2 text-text-primary">{s.turnoverPct.toFixed(1)}%</td>
                    <td className="px-6 py-2 text-text-primary">{s.tradeCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-6 py-4">
            <h4 className="font-medium text-text-primary text-sm mb-2">Monthly values</h4>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-text-muted border-b border-surface-border">
                  <th className="px-2 py-1">Month end</th>
                  {result.series.map((s) => (
                    <th key={s.label} className="px-2 py-1">{s.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.dates.slice(monthStart).map((date, j) => (
                  <tr key={date} className="border-b border-surface-border last:border-0">
                    <td className="px-2 py-1 text-text-primary">{date}</td>
                    {result.series.map((s) => (
                      <td key={s.label} className="px-2 py-1 text-text-primary">
                        ${formatMoney0(s.values[j + monthStart])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.dates.length > 12 && (
            <div className="px-6 py-3 border-t border-surface-border">
              <button type="button" onClick={() => setShowAllMonths((v) => !v)} aria-expanded={showAllMonths} className="text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:underline">
                {showAllMonths ? 'Show only the last 12 months' : 'Show all ' + result.dates.length + ' months'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
