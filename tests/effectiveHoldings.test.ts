import { describe, expect, it } from 'vitest';
import { adjustTradesForPendingOrders, effectiveHoldings, effectiveQuantity, excessPendingOrders } from '../src/core/rebalancing/effectiveHoldings.js';
import { createPlacedOrder } from '../src/core/orders/orderLifecycle.js';
import type { PlacedOrder } from '../src/core/types/orders.js';
import type { PositionHolding } from '../src/core/types/portfolio.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';

function holding(symbol: string, quantity: number, lastPrice: number): PositionHolding {
  return { symbol, quantity, lastPrice, currentValue: quantity * lastPrice };
}

function pendingOrder(overrides: Partial<PlacedOrder> & { id: string }): PlacedOrder {
  return {
    ...createPlacedOrder({
      id: overrides.id,
      symbol: overrides.symbol ?? 'AAPL',
      side: overrides.side ?? 'BUY',
      orderType: 'limit',
      quantity: overrides.quantity ?? 10,
      limitPrice: 200,
      origin: 'byoe',
    }),
    ...overrides,
    status: overrides.status ?? 'pending',
  };
}

function trade(symbol: string, side: PlannedTrade['side'], shares: number, price: number): PlannedTrade {
  return {
    id: 'trade-' + symbol + '-' + side,
    symbol,
    side,
    shares,
    notionalValue: shares * price,
    estimatedPrice: price,
    currentWeight: 0,
    projectedWeight: 0,
    reason: 'test',
    isFractional: false,
    status: 'PENDING',
  };
}

describe('effectiveHoldings', () => {
  const holdings = [holding('AAPL', 30, 200), holding('MSFT', 5, 400)];

  it('adds pending buys and subtracts pending sells', () => {
    const orders = [
      pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 10 }),
      pendingOrder({ id: 'o2', symbol: 'MSFT', side: 'SELL', quantity: 2 }),
    ];
    const effective = effectiveHoldings(holdings, orders);
    expect(effective.get('AAPL')?.effectiveQuantity).toBe(40);
    expect(effective.get('AAPL')?.pendingBuyQuantity).toBe(10);
    expect(effective.get('MSFT')?.effectiveQuantity).toBe(3);
    expect(effective.get('MSFT')?.pendingSellQuantity).toBe(2);
    expect(effectiveQuantity('AAPL', holdings, orders)).toBe(40);
  });

  it('counts only the still-pending remainder of a partially filled order', () => {
    const orders = [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 10, filledQuantity: 4, status: 'partially-filled' })];
    expect(effectiveQuantity('AAPL', holdings, orders)).toBe(36);
  });

  it('ignores filled, cancelled and dry-run orders', () => {
    const orders = [
      pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 10, status: 'filled', filledQuantity: 10 }),
      pendingOrder({ id: 'o2', symbol: 'AAPL', side: 'BUY', quantity: 10, status: 'cancelled' }),
      pendingOrder({ id: 'o3', symbol: 'AAPL', side: 'BUY', quantity: 10, dryRun: true }),
    ];
    expect(effectiveQuantity('AAPL', holdings, orders)).toBe(30);
  });

  it('creates an entry for a pending order in a symbol not currently held', () => {
    const orders = [pendingOrder({ id: 'o1', symbol: 'SCHD', side: 'BUY', quantity: 7 })];
    const effective = effectiveHoldings(holdings, orders);
    expect(effective.get('SCHD')?.effectiveQuantity).toBe(7);
    expect(effective.get('SCHD')?.currentQuantity).toBe(0);
  });
});

describe('adjustTradesForPendingOrders', () => {
  const trades = [trade('AAPL', 'BUY', 10, 200), trade('MSFT', 'SELL', 2, 400)];

  it('drops a trade fully covered by a working pending order', () => {
    const orders = [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 10 })];
    const result = adjustTradesForPendingOrders(trades, orders);
    expect(result.trades.map((t) => t.symbol)).toEqual(['MSFT']);
    expect(result.skippedSymbols).toEqual(['AAPL']);
    expect(result.excess).toHaveLength(0);
  });

  it('shrinks a trade by the pending remainder on a partial fill', () => {
    const orders = [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 10, filledQuantity: 6, status: 'partially-filled' })];
    const result = adjustTradesForPendingOrders(trades, orders);
    const aapl = result.trades.find((t) => t.symbol === 'AAPL');
    expect(aapl?.shares).toBe(6);
    expect(aapl?.notionalValue).toBe(1200);
  });

  it('flags pending that exceeds the planned need, and pending with no trade at all', () => {
    const orders = [
      pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 15 }),
      pendingOrder({ id: 'o2', symbol: 'SCHD', side: 'BUY', quantity: 5 }),
    ];
    const result = adjustTradesForPendingOrders(trades, orders);
    expect(result.trades.map((t) => t.symbol)).toEqual(['MSFT']);
    expect(result.excess).toHaveLength(2);
    const aapl = result.excess.find((e) => e.symbol === 'AAPL');
    expect(aapl?.excessQuantity).toBe(5);
    const schd = result.excess.find((e) => e.symbol === 'SCHD');
    expect(schd?.excessQuantity).toBe(5);
  });
});

describe('excessPendingOrders', () => {
  const holdings = [holding('AAPL', 30, 200), holding('MSFT', 5, 400)];

  it('flags buys that take effective holdings above target', () => {
    const targets = new Map([['AAPL', 40], ['MSFT', 5]]);
    expect(excessPendingOrders(holdings, [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 10 })], targets)).toHaveLength(0);
    const excess = excessPendingOrders(holdings, [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 15 })], targets);
    expect(excess).toHaveLength(1);
    expect(excess[0].symbol).toBe('AAPL');
    expect(excess[0].side).toBe('BUY');
    expect(excess[0].excessQuantity).toBe(5);
  });

  it('flags sells that take effective holdings below target, and buys of a zero-target symbol', () => {
    const targets = new Map([['AAPL', 30], ['MSFT', 5]]);
    const excess = excessPendingOrders(holdings, [
      pendingOrder({ id: 'o1', symbol: 'MSFT', side: 'SELL', quantity: 2 }),
      pendingOrder({ id: 'o2', symbol: 'SCHD', side: 'BUY', quantity: 5 }),
    ], targets);
    expect(excess).toHaveLength(2);
    expect(excess.find((e) => e.symbol === 'MSFT')?.excessQuantity).toBe(2);
    expect(excess.find((e) => e.symbol === 'SCHD')?.excessQuantity).toBe(5);
  });
});
