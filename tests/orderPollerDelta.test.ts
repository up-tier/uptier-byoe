import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrderPoller, ORDER_POLL_MAX_BACKOFF } from '../src/core/orders/orderPoller.js';

/**
 * Delta-only polling (#7): a tick is skipped entirely when no connected
 * server is known to have open orders, when the app is hidden, or when the
 * market is closed, and repeated skipped ticks back the interval off.
 */
describe('createOrderPoller delta-only ticks (#7)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips the tick when no connected server is known to have open orders', async () => {
    const synced: string[] = [];
    const completed: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [
        { serverId: 'a', connected: true, hasOpenOrders: false },
        { serverId: 'b', connected: true, hasOpenOrders: false },
      ],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
      onPollComplete: (polledAt) => {
        completed.push(polledAt);
      },
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    expect(completed).toEqual([]);
    expect(poller.lastPolledAt).toBeNull();
    expect(poller.backoffMultiplier).toBe(2);
    poller.stop();
  });

  it('polls a server whose open-order state is unknown', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual(['a']);
    expect(poller.lastPolledAt).not.toBeNull();
    expect(poller.backoffMultiplier).toBe(1);
    poller.stop();
  });

  it('skips only the server known to have no open orders', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [
        { serverId: 'a', connected: true, hasOpenOrders: false },
        { serverId: 'b', connected: true, hasOpenOrders: true },
        { serverId: 'c', connected: true },
      ],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual(['b', 'c']);
    expect(poller.backoffMultiplier).toBe(1);
    poller.stop();
  });

  it('skips the tick while the app is hidden', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true, hasOpenOrders: true }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
      isHidden: () => true,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(2);
    poller.stop();
  });

  it('skips the tick while the market is closed', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true, hasOpenOrders: true }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
      isMarketOpen: () => false,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(2);
    poller.stop();
  });

  it('backs the interval off after repeated skipped ticks, up to 5x', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true, hasOpenOrders: false }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    expect(ORDER_POLL_MAX_BACKOFF).toBe(5);
    poller.start();
    expect(poller.backoffMultiplier).toBe(1);
    // Tick 1 at t=1000: skipped, the next tick is 2x away (t=3000).
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(2);
    // t=2000: still waiting for the backed-off tick.
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(2);
    // Tick 2 at t=3000: skipped, the next tick is 3x away (t=6000).
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(3);
    // Tick 3 at t=6000: skipped, the next tick is 4x away (t=10000).
    await vi.advanceTimersByTimeAsync(3000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(4);
    // Tick 4 at t=10000: skipped, the next tick is 5x away (t=15000) - the cap.
    await vi.advanceTimersByTimeAsync(4000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(5);
    // Tick 5 at t=15000: skipped, still capped at 5x.
    await vi.advanceTimersByTimeAsync(5000);
    expect(synced).toEqual([]);
    expect(poller.backoffMultiplier).toBe(5);
    poller.stop();
  });

  it('pollNow forces a poll even when the tick would be skipped', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true, hasOpenOrders: false }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
      isHidden: () => true,
      isMarketOpen: () => false,
    });
    await poller.pollNow();
    expect(synced).toEqual(['a']);
    expect(poller.lastPolledAt).not.toBeNull();
    expect(poller.backoffMultiplier).toBe(1);
  });

  it('resets the backoff after a real poll', async () => {
    let hasOpen = false;
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true, hasOpenOrders: hasOpen }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(poller.backoffMultiplier).toBe(2);
    // An open order appears; the next (backed-off) tick polls and resets.
    hasOpen = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(synced).toEqual(['a']);
    expect(poller.backoffMultiplier).toBe(1);
    expect(poller.lastPolledAt).not.toBeNull();
    poller.stop();
  });
});
