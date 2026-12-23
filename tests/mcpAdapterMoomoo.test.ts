import { describe, expect, it } from 'vitest';
import {
  UniversalMcpAdapter,
  type McpToolDefinition,
  type McpToolResult,
} from '../src/core/broker/mcpAdapter.js';
import { createMoomooRegistration } from '../src/core/broker/mcpRegistry.js';
import {
  getTradingCapability,
  type BrokerConnectionConfig,
  type PlannedTrade,
} from '../src/core/types/broker.js';

const jsonResult = (value: unknown): McpToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

type Handler = (args: Record<string, unknown>) => McpToolResult;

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

// The tool names and parameter names below come from the official Moomoo
// MCP docs (https://open.moomoo.com/mcp-docs/available-tools), not from a
// live tools/list call: no live Moomoo sign-in has been done. The adapter
// only ever calls tools the server lists at runtime, so these fakes stand
// in for whatever the live server reports. The sim tool's parameter names
// are assumed to mirror trading_order_place — the docs list the tool name
// but not its schema — and the first live connect must confirm them.
const tradingOrderPlaceTool = (): McpToolDefinition => ({
  name: 'trading_order_place',
  description: 'Place a live trading order.',
  inputSchema: {
    type: 'object',
    properties: {
      acc_id: { type: 'string' },
      code: { type: 'string' },
      side: { type: 'string', enum: ['BUY', 'SELL', 'SELL_SHORT', 'BUY_BACK'] },
      order_type: { type: 'string', enum: ['LIMIT', 'MARKET', 'AUCTION', 'AUCTION_LIMIT'] },
      order_size: { type: 'number' },
      order_price: { type: 'number' },
    },
    required: ['acc_id', 'code', 'side', 'order_type', 'order_size'],
  },
});

const simTradeInputOrderTool = (): McpToolDefinition => ({
  name: 'sim_trade_input_order',
  description: 'Place a SIMULATE (paper) trading order.',
  inputSchema: {
    type: 'object',
    properties: {
      acc_id: { type: 'string' },
      code: { type: 'string' },
      side: { type: 'string', enum: ['BUY', 'SELL', 'SELL_SHORT', 'BUY_BACK'] },
      order_type: { type: 'string', enum: ['LIMIT', 'MARKET', 'AUCTION', 'AUCTION_LIMIT'] },
      order_size: { type: 'number' },
      order_price: { type: 'number' },
    },
    required: ['acc_id', 'code', 'side', 'order_type', 'order_size'],
  },
});

const moomooTools = (includeOrder = true): McpToolDefinition[] => {
  const tools: McpToolDefinition[] = [
    { name: 'sim_trade_account_list', description: 'List SIMULATE accounts.', inputSchema: { type: 'object', properties: {} } },
    { name: 'sim_trade_position_list', description: 'List SIMULATE positions.', inputSchema: { type: 'object', properties: {} } },
    { name: 'sim_trade_cash_info', description: 'SIMULATE cash info.', inputSchema: { type: 'object', properties: {} } },
    { name: 'sim_trade_history_order_list', description: 'SIMULATE order history.', inputSchema: { type: 'object', properties: {} } },
    { name: 'sim_trade_max_buy_sell', description: 'SIMULATE max buy/sell.', inputSchema: { type: 'object', properties: {} } },
    { name: 'sim_trade_cancel_order', description: 'Cancel a SIMULATE order.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } } } },
    { name: 'account_positions', description: 'Live account positions.', inputSchema: { type: 'object', properties: {} } },
    { name: 'account_funds', description: 'Live account funds.', inputSchema: { type: 'object', properties: {} } },
    { name: 'account_orders_active', description: 'Active live orders.', inputSchema: { type: 'object', properties: {} } },
    { name: 'account_orders_history', description: 'Order history.', inputSchema: { type: 'object', properties: {} } },
    { name: 'trading_order_cancel', description: 'Cancel a live order.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } } } },
    { name: 'quote_stock_quote', description: 'Stock quote.', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } },
    { name: 'quote_market_snapshot', description: 'Market snapshot.', inputSchema: { type: 'object', properties: {} } },
  ];
  if (includeOrder) tools.push(simTradeInputOrderTool(), tradingOrderPlaceTool());
  return tools;
};

const moomooClient = (tools: McpToolDefinition[], handlers: Record<string, Handler>) => {
  const client = new FakeClient(tools);
  for (const [name, handler] of Object.entries(handlers)) client.handlers.set(name, handler);
  return client;
};

const moomooConfig = (overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig => ({
  ...createMoomooRegistration(),
  dryRun: false,
  ...overrides,
});

const makeAdapter = (client: FakeClient, config: BrokerConnectionConfig = moomooConfig()) =>
  new UniversalMcpAdapter(config, {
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

const plannedTrade = (overrides: Partial<PlannedTrade> = {}): PlannedTrade => ({
  id: 'trade-1',
  symbol: 'AAPL',
  side: 'BUY',
  shares: 2,
  notionalValue: 300,
  estimatedPrice: 150,
  orderType: 'limit',
  currentWeight: 0,
  projectedWeight: 0.1,
  reason: 'rebalance',
  isFractional: false,
  status: 'PENDING',
  ...overrides,
});

describe('Moomoo MCP adapter (runtime tool discovery)', () => {
  it('discovers the documented Moomoo tools at runtime and reports trading capability', async () => {
    const client = moomooClient(moomooTools(), {});
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    expect(adapter.getDiscoveredOrderTools()).toEqual(
      expect.arrayContaining(['sim_trade_input_order', 'trading_order_place']),
    );
    const capability = getTradingCapability(adapter.getDiscoveredOrderTools());
    expect(capability.canTrade).toBe(true);
    expect(capability.isReadOnly).toBe(false);
    // getDiscoveredOrderTools lists order tools only, so open-order and
    // cancel capability are proven by the fetchOpenOrders and cancelOrder
    // tests below, not by this capability object.
  });

  it('prefers the SIMULATE tools for snapshots in paper mode and never calls the live tools', async () => {
    const client = moomooClient(moomooTools(), {
      sim_trade_position_list: () =>
        jsonResult([{ code: 'AAPL', qty: 2, current_price: 200, market_value: 400, cost_basis: 300 }]),
      sim_trade_cash_info: () => jsonResult({ cash: 5000 }),
      account_positions: () => jsonResult([{ code: 'MSFT', qty: 5, current_price: 100, market_value: 500 }]),
      account_funds: () => jsonResult({ cash: 7000 }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const snapshot = await adapter.fetchSnapshot();
    // Live Moomoo codes carry a market prefix (US.AAPL); the fake uses a
    // bare code, and the first live connect must check whether the server
    // accepts and returns bare tickers.
    expect(snapshot.positions).toEqual([
      expect.objectContaining({ symbol: 'AAPL', quantity: 2, currentValue: 400 }),
    ]);
    expect(snapshot.totalCash).toBe(5000);
    expect(client.calls.map((call) => call.name)).not.toContain('account_positions');
    expect(client.calls.map((call) => call.name)).not.toContain('account_funds');
  });

  it('uses the live tools for snapshots in live mode and never calls the sim tools', async () => {
    const client = moomooClient(moomooTools(), {
      sim_trade_position_list: () =>
        jsonResult([{ code: 'AAPL', qty: 2, current_price: 200, market_value: 400 }]),
      sim_trade_cash_info: () => jsonResult({ cash: 5000 }),
      account_positions: () =>
        jsonResult([{ code: 'MSFT', qty: 5, current_price: 100, market_value: 500, cost_basis: 450 }]),
      account_funds: () => jsonResult({ cash: 7000 }),
    });
    const adapter = makeAdapter(client, moomooConfig({ tradingMode: 'live' }));
    expect(await adapter.connect()).toBe(true);
    const snapshot = await adapter.fetchSnapshot();
    expect(snapshot.positions).toEqual([
      expect.objectContaining({ symbol: 'MSFT', quantity: 5, currentValue: 500 }),
    ]);
    expect(snapshot.totalCash).toBe(7000);
    expect(client.calls.map((call) => call.name)).not.toContain('sim_trade_position_list');
    expect(client.calls.map((call) => call.name)).not.toContain('sim_trade_cash_info');
  });

  it('fetches open orders through account_orders_active', async () => {
    const client = moomooClient(moomooTools(), {
      account_orders_active: () =>
        jsonResult({
          orders: [
            {
              order_id: 'ord-9',
              code: 'AAPL',
              side: 'BUY',
              order_size: 2,
              status: 'open',
              order_type: 'LIMIT',
              order_price: 150,
            },
          ],
        }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const orders = await adapter.fetchOpenOrders();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toEqual(
      expect.objectContaining({ brokerOrderId: 'ord-9', symbol: 'AAPL', quantity: 2 }),
    );
    // The adapter passes the server's status through unchanged (the
    // Alpaca test does the same); callers normalize the case.
    expect(String(orders[0].status).toUpperCase()).toBe('OPEN');
  });

  it('places a paper limit order through sim_trade_input_order with Moomoo parameter names', async () => {
    const client = moomooClient(moomooTools(), {
      sim_trade_input_order: () =>
        jsonResult({ order_id: 'sim-1', code: 'AAPL', side: 'BUY', order_size: 2, status: 'accepted' }),
      trading_order_place: () =>
        jsonResult({ order_id: 'live-1', code: 'AAPL', side: 'BUY', order_size: 2, status: 'accepted' }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const [result] = await adapter.executeOrderBatch([
      plannedTrade({ orderType: 'limit', limitPrice: 150 }),
    ]);
    expect(result.status).toBe('ACCEPTED');
    expect(result.orderId).toBe('sim-1');
    const call = client.calls.find((item) => item.name === 'sim_trade_input_order');
    expect(call?.arguments).toMatchObject({
      code: 'AAPL',
      order_size: 2,
      side: 'BUY',
      order_type: 'LIMIT',
      order_price: 150,
    });
    expect(client.calls.map((item) => item.name)).not.toContain('trading_order_place');
  });

  it('places a live limit order through trading_order_place in live mode', async () => {
    const client = moomooClient(moomooTools(), {
      sim_trade_input_order: () =>
        jsonResult({ order_id: 'sim-1', code: 'AAPL', side: 'BUY', order_size: 2, status: 'accepted' }),
      trading_order_place: () =>
        jsonResult({ order_id: 'live-1', code: 'AAPL', side: 'BUY', order_size: 2, status: 'accepted' }),
    });
    const adapter = makeAdapter(client, moomooConfig({ tradingMode: 'live' }));
    expect(await adapter.connect()).toBe(true);
    const [result] = await adapter.executeOrderBatch([
      plannedTrade({ orderType: 'limit', limitPrice: 150 }),
    ]);
    expect(result.status).toBe('ACCEPTED');
    expect(result.orderId).toBe('live-1');
    const call = client.calls.find((item) => item.name === 'trading_order_place');
    expect(call?.arguments).toMatchObject({
      code: 'AAPL',
      order_size: 2,
      side: 'BUY',
      order_type: 'LIMIT',
      order_price: 150,
    });
    expect(client.calls.map((item) => item.name)).not.toContain('sim_trade_input_order');
  });

  it('dry-runs with the seed default on and places nothing', async () => {
    const client = moomooClient(moomooTools(), {
      sim_trade_input_order: () =>
        jsonResult({ order_id: 'sim-1', code: 'AAPL', side: 'BUY', order_size: 2, status: 'accepted' }),
    });
    const adapter = makeAdapter(client, moomooConfig({ dryRun: true }));
    expect(await adapter.connect()).toBe(true);
    const [result] = await adapter.executeOrderBatch([plannedTrade()]);
    expect(result.status).toBe('DRY_RUN');
    expect(client.calls.map((item) => item.name)).not.toContain('sim_trade_input_order');
  });

  it('cancels a paper order through sim_trade_cancel_order', async () => {
    const client = moomooClient(moomooTools(), {
      sim_trade_cancel_order: () => jsonResult({ order_id: 'ord-9', status: 'cancelled' }),
      trading_order_cancel: () => jsonResult({ order_id: 'ord-9', status: 'cancelled' }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    expect(await adapter.cancelOrder('ord-9')).toBe(true);
    const call = client.calls.find((item) => item.name === 'sim_trade_cancel_order');
    expect(call?.arguments).toMatchObject({ order_id: 'ord-9' });
    expect(client.calls.map((item) => item.name)).not.toContain('trading_order_cancel');
  });

  it('fetches a quote through quote_stock_quote', async () => {
    const client = moomooClient(moomooTools(), {
      quote_stock_quote: () => jsonResult({ code: 'AAPL', last_price: 210 }),
    });
    const adapter = makeAdapter(client);
    expect(await adapter.connect()).toBe(true);
    const quote = await adapter.fetchQuote('AAPL');
    expect(quote).toMatchObject({ symbol: 'AAPL', bid: null, ask: null, last: 210 });
    expect(client.calls[0].arguments).toMatchObject({ code: 'AAPL' });
  });

  it('is read-only when no order tool is listed', async () => {
    const client = moomooClient(moomooTools(false), {});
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
