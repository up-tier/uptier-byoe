/**
 * CLN-1 (second review): the drift scheduler is wired into the app.
 *
 * Before this, DriftScheduler had no production caller while Settings
 * exposed live driftSchedulerEnabled / Frequency / marketHoursOnly
 * toggles and HELP promised scheduled checks. These tests pin the
 * wiring: starting the scheduler scans immediately and notifies through
 * showToast (driftAlert), the interval keeps scanning, updateSettings
 * starts/stops it live, and the ET market-hours gate suppresses scans
 * when the toggle is on.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Sleeve } from '../src/core/types/sleeve.js';

// In-memory localStorage + window before the store module loads (the
// driftStore.test.ts pattern).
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

// AAPL sits at 60% of account value against a 40% target: 20pp of drift
// against a 2% threshold, so any ungated scan must alert.
const snapshot: AccountSnapshot = {
  accountId: 'mcp-robinhood',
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

const sleeve: Sleeve = {
  id: 'sl-1',
  name: 'Growth sleeve',
  recipeId: 'rec-1',
  accountId: BROKER_ID,
  brokerIds: [BROKER_ID],
  targetWeights: recipe.targetWeights,
  allocationPercent: 100,
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
} as Sleeve;

function seedStore(overrides: Record<string, unknown> = {}): void {
  useByoeStore.setState({
    recipes: [recipe],
    activeRecipeId: 'rec-1',
    // Keyed by broker id, as production snapshots are — note the
    // snapshot's own accountId is a different slug on purpose: the
    // runtime must pair by the store key, not by accountId.
    snapshots: { [BROKER_ID]: snapshot },
    sleeves: [sleeve],
    brokerAccounts: [],
    driftSchedulerEnabled: true,
    driftSchedulerFrequency: 'hourly',
    marketHoursOnly: false,
    driftAlert: null,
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
});

describe('drift scheduler wiring (CLN-1)', () => {
  it('startDriftScheduler scans immediately and notifies on drift past threshold', () => {
    useByoeStore.getState().startDriftScheduler();
    const alert = useByoeStore.getState().driftAlert;
    expect(alert).toContain('Drift alert: Growth & Dividend');
    expect(alert).toContain('Robinhood');
  });

  it('does not scan when the scheduler is disabled in settings', () => {
    seedStore({ driftSchedulerEnabled: false });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('keeps scanning on the configured interval until stopped', () => {
    vi.useFakeTimers();
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().driftAlert).not.toBeNull();

    useByoeStore.getState().dismissDriftAlert();
    vi.advanceTimersByTime(60 * 60 * 1000); // hourly
    expect(useByoeStore.getState().driftAlert).not.toBeNull();

    useByoeStore.getState().dismissDriftAlert();
    useByoeStore.getState().stopDriftScheduler();
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('updateSettings starts the scheduler live when enabled, and stops it when disabled', () => {
    seedStore({ driftSchedulerEnabled: false });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().driftAlert).toBeNull();

    // Toggling Enable in Settings starts scanning without a relaunch.
    useByoeStore.getState().updateSettings({ driftSchedulerEnabled: true });
    expect(useByoeStore.getState().driftAlert).toContain('Drift alert');

    // Toggling it back off stops the interval: no further alerts.
    vi.useFakeTimers();
    useByoeStore.getState().updateSettings({ driftSchedulerEnabled: false });
    useByoeStore.getState().dismissDriftAlert();
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });

  it('respects the ET market-hours gate when the toggle is on', () => {
    vi.useFakeTimers();
    // Sunday 2026-12-06 17:00 UTC = noon in New York: market closed.
    vi.setSystemTime(new Date('2026-12-06T17:00:00.000Z'));
    seedStore({ marketHoursOnly: true });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().driftAlert).toBeNull();

    // Wednesday 2026-12-09 16:00 UTC = 11:00 AM in New York: open.
    // Re-sync at the new time via a settings round-trip (frequency
    // change restarts the scheduler, which scans immediately).
    vi.setSystemTime(new Date('2026-12-09T16:00:00.000Z'));
    useByoeStore.getState().updateSettings({ driftSchedulerFrequency: 'daily' });
    expect(useByoeStore.getState().driftAlert).toContain('Drift alert');
  });

  it('a recipe with no sleeve assignment is not scanned (no arbitrary pairings)', () => {
    seedStore({ sleeves: [] });
    useByoeStore.getState().startDriftScheduler();
    expect(useByoeStore.getState().driftAlert).toBeNull();
  });
});
