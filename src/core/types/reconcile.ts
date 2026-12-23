import type { AccountSnapshot, PositionHolding } from './portfolio.js';
import type { PlannedTrade, RealizedGainRecord, TaxLot } from './rebalance.js';

export type ExternalSide = 'buy' | 'sell';

export interface ExternalTransaction {
  id?: string;
  date: string;
  symbol: string;
  side: ExternalSide;
  quantity: number;
  price: number;
  fees?: number;
  source?: string;
}

export interface ReconcileExpected {
  holdings: PositionHolding[];
  plannedTrades: PlannedTrade[];
  asOfDate?: string;
}

export interface ReconcileExternal {
  transactions?: ExternalTransaction[];
  positions?: AccountSnapshot | null;
  sourceName?: string;
}

type TransactionMatchStatus = 'matched' | 'partial' | 'unplanned';
type PlannedMatchStatus = 'matched' | 'partial' | 'missing';

export interface TransactionMatch {
  transaction: ExternalTransaction;
  dedupeKey: string;
  status: TransactionMatchStatus;
  plannedTradeId?: string;
  matchedQuantity: number;
  reasons: string[];
}

export interface PlannedMatch {
  plannedTrade: PlannedTrade;
  status: PlannedMatchStatus;
  matchedQuantity: number;
  reasons: string[];
}

export interface PositionMismatch {
  symbol: string;
  field: 'quantity' | 'price' | 'missing' | 'unexpected';
  expected: number | null;
  actual: number | null;
  reason: string;
}

export interface CorrectedHolding {
  symbol: string;
  quantity: number;
  lastPrice: number;
  currentValue: number;
  costBasisPerShare: number;
  costBasisTotal: number;
  /** Tax lots left after the external transactions were applied (empty when no basis is known). */
  lots?: TaxLot[];
  source: 'expected' | 'transaction' | 'snapshot';
}

interface ReconciliationSummary {
  matched: number;
  partial: number;
  unplanned: number;
  missing: number;
  mismatched: number;
}

export interface ReconciliationReport {
  generatedAt: string;
  sourceName: string;
  /** True when BYOE had no local holdings yet and the live snapshot was adopted as the baseline. */
  baselineAdopted?: boolean;
  transactions: TransactionMatch[];
  planned: PlannedMatch[];
  positionMismatches: PositionMismatch[];
  correctedHoldings: CorrectedHolding[];
  correctedCashDelta: number;
  /** Realised gains/losses from sells in the new transactions, per the lot-selection method. */
  realizedGains?: RealizedGainRecord[];
  summary: ReconciliationSummary;
  alreadyAppliedKeys: string[];
  newTransactions: ExternalTransaction[];
  appliedKeys: string[];
}

export interface ReconciliationRecord {
  id: string;
  appliedAt: string;
  sourceName: string;
  summary: ReconciliationSummary;
  appliedKeys: string[];
  correctedHoldings: CorrectedHolding[];
  transactionCount: number;
  unplannedCount: number;
  missingCount: number;
}
