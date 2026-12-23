/**
 * Auto-reconcile on the first successful MCP connect.
 *
 * The first time a registered MCP server connects successfully, BYOE runs a
 * reconcile against that server's live snapshot and surfaces the report for
 * the user to review. Corrections are never applied here: applying still
 * requires the user's explicit "Apply corrections" press in the Reconcile
 * tab. Dismissing the report (or applying it) records the outcome on the
 * server record, so a later reconnect does not re-run it.
 *
 * Grandfathering: a server that already connected successfully before this
 * feature existed (a `lastConnected` timestamp on record when BYOE loads)
 * is marked `skipped` at load time and never gets a retroactive run. Only
 * servers whose first successful connect happens after this change are
 * eligible.
 */
import type { AccountSnapshot, PositionHolding } from '../types/portfolio.js';
import type { BrokerConnectionConfig } from '../types/broker.js';
import type { PlannedTrade } from '../types/rebalance.js';
import type { ReconciliationReport } from '../types/reconcile.js';
import { reconcileWithSnapshot } from '../rebalancing/reconcile.js';

export interface FirstConnectReconcileReport {
  serverId: string;
  serverName: string;
  generatedAt: string;
  baselineAdopted: boolean;
  report: ReconciliationReport;
}

export interface FirstConnectReconcileError {
  serverId: string;
  serverName: string;
  message: string;
  at: string;
}

const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'ready',
  'dismissed',
  'applied',
  'skipped',
]);

/** The per-server "Auto-reconcile on first connect" toggle. Unset means on. */
export function isAutoReconcileEnabled(
  server: Pick<BrokerConnectionConfig, 'autoReconcileOnFirstConnect'>,
): boolean {
  return server.autoReconcileOnFirstConnect !== false;
}

/**
 * One-time migration applied when persisted state loads: a server that
 * already has a successful connect on record predates this feature, so it
 * is marked `skipped` and never gets a retroactive auto-reconcile. Servers
 * with no prior connect (or with a record already) are left untouched.
 */
export function grandfatherFirstConnectReconcile<T extends BrokerConnectionConfig>(
  server: T,
): T {
  if (server.type !== 'mcp') return server;
  if (server.firstConnectReconcile) return server;
  if (!server.lastConnected) return server;
  return {
    ...server,
    firstConnectReconcile: { status: 'skipped', at: server.lastConnected },
  };
}

/** Whether a first-connect reconcile attempt is still due for this server. */
export function shouldAttemptFirstConnectReconcile(
  server: Pick<BrokerConnectionConfig, 'autoReconcileOnFirstConnect' | 'firstConnectReconcile'>,
): boolean {
  if (!isAutoReconcileEnabled(server)) return false;
  const status = server.firstConnectReconcile?.status;
  if (!status) return true;
  return !TERMINAL_STATUSES.has(status);
}

/**
 * Record a successful MCP connect for a server and say whether a reconcile
 * attempt is now due. A failed attempt (`error`) is retried on the next
 * successful connect; a completed, dismissed, applied or skipped server
 * never runs again. Turning the toggle off records `skipped`.
 */
export function recordFirstConnect(
  server: BrokerConnectionConfig,
  now: string = new Date().toISOString(),
): { server: BrokerConnectionConfig; shouldAttempt: boolean } {
  const status = server.firstConnectReconcile?.status;
  if (status && TERMINAL_STATUSES.has(status)) {
    return { server, shouldAttempt: false };
  }
  if (!isAutoReconcileEnabled(server)) {
    return {
      server: { ...server, firstConnectReconcile: { status: 'skipped', at: now } },
      shouldAttempt: false,
    };
  }
  return {
    server: { ...server, firstConnectReconcile: { status: 'pending', at: now } },
    shouldAttempt: true,
  };
}

export interface FirstConnectReconcileInput {
  server: BrokerConnectionConfig;
  snapshot: AccountSnapshot;
  /** Local holdings as they stood before this connect (empty = no local holdings yet). */
  previousPositions: PositionHolding[];
  plannedTrades?: PlannedTrade[];
  alreadyAppliedKeys?: string[];
}

export type FirstConnectReconcileOutcome =
  | {
      outcome: 'ready';
      report: FirstConnectReconcileReport;
      server: BrokerConnectionConfig;
    }
  | { outcome: 'error'; error: string; server: BrokerConnectionConfig }
  | { outcome: 'skipped'; server: BrokerConnectionConfig };

/**
 * Run the first-connect reconcile for a server against a live snapshot that
 * has already been fetched. Pure apart from the reconcile itself: it never
 * applies corrections and never touches local holdings. An empty live
 * snapshot (or any reconcile failure) is an `error` outcome and leaves the
 * server eligible to retry on its next connect.
 */
export function runFirstConnectReconcile(
  input: FirstConnectReconcileInput,
  now: string = new Date().toISOString(),
): FirstConnectReconcileOutcome {
  const { server, snapshot, previousPositions } = input;
  if (!shouldAttemptFirstConnectReconcile(server)) {
    return { outcome: 'skipped', server };
  }
  try {
    const report = reconcileWithSnapshot(
      snapshot,
      { holdings: previousPositions, plannedTrades: input.plannedTrades ?? [] },
      { alreadyAppliedKeys: input.alreadyAppliedKeys },
    );
    const updated: BrokerConnectionConfig = {
      ...server,
      firstConnectReconcile: { status: 'ready', at: now },
    };
    return {
      outcome: 'ready',
      report: {
        serverId: server.id,
        serverName: server.name,
        generatedAt: report.generatedAt,
        baselineAdopted: report.baselineAdopted ?? false,
        report,
      },
      server: updated,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Live snapshot could not be reconciled.';
    return {
      outcome: 'error',
      error: message,
      server: {
        ...server,
        firstConnectReconcile: { status: 'error', at: now, error: message },
      },
    };
  }
}

/** The user dismissed the first-connect report without applying it. */
export function dismissFirstConnectReconcile(
  server: BrokerConnectionConfig,
  now: string = new Date().toISOString(),
): BrokerConnectionConfig {
  return { ...server, firstConnectReconcile: { status: 'dismissed', at: now } };
}

/** The user applied the first-connect report's corrections. */
export function markFirstConnectReconcileApplied(
  server: BrokerConnectionConfig,
  now: string = new Date().toISOString(),
): BrokerConnectionConfig {
  return { ...server, firstConnectReconcile: { status: 'applied', at: now } };
}
