import { describe, expect, it } from 'vitest';
import {
  applyBuyToLots,
  averageCostBasis,
  consumeLots,
  getPositionLots,
  migratePositionLots,
  migrateSnapshotsLots,
  realizedGainForSale,
  summarizeRealizedGains,
} from '../src/core/rebalancing/taxLots.js';
import type { PositionHolding } from '../src/core/types/portfolio.js';
import type { RealizedGainRecord, TaxLot } from '../src/core/types/rebalance.js';

function lot(symbol: string, quantity: number, costBasisPerShare: number, purchaseDate?: string): TaxLot {
  return { symbol, quantity, costBasisPerShare, purchaseDate };
}

const LOTS: TaxLot[] = [
  lot('VOO', 10, 400, '2024-01-15'),
  lot('VOO', 10, 500, '2025-06-01'),
  lot('VOO', 10, 300, '2023-03-10'),
];

describe('lot consumption', () => {
  it('FIFO consumes the oldest lots first', () => {
    const result = consumeLots(LOTS, 15, 450, { method: 'fifo' });
    // Oldest is the 2023 lot at $300 (10 shares), then the 2024 lot at $400 (5 shares).
    expect(result.consumed.map((c) => c.quantity)).toEqual([10, 5]);
    expect(result.consumed[0].costBasisPerShare).toBe(300);
    expect(result.consumed[1].costBasisPerShare).toBe(400);
    expect(result.realizedGainLoss).toBeCloseTo((450 - 300) * 10 + (450 - 400) * 5);
    expect(result.remainingLots).toHaveLength(2);
    expect(result.remainingLots.find((l) => l.costBasisPerShare === 400)?.quantity).toBe(5);
    expect(result.remainingLots.find((l) => l.costBasisPerShare === 500)?.quantity).toBe(10);
  });

  it('highest-cost consumes the most expensive lots first', () => {
    const result = consumeLots(LOTS, 15, 450, { method: 'highest-cost' });
    expect(result.consumed.map((c) => c.costBasisPerShare)).toEqual([500, 400]);
    expect(result.realizedGainLoss).toBeCloseTo((450 - 500) * 10 + (450 - 400) * 5);
  });

  it('specific consumes the named lots in the given order, then FIFO for the rest', () => {
    const expensive = LOTS[1];
    const result = consumeLots(LOTS, 15, 450, {
      method: 'specific',
      specificLotIds: ['VOO|2025-06-01|500'],
    });
    expect(result.consumed[0].costBasisPerShare).toBe(500);
    expect(result.consumed[0].quantity).toBe(10);
    // Remainder falls back to FIFO: the oldest (2023, $300) lot.
    expect(result.consumed[1].costBasisPerShare).toBe(300);
    expect(result.consumed[1].quantity).toBe(5);
    expect(expensive.quantity).toBe(10); // input lots are not mutated
  });

  it('does not mutate the input lots', () => {
    const before = JSON.stringify(LOTS);
    consumeLots(LOTS, 5, 450, { method: 'fifo' });
    expect(JSON.stringify(LOTS)).toBe(before);
  });

  it('reports a shortfall when the lots hold fewer shares than requested', () => {
    const result = consumeLots(LOTS, 40, 450, { method: 'fifo' });
    expect(result.sharesConsumed).toBe(30);
    expect(result.remainingLots).toEqual([]);
  });
});

describe('realised gain/loss math', () => {
  it('computes the realised gain from the consumed lots, not the average', () => {
    // Average cost is $400; selling 10 at $450 is +$500 on average, but
    // FIFO sells the $300 lot: +$1,500.
    expect(realizedGainForSale(LOTS, 10, 450, { method: 'fifo' })).toBeCloseTo(1500);
    expect(realizedGainForSale(LOTS, 10, 450, { method: 'highest-cost' })).toBeCloseTo(-500);
  });

  it('prices a shortfall at the average cost instead of inventing a basis', () => {
    // 30 shares of lots at $450: FIFO gain is (150*10 + 50*10 - 50*10) = 1500.
    // 10 more shares at the $400 average: +$500. Total $2,000.
    expect(realizedGainForSale(LOTS, 40, 450, { method: 'fifo' })).toBeCloseTo(2000);
  });

  it('returns null when no lots are known', () => {
    expect(realizedGainForSale([], 10, 450, { method: 'fifo' })).toBeNull();
  });

  it('averageCostBasis is the quantity-weighted average', () => {
    expect(averageCostBasis(LOTS, 'VOO')).toBeCloseTo(400);
    expect(averageCostBasis(LOTS, 'QQQ')).toBeNull();
    expect(averageCostBasis([])).toBeNull();
  });
});

describe('buy merging', () => {
  it('merges same-day, same-price buys into one lot', () => {
    const lots = applyBuyToLots(LOTS, 'VOO', 5, 500, '2025-06-01');
    expect(lots).toHaveLength(3);
    expect(lots.find((l) => l.costBasisPerShare === 500)?.quantity).toBe(15);
  });

  it('adds a new lot for a different day or price', () => {
    const lots = applyBuyToLots(LOTS, 'VOO', 5, 510, '2025-06-01');
    expect(lots).toHaveLength(4);
    expect(lots[3].purchaseDate).toBe('2025-06-01');
    expect(lots[3].costBasisPerShare).toBe(510);
  });
});

describe('lot migration', () => {
  it('synthesises one lot from the average cost basis when lots are missing', () => {
    const position: PositionHolding = { symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500, costBasis: 400 };
    const migrated = migratePositionLots(position);
    expect(migrated.lots).toHaveLength(1);
    expect(migrated.lots?.[0]).toMatchObject({ symbol: 'VOO', quantity: 10, costBasisPerShare: 400 });
    expect(migrated.costBasis).toBe(400);
  });

  it('keeps stored lots and derives the average cost basis when it is missing', () => {
    const position: PositionHolding = {
      symbol: 'VOO', quantity: 30, lastPrice: 450, currentValue: 13500, lots: LOTS,
    };
    const migrated = migratePositionLots(position);
    expect(migrated.lots).toHaveLength(3);
    expect(migrated.costBasis).toBeCloseTo(400);
  });

  it('never overwrites lots or a cost basis that are already there', () => {
    const position: PositionHolding = {
      symbol: 'VOO', quantity: 30, lastPrice: 450, currentValue: 13500, costBasis: 400, lots: LOTS,
    };
    const migrated = migratePositionLots(position);
    expect(migrated.lots).toEqual(expect.arrayContaining([expect.objectContaining({ costBasisPerShare: 300 })]));
    expect(migrated.costBasis).toBe(400);
  });

  it('returns a position with neither lots nor a basis unchanged', () => {
    const position: PositionHolding = { symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500 };
    expect(migratePositionLots(position)).toBe(position);
  });

  it('getPositionLots synthesises from the average on read', () => {
    const position: PositionHolding = { symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500, costBasis: 400 };
    expect(getPositionLots(position)).toEqual([
      expect.objectContaining({ symbol: 'VOO', quantity: 10, costBasisPerShare: 400 }),
    ]);
    expect(getPositionLots({ symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500 })).toEqual([]);
  });

  it('migrateSnapshotsLots migrates every snapshot and leaves migrated ones alone', () => {
    const snapshots = {
      'broker-1': {
        accountId: 'broker-1', brokerName: 'Test', settledCash: 0, unsettledCash: 0, cashSweeps: [],
        positions: [
          { symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500, costBasis: 400 },
          { symbol: 'QQQ', quantity: 5, lastPrice: 400, currentValue: 2000 },
        ],
        totalCash: 0, totalInvestedEquity: 6500, totalAccountValue: 6500, lastUpdated: '2026-12-01T00:00:00.000Z',
      },
    };
    const migrated = migrateSnapshotsLots(snapshots);
    expect(migrated['broker-1'].positions[0].lots).toHaveLength(1);
    expect(migrated['broker-1'].positions[1].lots).toBeUndefined();
    // Idempotent: a second migration keeps the same lots.
    expect(migrateSnapshotsLots(migrated)['broker-1'].positions[0].lots).toEqual(
      migrated['broker-1'].positions[0].lots,
    );
  });
});

describe('tax-year summary', () => {
  const records: RealizedGainRecord[] = [
    { id: 'r1', symbol: 'VOO', quantity: 10, salePrice: 450, proceeds: 4500, costBasis: 4000, gainLoss: 500, date: '2026-03-01', source: 'reconcile' },
    { id: 'r2', symbol: 'QQQ', quantity: 5, salePrice: 300, proceeds: 1500, costBasis: 2000, gainLoss: -500, date: '2026-05-01', source: 'reconcile' },
    { id: 'r3', symbol: 'VOO', quantity: 2, salePrice: 460, proceeds: 920, costBasis: 800, gainLoss: 120, date: '2025-11-01', source: 'reconcile' },
  ];

  it('splits gains and losses for one year', () => {
    const summary = summarizeRealizedGains(records, 2026);
    expect(summary.realizedGain).toBe(500);
    expect(summary.realizedLoss).toBe(-500);
    expect(summary.netRealized).toBe(0);
    expect(summary.harvestedLosses).toBe(500);
    expect(summary.saleCount).toBe(2);
  });

  it('covers all years when no year is given', () => {
    expect(summarizeRealizedGains(records).netRealized).toBe(120);
    expect(summarizeRealizedGains(records).saleCount).toBe(3);
  });
});
