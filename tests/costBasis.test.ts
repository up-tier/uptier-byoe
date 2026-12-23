import { describe, it, expect } from 'vitest';
import { preserveCostBasis } from '../src/core/storage/costBasis';
import type { AccountSnapshot } from '../src/core/types/portfolio';

function snapshot(positions: { symbol: string; quantity: number; lastPrice: number; costBasis?: number }[]): AccountSnapshot {
  return {
    accountId: 'acct-1',
    brokerName: 'Robinhood',
    settledCash: 2000,
    unsettledCash: 0,
    totalAccountValue: 10000,
    totalInvestedEquity: 8000,
    totalCash: 2000,
    positions: positions.map((p) => ({ ...p, currentValue: p.quantity * p.lastPrice })),
    cashSweepFunds: [],
    lastUpdated: '2026-11-24T10:00:00.000Z',
  };
}

describe('preserveCostBasis', () => {
  it('keeps the stored per-share cost basis when the fresh snapshot reports none', () => {
    const previous = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 200, costBasis: 150 }]);
    const next = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 205 }]);
    expect(preserveCostBasis(previous, next).positions[0].costBasis).toBe(150);
  });

  it('prefers the fresh snapshot cost basis when one is reported', () => {
    const previous = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 200, costBasis: 150 }]);
    const next = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 205, costBasis: 160 }]);
    expect(preserveCostBasis(previous, next).positions[0].costBasis).toBe(160);
  });

  it('leaves a symbol alone when neither snapshot has a cost basis', () => {
    const previous = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 200 }]);
    const next = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 205 }]);
    expect(preserveCostBasis(previous, next).positions[0].costBasis).toBeUndefined();
  });

  it('returns the fresh snapshot unchanged when there is no previous snapshot', () => {
    const next = snapshot([{ symbol: 'AAPL', quantity: 10, lastPrice: 205 }]);
    expect(preserveCostBasis(undefined, next)).toBe(next);
  });

  it('preserves cost basis per symbol, not across symbols', () => {
    const previous = snapshot([
      { symbol: 'AAPL', quantity: 10, lastPrice: 200, costBasis: 150 },
      { symbol: 'MSFT', quantity: 5, lastPrice: 400, costBasis: 80 },
    ]);
    const next = snapshot([
      { symbol: 'AAPL', quantity: 10, lastPrice: 205 },
      { symbol: 'MSFT', quantity: 5, lastPrice: 410, costBasis: 90 },
    ]);
    const result = preserveCostBasis(previous, next);
    expect(result.positions.find((p) => p.symbol === 'AAPL')?.costBasis).toBe(150);
    expect(result.positions.find((p) => p.symbol === 'MSFT')?.costBasis).toBe(90);
  });
});
