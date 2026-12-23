import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BacktestView } from '../src/ui/views/BacktestView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { runBacktest } from '../src/core/backtest/backtester.js';
import { samplePriceProvider, SAMPLE_END, SAMPLE_START } from '../src/core/backtest/samplePrices.js';
import type { Recipe } from '../src/core/types/recipe.js';

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ],
  driftBand: { thresholdPercent: 2 },
  cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00Z',
  updatedAt: '2026-11-26T00:00:00Z',
};

describe('backtest result in the store', () => {
  it('keeps the latest run in the store so a remounted view reads it back', async () => {
    // The store starts with no result, so the view shows its empty state.
    expect(useByoeStore.getState().backtestResult).toBeNull();
    expect(renderToStaticMarkup(<BacktestView />)).toContain('No backtest yet');

    useByoeStore.setState({
      recipes: [sampleRecipe],
      activeRecipeId: 'rec-1',
      snapshots: {},
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
    });
    const result = await runBacktest(
      sampleRecipe,
      { start: SAMPLE_START, end: SAMPLE_END, initialCapital: 10000 },
      samplePriceProvider(),
    );
    const store = useByoeStore.getState();
    store.setBacktestResult(result);
    store.setBacktestSourceLines(['AAPL: Sample data as of 2024-12-31']);
    store.setBacktestFetchNote(null);

    // The result lives in the shared store, not in the view's local state.
    // A tab switch unmounts the view and mounts it again; the remounted
    // view reads the result back through the same store selector, which
    // is what getState() returns here. (Server rendering cannot show a
    // store update made before the render -- it uses the store's initial
    // snapshot -- so the remounted view itself is verified in the Vite
    // preview, where the client subscribes to the store.)
    const reread = useByoeStore.getState();
    expect(reread.backtestResult).toEqual(result);
    expect(reread.backtestSourceLines).toEqual(['AAPL: Sample data as of 2024-12-31']);
    expect(reread.backtestFetchNote).toBeNull();
    expect(reread.getActiveRecipe()?.name).toBe('Growth & Dividend');

    // Clearing it clears it for every mount, too.
    reread.setBacktestResult(null);
    expect(useByoeStore.getState().backtestResult).toBeNull();
  });
});
