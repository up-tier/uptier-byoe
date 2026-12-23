import { describe, expect, it } from 'vitest';
import {
  applyFill,
  canTransition,
  createPlacedOrder,
  isWorkingOrder,
  mapBrokerOrderStatus,
  mergeExternalOrders,
  pendingRemaining,
  transitionOrder,
} from '../src/core/orders/orderLifecycle.js';
import type { BrokerOrder, OrderFill, PlacedOrder } from '../src/core/types/orders.js';

function makeOrder(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    ...createPlacedOrder({
      id: 'ord-1',
      symbol: 'AAPL',
      side: 'BUY',
      orderType: 'limit',
      quantity: 10,
      limitPrice: 200,
      origin: 'byoe',
      brokerServerId: 'robinhood-mcp',
    }),
    ...overrides,
  };
}

function brokerOrder(overrides: Partial<BrokerOrder> = {}): BrokerOrder {
  return {
    brokerOrderId: 'B1',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    filledQuantity: 0,
    limitPrice: 200,
    status: 'WORKING',
    createdAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    raw: {},
    ...overrides,
  };
}

describe('order lifecycle', () => {
  it('walks planned -> placed -> pending -> partially-filled -> filled', () => {
    let order = makeOrder();
    expect(order.status).toBe('planned');
    order = transitionOrder(order, 'placed');
    order = transitionOrder(order, 'pending');
    const fill: OrderFill = {
      id: 'fill-1',
      orderId: order.id,
      brokerOrderId: 'B1',
      symbol: 'AAPL',
      side: 'BUY',
      quantity: 4,
      price: 199.5,
      filledAt: '2026-11-24T11:00:00.000Z',
    };
    order = applyFill(order, fill);
    expect(order.status).toBe('partially-filled');
    expect(order.filledQuantity).toBe(4);
    const fill2: OrderFill = { ...fill, id: 'fill-2', quantity: 6 };
    order = applyFill(order, fill2);
    expect(order.status).toBe('filled');
    expect(order.filledQuantity).toBe(10);
  });

  it('rejects illegal transitions and terminal-state exits', () => {
    const order = makeOrder();
    expect(canTransition('planned', 'filled')).toBe(false);
    expect(() => transitionOrder(order, 'filled')).toThrow(/Illegal order transition/);
    const filled = makeOrder({ status: 'filled', filledQuantity: 10 });
    expect(() => transitionOrder(filled, 'pending')).toThrow(/Illegal order transition/);
    const cancelled = makeOrder({ status: 'cancelled' });
    expect(() => transitionOrder(cancelled, 'pending')).toThrow(/Illegal order transition/);
    expect(canTransition('pending', 'expired')).toBe(true);
    expect(canTransition('placed', 'failed')).toBe(true);
  });

  it('rejects over-fills and fills for the wrong order', () => {
    const order = makeOrder({ status: 'pending', filledQuantity: 8 });
    const overFill: OrderFill = { id: 'f', orderId: order.id, brokerOrderId: 'B1', symbol: 'AAPL', side: 'BUY', quantity: 3, price: 200, filledAt: '2026-11-24T11:00:00.000Z' };
    expect(() => applyFill(order, overFill)).toThrow(/over-fill/);
    const wrongOrder: OrderFill = { ...overFill, orderId: 'ord-other', quantity: 1 };
    expect(() => applyFill(order, wrongOrder)).toThrow(/belongs to order/);
  });

  it('counts only working, non-dry-run orders toward pending', () => {
    expect(isWorkingOrder(makeOrder({ status: 'pending' }))).toBe(true);
    expect(isWorkingOrder(makeOrder({ status: 'partially-filled', filledQuantity: 2 }))).toBe(true);
    expect(isWorkingOrder(makeOrder({ status: 'filled', filledQuantity: 10 }))).toBe(false);
    expect(isWorkingOrder(makeOrder({ status: 'placed' }))).toBe(false);
    expect(isWorkingOrder(makeOrder({ status: 'pending', dryRun: true }))).toBe(false);
    expect(pendingRemaining(makeOrder({ status: 'pending', filledQuantity: 3 }))).toBe(7);
    expect(pendingRemaining(makeOrder({ status: 'partially-filled', filledQuantity: 3 }))).toBe(7);
    expect(pendingRemaining(makeOrder({ status: 'filled', filledQuantity: 10 }))).toBe(0);
    expect(pendingRemaining(makeOrder({ status: 'pending', dryRun: true }))).toBe(0);
  });

  it('maps raw broker statuses to lifecycle statuses', () => {
    expect(mapBrokerOrderStatus('WORKING')).toBe('pending');
    expect(mapBrokerOrderStatus('QUEUED')).toBe('pending');
    expect(mapBrokerOrderStatus('PARTIALLY_FILLED')).toBe('partially-filled');
    expect(mapBrokerOrderStatus('FILLED')).toBe('filled');
    expect(mapBrokerOrderStatus('CANCELLED')).toBe('cancelled');
    expect(mapBrokerOrderStatus('EXPIRED')).toBe('expired');
    expect(mapBrokerOrderStatus('REJECTED')).toBe('failed');
    expect(mapBrokerOrderStatus('SOMETHING_NEW')).toBe('pending');
  });
});

describe('mergeExternalOrders', () => {
  it('updates a known BYOE order from the broker and flags new ones external', () => {
    const known = makeOrder({ id: 'ord-1', brokerOrderId: 'B1', status: 'pending', filledQuantity: 0 });
    const result = mergeExternalOrders([known], [
      brokerOrder({ brokerOrderId: 'B1', filledQuantity: 4, status: 'PARTIALLY_FILLED' }),
      brokerOrder({ brokerOrderId: 'B2', symbol: 'MSFT', side: 'SELL', quantity: 5, status: 'WORKING' }),
    ], 'robinhood-mcp', '2026-11-24T12:00:00.000Z');
    expect(result.orders).toHaveLength(2);
    const updatedKnown = result.orders.find((o) => o.id === 'ord-1');
    expect(updatedKnown?.status).toBe('partially-filled');
    expect(updatedKnown?.filledQuantity).toBe(4);
    expect(updatedKnown?.origin).toBe('byoe');
    const external = result.orders.find((o) => o.brokerOrderId === 'B2');
    expect(external?.origin).toBe('external');
    expect(external?.status).toBe('pending');
    expect(result.added).toHaveLength(1);
    expect(result.updated).toHaveLength(1);
  });

  it('is idempotent and never drops a local order the broker no longer lists', () => {
    const known = makeOrder({ id: 'ord-1', brokerOrderId: 'B1', status: 'pending' });
    const localOnly = makeOrder({ id: 'ord-9', brokerOrderId: 'B9', status: 'pending' });
    const first = mergeExternalOrders([known, localOnly], [brokerOrder({ brokerOrderId: 'B1' })], 'robinhood-mcp');
    expect(first.orders).toHaveLength(2);
    expect(first.added).toHaveLength(0);
    const second = mergeExternalOrders(first.orders, [brokerOrder({ brokerOrderId: 'B1' })], 'robinhood-mcp');
    expect(second.orders).toHaveLength(2);
    expect(second.added).toHaveLength(0);
    expect(second.updated).toHaveLength(0);
  });
});
