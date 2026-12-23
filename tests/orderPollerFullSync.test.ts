import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOrderPoller,
  ORDER_POLLER_FULL_SYNC_EVERY_TICKS,
  ORDER_POLLER_FULL_SYNC_INTERVAL_MS,
} from '../src/core/orders/orderPoller.js';

function makePoller(synced: string[], options: Record<string, unknown> = {}) {
  return createOrderPoller({
    intervalMs: 1000,
    getTargets: () => [{ serverId: 'a', connected: true, hasOpenOrders: false }],
    syncServer: async (serverId) => {
      synced.push(serverId);
    },
    ...options,
  });
}

describe('createOrderPoller full discovery sync (#7)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses a 10-tick / 1-hour full discovery cadence by default', () => {
    expect(ORDER_POLLER_FULL_SYNC_EVERY_TICKS).toBe(10);
    expect(ORDER_POLLER_FULL_SYNC_INTERVAL_MS).toBe(3_600_000);
  });

  it('runs a full discovery sync on the 10th tick even with no open orders', async () => {
    const synced: string[] = [];
    const poller = makePoller(synced);
    poller.start();
    const delays = [1000, 2000, 3000, 4000, 5000, 5000, 5000, 5000, 5000];
    for (const delay of delays) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(5);
    await vi.advanceTimersByTimeAsync(5000);
    expect(synced).toEqual(['a']);
    expect(poller.backoffMultiplier).toBe(1);
    expect(poller.lastPolledAt).not.toBeNull();
    poller.stop();
  });

  it('runs a full discovery sync after the interval even before the 10th tick', async () => {
    const synced: string[] = [];
    const poller = makePoller(synced, { fullSyncEveryTicks: 1_000_000, fullSyncIntervalMs: 5_000 });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(synced).toEqual([]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(synced).toEqual(['a']);
    poller.stop();
  });

  it('does not count hidden ticks toward the full-sync cadence', async () => {
    const synced: string[] = [];
    let hidden = true;
    const poller = makePoller(synced, { isHidden: () => hidden });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(synced).toEqual([]);
    hidden = false;
    const delays = [4000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000];
    for (const delay of delays) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(synced).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(synced).toEqual(['a']);
    poller.stop();
  });
});
