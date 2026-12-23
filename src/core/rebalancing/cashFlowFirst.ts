/**
 * Cash-flow-first rebalancing.
 *
 * Deploys a deposit (or, when none is entered, the available cash) only to
 * underweight holdings, buying toward target weights, largest deficit first.
 * No sells happen unless the buys alone cannot bring a holding within the
 * drift tolerance — those forced sells are listed with their reason.
 *
 * A planned order never exceeds MAX_PLANNED_ORDER_NOTIONAL_USD: a larger
 * order would be rejected at dispatch (the broker adapter enforces the same
 * per-order cap), so a larger deficit is left partly undeployed instead.
 */

import type { AssetDrift, CashFlowSummary, PlannedTrade } from '../types/rebalance.js';
import { calculateOrderSize } from './rounding.js';

/** Maximum notional (USD) of a single planned order. Matches the per-order cap enforced at dispatch in the broker adapter. */
export const MAX_PLANNED_ORDER_NOTIONAL_USD = 250000;

/** Minimum dollar size for a cash-flow-first buy or forced sell; smaller shortfalls are left alone. */
const CASH_FLOW_MINIMUM_TRADE_USD = 5;

export interface CashFlowFirstInputs {
  drifts: AssetDrift[];
  prices: Map<string, number>;
  availableCash: number;
  reservedCashBuffer: number;
  totalAccountValue: number;
  driftThreshold: number;
  supportsFractional: boolean;
  cashToDeploy?: number;
}

export interface CashFlowFirstResult {
  buyOrders: PlannedTrade[];
  sellOrders: PlannedTrade[];
  sellProceeds: number;
  /** Cash left in the account after the plan (before the reserved buffer is added back). */
  deployableCash: number;
  cashFlowSummary: CashFlowSummary;
}

export function calculateCashFlowFirstOrders(inputs: CashFlowFirstInputs): CashFlowFirstResult {
  const {
    drifts,
    prices,
    availableCash,
    reservedCashBuffer,
    totalAccountValue,
    driftThreshold,
    supportsFractional,
    cashToDeploy: cashToDeployInput,
  } = inputs;
  const cashToDeploy = Math.max(0, cashToDeployInput ?? availableCash);
  const buyOrders: PlannedTrade[] = [];
  const sellOrders: PlannedTrade[] = [];
  let sellProceeds = 0;

  // 1. Deploy the cash to underweight holdings, largest deficit first.
  let cashPool = cashToDeploy;
  const underweight = drifts
    .filter((d) => !d.isExcluded && d.deltaValue > CASH_FLOW_MINIMUM_TRADE_USD)
    .sort((a, b) => b.deltaValue - a.deltaValue);
  for (const item of underweight) {
    if (cashPool <= 1) break;
    const lastPrice = prices.get(item.symbol) ?? 0;
    if (lastPrice <= 0) continue;
    const targetAllocation = Math.min(item.deltaValue, cashPool, MAX_PLANNED_ORDER_NOTIONAL_USD);
    const result = calculateOrderSize(targetAllocation, lastPrice, 'BUY', supportsFractional);
    if (result.shares > 0 && result.dollarAmount > 0 && result.dollarAmount <= cashPool) {
      cashPool -= result.dollarAmount;
      const roundedDrift = Math.round(item.driftPercent * 100) / 100; const projectedWeight = totalAccountValue > 0 ? Math.round(((item.currentValue + result.dollarAmount) / totalAccountValue) * 100 * 100) / 100 : 0;
      buyOrders.push({
        id: `trade-${item.symbol}-buy-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
        symbol: item.symbol,
        side: 'BUY',
        shares: result.shares,
        notionalValue: result.dollarAmount,
        estimatedPrice: lastPrice,
        orderType: 'limit',
        limitPrice: Math.round(lastPrice * 100) / 100,
        currentWeight: item.actualWeight,
        projectedWeight,
        reason: `Cash-flow-first: deploy new cash into underweight holding (${roundedDrift}% drift)`,
        isFractional: !Number.isInteger(result.shares),
        status: 'PENDING',
      });
    }
  }

  // 2. Forced sells: only where the buys alone could not bring a holding
  // within the drift tolerance. Projected weights are recomputed after the
  // buys. With no cash to deploy there is nothing to complete, so no sells.
  if (cashToDeploy > 0) {
    const buyNotionalBySymbol = new Map<string, number>();
    for (const trade of buyOrders) {
      buyNotionalBySymbol.set(trade.symbol, (buyNotionalBySymbol.get(trade.symbol) ?? 0) + trade.notionalValue);
    }
    const projectedTotal = totalAccountValue + Math.max(0, cashToDeploy - availableCash);
    const projectedInvestable = Math.max(0, projectedTotal - reservedCashBuffer);
    const stillOverweight = drifts
      .filter((d) => !d.isExcluded)
      .map((d) => {
        const projectedValue = d.currentValue + (buyNotionalBySymbol.get(d.symbol) ?? 0);
        const projectedWeight = projectedTotal > 0 ? (projectedValue / projectedTotal) * 100 : 0;
        const projectedDrift = Math.round((projectedWeight - d.targetWeight) * 100) / 100;
        return { drift: d, projectedValue, projectedDrift };
      })
      .filter((entry) => entry.projectedDrift > driftThreshold)
      .sort((a, b) => b.projectedDrift - a.projectedDrift);
    for (const entry of stillOverweight) {
      const { drift: item, projectedValue, projectedDrift } = entry;
      const projectedTargetValue = (item.targetWeight / 100) * projectedInvestable;
      const excessValue = projectedValue - projectedTargetValue;
      if (excessValue <= CASH_FLOW_MINIMUM_TRADE_USD) continue;
      const lastPrice = prices.get(item.symbol) ?? 0;
      if (lastPrice <= 0) continue;
      const sellAmount = Math.min(excessValue, MAX_PLANNED_ORDER_NOTIONAL_USD);
      const result = calculateOrderSize(sellAmount, lastPrice, 'SELL', supportsFractional, item.currentQuantity);
      if (result.shares > 0 && result.dollarAmount > 0) {
        sellProceeds += result.dollarAmount;
        sellOrders.push({
          id: `trade-${item.symbol}-sell-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
          symbol: item.symbol,
          side: 'SELL',
          shares: result.shares,
          notionalValue: result.dollarAmount,
          estimatedPrice: lastPrice,
          orderType: 'limit',
          limitPrice: Math.round(lastPrice * 100) / 100,
          currentWeight: item.actualWeight,
          projectedWeight: projectedTotal > 0 ? Math.round(((projectedValue - result.dollarAmount) / projectedTotal) * 100 * 100) / 100 : 0,
          reason: `Forced sell: buys alone could not bring ${item.symbol} within the ${driftThreshold}% drift tolerance (projected drift ${projectedDrift}% after deploying cash). Selling down to target.`,
          isFractional: !Number.isInteger(result.shares),
          status: 'PENDING',
        });
      }
    }
  }

  const deployedCash = buyOrders.reduce((sum, trade) => sum + trade.notionalValue, 0);
  const noBuySymbols = drifts
    .filter(
      (d) =>
        !d.isExcluded &&
        d.deltaValue <= CASH_FLOW_MINIMUM_TRADE_USD &&
        !sellOrders.some((trade) => trade.symbol === d.symbol),
    )
    .map((d) => d.symbol);
  const cashFlowSummary: CashFlowSummary = {
    cashToDeploy,
    deployedCash: Math.round(deployedCash * 100) / 100,
    undeployedCash: Math.round((cashToDeploy + sellProceeds - deployedCash) * 100) / 100,
    noBuySymbols,
    forcedSells: sellOrders.map((trade) => ({
      symbol: trade.symbol,
      shares: trade.shares,
      notionalValue: trade.notionalValue,
      reason: trade.reason,
    })),
  };
  // Cash left in the account after the plan: the larger of the available cash
  // and the deposit (a deposit bigger than the available cash is new money),
  // plus forced-sell proceeds, minus what the buys spent.
  const deployableCash = Math.max(availableCash, cashToDeploy) + sellProceeds - deployedCash;
  return { buyOrders, sellOrders, sellProceeds, deployableCash, cashFlowSummary };
}
