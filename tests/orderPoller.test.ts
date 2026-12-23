import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrderPoller, ORDER_POLL_INTERVAL_MS } from '../src/core/orders/orderPoller.js';

describe('createOrderPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls connected servers on the interval', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [
        { serverId: 'a', connected: true },
        { serverId: 'b', connected: true },
      ],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    poller.start();
    expect(poller.active).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual(['a', 'b', 'a', 'b']);
    poller.stop();
    expect(poller.active).toBe(false);
  });

  it('skips disconnected servers', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [
        { serverId: 'a', connected: true },
        { serverId: 'b', connected: false },
      ],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    await poller.pollNow();
    expect(synced).toEqual(['a']);
  });

  it('keeps polling the other servers when one server fails', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [
        { serverId: 'a', connected: true },
        { serverId: 'b', connected: true },
      ],
      syncServer: async (serverId) => {
        if (serverId === 'a') throw new Error('boom');
        synced.push(serverId);
      },
    });
    await poller.pollNow();
    expect(synced).toEqual(['b']);
    expect(poller.lastPolledAt).not.toBeNull();
  });

  it('does not overlap polls', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true }],
      syncServer: async () => {
        calls += 1;
        await gate;
      },
    });
    const first = poller.pollNow();
    const second = poller.pollNow();
    await Promise.resolve();
    expect(calls).toBe(1);
    release();
    await first;
    await second;
    expect(calls).toBe(1);
    expect(poller.lastPolledAt).not.toBeNull();
  });

  it('reports the last poll time and uses a 60s default interval', () => {
    expect(ORDER_POLL_INTERVAL_MS).toBe(60_000);
    const poller = createOrderPoller({
      getTargets: () => [],
      syncServer: async () => {},
    });
    expect(poller.lastPolledAt).toBeNull();
    expect(poller.active).toBe(false);
  });

  it('stops polling', async () => {
    const synced: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [{ serverId: 'a', connected: true }],
      syncServer: async (serverId) => {
        synced.push(serverId);
      },
    });
    poller.start();
    poller.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(synced).toEqual([]);
  });

  it('calls onPollComplete after each poll pass', async () => {
    const completed: string[] = [];
    const poller = createOrderPoller({
      intervalMs: 1000,
      getTargets: () => [],
      syncServer: async () => {},
      onPollComplete: (polledAt) => {
        completed.push(polledAt);
      },
    });
    await poller.pollNow();
    expect(completed).toHaveLength(1);
    expect(completed[0]).toBe(poller.lastPolledAt);
  });
});
