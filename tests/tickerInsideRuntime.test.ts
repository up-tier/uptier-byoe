import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startTickerInsideConnection,
  stopTickerInsideConnection,
  TICKERINSIDE_RETRY_DELAYS_MS,
} from '../src/ui/store/tickerInsideRuntime.js';
import type { TickerInsideMcpClient } from '../src/core/recipe/tickerInside.js';
import type { ByoeStoreState } from '../src/ui/store/types.js';

type Status = ByoeStoreState['tickerInsideStatus'];

class FakeClient implements TickerInsideMcpClient {
  connectCalls = 0;
  disconnectCalls = 0;
  connected = false;
  connectResults: boolean[] = [];

  async connect(): Promise<boolean> {
    this.connectCalls += 1;
    const ok = this.connectResults.shift() ?? true;
    this.connected = ok;
    return ok;
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getLastError(): string | null {
    return this.connected ? null : 'connection refused';
  }

  getTools(): string[] {
    return ['get_etf_holdings'];
  }

  async callToolByName(): Promise<unknown> {
    return {};
  }
}

function fakeStore() {
  let status: Status = { state: 'off', lastError: null, lastConnectedAt: null };
  const get = (() =>
    ({
      tickerInsideStatus: status,
      setTickerInsideStatus: (next: Status) => {
        status = next;
      },
    }) as unknown as ByoeStoreState) as () => ByoeStoreState;
  return { get, status: () => status };
}

describe('tickerInsideRuntime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    stopTickerInsideConnection();
    vi.useRealTimers();
  });

  it('connects automatically on start and reports connected', async () => {
    const store = fakeStore();
    const client = new FakeClient();
    startTickerInsideConnection(store.get, client);
    expect(store.status().state).toBe('connecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(client.connectCalls).toBe(1);
    expect(store.status().state).toBe('connected');
    expect(store.status().lastError).toBeNull();
    expect(store.status().lastConnectedAt).not.toBeNull();
  });

  it('is idempotent while running', async () => {
    const store = fakeStore();
    const client = new FakeClient();
    startTickerInsideConnection(store.get, client);
    startTickerInsideConnection(store.get, client);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.connectCalls).toBe(1);
  });

  it('retries with backoff after a failed connect, then stays connected', async () => {
    const store = fakeStore();
    const client = new FakeClient();
    client.connectResults = [false, false, true];
    startTickerInsideConnection(store.get, client);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.connectCalls).toBe(1);
    expect(store.status().state).toBe('error');
    expect(store.status().lastError).toContain('No internet connection, or TickerInside is unreachable');

    await vi.advanceTimersByTimeAsync(TICKERINSIDE_RETRY_DELAYS_MS[0]);
    expect(client.connectCalls).toBe(2);
    expect(store.status().state).toBe('error');

    await vi.advanceTimersByTimeAsync(TICKERINSIDE_RETRY_DELAYS_MS[1]);
    expect(client.connectCalls).toBe(3);
    expect(store.status().state).toBe('connected');

    // No further retries once connected.
    await vi.advanceTimersByTimeAsync(TICKERINSIDE_RETRY_DELAYS_MS[3] * 2);
    expect(client.connectCalls).toBe(3);
  });

  it('stop cancels a pending retry and disconnects', async () => {
    const store = fakeStore();
    const client = new FakeClient();
    client.connectResults = [false];
    startTickerInsideConnection(store.get, client);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status().state).toBe('error');
    stopTickerInsideConnection(store.get);
    expect(store.status().state).toBe('off');
    await vi.advanceTimersByTimeAsync(TICKERINSIDE_RETRY_DELAYS_MS[3] * 2);
    expect(client.connectCalls).toBe(1);
  });

  it('stop disconnects a live session', async () => {
    const store = fakeStore();
    const client = new FakeClient();
    startTickerInsideConnection(store.get, client);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status().state).toBe('connected');
    stopTickerInsideConnection(store.get);
    expect(client.disconnectCalls).toBe(1);
    expect(store.status().state).toBe('off');
  });
});
