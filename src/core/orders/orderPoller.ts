/**
 * Background order-status polling (feature #5).
 *
 * While the app is open, open orders are re-fetched on an interval so a
 * pending limit order that fills, partially fills, cancels or expires
 * updates without the user hitting refresh. The poll reuses the order
 * sync, so a poll updates the order lifecycle, effective holdings and
 * the Orders tab exactly like a manual refresh.
 *
 * Polling only covers servers that are already connected: it never
 * connects a server by itself (no background OAuth prompts), and it
 * never assumes a server with no open-orders tool has no open orders -
 * that case is reported as unsupported ("open orders unknown") by the
 * sync itself. Polls never overlap: a poll that is still running when
 * the next tick fires is skipped.
 *
 * Perf #7: a tick is delta-only. It is skipped entirely when no connected
 * server is known to have open orders, when the app is hidden, or when the
 * market is closed; repeated skipped ticks back the interval off (up to
 * 5x) until a poll is needed again.
 */

/** Default interval between polls: 60 seconds. */
export const ORDER_POLL_INTERVAL_MS = 60_000;

/** Maximum backoff multiplier applied after repeated skipped ticks. */
export const ORDER_POLL_MAX_BACKOFF = 5;
/** A full discovery sync runs at least every N ticks, even with no open orders known. */
export const ORDER_POLLER_FULL_SYNC_EVERY_TICKS = 10;
/** A full discovery sync runs at least this often, even with no open orders known. */
export const ORDER_POLLER_FULL_SYNC_INTERVAL_MS = 60 * 60 * 1000;

interface OrderPollTarget {
  serverId: string;
  /** Whether the server is currently connected. Disconnected servers are skipped. */
  connected: boolean;
  /**
   * Whether the server is known to have open orders. `false` skips the
   * server for this tick; `undefined` means unknown, so it is polled -
   * a server with no open-orders tool must not be assumed to have none.
   */
  hasOpenOrders?: boolean;
}

export interface OrderPollerDeps {
  getTargets: () => OrderPollTarget[];
  syncServer: (serverId: string) => Promise<unknown>;
  /** Called after each poll pass with the time it finished. */
  onPollComplete?: (polledAt: string) => void;
  intervalMs?: number;
  /** When provided and true, interval ticks are skipped (the app is hidden). */
  isHidden?: () => boolean;
  /** When provided and false, interval ticks are skipped (market closed). */
  isMarketOpen?: () => boolean;
  /** Full discovery sync every N ticks (default ORDER_POLLER_FULL_SYNC_EVERY_TICKS). */
  fullSyncEveryTicks?: number;
  /** Full discovery sync at least this often in ms (default ORDER_POLLER_FULL_SYNC_INTERVAL_MS). */
  fullSyncIntervalMs?: number;
}

export interface OrderPoller {
  start(): void;
  stop(): void;
  pollNow(): Promise<void>;
  readonly active: boolean;
  readonly lastPolledAt: string | null;
  /** Current backoff multiplier (1 when no ticks have been skipped). */
  readonly backoffMultiplier: number;
}

export function createOrderPoller(deps: OrderPollerDeps): OrderPoller {
  const intervalMs = deps.intervalMs ?? ORDER_POLL_INTERVAL_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let lastPolledAt: string | null = null;
  let skippedTicks = 0;
  let ticksSinceFullSync = 0;
  let lastFullSyncAt = Date.now();

  const pollOnce = async (force = false): Promise<void> => {
    if (inFlight) return inFlight;
    const run = (async () => {
      if (!force) {
        if (deps.isHidden?.()) {
          skippedTicks += 1;
          return;
        }
        if (deps.isMarketOpen && !deps.isMarketOpen()) {
          skippedTicks += 1;
          return;
        }
      }
      // A full discovery sync runs at least once per hour or every 10th
      // tick, whichever comes first, so orders placed directly at the
      // broker are still discovered even when no open orders are known.
      // Ticks are only skipped while the app is hidden or the market is
      // closed; hidden and closed ticks do not count toward the cadence.
      const fullSync =
        force ||
        ticksSinceFullSync + 1 >= (deps.fullSyncEveryTicks ?? ORDER_POLLER_FULL_SYNC_EVERY_TICKS) ||
        Date.now() - lastFullSyncAt >= (deps.fullSyncIntervalMs ?? ORDER_POLLER_FULL_SYNC_INTERVAL_MS);
      if (!fullSync) {
        const targets = deps.getTargets().filter((t) => t.connected);
        if (targets.length === 0 || targets.every((t) => t.hasOpenOrders === false)) {
          skippedTicks += 1;
          ticksSinceFullSync += 1;
          return;
        }
        ticksSinceFullSync += 1;
      } else {
        ticksSinceFullSync = 0;
        lastFullSyncAt = Date.now();
      }
      skippedTicks = 0;
      for (const target of deps.getTargets()) {
        if (!target.connected) continue;
        if (!fullSync && target.hasOpenOrders === false) continue;
        try {
          await deps.syncServer(target.serverId);
        } catch {
          // One server failing must not stop the others; the sync records its own error.
        }
      }
      lastPolledAt = new Date().toISOString();
      deps.onPollComplete?.(lastPolledAt);
    })();
    inFlight = run;
    try {
      await run;
    } finally {
      if (inFlight === run) inFlight = null;
    }
  };

  const schedule = (): void => {
    const multiplier = Math.min(skippedTicks + 1, ORDER_POLL_MAX_BACKOFF);
    timer = setTimeout(async () => {
      await pollOnce();
      if (timer !== null) schedule();
    }, intervalMs * multiplier);
  };

  return {
    start() {
      if (timer !== null) return;
      schedule();
    },
    stop() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    pollNow() {
      return pollOnce(true);
    },
    get active() {
      return timer !== null;
    },
    get lastPolledAt() {
      return lastPolledAt;
    },
    get backoffMultiplier() {
      return Math.min(skippedTicks + 1, ORDER_POLL_MAX_BACKOFF);
    },
  };
}
