import React, { useMemo, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { lookupEtfHoldingsList } from '../../core/recipe/etfHoldings.js';
import { fetchTickerInsideHoldings } from '../../core/recipe/tickerInside.js';
import { buildDirectIndexWeights } from '../../core/recipe/directIndex.js';
import { Layers, ShieldBan } from 'lucide-react';

const QUICK_PICKS = ['SPY', 'QQQ', 'VTI', 'SCHD'];
const TOP_N_CHOICES = [25, 50, 75, 100, 0];

interface FetchedHoldings {
  etf: string;
  asOfDate: string | null;
  holdings: Array<{ symbol: string; name?: string; weight: number }>;
}

/**
 * Direct-index creation: fetch an ETF's full holdings, keep the top-N
 * stocks directly, hold the tail as the ETF itself. The created recipe
 * stores the holdings snapshot in its mirror config plus a directIndex
 * block, so Recipe Studio can refresh it and measure tracking error.
 */
export const DirectIndexView: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const createNewRecipe = useByoeStore((s) => s.createNewRecipe);
  const [ticker, setTicker] = useState('SPY');
  const [fetched, setFetched] = useState<FetchedHoldings | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [topN, setTopN] = useState(50);
  const [excludedInput, setExcludedInput] = useState('');
  const [useCompletion, setUseCompletion] = useState(true);
  const [accountSize, setAccountSize] = useState(25000);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');

  const excludeSymbols = useMemo(
    () =>
      excludedInput
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length > 0),
    [excludedInput],
  );

  const build = useMemo(() => {
    if (!fetched) return null;
    return buildDirectIndexWeights(fetched.holdings, {
      topN: topN > 0 ? topN : undefined,
      excludeSymbols,
      completionSymbol: useCompletion ? fetched.etf : null,
    });
  }, [fetched, topN, excludeSymbols, useCompletion]);

  const smallestPosition = useMemo(() => {
    if (!build) return null;
    const active = build.weights.filter((w) => !w.isExcluded && w.weight > 0);
    if (active.length === 0) return null;
    const smallest = Math.min(...active.map((w) => w.weight));
    return { percent: smallest, dollars: (accountSize * smallest) / 100 };
  }, [build, accountSize]);

  const fetchHoldings = async (symbol: string) => {
    const etf = symbol.trim().toUpperCase();
    if (!etf) return;
    setFetching(true);
    setFetchError('');
    try {
      const result = await lookupEtfHoldingsList([etf], undefined, undefined, fetchTickerInsideHoldings);
      const snap = result.snapshots[0];
      if (!snap || snap.holdings.length === 0) {
        setFetched(null);
        setFetchError(
          result.failures[0]?.message ??
            `No holdings were found for ${etf}. Direct indexing needs a published holdings list.`,
        );
        return;
      }
      setFetched({
        etf,
        asOfDate: snap.asOfDate,
        holdings: snap.holdings.map((h) => ({ symbol: h.symbol, name: h.name, weight: h.weight })),
      });
      setName((prev) => (prev.trim() ? prev : `${etf} Direct Index`));
    } catch (err) {
      setFetched(null);
      setFetchError(err instanceof Error ? err.message : 'Holdings lookup failed.');
    } finally {
      setFetching(false);
    }
  };

  const handleCreate = () => {
    if (!fetched || !build) return;
    if (!name.trim()) {
      setNameError('Give the direct index a name before creating it.');
      return;
    }
    setNameError('');
    createNewRecipe(
      name.trim(),
      build.weights.filter((w) => !w.isExcluded),
      excludeSymbols,
      undefined,
      {
        sources: [
          {
            etfSymbol: fetched.etf,
            blendWeight: 100,
            asOfDate: fetched.asOfDate,
            holdings: fetched.holdings,
          },
        ],
        topNHoldings: topN > 0 ? topN : undefined,
        excludeSymbols,
        normalizeWeights: true,
        mirroredAt: new Date().toISOString(),
      },
      {
        etf: fetched.etf,
        completionSymbol: useCompletion ? fetched.etf : null,
      },
    );
    onDone?.();
  };

  return (
    <div className="space-y-6">
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-xl bg-purple-500/20 text-purple-600 dark:text-purple-400 border border-purple-500/30">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-text-primary">Direct Index (Lite)</h2>
            <p className="text-xs text-text-muted mt-0.5">
              Hold the top stocks of an index directly — for per-stock tax-loss harvesting and
              exclusions — with the tail held as the ETF itself so you still track the index.
            </p>
          </div>
        </div>
      </div>

      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
        <div>
          <label htmlFor="direct-index-ticker" className="block text-sm font-medium text-text-secondary">
            Index ETF to track
          </label>
          <div className="mt-1 flex flex-wrap gap-2">
            <input
              id="direct-index-ticker"
              value={ticker}
              onChange={(e) => setTicker(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void fetchHoldings(ticker);
                }
              }}
              placeholder="e.g. SPY"
              className="w-32 rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm uppercase text-text-primary"
            />
            <button
              type="button"
              disabled={fetching}
              onClick={() => void fetchHoldings(ticker)}
              className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-emerald-700 disabled:opacity-50"
            >
              {fetching ? 'Fetching…' : 'Fetch holdings'}
            </button>
            {QUICK_PICKS.map((pick) => (
              <button
                key={pick}
                type="button"
                onClick={() => {
                  setTicker(pick);
                  void fetchHoldings(pick);
                }}
                className="rounded-full border border-surface-border px-2.5 py-1 text-[11px] text-text-secondary hover:bg-surface-hover"
              >
                {pick}
              </button>
            ))}
          </div>
          {fetchError ? (
            <p role="alert" className="mt-2 text-xs font-medium text-red-700 dark:text-red-400">
              {fetchError}
            </p>
          ) : null}
          {fetched ? (
            <p className="mt-2 text-xs text-text-muted">
              {fetched.etf}: {fetched.holdings.length} holdings
              {fetched.asOfDate ? `, holdings as of ${fetched.asOfDate}` : ''}.
            </p>
          ) : null}
        </div>

        {fetched && build ? (
          <>
            <div>
              <div className="flex items-center justify-between mb-1.5 text-xs">
                <span className="text-text-secondary">Hold top-N stocks directly</span>
                <span className="font-mono font-bold text-text-secondary">
                  {topN === 0 ? 'All' : `Top ${topN}`}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-2" role="group" aria-label="Direct index top-N">
                {TOP_N_CHOICES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={topN === n}
                    onClick={() => setTopN(n)}
                    className={
                      topN === n
                        ? 'py-1.5 rounded-lg text-xs font-semibold border transition bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-500/50'
                        : 'py-1.5 rounded-lg text-xs font-semibold border transition bg-surface-input border-surface-border text-text-muted hover:text-text-primary'
                    }
                  >
                    {n === 0 ? 'All' : `Top ${n}`}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="direct-index-exclusions" className="text-xs text-text-secondary flex items-center space-x-1.5 mb-1.5">
                <ShieldBan className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Exclude tickers (employer stock, sectors you avoid)</span>
              </label>
              <input
                id="direct-index-exclusions"
                value={excludedInput}
                onChange={(e) => setExcludedInput(e.target.value)}
                placeholder="e.g. MSFT, XOM"
                className="w-full rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
              />
              <p className="mt-1 text-[11px] text-text-muted">
                Excluded weight is redistributed over the kept stocks — it never goes into the
                completion ETF, which contains the excluded names.
              </p>
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <label className="flex items-center gap-2 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={useCompletion}
                  onChange={(e) => setUseCompletion(e.target.checked)}
                  className="accent-emerald-500"
                />
                Hold the tail as {fetched.etf} (completion)
              </label>
              <div>
                <label htmlFor="direct-index-account-size" className="block text-xs text-text-secondary mb-1">
                  Account size for preview ($)
                </label>
                <input
                  id="direct-index-account-size"
                  type="number"
                  min={0}
                  step={1000}
                  value={accountSize}
                  onChange={(e) => setAccountSize(Math.max(0, Number(e.target.value) || 0))}
                  className="w-32 rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-left">
              <div className="p-3 rounded-xl bg-surface-input border border-surface-border">
                <div className="text-lg font-bold font-mono text-text-primary">{build.keptCount}</div>
                <div className="text-[11px] text-text-muted">stock positions</div>
              </div>
              <div className="p-3 rounded-xl bg-surface-input border border-surface-border">
                <div className="text-lg font-bold font-mono text-text-primary">
                  {build.coveragePercent.toFixed(1)}%
                </div>
                <div className="text-[11px] text-text-muted">of index weight held directly</div>
              </div>
              <div className="p-3 rounded-xl bg-surface-input border border-surface-border">
                <div className="text-lg font-bold font-mono text-text-primary">
                  {build.completionWeightPercent.toFixed(1)}%
                </div>
                <div className="text-[11px] text-text-muted">in {fetched.etf} completion</div>
              </div>
              <div className="p-3 rounded-xl bg-surface-input border border-surface-border">
                <div className="text-lg font-bold font-mono text-text-primary">
                  {smallestPosition ? `$${smallestPosition.dollars.toFixed(0)}` : '—'}
                </div>
                <div className="text-[11px] text-text-muted">
                  smallest position at ${accountSize.toLocaleString()}
                </div>
              </div>
            </div>
            {smallestPosition && smallestPosition.dollars < 50 ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                The smallest position is under $50 at this account size — fractional shares are
                strongly recommended, or pick a smaller top-N.
              </p>
            ) : null}

            <div>
              <label htmlFor="direct-index-name" className="block text-sm font-medium text-text-secondary">
                Recipe name
              </label>
              <input
                id="direct-index-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={!!nameError}
                className="mt-1 w-full rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
              />
              {nameError ? (
                <p role="alert" className="mt-1 text-xs font-medium text-red-700 dark:text-red-400">
                  {nameError}
                </p>
              ) : null}
            </div>

            <button
              type="button"
              onClick={handleCreate}
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-sm font-bold transition"
            >
              Create direct index
            </button>
            <p className="text-[11px] text-text-muted">
              Nothing trades on creation. The recipe stores the holdings snapshot; refresh it later
              from Recipe Studio when the index changes.
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
};
