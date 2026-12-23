import type { AccountSnapshot, PositionHolding } from '../types/portfolio';
import { migratePositionLots } from '../rebalancing/taxLots.js';

/**
 * Keep a previously known per-share cost basis when a fresh snapshot reports
 * none for a symbol. Broker snapshots (MCP or CSV) do not always report cost
 * basis, and a refresh must never silently erase what the user already had.
 * Tax lots are preserved the same way: a fresh snapshot without lots keeps
 * the stored lots, and a position with a cost basis but no lots gets one
 * lot synthesised from the average (the lot migration).
 */
export function preserveCostBasis(
  previous: AccountSnapshot | undefined,
  next: AccountSnapshot,
): AccountSnapshot {
  if (!previous) {
    // No stored basis to preserve: still run the lot migration, but
    // return the snapshot itself when nothing changed.
    const positions = next.positions.map(migratePositionLots);
    if (positions.every((position, i) => position === next.positions[i])) return next;
    return { ...next, positions };
  }
  const previousBySymbol = new Map<string, PositionHolding>(
    previous.positions.map((position) => [position.symbol, position]),
  );
  const positions: PositionHolding[] = next.positions.map((position) => {
    const stored = previousBySymbol.get(position.symbol);
    if (!stored) return migratePositionLots(position);
    let merged = position;
    if ((position.costBasis === undefined || position.costBasis === null) && stored.costBasis !== undefined && stored.costBasis !== null) {
      merged = { ...merged, costBasis: stored.costBasis };
    }
    if ((!position.lots || position.lots.length === 0) && stored.lots && stored.lots.length > 0) {
      merged = { ...merged, lots: stored.lots };
    }
    return migratePositionLots(merged);
  });
  return { ...next, positions };
}
