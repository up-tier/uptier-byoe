/**
 * Tax report view tests.
 *
 * Zustand v5 renders value selectors from the INITIAL state under
 * renderToStaticMarkup (the server snapshot), so setState after import
 * cannot change what the view renders. The seeded state therefore goes
 * into the localStorage blob BEFORE the store module loads — the same
 * stub-then-dynamic-import pattern as tests/storeSliceSplit.test.ts.
 * One seed + import per describe block: re-importing the store (all
 * slices, MCP adapters) per test is slow enough to trip the 5s timeout
 * under parallel load.
 */
import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentType } from 'react';
import type { RealizedGainRecord, RebalancePlan } from '../src/core/types/rebalance.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import { summarizeWashSaleDecisions } from '../src/core/rebalancing/taxLots.js';

const STORAGE_KEY = 'uptier_byoe_state_v2';
const YEAR = new Date().getFullYear();

function record(id: string, symbol: string, gainLoss: number, date: string): RealizedGainRecord {
  return {
    id, symbol, quantity: 10, salePrice: 450, proceeds: 4500,
    costBasis: 4500 - gainLoss, gainLoss, date, source: 'reconcile',
  };
}

const snapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 1000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    {
      symbol: 'VOO', quantity: 20, lastPrice: 450, currentValue: 9000, costBasis: 400,
      lots: [
        { symbol: 'VOO', quantity: 10, costBasisPerShare: 300, purchaseDate: '2023-03-10' },
        { symbol: 'VOO', quantity: 10, costBasisPerShare: 500, purchaseDate: '2025-06-01' },
      ],
    },
  ],
  totalCash: 1000,
  totalInvestedEquity: 9000,
  totalAccountValue: 10000,
  lastUpdated: new Date().toISOString(),
};

const SETTINGS = {
  driftSchedulerEnabled: true,
  driftSchedulerFrequency: 'daily',
  marketHoursOnly: true,
  trayEnabled: false,
  defaultMode: 'tax-smart',
  supportsFractional: false,
  lotSelectionMethod: 'fifo',
  assumedMarginalTaxRatePercent: 22,
};

/** Seed the store blob, then import the view once for this block. */
async function loadSeededView(taxRealizedGains: RealizedGainRecord[]): Promise<ComponentType> {
  const backing = new Map<string, string>();
  backing.set(
    STORAGE_KEY,
    JSON.stringify({
      taxRealizedGains,
      snapshots: { 'acc-1': snapshot },
      // The active broker must be a registered account, or the slice
      // falls back to the first seeded broker and the snapshot is missed.
      brokerAccounts: [
        { id: 'acc-1', name: 'Test Broker (CSV)', type: 'csv-fallback', supportsFractional: true, isActive: true },
      ],
      activeBrokerId: 'acc-1',
      settings: SETTINGS,
      seededBrokerVersion: 4,
    }),
  );
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, String(value)); },
    removeItem: (key: string) => { backing.delete(key); },
    clear: () => { backing.clear(); },
    get length() { return backing.size; },
    key: (index: number) => [...backing.keys()][index] ?? null,
  };
  vi.stubGlobal('window', {} as unknown as Window & typeof globalThis);
  vi.stubGlobal('localStorage', storage as unknown as Storage);
  vi.resetModules();
  const { TaxReportView } = await import('../src/ui/views/TaxReportView.js');
  return TaxReportView;
}

describe('Tax report view', () => {
  let TaxReportView: ComponentType;
  beforeAll(async () => {
    TaxReportView = await loadSeededView([
      record('r1', 'VOO', 500, `${YEAR}-03-01`),
      record('r2', 'QQQ', -800, `${YEAR}-05-01`),
      record('r3', 'VOO', 120, `${YEAR - 1}-11-01`),
    ]);
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('shows year-to-date realised gains, losses, net and estimated tax saved', () => {
    const html = renderToStaticMarkup(<TaxReportView />);
    expect(html).toContain('Tax Report');
    // YTD: +$500 gains, -$800 losses, net -$300, tax saved $300 × 22% = $66.
    expect(html).toContain('$500.00');
    expect(html).toContain('-$800.00');
    expect(html).toContain('-$300.00');
    expect(html).toContain('$66.00');
    expect(html).toContain(`Realised gains (${YEAR})`);
    // Last year's $120 gain is not in the YTD figures.
    expect(html).not.toContain('$120.00');
  });

  it('carries the estimate disclaimer and the 1099-B note', () => {
    const html = renderToStaticMarkup(<TaxReportView />);
    expect(html).toContain('not tax advice');
    expect(html).toContain('1099-B');
    expect(html).toContain('Estimate');
  });

  it('lists the open tax lots from the active snapshot', () => {
    const html = renderToStaticMarkup(<TaxReportView />);
    expect(html).toContain('Open tax lots');
    expect(html).toContain('$300.00');
    expect(html).toContain('$500.00');
  });

  it('exposes the lot-selection method and the assumed rate controls', () => {
    const html = renderToStaticMarkup(<TaxReportView />);
    expect(html).toContain('Lot-selection method');
    expect(html).toContain('FIFO — oldest first');
    expect(html).toContain('Highest cost first');
    expect(html).toContain('Specific lots');
    expect(html).toContain('Assumed marginal tax rate');
  });
});

describe('Tax report view with no realised sales', () => {
  let TaxReportView: ComponentType;
  beforeAll(async () => {
    TaxReportView = await loadSeededView([]);
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('shows the empty state when there are no realised sales', () => {
    const html = renderToStaticMarkup(<TaxReportView />);
    expect(html).toContain('No realised sales recorded yet');
    expect(html).toContain('$0.00');
  });
});

describe('summarizeWashSaleDecisions', () => {
  it('counts blocked and replaced sales and sums the held-back losses', () => {
    const plans: RebalancePlan[] = [
      {
        id: 'plan-1', timestamp: `${YEAR}-06-01T00:00:00.000Z`, mode: 'full', driftThresholdPercent: 2,
        cashBufferPercent: 1, totalAccountValue: 10000, reservedCashBuffer: 100, availableCashToDeploy: 1000,
        drifts: [], trades: [], sellOrders: [], buyOrders: [], projectedResidualCash: 1000,
        maxDriftPercent: 0, isBalanced: false,
        washSaleDecisions: [
          { tradeId: 's1', symbol: 'VOO', side: 'SELL', action: 'blocked', reason: 'wash', lossAmount: 500 },
          { tradeId: 's2', symbol: 'QQQ', side: 'SELL', action: 'replaced', reason: 'wash', lossAmount: 200, replacementSymbol: 'VUG' },
          { tradeId: 's3', symbol: 'VTI', side: 'SELL', action: 'allowed', reason: 'ok', lossAmount: 100 },
        ],
      },
    ];
    expect(summarizeWashSaleDecisions(plans)).toEqual({ blockedCount: 1, blockedLoss: 700, replacedCount: 1 });
    expect(summarizeWashSaleDecisions([])).toEqual({ blockedCount: 0, blockedLoss: 0, replacedCount: 0 });
  });
});
