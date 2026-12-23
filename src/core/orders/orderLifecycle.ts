/**
 * Order lifecycle: allowed transitions, fills, and merging broker open
 * orders into BYOE's persisted order records.
 *
 * Placed does NOT mean filled. Holdings only change on a fill; a working
 * pending order is a claim on future holdings, never a holding itself.
 */
import type { BrokerOrder, OrderFill, OrderStatus, PlacedOrder } from '../types/orders.js';

/** Allowed next states for each order status. Terminal states have no exits. */
const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  planned: ['placed', 'cancelled'],
  placed: ['pending', 'partially-filled', 'filled', 'cancelled', 'expired', 'failed'],
  pending: ['partially-filled', 'filled', 'cancelled', 'expired'],
  'partially-filled': ['filled', 'cancelled', 'expired'],
  filled: [],
  cancelled: [],
  expired: [],
  failed: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (from === to) return true;
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Returns a copy of the order in the new status, or throws on an illegal transition. */
export function transitionOrder(order: PlacedOrder, to: OrderStatus, at: string = new Date().toISOString()): PlacedOrder {
  if (!canTransition(order.status, to)) {
    throw new Error('Illegal order transition: ' + order.status + ' -> ' + to + ' (order ' + order.id + ')');
  }
  return { ...order, status: to, updatedAt: at };
}

/** True when the order is working at a broker and still counts toward effective holdings. */
export function isWorkingOrder(order: PlacedOrder): boolean {
  if (order.dryRun) return false;
  return order.status === 'pending' || order.status === 'partially-filled';
}

/** Quantity of the order that is still working (ordered minus filled), or 0 when not working. */
export function pendingRemaining(order: PlacedOrder): number {
  if (!isWorkingOrder(order)) return 0;
  return Math.max(0, order.quantity - order.filledQuantity);
}

/** Maps a raw broker status string to a BYOE lifecycle status. Unknown statuses stay pending. */
export function mapBrokerOrderStatus(rawStatus: string): OrderStatus {
  const normalized = rawStatus.trim().toUpperCase().replace(/[\s-]+/g, '_');
  switch (normalized) {
    case 'FILLED':
    case 'COMPLETE':
    case 'COMPLETED':
      return 'filled';
    case 'PARTIALLY_FILLED':
    case 'PARTIAL_FILL':
    case 'PARTIAL':
      return 'partially-filled';
    case 'CANCELLED':
    case 'CANCELED':
      return 'cancelled';
    case 'EXPIRED':
      return 'expired';
    case 'REJECTED':
    case 'FAILED':
      return 'failed';
    default:
      return 'pending';
  }
}

export function createPlacedOrder(input: {
  id: string;
  brokerOrderId?: string | null;
  symbol: string;
  side: PlacedOrder['side'];
  orderType: PlacedOrder['orderType'];
  quantity: number;
  limitPrice?: number | null;
  origin: PlacedOrder['origin'];
  dryRun?: boolean;
  brokerServerId?: string | null;
  planId?: string | null;
  placedAt?: string;
}): PlacedOrder {
  const now = input.placedAt ?? new Date().toISOString();
  return {
    id: input.id,
    brokerOrderId: input.brokerOrderId ?? null,
    symbol: input.symbol.toUpperCase(),
    side: input.side,
    orderType: input.orderType,
    quantity: input.quantity,
    filledQuantity: 0,
    limitPrice: input.limitPrice ?? null,
    status: 'planned',
    origin: input.origin,
    dryRun: input.dryRun ?? false,
    brokerServerId: input.brokerServerId ?? null,
    planId: input.planId ?? null,
    placedAt: now,
    updatedAt: now,
    expiresAt: null,
    note: null,
  };
}

/** Applies a fill to an order. Throws when the fill would over-fill the order. */
export function applyFill(order: PlacedOrder, fill: OrderFill, at: string = new Date().toISOString()): PlacedOrder {
  if (fill.orderId !== order.id) {
    throw new Error('Fill ' + fill.id + ' belongs to order ' + fill.orderId + ', not ' + order.id);
  }
  const newFilled = order.filledQuantity + fill.quantity;
  if (newFilled > order.quantity + 1e-9) {
    throw new Error('Fill of ' + fill.quantity + ' would over-fill order ' + order.id + ' (' + order.filledQuantity + '/' + order.quantity + ')');
  }
  const target: OrderStatus = newFilled >= order.quantity - 1e-9 ? 'filled' : 'partially-filled';
  const updated: PlacedOrder = { ...order, filledQuantity: newFilled, updatedAt: at };
  return transitionOrder(updated, target, at);
}

export interface MergeExternalOrdersResult {
  orders: PlacedOrder[];
  added: PlacedOrder[];
  updated: PlacedOrder[];
}

/**
 * Merges the broker's open orders into BYOE's persisted orders, matched by
 * broker order id. Orders already known to BYOE keep their BYOE id and
 * origin; orders the broker reports that BYOE has never seen are recorded
 * as external orders. Never drops a local order the broker no longer lists:
 * a missing order may have filled, been cancelled, or be on another
 * account, and that must be decided by a status sync, not by absence.
 */
export function mergeExternalOrders(
  existing: PlacedOrder[],
  brokerOrders: BrokerOrder[],
  brokerServerId: string | null,
  now: string = new Date().toISOString(),
): MergeExternalOrdersResult {
  const byBrokerId = new Map<string, PlacedOrder>();
  for (const order of existing) {
    if (order.brokerOrderId) byBrokerId.set(order.brokerOrderId, order);
  }
  const orders = [...existing];
  const added: PlacedOrder[] = [];
  const updated: PlacedOrder[] = [];
  for (const brokerOrder of brokerOrders) {
    const known = byBrokerId.get(brokerOrder.brokerOrderId);
    const status = mapBrokerOrderStatus(brokerOrder.status);
    if (known) {
      if (known.filledQuantity !== brokerOrder.filledQuantity || known.status !== status) {
        const next: PlacedOrder = {
          ...known,
          filledQuantity: brokerOrder.filledQuantity,
          limitPrice: brokerOrder.limitPrice ?? known.limitPrice,
          updatedAt: now,
        };
        const withStatus = canTransition(next.status, status) ? { ...next, status } : next;
        const idx = orders.findIndex((o) => o.id === known.id);
        orders[idx] = withStatus;
        updated.push(withStatus);
      }
      continue;
    }
    const external: PlacedOrder = {
      id: 'ext-' + brokerOrder.brokerOrderId,
      brokerOrderId: brokerOrder.brokerOrderId,
      symbol: brokerOrder.symbol.toUpperCase(),
      side: brokerOrder.side,
      orderType: brokerOrder.orderType,
      quantity: brokerOrder.quantity,
      filledQuantity: brokerOrder.filledQuantity,
      limitPrice: brokerOrder.limitPrice,
      status,
      origin: 'external',
      dryRun: false,
      brokerServerId,
      planId: null,
      placedAt: brokerOrder.createdAt ?? now,
      updatedAt: now,
      expiresAt: null,
      note: 'Found at the broker on open-order sync; not placed by BYOE.',
    };
    orders.push(external);
    added.push(external);
  }
  return { orders, added, updated };
}
