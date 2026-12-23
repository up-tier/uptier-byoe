/**
 * Pure parsing of MCP tool results: quotes, positions, balances, orders.
 * Extracted from mcpAdapter.ts so the adapter file stays focused on the
 * UniversalMcpAdapter class and the transport setup. Nothing here talks
 * to a broker; every function takes a raw tool result and returns typed data.
 */

import type { MCPOrderResult, Quote } from '../types/broker.js';
import type { BrokerOrder } from '../types/orders.js';
import type { PositionHolding } from '../types/portfolio.js';
import type { PlannedTrade } from '../types/rebalance.js';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, unknown>;
    required?: string[];
  };
}

export interface McpToolResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export function roundToCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function toolText(result: McpToolResult): string {
  return (result.content ?? [])
    .filter((c) => c.type === 'text' && c.text)
    .map((c) => c.text as string)
    .join('\n');
}

export function extractToolJson(result: McpToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = toolText(result).trim();
  if (!text) throw new Error('Tool returned an empty result.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Tool returned a result that could not be parsed as JSON.');
  }
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (value === null || value === undefined || value === '') continue;
    const num = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractPositionArray(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter(isRecord);
  }
  if (isRecord(raw)) {
    for (const key of ['positions', 'equity_positions', 'holdings', 'data', 'items', 'results', 'result']) {
      if (Array.isArray(raw[key])) return (raw[key] as unknown[]).filter(isRecord); if (isRecord(raw[key]) && Array.isArray(raw[key].result)) return (raw[key].result as unknown[]).filter(isRecord); // Unwrap { data: { result: [...] } } (Alpaca envelope).
    }
    if (raw.symbol || raw.instrument || raw.ticker) return [raw];
  }
  throw new Error('Positions tool did not return a list of positions.');
}

/** Parses one broker open-order record. Returns null when the record has no usable order id, symbol, side or quantity. */
/**
 * Parse a quote out of a quote tool's JSON result, which may be a flat
 * object ({ bid_price, ask_price, ... }), a per-symbol map
 * ({ AAPL: { bid_price, ask_price, ... } }), an array of quote objects, or
 * nested under a container key (quotes / data / results / items / quote / latestQuote / latestTrade).
 * Returns null when the result has no usable quote for the symbol.
 */
export function parseQuote(symbol: string, raw: unknown): Quote | null {
  const entry = findQuoteEntry(symbol, raw);
  if (!entry) return null;
  // Alpaca's latest quote uses the short keys ap (ask price) and bp (bid price).
  const bid = pickNumber(entry, ['bid_price', 'bidPrice', 'bid', 'best_bid', 'bp']);
  const ask = pickNumber(entry, ['ask_price', 'askPrice', 'ask', 'best_ask', 'ap']);
  const last = pickNumber(entry, ['last_price', 'lastPrice', 'last', 'last_trade_price', 'mark_price', 'markPrice', 'p']);
  if (bid === undefined && ask === undefined && last === undefined) return null;
  return { symbol, bid: bid ?? null, ask: ask ?? null, last: last ?? null };
}

function findQuoteEntry(symbol: string, raw: unknown): Record<string, unknown> | null {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const itemSymbol = pickString(item, ['symbol', 'instrument', 'ticker', 'security', 'code']);
      if (itemSymbol && itemSymbol.toUpperCase() === symbol.toUpperCase()) return item;
    }
    return null;
  }
  if (!isRecord(raw)) return null;
  // Per-symbol map: { AAPL: { bid, ask, ... } }
  for (const [key, value] of Object.entries(raw)) {
    if (key.toUpperCase() === symbol.toUpperCase() && isRecord(value)) return value;
  }
  // Nested containers: { quotes: [...] } / { data: {...} }
  for (const key of ['quotes', 'data', 'results', 'items', 'quote', 'latestQuote', 'latest_quote', 'latestTrade']) {
    const nested = findQuoteEntry(symbol, raw[key]);
    if (nested) return nested;
  }
  // Flat quote object for the symbol.
  if (pickNumber(raw, ['bid_price', 'bidPrice', 'bid', 'ask_price', 'askPrice', 'ask', 'last_price', 'lastPrice', 'last', 'ap', 'bp', 'p']) !== undefined) return raw;
  return null;
}

export function parseBrokerOrder(raw: unknown): BrokerOrder | null {
  if (!isRecord(raw)) return null;
  const symbol = pickString(raw, ['symbol', 'instrument', 'ticker', 'security', 'code']);
  const brokerOrderId = pickString(raw, ['order_id', 'orderId', 'id', 'order_number']);
  if (!symbol || !brokerOrderId) return null;
  const sideRaw = (pickString(raw, ['side', 'action']) ?? '').toUpperCase();
  if (sideRaw !== 'BUY' && sideRaw !== 'SELL') return null;
  const quantity = pickNumber(raw, ['quantity', 'shares', 'amount', 'qty', 'ordered_quantity', 'order_quantity', 'order_size']);
  if (quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) return null;
  const filledQuantity = pickNumber(raw, ['filled_quantity', 'filledQuantity', 'filled', 'executed_quantity', 'filled_qty']) ?? 0;
  const typeRaw = (pickString(raw, ['order_type', 'type']) ?? '').toLowerCase();
  const orderType: BrokerOrder['orderType'] = typeRaw.includes('limit') ? 'limit' : 'market';
  const limitPrice = orderType === 'limit' ? (pickNumber(raw, ['limit_price', 'limitPrice', 'limit', 'price', 'order_price']) ?? null) : null;
  return {
    brokerOrderId,
    symbol: symbol.toUpperCase(),
    side: sideRaw,
    orderType,
    quantity,
    filledQuantity,
    limitPrice,
    status: pickString(raw, ['status', 'state', 'order_status']) ?? 'WORKING',
    createdAt: pickString(raw, ['created_at', 'createdAt', 'submitted_at', 'created']) ?? null,
    updatedAt: pickString(raw, ['updated_at', 'updatedAt', 'updated']) ?? null,
    raw,
  };
}

export function extractOrderArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw.filter((item) => isRecord(item));
  if (isRecord(raw)) {
    for (const key of ['orders', 'open_orders', 'data', 'items', 'results', 'result']) {
      const candidate = raw[key];
      if (Array.isArray(candidate)) return candidate.filter((item) => isRecord(item)); if (isRecord(candidate) && Array.isArray(candidate.result)) return (candidate.result as unknown[]).filter(isRecord); // Unwrap { data: { result: [...] } } (Alpaca envelope).
    }
    if (raw.order_id || raw.orderId || raw.id) return [raw];
  }
  throw new Error('Open-orders tool did not return a list of orders.');
}

export function parsePosition(raw: Record<string, unknown>, index: number): PositionHolding {
  const symbol = pickString(raw, ['symbol', 'instrument', 'ticker', 'security', 'code']);
  if (!symbol) throw new Error(`Position ${index} has no symbol.`);
  const quantity = pickNumber(raw, ['quantity', 'shares', 'amount', 'qty', 'position']);
  if (quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) {
    throw new Error(`Position ${symbol} has an invalid quantity: ${String(raw.quantity ?? raw.shares ?? 'missing')}.`);
  }
  let price = pickNumber(raw, ['lastPrice', 'last_price', 'price', 'current_price', 'market_price', 'currentPrice']);
  const value = pickNumber(raw, ['currentValue', 'current_value', 'market_value', 'value', 'marketValue']);
  if (price === undefined && value !== undefined) price = value / quantity;
  if (price === undefined || !Number.isFinite(price) || price <= 0) {
    throw new Error(`Position ${symbol} has no usable price or value.`);
  }
  // Per-share cost basis (PositionHolding.costBasis is per-share; a reported
  // total is divided by quantity). When the server reports neither,
  // neither, costBasis stays undefined here and BYOE preserves the stored
  // cost basis for the symbol on refresh instead of dropping it.
  const costBasisTotal = pickNumber(raw, ['cost_basis', 'costBasis', 'cost_basis_total', 'total_cost_basis', 'totalCostBasis', 'cost']);
  const averageCost = pickNumber(raw, ['average_cost', 'avg_cost', 'avg_entry_price', 'averageCost', 'avgCost', 'cost_basis_per_share', 'costBasisPerShare']);
  const costBasis = costBasisTotal !== undefined ? roundToCents(costBasisTotal / quantity) : averageCost !== undefined ? roundToCents(averageCost) : undefined;
  return {
    symbol,
    quantity,
    lastPrice: roundToCents(price),
    currentValue: roundToCents(quantity * price),
    costBasis,
    isCashEquivalent: false,
  };
}

export function extractCash(raw: unknown, accountFilter?: string): { settled: number; unsettled: number } {
  let obj: Record<string, unknown> | undefined;
  if (Array.isArray(raw)) obj = raw.find(isRecord);
  else if (isRecord(raw)) obj = raw;
  if (!obj) return { settled: 0, unsettled: 0 };
  if (isRecord(obj.data)) obj = obj.data; if (isRecord(obj.result)) obj = obj.result; if (isRecord(obj.portfolio)) obj = obj.portfolio; // Unwrap { data: ... } / { result: ... } (Alpaca envelope).
  if (Array.isArray(obj.accounts)) {
    const accounts = (obj.accounts as unknown[]).filter(isRecord);
    if (accountFilter) {
      // Exact (case-insensitive) equality only: a filter of '123' must never
      // silently match account '1234'. A filter that matches nothing is an
      // error, not a reason to fall back to the first account.
      const wanted = accountFilter.toLowerCase();
      const match = accounts.find((a) => {
        const candidate = String(a.id ?? a.account_id ?? a.name ?? '').toLowerCase();
        return candidate.length > 0 && candidate === wanted;
      });
      if (!match) {
        throw new Error('Account filter did not match any account in the balances response.');
      }
      obj = match;
    } else if (accounts[0]) {
      obj = accounts[0];
    }
  }
  const settled =
    pickNumber(obj, ['settled_cash', 'settledCash', 'cash', 'cash_balance', 'cashBalance', 'buying_power', 'buyingPower', 'total_cash', 'totalCash', 'available_cash', 'availableCash', 'balance']) ?? 0;
  const unsettled = pickNumber(obj, ['unsettled_cash', 'unsettledCash', 'unsettled']) ?? 0;
  if (settled < 0 || unsettled < 0) throw new Error('Balances tool returned a negative cash amount.');
  return { settled, unsettled };
}

export function chooseProp(tool: McpToolDefinition, candidates: string[]): string | undefined {
  const props = tool.inputSchema?.properties;
  if (!props) return candidates[0];
  for (const name of candidates) if (name in props) return name;
  return undefined;
}

function enumValue(propSchema: unknown, values: string[]): string {
  if (isRecord(propSchema) && Array.isArray(propSchema.enum)) {
    for (const v of values) if ((propSchema.enum as unknown[]).includes(v)) return v;
  }
  return values[0];
}

/**
 * Build order arguments from the order tool's own input schema, so the
 * adapter works with servers whose parameter names differ. Falls back to
 * the common names (symbol, quantity, side, order_type, time_in_force)
 * when a server publishes no schema. The server's documented parameter
 * names are not public, so this discovery-driven mapping is the honest
 * choice; a server whose schema has no symbol/quantity field gets a
 * REJECTED result, not a guessed call.
 */
export function buildOrderArguments(
  tool: McpToolDefinition,
  order: PlannedTrade,
  accountFilter?: string,
): Record<string, unknown> {
  const props = tool.inputSchema?.properties ?? {};
  const symbolProp = chooseProp(tool, ['symbol', 'instrument', 'ticker', 'security', 'code']);
  const quantityProp = chooseProp(tool, ['quantity', 'shares', 'amount', 'qty', 'order_size']);
  const sideProp = chooseProp(tool, ['side', 'action']);
  const typeProp = chooseProp(tool, ['order_type', 'type']);
  const tifProp = chooseProp(tool, ['time_in_force', 'tif']);
  const accountProp = chooseProp(tool, ['account_id', 'account', 'acc_id']);
  const args: Record<string, unknown> = {};
  if (symbolProp) args[symbolProp] = order.symbol;
  if (quantityProp) args[quantityProp] = order.shares;
  if (sideProp) {
    args[sideProp] = enumValue(props[sideProp], [order.side, order.side.toLowerCase()]);
  }
  // Limit orders: a planned limit trade carries orderType 'limit' and a
  // limitPrice (the estimated price at plan time). The tool schema decides
  // how that is expressed; when the tool cannot express a limit order,
  // fail the order explicitly instead of silently placing a market order.
  const isLimit = order.orderType === 'limit' && order.limitPrice !== undefined && order.limitPrice !== null && order.limitPrice > 0;
  if (isLimit && typeProp) {
    const typeSchema = props[typeProp];
    if (isRecord(typeSchema) && Array.isArray(typeSchema.enum)) {
      const allowed = (typeSchema.enum as unknown[]).map((v) => String(v).toLowerCase());
      if (!allowed.includes('limit')) {
        throw new Error('Order tool ' + tool.name + ' does not accept a limit order type (allowed: ' + (typeSchema.enum as unknown[]).join(', ') + ').');
      }
    }
  }
  if (typeProp) args[typeProp] = enumValue(props[typeProp], isLimit ? ['limit', 'LIMIT'] : ['market', 'MARKET']);
  if (isLimit) {
    const limitProp = chooseProp(tool, ['limit_price', 'limitPrice', 'limit', 'price', 'order_price']);
    if (!limitProp) {
      throw new Error('Order tool ' + tool.name + ' does not accept a limit price, so a limit order cannot be placed through it.');
    }
    args[limitProp] = order.limitPrice;
  }
  if (tifProp) args[tifProp] = enumValue(props[tifProp], ['day', 'DAY']);
  if (accountFilter && accountProp) args[accountProp] = accountFilter;
  return args;
}

export function mapOrderResult(raw: unknown, order: PlannedTrade): MCPOrderResult {
  if (!isRecord(raw)) {
    return {
      orderId: '',
      symbol: order.symbol,
      status: 'FAILED',
      message: 'Order tool did not return an order object.',
    };
  }
  const statusRaw = pickString(raw, ['status', 'state', 'order_status', 'orderStatus']);
  const orderId = pickString(raw, ['order_id', 'orderId', 'id', 'orderID']) ?? '';
  const filled = pickNumber(raw, ['filled_quantity', 'filledQuantity', 'filled']);
  const message =
    pickString(raw, ['message', 'reason', 'error', 'detail']) ??
    (statusRaw ? `Server status: ${statusRaw}` : undefined);
  if (statusRaw) {
    const s = statusRaw.toLowerCase();
    if (s.includes('reject')) return { orderId, symbol: order.symbol, status: 'REJECTED', filledQuantity: filled, message };
    if (s.includes('fail') || s.includes('error') || s.includes('cancel')) {
      return { orderId, symbol: order.symbol, status: 'FAILED', filledQuantity: filled, message };
    }
    if (
      s.includes('fill') || s.includes('accept') || s.includes('pend') || s.includes('open') ||
      s.includes('submit') || s.includes('place') || s.includes('work') || s.includes('confirm')
    ) {
      return { orderId, symbol: order.symbol, status: 'ACCEPTED', filledQuantity: filled, message };
    }
    return {
      orderId,
      symbol: order.symbol,
      status: 'FAILED',
      filledQuantity: filled,
      message: message ?? `Unrecognized order status from server: ${statusRaw}`,
    };
  }
    // An order id with no status is not an acceptance: the order's state is
  // unknown, so report FAILED and let the caller reconcile by order id.
  if (orderId) {
    return {
      orderId,
      symbol: order.symbol,
      status: 'FAILED',
      filledQuantity: filled,
      message: message ?? 'Order tool returned an order id but no status; the order state is unknown.',
    };
  }
  return {
    orderId: '',
    symbol: order.symbol,
    status: 'FAILED',
    message: message ?? 'Order tool did not report a status or order id.',
  };
}
