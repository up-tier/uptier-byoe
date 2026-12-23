import { describe, expect, it } from 'vitest';
import {
  UniversalMcpAdapter,
  type McpToolDefinition,
  type McpToolResult,
} from '../src/core/broker/mcpAdapter.ts';
import { createAlpacaHostedPaperRegistration } from '../src/core/broker/mcpRegistry.js';
import {
  getTradingCapability,
  type BrokerConnectionConfig,
  type PlannedTrade,
} from '../src/core/types/broker.ts';

const jsonResult = (value: unknown): McpToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

class FakeClient {
  calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
  handlers = new Map<string, (args: Record<string, unknown>) => McpToolResult>();
  connectError: Error | undefined;
  closed = false;

  constructor(private tools: McpToolDefinition[]) {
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
    if (!handler) throw new Error('No handler for tool ' + args.name);
    return handler(args.arguments ?? {});
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function alpacaClient(
  tools: McpToolDefinition[],
  handlers: Record<string, (args: Record<string, unknown>) => McpToolResult> = {},
): FakeClient {
  const client = new FakeClient(tools);
  for (const [name, handler] of Object.entries(handlers)) client.handlers.set(name, handler);
  return client;
}

function alpacaConfig(overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  return { ...createAlpacaHostedPaperRegistration(), dryRun: false, ...overrides };
}

function makeAdapter(client: FakeClient, config: BrokerConnectionConfig = alpacaConfig()) {
  return new UniversalMcpAdapter(config, {
    clientFactory: () => client as never,
    transportFactory: async () => ({ close: async () => {} }) as never,
    authProviderFactory: () =>
      ({
        prepare: async () => {},
        restoreTokens: async () => false,
        pendingAuthorizationCode: 'code-123',
      }) as never,
    authFn: async () => 'AUTHORIZED',
    envLoader: async () => ({}),
  });
}

function placeStockOrderTool(): McpToolDefinition {
  return {
    name: 'place_stock_order',
    description: 'Place a stock order.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        qty: { type: 'number' },
        side: { type: 'string', enum: ['buy', 'sell'] },
        type: { type: 'string', enum: ['market', 'limit', 'stop', 'stop_limit', 'trailing_stop'] },
        time_in_force: { type: 'string', enum: ['day', 'gtc', 'opg', 'cls', 'ioc', 'fok'] },
        limit_price: { type: 'number' },
      },
      required: ['symbol', 'qty', 'side', 'type', 'time_in_force'],
    },
  };
}

function alpacaTools(includeOrder = true): McpToolDefinition[] {
  const tools: McpToolDefinition[] = [
    {
      name: 'get_account_info',
      description: 'Get account info.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_all_positions',
      description: 'Get all positions.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_orders',
      description: 'Get orders.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'cancel_order_by_id',
      description: 'Cancel an order by id.',
      inputSchema: {
        type: 'object',
        properties: { order_id: { type: 'string' } },
        required: ['order_id'],
      },
    },
  ];
  if (includeOrder) tools.push(placeStockOrderTool());
  return tools;
}

function plannedTrade(overrides: Partial<PlannedTrade> = {}): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 2,
    notionalValue: 400,
    estimatedPrice: 200,
    orderType: 'market',
    currentWeight: 0,
    projectedWeight: 0.1,
    reason: 'rebalance',
    isFractional: false,
    status: 'PENDING',
    ...overrides,
  };
}

describe('Alpaca MCP adapter (runtime tool discovery)', () => {
  it('discovers Alpaca tools at runtime and reports trading capability', async () => {
    const client = alpacaClient(alpacaTools(), {});
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    expect(adapter.getDiscoveredOrderTools()).toContain('place_stock_order');
    const capability = getTradingCapability(adapter.getDiscoveredOrderTools());
    expect(capability.canTrade).toBe(true);
    expect(capability.isReadOnly).toBe(false);
  });

  it('reads balances and positions from get_account_info and get_all_positions', async () => {
    const client = alpacaClient(alpacaTools(), {
      get_account_info: () =>
        jsonResult({ cash: 10000, buying_power: 20000, portfolio_value: 50000, equity: 50000 }),
      get_all_positions: () =>
        jsonResult({
          positions: [
            { symbol: 'AAPL', qty: 10, current_price: 200, market_value: 2000, avg_entry_price: 180 },
            { symbol: 'MSFT', qty: 5, current_price: 100, market_value: 9999, avg_entry_price: 90 },
          ],
        }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const snapshot = await adapter.fetchSnapshot();
    expect(client.calls.map((c) => c.name)).toContain('get_account_info');
    expect(client.calls.map((c) => c.name)).toContain('get_all_positions');
    expect(snapshot.settledCash).toBe(10000);
    expect(snapshot.positions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          symbol: 'AAPL',
          quantity: 10,
          lastPrice: 200,
          currentValue: 2000,
          costBasis: 180,
        }),
        // The server-reported market value (9999) is not trusted: 5 x 100 = 500.
        expect.objectContaining({ symbol: 'MSFT', quantity: 5, currentValue: 500 }),
      ]),
    );
  });

  it('lists open orders from get_orders', async () => {
    const client = alpacaClient(alpacaTools(), {
      get_orders: () =>
        jsonResult({
          orders: [
            {
              order_id: 'ord-9',
              symbol: 'AAPL',
              side: 'buy',
              quantity: 2,
              status: 'open',
              order_type: 'limit',
              limit_price: 150,
            },
          ],
        }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const orders = await adapter.fetchOpenOrders();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ brokerOrderId: 'ord-9', symbol: 'AAPL', quantity: 2 });
    expect(String(orders[0].status).toUpperCase()).toBe('OPEN');
  });

  it('places a stock order through place_stock_order, adapting enum casing', async () => {
    const client = alpacaClient(alpacaTools(), {
      place_stock_order: () =>
        jsonResult({
          order_id: 'alp-1',
          symbol: 'AAPL',
          side: 'buy',
          qty: 2,
          filled_quantity: 2,
          status: 'accepted',
        }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('ACCEPTED');
    expect(result.orderId).toBe('alp-1');
    expect(result.filledQuantity).toBe(2);
    const call = client.calls.find((c) => c.name === 'place_stock_order');
    expect(call).toBeDefined();
    // Alpaca's schema uses lowercase enums; the generic enumValue mapping adapts BUY -> buy.
    expect(call?.arguments).toMatchObject({
      symbol: 'AAPL',
      qty: 2,
      side: 'buy',
      type: 'market',
      time_in_force: 'day',
    });
  });

  it('passes limit price through place_stock_order for limit orders', async () => {
    const client = alpacaClient(alpacaTools(), {
      place_stock_order: () =>
        jsonResult({ order_id: 'alp-2', symbol: 'AAPL', status: 'accepted', filled_quantity: 0 }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const [result] = await adapter.executeOrderBatch([
      plannedTrade({ orderType: 'limit', limitPrice: 150 }),
    ]);
    expect(result.status).toBe('ACCEPTED');
    const call = client.calls.find((c) => c.name === 'place_stock_order');
    expect(call?.arguments).toMatchObject({
      symbol: 'AAPL',
      qty: 2,
      side: 'buy',
      type: 'limit',
      limit_price: 150,
      time_in_force: 'day',
    });
  });

  it('does not call any tool while dry-run is on, the Alpaca default', async () => {
    const client = alpacaClient(alpacaTools(), {
      place_stock_order: () =>
        jsonResult({ order_id: 'alp-3', symbol: 'AAPL', status: 'accepted' }),
    });
    const adapter = makeAdapter(client, alpacaConfig({ dryRun: true }));
    expect(await adapter.connect()).toBe(true);
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('DRY_RUN');
    expect(client.calls.some((c) => c.name === 'place_stock_order')).toBe(false);
  });

  it('cancels an order through cancel_order_by_id', async () => {
    const client = alpacaClient(alpacaTools(), {
      cancel_order_by_id: () => jsonResult({ order_id: 'ord-9', status: 'cancelled' }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    expect(await adapter.cancelOrder('ord-9')).toBe(true);
    const call = client.calls.find((c) => c.name === 'cancel_order_by_id');
    expect(call?.arguments).toMatchObject({ order_id: 'ord-9' });
  });

  it('reports read-only when place_stock_order is absent', async () => {
    const client = alpacaClient(alpacaTools(false));
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const capability = getTradingCapability(adapter.getDiscoveredOrderTools());
    expect(capability.canTrade).toBe(false);
    expect(capability.isReadOnly).toBe(true);
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('REJECTED');
    expect(result.message).toMatch(/No order tool available/);
  });
});
