/**
 * Prices for unheld recipe targets, fetched across every connected MCP
 * server that exposes a quote tool.
 *
 * The active broker is tried first. When it returns no usable price for a
 * target, the other connected MCP servers are tried in turn — other brokers
 * first, then read-only data sources (for example TickerInside, which only
 * exposes get_etf_holdings and therefore never supplies a price). The first
 * price that comes back wins, and the server that supplied it is recorded
 * per symbol. No price is ever invented: a target no connected MCP can
 * price stays unpriced, with its skip reason, and the caller surfaces a
 * clear error instead of failing silently.
 */
import { getMcpAdapter } from './mcpAdapterInstances.js';
import type { BrokerConnectionConfig, Quote } from '../types/broker.js';

export interface TargetQuoteResult {
  /** Prices by symbol, including previously fetched prices that stay. */
  prices: Record<string, number>;
  /** Server name that supplied each price, by symbol. */
  sources: Record<string, string>;
  /** Targets still without a price after every connected MCP was tried. */
  failed: string[];
  /** Connected servers actually asked for a price, in try order. */
  attempted: string[];
  /** Connected servers considered at all, whether or not they expose a quote tool. */
  connected: string[];
  /** True when at least one connected server exposes a quote tool. */
  anyQuoteTool: boolean;
}

function priceFromQuote(quote: Quote | null): number | null {
  if (!quote) return null;
  if (quote.last !== null && quote.last > 0) return quote.last;
  if (quote.bid !== null && quote.ask !== null && quote.bid > 0 && quote.ask > 0) {
    return (quote.bid + quote.ask) / 2;
  }
  return null;
}

function safeGetAdapter(server: BrokerConnectionConfig) {
  try {
    return getMcpAdapter(server);
  } catch {
    return null;
  }
}

/**
 * Order the servers to try for quotes: the active broker first, then the
 * other brokers, then read-only data sources. Servers that are not MCP
 * servers (for example a CSV fallback) are never tried.
 */
export function orderQuoteServers(
  servers: BrokerConnectionConfig[],
  active: BrokerConnectionConfig,
): BrokerConnectionConfig[] {
  const others = servers.filter((server) => server.type === 'mcp' && server.id !== active.id);
  const brokers = others.filter((server) => server.purpose !== 'data-source');
  const dataSources = others.filter((server) => server.purpose === 'data-source');
  return [active, ...brokers, ...dataSources];
}

export async function fetchTargetQuotes(
  servers: BrokerConnectionConfig[],
  targets: string[],
  previousPrices: Record<string, number>,
  previousSources: Record<string, string>,
): Promise<TargetQuoteResult> {
  const next: Record<string, number> = {};
  const nextSources: Record<string, string> = {};
  const attempted: string[] = [];
  const connected: string[] = [];
  let anyQuoteTool = false;
  for (const server of servers) {
    const adapter = safeGetAdapter(server);
    if (!adapter || !adapter.isConnected()) continue;
    connected.push(server.name);
    const supportsQuotes =
      typeof adapter.supportsQuotes === 'function' ? adapter.supportsQuotes() : true;
    if (!supportsQuotes) continue;
    anyQuoteTool = true;
    attempted.push(server.name);
    for (const symbol of targets) {
      if (next[symbol] !== undefined) continue;
      let quote: Quote | null = null;
      try {
        quote = await adapter.fetchQuote(symbol);
      } catch {
        quote = null;
      }
      const price = priceFromQuote(quote);
      if (price !== null) {
        next[symbol] = price;
        nextSources[symbol] = server.name;
      }
    }
    if (targets.every((symbol) => next[symbol] !== undefined)) break;
  }
  const prices = { ...previousPrices, ...next };
  const sources = { ...previousSources, ...nextSources };
  return {
    prices,
    sources,
    failed: targets.filter((symbol) => prices[symbol] === undefined),
    attempted,
    connected,
    anyQuoteTool,
  };
}

/**
 * The error to show when a quote refresh leaves targets unpriced. Null
 * unless EVERY target failed: a partial failure is already visible as the
 * plan's skipped-target reasons.
 */
export function buildTargetQuoteError(result: TargetQuoteResult, targets: string[]): string | null {
  if (result.failed.length === 0 || result.failed.length < targets.length) return null;
  if (result.connected.length === 0) {
    return `Could not fetch prices for ${result.failed.join(', ')} — no broker is connected.`;
  }
  if (!result.anyQuoteTool) {
    return `Could not fetch prices for ${result.failed.join(', ')} — no connected MCP exposes a quote tool (tried ${result.connected.join(', ')}).`;
  }
  return `Could not fetch prices for ${result.failed.join(', ')} — the broker did not return quotes (tried ${result.attempted.join(', ')}).`;
}
