import { describe, expect, it } from 'vitest';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { DEFAULT_REPLACEMENTS, evaluateWashSale } from '../src/core/rebalancing/washSale.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

function trade(overrides: Partial<PlannedTrade> & { symbol: string }): PlannedTrade {
  return {
    id: 'trade-' + overrides.symbol + '-' + overrides.side,
    symbol: overrides.symbol,
    side: overrides.side ?? 'SELL',
    shares: overrides.shares ?? 10,
    notionalValue: overrides.notionalValue ?? 2000,
    estimatedPrice: overrides.estimatedPrice ?? 200,
    currentWeight: 0,
    projectedWeight: 0,
    reason: 'test',
    isFractional: false,
    status: 'PENDING',
    ...overrides,
  };
}

describe('wash-sale guard', () => {
  it('blocks a loss sale repurchased within 30 days', () => {
    const result = evaluateWashSale(
      [trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 })],
      {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-13T00:00:00.000Z' }],
      },
    );
    expect(result.blockedTrades.map((t) => t.symbol)).toEqual(['VOO']);
    expect(result.allowedTrades).toEqual([]);
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].lossAmount).toBe(1000);
  });

  it('allows a loss sale when the purchase was outside 30 days', () => {
    const result = evaluateWashSale(
      [trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 })],
      {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-10-10T00:00:00.000Z' }],
      },
    );
    expect(result.blockedTrades).toEqual([]);
    expect(result.allowedTrades).toHaveLength(1);
    expect(result.decisions[0].action).toBe('allowed');
  });

  it('does not block a gain sale', () => {
    const result = evaluateWashSale(
      [trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 })],
      {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 150 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-13T00:00:00.000Z' }],
      },
    );
    expect(result.blockedTrades).toEqual([]);
    expect(result.allowedTrades).toHaveLength(1);
  });

  it('proposes a replacement security instead of repurchasing the same one', () => {
    const sell = trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 });
    const buy = trade({ symbol: 'VOO', side: 'BUY', shares: 10, estimatedPrice: 200 });
    const result = evaluateWashSale([sell, buy], {
      asOfDate: '2026-11-23T00:00:00.000Z',
      taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
      priceLookup: { VTI: 250 },
    });
    expect(result.blockedTrades.map((t) => t.symbol + ':' + t.side)).toContain('VOO:SELL');
    expect(result.blockedTrades.map((t) => t.symbol + ':' + t.side)).toContain('VOO:BUY');
    expect(result.replacementTrades).toHaveLength(1);
    expect(result.replacementTrades[0].symbol).toBe(DEFAULT_REPLACEMENTS.VOO);
    expect(result.replacementTrades[0].side).toBe('BUY');
    // Sized from the replacement's OWN price: the $2,000 repurchase
    // notional buys 8 VTI at $250 — not 10 shares at VOO's $200.
    expect(result.replacementTrades[0].shares).toBe(8);
    expect(result.replacementTrades[0].estimatedPrice).toBe(250);
    expect(result.replacementTrades[0].limitPrice).toBe(250);
    expect(result.replacementTrades[0].notionalValue).toBe(2000);
    expect(result.decisions.find((d) => d.action === 'replaced')?.replacementSymbol).toBe('VTI');
  });

  it('proposes no replacement trade when the replacement symbol has no price', () => {
    const sell = trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 });
    const buy = trade({ symbol: 'VOO', side: 'BUY', shares: 10, estimatedPrice: 200 });
    const result = evaluateWashSale([sell, buy], {
      asOfDate: '2026-11-23T00:00:00.000Z',
      taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
      // No priceLookup: VTI cannot be priced, so no order is fabricated.
    });
    expect(result.replacementTrades).toEqual([]);
    expect(result.blockedTrades.map((t) => t.symbol + ':' + t.side)).toContain('VOO:SELL');
    expect(result.blockedTrades.map((t) => t.symbol + ':' + t.side)).toContain('VOO:BUY');
    const decision = result.decisions.find((d) => d.symbol === 'VOO' && d.side === 'SELL');
    expect(decision?.action).toBe('blocked');
    expect(decision?.reason).toContain('no price is available');
  });

  it('blocks ALL planned repurchases of the sold symbol, not just the first', () => {
    const sell = trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 });
    const buy1 = trade({ id: 'buy-1', symbol: 'VOO', side: 'BUY', shares: 5, notionalValue: 1000, estimatedPrice: 200 });
    const buy2 = trade({ id: 'buy-2', symbol: 'VOO', side: 'BUY', shares: 5, notionalValue: 1000, estimatedPrice: 200 });
    const result = evaluateWashSale([sell, buy1, buy2], {
      asOfDate: '2026-11-23T00:00:00.000Z',
      taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
      priceLookup: { VTI: 250 },
    });
    expect(result.allowedTrades.filter((t) => t.side === 'BUY' && t.symbol === 'VOO')).toEqual([]);
    expect(result.blockedTrades.map((t) => t.id)).toEqual(expect.arrayContaining(['buy-1', 'buy-2']));
    // The replacement redirects the COMBINED repurchase notional ($2,000).
    expect(result.replacementTrades).toHaveLength(1);
    expect(result.replacementTrades[0].notionalValue).toBe(2000);
    expect(result.replacementTrades[0].shares).toBe(8);
  });

  it('flags instead of blocking in flag mode', () => {
    const result = evaluateWashSale(
      [trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 })],
      {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-20T00:00:00.000Z' }],
        mode: 'flag',
      },
    );
    expect(result.blockedTrades).toEqual([]);
    expect(result.allowedTrades).toHaveLength(1);
    expect(result.decisions[0].action).toBe('flagged');
  });
});

describe('cross-account wash-sale coordination', () => {
  const lossContext = {
    asOfDate: '2026-11-23T00:00:00.000Z',
    taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 300 }],
    accountId: 'broker-a',
    accountName: 'Alpaca',
  };
  const lossSale = trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 });

  it('blocks a loss sale when the repurchase was at another account and names it', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      recentPurchases: [
        { symbol: 'VOO', quantity: 5, date: '2026-11-20T00:00:00.000Z', accountId: 'broker-b', accountName: 'Fidelity' },
      ],
    });
    expect(result.blockedTrades.map((t) => t.symbol)).toEqual(['VOO']);
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].reason).toContain('Fidelity');
    expect(result.decisions[0].reason).toContain('accounts not connected to BYOE');
  });

  it('allows a loss sale when the other-account purchase was more than 30 days ago', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      recentPurchases: [
        { symbol: 'VOO', quantity: 5, date: '2026-10-10T00:00:00.000Z', accountId: 'broker-b', accountName: 'Fidelity' },
      ],
    });
    expect(result.blockedTrades).toEqual([]);
    expect(result.allowedTrades).toHaveLength(1);
    expect(result.decisions[0].action).toBe('allowed');
  });

  it('blocks on a lot bought recently at another account even with no transaction record', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      otherAccountLots: [
        {
          lot: { symbol: 'VOO', quantity: 5, costBasisPerShare: 210, purchaseDate: '2026-11-15' },
          accountId: 'broker-b',
          accountName: 'Schwab',
        },
      ],
    });
    expect(result.blockedTrades.map((t) => t.symbol)).toEqual(['VOO']);
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].reason).toContain('Schwab');
    expect(result.decisions[0].reason).toContain('lot held at Schwab');
    expect(result.decisions[0].reason).toContain('accounts not connected to BYOE');
    expect(result.decisions[0].purchaseDate).toBe('2026-11-15');
  });

  it('ignores another-account lots with no purchase date and old lots', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      otherAccountLots: [
        { lot: { symbol: 'VOO', quantity: 5, costBasisPerShare: 210 }, accountId: 'broker-b', accountName: 'Schwab' },
        {
          lot: { symbol: 'VOO', quantity: 5, costBasisPerShare: 210, purchaseDate: '2026-09-01' },
          accountId: 'broker-b',
          accountName: 'Schwab',
        },
      ],
    });
    expect(result.blockedTrades).toEqual([]);
    expect(result.decisions[0].action).toBe('allowed');
  });

  it('does not label a same-account purchase as cross-account', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      recentPurchases: [
        { symbol: 'VOO', quantity: 5, date: '2026-11-20T00:00:00.000Z', accountId: 'broker-a', accountName: 'Alpaca' },
      ],
    });
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].reason).not.toContain('Alpaca');
    expect(result.decisions[0].reason).not.toContain('accounts not connected to BYOE');
  });

  it('does not label an unattributed purchase as cross-account', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-20T00:00:00.000Z' }],
    });
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].reason).not.toContain('accounts not connected to BYOE');
  });

  it('flags instead of blocking in flag mode and still names the other account', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      mode: 'flag',
      recentPurchases: [
        { symbol: 'VOO', quantity: 5, date: '2026-11-20T00:00:00.000Z', accountId: 'broker-b', accountName: 'Fidelity' },
      ],
    });
    expect(result.blockedTrades).toEqual([]);
    expect(result.allowedTrades).toHaveLength(1);
    expect(result.decisions[0].action).toBe('flagged');
    expect(result.decisions[0].reason).toContain('Fidelity');
    expect(result.decisions[0].reason).toContain('accounts not connected to BYOE');
  });

  it('never blocks a gain sale, even with a cross-account repurchase', () => {
    const result = evaluateWashSale(
      [trade({ symbol: 'VOO', side: 'SELL', shares: 10, estimatedPrice: 200 })],
      {
        ...lossContext,
        taxLots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 150 }],
        recentPurchases: [
          { symbol: 'VOO', quantity: 5, date: '2026-11-20T00:00:00.000Z', accountId: 'broker-b', accountName: 'Fidelity' },
        ],
      },
    );
    expect(result.blockedTrades).toEqual([]);
    expect(result.allowedTrades).toHaveLength(1);
  });

  it('blocks on a substantially identical security bought at another account', () => {
    const result = evaluateWashSale([lossSale], {
      ...lossContext,
      identicalGroups: [['VOO', 'IVV']],
      recentPurchases: [
        { symbol: 'IVV', quantity: 5, date: '2026-11-20T00:00:00.000Z', accountId: 'broker-b', accountName: 'Fidelity' },
      ],
    });
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].reason).toContain('Fidelity');
  });
});

describe('wash-sale guard in the rebalancer', () => {
  it('blocks a loss sale in a full rebalance plan', () => {
    const recipe: Recipe = {
      id: 'recipe-1',
      name: 'Test',
      targetWeights: [
        { symbol: 'VOO', weight: 50 },
        { symbol: 'VTI', weight: 50 },
      ],
      driftBand: { thresholdPercent: 2 },
      cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
      excludedHoldings: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const snapshot: AccountSnapshot = {
      accountId: 'acc-1',
      brokerName: 'Test',
      settledCash: 0,
      unsettledCash: 0,
      cashSweeps: [],
      positions: [
        { symbol: 'VOO', quantity: 40, lastPrice: 200, currentValue: 8000, costBasis: 250 },
        { symbol: 'VTI', quantity: 10, lastPrice: 200, currentValue: 2000, costBasis: 200 },
      ],
      totalCash: 0,
      totalInvestedEquity: 10000,
      totalAccountValue: 10000,
      lastUpdated: '2026-11-23T00:00:00.000Z',
    };
    const plan = calculateRebalancePlan(recipe, snapshot, {
      mode: 'full',
      washSale: {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 40, costBasisPerShare: 250 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-13T00:00:00.000Z' }],
      },
    });
    expect(plan.sellOrders.map((t) => t.symbol)).not.toContain('VOO');
    expect(plan.washSaleDecisions?.some((d) => d.symbol === 'VOO' && d.action === 'blocked')).toBe(true);
    expect(plan.blockedTrades?.map((t) => t.symbol)).toContain('VOO');
  });
});
