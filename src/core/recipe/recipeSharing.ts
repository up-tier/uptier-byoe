/**
 * Recipe sharing — export / import of a single recipe as a portable file.
 *
 * A shared recipe is a versioned JSON document:
 *
 *   {
 *     "format": "uptier-byoe-recipe",
 *     "version": 1,
 *     "exportedAt": "<ISO timestamp>",
 *     "recipe": { ... }   // a whole Recipe: holdings, drift band, cash
 *                          // buffer, exclusions, and — when present — its
 *                          // template / ETF provenance
 *   }
 *
 * There is no hosted marketplace, no accounts, and no moderation queue:
 * files only, passed between people however they like. Importing only
 * adds a recipe; it never trades and never changes holdings.
 *
 * Import treats the file as untrusted input, like backup restore
 * (src/core/storage/backup.ts): the JSON is parsed under a size cap,
 * every field is validated and the recipe is rebuilt from known fields
 * only, so a crafted file cannot inject arbitrary state. Unknown fields
 * are dropped, never stored. The imported recipe always gets a fresh id
 * and fresh timestamps — the id in the file is never reused — and it is
 * stamped `importedAt` so it is never mistaken for a built-in template.
 */
import type {
  AssetWeight,
  DirectIndexConfig,
  EtfBlendConfig,
  EtfHoldingSourceRef,
  EtfHoldingsSnapshot,
  EtfRecipeSource,
  Recipe,
} from '../types/recipe.js';
import { normalizeWeights } from './recipeBuilder.js';

export const RECIPE_SHARE_FORMAT = 'uptier-byoe-recipe';
export const RECIPE_SHARE_VERSION = 1;

/**
 * Shared recipe files are small by construction (one recipe, no trade
 * history). The cap is checked before JSON.parse so a crafted file cannot
 * exhaust memory; it is far below the backup cap because a recipe file
 * has no reason to be anywhere near a megabyte.
 */
export const MAX_RECIPE_SHARE_BYTES = 1024 * 1024;

export interface RecipeShareDocument {
  format: typeof RECIPE_SHARE_FORMAT;
  version: number;
  exportedAt: string;
  recipe: Recipe;
}

/** A validated recipe ready to be stored, minus the fields import assigns. */
type RecipeImportDraft = Omit<Recipe, 'id' | 'createdAt' | 'updatedAt' | 'importedAt'>;

export interface ParsedRecipeShare {
  recipe: RecipeImportDraft;
  /**
   * True when the file's weights did not sum to exactly 100% and were
   * scaled to 100% on import (only ever a small adjustment: a sum more
   * than 0.5 away from 100% is rejected instead).
   */
  weightsNormalized: boolean;
}

/** Defaults used when the file's drift band / cash buffer are absent or insane. */
const DEFAULT_IMPORT_DRIFT_THRESHOLD_PERCENT = 2.0;
const DEFAULT_IMPORT_CASH_BUFFER_PERCENT = 1.0;
const DEFAULT_IMPORT_CASH_BUFFER_FLOOR_DOLLARS = 50.0;

/** The strict ticker pattern, shared with the MCP order path. */
const TICKER_PATTERN = /^[A-Z0-9]{1,12}([.-][A-Z0-9]{1,4})?$/;

/** A weights sum this far from 100% is scaled; further away is rejected. */
const WEIGHT_SUM_TOLERANCE = 0.5;

function fail(reason: string): never {
  throw new Error(`Invalid recipe file: ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${what} must be an object`);
  return value;
}

function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) fail(`${what} must be an array`);
  return value;
}

function asNonEmptyString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(`${what} must be a non-empty string`);
  }
  return value.trim();
}

function asOptionalString(value: unknown, what: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') fail(`${what} must be a string`);
  return value;
}

function asFiniteNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${what} must be a number`);
  return value;
}

function asOptionalBoolean(value: unknown, what: string): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'boolean') fail(`${what} must be a boolean`);
  return value;
}

/**
 * A ticker symbol, upper-cased. The MCP adapter's strict pattern, so a
 * malformed or injected symbol can never reach a recipe (and from there a
 * broker tool).
 */
function asTicker(value: unknown, what: string): string {
  const symbol = asNonEmptyString(value, what).toUpperCase();
  if (!TICKER_PATTERN.test(symbol)) {
    fail(`${what} (${symbol}) is not a valid ticker symbol`);
  }
  return symbol;
}

function validateAssetWeight(value: unknown, label: string): AssetWeight {
  const row = asRecord(value, label);
  const weight: AssetWeight = {
    symbol: asTicker(row.symbol, `${label}.symbol`),
    weight: asFiniteNumber(row.weight, `${label}.weight`),
  };
  const name = asOptionalString(row.name, `${label}.name`);
  if (name !== undefined) weight.name = name;
  const isExcluded = asOptionalBoolean(row.isExcluded, `${label}.isExcluded`);
  if (isExcluded !== undefined) weight.isExcluded = isExcluded;
  const sector = asOptionalString(row.sector, `${label}.sector`);
  if (sector !== undefined) weight.sector = sector;
  return weight;
}

function validateEtfSourceRef(value: unknown, label: string): EtfHoldingSourceRef {
  const row = asRecord(value, label);
  return {
    etf: asTicker(row.etf, `${label}.etf`),
    sourceLabel: asNonEmptyString(row.sourceLabel, `${label}.sourceLabel`),
    sourceUrl: asNonEmptyString(row.sourceUrl, `${label}.sourceUrl`),
    asOfDate:
      row.asOfDate === null || row.asOfDate === undefined
        ? null
        : asNonEmptyString(row.asOfDate, `${label}.asOfDate`),
  };
}

/**
 * ETF provenance is display-only (it is never executed), but it is still
 * rebuilt from known fields only, mirroring backup restore: a crafted
 * file cannot smuggle extra state in through the provenance block.
 */
function validateEtfSource(value: unknown, label: string): EtfRecipeSource {
  const row = asRecord(value, label);
  const sources = asArray(row.sources, `${label}.sources`).map((entry, i) =>
    validateEtfSourceRef(entry, `${label}.sources[${i}]`),
  );
  const snapshots = asArray(row.snapshots, `${label}.snapshots`).map((entry, i) => {
    const snapLabel = `${label}.snapshots[${i}]`;
    const snap = asRecord(entry, snapLabel);
    const base = validateEtfSourceRef(snap, snapLabel);
    const snapshot: EtfHoldingsSnapshot = {
      ...base,
      fetchedAt: asNonEmptyString(snap.fetchedAt, `${snapLabel}.fetchedAt`),
      holdings: asArray(snap.holdings, `${snapLabel}.holdings`).map((holding, j) =>
        validateAssetWeight(holding, `${snapLabel}.holdings[${j}]`),
      ),
    };
    return snapshot;
  });
  return {
    etfs: asArray(row.etfs, `${label}.etfs`).map((entry, i) =>
      asTicker(entry, `${label}.etfs[${i}]`),
    ),
    fetchedAt: asNonEmptyString(row.fetchedAt, `${label}.fetchedAt`),
    minWeightPercent: asFiniteNumber(row.minWeightPercent, `${label}.minWeightPercent`),
    topN:
      row.topN === null || row.topN === undefined
        ? null
        : asFiniteNumber(row.topN, `${label}.topN`),
    trimmedCount: asFiniteNumber(row.trimmedCount, `${label}.trimmedCount`),
    sources,
    snapshots,
  };
}

/**
 * ETF Mirror config: unlike etfSource it is executable (Recipe Studio
 * re-blends from it), so it is validated as strictly as the holdings —
 * tickers against the strict pattern, counts capped, weights finite
 * and non-negative. A crafted file cannot smuggle a mirror config
 * that re-trims into symbols the holdings validation would reject.
 */
function validateMirror(value: unknown, label: string): EtfBlendConfig {
  const row = asRecord(value, label);
  const sources = asArray(row.sources, `${label}.sources`);
  if (sources.length === 0 || sources.length > 20) {
    fail(`${label}.sources must contain between 1 and 20 sources`);
  }
  const mirror: EtfBlendConfig = {
    sources: sources.map((entry, i) => {
      const srcLabel = `${label}.sources[${i}]`;
      const src = asRecord(entry, srcLabel);
      const blendWeight = asFiniteNumber(src.blendWeight, `${srcLabel}.blendWeight`);
      if (blendWeight < 0) fail(`${srcLabel}.blendWeight must not be negative`);
      const holdings = asArray(src.holdings, `${srcLabel}.holdings`);
      if (holdings.length > 2000) fail(`${srcLabel}.holdings must contain at most 2000 holdings`);
      return {
        etfSymbol: asTicker(src.etfSymbol, `${srcLabel}.etfSymbol`),
        blendWeight,
        asOfDate:
          src.asOfDate === null || src.asOfDate === undefined
            ? null
            : asNonEmptyString(src.asOfDate, `${srcLabel}.asOfDate`),
        holdings: holdings.map((holding, j) => {
          const hLabel = `${srcLabel}.holdings[${j}]`;
          const h = asRecord(holding, hLabel);
          const weight = asFiniteNumber(h.weight, `${hLabel}.weight`);
          if (weight < 0) fail(`${hLabel}.weight must not be negative`);
          const name = asOptionalString(h.name, `${hLabel}.name`);
          return {
            symbol: asTicker(h.symbol, `${hLabel}.symbol`),
            ...(name !== undefined ? { name } : {}),
            weight,
          };
        }),
      };
    }),
    excludeSymbols: asArray(row.excludeSymbols ?? [], `${label}.excludeSymbols`).map(
      (entry, i) => asTicker(entry, `${label}.excludeSymbols[${i}]`),
    ),
    normalizeWeights: asOptionalBoolean(row.normalizeWeights, `${label}.normalizeWeights`) ?? true,
  };
  const mirroredAt = asOptionalString(row.mirroredAt, `${label}.mirroredAt`);
  if (mirroredAt !== undefined) mirror.mirroredAt = mirroredAt;
  if (row.topNHoldings !== undefined && row.topNHoldings !== null) {
    const topNHoldings = asFiniteNumber(row.topNHoldings, `${label}.topNHoldings`);
    if (!Number.isInteger(topNHoldings) || topNHoldings <= 0) {
      fail(`${label}.topNHoldings must be a positive integer`);
    }
    mirror.topNHoldings = topNHoldings;
  }
  return mirror;
}

/**
 * Drift band / cash buffer: a present-but-insane value falls back to the
 * app default instead of failing the whole import — the holdings are the
 * part of a shared recipe worth being strict about, and the guardrails
 * are always editable after import.
 */
function saneOrDefault(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return fallback;
  }
  return value;
}

function validateRecipe(value: unknown): { draft: RecipeImportDraft; weightsNormalized: boolean } {
  const row = asRecord(value, 'recipe');

  const name = asNonEmptyString(row.name, 'recipe.name');
  if (name.length > 200) fail('recipe.name must be 200 characters or fewer');

  const targetWeights = asArray(row.targetWeights, 'recipe.targetWeights');
  if (targetWeights.length === 0) fail('recipe.targetWeights must contain at least one holding');
  const weights = targetWeights.map((entry, i) =>
    validateAssetWeight(entry, `recipe.targetWeights[${i}]`),
  );

  // Duplicate symbols (case-insensitive) would silently collapse in the
  // builder, so they fail here with the symbol named.
  const seen = new Set<string>();
  for (const weight of weights) {
    if (seen.has(weight.symbol)) fail(`recipe.targetWeights lists ${weight.symbol} more than once`);
    seen.add(weight.symbol);
  }

  // Active holdings must each carry a weight in (0, 100]. Excluded
  // holdings carry 0 in our own exports (normalizeWeights zeroes them);
  // any weight an excluded holding carries is dropped by normalization.
  for (const weight of weights) {
    if (weight.isExcluded) continue;
    if (weight.weight <= 0 || weight.weight > 100) {
      fail(`recipe.targetWeights: ${weight.symbol} has weight ${weight.weight}, which must be between 0 and 100`);
    }
  }
  if (!weights.some((w) => !w.isExcluded)) {
    fail('recipe.targetWeights must contain at least one holding that is not excluded');
  }

  const sum = weights.reduce((acc, w) => acc + w.weight, 0);
  if (Math.abs(sum - 100) > WEIGHT_SUM_TOLERANCE) {
    fail(
      `recipe.targetWeights sum to ${sum.toFixed(2)}%, not 100% — fix the weights and share again`,
    );
  }
  const weightsNormalized = Math.abs(sum - 100) > 0.005;

  // Exclusions are the union of the excludedHoldings list and any holding
  // flagged isExcluded, so a file that records the exclusion only one of
  // the two ways still imports with the same "Do Not Touch" set.
  const excludedHoldings = asArray(row.excludedHoldings ?? [], 'recipe.excludedHoldings').map(
    (entry, i) => asTicker(entry, `recipe.excludedHoldings[${i}]`),
  );
  const excludedSet = new Set(excludedHoldings);
  for (const weight of weights) {
    if (weight.isExcluded) excludedSet.add(weight.symbol);
  }

  const driftBand = isRecord(row.driftBand) ? row.driftBand : {};
  const cashBuffer = isRecord(row.cashBuffer) ? row.cashBuffer : {};
  const minFloorDollars = saneOrDefault(
    cashBuffer.minFloorDollars,
    0,
    Number.MAX_SAFE_INTEGER,
    DEFAULT_IMPORT_CASH_BUFFER_FLOOR_DOLLARS,
  );

  const draft: RecipeImportDraft = {
    name,
    targetWeights: normalizeWeights(
      weights.map((w) =>
        excludedSet.has(w.symbol) ? { ...w, isExcluded: true } : w,
      ),
    ),
    driftBand: {
      thresholdPercent: saneOrDefault(
        driftBand.thresholdPercent,
        0.1,
        100,
        DEFAULT_IMPORT_DRIFT_THRESHOLD_PERCENT,
      ),
    },
    cashBuffer: {
      reservePercent: saneOrDefault(
        cashBuffer.reservePercent,
        0,
        100,
        DEFAULT_IMPORT_CASH_BUFFER_PERCENT,
      ),
      minFloorDollars,
    },
    excludedHoldings: [...excludedSet],
  };

  const description = asOptionalString(row.description, 'recipe.description');
  if (description !== undefined && description.trim().length > 0) {
    draft.description = description;
  }
  if (row.etfSource !== undefined && row.etfSource !== null) {
    draft.etfSource = validateEtfSource(row.etfSource, 'recipe.etfSource');
  }
  if (row.mirror !== undefined && row.mirror !== null) {
    draft.mirror = validateMirror(row.mirror, 'recipe.mirror');
  }
  if (row.directIndex !== undefined && row.directIndex !== null) {
    const di = asRecord(row.directIndex, 'recipe.directIndex');
    const directIndex: DirectIndexConfig = {
      etf: asTicker(di.etf, 'recipe.directIndex.etf'),
      completionSymbol:
        di.completionSymbol === null || di.completionSymbol === undefined
          ? null
          : asTicker(di.completionSymbol, 'recipe.directIndex.completionSymbol'),
    };
    const lastRefreshedAt = asOptionalString(di.lastRefreshedAt, 'recipe.directIndex.lastRefreshedAt');
    if (lastRefreshedAt !== undefined) directIndex.lastRefreshedAt = lastRefreshedAt;
    draft.directIndex = directIndex;
  }
  const templateId = asOptionalString(row.templateId, 'recipe.templateId');
  if (templateId !== undefined && templateId.trim().length > 0) {
    // Kept as-is for provenance even when the template is not one of this
    // app's built-ins: the builder already shows an unknown template id
    // verbatim instead of guessing.
    draft.templateId = templateId;
  }
  return { draft, weightsNormalized };
}

/**
 * Parse and validate a shared recipe file. Throws a plain Error with a
 * human-readable reason for anything that is not a recipe file this
 * version of the app wrote. Unknown fields are dropped, never carried
 * into the imported recipe.
 */
export function parseRecipeShare(text: string): ParsedRecipeShare {
  if (text.length > MAX_RECIPE_SHARE_BYTES) {
    fail(`Recipe file is too large (max ${MAX_RECIPE_SHARE_BYTES} bytes).`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('Recipe file is not valid JSON.');
  }
  const data = asRecord(parsed, 'recipe file');
  if (data.format !== RECIPE_SHARE_FORMAT) {
    fail(`format must be ${RECIPE_SHARE_FORMAT}`);
  }
  if (data.version !== RECIPE_SHARE_VERSION) {
    fail(`version ${String(data.version)} is not supported`);
  }
  const { draft, weightsNormalized } = validateRecipe(data.recipe);
  return { recipe: draft, weightsNormalized };
}

/** Build the share document for a recipe, including its provenance. */
export function buildRecipeShareDocument(
  recipe: Recipe,
  exportedAt: string = new Date().toISOString(),
): RecipeShareDocument {
  return {
    format: RECIPE_SHARE_FORMAT,
    version: RECIPE_SHARE_VERSION,
    exportedAt,
    recipe: { ...recipe },
  };
}

/** Serialize a recipe to the share-file text (pretty-printed JSON). */
export function serializeRecipeShare(recipe: Recipe): string {
  return JSON.stringify(buildRecipeShareDocument(recipe), null, 2);
}

/** Download filename for a shared recipe, e.g. `uptier-byoe-recipe-clean-energy-barbell-2026-12-07.json`. */
export function recipeShareFileName(recipe: Recipe): string {
  const slug =
    recipe.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'recipe';
  return `uptier-byoe-recipe-${slug}-${new Date().toISOString().slice(0, 10)}.json`;
}
