import { describe, expect, it } from 'vitest';
import { reconcile } from '../src/core/rebalancing/reconcile.js';
import type { PositionHolding } from '../src/core/types/portfolio.js';
import type { ExternalTransaction } from '../src/core/types/reconcile.js';
import type { TaxLot } from '../src/core/types/rebalance.js';

function holding(symbol: string, quantity: number, lastPrice: number, extra: Partial<PositionHolding> = {}): PositionHolding {
  return { symbol, quantity, lastPrice, currentValue: quantity * lastPrice, ...extra };
}

function lot(symbol: string, quantity: number, costBasisPerShare: number, purchaseDate?: string): TaxLot {
  return { symbol, quantity, costBasisPerShare, purchaseDate };
}

function tx(date: string, symbol: string, side: 'buy' | 'sell', quantity: number, price: number, fees = 0): ExternalTransaction {
  return { date, symbol, side, quantity, price, fees };
}

describe('reconcile builds and updates tax lots', () => {
  it('synthesises one lot from the average basis for a legacy holding', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 450, { costBasis: 400 })], plannedTrades: [] },
      { transactions: [] },
    );
    const corrected = report.correctedHoldings.find((h) => h.symbol === 'VOO');
    expect(corrected?.lots).toHaveLength(1);
    expect(corrected?.lots?.[0]).toMatchObject({ quantity: 10, costBasisPerShare: 400 });
  });

  it('adds a lot for a buy and merges a same-day, same-price buy', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 450, { costBasis: 400 })], plannedTrades: [] },
      {
        transactions: [
          tx('2026-06-01', 'VOO', 'buy', 5, 420),
          tx('2026-06-01', 'VOO', 'buy', 3, 420),
          tx('2026-06-02', 'VOO', 'buy', 2, 430),
        ],
      },
    );
    const corrected = report.correctedHoldings.find((h) => h.symbol === 'VOO');
    expect(corrected?.quantity).toBe(20);
    // One legacy lot + one merged 2026-06-01 lot (8 shares) + one 2026-06-02 lot.
    expect(corrected?.lots).toHaveLength(3);
    expect(corrected?.lots?.find((l) => l.purchaseDate === '2026-06-01')?.quantity).toBe(8);
  });

  it('records the realised gain from the consumed lots on a sell (FIFO)', () => {
    const report = reconcile(
      {
        holdings: [
          holding('VOO', 30, 450, {
            lots: [
              lot('VOO', 10, 300, '2023-03-10'),
              lot('VOO', 10, 400, '2024-01-15'),
              lot('VOO', 10, 500, '2025-06-01'),
            ],
          }),
        ],
        plannedTrades: [],
      },
      { transactions: [tx('2026-07-01', 'VOO', 'sell', 10, 450)] },
    );
    // FIFO sells the $300 lot: +$1,500. The $400 average would say +$500.
    expect(report.realizedGains).toHaveLength(1);
    expect(report.realizedGains?.[0].gainLoss).toBeCloseTo(1500);
    expect(report.realizedGains?.[0].proceeds).toBe(4500);
    expect(report.realizedGains?.[0].costBasis).toBeCloseTo(3000);
    const corrected = report.correctedHoldings.find((h) => h.symbol === 'VOO');
    expect(corrected?.quantity).toBe(20);
    expect(corrected?.lots).toHaveLength(2);
    expect(corrected?.lots?.some((l) => l.costBasisPerShare === 300)).toBe(false);
  });

  it('highest-cost selection harvests the loss on the same sale', () => {
    const report = reconcile(
      {
        holdings: [
          holding('VOO', 30, 450, {
            lots: [
              lot('VOO', 10, 300, '2023-03-10'),
              lot('VOO', 10, 400, '2024-01-15'),
              lot('VOO', 10, 500, '2025-06-01'),
            ],
          }),
        ],
        plannedTrades: [],
      },
      { transactions: [tx('2026-07-01', 'VOO', 'sell', 10, 450)] },
      { lotSelection: { method: 'highest-cost' } },
    );
    expect(report.realizedGains?.[0].gainLoss).toBeCloseTo(-500);
  });

  it('falls back to the average cost when no lots are known', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 450, { costBasis: 400 })], plannedTrades: [] },
      { transactions: [tx('2026-07-01', 'VOO', 'sell', 4, 450)] },
    );
    expect(report.realizedGains?.[0].gainLoss).toBeCloseTo(200);
  });

  it('records no realised gain when no basis is known at all', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 450)], plannedTrades: [] },
      { transactions: [tx('2026-07-01', 'VOO', 'sell', 4, 450)] },
    );
    expect(report.realizedGains).toEqual([]);
  });

  it('dedupes realised gains by transaction: applying the same sale twice records it once', () => {
    const expected = {
      holdings: [holding('VOO', 10, 450, { costBasis: 400 })],
      plannedTrades: [],
    };
    const external = { transactions: [tx('2026-07-01', 'VOO', 'sell', 4, 450)] };
    const first = reconcile(expected, external);
    expect(first.realizedGains).toHaveLength(1);
    const second = reconcile(expected, external, { alreadyAppliedKeys: first.appliedKeys });
    expect(second.newTransactions).toHaveLength(0);
    expect(second.realizedGains).toEqual([]);
  });

  it('keeps the snapshot lots when they explain the snapshot quantity', () => {
    const snapshot = {
      accountId: 'acct-1', brokerName: 'Test', settledCash: 0, unsettledCash: 0, cashSweeps: [],
      positions: [
        holding('VOO', 20, 450, {
          lots: [lot('VOO', 10, 300, '2023-03-10'), lot('VOO', 10, 400, '2024-01-15')],
        }),
      ],
      totalCash: 0, totalInvestedEquity: 9000, totalAccountValue: 9000, lastUpdated: '2026-07-01T00:00:00.000Z',
    };
    const report = reconcile(
      { holdings: [holding('VOO', 20, 450)], plannedTrades: [] },
      { transactions: [], positions: snapshot },
    );
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')?.lots).toHaveLength(2);
  });
});
