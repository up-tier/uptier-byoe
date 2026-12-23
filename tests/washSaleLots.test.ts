import { describe, expect, it } from 'vitest';
import { evaluateWashSale } from '../src/core/rebalancing/washSale.js';
import type { PlannedTrade, TaxLot } from '../src/core/types/rebalance.js';

function sell(id: string, symbol: string, shares: number, price: number): PlannedTrade {
  return {
    id, symbol, side: 'SELL', shares, notionalValue: shares * price, estimatedPrice: price,
    currentWeight: 0, projectedWeight: 0, reason: 'test', isFractional: false, status: 'PENDING',
  };
}

function buy(id: string, symbol: string, shares: number, price: number): PlannedTrade {
  return {
    id, symbol, side: 'BUY', shares, notionalValue: shares * price, estimatedPrice: price,
    currentWeight: 0, projectedWeight: 0, reason: 'test', isFractional: false, status: 'PENDING',
  };
}

function lot(symbol: string, quantity: number, costBasisPerShare: number, purchaseDate?: string): TaxLot {
  return { symbol, quantity, costBasisPerShare, purchaseDate };
}

// A position whose average cost ($400) is below the sale price ($450),
// so the average says "gain" — but the oldest lot was bought at $500,
// so selling it is a loss.
const MIXED_LOTS: TaxLot[] = [
  lot('VOO', 10, 500, '2025-06-01'),
  lot('VOO', 10, 300, '2023-03-10'),
];

describe('lot-aware wash-sale guard', () => {
  it('blocks a loss sale the average would call a gain (FIFO sells the high-cost lot first only when it is oldest)', () => {
    // FIFO sells the 2023 $300 lot first: a gain, so no wash sale.
    const fifo = evaluateWashSale(
      [sell('s1', 'VOO', 10, 450), buy('b1', 'VOO', 10, 450)],
      { taxLots: MIXED_LOTS, recentPurchases: [{ symbol: 'VOO', quantity: 10, date: new Date().toISOString().slice(0, 10) }] },
    );
    expect(fifo.decisions.find((d) => d.tradeId === 's1')?.action).toBe('allowed');

    // Highest-cost sells the $500 lot: a $500 loss, repurchased within 30 days — blocked.
    const highest = evaluateWashSale(
      [sell('s1', 'VOO', 10, 450), buy('b1', 'VOO', 10, 450)],
      {
        taxLots: MIXED_LOTS,
        lotSelection: { method: 'highest-cost' },
        recentPurchases: [{ symbol: 'VOO', quantity: 10, date: new Date().toISOString().slice(0, 10) }],
      },
    );
    expect(highest.blockedTrades.map((t) => t.id)).toContain('s1');
    expect(highest.decisions.find((d) => d.tradeId === 's1')?.lossAmount).toBeCloseTo(500);
  });

  it('sizes the loss from the consumed lots, not the average', () => {
    const result = evaluateWashSale(
      [sell('s1', 'VOO', 15, 450), buy('b1', 'VOO', 15, 450)],
      {
        taxLots: MIXED_LOTS,
        lotSelection: { method: 'highest-cost' },
        recentPurchases: [{ symbol: 'VOO', quantity: 15, date: new Date().toISOString().slice(0, 10) }],
      },
    );
    // Highest-cost: 10 shares of the $500 lot (-$500) + 5 of the $300 lot (+$750) = +$250 net: no loss, allowed.
    expect(result.decisions.find((d) => d.tradeId === 's1')?.action).toBe('allowed');
    expect(result.decisions.find((d) => d.tradeId === 's1')?.lossAmount).toBe(0);
  });

  it('specific-lot selection decides from the named lots', () => {
    const result = evaluateWashSale(
      [sell('s1', 'VOO', 10, 450), buy('b1', 'VOO', 10, 450)],
      {
        taxLots: MIXED_LOTS,
        lotSelection: { method: 'specific', specificLotIds: ['VOO|2025-06-01|500'] },
        recentPurchases: [{ symbol: 'VOO', quantity: 10, date: new Date().toISOString().slice(0, 10) }],
      },
    );
    expect(result.blockedTrades.map((t) => t.id)).toContain('s1');
    expect(result.decisions.find((d) => d.tradeId === 's1')?.lossAmount).toBeCloseTo(500);
  });

  it('still says it cannot tell when no lots are known', () => {
    const result = evaluateWashSale(
      [sell('s1', 'VOO', 10, 450), buy('b1', 'VOO', 10, 450)],
      { taxLots: [], recentPurchases: [{ symbol: 'VOO', quantity: 10, date: new Date().toISOString().slice(0, 10) }] },
    );
    expect(result.decisions.find((d) => d.tradeId === 's1')?.action).toBe('allowed');
    expect(result.decisions.find((d) => d.tradeId === 's1')?.reason).toMatch(/No cost-basis information/);
  });

  it('keeps the default replacement behaviour for a lot-aware loss sale', () => {
    const result = evaluateWashSale(
      [sell('s1', 'VOO', 10, 450), buy('b1', 'VOO', 10, 450)],
      {
        taxLots: MIXED_LOTS,
        lotSelection: { method: 'highest-cost' },
        priceLookup: { VTI: 300 },
        recentPurchases: [],
      },
    );
    expect(result.decisions.find((d) => d.tradeId === 's1')?.action).toBe('replaced');
    expect(result.decisions.find((d) => d.tradeId === 's1')?.replacementSymbol).toBe('VTI');
    expect(result.replacementTrades).toHaveLength(1);
    expect(result.replacementTrades[0].symbol).toBe('VTI');
  });
});
