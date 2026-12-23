import { describe, expect, it } from 'vitest';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  parseQuote,
  UniversalMcpAdapter,
  type McpClientLike,
  type McpToolDefinition,
  type McpToolResult,
} from '../src/core/broker/mcpAdapter.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';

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

function robinhoodConfig(overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  return {
    id: 'robinhood-mcp',
    name: 'Robinhood',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    requiresAuth: true,
    supportsFractional: true,
    isActive: true,
    ...overrides,
  };
}

function makeAdapter(client: FakeClient, config: BrokerConnectionConfig = robinhoodConfig({ dryRun: false })) {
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

function quoteTool(): McpToolDefinition {
  return {
    name: 'get_equity_quotes',
    inputSchema: { type: 'object', properties: { symbols: { type: 'array' } } },
  };
}

describe('parseQuote', () => {
  it('parses a flat quote object', () => {
    expect(parseQuote('AAPL', { symbol: 'AAPL', bid_price: 99, ask_price: 99.5, last_price: 99.25 })).toEqual({
      symbol: 'AAPL',
      bid: 99,
      ask: 99.5,
      last: 99.25,
    });
  });

  it('parses a per-symbol map', () => {
    expect(parseQuote('AAPL', { AAPL: { bid: 99, ask: 99.5 }, MSFT: { bid: 1, ask: 2 } })).toEqual({
      symbol: 'AAPL',
      bid: 99,
      ask: 99.5,
      last: null,
    });
  });

  it('parses an array of quotes by symbol', () => {
    expect(
      parseQuote('MSFT', [
        { symbol: 'AAPL', bid: 99, ask: 99.5 },
        { symbol: 'MSFT', bid_price: 299, ask_price: 301, last_price: 300 },
      ]),
    ).toEqual({ symbol: 'MSFT', bid: 299, ask: 301, last: 300 });
  });

  it('parses a quote nested under a container key', () => {
    expect(parseQuote('AAPL', { quotes: [{ symbol: 'AAPL', bid: 99, ask: 99.5 }] })).toEqual({
      symbol: 'AAPL',
      bid: 99,
      ask: 99.5,
      last: null,
    });
  });

  it('returns null when there is no usable quote for the symbol', () => {
    expect(parseQuote('AAPL', { MSFT: { bid: 1, ask: 2 } })).toBeNull();
    expect(parseQuote('AAPL', { hello: 'world' })).toBeNull();
    expect(parseQuote('AAPL', 'not a quote')).toBeNull();
    expect(parseQuote('AAPL', null)).toBeNull();
  });
});

describe('UniversalMcpAdapter.fetchQuote', () => {
  it('returns the parsed quote and reports the tool as supported', async () => {
    const client = new FakeClient([quoteTool()]);
    client.handlers.set('get_equity_quotes', () =>
      jsonResult({ AAPL: { bid_price: 99, ask_price: 99.5, last_price: 99.25 } }),
    );
    const adapter = makeAdapter(client);
    const quote = await adapter.fetchQuote('AAPL');
    // Tools are discovered at connect time, so the capability check is meaningful after the fetch.
    expect(adapter.supportsQuotes()).toBe(true);
    expect(quote).toEqual({ symbol: 'AAPL', bid: 99, ask: 99.5, last: 99.25 });
    expect(client.calls[0].name).toBe('get_equity_quotes');
    expect(client.calls[0].arguments?.symbols).toEqual(['AAPL']);
  });

  it('returns an Alpaca latest quote from get_latest_stock_quote', async () => {
    const client = new FakeClient([
      {
        name: 'get_latest_stock_quote',
        inputSchema: { type: 'object', properties: { symbol: { type: 'string' } } },
      },
    ]);
    // Alpaca's latest quote uses the short keys ap (ask price) and bp (bid price).
    client.handlers.set('get_latest_stock_quote', () =>
      jsonResult({ ap: 99.5, bp: 99, t: '2026-12-03T15:30:00.000Z' }),
    );
    const adapter = makeAdapter(client);
    const quote = await adapter.fetchQuote('AAPL');
    expect(adapter.supportsQuotes()).toBe(true);
    expect(quote).toEqual({ symbol: 'AAPL', bid: 99, ask: 99.5, last: null });
    expect(client.calls[0].name).toBe('get_latest_stock_quote');
    expect(client.calls[0].arguments?.symbol).toBe('AAPL');
  });

  it('returns a quote from get_stock_quote', async () => {
    const client = new FakeClient([
      {
        name: 'get_stock_quote',
        inputSchema: { type: 'object', properties: { symbol: { type: 'string' } } },
      },
    ]);
    client.handlers.set('get_stock_quote', () =>
      jsonResult({ AAPL: { bid_price: 99, ask_price: 99.5, last_price: 99.25 } }),
    );
    const adapter = makeAdapter(client);
    const quote = await adapter.fetchQuote('AAPL');
    expect(quote).toEqual({ symbol: 'AAPL', bid: 99, ask: 99.5, last: 99.25 });
    expect(client.calls[0].name).toBe('get_stock_quote');
  });

  it('returns null and reports unsupported when there is no quote tool', async () => {
    const client = new FakeClient([]);
    const adapter = makeAdapter(client);
    await expect(adapter.fetchQuote('AAPL')).resolves.toBeNull();
    // No tool was discovered at connect time, and no tool was called.
    expect(adapter.supportsQuotes()).toBe(false);
    expect(client.calls).toHaveLength(0);
  });

  it('returns null when the quote tool fails', async () => {
    const client = new FakeClient([quoteTool()]);
    client.handlers.set('get_equity_quotes', () => ({ content: [{ type: 'text', text: 'not json' }] }));
    const adapter = makeAdapter(client);
    await expect(adapter.fetchQuote('AAPL')).resolves.toBeNull();
  });
});
