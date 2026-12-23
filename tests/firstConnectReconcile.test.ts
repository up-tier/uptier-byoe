import { describe, expect, it } from 'vitest';
import { normalizeMcpServer } from '../src/core/broker/mcpRegistry.js';
import {
  dismissFirstConnectReconcile,
  grandfatherFirstConnectReconcile,
  isAutoReconcileEnabled,
  markFirstConnectReconcileApplied,
  recordFirstConnect,
  runFirstConnectReconcile,
  shouldAttemptFirstConnectReconcile,
} from '../src/core/broker/firstConnectReconcile.js';
import {
  reconcileWithLiveSnapshot,
  reconcileWithSnapshot,
} from '../src/core/rebalancing/reconcile.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { AccountSnapshot, PositionHolding } from '../src/core/types/portfolio.js';

function holding(symbol: string, quantity: number, lastPrice = 100): PositionHolding {
  return { symbol, quantity, lastPrice, currentValue: quantity * lastPrice, costBasis: lastPrice };
}

function snapshot(positions: PositionHolding[]): AccountSnapshot {
  const invested = positions.reduce((sum, p) => sum + p.currentValue, 0);
  return {
    accountId: 'live-1',
    brokerName: 'Robinhood',
    settledCash: 0,
    unsettledCash: 0,
    cashSweeps: [],
    positions,
    totalCash: 0,
    totalInvestedEquity: invested,
    totalAccountValue: invested,
    lastUpdated: '2026-11-23T00:00:00.000Z',
  };
}

function server(partial: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  return {
    id: 'robinhood-mcp',
    name: 'Robinhood (MCP)',
    type: 'mcp',
    transport: 'http',
    endpointUrl: 'https://example.invalid/mcp',
    requiresAuth: false,
    supportsFractional: true,
    isActive: true,
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...partial,
  };
}

describe('first-connect auto-reconcile', () => {
  it('triggers a reconcile report on the first successful connect and does not auto-apply', () => {
    const fresh = server();
    expect(shouldAttemptFirstConnectReconcile(fresh)).toBe(true);
    const connected = recordFirstConnect(fresh, '2026-11-23T04:00:00.000Z');
    expect(connected.shouldAttempt).toBe(true);
    expect(connected.server.firstConnectReconcile?.status).toBe('pending');

    const local = [holding('VOO', 10, 500)];
    const live = snapshot([holding('VOO', 10, 500), holding('MSFT', 5, 400)]);
    const outcome = runFirstConnectReconcile({
      server: connected.server,
      snapshot: live,
      previousPositions: local,
    });
    expect(outcome.outcome).toBe('ready');
    if (outcome.outcome !== 'ready') throw new Error('expected ready outcome');
    expect(outcome.report.serverId).toBe('robinhood-mcp');
    expect(outcome.report.baselineAdopted).toBe(false);
    // summary.unplanned counts unplanned *transactions*; the live-only MSFT
    // position shows up as an 'unexpected' position mismatch instead.
    expect(outcome.report.report.summary.unplanned).toBe(0);
    expect(outcome.report.report.summary.matched).toBe(0);
    expect(outcome.report.report.summary.mismatched).toBe(1);
    expect(outcome.report.report.positionMismatches).toHaveLength(1);
    expect(outcome.report.report.positionMismatches[0]?.field).toBe('unexpected');
    expect(outcome.report.report.positionMismatches[0]?.symbol).toBe('MSFT');
    expect(outcome.report.report.correctedHoldings).toHaveLength(2);
    // Nothing was applied: the inputs are untouched and the outcome only
    // carries the report plus the server record.
    expect(local).toEqual([holding('VOO', 10, 500)]);
    expect(outcome.server.firstConnectReconcile?.status).toBe('ready');
  });

  it('does not re-trigger on a second connect', () => {
    const done = server({ firstConnectReconcile: { status: 'ready', at: '2026-11-23T04:00:00.000Z' } });
    expect(shouldAttemptFirstConnectReconcile(done)).toBe(false);
    expect(recordFirstConnect(done).shouldAttempt).toBe(false);
    const outcome = runFirstConnectReconcile({
      server: done,
      snapshot: snapshot([holding('VOO', 10, 500)]),
      previousPositions: [holding('VOO', 10, 500)],
    });
    expect(outcome.outcome).toBe('skipped');
  });

  it('does not re-trigger after the user dismisses without applying', () => {
    const ready = server({ firstConnectReconcile: { status: 'ready', at: '2026-11-23T04:00:00.000Z' } });
    const dismissed = dismissFirstConnectReconcile(ready);
    expect(dismissed.firstConnectReconcile?.status).toBe('dismissed');
    expect(shouldAttemptFirstConnectReconcile(dismissed)).toBe(false);
    expect(recordFirstConnect(dismissed).shouldAttempt).toBe(false);
  });

  it('does not re-trigger after the user applies the corrections', () => {
    const ready = server({ firstConnectReconcile: { status: 'ready', at: '2026-11-23T04:00:00.000Z' } });
    const applied = markFirstConnectReconcileApplied(ready);
    expect(applied.firstConnectReconcile?.status).toBe('applied');
    expect(shouldAttemptFirstConnectReconcile(applied)).toBe(false);
  });

  it('does not mark the server as reconciled when the live snapshot is empty', () => {
    const connected = recordFirstConnect(server()).server;
    const outcome = runFirstConnectReconcile({
      server: connected,
      snapshot: snapshot([]),
      previousPositions: [holding('VOO', 10, 500)],
    });
    expect(outcome.outcome).toBe('error');
    if (outcome.outcome !== 'error') throw new Error('expected error outcome');
    expect(outcome.error).toMatch(/empty/i);
    expect(outcome.server.firstConnectReconcile?.status).toBe('error');
    // A failed attempt may be retried on the next successful connect.
    expect(shouldAttemptFirstConnectReconcile(outcome.server)).toBe(true);
    expect(recordFirstConnect(outcome.server).shouldAttempt).toBe(true);
  });

  it('adopts the live snapshot as the baseline when BYOE has no local holdings', () => {
    const connected = recordFirstConnect(server()).server;
    const live = snapshot([holding('VOO', 10, 500), holding('MSFT', 5, 400)]);
    const outcome = runFirstConnectReconcile({
      server: connected,
      snapshot: live,
      previousPositions: [],
    });
    expect(outcome.outcome).toBe('ready');
    if (outcome.outcome !== 'ready') throw new Error('expected ready outcome');
    expect(outcome.report.baselineAdopted).toBe(true);
    expect(outcome.report.report.baselineAdopted).toBe(true);
    expect(outcome.report.report.summary.unplanned).toBe(0);
    expect(outcome.report.report.summary.missing).toBe(0);
    expect(outcome.report.report.summary.mismatched).toBe(0);
    expect(outcome.report.report.positionMismatches).toHaveLength(0);
    // Corrected holdings follow the live snapshot order.
    expect(outcome.report.report.correctedHoldings.map((h) => h.symbol)).toEqual([
      'VOO',
      'MSFT',
    ]);
  });

  it('does not retroactively trigger for a server that connected before this feature', () => {
    const legacy = server({ lastConnected: '2026-11-20T12:00:00.000Z' });
    const migrated = grandfatherFirstConnectReconcile(legacy);
    expect(migrated.firstConnectReconcile?.status).toBe('skipped');
    expect(shouldAttemptFirstConnectReconcile(migrated)).toBe(false);
    expect(recordFirstConnect(migrated).shouldAttempt).toBe(false);
  });

  it('leaves a never-connected server alone at load time', () => {
    const fresh = server();
    expect(grandfatherFirstConnectReconcile(fresh).firstConnectReconcile).toBeUndefined();
    expect(shouldAttemptFirstConnectReconcile(fresh)).toBe(true);
  });

  it('respects the per-server toggle when it is off', () => {
    const off = server({ autoReconcileOnFirstConnect: false });
    expect(isAutoReconcileEnabled(off)).toBe(false);
    expect(isAutoReconcileEnabled(server())).toBe(true);
    expect(isAutoReconcileEnabled(server({ autoReconcileOnFirstConnect: true }))).toBe(true);
    const recorded = recordFirstConnect(off);
    expect(recorded.shouldAttempt).toBe(false);
    expect(recorded.server.firstConnectReconcile?.status).toBe('skipped');
    expect(shouldAttemptFirstConnectReconcile(off)).toBe(false);
  });

  it('reconcileWithLiveSnapshot reports a fetch failure instead of a report', async () => {
    const failing = { fetchSnapshot: async () => { throw new Error('MCP server unreachable'); } };
    await expect(
      reconcileWithLiveSnapshot(failing, { holdings: [holding('VOO', 10, 500)], plannedTrades: [] }),
    ).rejects.toThrow(/MCP server unreachable/);
  });

  it('reconcileWithLiveSnapshot rejects an empty live snapshot', async () => {
    const empty = { fetchSnapshot: async () => snapshot([]) };
    await expect(
      reconcileWithLiveSnapshot(empty, { holdings: [holding('VOO', 10, 500)], plannedTrades: [] }),
    ).rejects.toThrow(/empty/i);
  });

  it('reconcileWithSnapshot surfaces quantity mismatches from the live snapshot', () => {
    const report = reconcileWithSnapshot(snapshot([holding('VOO', 12, 500)]), {
      holdings: [holding('VOO', 10, 500)],
      plannedTrades: [],
    });
    expect(report.summary.mismatched).toBe(1);
    expect(report.positionMismatches[0]?.field).toBe('quantity');
    expect(report.correctedHoldings[0]?.quantity).toBe(12);
  });

  it('normalizeMcpServer keeps the first-connect fields and the last connect time', () => {
    const existing = server({
      lastConnected: '2026-11-20T12:00:00.000Z',
      autoReconcileOnFirstConnect: false,
      firstConnectReconcile: { status: 'ready', at: '2026-11-23T04:00:00.000Z' },
    });
    const merged = normalizeMcpServer({ ...existing, name: 'Renamed' }, existing);
    expect(merged.lastConnected).toBe('2026-11-20T12:00:00.000Z');
    expect(merged.autoReconcileOnFirstConnect).toBe(false);
    expect(merged.firstConnectReconcile?.status).toBe('ready');
    expect(normalizeMcpServer({ id: 'x', name: 'New', type: 'mcp', transport: 'http', endpointUrl: 'https://example.invalid/mcp' }).autoReconcileOnFirstConnect).toBe(true);
  });
});
