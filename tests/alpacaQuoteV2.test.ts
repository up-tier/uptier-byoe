import { describe, expect, it } from 'vitest';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  parseQuote,
  UniversalMcpAdapter,
  type McpClientLike,
  type McpToolDefinition,
  type McpToolResult,
} from '../src/core/broker/mcpAdapter.js';
import { createAlpacaHostedPaperRegistration } from '../src/core/broker/mcpRegistry.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';

// Alpaca's MCP server is a V2 rewrite: none of the V1 tool names exist.
// Its stock-data quote tools are get_stock_latest_quote, get_stock_quotes
// and get_stock_snapshot. The older get_latest_stock_quote / get_stock_quote
// names are not real Alpaca v2 tools, so a quote must be fetched through
// the v2 names (and the snapshot shape must parse) for an Alpaca account
// to price the recipe targets it does not hold yet.

function jsonResult(value: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

class FakeClient implements McpClientLike {
  calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
  closed = false;
  handlers = new Map<string, (args: Record<string, unknown>) => McpToolResult>();
  constructor(private tools: McpToolDefinition[]) {}
  async connect(): Promise<void> {}
  async listTools(): Promise<{ tools: McpToolDefinition[] }> {
    return { tools: this.tools };
  }
  async callTool(args: { name: string; arguments?: Record<string, unknown> }): Promise<McpToolResult> {
    this.calls.push(args);
    const handler = this.handlers.get(args.name);
    if (!handler) throw new Error(`No handler for tool ${args.name}`);
    return handler(args.arguments ?? {});
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}


function hostedAlpacaConfig(overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  return { ...createAlpacaHostedPaperRegistration(), dryRun: false, ...overrides };
}

function makeAdapter(client: FakeClient, config: BrokerConnectionConfig = hostedAlpacaConfig()) {
  return new UniversalMcpAdapter(config, {
    clientFactory: () => client,
    transportFactory: async () => ({ close: async () => {} }) as unknown as Transport,
    authProviderFactory: () =>
      ({
        prepare: async () => 'http://127.0.0.1/callback',
        restoreTokens: async () => {},
        pendingAuthorizationCode: 'code-123',
      }) as any,
    authFn: async () => 'AUTHORIZED' as const,
    envLoader: async () => ({}),
  });
}

function alpacaQuoteTools(): McpToolDefinition[] {
  return [
    {
      name: 'get_stock_latest_quote',
      inputSchema: { type: 'object', properties: { symbol: { type: 'string' } } },
    },
    {
      name: 'get_stock_quotes',
      inputSchema: { type: 'object', properties: { symbols: { type: 'array' } } },
    },
    {
      name: 'get_stock_snapshot',
      inputSchema: { type: 'object', properties: { symbols: { type: 'array' } } },
    },
  ];
}

describe('UniversalMcpAdapter.fetchQuote with the hosted Alpaca paper registration', () => {
  it('fetches a quote through get_stock_latest_quote on the hosted paper endpoint', async () => {
    const client = new FakeClient(alpacaQuoteTools());
    client.handlers.set('get_stock_latest_quote', () =>
      jsonResult({ symbol: 'AAPL', ap: 99.5, bp: 99 }),
    );
    const adapter = makeAdapter(client, hostedAlpacaConfig());
    const quote = await adapter.fetchQuote('AAPL');
    expect(adapter.supportsQuotes()).toBe(true);
    expect(quote).toEqual({ symbol: 'AAPL', bid: 99, ask: 99.5, last: null });
    expect(client.calls[0].name).toBe('get_stock_latest_quote');
    expect(client.calls[0].arguments?.symbol).toBe('AAPL');
  });

  it('falls back to get_stock_snapshot when the hosted server lists no latest-quote tool', async () => {
    const client = new FakeClient([alpacaQuoteTools()[2]]);
    client.handlers.set('get_stock_snapshot', () =>
      jsonResult({ symbol: 'AAPL', latestQuote: { ap: 99.5, bp: 99 }, latestTrade: { p: 99.25 } }),
    );
    const adapter = makeAdapter(client, hostedAlpacaConfig());
    const quote = await adapter.fetchQuote('AAPL');
    expect(quote).toEqual({ symbol: 'AAPL', bid: 99, ask: 99.5, last: null });
    expect(client.calls[0].name).toBe('get_stock_snapshot');
  });
});

describe('parseQuote with Alpaca v2 snapshots', () => {
  it('reads bid/ask from latestQuote in a get_stock_snapshot result', () => {
    expect(
      parseQuote('AAPL', {
        symbol: 'AAPL',
        latestQuote: { ap: 99.5, bp: 99 },
        latestTrade: { p: 99.25 },
      }),
    ).toEqual({ symbol: 'AAPL', bid: 99, ask: 99.5, last: null });
  });

  it('reads the last price from latestTrade when there is no latest quote', () => {
    expect(parseQuote('AAPL', { symbol: 'AAPL', latestTrade: { p: 99.25 } })).toEqual({
      symbol: 'AAPL',
      bid: null,
      ask: null,
      last: 99.25,
    });
  });

  it('returns null for a snapshot with neither a quote nor a trade', () => {
    expect(parseQuote('AAPL', { symbol: 'AAPL' })).toBeNull();
  });
});
