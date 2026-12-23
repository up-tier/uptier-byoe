import { describe, expect, it } from 'vitest';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  UniversalMcpAdapter,
  type McpClientLike,
  type McpToolDefinition,
  type McpToolResult,
} from '../src/core/broker/mcpAdapter.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';

/**
 * F5: the executor's per-order cap is checked against the LARGER of the
 * declared notionalValue and shares x price, so an understated
 * notionalValue cannot understate the cap.
 */

function jsonResult(value: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false };
}

class FakeClient implements McpClientLike {
  tools: McpToolDefinition[];
  calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
  handlers = new Map<string, (args: Record<string, unknown>) => McpToolResult>();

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

  async close(): Promise<void> {}
}

const orderTool: McpToolDefinition = {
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

function makeAdapter(client: FakeClient): UniversalMcpAdapter {
  const config: BrokerConnectionConfig = {
    id: 'robinhood-mcp',
    name: 'Robinhood',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    requiresAuth: true,
    supportsFractional: true,
    isActive: true,
    dryRun: false,
  };
  return new UniversalMcpAdapter(config, {
    clientFactory: () => client,
    transportFactory: async () => ({ close: async () => {} }) as unknown as Transport,
    authProviderFactory: () => ({ prepare: async () => 'http://127.0.0.1:1/callback', restoreTokens: async () => {}, pendingAuthorizationCode: 'code-123' }) as never,
    authFn: async () => 'AUTHORIZED' as const,
    envLoader: async () => ({}),
  });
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

describe('F5: executor cap uses max(declared notional, shares x price)', () => {
  it('rejects an order whose declared notional understates shares x price', async () => {
    const client = new FakeClient([orderTool]);
    client.handlers.set('place_equity_order', () => jsonResult({ status: 'ACCEPTED', order_id: 'B-1' }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    // Declared notional says $100, but 2,000 shares at $200 is $400,000:
    // over the $250,000 cap, and it must be rejected before any tool call.
    const results = await adapter.executeOrderBatch([
      plannedTrade({ shares: 2000, notionalValue: 100, estimatedPrice: 200, orderType: 'market' }),
    ]);
    expect(results[0].status).toBe('REJECTED');
    expect(results[0].message).toMatch(/per-order cap/);
    expect(client.calls.filter((c) => c.name === 'place_equity_order')).toHaveLength(0);
  });

  it('still places an order that is under the cap on both measures', async () => {
    const client = new FakeClient([orderTool]);
    client.handlers.set('place_equity_order', () => jsonResult({ status: 'ACCEPTED', order_id: 'B-2' }));
    const adapter = makeAdapter(client);
    await adapter.connect();
    const results = await adapter.executeOrderBatch([
      plannedTrade({ shares: 100, notionalValue: 20_000, estimatedPrice: 200, orderType: 'market' }),
    ]);
    expect(results[0].status).toBe('ACCEPTED');
    expect(client.calls.filter((c) => c.name === 'place_equity_order')).toHaveLength(1);
  });
});
