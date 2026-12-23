/**
 * CLN-3 (second review): targeted branch coverage for mcpAdapter.ts
 * (62.8% branches before this file). The happy paths live in the
 * mcpAdapter*.test.ts suites; this file pins the branches a regression
 * would hide in: connect() auth outcomes, order validation rejects in
 * executeOneOrder, cancel-order response interpretation, and the
 * not-connected / no-tool error paths. Money-safety branches (notional
 * cap, limit-price band, fractional gate) are asserted to REJECT
 * without ever calling the broker tool.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  UniversalMcpAdapter,
  type McpClientLike,
  type McpToolDefinition,
  type McpToolResult,
} from '../src/core/broker/mcpAdapter.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';

function jsonResult(value: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false };
}

class FakeClient implements McpClientLike {
  tools: McpToolDefinition[];
  calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
  handlers = new Map<string, (args: Record<string, unknown>) => McpToolResult>();
  connectError: Error | undefined;
  reportTransportError = false;
  closeError: Error | undefined;
  closed = false;
  onerror?: (error: Error) => void;

  constructor(tools: McpToolDefinition[]) {
    this.tools = tools;
  }

  async connect(): Promise<void> {
    if (this.reportTransportError) this.onerror?.(new Error('server stderr: boom'));
    if (this.connectError) throw this.connectError;
  }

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
    if (this.closeError) throw this.closeError;
    this.closed = true;
  }
}

function baseConfig(overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  return {
    id: 'robinhood-mcp',
    name: 'Robinhood',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    requiresAuth: true,
    supportsFractional: true,
    isActive: true,
    dryRun: false,
    ...overrides,
  };
}

interface AdapterOverrides {
  authFn?: (provider: unknown, args: { serverUrl: string; authorizationCode?: string }) => Promise<string>;
  pendingCode?: string | undefined;
  envLoader?: (id: string) => Promise<Record<string, string>>;
  transportFactory?: (config: BrokerConnectionConfig, auth: unknown, env: Record<string, string>) => Promise<Transport>;
}

function makeAdapter(client: FakeClient, config: BrokerConnectionConfig, overrides: AdapterOverrides = {}): UniversalMcpAdapter {
  return new UniversalMcpAdapter(config, {
    clientFactory: () => client,
    transportFactory: overrides.transportFactory ?? (async () => ({ close: async () => {} }) as unknown as Transport),
    authProviderFactory: () =>
      ({
        prepare: async () => 'http://127.0.0.1:1/callback',
        restoreTokens: async () => {},
        pendingAuthorizationCode: overrides.pendingCode === undefined ? 'code-123' : overrides.pendingCode,
      }) as never,
    authFn: overrides.authFn ?? (async () => 'AUTHORIZED'),
    envLoader: overrides.envLoader ?? (async () => ({})),
  } as never);
}

function orderTool(): McpToolDefinition {
  return {
    name: 'place_equity_order',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: {},
        quantity: {},
        side: { enum: ['BUY', 'SELL'] },
        order_type: { enum: ['market', 'limit'] },
        limit_price: {},
        time_in_force: {},
      },
    },
  };
}

function plannedTrade(overrides: Partial<PlannedTrade> = {}): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 2,
    notionalValue: 400,
    estimatedPrice: 200,
    currentWeight: 0,
    projectedWeight: 0.1,
    reason: 'test',
    isFractional: false,
    status: 'PENDING',
    ...overrides,
  } as PlannedTrade;
}

async function connectedAdapter(
  tools: McpToolDefinition[],
  config: BrokerConnectionConfig = baseConfig(),
  overrides: AdapterOverrides = {},
): Promise<{ adapter: UniversalMcpAdapter; client: FakeClient }> {
  const client = new FakeClient(tools);
  const adapter = makeAdapter(client, config, overrides);
  expect(await adapter.connect()).toBe(true);
  return { adapter, client };
}

describe('connect() branches', () => {
  it('refuses a non-MCP config outright', async () => {
    const adapter = makeAdapter(new FakeClient([]), baseConfig({ type: 'csv-fallback' }));
    expect(await adapter.connect()).toBe(false);
    expect(adapter.getLastError()).toContain('only connects MCP servers');
  });

  it('skips OAuth entirely for data-source servers, even with requiresAuth set', async () => {
    const authFn = vi.fn(async () => 'AUTHORIZED');
    const client = new FakeClient([]);
    const adapter = makeAdapter(client, baseConfig({ purpose: 'data-source' }), { authFn: authFn as never });
    expect(await adapter.connect()).toBe(true);
    expect(authFn).not.toHaveBeenCalled();
  });

  it('fails when auth is required but no endpoint URL is configured', async () => {
    const adapter = makeAdapter(new FakeClient([]), baseConfig({ endpointUrl: '' }));
    expect(await adapter.connect()).toBe(false);
    // validateMcpServer catches this before the connect() guard.
    expect(adapter.getLastError()).toContain('Endpoint URL is required');
  });

  it('fails a REDIRECT when interactive auth is disallowed (auto-reconnect)', async () => {
    const adapter = makeAdapter(new FakeClient([]), baseConfig(), {
      authFn: async () => 'REDIRECT',
    });
    expect(await adapter.connect({ allowInteractiveAuth: false })).toBe(false);
    expect(adapter.getLastError()).toContain('Interactive OAuth sign-in is required');
  });

  it('fails a REDIRECT that produced no authorization code', async () => {
    const adapter = makeAdapter(new FakeClient([]), baseConfig(), {
      authFn: async () => 'REDIRECT',
      pendingCode: '',
    });
    expect(await adapter.connect()).toBe(false);
    expect(adapter.getLastError()).toContain('no authorization code was received');
  });

  it('completes a REDIRECT by handing the code back to auth()', async () => {
    const seen: Array<{ authorizationCode?: string }> = [];
    const adapter = makeAdapter(new FakeClient([]), baseConfig(), {
      authFn: async (_provider: unknown, args: { authorizationCode?: string }) => {
        seen.push(args);
        return args.authorizationCode ? 'AUTHORIZED' : 'REDIRECT';
      },
    });
    expect(await adapter.connect()).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.authorizationCode).toBe('code-123');
  });

  it('fails when auth() ends in a non-authorized result', async () => {
    const adapter = makeAdapter(new FakeClient([]), baseConfig(), {
      authFn: async () => 'UNAUTHORIZED',
    });
    expect(await adapter.connect()).toBe(false);
    expect(adapter.getLastError()).toContain('OAuth sign-in did not complete.');
  });

  it('loads env for stdio servers and passes it to the transport factory', async () => {
    const envLoader = vi.fn(async () => ({ API_KEY: 'from-vault' }));
    let seenEnv: Record<string, string> | undefined;
    const adapter = makeAdapter(
      new FakeClient([]),
      baseConfig({ transport: 'stdio', command: 'uvx', requiresAuth: false, endpointUrl: undefined }),
      {
        envLoader,
        transportFactory: async (_config, _auth, env) => {
          seenEnv = env;
          return { close: async () => {} } as unknown as Transport;
        },
      },
    );
    expect(await adapter.connect()).toBe(true);
    expect(envLoader).toHaveBeenCalledWith('robinhood-mcp');
    expect(seenEnv).toEqual({ API_KEY: 'from-vault' });
  });

  it('appends captured transport output to the connect error', async () => {
    const client = new FakeClient([]);
    client.connectError = new Error('connection refused');
    client.reportTransportError = true;
    const adapter = makeAdapter(client, baseConfig());
    expect(await adapter.connect()).toBe(false);
    expect(adapter.getLastError()).toContain('connection refused');
    expect(adapter.getLastError()).toContain('Server output: server stderr: boom');
  });

  it('disconnect swallows close errors and still reports disconnected', async () => {
    const { adapter, client } = await connectedAdapter([]);
    client.closeError = new Error('already gone');
    await expect(adapter.disconnect()).resolves.toBeUndefined();
    expect(adapter.isConnected()).toBe(false);
  });
});

describe('callToolByName()', () => {
  it('throws the connect error when it cannot connect first', async () => {
    const client = new FakeClient([]);
    client.connectError = new Error('refused');
    const adapter = makeAdapter(client, baseConfig());
    await expect(adapter.callToolByName('get_anything')).rejects.toThrow(/refused/);
  });

  it('returns the parsed JSON result for a discovered tool', async () => {
    const { adapter, client } = await connectedAdapter([{ name: 'get_holdings' }], baseConfig({ requiresAuth: false }));
    client.handlers.set('get_holdings', () => jsonResult({ rows: [1, 2] }));
    await expect(adapter.callToolByName('get_holdings')).resolves.toEqual({ rows: [1, 2] });
  });
});

describe('fetchSnapshot() branches', () => {
  it('throws when the server exposes no positions tool', async () => {
    const { adapter } = await connectedAdapter([{ name: 'unrelated_tool' }], baseConfig({ requiresAuth: false }));
    await expect(adapter.fetchSnapshot()).rejects.toThrow(/does not expose a positions tool/);
  });

  it('wraps a balances-tool failure with the tool name', async () => {
    const { adapter, client } = await connectedAdapter(
      [{ name: 'get_equity_positions' }, { name: 'get_portfolio' }],
      baseConfig({ requiresAuth: false }),
    );
    client.handlers.set('get_equity_positions', () => jsonResult([]));
    client.handlers.set('get_portfolio', () => { throw new Error('balance exploded'); });
    await expect(adapter.fetchSnapshot()).rejects.toThrow(/Could not read balances from get_portfolio: balance exploded/);
  });

  it('reports zero cash when there is no balances tool', async () => {
    const { adapter, client } = await connectedAdapter(
      [{ name: 'get_equity_positions' }],
      baseConfig({ requiresAuth: false }),
    );
    client.handlers.set('get_equity_positions', () =>
      jsonResult([{ symbol: 'AAPL', quantity: 2, price: 100, market_value: 200 }]),
    );
    const snapshot = await adapter.fetchSnapshot();
    expect(snapshot.totalCash).toBe(0);
    expect(snapshot.totalAccountValue).toBe(snapshot.totalInvestedEquity);
  });
});

describe('executeOrderBatch() / executeOneOrder() validation', () => {
  it('throws for a read-only data source', async () => {
    const adapter = makeAdapter(new FakeClient([]), baseConfig({ purpose: 'data-source' }));
    await expect(adapter.executeOrderBatch([plannedTrade()])).rejects.toThrow(/read-only data source/);
  });

  it('rejects every order when it cannot connect', async () => {
    const client = new FakeClient([orderTool()]);
    client.connectError = new Error('down');
    const adapter = makeAdapter(client, baseConfig());
    const results = await adapter.executeOrderBatch([plannedTrade(), plannedTrade({ symbol: 'MSFT' })]);
    expect(results.map((r) => r.status)).toEqual(['REJECTED', 'REJECTED']);
    expect(results[0]?.message).toContain('Not connected');
    expect(client.calls).toHaveLength(0);
  });

  const rejectCases: Array<[string, Partial<PlannedTrade>, RegExp]> = [
    ['no symbol', { symbol: '  ' }, /no symbol/],
    ['zero shares', { shares: 0 }, /Invalid share quantity/],
    ['NaN shares', { shares: Number.NaN }, /Invalid share quantity/],
    ['bad side', { side: 'HOLD' as PlannedTrade['side'] }, /Invalid side/],
    ['symbol with a space', { symbol: 'AA PL' }, /Invalid symbol/],
    ['over-long symbol', { symbol: 'ABCDEFGHIJKLM' }, /Invalid symbol/],
    ['declared notional over the cap', { notionalValue: 250_001 }, /per-order cap/],
    ['computed notional over the cap', { notionalValue: 10, shares: 2000, estimatedPrice: 200 }, /per-order cap/],
    ['zero limit price', { orderType: 'limit', limitPrice: 0 }, /Invalid limit price/],
    ['limit price 30% from estimate', { orderType: 'limit', limitPrice: 260, estimatedPrice: 200 }, /more than 25% away/],
    ['fractional shares on a whole-share broker', { shares: 1.5, isFractional: false }, /whole shares only/],
  ];

  for (const [name, overrides, pattern] of rejectCases) {
    it(`rejects without calling the tool: ${name}`, async () => {
      const config = name.includes('whole-share') ? baseConfig({ supportsFractional: false }) : baseConfig();
      const { adapter, client } = await connectedAdapter([orderTool()], config);
      client.handlers.set('place_equity_order', () => jsonResult({ order_id: 'x' }));
      const [result] = await adapter.executeOrderBatch([plannedTrade(overrides)]);
      expect(result?.status).toBe('REJECTED');
      expect(result?.message).toMatch(pattern);
      expect(client.calls).toHaveLength(0);
    });
  }

  it('marks the order FAILED (not REJECTED) when the tool call itself throws', async () => {
    const { adapter, client } = await connectedAdapter([orderTool()]);
    client.handlers.set('place_equity_order', () => { throw new Error('broker exploded'); });
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result?.status).toBe('FAILED');
    expect(result?.message).toContain('broker exploded');
  });

  it('marks the order FAILED when the tool reports an error result', async () => {
    const { adapter, client } = await connectedAdapter([orderTool()]);
    client.handlers.set('place_equity_order', () => ({ content: [{ type: 'text', text: 'nope' }], isError: true }));
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result?.status).toBe('FAILED');
    expect(result?.message).toContain('Tool place_equity_order failed.');
  });
});

describe('fetchOpenOrders() branches', () => {
  it('throws when the server exposes no open-orders tool', async () => {
    const { adapter } = await connectedAdapter([orderTool()], baseConfig({ requiresAuth: false }));
    await expect(adapter.fetchOpenOrders()).rejects.toThrow(/does not expose an open-orders tool/);
  });

  it('throws "unknown" (never "none") when it cannot connect', async () => {
    const client = new FakeClient([]);
    client.connectError = new Error('down');
    const adapter = makeAdapter(client, baseConfig());
    await expect(adapter.fetchOpenOrders()).rejects.toThrow(/Open orders are unknown/);
  });
});

describe('fetchQuote() branches', () => {
  it('returns null when the server has no quote tool', async () => {
    const { adapter } = await connectedAdapter([orderTool()], baseConfig({ requiresAuth: false }));
    await expect(adapter.fetchQuote('AAPL')).resolves.toBeNull();
    expect(adapter.supportsQuotes()).toBe(false);
  });

  it('returns null when the quote call fails (a quote must not block an order)', async () => {
    const quoteTool: McpToolDefinition = {
      name: 'get_quote',
      inputSchema: { type: 'object', properties: { symbol: {} } },
    };
    const { adapter, client } = await connectedAdapter([quoteTool], baseConfig({ requiresAuth: false }));
    client.handlers.set('get_quote', () => { throw new Error('quote down'); });
    await expect(adapter.fetchQuote('AAPL')).resolves.toBeNull();
    expect(adapter.supportsQuotes()).toBe(true);
    // Singular property receives a bare symbol, not a list.
    expect(client.calls[0]?.arguments).toEqual({ symbol: 'AAPL' });
  });

  it('sends a list for a plural symbols property', async () => {
    const quoteTool: McpToolDefinition = {
      name: 'get_equity_quotes',
      inputSchema: { type: 'object', properties: { symbols: {} } },
    };
    const { adapter, client } = await connectedAdapter([quoteTool], baseConfig({ requiresAuth: false }));
    client.handlers.set('get_equity_quotes', () => jsonResult({ quotes: [] }));
    await adapter.fetchQuote('MSFT');
    expect(client.calls[0]?.arguments).toEqual({ symbols: ['MSFT'] });
  });
});

describe('cancelOrder() response interpretation', () => {
  const cancelTool: McpToolDefinition = {
    name: 'cancel_order',
    inputSchema: {
      type: 'object',
      properties: { order_id: {}, account_id: {} },
    },
  };

  async function cancelWith(raw: unknown, config: BrokerConnectionConfig = baseConfig({ requiresAuth: false })) {
    const { adapter, client } = await connectedAdapter([cancelTool], config);
    client.handlers.set('cancel_order', () => jsonResult(raw));
    return { result: await adapter.cancelOrder('ord-1'), client };
  }

  it('throws when the server exposes no cancel tool', async () => {
    const { adapter } = await connectedAdapter([orderTool()], baseConfig({ requiresAuth: false }));
    await expect(adapter.cancelOrder('ord-1')).rejects.toThrow(/does not expose a cancel-order tool/);
    expect(adapter.supportsCancelOrder()).toBe(false);
  });

  it('honours an explicit success flag', async () => {
    expect((await cancelWith({ success: true })).result).toBe(true);
    expect((await cancelWith({ success: false })).result).toBe(false);
  });

  it('reads a status string: cancelled counts, failed/pending do not', async () => {
    expect((await cancelWith({ status: 'cancelled' })).result).toBe(true);
    expect((await cancelWith({ status: 'failed' })).result).toBe(false);
    expect((await cancelWith({ status: 'pending' })).result).toBe(false);
  });

  it('reads a bare string response the same way', async () => {
    expect((await cancelWith('Order cancelled')).result).toBe(true);
    expect((await cancelWith('error: unknown order')).result).toBe(false);
  });

  it('treats an ambiguous response as NOT cancelled', async () => {
    expect((await cancelWith({})).result).toBe(false);
    expect((await cancelWith(42)).result).toBe(false);
  });

  it('includes the account filter under the tool’s account property', async () => {
    const { client } = await cancelWith({ success: true }, baseConfig({ requiresAuth: false, accountFilter: 'acc-9' }));
    expect(client.calls[0]?.arguments).toEqual({ order_id: 'ord-1', account_id: 'acc-9' });
  });

  it('capability probes reflect the discovered tools', async () => {
    const { adapter } = await connectedAdapter(
      [orderTool(), cancelTool, { name: 'get_orders' }],
      baseConfig({ requiresAuth: false }),
    );
    expect(adapter.hasOrderTool()).toBe(true);
    expect(adapter.getDiscoveredOrderTools()).toEqual(['place_equity_order']);
    expect(adapter.supportsCancelOrder()).toBe(true);
    expect(adapter.supportsOpenOrders()).toBe(true);
  });
});
