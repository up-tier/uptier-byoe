/**
 * Mirror top-N configurability: a mirrored recipe stores its mirror
 * config (sources + trim), Recipe Studio re-trims from the stored
 * snapshots, and the config survives backup restore and recipe
 * sharing — with strict validation on both import paths, since the
 * config is executable (re-blending produces real target weights).
 */
import { describe, it, expect } from 'vitest';
import { blendEtfHoldings, retrimMirrorRecipe } from '../src/core/recipe/etfMirror.js';
import {
  RECIPE_SHARE_FORMAT,
  RECIPE_SHARE_VERSION,
  parseRecipeShare,
  serializeRecipeShare,
} from '../src/core/recipe/recipeSharing.js';
import {
  buildBackupData,
  parseBackup,
  serializeBackup,
} from '../src/core/storage/backup.js';
import { DEFAULT_STATE } from '../src/core/storage/localStore.js';
import type { EtfBlendConfig, Recipe } from '../src/core/types/recipe.js';

const MIRROR: EtfBlendConfig = {
  sources: [
    {
      etfSymbol: 'QQQ',
      blendWeight: 60,
      asOfDate: '2026-09-30',
      holdings: [
        { symbol: 'AAPL', weight: 10 },
        { symbol: 'MSFT', weight: 9 },
        { symbol: 'NVDA', weight: 8 },
        { symbol: 'AMZN', weight: 5 },
      ],
    },
    {
      etfSymbol: 'SCHD',
      blendWeight: 40,
      asOfDate: null,
      holdings: [
        { symbol: 'HD', weight: 5 },
        { symbol: 'CVX', weight: 4 },
        { symbol: 'PEP', weight: 3 },
      ],
    },
  ],
  topNHoldings: 3,
  excludeSymbols: [],
  normalizeWeights: true,
  mirroredAt: '2026-12-12T20:00:00.000Z',
};

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: 'recipe-mirror',
    name: 'Mirror Blend',
    targetWeights: blendEtfHoldings(MIRROR).filter((h) => !h.isExcluded),
    driftBand: { thresholdPercent: 2 },
    cashBuffer: { reservePercent: 1 },
    excludedHoldings: [],
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
    mirror: structuredClone(MIRROR),
    ...overrides,
  };
}

describe('retrimMirrorRecipe', () => {
  it('re-trims to a larger top-N from the stored snapshots', () => {
    const recipe = makeRecipe();
    expect(recipe.targetWeights).toHaveLength(3);
    const retrimmed = retrimMirrorRecipe(recipe, undefined);
    expect(retrimmed).not.toBeNull();
    expect(retrimmed!.targetWeights.filter((h) => !h.isExcluded)).toHaveLength(7);
    expect(retrimmed!.mirror.topNHoldings).toBeUndefined();
    const sum = retrimmed!.targetWeights.reduce((acc, h) => acc + h.weight, 0);
    expect(sum).toBeCloseTo(100, 1);
  });

  it('re-trims to a smaller top-N and records it', () => {
    const retrimmed = retrimMirrorRecipe(makeRecipe(), 2);
    expect(retrimmed!.targetWeights.filter((h) => !h.isExcluded)).toHaveLength(2);
    expect(retrimmed!.mirror.topNHoldings).toBe(2);
  });

  it('respects current exclusions over the creation-time ones', () => {
    const recipe = makeRecipe({ excludedHoldings: ['AAPL'] });
    const retrimmed = retrimMirrorRecipe(recipe, undefined);
    const aapl = retrimmed!.targetWeights.find((h) => h.symbol === 'AAPL');
    expect(aapl?.isExcluded).toBe(true);
    expect(retrimmed!.mirror.excludeSymbols).toEqual(['AAPL']);
  });

  it('returns null for a recipe with no mirror config', () => {
    expect(retrimMirrorRecipe({ excludedHoldings: [] }, 10)).toBeNull();
  });
});

describe('mirror config in recipe sharing', () => {
  it('round-trips through export and import', () => {
    const parsed = parseRecipeShare(serializeRecipeShare(makeRecipe()));
    expect(parsed.recipe.mirror).toEqual(MIRROR);
  });

  it('rejects a mirror config with an invalid ticker', () => {
    const recipe = makeRecipe();
    recipe.mirror!.sources[0].holdings[0].symbol = 'AA PL; DROP';
    expect(() => parseRecipeShare(serializeRecipeShare(recipe))).toThrow(/not a valid ticker/);
  });

  it('rejects a mirror config with a negative holding weight', () => {
    const recipe = makeRecipe();
    recipe.mirror!.sources[0].holdings[0].weight = -5;
    expect(() => parseRecipeShare(serializeRecipeShare(recipe))).toThrow(/must not be negative/);
  });

  it('rejects a mirror config with a non-positive top-N', () => {
    const recipe = makeRecipe();
    recipe.mirror!.topNHoldings = 0;
    expect(() => parseRecipeShare(serializeRecipeShare(recipe))).toThrow(/positive integer/);
  });

  it('still imports recipes without a mirror config', () => {
    const recipe = makeRecipe();
    delete recipe.mirror;
    const parsed = parseRecipeShare(
      JSON.stringify({
        format: RECIPE_SHARE_FORMAT,
        version: RECIPE_SHARE_VERSION,
        exportedAt: '2026-12-12T00:00:00.000Z',
        recipe,
      }),
    );
    expect(parsed.recipe.mirror).toBeUndefined();
  });
});

describe('mirror config in backup restore', () => {
  function backupText(recipe: Recipe): string {
    const state = structuredClone(DEFAULT_STATE);
    state.recipes = [recipe];
    state.activeRecipeId = recipe.id;
    return serializeBackup(
      buildBackupData(
        { orders: [], fills: [], plans: [], snapshots: [], costBasis: {} },
        state,
      ),
    );
  }

  it('round-trips through backup and restore validation', () => {
    const parsed = parseBackup(backupText(makeRecipe()));
    expect(parsed.localState.recipes[0].mirror).toEqual(MIRROR);
  });

  it('rejects a backup whose mirror top-N is not a positive integer', () => {
    const recipe = makeRecipe();
    recipe.mirror!.topNHoldings = 2.5;
    expect(() => parseBackup(backupText(recipe))).toThrow(/positive integer/);
  });
});
