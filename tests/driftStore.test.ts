import { describe, it, expect, beforeEach } from 'vitest';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Sleeve } from '../src/core/types/sleeve.js';
import type { ReconciliationReport } from '../src/core/types/reconcile.js';

// The store reads localStorage at module load (LocalStoreManager.loadState) and
// writes through it on every change. Install an in-memory localStorage — and a
// `window` so the storage layer does not take its Node no-op path — before the
// store module is first imported.
const backing = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => backing.get(key) ?? null,
  setItem: (key: string, value: string) => {
    backing.set(key, value);
  },
  removeItem: (key: string) => {
    backing.delete(key);
  },
  clear: () => {
    backing.clear();
  },
  key: (index: number) => [...backing.keys()][index] ?? null,
  get length() {
    return backing.size;
  },
};
Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, configurable: true });

const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');

const STORAGE_KEY = 'uptier_byoe_state_v2';

function readSaved(): Record<string, any> {
  const raw = backing.get(STORAGE_KEY);
  expect(raw).toBeTruthy();
  return JSON.parse(raw as string) as Record<string, any>;
}

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40.0 },
    { symbol: 'MSFT', weight: 30.0 },
    { symbol: 'SCHD', weight: 30.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

const sampleSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000.0,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 30, lastPrice: 200.0, currentValue: 6000.0 },
    { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },
  ],
  totalCash: 2000.0,
  totalInvestedEquity: 8000.0,
  totalAccountValue: 10000.0,
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

function makeSleeve(): Sleeve {
  return {
    id: 'sl-1',
    name: 'Growth sleeve',
    accountId: 'acc-1',
    brokerIds: ['rh'],
    targetWeights: [
      { symbol: 'AAPL', weight: 40.0 },
      { symbol: 'MSFT', weight: 30.0 },
      { symbol: 'SCHD', weight: 30.0 },
    ],
    allocationPercent: 100,
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
  };
}

beforeEach(() => {
  backing.clear();
  useByoeStore.setState({
    recipes: [sampleRecipe],
    activeRecipeId: 'rec-1',
    snapshots: {},
        activeBrokerId: 'acc-1',
    sleeves: [],
    brokerAccounts: [],
    driftThresholdPercent: 5,
    lastDriftCheck: null,
  });
});

describe('drift threshold settings', () => {
  it('defaults the global threshold to 5 percentage points', () => {
    expect(useByoeStore.getState().driftThresholdPercent).toBe(5);
  });

  it('persists a new global threshold', () => {
    useByoeStore.getState().setDefaultDriftThreshold(3);
    expect(useByoeStore.getState().driftThresholdPercent).toBe(3);
    expect(readSaved().settings.defaultDriftThresholdPercent).toBe(3);
  });

  it('ignores invalid global thresholds', () => {
    for (const bad of [0, -1, 101, Number.NaN]) {
      useByoeStore.getState().setDefaultDriftThreshold(bad);
      expect(useByoeStore.getState().driftThresholdPercent).toBe(5);
    }
    expect(backing.get(STORAGE_KEY)).toBeUndefined();
  });

  it('sets and clears a per-sleeve threshold', () => {
    useByoeStore.setState({ sleeves: [makeSleeve()] });
    useByoeStore.getState().setSleeveDriftThreshold('sl-1', 8);
    expect(useByoeStore.getState().sleeves[0]?.driftBand?.thresholdPercent).toBe(8);
    useByoeStore.getState().setSleeveDriftThreshold('sl-1', null);
    expect(useByoeStore.getState().sleeves[0]?.driftBand).toBeUndefined();
  });

  it('ignores an invalid per-sleeve threshold', () => {
    useByoeStore.setState({ sleeves: [makeSleeve()] });
    useByoeStore.getState().setSleeveDriftThreshold('sl-1', 0);
    expect(useByoeStore.getState().sleeves[0]?.driftBand).toBeUndefined();
  });
});

describe('runDriftCheck', () => {
  it('returns null when there is no snapshot', () => {
    expect(useByoeStore.getState().runDriftCheck()).toBeNull();
    expect(useByoeStore.getState().lastDriftCheck).toBeNull();
  });

  it('records and persists a drift check with as-of date and prices used', () => {
    useByoeStore.setState({ snapshots: { 'acc-1': sampleSnapshot } });
    const record = useByoeStore.getState().runDriftCheck();
    expect(record).not.toBeNull();
    expect(record?.asOfDate).toBe('2026-11-26');
    expect(record?.globalThresholdPp).toBe(5);
    expect(record?.overallIsOverThreshold).toBe(true);
    expect(record?.recipe?.isOverThreshold).toBe(true);
    expect(record?.pricesUsed.AAPL).toEqual({ price: 200, source: 'snapshot' });
    expect(record?.pricesUsed.MSFT).toEqual({ price: 400, source: 'snapshot' });
    expect(useByoeStore.getState().lastDriftCheck).toEqual(record);
    const saved = readSaved();
    expect(saved.lastDriftCheck.asOfDate).toBe('2026-11-26');
    expect(saved.lastDriftCheck.overallIsOverThreshold).toBe(true);
    expect(saved.lastDriftCheck.pricesUsed.AAPL).toEqual({ price: 200, source: 'snapshot' });
  });

  it('re-checks after a threshold change', () => {
    useByoeStore.setState({ snapshots: { 'acc-1': sampleSnapshot } });
    useByoeStore.getState().setDefaultDriftThreshold(25);
    const record = useByoeStore.getState().runDriftCheck();
    // AAPL drift is +20 pp and SCHD -30 pp: over 5 pp, under 25 pp for AAPL,
    // but SCHD at -30 pp is still over 25 pp, so the check still breaches.
    expect(record?.globalThresholdPp).toBe(25);
    expect(record?.overallIsOverThreshold).toBe(true);
    expect(record?.recipe?.breachedSymbols).toEqual(['SCHD']);
  });

  it('does not report another broker drift when the active broker has no snapshot', () => {
    useByoeStore.setState({ snapshots: { 'acc-1': sampleSnapshot } });
    const record = useByoeStore.getState().runDriftCheck();
    expect(record).not.toBeNull();
    expect(record?.overallIsOverThreshold).toBe(true);
    // Switch to a broker with no snapshot: the other broker snapshot must
    // not produce drift, and the stored check is cleared.
    useByoeStore.setState({ activeBrokerId: 'acc-2' });
    expect(useByoeStore.getState().runDriftCheck()).toBeNull();
    expect(useByoeStore.getState().lastDriftCheck).toBeNull();
  });

  it('returns null when only another broker has a snapshot', () => {
    useByoeStore.setState({ activeBrokerId: 'acc-2', snapshots: { 'acc-1': sampleSnapshot } });
    expect(useByoeStore.getState().runDriftCheck()).toBeNull();
    expect(useByoeStore.getState().lastDriftCheck).toBeNull();
  });
});


describe('applyReconciliation', () => {
  const makeReport = (): ReconciliationReport => ({
    generatedAt: '2026-11-26T00:00:00.000Z',
    sourceName: 'test.csv',
    transactions: [],
    planned: [],
    positionMismatches: [],
    correctedHoldings: [
      { symbol: 'AAPL', quantity: 35, lastPrice: 200, currentValue: 7000, costBasisPerShare: 190, costBasisTotal: 6650, source: 'snapshot' },
    ],
    correctedCashDelta: 0,
    summary: { matched: 0, partial: 0, unplanned: 1, missing: 0, mismatched: 0 },
    alreadyAppliedKeys: [],
    newTransactions: [],
    appliedKeys: ['aapl-buy'],
  });

  it('does not write another broker snapshot into the active broker', () => {
    useByoeStore.setState({ activeBrokerId: 'acc-2', snapshots: { 'acc-1': sampleSnapshot }, reconciliationHistory: [] });
    useByoeStore.getState().applyReconciliation(makeReport(), 'test.csv');
    const state = useByoeStore.getState();
    expect(state.snapshots['acc-2']).toBeUndefined();
    expect(state.snapshots['acc-1']).toEqual(sampleSnapshot);
    expect(state.reconciliationHistory).toHaveLength(1);
    expect(state.reconciliationHistory[0].sourceName).toBe('test.csv');
  });

  it('updates the active broker snapshot when it has one', () => {
    useByoeStore.setState({ snapshots: { 'acc-1': sampleSnapshot }, reconciliationHistory: [] });
    useByoeStore.getState().applyReconciliation(makeReport(), 'test.csv');
    const state = useByoeStore.getState();
    expect(state.snapshots['acc-1'].positions).toEqual([
      { symbol: 'AAPL', quantity: 35, lastPrice: 200, currentValue: 7000, costBasis: 190 },
    ]);
    expect(state.reconciliationHistory).toHaveLength(1);
  });
});
