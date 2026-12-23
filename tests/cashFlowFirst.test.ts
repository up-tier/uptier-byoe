import { describe, expect, it } from 'vitest';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { calculateSleevePlan } from '../src/core/rebalancing/sleeves.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { Sleeve } from '../src/core/types/sleeve.js';

// AAPL 50 / MSFT 50, $11,000 total, $1,000 cash. The reserve is $110, so
// $890 is available; AAPL is $245 under target and MSFT is $645 under target.
const balancedRecipe: Recipe = {
  id: 'rec-balanced',
  name: 'Balanced',
  targetWeights: [
    { symbol: 'AAPL', weight: 50 },
    { symbol: 'MSFT', weight: 50 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const balancedSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 1000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 26, lastPrice: 200, currentValue: 5200 },
    { symbol: 'MSFT', quantity: 12, lastPrice: 400, currentValue: 4800 },
  ],
  totalCash: 1000,
  totalInvestedEquity: 10000,
  totalAccountValue: 11000,
  lastUpdated: '2026-01-01T00:00:00.000Z',
};

// The overweight fixture from rebalancer.test.ts: AAPL is 20% overweight
// ($6,000 of a $10,000 account against a 40% target) and SCHD is unheld.
const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sampleSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 30, lastPrice: 200, currentValue: 6000 },
    { symbol: 'MSFT', quantity: 5, lastPrice: 400, currentValue: 2000 },
  ],
  totalCash: 2000,
  totalInvestedEquity: 8000,
  totalAccountValue: 10000,
  lastUpdated: '2026-01-01T00:00:00.000Z',
};

describe('cash-flow-first rebalancing', () => {
  it('deploys cash only to underweight holdings, with no sells', () => {
    const plan = calculateRebalancePlan(balancedRecipe, balancedSnapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400 },
      cashToDeploy: 500,
    });

    expect(plan.mode).toBe('cash-flow-first');
    expect(plan.sellOrders).toHaveLength(0);
    expect(plan.buyOrders).toHaveLength(1);
    expect(plan.buyOrders[0].symbol).toBe('MSFT');
    expect(plan.buyOrders[0].shares).toBe(1.25);
    expect(plan.buyOrders[0].notionalValue).toBe(500);
    expect(plan.buyOrders[0].orderType).toBe('limit');
    expect(plan.buyOrders[0].limitPrice).toBe(400);
    expect(plan.trades.every((trade) => trade.side === 'BUY')).toBe(true);
    expect(plan.cashFlowSummary?.cashToDeploy).toBe(500);
    expect(plan.cashFlowSummary?.deployedCash).toBe(500);
    expect(plan.cashFlowSummary?.undeployedCash).toBe(0);
    expect(plan.cashFlowSummary?.forcedSells).toEqual([]);
  });

  it('defaults the deposit to the available cash', () => {
    const plan = calculateRebalancePlan(balancedRecipe, balancedSnapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400 },
    });

    expect(plan.cashFlowSummary?.cashToDeploy).toBe(890);
    expect(plan.buyOrders).toHaveLength(2);
    expect(plan.buyOrders[0].symbol).toBe('MSFT');
    expect(plan.buyOrders[0].shares).toBe(1.6125);
    expect(plan.buyOrders[0].notionalValue).toBe(645);
    expect(plan.buyOrders[1].symbol).toBe('AAPL');
    expect(plan.buyOrders[1].shares).toBe(1.225);
    expect(plan.buyOrders[1].notionalValue).toBe(245);
    expect(plan.cashFlowSummary?.deployedCash).toBe(890);
    expect(plan.cashFlowSummary?.undeployedCash).toBe(0);
    expect(plan.sellOrders).toHaveLength(0);
  });

  it('forces a sell when buys alone cannot reach target', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400, SCHD: 80 },
      cashToDeploy: 1000,
    });

    expect(plan.buyOrders).toHaveLength(1);
    expect(plan.buyOrders[0].symbol).toBe('SCHD');
    expect(plan.buyOrders[0].shares).toBe(12.5);
    expect(plan.buyOrders[0].notionalValue).toBe(1000);
    expect(plan.sellOrders).toHaveLength(1);
    expect(plan.sellOrders[0].symbol).toBe('AAPL');
    expect(plan.sellOrders[0].shares).toBe(10.2);
    expect(plan.sellOrders[0].notionalValue).toBe(2040);
    expect(plan.sellOrders[0].reason).toContain('Forced sell');
    expect(plan.cashFlowSummary?.cashToDeploy).toBe(1000);
    expect(plan.cashFlowSummary?.deployedCash).toBe(1000);
    expect(plan.cashFlowSummary?.undeployedCash).toBe(2040);
    expect(plan.cashFlowSummary?.forcedSells.map((forced) => forced.symbol)).toEqual(['AAPL']);
    expect(plan.cashFlowSummary?.noBuySymbols).toEqual([]);
  });

  it('lists holdings already at or above target as no-buy', () => {
    const recipe: Recipe = { ...balancedRecipe, id: 'rec-nobuy', name: 'No Buy' };
    const snapshot: AccountSnapshot = {
      ...balancedSnapshot,
      positions: [
        { symbol: 'AAPL', quantity: 28, lastPrice: 200, currentValue: 5600 },
        { symbol: 'MSFT', quantity: 11, lastPrice: 400, currentValue: 4400 },
      ],
    };
    const plan = calculateRebalancePlan(recipe, snapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400 },
      cashToDeploy: 500,
    });

    expect(plan.buyOrders).toHaveLength(1);
    expect(plan.buyOrders[0].symbol).toBe('MSFT');
    expect(plan.buyOrders[0].notionalValue).toBe(500);
    expect(plan.sellOrders).toHaveLength(0);
    expect(plan.cashFlowSummary?.noBuySymbols).toEqual(['AAPL']);
    expect(plan.cashFlowSummary?.forcedSells).toEqual([]);
  });

  it('proposes no trades when the deposit is zero', () => {
    const plan = calculateRebalancePlan(sampleRecipe, sampleSnapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400, SCHD: 80 },
      cashToDeploy: 0,
    });

    expect(plan.trades).toHaveLength(0);
    expect(plan.sellOrders).toHaveLength(0);
    expect(plan.buyOrders).toHaveLength(0);
    expect(plan.cashFlowSummary?.cashToDeploy).toBe(0);
    expect(plan.cashFlowSummary?.deployedCash).toBe(0);
    expect(plan.cashFlowSummary?.undeployedCash).toBe(0);
  });

  it('lets the wash-sale guard block a forced sell', () => {
    const recipe: Recipe = {
      id: 'rec-wash',
      name: 'Wash',
      targetWeights: [
        { symbol: 'VOO', weight: 50 },
        { symbol: 'VTI', weight: 50 },
      ],
      driftBand: { thresholdPercent: 2.0 },
      cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
      excludedHoldings: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const snapshot: AccountSnapshot = {
      accountId: 'acc-1',
      brokerName: 'Robinhood',
      settledCash: 0,
      unsettledCash: 0,
      cashSweeps: [],
      positions: [
        { symbol: 'VOO', quantity: 40, lastPrice: 200, currentValue: 8000, costBasis: 10000 },
        { symbol: 'VTI', quantity: 10, lastPrice: 200, currentValue: 2000, costBasis: 2000 },
      ],
      totalCash: 0,
      totalInvestedEquity: 10000,
      totalAccountValue: 10000,
      lastUpdated: '2026-11-23T00:00:00.000Z',
    };
    const plan = calculateRebalancePlan(recipe, snapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { VOO: 200, VTI: 200 },
      cashToDeploy: 1000,
      washSale: {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 40, costBasisPerShare: 250 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-13T00:00:00.000Z' }],
      },
    });

    expect(plan.buyOrders.map((trade) => trade.symbol)).toContain('VTI');
    expect(plan.sellOrders.map((trade) => trade.symbol)).not.toContain('VOO');
    expect(plan.blockedTrades?.map((trade) => trade.symbol)).toContain('VOO');
    expect(
      plan.washSaleDecisions?.some(
        (decision) => decision.symbol === 'VOO' && decision.action === 'blocked',
      ),
    ).toBe(true);
  });

  it('caps each buy at the per-order notional limit', () => {
    const recipe: Recipe = { ...balancedRecipe, id: 'rec-cap', name: 'Cap' };
    const snapshot: AccountSnapshot = {
      accountId: 'acc-1',
      brokerName: 'Robinhood',
      settledCash: 400000,
      unsettledCash: 0,
      cashSweeps: [],
      positions: [
        { symbol: 'AAPL', quantity: 2500, lastPrice: 200, currentValue: 500000 },
        { symbol: 'MSFT', quantity: 250, lastPrice: 400, currentValue: 100000 },
      ],
      totalCash: 400000,
      totalInvestedEquity: 600000,
      totalAccountValue: 1000000,
      lastUpdated: '2026-01-01T00:00:00.000Z',
    };
    const plan = calculateRebalancePlan(recipe, snapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400 },
      cashToDeploy: 500000,
    });

    expect(plan.buyOrders).toHaveLength(1);
    expect(plan.buyOrders[0].symbol).toBe('MSFT');
    expect(plan.buyOrders[0].shares).toBe(625);
    expect(plan.buyOrders[0].notionalValue).toBe(250000);
    expect(plan.buyOrders.every((trade) => trade.notionalValue <= 250000)).toBe(true);
    expect(plan.cashFlowSummary?.cashToDeploy).toBe(500000);
    expect(plan.cashFlowSummary?.deployedCash).toBe(250000);
    expect(plan.cashFlowSummary?.undeployedCash).toBe(250000);
    expect(plan.cashFlowSummary?.noBuySymbols).toEqual(['AAPL']);
  });

  it('scales the deposit by sleeve allocation in a sleeve plan', () => {
    const sleeve: Sleeve = {
      id: 'sleeve-1',
      name: 'Core',
      accountId: 'acc-1',
      brokerIds: ['acc-1'],
      targetWeights: [
        { symbol: 'AAPL', weight: 50 },
        { symbol: 'MSFT', weight: 50 },
      ],
      allocationPercent: 50,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const sleevePlan = calculateSleevePlan(sleeve, balancedSnapshot, {
      mode: 'cash-flow-first',
      supportsFractional: true,
      priceLookup: { AAPL: 200, MSFT: 400 },
      cashToDeploy: 1000,
    });

    expect(sleevePlan.plan.cashFlowSummary?.cashToDeploy).toBe(500);
    expect(sleevePlan.plan.buyOrders).toHaveLength(1);
    expect(sleevePlan.plan.buyOrders[0].symbol).toBe('MSFT');
    expect(sleevePlan.plan.buyOrders[0].notionalValue).toBe(397.52);
    expect(sleevePlan.plan.cashFlowSummary?.deployedCash).toBe(397.52);
  });
});

