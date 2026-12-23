/**
 * TickerInside data-source runtime.
 *
 * TickerInside is a built-in, read-only ETF-holdings data source — not
 * a broker. It needs no sign-in and no setup, so the app connects it
 * automatically at startup and keeps the session up, separate from the
 * broker MCP servers: it is not seeded in the broker list, never
 * appears in Broker Connections or the Orders tab, and is never used
 * for orders, positions, or sleeve assignment.
 *
 * App.tsx starts this once the core state has hydrated (the same
 * lifecycle point as order polling and the drift scheduler) and stops
 * it on unmount. Demo mode never starts it. A failed connect retries
 * with backoff while the app stays open; the holdings lookup also
 * reconnects on demand, so a startup failure never blocks Copy ETFs.
 * Status is mirrored into the store for Settings › Data sources.
 */
import { isDemoMode } from '../../core/demo.js';
import {
  getTickerInsideClient,
  type TickerInsideMcpClient,
} from '../../core/recipe/tickerInside.js';
import type { ByoeStoreState } from './types.js';

type GetState = () => ByoeStoreState;
type TickerInsideStatus = ByoeStoreState['tickerInsideStatus'];

/** Retry delays after a failed connect; the last one repeats. */
export const TICKERINSIDE_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];

let running = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;
let activeClient: TickerInsideMcpClient | null = null;

/**
 * Plain-language version of a connect failure. Offline, the raw
 * error is a bare "fetch failed" (or a DNS/socket code), which tells
 * the user nothing; name the likely cause and what still works.
 */
function describeTickerInsideError(raw: string | null): string {
  if (!raw) return 'Could not connect to TickerInside.';
  if (
    /fetch failed|network|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|connection refused|timed out|timeout|ERR_INTERNET|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION/i.test(
      raw,
    )
  ) {
    return 'No internet connection, or TickerInside is unreachable. BYOE keeps retrying automatically; ETF holdings lookups work again once it reconnects. Everything else in BYOE is unaffected.';
  }
  return raw;
}

function setStatus(get: GetState, status: TickerInsideStatus): void {
  get().setTickerInsideStatus(status);
}

async function connectOnce(get: GetState, client: TickerInsideMcpClient): Promise<void> {
  if (!running) return;
  if (client.isConnected()) {
    retryAttempt = 0;
    setStatus(get, {
      state: 'connected',
      lastError: null,
      lastConnectedAt: get().tickerInsideStatus.lastConnectedAt ?? new Date().toISOString(),
    });
    return;
  }
  setStatus(get, {
    state: 'connecting',
    lastError: get().tickerInsideStatus.lastError,
    lastConnectedAt: get().tickerInsideStatus.lastConnectedAt,
  });
  let ok = false;
  try {
    ok = await client.connect();
  } catch {
    ok = false;
  }
  if (!running) return;
  if (ok) {
    retryAttempt = 0;
    setStatus(get, {
      state: 'connected',
      lastError: null,
      lastConnectedAt: new Date().toISOString(),
    });
    return;
  }
  setStatus(get, {
    state: 'error',
    lastError: describeTickerInsideError(client.getLastError()),
    lastConnectedAt: get().tickerInsideStatus.lastConnectedAt,
  });
  const delay =
    TICKERINSIDE_RETRY_DELAYS_MS[
      Math.min(retryAttempt, TICKERINSIDE_RETRY_DELAYS_MS.length - 1)
    ];
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connectOnce(get, client);
  }, delay);
}

/**
 * Start the automatic TickerInside connection. Idempotent: a second
 * start while running is a no-op. The client is injectable for tests;
 * production uses the shared adapter instance the holdings lookup
 * uses, so both ride one session.
 */
export function startTickerInsideConnection(
  get: GetState,
  client: TickerInsideMcpClient = getTickerInsideClient(),
): void {
  if (isDemoMode()) return;
  if (running) return;
  running = true;
  retryAttempt = 0;
  activeClient = client;
  void connectOnce(get, client);
}

/** Stop retrying and disconnect (app unmount). */
export function stopTickerInsideConnection(get?: GetState): void {
  running = false;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const client = activeClient;
  activeClient = null;
  if (client?.isConnected()) {
    void client.disconnect();
  }
  if (get) {
    setStatus(get, {
      state: 'off',
      lastError: null,
      lastConnectedAt: get().tickerInsideStatus.lastConnectedAt,
    });
  }
}
