import { describe, expect, it } from 'vitest';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { createPlacedOrder } from '../src/core/orders/orderLifecycle.js';
import type { PlacedOrder } from '../src/core/types/orders.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Recipe } from '../src/core/types/recipe.js';

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40.0 },
    { symbol: 'MSFT', weight: 30.0 },
    { symbol: 'SCHD', weight: 30.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const sampleSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000.0,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 30, lastPrice: 200.0, currentValue: 6000.0 },
    { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },
  ],
  totalCash: 2000.0,
  totalInvestedEquity: 8000.0,
  totalAccountValue: 10000.0,
  lastUpdated: new Date().toISOString(),
};

function pendingOrder(overrides: { id: string; symbol: string; side: PlacedOrder['side']; quantity: number; filledQuantity?: number; status?: PlacedOrder['status']; origin?: PlacedOrder['origin'] }): PlacedOrder {
  const order = createPlacedOrder({
    id: overrides.id,
    symbol: overrides.symbol,
    side: overrides.side,
    orderType: 'limit',
    quantity: overrides.quantity,
    limitPrice: 200,
    origin: overrides.origin ?? 'byoe',
  });
  return { ...order, status: overrides.status ?? 'pending', filledQuantity: overrides.filledQuantity ?? 0 };
}

describe('rebalancer with pending orders', () => {
  it('does not re-place a working pending order that covers the need', () => {
    const baseline = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    const aaplSell = baseline.sellOrders.find((t) => t.symbol === 'AAPL');
    expect(aaplSell).toBeDefined();
    const covered = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'full',
      pendingOrders: [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'SELL', quantity: aaplSell!.shares })],
    });
    expect(covered.sellOrders.find((t) => t.symbol === 'AAPL')).toBeUndefined();
    expect(covered.pendingOrdersApplied).toContain('AAPL');
    expect(covered.excessPending).toEqual([]);
  });

  it('shrinks a buy by the still-pending remainder of a partially filled order', () => {
    const baseline = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    const msftBuy = baseline.buyOrders.find((t) => t.symbol === 'MSFT');
    expect(msftBuy).toBeDefined();
    const half = Math.max(1, Math.floor(msftBuy!.shares / 2));
    const withPending = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'full',
      pendingOrders: [pendingOrder({ id: 'o1', symbol: 'MSFT', side: 'BUY', quantity: half + 2, filledQuantity: 2, status: 'partially-filled' })],
    });
    const msft = withPending.buyOrders.find((t) => t.symbol === 'MSFT');
    expect(msft).toBeDefined();
    // Only the still-pending remainder (half) counts, so the buy shrinks by half.
    expect(msft!.shares).toBeCloseTo(msftBuy!.shares - half, 4);
  });

  it('flags a pending buy that overshoots the target instead of re-placing or cancelling', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'full',
      pendingOrders: [pendingOrder({ id: 'o1', symbol: 'AAPL', side: 'BUY', quantity: 100 })],
    });
    const excess = plan.excessPending ?? [];
    expect(excess.some((e) => e.symbol === 'AAPL' && e.side === 'BUY')).toBe(true);
    expect(plan.buyOrders.find((t) => t.symbol === 'AAPL')).toBeUndefined();
  });

  it('counts an external pending order the same as a BYOE one', () => {
    const baseline = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    const aaplSell = baseline.sellOrders.find((t) => t.symbol === 'AAPL');
    expect(aaplSell).toBeDefined();
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'full',
      pendingOrders: [pendingOrder({ id: 'ext-1', symbol: 'AAPL', side: 'SELL', quantity: aaplSell!.shares, origin: 'external' })],
    });
    expect(plan.sellOrders.find((t) => t.symbol === 'AAPL')).toBeUndefined();
    expect(plan.pendingOrdersApplied).toContain('AAPL');
  });

  it('emits limit orders priced at the estimated (last) price', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, { mode: 'full' });
    expect(plan.trades.length).toBeGreaterThan(0);
    for (const trade of plan.trades) {
      expect(trade.orderType).toBe('limit');
      expect(trade.limitPrice).toBeCloseTo(trade.estimatedPrice, 2);
    }
  });
});
