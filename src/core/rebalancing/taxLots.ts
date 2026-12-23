import type { PositionHolding } from '../types/portfolio.js';
import type {
  ConsumedLot,
  LotSelection,
  LotSelectionMethod,
  RealizedGainRecord,
  RebalancePlan,
  TaxLot,
} from '../types/rebalance.js';

/** The default lot-selection method: oldest lots first. */
export const DEFAULT_LOT_SELECTION_METHOD: LotSelectionMethod = 'fifo';

/** Default assumed marginal tax rate (percent) for the estimated-tax-saved figure. */
export const DEFAULT_ASSUMED_MARGINAL_TAX_RATE_PERCENT = 22;

const QTY_EPS = 1e-6;

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

/**
 * Stable id for a lot: the stored id, or a deterministic one from its
 * content. Exported so the per-trade lot picker names the same lots the
 * engine consumes by (see consumeLots) — a pick is only meaningful when
 * the UI id and the engine id agree.
 */
export function getLotId(lot: TaxLot): string {
  if (lot.id && lot.id.trim()) return lot.id;
  return [
    normalizeSymbol(lot.symbol),
    lot.purchaseDate ?? '',
    lot.costBasisPerShare,
  ].join('|');
}

/** A lot with a guaranteed id, for specific-lot selection. */
function withLotId(lot: TaxLot): TaxLot {
  return lot.id ? lot : { ...lot, id: getLotId(lot) };
}

function cloneLot(lot: TaxLot): TaxLot {
  return { ...lot };
}

/**
 * The lots for a position: the stored lots when present, otherwise a
 * single lot synthesised from the position's average cost basis (the
 * migration for positions saved before lots existed). Returns [] when
 * neither lots nor a cost basis are known — callers then fall back to
 * average-cost behaviour.
 */
export function getPositionLots(position: PositionHolding): TaxLot[] {
  const stored = (position.lots ?? []).filter((lot) => lot.quantity > QTY_EPS);
  if (stored.length > 0) return stored.map(cloneLot);
  if (position.costBasis !== undefined && position.costBasis !== null && position.quantity > QTY_EPS) {
    return [
      {
        id: getLotId({ symbol: position.symbol, quantity: position.quantity, costBasisPerShare: position.costBasis }),
        symbol: position.symbol,
        quantity: position.quantity,
        costBasisPerShare: position.costBasis,
      },
    ];
  }
  return [];
}

/**
 * Migration for one position: fill in `lots` when they are missing but a
 * cost basis is known, and derive `costBasis` from the lots when it is
 * missing but lots are known. Positions with neither are returned as-is.
 * Never overwrites lots or a cost basis that are already there.
 */
export function migratePositionLots(position: PositionHolding): PositionHolding {
  const stored = (position.lots ?? []).filter((lot) => lot.quantity > QTY_EPS);
  if (stored.length > 0) {
    // Nothing to do: lots already have ids and the average is stored.
    // Returning the same reference keeps callers' identity checks intact.
    const needsIds = stored.some((lot) => !lot.id);
    const needsBasis = position.costBasis === undefined || position.costBasis === null;
    if (!needsIds && !needsBasis) return position;
    const withIds = stored.map(withLotId);
    if (needsBasis) {
      const totalQuantity = withIds.reduce((sum, lot) => sum + lot.quantity, 0);
      const totalCost = withIds.reduce((sum, lot) => sum + lot.quantity * lot.costBasisPerShare, 0);
      return { ...position, lots: withIds, costBasis: totalQuantity > 0 ? totalCost / totalQuantity : undefined };
    }
    return { ...position, lots: withIds };
  }
  if (
    position.costBasis !== undefined &&
    position.costBasis !== null &&
    position.quantity > QTY_EPS
  ) {
    return { ...position, lots: getPositionLots(position) };
  }
  return position;
}

/** Apply migratePositionLots to every position in a snapshot map (by broker id). */
export function migrateSnapshotsLots(
  snapshots: Record<string, import('../types/portfolio.js').AccountSnapshot>,
): Record<string, import('../types/portfolio.js').AccountSnapshot> {
  const out: Record<string, import('../types/portfolio.js').AccountSnapshot> = {};
  for (const [key, snapshot] of Object.entries(snapshots)) {
    let snapshotChanged = false;
    const positions = snapshot.positions.map((position) => {
      const migrated = migratePositionLots(position);
      if (migrated !== position) snapshotChanged = true;
      return migrated;
    });
    out[key] = snapshotChanged ? { ...snapshot, positions } : snapshot;
  }
  return out;
}

/** Quantity-weighted average cost per share across lots, or null when there are no lots. */
export function averageCostBasis(lots: TaxLot[], symbol?: string): number | null {
  const relevant = symbol ? lots.filter((lot) => normalizeSymbol(lot.symbol) === normalizeSymbol(symbol)) : lots;
  const totalQuantity = relevant.reduce((sum, lot) => sum + lot.quantity, 0);
  if (totalQuantity <= 0) return null;
  const totalCost = relevant.reduce((sum, lot) => sum + lot.quantity * lot.costBasisPerShare, 0);
  return totalCost / totalQuantity;
}

/**
 * Order lots for consumption. FIFO: undated lots first (they predate
 * lot tracking — the synthesised whole-position lot has no date), then
 * by purchase date, oldest first. Highest-cost: most expensive first.
 * Specific: the named lots first in the given order, then the rest FIFO.
 */
function orderLotsForConsumption(lots: TaxLot[], selection: LotSelection): TaxLot[] {
  const copies = lots.map(cloneLot);
  if (selection.method === 'highest-cost') {
    return copies.sort((a, b) => b.costBasisPerShare - a.costBasisPerShare);
  }
  const fifo = copies.sort((a, b) => {
    if (!a.purchaseDate && !b.purchaseDate) return 0;
    if (!a.purchaseDate) return -1;
    if (!b.purchaseDate) return 1;
    return a.purchaseDate.localeCompare(b.purchaseDate);
  });
  if (selection.method === 'specific' && selection.specificLotIds && selection.specificLotIds.length > 0) {
    const wanted = selection.specificLotIds.map((id) => id.trim()).filter(Boolean);
    const named: TaxLot[] = [];
    const rest: TaxLot[] = [];
    for (const lot of fifo) {
      if (wanted.includes(getLotId(lot))) named.push(lot);
      else rest.push(lot);
    }
    // Keep the user's picking order for the named lots.
    named.sort((a, b) => wanted.indexOf(getLotId(a)) - wanted.indexOf(getLotId(b)));
    return [...named, ...rest];
  }
  return fifo;
}

export interface LotConsumption {
  /** What was consumed, in consumption order. */
  consumed: ConsumedLot[];
  /** Lots left after the sale (same lot objects, reduced quantities; exhausted lots removed). */
  remainingLots: TaxLot[];
  /** Total realised gain/loss: proceeds minus cost basis. Negative is a loss. */
  realizedGainLoss: number;
  /** Shares actually consumed (less than requested when the lots ran out). */
  sharesConsumed: number;
}

/**
 * Consume `quantity` shares from `lots` at `salePrice` per share, per
 * the selection method. Pure: the input lots are not mutated. When the
 * lots hold fewer shares than requested, the shortfall is reported in
 * sharesConsumed and the caller falls back to the average cost for the
 * remainder (see consumeLotsWithAverageFallback).
 */
export function consumeLots(
  lots: TaxLot[],
  quantity: number,
  salePrice: number,
  selection: LotSelection = { method: DEFAULT_LOT_SELECTION_METHOD },
): LotConsumption {
  const ordered = orderLotsForConsumption(lots, selection);
  const consumed: ConsumedLot[] = [];
  const remaining: TaxLot[] = [];
  let toConsume = quantity;
  let realizedGainLoss = 0;
  for (const lot of ordered) {
    if (toConsume <= QTY_EPS) {
      remaining.push(lot);
      continue;
    }
    const take = Math.min(lot.quantity, toConsume);
    const gainLoss = (salePrice - lot.costBasisPerShare) * take;
    consumed.push({
      lotId: getLotId(lot),
      quantity: take,
      costBasisPerShare: lot.costBasisPerShare,
      purchaseDate: lot.purchaseDate,
      gainLoss,
    });
    realizedGainLoss += gainLoss;
    toConsume -= take;
    if (lot.quantity - take > QTY_EPS) {
      remaining.push({ ...lot, quantity: lot.quantity - take });
    }
  }
  return { consumed, remainingLots: remaining, realizedGainLoss, sharesConsumed: quantity - toConsume };
}

/**
 * Realised gain/loss for selling `quantity` shares at `salePrice`, from
 * the given lots under the selection method. When the lots do not cover
 * the sale, the uncovered remainder is priced at the lots' average cost
 * (the pre-lots behaviour) instead of inventing a basis; when there are
 * no lots at all, null is returned and the caller falls back to the
 * position's average cost basis.
 */
export function realizedGainForSale(
  lots: TaxLot[],
  quantity: number,
  salePrice: number,
  selection: LotSelection = { method: DEFAULT_LOT_SELECTION_METHOD },
): number | null {
  const relevant = lots.filter((lot) => lot.quantity > QTY_EPS);
  if (relevant.length === 0) return null;
  const result = consumeLots(relevant, quantity, salePrice, selection);
  if (result.sharesConsumed >= quantity - QTY_EPS) return result.realizedGainLoss;
  const average = averageCostBasis(relevant);
  const remainder = quantity - result.sharesConsumed;
  const remainderGain = average === null ? 0 : (salePrice - average) * remainder;
  return result.realizedGainLoss + remainderGain;
}

/**
 * Add a buy to a lot list: merge into an existing lot when the purchase
 * date and per-share cost match (same-day, same-price buys are one lot),
 * otherwise append a new lot. Returns a new list; the input is untouched.
 */
export function applyBuyToLots(
  lots: TaxLot[],
  symbol: string,
  quantity: number,
  costPerShare: number,
  purchaseDate?: string,
): TaxLot[] {
  const next = lots.map(cloneLot);
  const existing = next.find(
    (lot) =>
      (lot.purchaseDate ?? '') === (purchaseDate ?? '') &&
      Math.abs(lot.costBasisPerShare - costPerShare) < 1e-9,
  );
  if (existing) {
    existing.quantity += quantity;
    return next;
  }
  const lot: TaxLot = {
    symbol: normalizeSymbol(symbol),
    quantity,
    costBasisPerShare: costPerShare,
    purchaseDate,
  };
  lot.id = getLotId(lot);
  return [...next, lot];
}

/** Total shares across lots. */
export function lotsTotalQuantity(lots: TaxLot[]): number {
  return lots.reduce((sum, lot) => sum + lot.quantity, 0);
}

/**
 * Wash-sale guard outcomes across saved rebalance plans. Blocked and
 * replaced sales are the wash sales the guard stopped; their lossAmount
 * is the loss that was NOT harvested because of the repurchase. Allowed
 * loss sales are ordinary tax-loss harvesting and are not counted here.
 */
export interface WashSaleBlockedSummary {
  blockedCount: number;
  blockedLoss: number;
  replacedCount: number;
}

export function summarizeWashSaleDecisions(plans: RebalancePlan[]): WashSaleBlockedSummary {
  let blockedCount = 0;
  let blockedLoss = 0;
  let replacedCount = 0;
  for (const plan of plans) {
    for (const decision of plan.washSaleDecisions ?? []) {
      if (decision.action === 'blocked') {
        blockedCount += 1;
        blockedLoss += decision.lossAmount ?? 0;
      } else if (decision.action === 'replaced') {
        replacedCount += 1;
        blockedLoss += decision.lossAmount ?? 0;
      }
    }
  }
  return { blockedCount, blockedLoss, replacedCount };
}

/** Summary of realised gains for one calendar year (or all years when year is omitted). */
export interface TaxYearSummary {
  year: number | 'all';
  realizedGain: number;
  realizedLoss: number;
  netRealized: number;
  /** Sum of |losses| — the harvested losses available to offset gains. */
  harvestedLosses: number;
  saleCount: number;
}

export function summarizeRealizedGains(
  records: RealizedGainRecord[],
  year?: number,
): TaxYearSummary {
  const inScope = year === undefined
    ? records
    : records.filter((record) => {
        const recordYear = Number((record.date ?? '').slice(0, 4));
        return recordYear === year;
      });
  let realizedGain = 0;
  let realizedLoss = 0;
  for (const record of inScope) {
    if (record.gainLoss >= 0) realizedGain += record.gainLoss;
    else realizedLoss += record.gainLoss;
  }
  return {
    year: year ?? 'all',
    realizedGain,
    realizedLoss,
    netRealized: realizedGain + realizedLoss,
    harvestedLosses: Math.abs(realizedLoss),
    saleCount: inScope.length,
  };
}
