/**
 * ETF holdings lookup: the issuer registry and the fetch/parse path.
 * How holdings are sourced, which sources were investigated and rejected,
 * and how to add an issuer are documented in docs/etf-holdings-sources.md.
 */

import {
  formatCsvPrevalidationIssues,
  type CsvImportResult,
  type CsvRowIssue,
} from '../csvImport.js';
import { parseEtfCsv, parseEtfCsvDetailed, type ParsedEtfHolding } from './etfMirror.js';
import { normalizeWeights } from './recipeBuilder.js';
import type {
  AssetWeight,
  EtfHoldingSourceRef,
  EtfHoldingsSnapshot,
  EtfRecipeSource,
} from '../types/recipe.js';
import type { TickerInsideHoldingsFetcher } from './tickerInside.js';

/** Default minimum weight: merged holdings under this are trimmed (shown, not silently dropped). */
export const DEFAULT_MIN_WEIGHT_PERCENT = 0.1;

/** Default top-N view: the merged list is trimmed to this many holdings. `null` keeps all. */
export const DEFAULT_TOP_N = 50;

// ---------------------------------------------------------------------------
// Issuer holdings-file registry
// ---------------------------------------------------------------------------

export interface IssuerHoldingsEndpoint {
  issuer: string;
  sourceLabel: string;
  buildUrl: (asOfDate: string) => string;
}

/**
 * iShares products with a verified holdings-CSV download. The product id
 * and slug are the public iShares product-page identifiers; the `.ajax`
 * endpoint returns the holdings CSV for the requested as-of date.
 *
 * Only entries verified against the live iShares site belong here. A wrong
 * product id could return another fund's holdings, which is worse than a
 * lookup failure, so do not guess ids -- add them only after checking the
 * product page.
 */
const ISHARES_PRODUCTS: Record<string, { productId: string; slug: string }> = {
  // iShares Core S&P 500 ETF.
  IVV: { productId: '239726', slug: 'ishares-core-sp-500-etf' },
};

export function getIssuerHoldingsEndpoint(etf: string): IssuerHoldingsEndpoint | null {
  const product = ISHARES_PRODUCTS[etf];
  if (!product) return null;
  return {
    issuer: 'iShares (BlackRock)',
    sourceLabel: 'iShares (BlackRock) daily holdings CSV',
    buildUrl: (asOfDate: string) =>
      `https://www.ishares.com/us/products/${product.productId}/${product.slug}/1467271812596.ajax?fileType=csv&asOfDate=${asOfDate}`,
  };
}

/** ETF tickers the direct lookup can resolve today (registry keys). */
export function getSupportedEtfTickers(): string[] {
  return Object.keys(ISHARES_PRODUCTS);
}

// ---------------------------------------------------------------------------
// ETF ticker list input
// ---------------------------------------------------------------------------

const TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/;

export interface ParsedEtfTickerList {
  tickers: string[];
  invalid: string[];
}

/**
 * Parse a free-form ETF list (`VOO, QQQ` -- commas, spaces, semicolons and
 * newlines all separate entries). Tickers are upper-cased and de-duplicated
 * in first-seen order; anything that is not a ticker shape is reported in
 * `invalid` instead of being dropped silently.
 */
export function parseEtfTickerList(input: string): ParsedEtfTickerList {
  const tickers: string[] = [];
  const invalid: string[] = [];
  for (const raw of input.split(/[,\s;]+/)) {
    const ticker = raw.trim().replace(/^\$/, '').toUpperCase();
    if (!ticker) continue;
    if (TICKER_PATTERN.test(ticker)) {
      if (!tickers.includes(ticker)) tickers.push(ticker);
    } else if (!invalid.includes(ticker)) {
      invalid.push(ticker);
    }
  }
  return { tickers, invalid };
}

// ---------------------------------------------------------------------------
// Merge + normalize
// ---------------------------------------------------------------------------

interface MergedEtfHolding {
  symbol: string;
  /** Percent of the merged recipe; the kept holdings sum to 100. */
  weight: number;
  /** ETF tickers this holding came from, e.g. `['VOO', 'QQQ']`. */
  sources: string[];
  /** Weight (percent of that ETF) this holding has inside each source ETF. */
  sourceWeights: Record<string, number>;
}

interface TrimmedEtfHolding {
  symbol: string;
  /** Weight the holding had before trimming (normalized, pre-trim). */
  weight: number;
  reason: 'below-min-weight' | 'outside-top-n';
  sources: string[];
}

export interface EtfMergeResult {
  holdings: MergedEtfHolding[];
  /** Every holding the trim removed, with its reason -- never silent. */
  trimmed: TrimmedEtfHolding[];
  totalHoldingsBeforeTrim: number;
  asOfDates: Record<string, string | null>;
  sources: EtfHoldingSourceRef[];
  etfs: string[];
}

export interface EtfMergeOptions {
  /** Drop merged holdings under this weight (percent). Default 0.10. */
  minWeightPercent?: number;
  /** Keep only the top N holdings by weight. Default 50; `null` keeps all. */
  topN?: number | null;
  /**
   * Blend weights per ETF ticker (e.g. `{ VOO: 60, QQQ: 40 }`). They are
   * normalized to sum to 1. Default: every listed ETF contributes equally.
   */
  etfWeights?: Record<string, number>;
}

/**
 * Merge several ETF snapshots into one recipe base: sum the weights of
 * overlapping tickers across the ETFs (each ETF contributes equally unless
 * `etfWeights` says otherwise), normalize the combined list to 100%, then
 * trim tiny positions. Trimming is explicit -- every dropped holding is
 * listed in `trimmed` with its reason -- and the kept holdings are
 * re-normalized to 100% after trimming.
 */
export function mergeEtfSnapshots(
  snapshots: EtfHoldingsSnapshot[],
  options: EtfMergeOptions = {},
): EtfMergeResult {
  const etfs = snapshots.map((s) => s.etf);
  const asOfDates: Record<string, string | null> = {};
  const sources: EtfHoldingSourceRef[] = snapshots.map((s) => ({
    etf: s.etf,
    sourceLabel: s.sourceLabel,
    sourceUrl: s.sourceUrl,
    asOfDate: s.asOfDate,
  }));
  for (const s of snapshots) asOfDates[s.etf] = s.asOfDate;

  const empty: EtfMergeResult = {
    holdings: [],
    trimmed: [],
    totalHoldingsBeforeTrim: 0,
    asOfDates,
    sources,
    etfs,
  };
  if (snapshots.length === 0) return empty;

  // Blend factor per ETF: equal by default; caller weights are normalized
  // to sum to 1 (an ETF with no weight gets 0).
  const blendFactors = new Map<string, number>();
  const provided = options.etfWeights;
  if (provided) {
    const total = snapshots.reduce((sum, s) => sum + (provided[s.etf] ?? 0), 0);
    for (const s of snapshots) {
      blendFactors.set(s.etf, total > 0 ? (provided[s.etf] ?? 0) / total : 1 / snapshots.length);
    }
  } else {
    for (const s of snapshots) blendFactors.set(s.etf, 1 / snapshots.length);
  }

  // Sum overlapping holdings across the ETFs. Each source is first scaled
  // to 100% (same as blendEtfHoldings), so a partial file -- e.g. a pasted
  // top-10 list -- still counts as the whole ETF when blended. The
  // `sourceWeights` recorded per holding keep the file's stated weights.
  const bySymbol = new Map<string, MergedEtfHolding>();
  for (const snapshot of snapshots) {
    const factor = blendFactors.get(snapshot.etf) ?? 0;
    if (factor === 0) continue;
    const internalSum = snapshot.holdings.reduce(
      (sum, h) => sum + (h.weight > 0 ? h.weight : 0),
      0,
    );
    const internalMultiplier = internalSum > 0 ? 100 / internalSum : 0;
    for (const holding of snapshot.holdings) {
      if (holding.weight <= 0) continue;
      const contribution = holding.weight * internalMultiplier * factor;
      const existing = bySymbol.get(holding.symbol);
      if (existing) {
        existing.weight += contribution;
        if (!existing.sources.includes(snapshot.etf)) existing.sources.push(snapshot.etf);
        existing.sourceWeights[snapshot.etf] = holding.weight;
      } else {
        bySymbol.set(holding.symbol, {
          symbol: holding.symbol,
          weight: contribution,
          sources: [snapshot.etf],
          sourceWeights: { [snapshot.etf]: holding.weight },
        });
      }
    }
  }

  const summed = [...bySymbol.values()];
  const totalHoldingsBeforeTrim = summed.length;
  if (summed.length === 0) return empty;

  // Normalize the combined list to 100% (largest-remainder, 2dp).
  const normalized = normalizeWeights(summed.map((h) => ({ symbol: h.symbol, weight: h.weight })));
  const normalizedBySymbol = new Map(normalized.map((w) => [w.symbol, w.weight]));
  for (const holding of summed) holding.weight = normalizedBySymbol.get(holding.symbol) ?? 0;
  summed.sort((a, b) => b.weight - a.weight);

  // Trim tiny positions -- explicitly, never silently. The trimmed list is
  // returned so the UI can show (and restore) every dropped holding.
  const minWeight = options.minWeightPercent ?? DEFAULT_MIN_WEIGHT_PERCENT;
  const topN = options.topN === undefined ? DEFAULT_TOP_N : options.topN;
  const trimmed: TrimmedEtfHolding[] = [];
  let kept = summed;
  if (minWeight > 0) {
    kept = [];
    for (const holding of summed) {
      if (holding.weight < minWeight) {
        trimmed.push({
          symbol: holding.symbol,
          weight: holding.weight,
          reason: 'below-min-weight',
          sources: holding.sources,
        });
      } else {
        kept.push(holding);
      }
    }
  }
  if (topN !== null && topN > 0 && kept.length > topN) {
    const dropped = kept.slice(topN);
    kept = kept.slice(0, topN);
    for (const holding of dropped) {
      trimmed.push({
        symbol: holding.symbol,
        weight: holding.weight,
        reason: 'outside-top-n',
        sources: holding.sources,
      });
    }
  }
  // Never trim away everything: keep the largest holding so a merge with
  // holdings always yields a usable base.
  if (kept.length === 0 && summed.length > 0) {
    const largest = summed[0];
    kept = [largest];
    const index = trimmed.findIndex((t) => t.symbol === largest.symbol);
    if (index >= 0) trimmed.splice(index, 1);
  }

  // Re-normalize the kept holdings to 100% after trimming.
  const finalWeights = normalizeWeights(kept.map((h) => ({ symbol: h.symbol, weight: h.weight })));
  const finalBySymbol = new Map(finalWeights.map((w) => [w.symbol, w.weight]));
  for (const holding of kept) holding.weight = finalBySymbol.get(holding.symbol) ?? 0;
  kept.sort((a, b) => b.weight - a.weight);

  return { holdings: kept, trimmed, totalHoldingsBeforeTrim, asOfDates, sources, etfs };
}

/** Merged holdings as plain recipe weights. */
export function mergeToAssetWeights(merge: EtfMergeResult): AssetWeight[] {
  return merge.holdings.map((h) => ({ symbol: h.symbol, weight: h.weight }));
}

// ---------------------------------------------------------------------------
// As-of date extraction from issuer CSV headers
// ---------------------------------------------------------------------------

const MONTH_NUMBERS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function isValidDateParts(year: string, month: string, day: string): boolean {
  const m = Number(month);
  const d = Number(day);
  return /^\d{4}$/.test(year) && m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

/**
 * Best-effort as-of date from the header lines of an issuer holdings CSV
 * (`as of 25-Nov-2026`, `2026-11-25`, `11/25/2026`, `November 25, 2026`).
 * Returns an ISO date or `null` when the file states none -- the caller
 * must show "as-of date not stated" rather than guessing one.
 */
export function extractAsOfDateFromCsv(csvText: string): string | null {
  const lines = csvText.split(/\r?\n/).slice(0, 15);
  for (const line of lines) {
    const iso = line.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (iso && isValidDateParts(iso[1], iso[2], iso[3])) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const dmy = line.match(/\b(\d{1,2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*-(\d{4})\b/i);
    if (dmy) {
      const month = MONTH_NUMBERS[dmy[2].toLowerCase().slice(0, 3)];
      const day = dmy[1].padStart(2, '0');
      if (month && isValidDateParts(dmy[3], month, day)) return `${dmy[3]}-${month}-${day}`;
    }
    const mdy = line.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    if (mdy) {
      const month = mdy[1].padStart(2, '0');
      const day = mdy[2].padStart(2, '0');
      if (isValidDateParts(mdy[3], month, day)) return `${mdy[3]}-${month}-${day}`;
    }
    const long = line.match(
      /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s*(\d{4})\b/i,
    );
    if (long) {
      const month = MONTH_NUMBERS[long[1].toLowerCase().slice(0, 3)];
      const day = long[2].padStart(2, '0');
      if (month && isValidDateParts(long[3], month, day)) return `${long[3]}-${month}-${day}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lookup (fetch) -- never invents holdings
// ---------------------------------------------------------------------------

type EtfLookupFailureReason =
  | 'unsupported-etf'
  | 'http-error'
  | 'network-error'
  | 'blocked'
  | 'parse-error'
  | 'empty-holdings';

interface EtfLookupFailure {
  etf: string;
  reason: EtfLookupFailureReason;
  message: string;
  sourceUrl?: string;
  status?: number;
}

export type EtfLookupOutcome =
  | { ok: true; snapshot: EtfHoldingsSnapshot; importResult?: CsvImportResult<ParsedEtfHolding> }
  | { ok: false; failure: EtfLookupFailure; importResult?: CsvImportResult<ParsedEtfHolding> };

// ---------------------------------------------------------------------------
// Holdings download: browser-like headers, block-page detection, retry
// ---------------------------------------------------------------------------

/**
 * The `User-Agent` iShares sees. A renderer `fetch()` cannot set this
 * header (the browser forbids it), so in the desktop app the download runs
 * in the Electron main process over the `byoe:fetch-etf-holdings` IPC
 * channel (electron/etfHoldingsFetch.ts), which sends exactly this value.
 * The web / Vite preview has no main process, so its renderer fetch sends
 * only `Accept` and relies on the block-page detection below.
 */
export const ETF_HOLDINGS_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/** Ask for CSV first; iShares answers a bare browser request with HTML. */
export const ETF_HOLDINGS_ACCEPT = 'text/csv,application/csv,text/plain,*/*';

/** How many times a block-page response is retried before giving up. */
export const ETF_HOLDINGS_MAX_RETRIES = 2;

/** Backoff between block-page retries (ms), one delay per retry. */
export const ETF_HOLDINGS_RETRY_DELAY_MS = [500, 1000];

/**
 * User-facing failure when iShares answers with a bot-block page instead
 * of a holdings CSV. The paste-issuer-CSV fallback in the UI is the way
 * past it -- see `parsePastedIssuerCsv`.
 */
export const ETF_HOLDINGS_BLOCKED_MESSAGE =
  'iShares blocked the automated download — paste the issuer CSV instead';

/**
 * Markers of an iShares/BlackRock bot-block page, checked in the first
 * 2,000 bytes of the response body (an independent iShares downloader
 * uses the same set). A holdings CSV never contains any of them.
 */
const BLOCK_PAGE_MARKERS = ['<html', '<!doctype html', 'access denied', 'captcha', 'akamai'];

/**
 * True when a holdings response is a bot-block / web page rather than CSV:
 * an HTML content-type, or any block marker in the first 2,000 bytes, or a
 * body that starts with `<` at all. Never parse such a body as holdings.
 */
export function isBlockPageResponse(body: string, contentType?: string): boolean {
  if (contentType?.toLowerCase().includes('text/html')) return true;
  const head = body.slice(0, 2000).toLowerCase();
  if (head.trimStart().startsWith('<')) return true;
  return BLOCK_PAGE_MARKERS.some((marker) => head.includes(marker));
}

/**
 * The result of a main-process holdings download (electron/etfHoldingsFetch.ts),
 * returned to the renderer over IPC. `error` is set when the download itself
 * could not be attempted (bad URL, network failure); `text` is empty then.
 */
export interface EtfHoldingsFetchResult {
  ok: boolean;
  status: number;
  contentType?: string;
  text: string;
  error?: string;
}

/** The one main-process operation the renderer may ask for: fetch a CSV. */
interface EtfHoldingsBridge {
  fetchEtfHoldingsCsv: (url: string) => Promise<EtfHoldingsFetchResult>;
}

/**
 * The holdings bridge when this build runs in the desktop app, else null.
 * Same shape as `getStdioBridge` in ../broker/stdioBridge.ts: the renderer
 * never gets a generic fetch -- only this one allowlisted operation, and
 * main validates the URL before fetching (see electron/etfHoldingsFetch.ts).
 */
function getEtfHoldingsBridge(): EtfHoldingsBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { byoeApi?: EtfHoldingsBridge }).byoeApi;
  if (!api || typeof api.fetchEtfHoldingsCsv !== 'function') return null;
  return api;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Minimal fetch shape, so tests can pass a fake without a real Response. */
/** Minimal fetch shape, so tests can pass a fake without a real Response. */
interface HoldingsFetchResponse {
  ok: boolean;
  status: number;
  /** Response content-type, when the fetch reports one (used to spot HTML). */
  contentType?: string;
  text: () => Promise<string>;
}

export type HoldingsFetchFn = (url: string) => Promise<HoldingsFetchResponse>;

/**
 * The fetch behind `lookupEtfHoldings`. In the desktop app the download
 * runs in the Electron main process (which can send a browser `User-Agent`
 * -- a renderer `fetch()` cannot, the header is forbidden there), via the
 * `byoe:fetch-etf-holdings` IPC channel. In the web / Vite preview there is
 * no main process, so the renderer fetches directly with only the `Accept`
 * header. Either way a block-page response is retried twice with backoff;
 * `lookupEtfHoldings` reports a surviving block page as a `blocked`
 * failure instead of parsing it.
 */
export const defaultFetch: HoldingsFetchFn = async (url) => {
  const bridge = getEtfHoldingsBridge();
  if (bridge) {
    const result = await bridge.fetchEtfHoldingsCsv(url);
    if (result.error) throw new Error(result.error);
    return {
      ok: result.ok,
      status: result.status,
      contentType: result.contentType,
      text: async () => result.text,
    };
  }
  let last: HoldingsFetchResponse | null = null;
  for (let attempt = 0; attempt <= ETF_HOLDINGS_MAX_RETRIES; attempt += 1) {
    const response = await fetch(url, { headers: { Accept: ETF_HOLDINGS_ACCEPT } });
    const contentType = response.headers.get('content-type') ?? undefined;
    const text = await response.text();
    last = { ok: response.ok, status: response.status, contentType, text: async () => text };
    if (!isBlockPageResponse(text, contentType) || attempt === ETF_HOLDINGS_MAX_RETRIES) {
      return last;
    }
    await sleep(ETF_HOLDINGS_RETRY_DELAY_MS[attempt] ?? 1000);
  }
  throw new Error('Holdings fetch produced no response');
};

function toCompactDate(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * Parse an issuer holdings CSV into a snapshot. Duplicate ticker rows in
 * one file are summed; zero-weight rows are dropped.
 */
function parseIssuerCsvSnapshot(
  etf: string,
  sourceLabel: string,
  sourceUrl: string,
  csvText: string,
  fetchedAt: string = new Date().toISOString(),
): EtfLookupOutcome {
  const parsed = parseEtfCsv(csvText);
  const bySymbol = new Map<string, number>();
  for (const holding of parsed) {
    if (holding.weight <= 0) continue;
    bySymbol.set(holding.symbol, (bySymbol.get(holding.symbol) ?? 0) + holding.weight);
  }
  const holdings: AssetWeight[] = [...bySymbol.entries()]
    .map(([symbol, weight]) => ({ symbol, weight }))
    .sort((a, b) => b.weight - a.weight);
  if (holdings.length === 0) {
    return {
      ok: false,
      failure: {
        etf,
        reason: 'empty-holdings',
        message: `The holdings file for ${etf} (${sourceLabel}) parsed but contained no holdings with a weight. The file format may have changed -- nothing was invented.`,
        sourceUrl,
      },
    };
  }
  return {
    ok: true,
    snapshot: {
      etf,
      sourceLabel,
      sourceUrl,
      asOfDate: extractAsOfDateFromCsv(csvText),
      fetchedAt,
      holdings,
    },
  };
}

/**
 * In-memory reuse for downloaded holdings CSVs. A file fetched for a
 * ticker is kept for ETF_CSV_CACHE_TTL_MS, so mirroring an ETF and then
 * building a recipe from it -- or listing the same ticker twice --
 * downloads the file once instead of once per lookup. The URL already
 * carries the as-of date, so a cached entry is always the same day's
 * file. Failures are never cached, so a retry after a network or HTTP
 * error fetches again. The per-recipe snapshot cache
 * (buildEtfRecipeSource) is the persistent record; this cache only
 * avoids repeat downloads within a session.
 */
export const ETF_CSV_CACHE_TTL_MS = 60 * 60 * 1000;

const etfCsvCache = new Map<string, { csvText: string; fetchedAt: string; fetchedAtMs: number }>();

/** Drop every cached holdings CSV (used by tests to isolate lookups). */
export function clearEtfCsvCache(): void {
  etfCsvCache.clear();
}

/**
 * Run the TickerInside MCP fallback for one ETF after the issuer lookup
 * failed. Returns the issuer outcome unchanged when no fallback is wired
 * in, and appends the fallback error to the issuer failure message when
 * the fallback also fails, so the UI can still offer the paste-CSV path.
 */
async function withTickerInsideFallback(
  outcome: EtfLookupOutcome,
  ticker: string,
  now: Date,
  tickerInsideHoldings: TickerInsideHoldingsFetcher | undefined,
): Promise<EtfLookupOutcome> {
  if (outcome.ok || !tickerInsideHoldings) return outcome;
  try {
    const snapshot = await tickerInsideHoldings(ticker, now);
    return { ok: true, snapshot };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'TickerInside lookup failed';
    return {
      ok: false,
      failure: {
        ...outcome.failure,
        message: `${outcome.failure.message} TickerInside fallback also failed: ${detail}`,
      },
    };
  }
}

/**
 * Look up one ETF's holdings, trying the issuer's published CSV file
 * first and falling back to the TickerInside MCP holdings feed when the
 * issuer fetch fails (or the ETF has no issuer file registered). The
 * result is always explicit: a snapshot, or a typed failure explaining
 * why no holdings are available. Nothing is invented on failure.
 */
export async function lookupEtfHoldings(
  etf: string,
  fetchFn: HoldingsFetchFn = defaultFetch,
  now: Date = new Date(),
  tickerInsideHoldings?: TickerInsideHoldingsFetcher,
): Promise<EtfLookupOutcome> {
  const ticker = etf.trim().toUpperCase();
  const issuerOutcome = await lookupIssuerHoldings(ticker, fetchFn, now);
  return withTickerInsideFallback(issuerOutcome, ticker, now, tickerInsideHoldings);
}

/**
 * Look up one ETF's holdings from its issuer's published CSV file. The
 * result is always explicit: a snapshot, or a typed failure explaining
 * why no holdings are available. Nothing is invented on failure.
 */
async function lookupIssuerHoldings(
  etf: string,
  fetchFn: HoldingsFetchFn = defaultFetch,
  now: Date = new Date(),
): Promise<EtfLookupOutcome> {
  const ticker = etf.trim().toUpperCase();
  const endpoint = getIssuerHoldingsEndpoint(ticker);
  if (!endpoint) {
    const supported = getSupportedEtfTickers();
    return {
      ok: false,
      failure: {
        etf: ticker,
        reason: 'unsupported-etf',
        message:
          `No keyless holdings file is registered for ${ticker} yet` +
          (supported.length > 0 ? ` (direct lookup works for: ${supported.join(', ')}).` : '.') +
          ' Download the holdings CSV from the issuer and paste it in below instead -- no holdings were invented.',
      },
    };
  }
  const sourceUrl = endpoint.buildUrl(toCompactDate(now));
  const cached = etfCsvCache.get(sourceUrl);
  if (cached && Date.now() - cached.fetchedAtMs < ETF_CSV_CACHE_TTL_MS) {
    return parseIssuerCsvSnapshot(ticker, endpoint.sourceLabel, sourceUrl, cached.csvText, cached.fetchedAt);
  }
  let response: HoldingsFetchResponse;
  try {
    response = await fetchFn(sourceUrl);
  } catch (error) {
    return {
      ok: false,
      failure: {
        etf: ticker,
        reason: 'network-error',
        message: `Could not fetch the holdings file for ${ticker} (${endpoint.sourceLabel}). Check the connection and that the issuer allows direct downloads, then try again. (${error instanceof Error ? error.message : 'fetch failed'})`,
        sourceUrl,
      },
    };
  }
  if (!response.ok) {
    const errorText = await response.text();
    if (isBlockPageResponse(errorText, response.contentType)) {
      return {
        ok: false,
        failure: {
          etf: ticker,
          reason: 'blocked',
          status: response.status,
          message: ETF_HOLDINGS_BLOCKED_MESSAGE,
          sourceUrl,
        },
      };
    }
    return {
      ok: false,
      failure: {
        etf: ticker,
        reason: 'http-error',
        status: response.status,
        message: `The issuer returned HTTP ${response.status} for the ${ticker} holdings file (${endpoint.sourceLabel}). The file may have moved -- nothing was invented.`,
        sourceUrl,
      },
    };
  }
  const text = await response.text();
  if (isBlockPageResponse(text, response.contentType)) {
    return {
      ok: false,
      failure: {
        etf: ticker,
        reason: 'blocked',
        status: response.status,
        message: ETF_HOLDINGS_BLOCKED_MESSAGE,
        sourceUrl,
      },
    };
  }
  const fetchedAt = now.toISOString();
  etfCsvCache.set(sourceUrl, { csvText: text, fetchedAt, fetchedAtMs: Date.now() });
  return parseIssuerCsvSnapshot(ticker, endpoint.sourceLabel, sourceUrl, text, fetchedAt);
}

export interface EtfLookupListResult {
  snapshots: EtfHoldingsSnapshot[];
  failures: EtfLookupFailure[];
}

/** Look up several ETFs, one at a time, collecting successes and failures. */
export async function lookupEtfHoldingsList(
  tickers: string[],
  fetchFn: HoldingsFetchFn = defaultFetch,
  now: Date = new Date(),
  tickerInsideHoldings?: TickerInsideHoldingsFetcher,
): Promise<EtfLookupListResult> {
  const snapshots: EtfHoldingsSnapshot[] = [];
  const failures: EtfLookupFailure[] = [];
  for (const ticker of tickers) {
    const outcome = await lookupEtfHoldings(ticker, fetchFn, now, tickerInsideHoldings);
    if (outcome.ok) snapshots.push(outcome.snapshot);
    else failures.push(outcome.failure);
  }
  return { snapshots, failures };
}

// ---------------------------------------------------------------------------
// Paste-CSV fallback (any ETF, straight from the issuer's download)
// ---------------------------------------------------------------------------

/** Structured outcome of parsing an issuer holdings CSV: the lookup outcome plus the per-row import result. */
export interface IssuerCsvSnapshotDetailed {
  outcome: EtfLookupOutcome;
  importResult: CsvImportResult<ParsedEtfHolding>;
}

/**
 * Parse an issuer holdings CSV like `parseIssuerCsvSnapshot`, but also
 * report the rows that were skipped: invalid tickers, unparseable weights
 * and zero-weight rows (which the snapshot drops). Duplicate ticker rows
 * are still summed and the holdings are still sorted by weight.
 */
export function parseIssuerCsvSnapshotDetailed(
  etf: string,
  sourceLabel: string,
  sourceUrl: string,
  csvText: string,
  fetchedAt: string = new Date().toISOString(),
): IssuerCsvSnapshotDetailed {
  const detailed = parseEtfCsvDetailed(csvText);
  if (detailed.prevalidationIssues.length > 0) {
    return {
      outcome: {
        ok: false,
        failure: {
          etf,
          reason: 'parse-error',
          message: formatCsvPrevalidationIssues(detailed.prevalidationIssues),
          sourceUrl,
        },
      },
      importResult: detailed,
    };
  }
  const bySymbol = new Map<string, number>();
  for (const holding of detailed.items) {
    if (holding.weight <= 0) continue;
    bySymbol.set(holding.symbol, (bySymbol.get(holding.symbol) ?? 0) + holding.weight);
  }
  const holdings: AssetWeight[] = [...bySymbol.entries()]
    .map(([symbol, weight]) => ({ symbol, weight }))
    .sort((a, b) => b.weight - a.weight);
  // Zero-weight rows were parsed but dropped from the snapshot: report them.
  const zeroWeightSkipped: CsvRowIssue[] = detailed.rows
    .filter((row) => row.weight <= 0)
    .map((row) => ({
      line: row.line,
      column: 'weight',
      rawValue: row.weightRaw,
      message: `"${row.ticker}" has a weight of ${row.weightRaw === '' ? '0' : row.weightRaw}, so it was left out of the holdings.`,
    }));
  const importResult: CsvImportResult<ParsedEtfHolding> = {
    ...detailed,
    rowsImported: holdings.length,
    rowsSkipped: detailed.rowsSkipped + zeroWeightSkipped.length,
    skipped: [...detailed.skipped, ...zeroWeightSkipped],
  };
  if (holdings.length === 0) {
    return {
      outcome: {
        ok: false,
        failure: {
          etf,
          reason: 'empty-holdings',
          message: `The holdings file for ${etf} (${sourceLabel}) parsed but contained no holdings with a weight. The file format may have changed -- nothing was imported.`,
          sourceUrl,
        },
      },
      importResult,
    };
  }
  return {
    outcome: {
      ok: true,
      snapshot: {
        etf,
        sourceLabel,
        sourceUrl,
        asOfDate: extractAsOfDateFromCsv(csvText),
        fetchedAt,
        holdings,
      },
      importResult,
    },
    importResult,
  };
}

/**
 * Build a snapshot from holdings CSV text the user pasted (downloaded from
 * the ETF issuer's site). Same parsing and failure behavior as a fetched
 * file; the as-of date is the one the user states, falling back to any
 * date the CSV header states.
 */
export function parsePastedIssuerCsv(
  etf: string,
  csvText: string,
  asOfDate: string | null,
  fetchedAt: string = new Date().toISOString(),
): EtfLookupOutcome {
  const ticker = etf.trim().toUpperCase();
  if (!TICKER_PATTERN.test(ticker)) {
    return {
      ok: false,
      failure: {
        etf: ticker || etf,
        reason: 'parse-error',
        message: 'Enter a valid ETF ticker for the pasted CSV (for example VOO).',
      },
    };
  }
  if (asOfDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
    return {
      ok: false,
      failure: {
        etf: ticker,
        reason: 'parse-error',
        message: 'The as-of date must be a YYYY-MM-DD date, or left blank.',
      },
    };
  }
  const detailed = parseIssuerCsvSnapshotDetailed(ticker, 'Pasted issuer holdings CSV', '', csvText, fetchedAt);
  if (!detailed.outcome.ok) return { ...detailed.outcome, importResult: detailed.importResult };
  return {
    ok: true,
    snapshot: { ...detailed.outcome.snapshot, asOfDate: asOfDate ?? detailed.outcome.snapshot.asOfDate },
    importResult: detailed.importResult,
  };
}

// ---------------------------------------------------------------------------
// Snapshot cache for the saved recipe
// ---------------------------------------------------------------------------

/**
 * Build the `EtfRecipeSource` cached on a saved ETF-based recipe: which
 * ETFs it came from, the trim settings used, and the full fetched
 * snapshots (holdings + source + as-of date each), so the recipe's
 * provenance survives offline and the merge can be re-run or audited.
 */
export function buildEtfRecipeSource(
  snapshots: EtfHoldingsSnapshot[],
  merge: EtfMergeResult,
  options: EtfMergeOptions = {},
): EtfRecipeSource {
  return {
    etfs: merge.etfs,
    fetchedAt: snapshots.map((s) => s.fetchedAt).sort().at(-1) ?? new Date().toISOString(),
    minWeightPercent: options.minWeightPercent ?? DEFAULT_MIN_WEIGHT_PERCENT,
    topN: options.topN === undefined ? DEFAULT_TOP_N : options.topN,
    trimmedCount: merge.trimmed.length,
    sources: merge.sources,
    snapshots,
  };
}
