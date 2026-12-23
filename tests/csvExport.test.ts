import { describe, expect, it } from 'vitest';
import { escapeCsvField, ordersFillsCsv, rebalancePlansCsv, toCsv } from '../src/core/storage/csvExport.js';
import type { OrderFill, PlacedOrder } from '../src/core/types/orders.js';
import type { PlannedTrade, RebalancePlan } from '../src/core/types/rebalance.js';

function order(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    id: 'order-1',
    brokerOrderId: 'BRK-1',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    filledQuantity: 6,
    limitPrice: 99.25,
    status: 'partially-filled',
    origin: 'byoe',
    dryRun: false,
    brokerServerId: 'robinhood-mcp',
    planId: 'plan-1',
    placedAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:05:00.000Z',
    expiresAt: null,
    note: 'rebalance buy',
    ...overrides,
  };
}

function fill(overrides: Partial<OrderFill> = {}): OrderFill {
  return {
    id: 'fill-1',
    orderId: 'order-1',
    brokerOrderId: 'BRK-1',
    symbol: 'AAPL',
    side: 'BUY',
    quantity: 4,
    price: 99.2,
    filledAt: '2026-11-24T10:01:00.000Z',
    ...overrides,
  };
}

function trade(overrides: Partial<PlannedTrade> = {}): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 10,
    notionalValue: 992.5,
    estimatedPrice: 99.25,
    orderType: 'limit',
    limitPrice: 99.25,
    currentWeight: 0,
    projectedWeight: 0,
    reason: 'rebalance',
    ...overrides,
  };
}

function plan(trades: PlannedTrade[]): RebalancePlan {
  return {
    id: 'plan-1',
    timestamp: '2026-11-24T09:00:00.000Z',
    mode: 'tax-smart',
    totalAccountValue: 10000,
    trades,
  } as unknown as RebalancePlan;
}

describe('toCsv / escapeCsvField', () => {
  it('leaves plain fields alone', () => {
    expect(escapeCsvField('AAPL')).toBe('AAPL');
    expect(toCsv([['a', 'b'], ['c', 'd']])).toBe('a,b\nc,d\n');
  });

  it('quotes fields with commas, quotes or newlines', () => {
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
    expect(toCsv([['a,b', 'x']])).toBe('"a,b",x\n');
  });

  it('returns an empty string for no rows', () => {
    expect(toCsv([])).toBe('');
  });
});

describe('ordersFillsCsv', () => {
  it('emits one row per fill with the order, fill and cost-basis columns', () => {
    const csv = ordersFillsCsv(
      [order()],
      [
        fill(),
        fill({ id: 'fill-2', quantity: 2, price: 99.3, filledAt: '2026-11-24T10:02:00.000Z' }),
      ],
      { AAPL: 95.5 },
    );
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('order_id,broker_order_id,symbol,side,order_type,quantity');
    expect(lines[0]).toContain('cost_basis_per_share,fee');
    expect(lines[1]).toContain('order-1,BRK-1,AAPL,BUY,limit,10,6,99.25,partially-filled,byoe,false,robinhood-mcp,plan-1');
    expect(lines[1]).toContain('fill-1,4,99.2,2026-11-24T10:01:00.000Z,95.5,');
    expect(lines[2]).toContain('fill-2,2,99.3,2026-11-24T10:02:00.000Z,95.5,');
    // Fees are not recorded in the trade log, so the fee column is empty.
    for (const line of lines.slice(1)) expect(line.endsWith(',')).toBe(true);
  });

  it('emits one row with empty fill columns for an order with no fills', () => {
    const csv = ordersFillsCsv([order({ filledQuantity: 0, status: 'pending' })], [], { AAPL: 95.5 });
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('order-1,BRK-1,AAPL,BUY,limit,10,0,99.25,pending');
    expect(lines[1]).toContain(',,,,95.5,');
  });

  it('quotes a note containing a comma', () => {
    const csv = ordersFillsCsv([order({ note: 'buy, then hold' })], [], {});
    expect(csv).toContain('"buy, then hold"');
  });

  it('keeps fills whose order is missing instead of dropping them', () => {
    const csv = ordersFillsCsv([], [fill()], { AAPL: 95.5 });
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('fill-1,4,99.2,2026-11-24T10:01:00.000Z,95.5,');
  });
});

describe('rebalancePlansCsv', () => {
  it('shows recommended vs filled for a partially filled trade', () => {
    const csv = rebalancePlansCsv(
      [plan([trade()])],
      [order()],
      [
        fill(),
        fill({ id: 'fill-2', quantity: 2, price: 99.3, filledAt: '2026-11-24T10:02:00.000Z' }),
      ],
    );
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('plan_id,plan_timestamp,plan_mode,total_account_value,trade_symbol');
    expect(lines[0]).toContain('recommended_notional,filled_quantity,filled_price,filled_notional,order_status');
    expect(lines[1]).toContain('plan-1,2026-11-24T09:00:00.000Z,tax-smart,10000,AAPL,BUY,10,99.25,99.25,992.5');
    // Filled: 6 shares at a volume-weighted 99.2333... for 595.4 notional.
    expect(lines[1]).toContain('6,99.23333333333333,595.4,partially-filled');
  });

  it('leaves the filled columns empty for a trade that was never placed', () => {
    const csv = rebalancePlansCsv([plan([trade(), trade({ id: 'trade-2', symbol: 'MSFT', shares: 5, estimatedPrice: 300, limitPrice: 300 })])], [order()], []);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('plan-1,2026-11-24T09:00:00.000Z,tax-smart,10000,MSFT,BUY,5,300,300,1500,,,,');
  });

  it('shows a placed-but-unfilled trade with zero filled quantity', () => {
    const csv = rebalancePlansCsv(
      [plan([trade()])],
      [order({ filledQuantity: 0, status: 'pending' })],
      [],
    );
    const lines = csv.trim().split('\n');
    expect(lines[1]).toContain('0,,,pending');
  });
});
