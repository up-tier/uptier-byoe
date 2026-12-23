import { Recipe } from '../types/recipe.js';
import { AccountSnapshot } from '../types/portfolio.js';
import {
  RebalanceMode,
  AssetDrift,
  
  PlannedTrade,
  RebalancePlan,
  SkippedTarget,
  WashSaleDecision, CashFlowSummary,
} from '../types/rebalance.js';
import { evaluateWashSale, type WashSaleContext } from './washSale.js';
import { consumeLots, getPositionLots, realizedGainForSale } from './taxLots.js';
import type { LotSelection, TaxLot } from '../types/rebalance.js';
import { calculateOrderSize } from './rounding.js'; import { calculateCashFlowFirstOrders, MAX_PLANNED_ORDER_NOTIONAL_USD } from './cashFlowFirst.js';
import { effectiveHoldings, excessPendingOrders } from './effectiveHoldings.js';
import { isWorkingOrder } from '../orders/orderLifecycle.js';
import type { PlacedOrder } from '../types/orders.js';

export interface RebalanceOptions {
  mode?: RebalanceMode;
  supportsFractional?: boolean;
  overrideDriftThreshold?: number;
  overrideCashBufferPercent?: number;
  priceLookup?: Record<string, number>; cashToDeploy?: number;
  /**
   * Wash-sale guard context. When supplied, loss sales that would be
   * repurchased within 30 days are blocked (or flagged) and a tax-loss
   * harvest replacement may be proposed. When omitted, the guard does
   * not run and the plan is unchanged.
   */
  washSale?: WashSaleContext;
  /**
   * Which lots a sell consumes (FIFO by default). The wash-sale guard
   * and the per-sell realised gain/loss both use this selection, so the
   * plan, the guard and the later reconcile agree on what a sale is.
   * 'specific' needs specificLotIds; without them it behaves as FIFO.
   */
  lotSelection?: LotSelection;
  /**
   * Working pending orders (placed by BYOE or found at the broker) that
   * count toward effective holdings. A working pending order is never
   * re-placed; only its still-pending remainder counts.
   */
  pendingOrders?: PlacedOrder[];
}

/**
 * Core smart rebalancing engine for Uptier BYOE.
 * Implements Drift Bands, Cash Buffer Reserves, Tax-Smart Inflow Routing,
 * and Deterministic SELL-first -> BUY-second order sequencing.
 */
export function calculateRebalancePlan(
  recipe: Recipe,
  snapshot: AccountSnapshot,
  options: RebalanceOptions = {}
): RebalancePlan {
  const mode: RebalanceMode = options.mode ?? 'tax-smart';
  const supportsFractional = options.supportsFractional ?? false;
  const driftThreshold = options.overrideDriftThreshold ?? recipe.driftBand.thresholdPercent;
  const cashBufferPercent = options.overrideCashBufferPercent ?? recipe.cashBuffer.reservePercent;
  const priceLookup = options.priceLookup ?? {};
  // Effective holdings: current holdings plus working pending orders
  // (pending buys add, pending sells subtract; only the still-pending
  // remainder counts, so a working order is never re-placed). Totals are
  // adjusted by the same delta so target weights stay consistent. When no
  // pending orders are passed, the effective snapshot is the snapshot.
  const pendingOrders = options.pendingOrders ?? [];
  const effectiveMap = effectiveHoldings(snapshot.positions, pendingOrders);
  let effectiveDelta = 0;
  // One effective position per symbol: duplicate rows for a symbol are
  // represented once, at their summed quantity (see effectiveHoldings),
  // so a duplicate can neither drop nor double-count a holding.
  const rawTotalsBySymbol = new Map<string, number>();
  for (const pos of snapshot.positions) {
    const key = pos.symbol.toUpperCase();
    rawTotalsBySymbol.set(key, (rawTotalsBySymbol.get(key) ?? 0) + pos.currentValue);
  }
  const emittedSymbols = new Set<string>();
  const effectivePositions: AccountSnapshot['positions'] = [];
  for (const pos of snapshot.positions) {
    const key = pos.symbol.toUpperCase();
    if (emittedSymbols.has(key)) continue;
    emittedSymbols.add(key);
    const entry = effectiveMap.get(key);
    const rawQuantity = snapshot.positions
      .filter((p) => p.symbol.toUpperCase() === key)
      .reduce((sum, p) => sum + p.quantity, 0);
    if (!entry || entry.effectiveQuantity === rawQuantity) {
      // Unchanged by pending orders: keep the position as reported,
      // with duplicates folded into this first row.
      if (rawQuantity === pos.quantity) {
        effectivePositions.push(pos);
      } else {
        effectivePositions.push({
          ...pos,
          quantity: rawQuantity,
          currentValue: rawTotalsBySymbol.get(key) ?? pos.currentValue,
        });
      }
      continue;
    }
    const quantity = Math.max(0, entry.effectiveQuantity);
    const currentValue = quantity * pos.lastPrice;
    effectiveDelta += currentValue - (rawTotalsBySymbol.get(key) ?? pos.currentValue);
    effectivePositions.push({ ...pos, quantity, currentValue });
  }
  for (const [symbol, entry] of effectiveMap) {
    if (snapshot.positions.some((p) => p.symbol.toUpperCase() === symbol)) continue;
    const price = priceLookup[symbol] ?? 0;
    if (entry.effectiveQuantity <= 0 || price <= 0) continue;
    effectivePositions.push({
      symbol,
      quantity: entry.effectiveQuantity,
      lastPrice: price,
      currentValue: entry.effectiveQuantity * price,
      isCashEquivalent: false,
    });
    effectiveDelta += entry.effectiveQuantity * price;
  }
  const effectiveSnapshot: AccountSnapshot = {
    ...snapshot,
    positions: effectivePositions,
    totalInvestedEquity: snapshot.totalInvestedEquity + effectiveDelta,
    // Pending orders move value between cash and holdings: a pending buy
    // consumes cash, a pending sell frees it. The total account value is
    // therefore unchanged by pending orders; only its split changes.
    totalCash: snapshot.totalCash - effectiveDelta,
    totalAccountValue: snapshot.totalAccountValue,
  };

  // Total Account Value includes cash + money-market sweeps + invested positions
  const totalAccountValue = effectiveSnapshot.totalAccountValue;
  const totalCashAvailable = effectiveSnapshot.totalCash;

  // Calculate Cash Buffer Reserve
  const calculatedReserve = (totalAccountValue * cashBufferPercent) / 100;
  const minFloor = recipe.cashBuffer.minFloorDollars ?? 0;
  const reservedCashBuffer = Math.min(totalAccountValue, Math.max(calculatedReserve, minFloor));

  // Investable base for target weights
  const investableCapital = Math.max(0, totalAccountValue - reservedCashBuffer);

  // Map existing positions by ticker. A snapshot can list the same
  // symbol more than once (e.g. merged account exports): quantities and
  // values are SUMMED, never overwritten, so no holding silently drops.
  const existingPositionMap = new Map<string, { quantity: number; lastPrice: number; currentValue: number }>();
  for (const pos of effectiveSnapshot.positions) {
    if (!pos.isCashEquivalent) {
      const symbol = pos.symbol.toUpperCase();
      const existing = existingPositionMap.get(symbol);
      if (existing) {
        existing.quantity += pos.quantity;
        existing.currentValue += pos.currentValue;
        if (pos.lastPrice > 0) existing.lastPrice = pos.lastPrice;
      } else {
        existingPositionMap.set(symbol, {
          quantity: pos.quantity,
          lastPrice: pos.lastPrice,
          currentValue: pos.currentValue,
        });
      }
    }
  }

  // Set of excluded / "Do Not Touch" legacy holdings (e.g. employer RSUs)
  const excludedSet = new Set(
    (recipe.excludedHoldings || []).map((s) => s.toUpperCase())
  );

  // Compile drift analysis across target recipe and any existing un-modeled holdings
  const drifts: AssetDrift[] = [];
  const processedSymbols = new Set<string>();

  for (const target of recipe.targetWeights) {
    const sym = target.symbol.toUpperCase();
    processedSymbols.add(sym);
    const existing = existingPositionMap.get(sym) ?? { quantity: 0, lastPrice: 0, currentValue: 0 };
    const isExcluded = target.isExcluded || excludedSet.has(sym);

    const targetVal = isExcluded ? 0 : (investableCapital * target.weight) / 100;
    const actualWeight = totalAccountValue > 0 ? (existing.currentValue / totalAccountValue) * 100 : 0;
    const effectiveTargetWeight = isExcluded ? 0 : target.weight;
    const driftPercent = Math.round((actualWeight - effectiveTargetWeight) * 100) / 100;
    const deltaValue = Math.round((targetVal - existing.currentValue) * 100) / 100;

    const effectivePrice =
      existing.lastPrice > 0 ? existing.lastPrice : (priceLookup[sym] ?? 0);

    drifts.push({
      symbol: sym,
      targetWeight: effectiveTargetWeight,
      actualWeight: Math.round(actualWeight * 100) / 100,
      driftPercent,
      targetValue: Math.round(targetVal * 100) / 100,
      currentValue: existing.currentValue,
      deltaValue,
      exceedsThreshold: Math.abs(driftPercent) > driftThreshold,
      currentQuantity: existing.quantity,
      lastPrice: effectivePrice,
      isExcluded,
    });
  }

  // Also include positions currently held in the brokerage that are NOT in the recipe
  for (const [sym, existing] of existingPositionMap.entries()) {
    if (!processedSymbols.has(sym)) {
      const isExcluded = excludedSet.has(sym);
      const actualWeight = totalAccountValue > 0 ? (existing.currentValue / totalAccountValue) * 100 : 0;
      const driftPercent = Math.round(actualWeight * 100) / 100;
      drifts.push({
        symbol: sym,
        targetWeight: 0,
        actualWeight: Math.round(actualWeight * 100) / 100,
        driftPercent,
        targetValue: 0,
        currentValue: existing.currentValue,
        deltaValue: -existing.currentValue,
        exceedsThreshold: !isExcluded && driftPercent > driftThreshold,
        currentQuantity: existing.quantity,
        lastPrice: existing.lastPrice,
        isExcluded,
      });
    }
  }

  // Calculate maximum portfolio drift among active/included assets
  const activeDrifts = drifts.filter((d) => !d.isExcluded);
  const maxDriftPercent =
    activeDrifts.length > 0
      ? Math.max(...activeDrifts.map((d) => Math.abs(d.driftPercent)))
      : 0;
  const isBalanced = maxDriftPercent <= driftThreshold;

  // GENERATE TRADES
  const sellOrders: PlannedTrade[] = [];
  const buyOrders: PlannedTrade[] = [];

  const availableCash = Math.max(0, totalCashAvailable - reservedCashBuffer);
  let sellProceeds = 0;

  if (mode === 'full') {
    // 1. FULL REBALANCE: Generate SELL orders for overweight holdings first
    const overweightHoldings = drifts
      .filter((d) => !d.isExcluded && d.deltaValue < 0 && d.exceedsThreshold)
      .sort((a, b) => a.deltaValue - b.deltaValue); // Most overweight first

    for (const item of overweightHoldings) {
      if (item.lastPrice <= 0 || item.currentQuantity <= 0) continue;
      const order = calculateOrderSize(
        // Planner cap, as in cash-flow-first: never plan a single order
        // above the per-order cap the executor enforces.
        Math.max(item.deltaValue, -MAX_PLANNED_ORDER_NOTIONAL_USD),
        item.lastPrice,
        'SELL',
        supportsFractional,
        item.currentQuantity
      );

      if (order.shares > 0 && order.dollarAmount > 0) {
        const projectedWeight =
          totalAccountValue > 0
            ? ((item.currentValue - order.dollarAmount) / totalAccountValue) * 100
            : 0;

        sellProceeds += order.dollarAmount;
        sellOrders.push({
          id: `trade-sell-${item.symbol}-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
          symbol: item.symbol,
          side: 'SELL',
          shares: order.shares,
          notionalValue: order.dollarAmount,
          estimatedPrice: item.lastPrice,
        orderType: 'limit',
        limitPrice: Math.round(item.lastPrice * 100) / 100,
          currentWeight: item.actualWeight,
          projectedWeight: Math.round(projectedWeight * 100) / 100,
          reason: `Trim overweight position (${item.driftPercent > 0 ? '+' : ''}${item.driftPercent}% drift)`,
          isFractional: !Number.isInteger(order.shares),
          status: 'PENDING',
        });
      }
    }
  }

  // Total deployable purchasing power = starting cash above buffer + sell proceeds
  let deployableCash = availableCash + sellProceeds; const effectivePrices = new Map<string, number>(drifts.map((d): [string, number] => [d.symbol, priceLookup[d.symbol.toUpperCase()] ?? d.lastPrice])); let cashFlowSummary: CashFlowSummary | undefined; if (mode === 'cash-flow-first') { const cashFlow = calculateCashFlowFirstOrders({ drifts, prices: effectivePrices, availableCash, reservedCashBuffer, totalAccountValue, driftThreshold, supportsFractional, cashToDeploy: options.cashToDeploy }); buyOrders.push(...cashFlow.buyOrders); sellOrders.push(...cashFlow.sellOrders); sellProceeds += cashFlow.sellProceeds; deployableCash = cashFlow.deployableCash; cashFlowSummary = cashFlow.cashFlowSummary; }

  // 2. GENERATE BUY ORDERS FOR UNDERWEIGHT HOLDINGS
  const underweightHoldings = drifts
    .filter((d) => mode !== 'cash-flow-first' && !d.isExcluded && d.deltaValue > 0 && (mode === 'tax-smart' ? d.deltaValue > 5 : d.exceedsThreshold))
    .sort((a, b) => b.deltaValue - a.deltaValue); // Most underweight deficit first

  for (const item of underweightHoldings) {
    if (deployableCash <= 1) break;
    if (item.lastPrice <= 0) continue; // Skip unpriced assets without aborting the rest of the loop!

    const targetAllocation = Math.min(item.deltaValue, deployableCash, MAX_PLANNED_ORDER_NOTIONAL_USD);
    const order = calculateOrderSize(
      targetAllocation,
      item.lastPrice,
      'BUY',
      supportsFractional
    );

    if (order.shares > 0 && order.dollarAmount > 0 && order.dollarAmount <= deployableCash) {
      deployableCash -= order.dollarAmount;
      const projectedWeight =
        totalAccountValue > 0
          ? ((item.currentValue + order.dollarAmount) / totalAccountValue) * 100
          : 0;

      buyOrders.push({
        id: `trade-buy-${item.symbol}-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
        symbol: item.symbol,
        side: 'BUY',
        shares: order.shares,
        notionalValue: order.dollarAmount,
        estimatedPrice: item.lastPrice,
        orderType: 'limit',
        limitPrice: Math.round(item.lastPrice * 100) / 100,
        currentWeight: item.actualWeight,
        projectedWeight: Math.round(projectedWeight * 100) / 100,
        reason:
          mode === 'tax-smart'
            ? `Tax-smart cash inflow deployment into underweight asset (${item.driftPercent}% drift)`
            : `Rebalance underweight position (${item.driftPercent}% drift)`,
        isFractional: !Number.isInteger(order.shares),
        status: 'PENDING',
      });
    }
  }

  let projectedResidualCash = Math.round((deployableCash + reservedCashBuffer) * 100) / 100;
  let availableCashToDeploy = cashFlowSummary ? Math.round((cashFlowSummary.cashToDeploy + sellProceeds) * 100) / 100 : Math.round((availableCash + sellProceeds) * 100) / 100;

  let washSaleDecisions: WashSaleDecision[] | undefined;
  let blockedTrades: PlannedTrade[] | undefined;
  // Real tax lots for the holdings being sold, from the snapshot itself
  // (positions without lots synthesise one lot from their average basis).
  // These feed the wash-sale guard and the per-sell realised gain/loss.
  const planLots: TaxLot[] = snapshot.positions.flatMap((position) => getPositionLots(position));
  const lotSelection: LotSelection = options.lotSelection ?? { method: 'fifo' };
  if (options.washSale) {
    // Prices for wash-sale replacement trades: the caller's lookup wins,
    // then any price already known from the drifts (held positions and
    // quoted targets). Keys are normalised to uppercase symbols.
    const guardPrices: Record<string, number> = {};
    for (const drift of drifts) {
      if (drift.lastPrice > 0) guardPrices[drift.symbol.toUpperCase()] = drift.lastPrice;
    }
    for (const [symbol, price] of Object.entries(priceLookup)) {
      if (price > 0) guardPrices[symbol.toUpperCase()] = price;
    }
    for (const [symbol, price] of Object.entries(options.washSale.priceLookup ?? {})) {
      if (price > 0) guardPrices[symbol.toUpperCase()] = price;
    }
    const guard = evaluateWashSale([...sellOrders, ...buyOrders], {
      ...options.washSale,
      taxLots: options.washSale.taxLots ?? planLots,
      lotSelection,
      priceLookup: guardPrices,
    });
    const allowedSells = guard.allowedTrades.filter((trade) => trade.side === 'SELL');
    const allowedBuys = [
      ...guard.allowedTrades.filter((trade) => trade.side === 'BUY'),
      ...guard.replacementTrades,
    ];
    sellOrders.splice(0, sellOrders.length, ...allowedSells);
    buyOrders.splice(0, buyOrders.length, ...allowedBuys);
    washSaleDecisions = guard.decisions;
    blockedTrades = guard.blockedTrades;
    // The guard rewrote the trade list (blocked sells/buys removed,
    // replacement buys added), so the cash totals computed above are
    // stale: a blocked buy must not still show as spent, a blocked sell
    // must not still count as proceeds, and a replacement buy must be
    // charged. Recompute from the final trade list.
    const finalSellNotional = sellOrders.reduce((sum, trade) => sum + trade.notionalValue, 0);
    const finalBuyNotional = buyOrders.reduce((sum, trade) => sum + trade.notionalValue, 0);
    const cashBase = cashFlowSummary ? Math.max(availableCash, cashFlowSummary.cashToDeploy) : availableCash;
    availableCashToDeploy = Math.round((cashBase + finalSellNotional) * 100) / 100;
    projectedResidualCash = Math.round((cashBase + finalSellNotional - finalBuyNotional + reservedCashBuffer) * 100) / 100;
  }
  // Per-sell realised gain/loss, from the lots the sale would consume
  // under the selected method — never from the average cost. Sells of
  // the same symbol consume sequentially from one working copy, so two
  // sells in one plan cannot consume the same lot twice. A plan is a
  // projection: the lots here are not spent; reconcile spends them
  // when the sale actually happens.
  {
    const workingLots = new Map<string, TaxLot[]>();
    for (const lot of planLots) {
      const key = lot.symbol.toUpperCase();
      workingLots.set(key, [...(workingLots.get(key) ?? []), lot]);
    }
    for (const sell of sellOrders) {
      const lots = workingLots.get(sell.symbol.toUpperCase()) ?? [];
      const gain = realizedGainForSale(lots, sell.shares, sell.estimatedPrice, lotSelection);
      if (gain === null) continue;
      const consumption = consumeLots(lots, sell.shares, sell.estimatedPrice, lotSelection);
      workingLots.set(sell.symbol.toUpperCase(), consumption.remainingLots);
      sell.realizedGainLoss = Math.round(gain * 100) / 100;
      sell.lotsConsumed = consumption.consumed;
    }
  }
  // Flag pending orders that already overshoot the target (effective
  // holdings above target for buys, below target for sells). Review only:
  // BYOE never auto-cancels a pending order.
  const targetQuantities = new Map<string, number>();
  for (const drift of drifts) {
    const price = existingPositionMap.get(drift.symbol.toUpperCase())?.lastPrice ?? priceLookup[drift.symbol.toUpperCase()] ?? 0;
    targetQuantities.set(drift.symbol.toUpperCase(), price > 0 ? drift.targetValue / price : 0);
  }
  const excessPending = excessPendingOrders(snapshot.positions, pendingOrders, targetQuantities);
  const pendingOrdersApplied = [...new Set(pendingOrders.filter((o) => isWorkingOrder(o)).map((o) => o.symbol.toUpperCase()))];

  // Targets the plan could not trade because no price was available for them
  // (not held and no broker quote). They are reported, never priced by guess.
  const skippedTargets: SkippedTarget[] = drifts
    .filter((drift) => !drift.isExcluded && drift.deltaValue > 0 && drift.lastPrice <= 0)
    .map((drift) => ({
      symbol: drift.symbol,
      side: 'BUY' as const,
      reason: `No price available for ${drift.symbol} — quote unavailable; skipped.`,
    }));

  return {
    id: `plan-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    mode,
    driftThresholdPercent: driftThreshold,
    cashBufferPercent,
    totalAccountValue,
    reservedCashBuffer: Math.round(reservedCashBuffer * 100) / 100,
    availableCashToDeploy,
    drifts,
    trades: [...sellOrders, ...buyOrders], // Strictly sequenced SELL first, BUY second
    sellOrders,
    buyOrders,
    skippedTargets,
    projectedResidualCash,
    maxDriftPercent: Math.round(maxDriftPercent * 100) / 100,
    isBalanced, cashFlowSummary,
    washSaleDecisions,
    blockedTrades,
    pendingOrdersApplied,
    excessPending,
  };
}
