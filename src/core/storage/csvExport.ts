import type { OrderFill, PlacedOrder } from '../types/orders.js';
import type { RebalancePlan } from '../types/rebalance.js';

/**
 * CSV exports of the trade log (feature #4). These are exports of the data
 * already stored in SQLite - not a new store.
 *
 * Fees are not recorded in the trade log (fill rows have no fee field), so
 * the fee column is present in the orders/fills CSV but always empty.
 * Like the JSON backup, a CSV export is plaintext: the database is
 * decrypted on export, so keep the file somewhere safe.
 */

/** Escape one CSV field (RFC 4180): quote fields containing a comma, quote, or newline; prefix formula-like values (=, +, -, @) with a single quote so spreadsheets treat them as text. */
export function escapeCsvField(value: string): string { const v = ['=', '+', '-', '@'].includes(value.trimStart().charAt(0)) ? "'" + value : value;
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

export function toCsv(rows: Array<Array<string | number | null | undefined>>): string {
  if (rows.length === 0) return '';
  return (
    rows
      .map((row) =>
        row.map((cell) => escapeCsvField(cell === null || cell === undefined ? '' : String(cell))).join(','),
      )
      .join('\n') + '\n'
  );
}

const num = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));
const text = (value: string | null | undefined) => value ?? '';

const ORDER_FILL_HEADER = [
  'order_id',
  'broker_order_id',
  'symbol',
  'side',
  'order_type',
  'quantity',
  'filled_quantity',
  'limit_price',
  'status',
  'origin',
  'dry_run',
  'broker_server_id',
  'plan_id',
  'placed_at',
  'updated_at',
  'expires_at',
  'note',
  'fill_id',
  'fill_quantity',
  'fill_price',
  'filled_at',
  'cost_basis_per_share',
  'fee',
];

/**
 * Orders and fills with dates, prices, quantities and cost basis. One row
 * per fill; an order with no fills gets one row with empty fill columns.
 * The fee column is always empty: fees are not recorded in the trade log.
 */
export function ordersFillsCsv(
  orders: PlacedOrder[],
  fills: OrderFill[],
  costBasis: Record<string, number>,
): string {
  const fillsByOrder = new Map<string, OrderFill[]>();
  const orderIds = new Set<string>();
  for (const fill of fills) {
    const list = fillsByOrder.get(fill.orderId) ?? [];
    list.push(fill);
    fillsByOrder.set(fill.orderId, list);
  }
  const rows: Array<Array<string | number | null | undefined>> = [ORDER_FILL_HEADER];
  for (const order of orders) {
    orderIds.add(order.id);
    const orderCells: Array<string | number | null | undefined> = [
      order.id,
      text(order.brokerOrderId),
      order.symbol,
      order.side,
      order.orderType,
      order.quantity,
      order.filledQuantity,
      num(order.limitPrice),
      order.status,
      order.origin,
      order.dryRun ? 'true' : 'false',
      order.brokerServerId,
      text(order.planId),
      order.placedAt,
      order.updatedAt,
      text(order.expiresAt),
      text(order.note),
    ];
    const orderFills = fillsByOrder.get(order.id) ?? [];
    if (orderFills.length === 0) {
      rows.push([...orderCells, '', '', '', '', num(costBasis[order.symbol]), '']);
    } else {
      for (const fill of orderFills) {
        rows.push([...orderCells, fill.id, fill.quantity, fill.price, fill.filledAt, num(costBasis[order.symbol]), '']);
      }
    }
  }
  // Fills whose order is missing from the log are still part of the audit
  // trail: emit them with empty order columns rather than dropping them.
  for (const fill of fills) {
    if (orderIds.has(fill.orderId)) continue;
    rows.push([
      '',
      text(fill.brokerOrderId),
      fill.symbol,
      fill.side,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      fill.id,
      fill.quantity,
      fill.price,
      fill.filledAt,
      num(costBasis[fill.symbol]),
      '',
    ]);
  }
  return toCsv(rows);
}

const PLAN_HEADER = [
  'plan_id',
  'plan_timestamp',
  'plan_mode',
  'total_account_value',
  'trade_symbol',
  'trade_side',
  'shares',
  'estimated_price',
  'limit_price',
  'recommended_notional',
  'filled_quantity',
  'filled_price',
  'filled_notional',
  'order_status',
];

/**
 * Rebalance plans with what was recommended vs what filled. One row per
 * recommended trade; the filled columns come from the orders placed for
 * that plan (matched by plan, symbol and side) and their fills. A trade
 * that was never placed has empty filled columns.
 */
export function rebalancePlansCsv(
  plans: RebalancePlan[],
  orders: PlacedOrder[],
  fills: OrderFill[],
): string {
  const fillsByOrder = new Map<string, OrderFill[]>();
  for (const fill of fills) {
    const list = fillsByOrder.get(fill.orderId) ?? [];
    list.push(fill);
    fillsByOrder.set(fill.orderId, list);
  }
  const rows: Array<Array<string | number | null | undefined>> = [PLAN_HEADER];
  for (const plan of plans) {
    for (const trade of plan.trades) {
      const planOrders = orders.filter(
        (order) => order.planId === plan.id && order.symbol === trade.symbol && order.side === trade.side,
      );
      const filledQuantity = planOrders.reduce((sum, order) => sum + order.filledQuantity, 0);
      const tradeFills = planOrders.flatMap((order) => fillsByOrder.get(order.id) ?? []);
      // A fill can have a null price (e.g. an external order with no price
      // recorded); only priced fills contribute to the filled price/notional.
      const pricedFills = tradeFills.filter((fill) => fill.price !== null);
      const pricedQuantity = pricedFills.reduce((sum, fill) => sum + fill.quantity, 0);
      const filledNotional = pricedFills.reduce((sum, fill) => sum + fill.quantity * (fill.price ?? 0), 0);
      const filledPrice = pricedQuantity > 0 ? filledNotional / pricedQuantity : null;
      const hasOrders = planOrders.length > 0;
      rows.push([
        plan.id,
        plan.timestamp,
        plan.mode,
        plan.totalAccountValue,
        trade.symbol,
        trade.side,
        trade.shares,
        trade.estimatedPrice,
        num(trade.limitPrice),
        trade.shares * (trade.limitPrice ?? trade.estimatedPrice),
        hasOrders ? filledQuantity : '',
        num(filledPrice),
        hasOrders && filledQuantity > 0 ? filledNotional : '',
        hasOrders ? planOrders.map((order) => order.status).join(';') : '',
      ]);
    }
  }
  return toCsv(rows);
}
