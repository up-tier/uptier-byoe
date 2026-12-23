import { describe, expect, it } from 'vitest';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  parseBrokerOrder,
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
  closed = false;

  constructor(tools: McpToolDefinition[]) {
    this.tools = tools;
  }

  async connect(): Promise<void> {}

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

function makeAdapter(client: FakeClient, config: BrokerConnectionConfig = robinhoodConfig({ dryRun: false })): UniversalMcpAdapter {
  return new UniversalMcpAdapter(config, {
    clientFactory: () => client,
    transportFactory: async () => ({ close: async () => {} }) as unknown as Transport,
    authProviderFactory: () => ({ prepare: async () => 'http://127.0.0.1:1/callback', restoreTokens: async () => {}, pendingAuthorizationCode: 'code-123' }) as never,
    authFn: async () => 'AUTHORIZED' as const,
    envLoader: async () => ({}),
  });
}

function orderTool(limitSupported: boolean): McpToolDefinition {
  return {
    name: 'place_equity_order',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: {},
        quantity: {},
        side: { enum: ['BUY', 'SELL'] },
        order_type: { enum: limitSupported ? ['market', 'limit'] : ['market'] },
        ...(limitSupported ? { limit_price: {} } : {}),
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

describe('parseBrokerOrder', () => {
  it('parses a partially filled limit order', () => {
    const order = parseBrokerOrder({
      order_id: 'B-123',
      symbol: 'aapl',
      side: 'buy',
      order_type: 'limit',
      quantity: 10,
      filled_quantity: 4,
      limit_price: 199.5,
      status: 'PARTIALLY_FILLED',
      created_at: '2026-11-24T10:00:00.000Z',
    });
    expect(order?.brokerOrderId).toBe('B-123');
    expect(order?.symbol).toBe('AAPL');
    expect(order?.side).toBe('BUY');
    expect(order?.orderType).toBe('limit');
    expect(order?.quantity).toBe(10);
    expect(order?.filledQuantity).toBe(4);
    expect(order?.limitPrice).toBe(199.5);
    expect(order?.status).toBe('PARTIALLY_FILLED');
  });

  it('defaults to a market order with no limit price, and rejects unusable records', () => {
    const order = parseBrokerOrder({ orderId: 'B-9', symbol: 'MSFT', side: 'SELL', quantity: 3, status: 'WORKING' });
    expect(order?.orderType).toBe('market');
    expect(order?.limitPrice).toBeNull();
    expect(parseBrokerOrder({ symbol: 'MSFT', side: 'SELL', quantity: 3 })).toBeNull();
    expect(parseBrokerOrder({ orderId: 'B-9', symbol: 'MSFT', side: 'HOLD', quantity: 3 })).toBeNull();
    expect(parseBrokerOrder({ orderId: 'B-9', symbol: 'MSFT', side: 'BUY', quantity: 0 })).toBeNull();
    expect(parseBrokerOrder('not-an-object')).toBeNull();
  });
});

describe('UniversalMcpAdapter open orders', () => {
  function openOrdersClient(): FakeClient {
    const client = new FakeClient([{ name: 'get_equity_orders' }, { name: 'get_equity_positions' }, { name: 'get_portfolio' }]);
    client.handlers.set('get_equity_orders', () =>
      jsonResult({
        orders: [
          { order_id: 'B-1', symbol: 'AAPL', side: 'BUY', order_type: 'limit', quantity: 10, filled_quantity: 4, limit_price: 199.5, status: 'PARTIALLY_FILLED' },
          { order_id: 'B-2', symbol: 'MSFT', side: 'SELL', quantity: 5, status: 'WORKING' },
        ],
      }),
    );
    return client;
  }

  it('fetches open orders through the discovered tool and reports support', async () => {
    const client = openOrdersClient();
    const adapter = makeAdapter(client);
    await adapter.connect();
    expect(adapter.supportsOpenOrders()).toBe(true);
    const orders = await adapter.fetchOpenOrders();
    expect(orders).toHaveLength(2);
    expect(orders[0].brokerOrderId).toBe('B-1');
    expect(orders[0].filledQuantity).toBe(4);
    expect(orders[0].limitPrice).toBe(199.5);
    expect(orders[1].symbol).toBe('MSFT');
    expect(client.calls.some((c) => c.name === 'get_equity_orders')).toBe(true);
  });

  it('throws a clear error when no open-orders tool is exposed, instead of reporting zero orders', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }, { name: 'get_portfolio' }]);
    const adapter = makeAdapter(client);
    await adapter.connect();
    expect(adapter.supportsOpenOrders()).toBe(false);
    await expect(adapter.fetchOpenOrders()).rejects.toThrow(/does not expose an open-orders tool/);
  });

  it('cancels through the discovered cancel tool, and throws when none exists', async () => {
    const client = openOrdersClient();
    client.tools.push({ name: 'cancel_equity_order', inputSchema: { type: 'object', properties: { order_id: {} } } });
    client.handlers.set('cancel_equity_order', () => jsonResult({ success: true }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    expect(adapter.supportsCancelOrder()).toBe(true);
    await expect(adapter.cancelOrder('B-2')).resolves.toBe(true);
    const cancelCall = client.calls.find((c) => c.name === 'cancel_equity_order');
    expect(cancelCall?.arguments?.order_id).toBe('B-2');

    const noCancelClient = openOrdersClient();
    const noCancelAdapter = makeAdapter(noCancelClient);
    await noCancelAdapter.connect();
    expect(noCancelAdapter.supportsCancelOrder()).toBe(false);
    await expect(noCancelAdapter.cancelOrder('B-2')).rejects.toThrow(/does not expose a cancel-order tool/);
  });
});

describe('UniversalMcpAdapter limit orders', () => {
  it('places a limit order with the limit type and price when the tool supports it', async () => {
    const client = new FakeClient([orderTool(true)]);
    client.handlers.set('place_equity_order', () => jsonResult({ status: 'ACCEPTED', order_id: 'B-100' }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    const results = await adapter.executeOrderBatch([plannedTrade({ orderType: 'limit', limitPrice: 201 })]);
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('ACCEPTED');
    const call = client.calls.find((c) => c.name === 'place_equity_order');
    expect(call?.arguments?.order_type).toBe('limit');
    expect(call?.arguments?.limit_price).toBe(201);
  });

  it('rejects a limit order explicitly when the tool only supports market orders', async () => {
    const client = new FakeClient([orderTool(false)]);
    client.handlers.set('place_equity_order', () => jsonResult({ status: 'ACCEPTED', order_id: 'B-100' }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    const results = await adapter.executeOrderBatch([plannedTrade({ orderType: 'limit', limitPrice: 201 })]);
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('REJECTED');
    expect(results[0].message).toMatch(/limit/i);
    expect(client.calls.filter((c) => c.name === 'place_equity_order')).toHaveLength(0);
  });

  it('still places market orders through a market-only tool', async () => {
    const client = new FakeClient([orderTool(false)]);
    client.handlers.set('place_equity_order', () => jsonResult({ status: 'ACCEPTED', order_id: 'B-100' }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    const results = await adapter.executeOrderBatch([plannedTrade({ orderType: 'market' })]);
    expect(results[0].status).toBe('ACCEPTED');
    const call = client.calls.find((c) => c.name === 'place_equity_order');
    expect(call?.arguments?.order_type).toBe('market');
    expect(call?.arguments?.limit_price).toBeUndefined();
  });
});

describe('UniversalMcpAdapter cost basis', () => {
  it('keeps cost basis when the server reports it, as a total or a per-share average', async () => {
    const client = new FakeClient([{ name: 'get_equity_positions' }, { name: 'get_portfolio' }]);
    client.handlers.set('get_equity_positions', () =>
      jsonResult({
        positions: [
          { symbol: 'AAPL', quantity: 10, lastPrice: 200, cost_basis: 1500 },
          { symbol: 'MSFT', quantity: 5, lastPrice: 100, average_cost: 80 },
          { symbol: 'SCHD', quantity: 2, lastPrice: 50 },
        ],
      }),
    );
    client.handlers.set('get_portfolio', () => jsonResult({ buying_power: 0, total_value: 0 }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    const snapshot = await adapter.fetchSnapshot();
    expect(snapshot.positions.find((p) => p.symbol === 'AAPL')?.costBasis).toBe(150);
    expect(snapshot.positions.find((p) => p.symbol === 'MSFT')?.costBasis).toBe(80);
    expect(snapshot.positions.find((p) => p.symbol === 'SCHD')?.costBasis).toBeUndefined();
  });
});
