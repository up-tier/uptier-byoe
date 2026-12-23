/**
 * Drift-scheduler runtime (CLN-1, second review).
 *
 * The DriftScheduler class, its Settings toggles and the HELP claims
 * about scheduled drift checks all existed, but nothing ever started
 * the scheduler: the toggles were live UI for a feature that never ran.
 * This module owns the single app-wide instance and keeps it in sync
 * with the persisted settings:
 *
 * - App.tsx starts it once the core state has hydrated (same lifecycle
 *   point as order polling) and stops it on unmount.
 * - settingsSlice.updateSettings re-syncs on every settings change, so
 *   toggling Enable / frequency / market-hours in Settings takes effect
 *   immediately, not on the next launch.
 *
 * Alerts feed the store's showToast, which both raises the in-app drift
 * banner and fires the OS notification through the preload bridge —
 * what HELP promises ("show you a tray notification when a strategy
 * drifts past its threshold — but it only notifies you").
 */
import { DriftScheduler, intervalMsForFrequency, isUsMarketOpenAt } from '../../core/scheduler/driftScheduler.js';
import { isDemoMode } from '../../core/demo.js';
import type { AccountSnapshot } from '../../core/types/portfolio.js';
import type { ByoeStoreState } from './types.js';

type GetState = () => ByoeStoreState;

let scheduler: DriftScheduler | null = null;
/** The settings signature the running (or deliberately stopped) instance reflects. */
let activeSignature: string | null = null;

/**
 * Tax-loss harvesting scan timer (competitive review #1). It rides the
 * drift scheduler's cadence — same frequency, same market-hours gate —
 * but it is a separate timer: harvesting is its own toggle, and the
 * drift scheduler can be off while harvesting is on (and vice versa).
 * Scan only: runTlhScan stores proposals and toasts; it never trades.
 */
let tlhIntervalId: ReturnType<typeof setInterval> | null = null;
/** The TLH settings signature the running (or deliberately stopped) timer reflects. */
let tlhSignature: string | null = null;

function tlhSettingsSignature(state: ByoeStoreState): string {
  return [state.tlhEnabled, state.driftSchedulerFrequency, state.marketHoursOnly].join('|');
}

/** Start (or restart) the harvest-scan timer so it matches the current settings. */
function syncTlhScan(get: GetState): void {
  const state = get();
  const signature = tlhSettingsSignature(state);
  if (signature === tlhSignature) return;
  stopTlhScan();
  tlhSignature = signature;
  if (!state.tlhEnabled) return;

  const scan = () => {
    const current = get();
    if (!current.tlhEnabled) return;
    // Same market-hours gate as the drift scheduler: when the toggle is
    // on, a tick outside 9:30 AM–4:00 PM New York (which also implies a
    // market day) scans nothing.
    if (current.marketHoursOnly && !isUsMarketOpenAt(new Date())) return;
    current.runTlhScan({ notify: true });
  };
  scan();
  tlhIntervalId = setInterval(scan, intervalMsForFrequency(state.driftSchedulerFrequency));
}

/** Stop the harvest-scan timer (app unmount, TLH disabled, or before a re-sync). */
export function stopTlhScan(): void {
  if (tlhIntervalId) {
    clearInterval(tlhIntervalId);
    tlhIntervalId = null;
  }
  tlhSignature = null;
}

function settingsSignature(state: ByoeStoreState): string {
  return [
    state.driftSchedulerEnabled,
    state.driftSchedulerFrequency,
    state.marketHoursOnly,
  ].join('|');
}

/**
 * The scheduler pairs sleeves to snapshots by comparing the sleeve's
 * broker ids against `snapshot.accountId` — but in the store, snapshots
 * are keyed by broker id (the same key getSleevePlans routes by) while
 * `snapshot.accountId` is the broker's own account slug (`mcp-…`,
 * `acc-…`), which never equals a broker id. Present each snapshot under
 * its store key so sleeve assignment actually matches; without this the
 * scheduler would scan nothing for any sleeve-assigned recipe.
 */
function brokerKeyedSnapshots(state: ByoeStoreState): AccountSnapshot[] {
  return Object.entries(state.snapshots).map(([brokerId, snapshot]) => ({
    ...snapshot,
    accountId: brokerId,
  }));
}

/**
 * Start (or restart) the scheduler so it matches the current settings;
 * a no-op when the running instance already reflects them. Demo mode
 * never schedules: it is a fixed sample portfolio and its Settings copy
 * directs web-preview users to run drift checks from Smart Rebalance.
 */
export function syncDriftScheduler(get: GetState): void {
  if (isDemoMode()) return;
  const state = get();
  const signature = settingsSignature(state);
  if (signature !== activeSignature) {
    stopDriftScheduler();
    activeSignature = signature;
    if (state.driftSchedulerEnabled) {
      const instance = new DriftScheduler({
        enabled: true,
        frequency: state.driftSchedulerFrequency,
        // The Settings toggle is labelled "Scan only on market trading days
        // (Mon–Fri 9:30 AM – 4:00 PM EST)" — one switch drives both gates,
        // and HELP describes the scheduler as running on market days.
        // isUsMarketOpenAt already implies a market day; marketDaysOnly
        // additionally keeps a timer that lands outside market hours on a
        // weekend/holiday from scanning stale snapshots.
        marketDaysOnly: state.marketHoursOnly,
        marketHoursOnly: state.marketHoursOnly,
      });
      instance.onAlert((event) => {
        get().showToast(
          `Drift alert: ${event.recipeName}`,
          `${event.brokerName} has drifted ${event.maxDriftPercent}% from target (threshold ${event.thresholdPercent}%). Open Smart Rebalance to review — no trades were placed.`,
        );
      });
      scheduler = instance;
      instance.start(
        () => get().recipes,
        () => brokerKeyedSnapshots(get()),
        undefined,
        () => get().sleeves,
      );
    }
  }
  // The harvest scan rides the same cadence hook: syncing the drift
  // scheduler also syncs the harvest timer, and it runs on every sync —
  // the drift early-return above must not skip it, or toggling
  // harvesting alone would never start the timer. syncTlhScan's own
  // signature decides whether anything actually restarts.
  syncTlhScan(get);
}

/** Stop the scheduler (app unmount, or before a settings re-sync). */
export function stopDriftScheduler(): void {
  scheduler?.stop();
  scheduler = null;
  activeSignature = null;
  stopTlhScan();
}
