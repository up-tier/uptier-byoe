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
  closed = false;

  constructor(tools: McpToolDefinition[]) {
    this.tools = tools;
  }

  async connect(): Promise<void> {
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

function makeAdapter(client: FakeClient, config: BrokerConnectionConfig = robinhoodConfig({ dryRun: false }), authFn?: any) {
  return new UniversalMcpAdapter(config, {
    clientFactory: () => client,
    transportFactory: async () => ({ close: async () => {} }) as unknown as Transport,
    authProviderFactory: () =>
      ({
        prepare: async () => 'http://127.0.0.1:1/callback',
        restoreTokens: async () => {},
        pendingAuthorizationCode: 'code-123',
      }) as any,
    authFn: authFn ?? (async () => 'AUTHORIZED' as const),
    envLoader: async () => ({}),
  });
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
        order_type: { enum: ['market'] },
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
  };
}

describe('UniversalMcpAdapter connect', () => {
  it('returns true and lists tools when the client connects', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }, { name: 'get_portfolio' }]);
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    expect(adapter.isConnected()).toBe(true);
    expect(adapter.getTools()).toEqual(['get_equity_positions', 'get_portfolio']);
    expect(adapter.getLastError()).toBeNull();
  });

  it('returns false (not true) when the client fails to connect', async () => {
    const client = new FakeClient([]);
    client.connectError = new Error('connection refused');
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(false);
    expect(adapter.isConnected()).toBe(false);
    expect(adapter.getLastError()).toContain('connection refused');
  });

  it('returns false for an invalid endpoint URL', async () => {
    const client = new FakeClient([]);
    const adapter = makeAdapter(client, robinhoodConfig({ endpointUrl: 'not a url' }));
    expect(await adapter.connect()).toBe(false);
    expect(adapter.getLastError()).toContain('not a valid URL');
  });

  it('returns false for a stdio server outside the desktop app', async () => {
    // Uses the real client/transport factories (only the env loader is
    // stubbed). There is no Electron stdio bridge in this test
    // environment, so the stdio transport throws the desktop-only error
    // and connect() reports it instead of crashing. The real spawn path
    // is covered by tests/stdioMcpSession.test.ts, and the bridged path
    // by tests/electronStdioTransport.test.ts.
    const adapter = new UniversalMcpAdapter(
      robinhoodConfig({ transport: 'stdio', command: 'definitely-not-a-real-command-xyz' }),
      { envLoader: async () => ({}) },
    );
    expect(await adapter.connect()).toBe(false);
    expect(adapter.isConnected()).toBe(false);
    expect(adapter.getLastError()).toContain('desktop app');
  });

  it('completes OAuth after a REDIRECT by passing the captured code back', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }]);
    const authFn = vi
      .fn()
      .mockResolvedValueOnce('REDIRECT')
      .mockResolvedValueOnce('AUTHORIZED');
    const adapter = makeAdapter(client, robinhoodConfig(), authFn);
    expect(await adapter.connect()).toBe(true);
    expect(authFn).toHaveBeenCalledTimes(2);
    expect(authFn.mock.calls[1][1]).toMatchObject({ authorizationCode: 'code-123' });
  });
});

describe('UniversalMcpAdapter fetchSnapshot', () => {
  function snapshotClient() {
    const client = new FakeClient([
      { name: 'get_equity_positions' },
      { name: 'get_portfolio' },
      orderTool(),
    ]);
    client.handlers.set('get_equity_positions', () =>
      jsonResult({
        positions: [
          { symbol: 'AAPL', quantity: 10, lastPrice: 200 },
          // The server's value (9999) must NOT be trusted: 5 x 100 = 500.
          { symbol: 'MSFT', quantity: 5, price: 100, current_value: 9999 },
        ],
      }),
    );
    client.handlers.set('get_portfolio', () =>
      jsonResult({ buying_power: 1500.5, total_value: 99999 }),
    );
    return client;
  }

  it('maps discovered positions and balances, computing totals itself', async () => {
    const adapter = makeAdapter(snapshotClient());
    await adapter.connect();
    const snapshot = await adapter.fetchSnapshot();
    expect(snapshot.accountId).toBe('mcp-robinhood');
    expect(snapshot.brokerName).toBe('Robinhood');
    expect(snapshot.positions).toEqual([
      { symbol: 'AAPL', quantity: 10, lastPrice: 200, currentValue: 2000, isCashEquivalent: false },
      { symbol: 'MSFT', quantity: 5, lastPrice: 100, currentValue: 500, isCashEquivalent: false },
    ]);
    expect(snapshot.totalInvestedEquity).toBe(2500);
    expect(snapshot.settledCash).toBe(1500.5);
    expect(snapshot.totalCash).toBe(1500.5);
    expect(snapshot.totalAccountValue).toBe(4000.5);
    expect(new Date(snapshot.lastUpdated).getTime()).not.toBeNaN();
  });

  it('fails clearly when no positions tool is discoverable', async () => {
    const client = new FakeClient([{ name: 'get_portfolio' }]);
    client.handlers.set('get_portfolio', () => jsonResult({ buying_power: 100 }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    await expect(adapter.fetchSnapshot()).rejects.toThrow(/positions tool/);
  });

  it('rejects a position with an invalid quantity', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }, { name: 'get_portfolio' }]);
    client.handlers.set('get_equity_positions', () =>
      jsonResult({ positions: [{ symbol: 'AAPL', quantity: 'abc', lastPrice: 200 }] }),
    );
    client.handlers.set('get_portfolio', () => jsonResult({ buying_power: 0 }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    await expect(adapter.fetchSnapshot()).rejects.toThrow(/invalid quantity/);
  });
});

describe('UniversalMcpAdapter executeOrderBatch', () => {
  it('maps an accepted order and builds arguments from the tool schema', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }, orderTool()]);
    client.handlers.set('place_equity_order', () =>
      jsonResult({ order_id: 'ord-1', status: 'accepted', filled_quantity: 2 }),
    );
    const adapter = makeAdapter(client);
    await adapter.connect();
    const results = await adapter.executeOrderBatch([plannedTrade()]);
    expect(results).toEqual([
      { orderId: 'ord-1', symbol: 'AAPL', status: 'ACCEPTED', filledQuantity: 2, message: 'Server status: accepted' },
    ]);
    const call = client.calls.find((c) => c.name === 'place_equity_order');
    expect(call?.arguments).toMatchObject({ symbol: 'AAPL', quantity: 2, side: 'BUY', order_type: 'market' });
  });

  it('propagates a server rejection instead of faking ACCEPTED', async () => {
    const client = new FakeClient([orderTool()]);
    client.handlers.set('place_equity_order', () =>
      jsonResult({ status: 'rejected', message: 'Insufficient buying power' }),
    );
    const adapter = makeAdapter(client);
    await adapter.connect();
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('REJECTED');
    expect(result.message).toContain('Insufficient buying power');
  });

  it('rejects every order when no order tool is discoverable', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }]);
    const adapter = makeAdapter(client);
    await adapter.connect();
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('REJECTED');
    expect(result.message).toMatch(/No order tool available/);
  });

  it('rejects fractional shares when the server is whole-shares only', async () => {
    const client = new FakeClient([orderTool()]);
    client.handlers.set('place_equity_order', () => jsonResult({ order_id: 'ord-1', status: 'accepted' }));
    const adapter = makeAdapter(client, robinhoodConfig({ supportsFractional: false, dryRun: false }));
    await adapter.connect();
    const [result] = await adapter.executeOrderBatch([plannedTrade({ shares: 1.5 })]);
    expect(result.status).toBe('REJECTED');
    expect(result.message).toMatch(/fractional/);
    expect(client.calls.filter((c) => c.name === 'place_equity_order')).toHaveLength(0);
  });

  it('reports FAILED when the order tool throws', async () => {
    const client = new FakeClient([orderTool()]);
    client.handlers.set('place_equity_order', () => {
      throw new Error('boom');
    });
    const adapter = makeAdapter(client);
    await adapter.connect();
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('FAILED');
    expect(result.message).toContain('boom');
  });
});

describe('dry-run / read-only order mode', () => {
  it('defaults to dry-run ON: executeOrderBatch never calls an order tool', async () => {
    const client = new FakeClient([orderTool()]);
    client.handlers.set('place_equity_order', () => ({
      content: [{ type: 'text', text: JSON.stringify({ order_id: 'ord-live', status: 'accepted' }) }],
    }));
    const adapter = makeAdapter(client, robinhoodConfig());
    expect(adapter.isDryRun()).toBe(true);
    await adapter.connect();
    const results = await adapter.executeOrderBatch([plannedTrade(), plannedTrade({ symbol: 'MSFT', shares: 1 })]);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.status)).toEqual(['DRY_RUN', 'DRY_RUN']);
    expect(results.every((r) => r.dryRun)).toBe(true);
    expect(results[0].message).toMatch(/Dry run/);
    expect(results[0].message).toMatch(/no order was placed/);
    expect(client.calls.filter((c) => c.name === 'place_equity_order')).toHaveLength(0);
  });

  it('returns simulated results even without connecting', async () => {
    const client = new FakeClient([orderTool()]);
    const adapter = makeAdapter(client, robinhoodConfig({ dryRun: true }));
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('DRY_RUN');
    expect(result.dryRun).toBe(true);
    expect(client.calls).toHaveLength(0);
  });

  it('an explicit dryRun option overrides a live config for one batch', async () => {
    const client = new FakeClient([orderTool()]);
    client.handlers.set('place_equity_order', () => ({
      content: [{ type: 'text', text: JSON.stringify({ order_id: 'ord-live', status: 'accepted' }) }],
    }));
    const adapter = makeAdapter(client, robinhoodConfig({ dryRun: false }));
    await adapter.connect();
    const [result] = await adapter.executeOrderBatch([plannedTrade()], { dryRun: true });
    expect(result.status).toBe('DRY_RUN');
    expect(client.calls.filter((c) => c.name === 'place_equity_order')).toHaveLength(0);
  });

  it('reports trading capability from discovered tools', async () => {
    const trading = makeAdapter(new FakeClient([orderTool()]), robinhoodConfig({ dryRun: false }));
    await trading.connect();
    expect(trading.hasOrderTool()).toBe(true);
    expect(trading.getDiscoveredOrderTools()).toEqual(['place_equity_order']);
    const readOnly = makeAdapter(new FakeClient([{ name: 'get_equity_positions', description: 'Read positions', inputSchema: { type: 'object', properties: {} } }]), robinhoodConfig({ dryRun: false }));
    await readOnly.connect();
    expect(readOnly.hasOrderTool()).toBe(false);
    expect(readOnly.getDiscoveredOrderTools()).toEqual([]);
  });
});
