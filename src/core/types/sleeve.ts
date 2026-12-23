import type { AssetWeight, CashBufferConfig, DriftBandConfig } from './recipe.js';

/**
 * A sleeve (basket) inside one brokerage account.
 *
 * One account may hold several sleeves, each with its own recipe/weights.
 * A sleeve owns the positions whose symbol is in its targetWeights, plus
 * a share of the account cash equal to allocationPercent of total cash.
 * Sleeves in the same account must not list the same symbol: a position
 * is attributed to the first sleeve that lists it.
 */
export interface Sleeve {
  id: string;
  name: string;
  accountId: string;
  /**
   * MCP servers (brokers) this sleeve trades on, by broker account id.
   *
   * A list, not a single id, on purpose: today the UI and order placement
   * enforce exactly one broker per sleeve (brokerIds[0], which is kept
   * equal to accountId), but the shape already holds several. A future
   * cross-account mode can assign one strategy to several brokers
   * without changing this type -- only the UI (allow picking several
   * brokers) and the rebalance routing (split the sleeve's allocation
   * across the assigned brokers' snapshots) would need to change.
   */
  brokerIds: string[];
  recipeId?: string;
  targetWeights: AssetWeight[];
  /** Share of the account total value assigned to this sleeve, 0-100. */
  allocationPercent: number;
  driftBand?: DriftBandConfig;
  cashBuffer?: CashBufferConfig;
  createdAt: string;
  updatedAt: string;
}

export interface SleeveInput {
  name: string;
  accountId: string;
  /**
   * Brokers this sleeve trades on. Optional: when omitted, createSleeve
   * defaults it to [accountId] (the single-broker default).
   */
  brokerIds?: string[];
  recipeId?: string;
  targetWeights: AssetWeight[];
  allocationPercent: number;
  driftBand?: DriftBandConfig;
  cashBuffer?: CashBufferConfig;
}
