/**
 * Tax-loss harvesting store + scheduler wiring tests.
 *
 * Pins the slice actions (runTlhScan, getTlhEstimate, recordTlhHarvest,
 * dismissTlhProposal) and the drift-scheduler-cadence wiring in
 * driftSchedulerRuntime.ts: the harvest scan runs immediately when the
 * scheduler starts (when TLH is enabled), keeps scanning on the
 * configured interval, stops with the scheduler, respects the
 * market-hours gate, and never runs in demo mode. Follows the
 * driftSchedulerWiring.test.ts pattern (stubbed storage + setState
 * seeding after import).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

// In-memory localStorage + window before the store module loads.
const backing = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => backing.get(key) ?? null,
  setItem: (key: string, value: string) => { backing.set(key, value); },
  removeItem: (key: string) => { backing.delete(key); },
  clear: () => { backing.clear(); },
  key: (index: number) => [...backing.keys()][index] ?? null,
  get length() { return backing.size; },
};
Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, configurable: true });

const { useByoeStore } = await import('../src/ui/store/useByoeStore.js');
const { stopTlhScan } = await import('../src/ui/store/driftSchedulerRuntime.js');

const BROKER_ID = 'broker-1';

const recipe: Recipe = {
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

// VOO: 10 shares, cost $500, now $450 — a $500 loss, 10% down. VTI is
// held at a gain so its last price is the replacement quote.
const snapshot: AccountSnapshot = {
  accountId: 'mcp-robinhood',
  brokerName: 'Robinhood',
  accountType: 'Taxable',
  settledCash: 2000.0,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    {
      symbol: 'VOO', quantity: 10, lastPrice: 450.0, currentValue: 4500.0, costBasis: 500,
      lots: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 500, purchaseDate: '2025-01-15' }],
    },
    {
      symbol: 'VTI', quantity: 10, lastPrice: 250.0, currentValue: 2500.0, costBasis: 200,
      lots: [{ symbol: 'VTI', quantity: 10, costBasisPerShare: 200, purchaseDate: '2024-06-01' }],
    },
  ],
  totalCash: 2000.0,
  totalInvestedEquity: 7000.0,
  totalAccountValue: 9000.0,
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

function seedStore(overrides: Record<string, unknown> = {}): void {
  useByoeStore.setState({
    recipes: [recipe],
    activeRecipeId: 'rec-1',
    snapshots: { [BROKER_ID]: snapshot },
    sleeves: [],
    brokerAccounts: [],
    driftSchedulerEnabled: true,
    driftSchedulerFrequency: 'hourly',
    marketHoursOnly: false,
    driftAlert: null,
    lotSelectionMethod: 'fifo',
    assumedMarginalTaxRatePercent: 22,
    washSaleRecentPurchases: [],
    targetPriceLookup: {},
    tlhEnabled: true,
    tlhMinLossDollars: 100,
    tlhMinDeclinePercent: 5,
    tlhProposals: [],
    tlhLastScanAt: null,
    tlhLastScanSkipped: [],
    tlhAcceptedHarvests: [],
    tlhDismissedProposals: [],
    ...overrides,
  });
}

beforeEach(() => {
  backing.clear();
  useByoeStore.getState().stopDriftScheduler();
  seedStore();
});

afterEach(() => {
  useByoeStore.getState().stopDriftScheduler();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('runTlhScan / getTlhEstimate (settings slice)', () => {
  it('stores proposals and the last-scan time', () => {
    const result = useByoeStore.getState().runTlhScan();
    expect(result).not.toBeNull();
    expect(result?.proposals).toHaveLength(1);
    expect(result?.proposals[0].symbol).toBe('VOO');
    expect(result?.totalHarvestableLoss).toBe(500);
    const state = useByoeStore.getState();
    expect(state.tlhProposals).toHaveLength(1);
    expect(state.tlhLastScanAt).not.toBeNull();
  });

  it('notifies through showToast when proposals are found', () => {
    useByoeStore.getState().runTlhScan({ notify: true });
    const alert = useByoeStore.getState().driftAlert;
    expect(alert).toContain('Tax-loss harvest opportunities');
    expect(alert).toContain('$500.00');
    expect(alert).toContain('nothing was traded');
  });

  it('does not notify when the scan finds nothing', () => {
    seedStore({ tlhMinLossDollars: 100000 });
    useByoeStore.getState().runTlhScan({ notify: true });
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('returns null with no snapshots', () => {
    seedStore({ snapshots: {} });
    expect(useByoeStore.getState().runTlhScan()).toBeNull();
  });

  it('never scans in demo mode', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    expect(useByoeStore.getState().runTlhScan()).toBeNull();
    expect(useByoeStore.getState().getTlhEstimate()).toEqual({
      candidateCount: 0,
      totalHarvestableLoss: 0,
      estimatedTaxSaved: 0,
    });
  });

  it('getTlhEstimate dry-runs without storing proposals', () => {
    const estimate = useByoeStore.getState().getTlhEstimate();
    expect(estimate).toEqual({ candidateCount: 1, totalHarvestableLoss: 500, estimatedTaxSaved: 110 });
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);
    expect(useByoeStore.getState().tlhLastScanAt).toBeNull();
  });

  it('recordTlhHarvest records a real dispatch and drops the proposal', () => {
    const result = useByoeStore.getState().runTlhScan();
    const proposal = result?.proposals[0];
    expect(proposal).toBeDefined();
    useByoeStore.getState().recordTlhHarvest(proposal!, { dryRun: false });
    const state = useByoeStore.getState();
    expect(state.tlhProposals).toHaveLength(0);
    expect(state.tlhAcceptedHarvests).toHaveLength(1);
    expect(state.tlhAcceptedHarvests[0].symbol).toBe('VOO');
    expect(state.tlhAcceptedHarvests[0].lossAmount).toBe(500);
    // The recorded harvest guards the next scan: no re-proposal within 31 days.
    expect(useByoeStore.getState().runTlhScan()?.proposals).toHaveLength(0);
  });

  it('recordTlhHarvest records nothing for a dry-run dispatch', () => {
    const result = useByoeStore.getState().runTlhScan();
    const proposal = result?.proposals[0];
    expect(proposal).toBeDefined();
    useByoeStore.getState().recordTlhHarvest(proposal!, { dryRun: true });
    const state = useByoeStore.getState();
    expect(state.tlhProposals).toHaveLength(0);
    expect(state.tlhAcceptedHarvests).toHaveLength(0);
    // Nothing actually happened, so a later scan proposes it again.
    expect(useByoeStore.getState().runTlhScan()?.proposals).toHaveLength(1);
  });

  it('dismissTlhProposal records the dismissal and the next scan does not re-propose', () => {
    const result = useByoeStore.getState().runTlhScan();
    const proposal = result?.proposals[0];
    expect(proposal).toBeDefined();
    useByoeStore.getState().dismissTlhProposal(proposal!.id);
    const state = useByoeStore.getState();
    expect(state.tlhProposals).toHaveLength(0);
    expect(state.tlhDismissedProposals).toHaveLength(1);
    expect(state.tlhDismissedProposals[0].symbol).toBe('VOO');
    expect(useByoeStore.getState().runTlhScan()?.proposals).toHaveLength(0);
  });

  it('setTlhEnabled toggles the setting', () => {
    useByoeStore.getState().setTlhEnabled(false);
    expect(useByoeStore.getState().tlhEnabled).toBe(false);
    useByoeStore.getState().setTlhEnabled(true);
    expect(useByoeStore.getState().tlhEnabled).toBe(true);
  });

  it('threshold setters validate and clamp', () => {
    useByoeStore.getState().setTlhMinLossDollars(-5);
    expect(useByoeStore.getState().tlhMinLossDollars).toBe(100);
    useByoeStore.getState().setTlhMinLossDollars(250);
    expect(useByoeStore.getState().tlhMinLossDollars).toBe(250);
    useByoeStore.getState().setTlhMinDeclinePercent(150);
    expect(useByoeStore.getState().tlhMinDeclinePercent).toBe(100);
  });
});

describe('harvest scan on the drift-scheduler cadence', () => {
  it('startDriftScheduler scans for harvests immediately when TLH is enabled', () => {
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().tlhProposals).toHaveLength(1);
    expect(useByoeStore.getState().tlhProposals[0].symbol).toBe('VOO');
  });

  it('does not scan for harvests when TLH is disabled', () => {
    seedStore({ tlhEnabled: false });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);
  });

  it('keeps scanning on the configured interval until stopped', () => {
    vi.useFakeTimers();
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().tlhProposals).toHaveLength(1);

    useByoeStore.setState({ tlhProposals: [] });
    vi.advanceTimersByTime(60 * 60 * 1000); // hourly
    expect(useByoeStore.getState().tlhProposals).toHaveLength(1);

    useByoeStore.setState({ tlhProposals: [] });
    useByoeStore.getState().stopDriftScheduler();
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);
  });

  it('setTlhEnabled starts the scan live without a relaunch', () => {
    seedStore({ tlhEnabled: false });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);

    useByoeStore.getState().setTlhEnabled(true);
    expect(useByoeStore.getState().tlhProposals).toHaveLength(1);

    useByoeStore.getState().setTlhEnabled(false);
    useByoeStore.setState({ tlhProposals: [] });
    vi.useFakeTimers();
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);
  });

  it('stopTlhScan stops the harvest interval while the drift scheduler keeps running', () => {
    vi.useFakeTimers();
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().tlhProposals).toHaveLength(1);

    useByoeStore.setState({ tlhProposals: [] });
    stopTlhScan();
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);
  });

  it('respects the ET market-hours gate when the toggle is on', () => {
    vi.useFakeTimers();
    // Sunday 2026-12-06 17:00 UTC = noon in New York: market closed.
    vi.setSystemTime(new Date('2026-12-06T17:00:00.000Z'));
    seedStore({ marketHoursOnly: true });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().tlhProposals).toHaveLength(0);

    // Wednesday 2026-12-09 16:00 UTC = 11:00 AM in New York: open.
    // Re-sync at the new time via a settings round-trip (frequency
    // change restarts the scheduler, which scans immediately).
    vi.setSystemTime(new Date('2026-12-09T16:00:00.000Z'));
    useByoeStore.getState().updateSettings({ driftSchedulerFrequency: 'daily' });
    expect(useByoeStore.getState().tlhProposals).toHaveLength(1);
  });
});
