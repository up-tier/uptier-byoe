import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { AccountSnapshot } from '../types/portfolio.js';
import type { BrokerConnectionConfig, IBrokerAdapter, MCPOrderResult } from '../types/broker.js';
import { CANCEL_ORDER_TOOL_CANDIDATES, isDryRunEnabled, OPEN_ORDER_TOOL_CANDIDATES, QUOTE_TOOL_CANDIDATES, type Quote } from '../types/broker.js';
import type { BrokerOrder } from '../types/orders.js';
import type { PlannedTrade } from '../types/rebalance.js';
import { inferTransport, validateMcpServer } from './mcpRegistry.js';
import { loadMcpEnv } from '../security/mcpEnvStore.js';
import { McpOAuthProvider } from '../security/mcpOAuthProvider.js';
import { ElectronStdioTransport } from './electronStdioTransport.js';
import {
  buildOrderArguments,
  chooseProp,
  extractCash,
  extractOrderArray,
  extractPositionArray,
  extractToolJson,
  isRecord,
  mapOrderResult,
  parseBrokerOrder,
  parsePosition,
  parseQuote,
  roundToCents,
} from './mcpResultParsing.js';
import type { McpToolDefinition, McpToolResult } from './mcpResultParsing.js';
export { parseBrokerOrder, parseQuote } from './mcpResultParsing.js';
export type { McpToolDefinition, McpToolResult } from './mcpResultParsing.js';

/**
 * Generic MCP broker adapter. It works for ANY registered MCP server:
 * tools are discovered at runtime with tools/list — no tool list is
 * hard-coded — and the server's own positions/balances/order tools are
 * used when present. Robinhood is the first registered server and Alpaca (hosted, paper) the
 * second, neither a special case: their official tools (Robinhood's
 * get_equity_positions, get_portfolio, place_equity_order, per Robinhood's
 * public tool list; Alpaca's get_account_info, get_all_positions, get_orders,
 * place_stock_order and cancel_order_by_id, per Alpaca's hosted MCP server)
 * are tried first, then generic fallbacks. A tool that a server does not
 * report in tools/list is reported missing by the capability check, never assumed.
 *
 * WARNING: orders placed through this adapter are real money when dry-run
 * is off. Dry-run is the default (see isDryRunEnabled): in dry-run mode
 * executeOrderBatch() returns simulated DRY_RUN results and never calls
 * an order tool. A server that accepts a real order is really trading
 * — for Robinhood, in the separate Agentic account; for Alpaca (hosted, paper), to the
 * paper account only, never live.
 * Rejections and
 * errors are propagated, never turned into a fake ACCEPTED.
 *
 * OAuth: servers with requiresAuth run the SDK's auth() flow before
 * connect(), using the loopback OAuth provider (PKCE + dynamic client
 * registration, sign-in on the server's own page). The transport's own
 * 401 handling cannot complete an interactive sign-in, so the adapter
 * pre-authenticates and only then connects the client.
 */

/** Maximum notional (USD) of a single order; larger orders are rejected in executeOneOrder. */
const MAX_ORDER_NOTIONAL_USD = 250000; export const MCP_REQUEST_TIMEOUT_MSEC = 120_000;

export interface McpClientLike {
  connect(transport: Transport, options?: { timeout?: number }): Promise<void>;
  listTools(params?: { cursor?: string }, options?: { timeout?: number }): Promise<{ tools: McpToolDefinition[] }>;
  callTool(args: { name: string; arguments?: Record<string, unknown> }): Promise<McpToolResult>;
  close(): Promise<void>; onerror?: (error: Error) => void; // The SDK forwards transport errors here; connect() records them.
}

export type McpAuthFn = (
  provider: OAuthClientProvider,
  options: { serverUrl: string; authorizationCode?: string },
) => Promise<'AUTHORIZED' | 'REDIRECT'>;

type McpAuthProviderFactory = (
  serverUrl: string,
  options?: { allowInteractiveAuth?: boolean },
) => OAuthClientProvider & {
  prepare?: () => Promise<void>;
  restoreTokens?: () => Promise<void>;
  pendingAuthorizationCode?: string;
};

export interface McpAdapterDeps {
  clientFactory?: (config: BrokerConnectionConfig) => McpClientLike;
  transportFactory?: (
    config: BrokerConnectionConfig,
    authProvider: OAuthClientProvider | undefined,
    env: Record<string, string>,
  ) => Promise<Transport>;
  authProviderFactory?: McpAuthProviderFactory;
  authFn?: McpAuthFn;
  envLoader?: (serverId: string) => Promise<Record<string, string> | null>;
}

const POSITION_TOOL_CANDIDATES = [
  'get_equity_positions',
  'get_all_positions',
  'get_positions',
  'list_positions',
  'get_equity_holdings',
  'account_positions',
];
const BALANCE_TOOL_CANDIDATES = [
  'get_portfolio',
  'get_balances',
  'get_accounts',
  'get_account_balances',
  'get_account',
  'get_account_info',
  'account_funds',
];
const ORDER_TOOL_CANDIDATES = [
  'place_equity_order',
  'place_stock_order',
  'place_order',
  'create_order',
  'submit_order',
  'trading_order_place',
  'sim_trade_input_order',
];

// Moomoo paper (SIMULATE) tools, from the Moomoo MCP docs (see mcpRegistry).
// In paper mode these are tried before the live tools above, so a Moomoo entry
// seeded with tradingMode 'paper' can only reach the SIMULATE account. The live
// tools are never preferred in paper mode, and the sim tools are never used in
// live mode. Tool names are from the docs, not a live tools/list (UNVERIFIED live).
const MOOMOO_PAPER_POSITION_TOOL_CANDIDATES = ['sim_trade_position_list'] as const;
const MOOMOO_PAPER_BALANCE_TOOL_CANDIDATES = ['sim_trade_cash_info'] as const;
const MOOMOO_PAPER_ORDER_TOOL_CANDIDATES = ['sim_trade_input_order'] as const;
const MOOMOO_PAPER_CANCEL_ORDER_TOOL_CANDIDATES = ['sim_trade_cancel_order'] as const;

function defaultClientFactory(): McpClientLike {
  return new Client(
    { name: 'uptier-byoe', version: '0.3.0' },
    { capabilities: {} }, // SDK 1.32.2 has no constructor requestTimeout: the 120 s timeout is passed per request in connect().
  ) as unknown as McpClientLike;
}

async function defaultTransportFactory(
  config: BrokerConnectionConfig,
  authProvider: OAuthClientProvider | undefined,
  env: Record<string, string>,
): Promise<Transport> {
  const transport = inferTransport(config);
  if (transport === 'stdio') {
    if (!config.command) throw new Error('No command configured for this stdio server.');
    // Stdio servers are spawned by Electron main, not by the renderer:
    // the SDK's own StdioClientTransport calls require('child_process')
    // at load time, which does not exist in the renderer. This transport
    // streams the server's stdin/stdout over the IPC bridge instead, so
    // the app keeps mounting and stdio servers actually connect. Outside
    // the desktop app there is no bridge, and start() throws a clear
    // error saying so.
    return new ElectronStdioTransport({
      command: config.command,
      args: config.args ?? [],
      env,
    });
  }
  if (!config.endpointUrl) throw new Error('No endpointUrl configured for this server.');
  const url = new URL(config.endpointUrl);
  if (transport === 'sse') return new SSEClientTransport(url, { authProvider });
  return new StreamableHTTPClientTransport(url, { authProvider });
}

export class UniversalMcpAdapter implements IBrokerAdapter {
  readonly name: string;
  private readonly config: BrokerConnectionConfig;
  private readonly deps: Required<McpAdapterDeps>;
  private client: McpClientLike | null = null;
  private transport: Transport | null = null;
  private tools: McpToolDefinition[] = [];
  private connected = false;
  private lastError: string | null = null; private lastTransportError: Error | null = null;

  constructor(config: BrokerConnectionConfig, deps: McpAdapterDeps = {}) {
    this.config = config;
    this.name = config.name;
    this.deps = {
      clientFactory: deps.clientFactory ?? defaultClientFactory,
      transportFactory: deps.transportFactory ?? defaultTransportFactory,
      authProviderFactory: deps.authProviderFactory ?? ((serverUrl: string, options?: { allowInteractiveAuth?: boolean }) => new McpOAuthProvider(serverUrl, options)),
      authFn: deps.authFn ?? auth,
      envLoader: deps.envLoader ?? loadMcpEnv,
    };
  }

  getConfig(): BrokerConnectionConfig {
    return this.config;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  /** True when dry-run mode is on for this server (the default). */
  isDryRun(): boolean {
    return isDryRunEnabled(this.config);
  }

  /** Order-tool names discovered on this server, if any. */
  getDiscoveredOrderTools(): string[] {
    return this.tools.map((tool) => tool.name).filter((name) => (ORDER_TOOL_CANDIDATES as readonly string[]).includes(name));
  }

  /** True when at least one order tool was discovered: the server can trade. */
  hasOrderTool(): boolean {
    return this.getDiscoveredOrderTools().length > 0;
  }

  getTools(): string[] {
    return this.tools.map((t) => t.name);
  }

  /**
   * Call any discovered tool by name (case-insensitive) and return its parsed
   * JSON result. This is the entry point for read-only data sources such as
   * the TickerInside ETF-holdings feed, which have no broker operations.
   * Connects first when needed; throws when the connection or the tool fails.
   */
  async callToolByName(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.connected) {
      const ok = await this.connect();
      if (!ok) {
        throw new Error(this.lastError ?? `Could not connect to ${this.config.name}.`);
      }
    }
    return this.callTool(name, args);
  }

  /**
   * Connect to the server. With `allowInteractiveAuth: false` (used by
   * auto-reconnect on launch) a server that needs an interactive OAuth
   * sign-in fails instead of opening the browser: only a stored token
   * (refreshed if needed) can authorize it.
   */
  async connect(options?: { allowInteractiveAuth?: boolean }): Promise<boolean> {
    this.lastError = null; this.lastTransportError = null;
    const problems = validateMcpServer(this.config);
    if (this.config.type !== 'mcp') problems.push('This adapter only connects MCP servers.');
    if (problems.length > 0) {
      this.lastError = problems.join(' ');
      return false;
    }
    try {
      const transportName = inferTransport(this.config);
      let authProvider: OAuthClientProvider | undefined;
      if (transportName !== 'stdio' && this.config.requiresAuth && this.config.purpose !== 'data-source') { // Data sources have no OAuth, even if a stale entry says requiresAuth.
        if (!this.config.endpointUrl) throw new Error('No endpointUrl configured for this server.');
        const provider = this.deps.authProviderFactory(this.config.endpointUrl, {
        allowInteractiveAuth: options?.allowInteractiveAuth ?? true,
      });
        if (provider.prepare) await provider.prepare();
        if (provider.restoreTokens) await provider.restoreTokens();
        let result = await this.deps.authFn(provider, { serverUrl: this.config.endpointUrl });
      if (result === 'REDIRECT' && options?.allowInteractiveAuth === false) {
        throw new Error(
          'Interactive OAuth sign-in is required for this server. Connect it manually from Broker Connections.',
        );
      }
        if (result === 'REDIRECT') {
          const code = provider.pendingAuthorizationCode;
          if (!code) {
            throw new Error('OAuth sign-in did not complete: no authorization code was received.');
          }
          result = await this.deps.authFn(provider, {
            serverUrl: this.config.endpointUrl,
            authorizationCode: code,
          });
        }
        if (result !== 'AUTHORIZED') {
          throw new Error('OAuth sign-in did not complete.');
        }
        authProvider = provider;
      }
      const env = transportName === 'stdio' ? (await this.deps.envLoader(this.config.id)) ?? {} : {};
      const transport = await this.deps.transportFactory(this.config, authProvider, env);
      const client = this.deps.clientFactory(this.config); client.onerror = (error) => { this.lastTransportError = error; };
      await client.connect(transport, { timeout: MCP_REQUEST_TIMEOUT_MSEC });
      const listed = await client.listTools(undefined, { timeout: MCP_REQUEST_TIMEOUT_MSEC });
      this.tools = listed.tools ?? [];
      this.client = client;
      this.transport = transport;
      this.connected = true;
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err); const transportError = this.lastTransportError as Error | null; if (transportError) this.lastError += ' Server output: ' + transportError.message.slice(0, 600);
      this.connected = false;
      await this.closeQuietly();
      return false;
    }
  }

  async disconnect(): Promise<void> {
    await this.closeQuietly();
    this.connected = false;
  }

  private async closeQuietly(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    this.tools = [];
    if (client) {
      try { await client.close(); } catch { /* already closed */ }
    }
    if (transport) {
      try { await transport.close(); } catch { /* already closed */ }
    }
  }

  private pickTool(candidates: readonly string[]): McpToolDefinition | undefined {
    for (const name of candidates) {
      const found = this.tools.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (found) return found;
    }
    return undefined;
  }

  /**
   * Pick a tool, preferring the paper (SIMULATE) variants while tradingMode is
   * 'paper'. In live mode only the base candidates are tried, so a live entry
   * never silently falls back to the paper tools.
   */
  private pickPaperAwareTool(
    base: readonly string[],
    paper: readonly string[],
  ): McpToolDefinition | undefined {
    return this.pickTool(this.config.tradingMode === 'paper' ? [...paper, ...base] : base);
  }

  private accountArgs(): Record<string, unknown> {
    return this.config.accountFilter ? { account_id: this.config.accountFilter } : {};
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.client) throw new Error('MCP adapter is not connected.');
    // A failed tool call is never retried, and never retried with empty
    // arguments: for a mutating tool (place/cancel order) a retry could
    // invoke the server with its defaults instead of the intended arguments.
    const result = await this.client.callTool({ name, arguments: args });
    if (result.isError) {
      throw new Error('Tool ' + name + ' failed.');
    }
    return extractToolJson(result);
  }

  async fetchSnapshot(): Promise<AccountSnapshot> {
    if (!this.connected) {
      const ok = await this.connect();
      if (!ok) {
        throw new Error(`MCP adapter is not connected: ${this.lastError ?? 'connect() failed'}`);
      }
    }
    const positionsTool = this.pickPaperAwareTool(POSITION_TOOL_CANDIDATES, MOOMOO_PAPER_POSITION_TOOL_CANDIDATES);
    if (!positionsTool) {
      throw new Error(
        `This MCP server does not expose a positions tool (looked for ${POSITION_TOOL_CANDIDATES.join(', ')}). Connect a server that can report positions, or import a CSV instead.`,
      );
    }
    const rawPositions = await this.callTool(positionsTool.name, this.accountArgs());
    const positions = extractPositionArray(rawPositions).map((raw, i) => parsePosition(raw, i));
    let settledCash = 0;
    let unsettledCash = 0;
    const balancesTool = this.pickPaperAwareTool(BALANCE_TOOL_CANDIDATES, MOOMOO_PAPER_BALANCE_TOOL_CANDIDATES);
    if (balancesTool) {
      try {
        const rawBalances = await this.callTool(balancesTool.name, this.accountArgs());
        const cash = extractCash(rawBalances, this.config.accountFilter);
        settledCash = cash.settled;
        unsettledCash = cash.unsettled;
      } catch (err) {
        throw new Error(
          `Could not read balances from ${balancesTool.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const totalInvestedEquity = roundToCents(positions.reduce((sum, p) => sum + p.currentValue, 0));
    const totalCash = roundToCents(settledCash + unsettledCash);
    const slug = this.config.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return {
      accountId: `mcp-${slug || 'server'}`,
      brokerName: this.config.name,
      accountType: 'Individual',
      settledCash: roundToCents(settledCash),
      unsettledCash: roundToCents(unsettledCash),
      cashSweeps: [],
      positions,
      totalCash,
      totalInvestedEquity,
      totalAccountValue: roundToCents(totalCash + totalInvestedEquity),
      lastUpdated: new Date().toISOString(),
    };
  }

  async executeOrderBatch(orders: PlannedTrade[], options?: { dryRun?: boolean }): Promise<MCPOrderResult[]> {
    if (this.config.purpose === 'data-source') {
      throw new Error(`${this.config.name} is a read-only data source and cannot place orders.`);
    }
    const dryRun = options?.dryRun ?? isDryRunEnabled(this.config);
    if (dryRun) {
      return orders.map((order, index) => ({
        orderId: `dry-run-${order.symbol}-${index}`,
        symbol: order.symbol,
        status: 'DRY_RUN',
        dryRun: true,
        message: `Dry run -- no order was placed for ${order.symbol} (${order.side} ${order.shares} shares). Turn dry-run off for this server to place a real order.`,
      }));
    }
    if (!this.connected) {
      const ok = await this.connect();
      if (!ok) {
        return orders.map((o) => ({
          orderId: '',
          symbol: o.symbol,
          status: 'REJECTED',
          message: `Not connected: ${this.lastError ?? 'connect() failed'}. No orders were placed.`,
        }));
      }
    }
    const orderTool = this.pickPaperAwareTool(ORDER_TOOL_CANDIDATES, MOOMOO_PAPER_ORDER_TOOL_CANDIDATES);
    if (!orderTool) {
      return orders.map((o) => ({
        orderId: '',
        symbol: o.symbol,
        status: 'REJECTED',
        message: `No order tool available on this MCP server (looked for ${ORDER_TOOL_CANDIDATES.join(', ')}). No orders were placed.`,
      }));
    }
    const results: MCPOrderResult[] = [];
    for (const order of orders) {
      results.push(await this.executeOneOrder(orderTool, order));
    }
    return results;
  }

  /**
   * Open orders at the broker. The tool is discovered at runtime from the
   * server's tools/list; the commonly cited name is get_equity_orders, but
   * no server is guaranteed to expose any open-orders tool. Throws when
   * none is found: callers must show "open orders unknown", never "none".
   */
  async fetchOpenOrders(): Promise<BrokerOrder[]> {
    if (!this.connected) {
      const ok = await this.connect();
      if (!ok) {
        throw new Error('Not connected: ' + (this.lastError ?? 'connect() failed') + '. Open orders are unknown.');
      }
    }
    const tool = this.pickTool(OPEN_ORDER_TOOL_CANDIDATES);
    if (!tool) {
      throw new Error('This MCP server does not expose an open-orders tool (looked for ' + OPEN_ORDER_TOOL_CANDIDATES.join(', ') + '). BYOE cannot confirm whether open orders exist; check the broker directly.');
    }
    const raw = await this.callTool(tool.name, this.accountArgs());
    return extractOrderArray(raw)
      .map((item) => parseBrokerOrder(item))
      .filter((order): order is BrokerOrder => order !== null);
  }

  async fetchQuote(symbol: string): Promise<Quote | null> {
    if (!this.connected) {
      await this.connect();
    }
    const tool = this.pickTool(QUOTE_TOOL_CANDIDATES);
    if (!tool) return null;
    const symbolProp = chooseProp(tool, ['symbols', 'symbol', 'ticker', 'tickers', 'instrument', 'code']);
    const args: Record<string, unknown> = { ...this.accountArgs() };
    if (symbolProp) {
      // Plural properties take a list of symbols; singular properties take one symbol.
      args[symbolProp] = symbolProp.endsWith('s') ? [symbol] : symbol;
    }
    try {
      const raw = await this.callTool(tool.name, args);
      return parseQuote(symbol, raw);
    } catch {
      // A failed quote must not block the order: the midpoint check reports it as unknown.
      return null;
    }
  }

  supportsQuotes(): boolean {
    return this.pickTool(QUOTE_TOOL_CANDIDATES) !== undefined;
  }

  supportsOpenOrders(): boolean {
    return this.tools.some((tool) => OPEN_ORDER_TOOL_CANDIDATES.includes(tool.name));
  }

  supportsCancelOrder(): boolean {
    return this.tools.some((tool) => CANCEL_ORDER_TOOL_CANDIDATES.includes(tool.name));
  }

  /**
   * Cancels one broker order. Only call after explicit user confirmation;
   * BYOE never auto-cancels, and never cancels an external order without
   * that confirmation. The next open-orders sync confirms the cancellation.
   */
  async cancelOrder(brokerOrderId: string): Promise<boolean> {
    if (!this.connected) {
      const ok = await this.connect();
      if (!ok) {
        throw new Error('Not connected: ' + (this.lastError ?? 'connect() failed') + '. The order was not cancelled.');
      }
    }
    const tool = this.pickPaperAwareTool(CANCEL_ORDER_TOOL_CANDIDATES, MOOMOO_PAPER_CANCEL_ORDER_TOOL_CANDIDATES);
    if (!tool) {
      throw new Error('This MCP server does not expose a cancel-order tool (looked for ' + CANCEL_ORDER_TOOL_CANDIDATES.join(', ') + ').');
    }
    const idProp = chooseProp(tool, ['order_id', 'orderId', 'id', 'order_number']) ?? 'order_id';
    const args: Record<string, unknown> = { [idProp]: brokerOrderId };
    if (this.config.accountFilter) {
      const accountProp = chooseProp(tool, ['account_id', 'account', 'acc_id']);
      if (accountProp) args[accountProp] = this.config.accountFilter;
    }
    const raw = await this.callTool(tool.name, args);
    if (isRecord(raw)) {
      const success = raw.success;
      if (typeof success === 'boolean') return success;
      const status = raw.status;
      if (typeof status === 'string') {      if (/fail|error|reject/i.test(status)) return false;      return /cancel/i.test(status);    }
    }
    if (typeof raw === 'string') {
      if (/fail|error|reject/i.test(raw)) return false;
      return /cancel/i.test(raw);
    }
    // An ambiguous response (no success flag, no recognisable status) is not
    // a cancellation: report it as not cancelled so the caller re-checks.
    return false;
  }

  private async executeOneOrder(tool: McpToolDefinition, order: PlannedTrade): Promise<MCPOrderResult> {
    const rejected = (message: string): MCPOrderResult => ({
      orderId: '',
      symbol: order.symbol,
      status: 'REJECTED',
      message,
    });
    if (!order.symbol || !order.symbol.trim()) return rejected('Order has no symbol.');
    if (!Number.isFinite(order.shares) || order.shares <= 0) {
      return rejected(`Invalid share quantity for ${order.symbol}: ${order.shares}.`);
    }
    if (order.side !== 'BUY' && order.side !== 'SELL') {
      return rejected(`Invalid side for ${order.symbol}: ${order.side}.`);
    }
      // Symbols are validated with a strict ticker pattern so a malformed or
  // injected symbol can never reach the broker tool.
  const symbol = order.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,12}([.-][A-Z0-9]{1,4})?$/.test(symbol)) {
    return rejected('Invalid symbol for order: ' + order.symbol + '.');
  }
  // Cap the notional of a single order so a decimal slip or a bad plan
  // cannot place an outsized order. The cap is per order, not per day.
  // The declared notionalValue is never trusted on its own: the cap is
  // checked against the LARGER of the declared notional and
  // shares x price, so an understated notionalValue (e.g. in a
  // hand-edited backup) cannot understate the check.
  const declaredNotional =
    Number.isFinite(order.notionalValue) && order.notionalValue > 0 ? order.notionalValue : 0;
  const computedNotional = order.shares * (order.limitPrice ?? order.estimatedPrice);
  const notional = Math.max(declaredNotional, Number.isFinite(computedNotional) ? computedNotional : 0);
  if (Number.isFinite(notional) && notional > MAX_ORDER_NOTIONAL_USD) {
    return rejected(
      'Order notional USD ' +
        notional.toFixed(2) +
        ' for ' +
        order.symbol +
        ' exceeds the per-order cap of USD ' +
        MAX_ORDER_NOTIONAL_USD +
        '. Split the order and re-plan.',
    );
  }
  // A limit price far from the estimated price at plan time is almost
  // certainly a fat-finger or stale-plan error: reject it outright. The
  // 25% band is far wider than the midpoint confirmation (>5%), so it
  // only catches gross errors.
  if (order.orderType === 'limit' && order.limitPrice !== undefined && order.limitPrice !== null) {
    if (!Number.isFinite(order.limitPrice) || order.limitPrice <= 0) {
      return rejected('Invalid limit price for ' + order.symbol + ': ' + order.limitPrice + '.');
    }
    if (Number.isFinite(order.estimatedPrice) && order.estimatedPrice > 0) {
      const deviation = Math.abs(order.limitPrice - order.estimatedPrice) / order.estimatedPrice;
      if (deviation > 0.25) {
        return rejected(
          'Limit price USD ' +
            order.limitPrice +
            ' for ' +
            order.symbol +
            ' is more than 25% away from the estimated price USD ' +
            order.estimatedPrice +
            '; check the price and re-plan.',
        );
      }
    }
  }
    if (!Number.isInteger(order.shares) && !order.isFractional && !this.config.supportsFractional) {
      return rejected(
        `${order.symbol}: ${order.shares} shares is fractional, but ${this.config.name} is configured for whole shares only.`,
      );
    }
    // A limit order the tool cannot express fails this order explicitly (REJECTED) instead of failing the whole batch or silently becoming a market order.
  let args: Record<string, unknown>;
  try {
    args = buildOrderArguments(tool, order, this.config.accountFilter);
  } catch (err) {
    return rejected(err instanceof Error ? err.message : 'Could not build order arguments.');
  }
  let raw: unknown;
  try {
      raw = await this.callTool(tool.name, args);
    } catch (err) {
      return {
        orderId: '',
        symbol: order.symbol,
        status: 'FAILED',
        message: err instanceof Error ? err.message : String(err),
      };
    }
    return mapOrderResult(raw, order);
  }
}
