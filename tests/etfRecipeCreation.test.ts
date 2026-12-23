import { describe, expect, it } from 'vitest';
import {
  buildEtfRecipeSource,
  mergeEtfSnapshots,
  mergeToAssetWeights,
} from '../src/core/recipe/etfHoldings.js';
import type { EtfHoldingsSnapshot } from '../src/core/types/recipe.js';
import { createRecipe, normalizeWeights, validateRecipe } from '../src/core/recipe/recipeBuilder.js';

function makeSnapshots(): EtfHoldingsSnapshot[] {
  return [
    {
      etf: 'VOO',
      sourceLabel: 'iShares (BlackRock) daily holdings CSV',
      sourceUrl: 'https://example.com/voo.csv',
      asOfDate: '2026-11-25',
      fetchedAt: '2026-11-26T00:00:00.000Z',
      holdings: [
        { symbol: 'AAPL', weight: 60 },
        { symbol: 'MSFT', weight: 40 },
      ],
    },
    {
      etf: 'QQQ',
      sourceLabel: 'iShares (BlackRock) daily holdings CSV',
      sourceUrl: 'https://example.com/qqq.csv',
      asOfDate: '2026-11-26',
      fetchedAt: '2026-11-26T00:00:00.000Z',
      holdings: [
        { symbol: 'AAPL', weight: 30 },
        { symbol: 'NVDA', weight: 70 },
      ],
    },
  ];
}

describe('ETF recipe creation flow', () => {
  it('merges two ETF snapshots into a valid recipe with the snapshot cached', () => {
    const snapshots = makeSnapshots();
    const merge = mergeEtfSnapshots(snapshots, { minWeightPercent: 0.1, topN: 50 });
    const weights = mergeToAssetWeights(merge);

    // Review step: the user trims MSFT out before saving.
    const removed = ['MSFT'];
    const keptWeights = weights.filter((w) => !removed.includes(w.symbol));

    const recipe = createRecipe('VOO + QQQ copy', keptWeights, { excludedHoldings: removed });
    const saved = {
      ...recipe,
      etfSource: buildEtfRecipeSource(snapshots, merge, { minWeightPercent: 0.1, topN: 50 }),
    };

    expect(validateRecipe(saved).valid).toBe(true);
    expect(saved.targetWeights.map((w) => w.symbol)).toEqual(['AAPL', 'NVDA']);
    const total = saved.targetWeights.reduce((sum, w) => sum + w.weight, 0);
    expect(total).toBeCloseTo(100, 2);
    expect(saved.excludedHoldings).toEqual(['MSFT']);
    expect(saved.etfSource.etfs).toEqual(['VOO', 'QQQ']);
    expect(saved.etfSource.snapshots).toHaveLength(2);
    expect(saved.etfSource.sources.map((s) => s.asOfDate)).toEqual(['2026-11-25', '2026-11-26']);
    expect(saved.etfSource.trimmedCount).toBe(0);
    expect(saved.etfSource.minWeightPercent).toBe(0.1);
    expect(saved.etfSource.topN).toBe(50);
  });

  it('the saved recipe still works with the standard recipe helpers', () => {
    const snapshots = makeSnapshots();
    const merge = mergeEtfSnapshots(snapshots);
    const recipe = createRecipe('VOO + QQQ copy', mergeToAssetWeights(merge));
    const saved = { ...recipe, etfSource: buildEtfRecipeSource(snapshots, merge) };

    // Editing a weight and re-normalizing, as the holdings editor does.
    const edited = normalizeWeights(
      saved.targetWeights.map((w) => (w.symbol === 'AAPL' ? { ...w, weight: 50 } : w)),
    );
    const editedRecipe = createRecipe('VOO + QQQ copy (edited)', edited);
    expect(validateRecipe(editedRecipe).valid).toBe(true);
    const total = editedRecipe.targetWeights.reduce((sum, w) => sum + w.weight, 0);
    expect(total).toBeCloseTo(100, 2);

    // The saved recipe keeps its standard defaults.
    expect(saved.driftBand.thresholdPercent).toBe(2.0);
    expect(saved.cashBuffer.reservePercent).toBe(1.0);
    expect(saved.etfSource.minWeightPercent).toBe(0.1);
    expect(saved.etfSource.topN).toBe(50);
  });
});
