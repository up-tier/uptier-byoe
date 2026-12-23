/**
 * Effective holdings: current holdings plus working pending orders.
 *
 * effectiveQuantity = currentQuantity + pendingBuys - pendingSells, where a
 * pending order only counts its still-pending remainder (quantity minus
 * filledQuantity). Filled, cancelled, expired, failed and dry-run orders
 * never count. Rebalancing plans against effective holdings so a working
 * pending order is never re-placed.
 */
import { isWorkingOrder, pendingRemaining } from '../orders/orderLifecycle.js';
import type { ExcessPendingOrder, PlacedOrder } from '../types/orders.js';
import type { PositionHolding } from '../types/portfolio.js';
import type { PlannedTrade } from '../types/rebalance.js';

export interface EffectiveHolding {
  symbol: string;
  currentQuantity: number;
  pendingBuyQuantity: number;
  pendingSellQuantity: number;
  effectiveQuantity: number;
  lastPrice: number;
  currentValue: number;
  effectiveValue: number;
}

export function effectiveHoldings(
  holdings: PositionHolding[],
  pendingOrders: PlacedOrder[],
): Map<string, EffectiveHolding> {
  const result = new Map<string, EffectiveHolding>();
  for (const holding of holdings) {
    const symbol = holding.symbol.toUpperCase();
    const existing = result.get(symbol);
    if (existing) {
      // Duplicate rows for one symbol (merged account exports) are
      // SUMMED, never overwritten, so no holding silently drops.
      existing.currentQuantity += holding.quantity;
      existing.effectiveQuantity += holding.quantity;
      existing.currentValue += holding.currentValue;
      existing.effectiveValue += holding.currentValue;
      if (holding.lastPrice > 0) existing.lastPrice = holding.lastPrice;
      continue;
    }
    result.set(symbol, {
      symbol,
      currentQuantity: holding.quantity,
      pendingBuyQuantity: 0,
      pendingSellQuantity: 0,
      effectiveQuantity: holding.quantity,
      lastPrice: holding.lastPrice,
      currentValue: holding.currentValue,
      effectiveValue: holding.currentValue,
    });
  }
  for (const order of pendingOrders) {
    if (!isWorkingOrder(order)) continue;
    const remainder = pendingRemaining(order);
    if (remainder <= 0) continue;
    const symbol = order.symbol.toUpperCase();
    const entry = result.get(symbol) ?? {
      symbol,
      currentQuantity: 0,
      pendingBuyQuantity: 0,
      pendingSellQuantity: 0,
      effectiveQuantity: 0,
      lastPrice: 0,
      currentValue: 0,
      effectiveValue: 0,
    };
    if (order.side === 'BUY') entry.pendingBuyQuantity += remainder;
    else entry.pendingSellQuantity += remainder;
    entry.effectiveQuantity = entry.currentQuantity + entry.pendingBuyQuantity - entry.pendingSellQuantity;
    entry.effectiveValue = entry.effectiveQuantity * entry.lastPrice;
    result.set(symbol, entry);
  }
  return result;
}

export function effectiveQuantity(symbol: string, holdings: PositionHolding[], pendingOrders: PlacedOrder[]): number {
  const entry = effectiveHoldings(holdings, pendingOrders).get(symbol.toUpperCase());
  return entry ? entry.effectiveQuantity : 0;
}

export interface AdjustedTrades {
  trades: PlannedTrade[];
  skippedSymbols: string[];
  excess: ExcessPendingOrder[];
}

/**
 * Removes from a plan the part already covered by working pending orders.
 * A trade whose need is fully covered is dropped (never re-placed); a
 * partially covered trade is shrunk to the still-needed remainder. Pending
 * orders that exceed the need, or have no matching planned trade at all,
 * are returned as excess for review. Nothing is auto-cancelled.
 */
export function adjustTradesForPendingOrders(trades: PlannedTrade[], pendingOrders: PlacedOrder[]): AdjustedTrades {
  const pendingByKey = new Map<string, number>();
  for (const order of pendingOrders) {
    if (!isWorkingOrder(order)) continue;
    const remainder = pendingRemaining(order);
    if (remainder <= 0) continue;
    const key = order.symbol.toUpperCase() + '|' + order.side;
    pendingByKey.set(key, (pendingByKey.get(key) ?? 0) + remainder);
  }
  const adjusted: PlannedTrade[] = [];
  const skippedSymbols: string[] = [];
  const excess: ExcessPendingOrder[] = [];
  const coveredKeys = new Set<string>();
  for (const trade of trades) {
    const key = trade.symbol.toUpperCase() + '|' + trade.side;
    coveredKeys.add(key);
    const pending = pendingByKey.get(key) ?? 0;
    if (pending <= 0) {
      adjusted.push(trade);
      continue;
    }
    const remaining = trade.shares - pending;
    if (remaining <= 0.0001) {
      skippedSymbols.push(trade.symbol);
      if (pending > trade.shares + 0.0001) {
        excess.push({
          symbol: trade.symbol,
          side: trade.side,
          pendingQuantity: pending,
          excessQuantity: pending - trade.shares,
          brokerOrderId: null,
          reason: 'Pending ' + trade.side + ' orders for ' + trade.symbol + ' (' + pending + ' shares) already exceed the planned ' + trade.shares + ' shares.',
        });
      }
      continue;
    }
    adjusted.push({
      ...trade,
      shares: remaining,
      notionalValue: remaining * trade.estimatedPrice,
    });
  }
  for (const [key, pending] of pendingByKey) {
    if (coveredKeys.has(key)) continue;
    const [symbol, side] = key.split('|');
    excess.push({
      symbol,
      side: side as PlannedTrade['side'],
      pendingQuantity: pending,
      excessQuantity: pending,
      brokerOrderId: null,
      reason: 'Pending ' + side + ' orders for ' + symbol + ' (' + pending + ' shares) have no matching planned trade; review before placing anything new.',
    });
  }
  return { trades: adjusted, skippedSymbols, excess };
}

/**
 * Flags working pending orders that would overshoot the target quantity:
 * pending buys that take effective holdings above target, or pending sells
 * that take them below target. Symbols with no target count as target 0,
 * so a pending buy of a non-recipe symbol is always flagged. The result is
 * for review only; BYOE never auto-cancels.
 */
export function excessPendingOrders(
  holdings: PositionHolding[],
  pendingOrders: PlacedOrder[],
  targetQuantities: Map<string, number>,
): ExcessPendingOrder[] {
  const effective = effectiveHoldings(holdings, pendingOrders);
  const pendingBySymbol = new Map<string, { buy: number; sell: number }>();
  for (const order of pendingOrders) {
    if (!isWorkingOrder(order)) continue;
    const remainder = pendingRemaining(order);
    if (remainder <= 0) continue;
    const entry = pendingBySymbol.get(order.symbol.toUpperCase()) ?? { buy: 0, sell: 0 };
    if (order.side === 'BUY') entry.buy += remainder;
    else entry.sell += remainder;
    pendingBySymbol.set(order.symbol.toUpperCase(), entry);
  }
  const excess: ExcessPendingOrder[] = [];
  for (const [symbol, pending] of pendingBySymbol) {
    const target = targetQuantities.get(symbol) ?? 0;
    const entry = effective.get(symbol);
    const effectiveQuantity = entry ? entry.effectiveQuantity : 0;
    if (pending.buy > 0 && effectiveQuantity > target + 0.0001) {
      const overshoot = Math.min(pending.buy, effectiveQuantity - target);
      excess.push({
        symbol,
        side: 'BUY',
        pendingQuantity: pending.buy,
        excessQuantity: overshoot,
        brokerOrderId: null,
        reason: 'Pending buys would take ' + symbol + ' to ' + effectiveQuantity + ' shares, above the ' + target + '-share target.',
      });
    }
    if (pending.sell > 0 && effectiveQuantity < target - 0.0001) {
      const overshoot = Math.min(pending.sell, target - effectiveQuantity);
      excess.push({
        symbol,
        side: 'SELL',
        pendingQuantity: pending.sell,
        excessQuantity: overshoot,
        brokerOrderId: null,
        reason: 'Pending sells would take ' + symbol + ' to ' + effectiveQuantity + ' shares, below the ' + target + '-share target.',
      });
    }
  }
  return excess;
}
