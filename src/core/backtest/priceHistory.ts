/**
 * Real historical daily prices for backtests.
 *
 * Primary source: Yahoo Finance chart API (query1.finance.yahoo.com,
 * /v8/finance/chart/<SYMBOL>). It is free, needs no API key, no crumb or
 * cookie, and no sign-in, and it returns dividend- and split-adjusted closes
 * (`adjclose`) when `events=div,split` is requested. Verified in this
 * browser on 2026-11-27 for SPY: a 5-year daily request returned prices
 * from 2021-11-29 with an `adjclose` series and dividend events.
 *
 * Fallback source: Stooq daily CSV (stooq.com/q/d/l/?s=<SYMBOL>.us&i=d).
 * Stooq closes are adjusted for splits but NOT for cash dividends, so
 * backtests built from Stooq prices understate total return for
 * dividend-paying symbols. Stooq timed out from this browser on
 * 2026-11-27 (twice), and a non-browser fetch from a GitHub Codespace
 * the same day got HTTP 200 with a JavaScript browser-verification page
 * instead of CSV, so Stooq does not reliably return prices to fetch()
 * at all. It stays a best-effort fallback only, never the first choice.
 *
 * Yahoo also rate-limits by IP: the same Codespace got HTTP 429
 * ("Too Many Requests") from the chart endpoint the same day, while
 * this browser got a full 5-year series. A failed fetch is normal:
 * the caller falls back per ticker to labelled sample data.
 *
 * The app itself is local-first: fetched prices are cached in localStorage
 * (key `uptier.priceHistory.v1.<SYMBOL>`) for 24 hours, with the source,
 * the as-of date (last trading day in the series) and the fetch time
 * stored alongside the prices. A cached series is reused when it covers
 * the requested date range; when a cached Yahoo series only covers part
 * of the range, only the missing prefix/suffix is fetched and merged in
 * (Stooq has no range parameters, so a Stooq entry is re-fetched whole).
 * The cache is capped at MAX_CACHE_ENTRIES entries and MAX_CACHE_BYTES
 * bytes, evicting the oldest entries first, and expired entries are
 * deleted when they are read.
 *
 * If every source fails, `fetchDailyPrices` throws a `PriceFetchError`.
 * Nothing is invented: no synthetic prices are mixed into a real run.
 * The caller decides the fallback (see `samplePrices.ts`, labelled
 * "Sample data").
 *
 * Caveats, also shown in the UI and README: adjusted closes reflect
 * splits and (Yahoo only) dividends, not fees, taxes or slippage; a
 * ticker only has history while it exists, so delisted tickers are
 * missing from the source (survivorship bias); and past performance is
 * not a guarantee of future results.
 */

import type { PricePoint, PriceProvider } from './backtester.js';
import { MapPriceProvider } from './backtester.js';

export type PriceSource = 'yahoo' | 'stooq' | 'cache' | 'sample';

export interface PriceHistory {
  symbol: string;
  points: PricePoint[];
  /** Where the prices originally came from ('yahoo' or 'stooq'). */
  source: 'yahoo' | 'stooq';
  /** True when the Yahoo series is used: closes are split- and dividend-adjusted. */
  adjusted: boolean;
  /** Last trading day in the series (YYYY-MM-DD). */
  asOf: string;
  /** When this series was fetched (ISO timestamp). */
  fetchedAt: string;
  /** True when this series came from the local cache instead of the network. */
  fromCache: boolean;
}

export interface PriceFetchFailure {
  symbol: string;
  message: string;
}

export class PriceFetchError extends Error {
  constructor(
    public readonly symbol: string,
    message: string,
  ) {
    super(message);
    this.name = 'PriceFetchError';
  }
}

const PRICE_HISTORY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PRICE_HISTORY_CACHE_PREFIX = 'uptier.priceHistory.v1.';
/** Maximum price-history cache entries kept in localStorage. */
export const MAX_CACHE_ENTRIES = 200;
/** Maximum total bytes of cached price history kept in localStorage. */
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
/** Maximum simultaneous price-history downloads in fetchPriceHistories. */
export const PRICE_HISTORY_MAX_CONCURRENT_FETCHES = 5;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  /** All stored keys, when the backing store can enumerate them. Used to
   * enforce the cache caps; stores without it simply skip eviction. */
  keys?(): string[];
}

/** The browser's localStorage when available, otherwise null (e.g. tests, SSR). */
function browserStorage(): StorageLike | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      const storage = globalThis.localStorage;
      return {
        getItem: (key: string) => storage.getItem(key),
        setItem: (key: string, value: string) => storage.setItem(key, value),
        removeItem: (key: string) => storage.removeItem(key),
        keys: () => {
          const keys: string[] = [];
          for (let i = 0; i < storage.length; i += 1) {
            const key = storage.key(i);
            if (key !== null && key.startsWith(PRICE_HISTORY_CACHE_PREFIX)) keys.push(key);
          }
          return keys;
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function cacheKey(symbol: string): string {
  return `${PRICE_HISTORY_CACHE_PREFIX}${symbol.toUpperCase()}`;
}

export function sourceLabel(source: PriceSource): string {
  if (source === 'yahoo') return 'Yahoo Finance (adjusted closes)';
  if (source === 'stooq') return 'Stooq (split-adjusted closes; dividends not reflected)';
  if (source === 'cache') return 'Local cache';
  return 'Sample data';
}

function toDateString(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

function dateToUnix(date: string, daysAfter = 0): number {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day + daysAfter) / 1000;
}

function sortPoints(points: PricePoint[]): PricePoint[] {
  const byDate = new Map<string, number>();
  for (const point of points) byDate.set(point.date, point.close);
  return [...byDate.entries()]
    .map(([date, close]) => ({ date, close }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Parse a Yahoo Finance v8 chart response. Prefers `adjclose` (split- and
 * dividend-adjusted) and falls back to the raw `close` when no adjusted
 * series is present. Returns the points sorted by date, or an empty array
 * when the payload has no usable prices.
 */
export function parseYahooChart(data: unknown): PricePoint[] {
  if (typeof data !== 'object' || data === null) return [];
  const chart = (data as { chart?: unknown }).chart;
  if (typeof chart !== 'object' || chart === null) return [];
  const result = (chart as { result?: unknown }).result;
  if (!Array.isArray(result) || result.length === 0) return [];
  const first = result[0] as {
    timestamp?: unknown;
    indicators?: { quote?: unknown; adjclose?: unknown };
  };
  if (!Array.isArray(first.timestamp)) return [];
  const quotes = first.indicators?.quote;
  if (!Array.isArray(quotes) || quotes.length === 0) return [];
  const quote = quotes[0] as { close?: unknown };
  if (!Array.isArray(quote.close)) return [];
  const adjcloses = first.indicators?.adjclose;
  const adjclose =
    Array.isArray(adjcloses) && adjcloses.length > 0
      ? (adjcloses[0] as { adjclose?: unknown }).adjclose
      : undefined;
  const points: PricePoint[] = [];
  for (let i = 0; i < first.timestamp.length; i += 1) {
    const timestamp = first.timestamp[i];
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) continue;
    const adjusted = Array.isArray(adjclose) ? adjclose[i] : undefined;
    const raw = quote.close[i];
    const close = typeof adjusted === 'number' ? adjusted : raw;
    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) continue;
    points.push({ date: toDateString(timestamp), close });
  }
  return sortPoints(points);
}

/**
 * Parse a Stooq daily CSV (`Date,Open,High,Low,Close,Volume`). Stooq
 * closes are split-adjusted only; cash dividends are not reflected.
 */
export function parseStooqCsv(text: string): PricePoint[] {
  const points: PricePoint[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.toLowerCase().startsWith('date,')) continue;
    const [date, , , , close] = line.split(',');
    if (!date || close === undefined) continue;
    const parsed = Number(close);
    if (!Number.isFinite(parsed) || parsed <= 0) continue;
    points.push({ date: date.trim(), close: parsed });
  }
  return sortPoints(points);
}

export function yahooChartUrl(symbol: string, start: string, end: string): string {
  const params = new URLSearchParams({
    period1: String(dateToUnix(start)),
    period2: String(dateToUnix(end, 1)),
    interval: '1d',
    events: 'div,split',
  });
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.toUpperCase())}?${params.toString()}`;
}

export function stooqCsvUrl(symbol: string): string {
  return `https://stooq.com/q/d/l/?s=${encodeURIComponent(symbol.toLowerCase())}.us&i=d`;
}

function readCachedHistory(symbol: string, storage: StorageLike | null): PriceHistory | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(cacheKey(symbol));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PriceHistory>;
    if (!parsed || !Array.isArray(parsed.points) || parsed.points.length === 0) return null;
    if (Date.now() - new Date(parsed.fetchedAt ?? '').getTime() > PRICE_HISTORY_CACHE_TTL_MS) {
      // Expired entries are deleted so the cache does not accumulate stale
      // histories that are never reused.
      try {
        storage.removeItem?.(cacheKey(symbol));
      } catch {
        // A cache that cannot be pruned must never break a backtest.
      }
      return null;
    }
    return {
      symbol: symbol.toUpperCase(),
      points: sortPoints(parsed.points as PricePoint[]),
      source: parsed.source === 'stooq' ? 'stooq' : 'yahoo',
      adjusted: parsed.source !== 'stooq',
      asOf: parsed.asOf ?? '',
      fetchedAt: parsed.fetchedAt ?? '',
      fromCache: true,
    };
  } catch {
    return null;
  }
}

/** A cache entry's fetched-at time; unparseable entries sort as oldest. */
function cachedEntryFetchedAt(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as { fetchedAt?: unknown };
    const time = typeof parsed.fetchedAt === 'string' ? new Date(parsed.fetchedAt).getTime() : NaN;
    return Number.isFinite(time) ? time : 0;
  } catch {
    return 0;
  }
}

/** The stored cache entries, oldest first. Empty when the store cannot enumerate keys. */
function listCacheEntries(storage: StorageLike): { key: string; bytes: number; fetchedAt: number }[] {
  if (typeof storage.keys !== 'function') return [];
  let keys: string[];
  try {
    keys = storage.keys();
  } catch {
    return [];
  }
  const entries: { key: string; bytes: number; fetchedAt: number }[] = [];
  for (const key of keys) {
    let raw: string | null = null;
    try {
      raw = storage.getItem(key);
    } catch {
      continue;
    }
    if (raw === null) continue;
    entries.push({ key, bytes: key.length + raw.length, fetchedAt: cachedEntryFetchedAt(raw) });
  }
  entries.sort((a, b) => a.fetchedAt - b.fetchedAt);
  return entries;
}

/** Evict the oldest cache entries until the caps fit the new entry. */
function prunePriceCache(storage: StorageLike, newEntryBytes: number): void {
  const entries = listCacheEntries(storage);
  if (entries.length === 0) return;
  let totalBytes = newEntryBytes;
  for (const entry of entries) totalBytes += entry.bytes;
  let index = 0;
  while (
    (entries.length - index >= MAX_CACHE_ENTRIES || totalBytes >= MAX_CACHE_BYTES) &&
    index < entries.length
  ) {
    const victim = entries[index];
    index += 1;
    totalBytes -= victim.bytes;
    try {
      storage.removeItem?.(victim.key);
    } catch {
      // A cache that cannot be pruned must never break a backtest.
    }
  }
}

/** Remove the single oldest cache entry, when the store can enumerate keys. */
function evictOldestCacheEntry(storage: StorageLike): void {
  const entries = listCacheEntries(storage);
  if (entries.length === 0) return;
  try {
    storage.removeItem?.(entries[0].key);
  } catch {
    // A cache that cannot be pruned must never break a backtest.
  }
}

function writeCachedHistory(history: PriceHistory, storage: StorageLike | null): void {
  if (!storage) return;
  const serialized = JSON.stringify({ ...history, fromCache: false });
  try {
    prunePriceCache(storage, cacheKey(history.symbol).length + serialized.length);
    storage.setItem(cacheKey(history.symbol), serialized);
  } catch (error) {
    // A full cache must never break a backtest: evict the oldest entry and
    // retry once, then warn instead of failing silently.
    try {
      evictOldestCacheEntry(storage);
      storage.setItem(cacheKey(history.symbol), serialized);
    } catch {
      console.warn(`[byoe] Could not cache price history for ${history.symbol}:`, error);
    }
  }
}

export interface FetchDailyPricesOptions {
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
  /** "Now" for cache freshness checks; defaults to the real clock. */
  now?: Date;
  /** Aborts the in-flight network requests (Yahoo and Stooq). */
  signal?: AbortSignal;
}

/** In-flight fetches on the default options, keyed by `SYMBOL|start|end`. */
const inFlightFetches = new Map<string, Promise<PriceHistory>>();

/**
 * Fetch daily adjusted closes for one symbol between `start` and `end`
 * (inclusive, YYYY-MM-DD), trying Yahoo first and Stooq second, and
 * caching the result locally. A cached Yahoo series that only covers
 * part of the range is extended with just the missing prefix/suffix.
 * Throws `PriceFetchError` when no source returns usable prices. Pass
 * `signal` to abort the in-flight requests; identical in-flight fetches
 * on the default options share one network request.
 */
export async function fetchDailyPrices(
  symbolInput: string,
  start: string,
  end: string,
  options: FetchDailyPricesOptions = {},
): Promise<PriceHistory> {
  const symbol = symbolInput.trim().toUpperCase();
  if (!symbol) throw new PriceFetchError(symbolInput, 'A ticker symbol is required to fetch prices.');
  // De-duplicate in-flight fetches for the default (production) options so
  // two callers asking for the same history share one network request.
  // Custom fetch/storage/now/signal options are never shared: test doubles
  // and per-run abort signals must not collide.
  const dedupable =
    options.fetchImpl === undefined &&
    options.storage === undefined &&
    options.now === undefined &&
    options.signal === undefined;
  if (!dedupable) return fetchDailyPricesUncached(symbol, start, end, options);
  const key = `${symbol}|${start}|${end}`;
  const existing = inFlightFetches.get(key);
  if (existing) return existing;
  const promise = fetchDailyPricesUncached(symbol, start, end, options);
  inFlightFetches.set(key, promise);
  try {
    return await promise;
  } finally {
    if (inFlightFetches.get(key) === promise) inFlightFetches.delete(key);
  }
}

/** Fetch one Yahoo chart window and return its adjusted closes. */
async function fetchYahooPoints(
  symbol: string,
  start: string,
  end: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<PricePoint[]> {
  const init: { headers: Record<string, string>; signal?: AbortSignal } = {
    headers: { Accept: 'application/json' },
  };
  if (signal) init.signal = signal;
  const response = await fetchImpl(yahooChartUrl(symbol, start, end), init);
  if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}`);
  const points = parseYahooChart(await response.json());
  if (points.length === 0) throw new Error('Yahoo Finance returned no usable prices');
  return points;
}

async function fetchDailyPricesUncached(
  symbol: string,
  start: string,
  end: string,
  options: FetchDailyPricesOptions,
): Promise<PriceHistory> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? new Date();
  const signal = options.signal;
  const cached = readCachedHistory(symbol, storage);
  if (
    cached &&
    cached.points[0].date <= start &&
    cached.points[cached.points.length - 1].date >= end
  ) {
    return cached;
  }
  // A cached Yahoo series that only covers part of the range can be
  // extended instead of re-downloaded: Yahoo takes a period window, so
  // fetch just the missing prefix and/or suffix and merge. A Stooq entry
  // cannot be extended this way (its CSV has no range parameters), so it
  // falls through to a full re-fetch below. Any failure here also falls
  // through to the full fetch, so a partial cache can never make a fetch
  // fail that would otherwise have succeeded.
  if (cached && cached.source === 'yahoo') {
    const firstDate = cached.points[0].date;
    const lastDate = cached.points[cached.points.length - 1].date;
    const needsPrefix = firstDate > start;
    const needsSuffix = lastDate < end;
    if (needsPrefix || needsSuffix) {
      try {
        const extra: PricePoint[] = [];
        if (needsPrefix) {
          extra.push(...(await fetchYahooPoints(symbol, start, firstDate, fetchImpl, signal)));
        }
        if (needsSuffix) {
          extra.push(...(await fetchYahooPoints(symbol, lastDate, end, fetchImpl, signal)));
        }
        const merged = sortPoints([...cached.points, ...extra]);
        if (merged.length > 0 && merged[0].date <= start && merged[merged.length - 1].date >= end) {
          const history: PriceHistory = {
            symbol,
            points: merged,
            source: 'yahoo',
            adjusted: true,
            asOf: merged[merged.length - 1].date,
            fetchedAt: now.toISOString(),
            fromCache: false,
          };
          writeCachedHistory(history, storage);
          return history;
        }
        // The partial fetch did not cover the range (e.g. the symbol did
        // not exist that early); fall through to a full fetch below.
      } catch {
        // A failed partial fill falls through to the full-range fetch.
      }
    }
  }
  let yahooError = 'not attempted';
  try {
    const points = await fetchYahooPoints(symbol, start, end, fetchImpl, signal);
    const history: PriceHistory = {
      symbol,
      points,
      source: 'yahoo',
      adjusted: true,
      asOf: points[points.length - 1].date,
      fetchedAt: now.toISOString(),
      fromCache: false,
    };
    writeCachedHistory(history, storage);
    return history;
  } catch (error) {
    yahooError = error instanceof Error ? error.message : String(error);
  }
  let stooqError = 'not attempted';
  try {
    const response = signal
      ? await fetchImpl(stooqCsvUrl(symbol), { signal })
      : await fetchImpl(stooqCsvUrl(symbol));
    if (!response.ok) throw new Error(`Stooq returned HTTP ${response.status}`);
    const all = parseStooqCsv(await response.text());
    const points = all.filter((point) => point.date >= start && point.date <= end);
    if (points.length === 0) throw new Error('Stooq returned no usable prices');
    const history: PriceHistory = {
      symbol,
      points,
      source: 'stooq',
      adjusted: false,
      asOf: points[points.length - 1].date,
      fetchedAt: now.toISOString(),
      fromCache: false,
    };
    writeCachedHistory(history, storage);
    return history;
  } catch (error) {
    stooqError = error instanceof Error ? error.message : String(error);
  }
  throw new PriceFetchError(
    symbol,
    `Could not fetch prices for ${symbol} from Yahoo Finance (${yahooError}) or Stooq (${stooqError}). ` +
      'No prices were invented. Check the connection and try again, or run the backtest on sample data.',
  );
}

/**
 * Fetch histories for several symbols. A failure for one symbol never
 * blocks the others: failures come back as `{ symbol, message }` entries.
 * Downloads run at most PRICE_HISTORY_MAX_CONCURRENT_FETCHES at a time.
 */
export async function fetchPriceHistories(
  symbols: string[],
  start: string,
  end: string,
  options: FetchDailyPricesOptions = {},
): Promise<Map<string, PriceHistory | PriceFetchFailure>> {
  const results = new Map<string, PriceHistory | PriceFetchFailure>();
  // Cap simultaneous downloads so a 50-holding recipe does not fire 50
  // Yahoo requests at once (and get rate-limited).
  const queue = [...symbols];
  const workerCount = Math.min(PRICE_HISTORY_MAX_CONCURRENT_FETCHES, queue.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (queue.length > 0) {
      const symbolInput = queue.shift();
      if (symbolInput === undefined) return;
      const symbol = symbolInput.trim().toUpperCase();
      try {
        results.set(symbol, await fetchDailyPrices(symbol, start, end, options));
      } catch (error) {
        results.set(symbol, {
          symbol,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/** Build a `PriceProvider` from fetched histories (for `runBacktest`). */
export function historyToProvider(histories: Iterable<PriceHistory>): PriceProvider {
  const prices = new Map<string, PricePoint[]>();
  for (const history of histories) prices.set(history.symbol.toUpperCase(), history.points);
  return new MapPriceProvider(prices);
}

/**
 * A `PriceProvider` that fetches (and caches) real prices on demand.
 * `getPrices` throws `PriceFetchError` when no source returns prices,
 * so a caller can fall back per symbol instead of silently using
 * empty data.
 */
export function createCachedPriceProvider(options: FetchDailyPricesOptions = {}): PriceProvider {
  return {
    async getPrices(symbol: string, start: string, end: string): Promise<PricePoint[]> {
      const history = await fetchDailyPrices(symbol, start, end, options);
      return history.points;
    },
  };
}
