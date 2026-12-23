/**
 * Types for Rebalancing Calculations, Drift Detection, and Trade Sequencing.
 */

import type { ExcessPendingOrder } from './orders.js';

export type RebalanceMode = 'tax-smart' | 'full' | 'cash-flow-first';

export interface AssetDrift {
  symbol: string;
  targetWeight: number; // e.g. 15.0%
  actualWeight: number; // e.g. 18.2%
  driftPercent: number; // actualWeight - targetWeight, e.g. +3.2%
  targetValue: number; // Target dollar amount
  currentValue: number; // Current dollar amount
  deltaValue: number; // targetValue - currentValue
  exceedsThreshold: boolean; // |driftPercent| > threshold
  currentQuantity: number;
  lastPrice: number;
  isExcluded: boolean; // Employer RSU / Do-Not-Touch
}

export type OrderSide = 'BUY' | 'SELL';

export interface PlannedTrade {
  id: string;
  symbol: string;
  side: OrderSide;
  shares: number;
  notionalValue: number;
  estimatedPrice: number;
  /** Limit orders are the BYOE default: limitPrice is the estimated (last) price at plan time. */
  orderType?: 'market' | 'limit';
  limitPrice?: number;
  currentWeight: number;
  projectedWeight: number;
  reason: string;
  isFractional: boolean;
  status: 'PENDING' | 'EXECUTING' | 'FILLED' | 'SKIPPED' | 'MANUAL_DONE';
  /**
   * Realised gain/loss if this sell executes at the estimated price,
   * computed from the tax lots it would consume under the selected
   * lot-selection method — never from the position's average cost.
   * Negative is a loss. Only set on SELL trades.
   */
  realizedGainLoss?: number;
  /** The lots this sell would consume, in consumption order. Only set on SELL trades. */
  lotsConsumed?: ConsumedLot[];
}

/**
 * One wash-sale guard decision for a planned trade.
 * action 'blocked' means the trade was removed from the plan;
 * 'flagged' means it is still in the plan but the user was warned;
 * 'replaced' means the trade was swapped for a replacement security;
 * 'allowed' means the guard checked it and found no wash-sale risk.
 */
export interface WashSaleDecision {
  tradeId: string;
  symbol: string;
  side: 'SELL' | 'BUY';
  action: 'blocked' | 'flagged' | 'replaced' | 'allowed';
  reason: string;
  lossAmount?: number;
  purchaseDate?: string;
  replacementSymbol?: string;
  replacementTradeId?: string;
}

/** A tax lot: shares bought at a known cost, used to tell a loss sale from a gain sale. */
export interface TaxLot {
  /** Stable id for specific-lot selection; generated when lots are built if absent. */
  id?: string;
  symbol: string;
  quantity: number;
  costBasisPerShare: number;
  purchaseDate?: string;
}

/**
 * How a sale picks which lots it consumes.
 * - 'fifo': oldest lots first (the default).
 * - 'highest-cost': most expensive lots first, maximising the loss (or minimising the gain).
 * - 'specific': the lots named by `specificLotIds`, in that order; any
 *   remainder the named lots do not cover falls back to FIFO.
 */
export type LotSelectionMethod = 'fifo' | 'highest-cost' | 'specific';

export interface LotSelection {
  method: LotSelectionMethod;
  /** Lot ids to consume first, in order. Only used when method is 'specific'. */
  specificLotIds?: string[];
}

/** One lot (or part of one) consumed by a sale, with the gain/loss it produced. */
export interface ConsumedLot {
  lotId?: string;
  quantity: number;
  costBasisPerShare: number;
  purchaseDate?: string;
  /** (sale price - cost basis per share) * quantity. Negative is a loss. */
  gainLoss: number;
}

/**
 * One realised gain/loss from a sale that consumed tax lots (recorded by
 * reconcile when external transactions are applied). `gainLoss` is
 * proceeds minus cost basis; negative is a loss. Estimates only — see the
 * Tax report view for the "not tax advice" wording and the 1099-B note.
 */
export interface RealizedGainRecord {
  id: string;
  symbol: string;
  quantity: number;
  /** Sale price per share. */
  salePrice: number;
  proceeds: number;
  /** Total cost basis of the shares sold. */
  costBasis: number;
  /** proceeds - costBasis. Negative is a loss. */
  gainLoss: number;
  /** ISO date of the sale. */
  date: string;
  source: 'reconcile';
  /** Idempotency key of the external transaction that produced this record. */
  dedupeKey?: string;
}

/** One forced sell in a cash-flow-first plan, with the reason it was needed. */
interface CashFlowForcedSell {
  symbol: string;
  shares: number;
  notionalValue: number;
  reason: string;
}

/**
 * Cash-flow-first rollup for a plan. cashToDeploy is the deposit budget
 * (or the available cash when no deposit was entered); deployedCash is the
 * total of the buy orders; undeployedCash is what is left of the deposit
 * plus any forced-sell proceeds; noBuySymbols are the holdings that got no
 * buy because they are at or above target (or the shortfall is below the
 * $5 minimum trade); forcedSells are the sells the buys alone could not
 * avoid, each with its reason.
 */
export interface CashFlowSummary {
  cashToDeploy: number;
  deployedCash: number;
  undeployedCash: number;
  noBuySymbols: string[];
  forcedSells: CashFlowForcedSell[];
}

/** A recipe target the plan could not trade because no price was available for it. */
export interface SkippedTarget {
  symbol: string;
  side: 'BUY';
  reason: string;
}

export interface RebalancePlan {
  id: string;
  timestamp: string;
  mode: RebalanceMode;
  driftThresholdPercent: number;
  cashBufferPercent: number;
  totalAccountValue: number;
  reservedCashBuffer: number;
  availableCashToDeploy: number;
  drifts: AssetDrift[];
  trades: PlannedTrade[];
  sellOrders: PlannedTrade[]; // Sequenced First
  buyOrders: PlannedTrade[]; // Sequenced Second
  /** Recipe targets skipped for lack of a price (not held and no broker quote). */
  skippedTargets?: SkippedTarget[];
  projectedResidualCash: number;
  maxDriftPercent: number;
  /** Wash-sale guard decisions for this plan, if the guard ran. */
  washSaleDecisions?: WashSaleDecision[];
  /** Planned trades the wash-sale guard blocked (removed from trades). */
  blockedTrades?: PlannedTrade[];
  /** Cash-flow-first rollup, when the plan ran in cash-flow-first mode. */
  cashFlowSummary?: CashFlowSummary;
  /** Symbols whose need was already covered by working pending orders (effective holdings). */
  pendingOrdersApplied?: string[];
  /** Pending orders that already exceed what the plan needs; review them, never auto-cancel. */
  excessPending?: ExcessPendingOrder[];
  isBalanced: boolean;
}
