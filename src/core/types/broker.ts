import type { BrokerOrder } from './orders.js';
import type { AccountSnapshot } from './portfolio.js';
import type { PlannedTrade } from './rebalance.js';

/** Transport a registered MCP server speaks. */
export type McpTransport = 'streamable-http' | 'sse' | 'stdio';

/** Runtime connection status of a registered MCP server. */
export type McpConnectionStatus = 'connected' | 'disconnected' | 'error';

/**
 * One registered MCP server (the MCP registry entry) — also the
 * configuration a broker adapter is built from. BrokerConnectionConfig is
 * the single shape for registrations: there is no second, parallel
 * registration type. `csv-fallback` entries (CSV import) share the shape
 * but never carry transport/endpointUrl/command.
 *
 * Environment variables for stdio servers are NOT stored on this object:
 * they live only in the secure env store
 * (src/core/security/mcpEnvStore.ts) and are supplied to the adapter
 * at connect time. Never persist plaintext secrets in localStorage.
 */
type FirstConnectReconcileStatus =
  | 'pending'
  | 'ready'
  | 'dismissed'
  | 'applied'
  | 'error'
  | 'skipped';

interface FirstConnectReconcileState {
  status: FirstConnectReconcileStatus;
  /** ISO timestamp of the last first-connect reconcile attempt or outcome. */
  at?: string | null;
  /** Error message when status is 'error'. */
  error?: string | null;
}

export interface BrokerConnectionConfig {
  id: string;
  name: string;
  type: 'mcp' | 'csv-fallback';
  /**
   * What the entry is for. 'broker' (the default when omitted) is a trading
   * account a strategy can be assigned to. 'data-source' is a read-only data
   * provider - for example the TickerInside ETF-holdings feed - that can never
   * be assigned to a strategy, never places orders, and never gets dry-run /
   * first-order confirmation UI.
   */
  purpose?: 'broker' | 'data-source';
  /** Transport for MCP servers. Inferred when omitted: 'stdio' when a
   *  command is present, otherwise 'streamable-http'. */
  transport?: McpTransport;
  /** Streamable HTTP or SSE endpoint, e.g.
   *  https://agent.robinhood.com/mcp/trading */
  endpointUrl?: string;
  /** Command for stdio servers, e.g. `npx` or `uvx`. */
  command?: string;
  /** Arguments for a stdio command. */
  args?: string[];
  /** Optional account filter, passed to position/balance tools that
   *  accept one. Empty means "all accounts the server exposes". */
  accountFilter?: string;
  /** Free-form note shown in the registry, e.g. what the server is for. */
  notes?: string;
  /** True when the server requires an OAuth sign-in before tools can be
   *  called (Robinhood does). Defaults to false. */
  requiresAuth?: boolean;
  supportsFractional: boolean;
  /** Dry-run / read-only order mode. True, or unset (treated as true), means executeOrderBatch() must NOT call any order tool. New entries default to dry-run ON; the user must explicitly set this to false for a real order. */
  dryRun?: boolean;
  /** True once the user has confirmed the first real (non-dry-run) order for this server. Persisted. */
  tradingConfirmed?: boolean;

  /** Paper or live trading mode, when the broker distinguishes them. Alpaca seeds 'paper';
   * Robinhood has no paper/live distinction and leaves this unset. This is a UI label:
 *  Moomoo seeds 'paper': paper mode uses the SIMULATE (paper) account tools
 *  (sim_trade_*), live mode the trading_* / account_* tools.
   * the server itself follows its own env vars (for Alpaca, ALPACA_PAPER_TRADE), so
   * keep the two in agreement when opting into live. */
  tradingMode?: 'paper' | 'live';
  /** ISO timestamp of the last successful snapshot sync, if any. Absent = never synced. */
  lastSyncAt?: string | null;
  /** Message from the last failed connect / snapshot, if any. */
  lastSyncError?: string | null;
  /** Account the last snapshot actually came from (snapshot.accountId), if any. */
  lastSnapshotAccountId?: string | null;
  /** Broker/account name the last snapshot actually came from (snapshot.brokerName), if any. */
  lastSnapshotAccountName?: string | null;
  /** Order-tool names discovered on the last successful connect, if any. */
  discoveredOrderTools?: string[];
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
  /** ISO timestamp of the last successful connection, if any. */
  lastConnected?: string;
  /**
   * Reconnect this server automatically when the app starts, if it was
   * connected when the app last ran. Defaults to on when unset and the
   * server has connected before (lastConnected is set); a deliberate
   * Disconnect turns it off. Toggle per server in the Broker tab.
   */
  reconnectOnLaunch?: boolean;
  /**
   * Auto-reconcile on the first successful MCP connect. Defaults to on when
   * unset; turn it off per server in the Broker tab.
   */
  autoReconcileOnFirstConnect?: boolean;
  /** Outcome of the first-connect auto-reconcile for this server, if any. */
  firstConnectReconcile?: FirstConnectReconcileState;
}

export interface MCPOrderResult {
  orderId: string;
  symbol: string;
  status: 'ACCEPTED' | 'REJECTED' | 'FAILED' | 'DRY_RUN';
  /** True for simulated results: no order tool was called and nothing was placed. */
  dryRun?: boolean;
  filledQuantity?: number;
  message?: string;
}

export interface IBrokerAdapter {
  name: string;
  connect(): Promise<boolean>;
  disconnect(): Promise<void>;
  fetchSnapshot(): Promise<AccountSnapshot>;
  executeOrderBatch(orders: PlannedTrade[]): Promise<MCPOrderResult[]>;
  /**
   * Open orders at the broker, discovered at runtime. Throws when the
   * connected server exposes no open-orders tool: callers must surface
   * that as "unknown", never as "no open orders".
   */
  fetchOpenOrders(): Promise<BrokerOrder[]>;
  /** The current bid/ask quote, or null when the broker exposes no quote tool (or the fetch fails). */
  fetchQuote(symbol: string): Promise<Quote | null>;
  /** True when the connected broker exposes a quote tool. */
  supportsQuotes(): boolean;
  /** True when the connected server exposes an open-orders tool. */
  supportsOpenOrders(): boolean;
  /** True when the connected server exposes a cancel-order tool. */
  supportsCancelOrder(): boolean;
  /**
   * Cancels one broker order. Only call after explicit user confirmation;
   * BYOE never auto-cancels, and never cancels an external order without
   * that confirmation. Throws when no cancel tool is exposed.
   */
  cancelOrder(brokerOrderId: string): Promise<boolean>;
}

/** Order-tool names an MCP broker server may expose. Keep in sync with mcpAdapter. */
/**
 * Candidate names for the broker's open-orders tool, tried in order at
 * runtime via tools/list. These are candidates only: no server is
 * guaranteed to expose any of them (the Robinhood MCP server is cited as
 * exposing get_equity_orders, but that has not been verified live).
 */
export const OPEN_ORDER_TOOL_CANDIDATES = [
  'get_equity_orders',
  'get_orders',
  'list_orders',
  'get_open_orders',
  'account_orders_active',
];

/** Candidate names for the broker's cancel-order tool, tried in order at runtime. */
export const CANCEL_ORDER_TOOL_CANDIDATES = [
  'cancel_equity_order',
  'cancel_order_by_id',
  'cancel_order',
  'cancel_open_order',
  'trading_order_cancel',
  'sim_trade_cancel_order',
];

/** A bid/ask quote for one symbol, from the broker's quote tool (if it has one). */
export interface Quote {
  symbol: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  asOf?: string | null;
}

/** Quote-tool names, tried in order at runtime. Alpaca v2 exposes get_stock_latest_quote; the older get_latest_stock_quote / get_stock_quote names are kept for other servers. */
export const QUOTE_TOOL_CANDIDATES = ['get_equity_quotes', 'get_stock_latest_quote', 'get_stock_quotes', 'get_stock_snapshot', 'get_quote', 'get_quotes', 'quote', 'quote_stock_quote', 'quote_market_snapshot', 'get_latest_stock_quote', 'get_stock_quote'];

const ORDER_TOOL_CANDIDATES = [
  'place_equity_order',
  'place_stock_order',
  'place_order',
  'create_order',
  'submit_order',
  'trading_order_place',
  'sim_trade_input_order',
] as const;

/** Dry-run is ON unless the entry explicitly opts out (dryRun: false). */
export function isDryRunEnabled(config: Partial<BrokerConnectionConfig> | null | undefined): boolean {
  return config?.dryRun !== false;
}

export interface TradingCapability {
  /** True when at least one order tool was discovered on the server. */
  canTrade: boolean;
  /** Discovered order-tool names (subset of the tools the server exposed). */
  orderTools: string[];
  /** True when no order tool was discovered: the server is read-only. */
  isReadOnly: boolean;
  /** Human-readable explanation for the UI. */
  reason: string;
  /** True when the server exposes a tool that lists open orders. */
  canFetchOpenOrders: boolean;
  /** True when the server exposes a tool that cancels an order. */
  canCancelOrders: boolean;
}

/** Derive trading capability from the tool names discovered on a server. */
export function getTradingCapability(discoveredTools: string[] | undefined | null): TradingCapability {
  const orderTools = (discoveredTools ?? []).filter((name) =>
    (ORDER_TOOL_CANDIDATES as readonly string[]).includes(name),
  );
  const canTrade = orderTools.length > 0;
  return {
    canTrade,
    orderTools,
    isReadOnly: !canTrade,
    reason: canTrade
      ? 'Can trade: order tool(s) ' + orderTools.join(', ') + ' discovered on this server.'
      : 'Read-only: no order tool (for example place_equity_order) was discovered on this server, so no order can be placed through it.',
    canFetchOpenOrders: (discoveredTools ?? []).some((tool) => OPEN_ORDER_TOOL_CANDIDATES.includes(tool)),
    canCancelOrders: (discoveredTools ?? []).some((tool) => CANCEL_ORDER_TOOL_CANDIDATES.includes(tool)),
  };
}

/** True when the entry is a read-only data source, not a trading account. */
export function isDataSourceConnection(config: BrokerConnectionConfig): boolean {
  return config.purpose === 'data-source';
}

/**
 * True when the entry may be assigned to a strategy (sleeve) as its broker.
 * A data source holds no account and cannot trade, so it is never assignable.
 */
export function canBeStrategyBroker(config: BrokerConnectionConfig): boolean {
  return config.purpose !== 'data-source';
}
