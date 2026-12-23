import { describe, expect, it } from 'vitest';
import {
  parsePositionsSnapshot,
  parseTransactionsCsv,
  reconcile,
  reconcileWithLiveSnapshot,
  toRecentPurchases,
  transactionDedupeKey,
} from '../src/core/rebalancing/reconcile.js';
import { evaluateWashSale } from '../src/core/rebalancing/washSale.js';
import type { AccountSnapshot, PositionHolding } from '../src/core/types/portfolio.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';
import type { ExternalTransaction } from '../src/core/types/reconcile.js';

function holding(symbol: string, quantity: number, lastPrice: number, costBasis?: number): PositionHolding {
  return { symbol, quantity, lastPrice, currentValue: quantity * lastPrice, costBasis };
}

function plan(id: string, symbol: string, side: 'BUY' | 'SELL', shares: number, price: number): PlannedTrade {
  return {
    id, symbol, side, shares, notionalValue: shares * price, estimatedPrice: price,
    currentWeight: 0, projectedWeight: 0, reason: 'test', isFractional: false, status: 'PENDING',
  };
}

function tx(date: string, symbol: string, side: 'buy' | 'sell', quantity: number, price: number, fees = 0): ExternalTransaction {
  return { date, symbol, side, quantity, price, fees };
}

describe('reconcile matching', () => {
  it('matches an exact external trade to a planned trade', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [plan('p1', 'VOO', 'BUY', 2, 500)] },
      { transactions: [tx('2026-11-20', 'VOO', 'buy', 2, 500)], sourceName: 'broker csv' },
    );
    expect(report.transactions[0].status).toBe('matched');
    expect(report.planned[0].status).toBe('matched');
    expect(report.summary.matched).toBe(1);
    expect(report.summary.unplanned).toBe(0);
    expect(report.summary.missing).toBe(0);
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(12);
  });

  it('reports a partial match when only part of a planned trade happened', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [plan('p1', 'VOO', 'BUY', 4, 500)] },
      { transactions: [tx('2026-11-20', 'VOO', 'buy', 1, 500)] },
    );
    expect(report.transactions[0].status).toBe('partial');
    expect(report.transactions[0].matchedQuantity).toBe(1);
    expect(report.planned[0].status).toBe('partial');
    expect(report.summary.partial).toBe(1);
  });

  it('flags unplanned buys and sells', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [] },
      { transactions: [tx('2026-11-20', 'QQQ', 'buy', 3, 400), tx('2026-11-21', 'VOO', 'sell', 2, 510)] },
    );
    expect(report.transactions.map((m) => m.status)).toEqual(['unplanned', 'unplanned']);
    expect(report.summary.unplanned).toBe(2);
    expect(report.correctedHoldings.find((h) => h.symbol === 'QQQ')?.quantity).toBe(3);
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(8);
  });

  it('flags a planned trade that never happened as missing', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [plan('p1', 'VOO', 'SELL', 5, 500)] },
      { transactions: [] },
    );
    expect(report.planned[0].status).toBe('missing');
    expect(report.summary.missing).toBe(1);
  });

  it('flags quantity and price mismatches with reasons', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [plan('p1', 'VOO', 'BUY', 2, 500)] },
      { transactions: [tx('2026-11-20', 'VOO', 'buy', 5, 560)] },
    );
    expect(report.transactions[0].status).toBe('partial');
    expect(report.transactions[0].reasons.join(' ')).toMatch(/exceeds planned/);
    expect(report.transactions[0].reasons.join(' ')).toMatch(/Price/);
    expect(report.summary.mismatched).toBe(0);
  });
});

describe('cost-basis correction', () => {
  it('averages cost basis on buys and keeps it on sells', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 400)], plannedTrades: [] },
      { transactions: [tx('2026-11-20', 'VOO', 'buy', 10, 600), tx('2026-11-21', 'VOO', 'sell', 5, 550)] },
    );
    const voo = report.correctedHoldings.find((h) => h.symbol === 'VOO');
    expect(voo?.quantity).toBe(15);
    expect(voo?.costBasisPerShare).toBeCloseTo(500, 6);
    expect(voo?.costBasisTotal).toBeCloseTo(7500, 6);
  });

  it('adds fees to the buy cost basis', () => {
    const report = reconcile(
      { holdings: [], plannedTrades: [] },
      { transactions: [tx('2026-11-20', 'VTI', 'buy', 10, 200, 5)] },
    );
    const vti = report.correctedHoldings.find((h) => h.symbol === 'VTI');
    expect(vti?.costBasisPerShare).toBeCloseTo(200.5, 6);
  });

  it('clamps a sell that exceeds the holding and flags it', () => {
    const report = reconcile(
      { holdings: [holding('VOO', 2, 500, 480)], plannedTrades: [] },
      { transactions: [tx('2026-11-20', 'VOO', 'sell', 5, 500)] },
    );
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')).toBeUndefined();
    expect(report.positionMismatches.some((m) => m.field === 'quantity')).toBe(true);
  });
});

describe('idempotent re-apply', () => {
  it('re-running reconcile on the same file applies nothing twice', () => {
    const expected = { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [plan('p1', 'VOO', 'BUY', 2, 500)] };
    const external = { transactions: [tx('2026-11-20', 'VOO', 'buy', 2, 500)], sourceName: 'broker csv' };
    const first = reconcile(expected, external);
    expect(first.appliedKeys).toHaveLength(1);
    expect(first.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(12);
    const second = reconcile(expected, external, { alreadyAppliedKeys: first.appliedKeys });
    expect(second.newTransactions).toHaveLength(0);
    expect(second.alreadyAppliedKeys).toEqual(first.appliedKeys);
    expect(second.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(10);
    expect(second.transactions).toHaveLength(0);
  });

  it('uses a stable dedupe key, with the broker id when present', () => {
    const a = transactionDedupeKey(tx('2026-11-20', 'VOO', 'buy', 2, 500));
    const b = transactionDedupeKey(tx('2026-11-20', 'VOO', 'buy', 2, 500));
    expect(a).toBe(b);
    expect(a).toContain('2026-11-20');
    const withId = transactionDedupeKey({ ...tx('2026-11-20', 'VOO', 'buy', 2, 500), id: 'abc-1' });
    expect(withId).toBe('id:abc-1');
  });
});

describe('wash-sale guard integration', () => {
  it('an external repurchase within 30 days of a loss sale is now detected', () => {
    const externalBuys = [tx('2026-11-20', 'VOO', 'buy', 2, 500)];
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [plan('p1', 'VOO', 'SELL', 5, 450)] },
      { transactions: [tx('2026-11-19', 'VOO', 'sell', 5, 450), ...externalBuys] },
    );
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(7);
    const result = evaluateWashSale([plan('p1', 'VOO', 'SELL', 5, 450)], {
      asOfDate: '2026-11-20',
      taxLots: [{ symbol: 'VOO', quantity: 5, costBasisPerShare: 500, purchaseDate: '2026-10-01' }],
      recentPurchases: toRecentPurchases(externalBuys),
    });
    expect(result.blockedTrades.length).toBeGreaterThan(0);
    expect(result.decisions[0].action).toBe('blocked');
  });
});

describe('cross-account wash-sale coordination', () => {
  it('attributes reconciled buys to their account', () => {
    const purchases = toRecentPurchases([tx('2026-11-20', 'VOO', 'buy', 2, 500)], {
      accountId: 'broker-b',
      accountName: 'Fidelity',
    });
    expect(purchases).toEqual([
      { symbol: 'VOO', quantity: 2, date: '2026-11-20', price: 500, accountId: 'broker-b', accountName: 'Fidelity' },
    ]);
  });

  it('a buy at broker B within 30 days blocks a loss sale at broker A', () => {
    const purchases = toRecentPurchases([tx('2026-11-20', 'VOO', 'buy', 2, 500)], {
      accountId: 'broker-b',
      accountName: 'Fidelity',
    });
    const result = evaluateWashSale([plan('p1', 'VOO', 'SELL', 5, 450)], {
      asOfDate: '2026-11-20',
      taxLots: [{ symbol: 'VOO', quantity: 5, costBasisPerShare: 500, purchaseDate: '2026-10-01' }],
      recentPurchases: purchases,
      accountId: 'broker-a',
      accountName: 'Alpaca',
    });
    expect(result.blockedTrades).toHaveLength(1);
    expect(result.decisions[0].action).toBe('blocked');
    expect(result.decisions[0].reason).toContain('Fidelity');
    expect(result.decisions[0].reason).toContain('accounts not connected to BYOE');
  });

  it('a buy at broker B more than 30 days ago allows the loss sale at broker A', () => {
    const purchases = toRecentPurchases([tx('2026-10-01', 'VOO', 'buy', 2, 500)], {
      accountId: 'broker-b',
      accountName: 'Fidelity',
    });
    const result = evaluateWashSale([plan('p1', 'VOO', 'SELL', 5, 450)], {
      asOfDate: '2026-11-20',
      taxLots: [{ symbol: 'VOO', quantity: 5, costBasisPerShare: 500, purchaseDate: '2026-09-01' }],
      recentPurchases: purchases,
      accountId: 'broker-a',
      accountName: 'Alpaca',
    });
    expect(result.blockedTrades).toEqual([]);
    expect(result.decisions[0].action).toBe('allowed');
  });
});

describe('CSV and snapshot inputs', () => {
  it('parses a transactions CSV with fees and an id', () => {
    const parsed = parseTransactionsCsv(
      'date,symbol,side,quantity,price,fees,id\n2026-11-20,VOO,buy,2,500.00,1.00,tx-1\n2026-11-21,VOO,sell,1,510.00,,tx-2\n',
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ date: '2026-11-20', symbol: 'VOO', side: 'buy', quantity: 2, price: 500, fees: 1, id: 'tx-1' });
    expect(parsed[1].fees).toBeUndefined();
  });

  it('rejects a transactions CSV with an unknown side', () => {
    expect(() => parseTransactionsCsv('date,symbol,side,quantity,price\n2026-11-20,VOO,hold,2,500\n')).toThrow(/unknown side/);
  });

  it('parses a JSON positions snapshot and flags a quantity mismatch', () => {
    const snapshot: AccountSnapshot = {
      accountId: 'acc-1', brokerName: 'Robinhood', settledCash: 0, unsettledCash: 0,
      cashSweeps: [], positions: [holding('VOO', 9, 500, 480)],
      totalCash: 0, totalInvestedEquity: 4500, totalAccountValue: 4500, lastUpdated: '2026-11-21',
    };
    const parsed = parsePositionsSnapshot(JSON.stringify(snapshot));
    expect(parsed.positions[0].quantity).toBe(9);
    const report = reconcile(
      { holdings: [holding('VOO', 10, 500, 480)], plannedTrades: [] },
      { transactions: [tx('2026-11-20', 'VOO', 'buy', 2, 500)], positions: parsed, sourceName: 'snapshot' },
    );
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(9);
    expect(report.positionMismatches.some((m) => m.field === 'quantity')).toBe(true);
  });

  it('reconciles against a mocked live MCP snapshot without signing in', async () => {
    const fakeAdapter = {
      fetchSnapshot: async (): Promise<AccountSnapshot> => ({
        accountId: 'acc-live', brokerName: 'Mock MCP', settledCash: 100, unsettledCash: 0,
        cashSweeps: [], positions: [holding('VOO', 12, 500, 480)],
        totalCash: 100, totalInvestedEquity: 6000, totalAccountValue: 6100, lastUpdated: '2026-11-21',
      }),
    };
    const report = await reconcileWithLiveSnapshot(fakeAdapter, {
      holdings: [holding('VOO', 10, 500, 480)],
      plannedTrades: [plan('p1', 'VOO', 'BUY', 2, 500)],
    });
    expect(report.sourceName).toMatch(/Live snapshot/);
    expect(report.correctedHoldings.find((h) => h.symbol === 'VOO')?.quantity).toBe(12);
    expect(report.positionMismatches.some((m) => m.field === 'quantity')).toBe(true);
  });
});
