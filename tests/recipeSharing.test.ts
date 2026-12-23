/**
 * Recipe sharing (#7): export / import of a single recipe as a portable
 * JSON file. Covers the validator in src/core/recipe/recipeSharing.ts and
 * the importRecipe store action in the recipes slice.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  MAX_RECIPE_SHARE_BYTES,
  RECIPE_SHARE_FORMAT,
  RECIPE_SHARE_VERSION,
  buildRecipeShareDocument,
  parseRecipeShare,
  recipeShareFileName,
  serializeRecipeShare,
} from '../src/core/recipe/recipeSharing.js';
import type { Recipe } from '../src/core/types/recipe.js';

const STORAGE_KEY = 'uptier_byoe_state_v2';

function installStorageStub(): Map<string, string> {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, String(value)); },
    removeItem: (key: string) => { backing.delete(key); },
    clear: () => { backing.clear(); },
    get length() { return backing.size; },
    key: (index: number) => [...backing.keys()][index] ?? null,
  };
  vi.stubGlobal('window', {} as unknown as Window & typeof globalThis);
  vi.stubGlobal('localStorage', storage as unknown as Storage);
  return backing;
}

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: 'recipe-original',
    name: 'Clean Energy Barbell',
    description: 'A shared recipe.',
    targetWeights: [
      { symbol: 'ICLN', weight: 60 },
      { symbol: 'QCLN', weight: 40 },
    ],
    driftBand: { thresholdPercent: 2 },
    cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
    excludedHoldings: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function shareText(recipe: Recipe, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: RECIPE_SHARE_FORMAT,
    version: RECIPE_SHARE_VERSION,
    exportedAt: '2026-12-07T00:00:00.000Z',
    recipe,
    ...extra,
  });
}

describe('recipe sharing: export', () => {
  it('builds a versioned document carrying the recipe and its provenance', () => {
    const recipe = makeRecipe({ templateId: 'core-broad-market' });
    const doc = buildRecipeShareDocument(recipe, '2026-12-07T00:00:00.000Z');
    expect(doc.format).toBe(RECIPE_SHARE_FORMAT);
    expect(doc.version).toBe(RECIPE_SHARE_VERSION);
    expect(doc.exportedAt).toBe('2026-12-07T00:00:00.000Z');
    expect(doc.recipe).toEqual(recipe);
    expect(doc.recipe.templateId).toBe('core-broad-market');
  });

  it('serializes to pretty JSON that parses back to the same document', () => {
    const recipe = makeRecipe();
    const parsed = JSON.parse(serializeRecipeShare(recipe)) as ReturnType<
      typeof buildRecipeShareDocument
    >;
    expect(parsed.format).toBe(RECIPE_SHARE_FORMAT);
    expect(parsed.recipe.name).toBe('Clean Energy Barbell');
    expect(parsed.recipe.targetWeights).toEqual(recipe.targetWeights);
  });

  it('names the file after the recipe', () => {
    expect(recipeShareFileName(makeRecipe())).toMatch(
      /^uptier-byoe-recipe-clean-energy-barbell-\d{4}-\d{2}-\d{2}\.json$/,
    );
    expect(recipeShareFileName(makeRecipe({ name: '!!!' }))).toMatch(
      /^uptier-byoe-recipe-recipe-\d{4}-\d{2}-\d{2}\.json$/,
    );
  });
});

describe('recipe sharing: import validation', () => {
  it('accepts a valid file and keeps provenance', () => {
    const { recipe, weightsNormalized } = parseRecipeShare(
      shareText(makeRecipe({ templateId: 'core-broad-market' })),
    );
    expect(weightsNormalized).toBe(false);
    expect(recipe.name).toBe('Clean Energy Barbell');
    expect(recipe.description).toBe('A shared recipe.');
    expect(recipe.templateId).toBe('core-broad-market');
    expect(recipe.targetWeights).toEqual([
      { symbol: 'ICLN', weight: 60 },
      { symbol: 'QCLN', weight: 40 },
    ]);
    expect(recipe.driftBand).toEqual({ thresholdPercent: 2 });
    expect(recipe.cashBuffer).toEqual({ reservePercent: 1, minFloorDollars: 50 });
  });

  it('rejects bad JSON', () => {
    expect(() => parseRecipeShare('{not json')).toThrow(/not valid JSON/);
  });

  it('rejects a wrong format', () => {
    expect(() =>
      parseRecipeShare(JSON.stringify({ format: 'uptier-byoe-backup', version: 1, recipe: {} })),
    ).toThrow(/format must be uptier-byoe-recipe/);
  });

  it('rejects an unsupported version', () => {
    expect(() =>
      parseRecipeShare(
        JSON.stringify({ format: RECIPE_SHARE_FORMAT, version: 2, recipe: makeRecipe() }),
      ),
    ).toThrow(/version 2 is not supported/);
  });

  it('rejects weights that do not sum to 100% (more than 0.5 off)', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'ICLN', weight: 60 },
        { symbol: 'QCLN', weight: 30 },
      ],
    });
    expect(() => parseRecipeShare(shareText(recipe))).toThrow(/sum to 90\.00%/);
  });

  it('normalizes weights that are within 0.5 of 100%', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'ICLN', weight: 60 },
        { symbol: 'QCLN', weight: 39.8 },
      ],
    });
    const { recipe: parsed, weightsNormalized } = parseRecipeShare(shareText(recipe));
    expect(weightsNormalized).toBe(true);
    const sum = parsed.targetWeights.reduce((acc, w) => acc + w.weight, 0);
    expect(sum).toBeCloseTo(100, 2);
  });

  it('rejects a bad ticker symbol', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'ICLN', weight: 60 },
        { symbol: 'not a ticker!', weight: 40 },
      ],
    });
    expect(() => parseRecipeShare(shareText(recipe))).toThrow(/not a valid ticker symbol/);
  });

  it('upper-cases lowercase tickers', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'icln', weight: 60 },
        { symbol: 'qcln', weight: 40 },
      ],
    });
    const { recipe: parsed } = parseRecipeShare(shareText(recipe));
    expect(parsed.targetWeights.map((w) => w.symbol)).toEqual(['ICLN', 'QCLN']);
  });

  it('rejects a missing name, empty holdings, and duplicate symbols', () => {
    expect(() => parseRecipeShare(shareText(makeRecipe({ name: '   ' })))).toThrow(
      /recipe\.name must be a non-empty string/,
    );
    expect(() => parseRecipeShare(shareText(makeRecipe({ targetWeights: [] })))).toThrow(
      /at least one holding/,
    );
    expect(() =>
      parseRecipeShare(
        shareText(
          makeRecipe({
            targetWeights: [
              { symbol: 'ICLN', weight: 50 },
              { symbol: 'icln', weight: 50 },
            ],
          }),
        ),
      ),
    ).toThrow(/lists ICLN more than once/);
  });

  it('rejects a zero or out-of-range active weight', () => {
    const zero = makeRecipe({
      targetWeights: [
        { symbol: 'ICLN', weight: 0 },
        { symbol: 'QCLN', weight: 100 },
      ],
    });
    expect(() => parseRecipeShare(shareText(zero))).toThrow(/must be between 0 and 100/);
    const over = makeRecipe({
      targetWeights: [
        { symbol: 'ICLN', weight: 101 },
        { symbol: 'QCLN', weight: 1 },
      ],
    });
    expect(() => parseRecipeShare(shareText(over))).toThrow(/must be between 0 and 100/);
  });

  it('drops unknown fields instead of storing them', () => {
    const raw = JSON.parse(shareText(makeRecipe())) as Record<string, unknown>;
    raw.surpriseTopLevel = { evil: true };
    const rawRecipe = raw.recipe as Record<string, unknown>;
    rawRecipe.surpriseRecipeField = 'drop me';
    rawRecipe.targetWeights = (rawRecipe.targetWeights as Array<Record<string, unknown>>).map(
      (w) => ({ ...w, surpriseWeightField: 'drop me too' }),
    );
    const { recipe } = parseRecipeShare(JSON.stringify(raw));
    expect('surpriseTopLevel' in (recipe as unknown as Record<string, unknown>)).toBe(false);
    expect(recipe).not.toHaveProperty('surpriseRecipeField');
    expect(recipe.targetWeights[0]).not.toHaveProperty('surpriseWeightField');
    expect(Object.keys(recipe).sort()).toEqual([
      'cashBuffer',
      'description',
      'driftBand',
      'excludedHoldings',
      'name',
      'targetWeights',
    ]);
  });

  it('rejects an invalid excluded holding and validates drift/cash defaults', () => {
    const badExclusion = makeRecipe({ excludedHoldings: ['not a ticker!'] });
    expect(() => parseRecipeShare(shareText(badExclusion))).toThrow(/not a valid ticker symbol/);

    const insaneGuards = makeRecipe({
      driftBand: { thresholdPercent: -5 },
      cashBuffer: { reservePercent: 500 },
    });
    const { recipe } = parseRecipeShare(shareText(insaneGuards));
    expect(recipe.driftBand.thresholdPercent).toBe(2);
    expect(recipe.cashBuffer.reservePercent).toBe(1);
    expect(recipe.cashBuffer.minFloorDollars).toBe(50);
  });

  it('keeps ETF provenance and merges isExcluded flags into excludedHoldings', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'AAPL', weight: 50, isExcluded: true },
        { symbol: 'MSFT', weight: 50 },
      ],
      excludedHoldings: [],
      etfSource: {
        etfs: ['VOO'],
        fetchedAt: '2026-12-01T00:00:00.000Z',
        minWeightPercent: 0.5,
        topN: null,
        trimmedCount: 0,
        sources: [
          {
            etf: 'VOO',
            sourceLabel: 'Vanguard',
            sourceUrl: 'https://example.com/voo.csv',
            asOfDate: '2026-11-30',
          },
        ],
        snapshots: [],
      },
    });
    const { recipe: parsed } = parseRecipeShare(shareText(recipe));
    expect(parsed.excludedHoldings).toEqual(['AAPL']);
    expect(parsed.etfSource?.etfs).toEqual(['VOO']);
    // The excluded holding's weight is zeroed by normalization.
    expect(parsed.targetWeights.find((w) => w.symbol === 'AAPL')?.weight).toBe(0);
    expect(parsed.targetWeights.find((w) => w.symbol === 'MSFT')?.weight).toBe(100);
  });

  it('rejects an oversized file before parsing', () => {
    expect(() => parseRecipeShare(' '.repeat(MAX_RECIPE_SHARE_BYTES + 1))).toThrow(/too large/);
  });
});

describe('recipe sharing: importRecipe store action', () => {
  let backing: Map<string, string>;
  beforeEach(() => {
    backing = installStorageStub();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds the imported recipe as a new recipe and makes it active', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const existing = makeRecipe({ id: 'existing-1', name: 'Existing' });
    useByoeStore.setState({ recipes: [existing], activeRecipeId: 'existing-1' });

    const result = (
      useByoeStore.getState() as unknown as {
        importRecipe: (text: string) => { id: string; name: string; weightsNormalized: boolean };
      }
    ).importRecipe(shareText(makeRecipe()));

    expect(result.name).toBe('Clean Energy Barbell');
    expect(result.weightsNormalized).toBe(false);
    const state = useByoeStore.getState();
    expect(state.recipes).toHaveLength(2);
    expect(state.activeRecipeId).toBe(result.id);
    const imported = state.recipes.find((r) => r.id === result.id);
    expect(imported).toBeDefined();
    expect(imported?.importedAt).toBeTruthy();
    expect(imported?.createdAt).toBeTruthy();
    // The existing recipe is untouched.
    expect(state.recipes.find((r) => r.id === 'existing-1')?.name).toBe('Existing');
    // The import persisted like any other recipe change.
    expect(backing.get(STORAGE_KEY)).toContain('Clean Energy Barbell');
  });

  it('assigns a fresh id when the file reuses an existing recipe id', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const existing = makeRecipe({ id: 'recipe-original', name: 'Original' });
    useByoeStore.setState({ recipes: [existing], activeRecipeId: 'recipe-original' });

    const result = (
      useByoeStore.getState() as unknown as {
        importRecipe: (text: string) => { id: string; name: string; weightsNormalized: boolean };
      }
    ).importRecipe(shareText(makeRecipe()));

    expect(result.id).not.toBe('recipe-original');
    const state = useByoeStore.getState();
    expect(state.recipes).toHaveLength(2);
    expect(state.recipes.filter((r) => r.id === 'recipe-original')).toHaveLength(1);
    expect(state.recipes.find((r) => r.id === result.id)?.name).toBe('Clean Energy Barbell');
  });

  it('throws on an invalid file and changes nothing', async () => {
    const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
    const existing = makeRecipe({ id: 'existing-1', name: 'Existing' });
    useByoeStore.setState({ recipes: [existing], activeRecipeId: 'existing-1' });

    expect(() =>
      (
        useByoeStore.getState() as unknown as {
          importRecipe: (text: string) => unknown;
        }
      ).importRecipe('{bad json'),
    ).toThrow(/not valid JSON/);
    const state = useByoeStore.getState();
    expect(state.recipes).toHaveLength(1);
    expect(state.activeRecipeId).toBe('existing-1');
  });
});
