/**
 * Tax-loss harvest view tests.
 *
 * Same stub-then-dynamic-import pattern as tests/taxReport.test.tsx:
 * Zustand v5 renders value selectors from the INITIAL state under
 * renderToStaticMarkup, so the seeded state goes into the localStorage
 * blob BEFORE the store module loads. One seed + import per describe
 * block.
 *
 * Note: the TLH settings/proposal keys are not in AppStateData yet
 * (storePersistence.ts is owned by the coordinator in this wave), but
 * localStore.normalizeState spreads the parsed blob over the defaults,
 * so seeded TLH keys survive the load and the slice reads them back —
 * the same forward-compatible reads production uses.
 */
import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentType } from 'react';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { TaxLossHarvestProposal } from '../src/core/rebalancing/taxLossHarvest.js';

const STORAGE_KEY = 'uptier_byoe_state_v2';

const snapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Test Broker (CSV)',
  accountType: 'Taxable',
  settledCash: 1000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    {
      symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500, costBasis: 500,
      lots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 500, purchaseDate: '2025-01-15' }],
    },
    // Held at a gain: no proposal, but its last price is the
    // replacement quote for the VOO harvest.
    {
      symbol: 'VTI', quantity: 10, lastPrice: 250, currentValue: 2500, costBasis: 200,
      lots: [{ symbol: 'VTI', quantity: 10, costBasisPerShare: 200, purchaseDate: '2024-06-01' }],
    },
  ],
  totalCash: 1000,
  totalInvestedEquity: 7000,
  totalAccountValue: 8000,
  lastUpdated: '2026-12-07T12:00:00.000Z',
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

const seededProposal: TaxLossHarvestProposal = {
  id: 'tlh-VOO-acc-1-2026-12-07',
  symbol: 'VOO',
  brokerId: 'acc-1',
  brokerName: 'Test Broker (CSV)',
  shares: 10,
  currentPrice: 450,
  costBasisPerShare: 500,
  costBasisTotal: 5000,
  proceeds: 4500,
  harvestableLoss: 500,
  declinePercent: 10,
  estimatedTaxSaved: 110,
  replacementSymbol: 'VTI',
  replacementPrice: 250,
  replacementShares: 18,
  replacementNotional: 4500,
  lotsConsumed: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 500, purchaseDate: '2025-01-15' }],
  holdSubstituteUntil: '2027-01-07',
  scannedAt: '2026-12-07T12:00:00.000Z',
};

/** Seed the store blob, then import the view once for this block. */
async function loadSeededView(seed: Record<string, unknown>): Promise<ComponentType> {
  const backing = new Map<string, string>();
  backing.set(STORAGE_KEY, JSON.stringify(seed));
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
  const { TaxLossHarvestView } = await import('../src/ui/views/TaxLossHarvestView.js');
  return TaxLossHarvestView;
}

function baseSeed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    snapshots: { 'acc-1': snapshot },
    brokerAccounts: [
      { id: 'acc-1', name: 'Test Broker (CSV)', type: 'csv-fallback', supportsFractional: true, isActive: true },
    ],
    activeBrokerId: 'acc-1',
    settings: { ...SETTINGS, tlhEnabled: true, tlhMinLossDollars: 100, tlhMinDeclinePercent: 5 },
    tlhProposals: [seededProposal],
    tlhLastScanAt: '2026-12-07T12:00:00.000Z',
    tlhAcceptedHarvests: [
      { symbol: 'QQQ', harvestedAt: '2026-11-20T10:00:00.000Z', lossAmount: 800, replacementSymbol: 'VUG' },
    ],
    tlhDismissedProposals: [
      { symbol: 'DIA', dismissedAt: '2026-12-01T10:00:00.000Z', lossAmount: 150 },
    ],
    seededBrokerVersion: 4,
    ...overrides,
  };
}

describe('Tax-loss harvest view (enabled, with a proposal)', () => {
  let TaxLossHarvestView: ComponentType;
  beforeAll(async () => {
    TaxLossHarvestView = await loadSeededView(baseSeed());
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('shows the estimated benefit before approval: positions, losses, and tax saved', () => {
    const html = renderToStaticMarkup(<TaxLossHarvestView />);
    expect(html).toContain('Tax-Loss Harvest');
    // Dry-run estimate over the seeded snapshot: 1 position, $500 loss, $110 at 22%.
    expect(html).toContain('1 position currently show $500.00 of harvestable losses');
    expect(html).toContain('~$110.00 estimated tax saved');
    expect(html).toContain('Estimate — not tax advice');
  });

  it('shows the proposal with sell, replacement buy, loss, and the 31-day hold', () => {
    const html = renderToStaticMarkup(<TaxLossHarvestView />);
    expect(html).toContain('Sell 10 VOO');
    expect(html).toContain('−$500.00');
    expect(html).toContain('(10% down)');
    expect(html).toContain('Buy 18 VTI');
    expect(html).toContain('$250.00');
    expect(html).toContain('Estimated tax saved: $110.00');
    expect(html).toContain('Hold VTI until Jan 7, 2027 before switching back to VOO');
    expect(html).toContain('Approve &amp; dispatch');
    expect(html).toContain('Dismiss');
    expect(html).toContain('Scan now');
  });

  it('shows the harvest settings and the tax disclaimers', () => {
    const html = renderToStaticMarkup(<TaxLossHarvestView />);
    expect(html).toContain('Enable scheduled tax-loss harvesting');
    expect(html).toContain('Minimum loss ($');
    expect(html).toContain('Minimum decline (%');
    expect(html).toContain('Assumed marginal tax rate (%');
    expect(html).toContain('not tax advice');
    expect(html).toContain('substantially identical');
    expect(html).toContain('spouse');
    expect(html).toContain('Roth and Traditional IRAs are never scanned');
  });

  it('shows the accepted and dismissed history', () => {
    const html = renderToStaticMarkup(<TaxLossHarvestView />);
    expect(html).toContain('Harvested');
    expect(html).toContain('QQQ');
    expect(html).toContain('$800.00 loss harvested');
    expect(html).toContain('Not re-harvested within 31 days');
    expect(html).toContain('Dismissed');
    expect(html).toContain('DIA');
    expect(html).toContain('not re-proposed for 31 days unless its loss grows by more than 20%');
  });
});

describe('Tax-loss harvest view (disabled, no proposals)', () => {
  let TaxLossHarvestView: ComponentType;
  beforeAll(async () => {
    TaxLossHarvestView = await loadSeededView(
      baseSeed({
        settings: { ...SETTINGS, tlhEnabled: false, tlhMinLossDollars: 100, tlhMinDeclinePercent: 5 },
        tlhProposals: [],
        tlhLastScanAt: null,
        tlhAcceptedHarvests: [],
        tlhDismissedProposals: [],
      }),
    );
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('still shows the estimated benefit before the user enables it', () => {
    const html = renderToStaticMarkup(<TaxLossHarvestView />);
    expect(html).toContain('1 position currently show $500.00 of harvestable losses');
    expect(html).toContain('~$110.00 estimated tax saved');
    expect(html).toContain('No harvest proposals right now');
    expect(html).toContain('Enable scheduled harvesting above, or run Scan now');
  });
});

describe('Tax-loss harvest view (no account)', () => {
  let TaxLossHarvestView: ComponentType;
  beforeAll(async () => {
    TaxLossHarvestView = await loadSeededView(
      baseSeed({ snapshots: {}, brokerAccounts: [], activeBrokerId: '' }),
    );
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('shows the empty state', () => {
    const html = renderToStaticMarkup(<TaxLossHarvestView />);
    expect(html).toContain('No account to scan yet');
    expect(html).toContain('Go to Broker Connections');
  });
});
