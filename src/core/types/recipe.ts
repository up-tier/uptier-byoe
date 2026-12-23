/**
 * Core types for Personal ETF Recipes in Uptier BYOE.
 */

export interface AssetWeight {
  symbol: string;
  name?: string;
  weight: number; // Percentage, e.g. 15.5 for 15.5%
  isExcluded?: boolean; // Legacy / Employer RSU "Do Not Touch"
  sector?: string;
}

export interface DriftBandConfig {
  thresholdPercent: number; // e.g. 2.0%
}

export interface CashBufferConfig {
  reservePercent: number; // e.g. 1.0%
  minFloorDollars?: number; // e.g. $50.00 reserve floor
}

export interface Recipe {
  id: string;
  name: string;
  description?: string;
  targetWeights: AssetWeight[];
  driftBand: DriftBandConfig;
  cashBuffer: CashBufferConfig;
  excludedHoldings: string[]; // Symbols flagged as "Do Not Touch" (e.g. employer RSUs)
  createdAt: string;
  updatedAt: string;
  /**
   * ETF-based creation provenance. Present only when the recipe was built
   * by copying ETFs: which ETFs it came from, the fetched holdings
   * snapshots (source + as-of date each), and the trim settings used. The
   * recipe otherwise behaves like any other recipe.
   */
  etfSource?: EtfRecipeSource;
  /**
   * ETF Mirror configuration. Present only when the recipe was built in
   * ETF Mirror: the source ETFs with their blend weights and holdings
   * snapshots, the top-N trim, and the exclusions used. Recipe Studio
   * uses it to show provenance and to re-trim the recipe to a different
   * top-N without refetching holdings.
   */
  mirror?: EtfBlendConfig;
  /**
   * Direct-index configuration. Present only on direct-index recipes:
   * the tracked ETF and completion holding. The holdings snapshot,
   * top-N trim, exclusions, and dates live in `mirror` (single
   * source); this block marks the recipe as direct-index so Recipe
   * Studio offers refresh and tracking-error instead of plain
   * re-trimming.
   */
  directIndex?: DirectIndexConfig;
  /**
   * Template-based creation provenance. Present only when the recipe was
   * started from a curated template: the template id. The recipe otherwise
   * behaves like any other recipe.
   */
  templateId?: string;
  /**
   * Import provenance. Present only when the recipe arrived through recipe
   * sharing (a shared recipe file): the ISO timestamp it was imported.
   * An imported recipe is an ordinary recipe, but it is never mistaken
   * for a built-in template — and re-exporting one keeps the stamp, so
   * the provenance survives being passed along.
   */
  importedAt?: string;
}

export interface DirectIndexConfig {
  /** The tracked index ETF, e.g. SPY. */
  etf: string;
  /** Symbol holding the tail weight (usually the ETF), or null for none. */
  completionSymbol: string | null;
  /** ISO timestamp of the last holdings refresh, if refreshed since creation. */
  lastRefreshedAt?: string;
}

export interface EtfMirrorSource {
  etfSymbol: string;
  blendWeight: number; // Weight in multi-ETF blend, e.g. 0.6 for 60%
  /**
   * ISO date (YYYY-MM-DD) the source holdings are as of, or null when
   * the source states none (built-in presets are undated). Distinct
   * from the mirror date: holdings can be weeks old on the day they
   * are mirrored.
   */
  asOfDate?: string | null;
  holdings: Array<{
    symbol: string;
    name?: string;
    weight: number; // Percentage
  }>;
}

export interface EtfBlendConfig {
  sources: EtfMirrorSource[];
  topNHoldings?: number; // Trim to Top-N (e.g. Top 30)
  excludeSymbols: string[]; // Employer RSUs or excluded tickers
  normalizeWeights: boolean; // Auto-normalize to 100%
  /** ISO timestamp of when the mirror was created (holdings snapshot date). */
  mirroredAt?: string;
}

/** One ETF's holdings as published by its issuer (or pasted from the issuer file). */
export interface EtfHoldingSourceRef {
  etf: string;
  sourceLabel: string;
  sourceUrl: string;
  /** ISO date (YYYY-MM-DD) the holdings are as of, or null when the file states none. */
  asOfDate: string | null;
}

export interface EtfHoldingsSnapshot extends EtfHoldingSourceRef {
  /** ISO timestamp of the lookup. */
  fetchedAt: string;
  holdings: AssetWeight[];
}

/**
 * Snapshot cache stored on a recipe built by copying ETFs. The full
 * fetched snapshots are kept so the recipe's provenance (source + as-of
 * date per ETF) survives offline and the merge can be re-run or audited.
 */
export interface EtfRecipeSource {
  etfs: string[];
  fetchedAt: string;
  minWeightPercent: number;
  topN: number | null;
  trimmedCount: number;
  sources: EtfHoldingSourceRef[];
  snapshots: EtfHoldingsSnapshot[];
}
