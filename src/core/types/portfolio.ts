/**
 * Core types for Brokerage Positions, Cash Sweeps, and Portfolio Snapshots.
 */

import type { TaxLot } from './rebalance.js';

export interface PositionHolding {
  symbol: string;
  quantity: number;
  lastPrice: number;
  currentValue: number;
  costBasis?: number;
  /**
   * Real tax lots for this position. `costBasis` stays as the derived
   * (quantity-weighted average) per-share basis for back-compat; when
   * lots are absent the average is the only basis known and a single
   * lot is synthesised from it on read (see taxLots.getPositionLots).
   */
  lots?: TaxLot[];
  unrealizedGainLoss?: number;
  unrealizedGainLossPercent?: number;
  isCashEquivalent?: boolean;
}

export interface CashSweepFund {
  symbol: string; // e.g. SPAXX, FDRXX, VMFXX, SWVXX
  name: string;
  balance: number;
}

export interface AccountSnapshot {
  accountId: string;
  brokerName: string; // 'Robinhood' | 'Charles Schwab' | 'Fidelity' | 'Vanguard' | 'Custom'
  accountType?: 'Individual' | 'Roth IRA' | 'Traditional IRA' | 'Taxable';
  settledCash: number;
  unsettledCash: number;
  cashSweeps: CashSweepFund[];
  positions: PositionHolding[];
  totalCash: number;
  totalInvestedEquity: number;
  totalAccountValue: number;
  lastUpdated: string;
}
