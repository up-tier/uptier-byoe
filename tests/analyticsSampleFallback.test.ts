import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runBacktest } from '../src/core/backtest/backtester.js';
import {
  samplePriceProvider,
  SAMPLE_END,
  SAMPLE_START,
} from '../src/core/backtest/samplePrices.js';
import { createDemoRecipe } from '../src/core/demo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const analyticsSource = readFileSync(join(root, 'src/ui/views/AnalyticsView.tsx'), 'utf8');

describe('Analytics Performance vs SPY / QQQ on sample data', () => {
  it('covers every symbol the demo recipe needs, plus the benchmarks', async () => {
    const recipe = createDemoRecipe();
    const symbols = [
      ...new Set([...recipe.targetWeights.map((w) => w.symbol.toUpperCase()), 'SPY', 'QQQ']),
    ];
    expect(symbols).toEqual(['VTI', 'VXUS', 'BND', 'BNDX', 'SPY', 'QQQ']);
    for (const symbol of symbols) {
      const points = await samplePriceProvider().getPrices(symbol, SAMPLE_START, SAMPLE_END);
      expect(points).toHaveLength(12);
      expect(points[0].date).toBe('2024-01-31');
      expect(points[11].date).toBe('2024-12-31');
    }
  });

  it('runs the demo recipe against SPY and QQQ on sample prices alone', async () => {
    const result = await runBacktest(
      createDemoRecipe(),
      { start: SAMPLE_START, end: SAMPLE_END, initialCapital: 10000 },
      samplePriceProvider(),
    );
    expect(result.dates).toHaveLength(12);
    expect(result.series.map((s) => s.label)).toContain('Demo Balanced 60/40');
    expect(result.series.map((s) => s.label)).toContain('SPY');
    expect(result.series.map((s) => s.label)).toContain('QQQ');
    for (const series of result.series) {
      expect(Number.isFinite(series.totalReturnPct)).toBe(true);
    }
  });

  it('falls back per ticker to labelled sample data, like the Backtest view', () => {
    // A failed fetch must not abort the whole comparison: each symbol
    // falls back to sample prices (labelled "Sample data") and only a
    // symbol with neither real nor sample prices blocks the run.
    expect(analyticsSource).toContain('samplePriceProvider');
    expect(analyticsSource).toContain('Sample data — no real price history could be fetched for this ticker');
    expect(analyticsSource).toContain('clearly labelled sample data');
    expect(analyticsSource).not.toContain('Could not fetch prices for:');
  });
});
