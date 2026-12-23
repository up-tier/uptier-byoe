/**
 * TickerInside MCP holdings feed (https://tickerinside.com/mcp).
 *
 * Read-only ETF-holdings data source used as the fallback for Copy ETFs
 * when the issuer's own holdings CSV cannot be fetched. Streamable HTTP,
 * no key, no auth. The holdings tool was discovered live with tools/list:
 * `get_etf_holdings` takes `{ ticker, holdings }`, where `holdings` is how
 * many of the largest holdings to return (0-500, default 25). Each result
 * carries its source and as-of date. Funds whose issuers publish a daily
 * file are fresh; the rest come from SEC Form N-PORT filings and can be
 * months old. The source label always names the layer, so N-PORT
 * holdings are never presented as daily issuer data.
 */
import { getMcpAdapter } from '../broker/mcpAdapterInstances.js';
import { createTickerInsideRegistration } from '../broker/mcpRegistry.js';
import type { AssetWeight, EtfHoldingsSnapshot } from '../types/recipe.js';

/** TickerInside's hosted MCP endpoint (Streamable HTTP, no auth). */
const TICKERINSIDE_MCP_URL = 'https://tickerinside.com/mcp';

/** The holdings tool, as named by the server's own tools/list. */
const TICKERINSIDE_HOLDINGS_TOOL = 'get_etf_holdings';

/** Ask for the full holdings list; the server defaults to 25. */
export const TICKERINSIDE_HOLDINGS_LIMIT = 500;

/** Holdings are cached per ETF for one hour, like the issuer CSV cache. */
const TICKERINSIDE_HOLDINGS_CACHE_TTL_MS = 60 * 60 * 1000;

const TICKERINSIDE_FUND_PAGE_URL = 'https://tickerinside.com/etf/';

/** Minimal shape of an MCP client that can call the holdings tool. */
export interface TickerInsideMcpClient {
  connect(): Promise<boolean>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  getLastError(): string | null;
  getTools(): string[];
  callToolByName(name: string, args?: Record<string, unknown>): Promise<unknown>;
}

/**
 * The shared TickerInside client. TickerInside is a built-in data
 * source, not a broker: it is not seeded in the broker list, needs no
 * sign-in or setup, and the app connects it automatically at startup
 * (see ui/store/tickerInsideRuntime.ts). The adapter instance is the
 * cached one for the TickerInside server id, so the startup connection
 * and every holdings lookup share one session.
 */
export function getTickerInsideClient(): TickerInsideMcpClient {
  return getMcpAdapter(createTickerInsideRegistration());
}

/** Fetch one ETF's holdings snapshot, optionally at a given time. */
export type TickerInsideHoldingsFetcher = (
  etf: string,
  now?: Date,
) => Promise<EtfHoldingsSnapshot>;

interface TickerInsideHoldingRow {
  ticker?: unknown;
  weight_pct?: unknown;
}

interface TickerInsideHoldingsResult {
  holdings_as_of?: unknown;
  holdings_source?: unknown;
  holdings?: unknown;
  page_url?: unknown;
}

/**
 * Pick the holdings tool from the names the server reports. Prefers the
 * documented `get_etf_holdings`; falls back to any tool whose name
 * mentions holdings, so a server rename does not silently break the
 * fallback. Throws, listing the discovered names, when there is none.
 */
export function pickTickerInsideHoldingsTool(toolNames: readonly string[]): string {
  const byExactName = toolNames.find(
    (name) => name.toLowerCase() === TICKERINSIDE_HOLDINGS_TOOL,
  );
  if (byExactName) return byExactName;
  const byHoldingName = toolNames.find((name) => /holding/i.test(name));
  if (byHoldingName) return byHoldingName;
  throw new Error(
    `TickerInside MCP server has no holdings tool (tools: ${toolNames.length > 0 ? toolNames.join(', ') : 'none'}).`,
  );
}

/**
 * Map a `get_etf_holdings` result into the recipe holdings shape. The MCP
 * payload has no holding names, so `name` is left unset. The source label
 * names the data layer (issuer file vs SEC Form N-PORT) and the as-of date
 * is the one the result carries.
 */
export function mapTickerInsideHoldingsResult(
  result: unknown,
  etf: string,
  now: Date = new Date(),
): EtfHoldingsSnapshot {
  const ticker = etf.trim().toUpperCase();
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    throw new Error(`TickerInside returned an unexpected holdings result for ${ticker}.`);
  }
  const payload = result as TickerInsideHoldingsResult;
  if (typeof payload.holdings_as_of !== 'string' || payload.holdings_as_of.trim() === '') {
    throw new Error(`TickerInside returned no holdings date for ${ticker}.`);
  }
  if (!Array.isArray(payload.holdings)) {
    throw new Error(`TickerInside returned no holdings list for ${ticker}.`);
  }
  const bySymbol = new Map<string, number>();
  for (const row of payload.holdings as TickerInsideHoldingRow[]) {
    if (typeof row !== 'object' || row === null) continue;
    if (typeof row.ticker !== 'string' || row.ticker.trim() === '') continue;
    if (typeof row.weight_pct !== 'number' || !Number.isFinite(row.weight_pct)) continue;
    if (row.weight_pct <= 0) continue;
    const symbol = row.ticker.trim().toUpperCase();
    bySymbol.set(symbol, (bySymbol.get(symbol) ?? 0) + row.weight_pct);
  }
  const holdings: AssetWeight[] = [...bySymbol.entries()]
    .map(([symbol, weight]) => ({ symbol, weight }))
    .sort((a, b) => b.weight - a.weight);
  if (holdings.length === 0) {
    throw new Error(`TickerInside returned no holdings with a weight for ${ticker}.`);
  }
  const source =
    typeof payload.holdings_source === 'string' && payload.holdings_source.trim() !== ''
      ? payload.holdings_source.trim()
      : null;
  return {
    etf: ticker,
    sourceLabel: source ? `TickerInside (${source})` : 'TickerInside',
    sourceUrl:
      typeof payload.page_url === 'string' && payload.page_url.trim() !== ''
        ? payload.page_url.trim()
        : `${TICKERINSIDE_FUND_PAGE_URL}${ticker.toLowerCase()}`,
    asOfDate: payload.holdings_as_of,
    fetchedAt: now.toISOString(),
    holdings,
  };
}

interface CachedHoldings {
  snapshot: EtfHoldingsSnapshot;
  fetchedAtMs: number;
}

const tickerInsideHoldingsCache = new Map<string, CachedHoldings>();

/** Clear the TickerInside holdings cache (tests, and fresh lookups). */
export function clearTickerInsideHoldingsCache(): void {
  tickerInsideHoldingsCache.clear();
}

/**
 * Fetch one ETF's holdings from TickerInside over MCP: connect (unless
 * the startup connection is already up), discover the holdings tool,
 * call it for the full 500 holdings, and map the result. Results are
 * cached per ETF for one hour.
 *
 * A session the server has since dropped still looks connected
 * locally, so a failed call on an already-connected client gets one
 * fresh reconnect and retry — the lookup is read-only, so retrying is
 * safe.
 */
export async function fetchTickerInsideHoldings(
  etf: string,
  now: Date = new Date(),
  client: TickerInsideMcpClient = getTickerInsideClient(),
): Promise<EtfHoldingsSnapshot> {
  const ticker = etf.trim().toUpperCase();
  const cached = tickerInsideHoldingsCache.get(ticker);
  if (cached && Date.now() - cached.fetchedAtMs < TICKERINSIDE_HOLDINGS_CACHE_TTL_MS) {
    return cached.snapshot;
  }
  const wasConnected = client.isConnected();
  try {
    return await fetchHoldingsOnce(client, ticker, now);
  } catch (error) {
    if (!wasConnected) throw error;
    await client.disconnect();
    return fetchHoldingsOnce(client, ticker, now);
  }
}

async function fetchHoldingsOnce(
  client: TickerInsideMcpClient,
  ticker: string,
  now: Date,
): Promise<EtfHoldingsSnapshot> {
  if (!client.isConnected()) {
    const connected = await client.connect();
    if (!connected) {
      throw new Error(`Could not connect to TickerInside (${TICKERINSIDE_MCP_URL}).`);
    }
  }
  const tool = pickTickerInsideHoldingsTool(client.getTools());
  const result = await client.callToolByName(tool, {
    ticker,
    holdings: TICKERINSIDE_HOLDINGS_LIMIT,
  });
  const snapshot = mapTickerInsideHoldingsResult(result, ticker, now);
  tickerInsideHoldingsCache.set(ticker, { snapshot, fetchedAtMs: Date.now() });
  return snapshot;
}
