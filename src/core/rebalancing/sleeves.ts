import type { AccountSnapshot, PositionHolding } from '../types/portfolio.js';
import type { RebalancePlan } from '../types/rebalance.js';
import type { Recipe } from '../types/recipe.js';
import type { Sleeve, SleeveInput } from '../types/sleeve.js';
import { calculateRebalancePlan, type RebalanceOptions } from './rebalancer.js';

export function createSleeve(input: SleeveInput): Sleeve {
  const now = new Date().toISOString();
  return {
    id: 'sleeve-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    name: input.name,
    accountId: input.accountId,
    brokerIds:
      input.brokerIds && input.brokerIds.length > 0 ? [...input.brokerIds] : [input.accountId],
    recipeId: input.recipeId,
    targetWeights: input.targetWeights,
    allocationPercent: input.allocationPercent,
    driftBand: input.driftBand,
    cashBuffer: input.cashBuffer,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Per-strategy broker assignment.
 *
 * A sleeve (strategy) trades on the MCP servers listed in `brokerIds`.
 * Today exactly one broker is assigned per sleeve: the UI only lets the
 * user pick one, and order placement uses `brokerIds[0]` (kept equal to
 * `accountId`, the sleeve's primary brokerage account). The assignment
 * is a list on purpose so a future cross-account mode can assign one
 * strategy to several brokers without changing the data model: the UI
 * would allow picking several brokers, and the rebalance routing
 * (getSleevePlans in the store) would split the sleeve's allocation
 * across the assigned brokers' snapshots instead of planning it against
 * a single snapshot. The rebalance math itself (calculateSleevePlan /
 * calculateSleevePlans) stays broker-agnostic: it plans a sleeve against
 * one account snapshot, whichever broker that snapshot came from.
 */

/** All MCP servers (broker account ids) a sleeve is assigned to. Falls back to [accountId] for sleeves saved before brokerIds existed. */
export function getSleeveBrokerIds(sleeve: Sleeve): string[] {
  if (sleeve.brokerIds && sleeve.brokerIds.length > 0) return [...sleeve.brokerIds];
  return [sleeve.accountId];
}

/** The single broker a sleeve trades on today: the first entry of brokerIds. */
export function getSleeveBrokerId(sleeve: Sleeve): string {
  return getSleeveBrokerIds(sleeve)[0];
}

/**
 * Default broker for a new sleeve. The add-sleeve form only offers MCP
 * servers, so the default must always be one of them: the active broker when
 * it is an MCP server, otherwise the first registered MCP server. The active
 * broker id can point at a CSV-import account (a CSV import makes its account
 * active), which is not an MCP server and is not an option in the form --
 * using it as the default would display the first MCP server while actually
 * creating the sleeve on the CSV account. Falls back to the snapshot's
 * account only when no MCP server is registered at all, preserving the
 * pre-assignment behavior where a sleeve belongs to the snapshot's account.
 */
export function resolveDefaultSleeveBrokerId(
  activeBrokerId: string,
  mcpServerIds: string[],
  snapshotAccountId?: string,
): string {
  if (mcpServerIds.includes(activeBrokerId)) return activeBrokerId;
  if (mcpServerIds.length > 0) return mcpServerIds[0];
  return snapshotAccountId ?? '';
}

/** Message shown when a sleeve's assigned broker is not connected. */
export function getSleeveBrokerBlockedMessage(brokerName: string): string {
  return `Connect ${brokerName} to run this strategy`;
}

/**
 * Fill in brokerIds for a sleeve saved before per-strategy assignment
 * existed. Prefers the sleeve's own accountId (its broker at save time);
 * falls back to the given default broker (the active/connected MCP, or
 * the first registered one) when the sleeve has no accountId either.
 * Sleeves that already carry brokerIds are returned unchanged.
 */
export function migrateSleeveBrokerIds(sleeve: Sleeve, defaultBrokerId: string): Sleeve {
  if (sleeve.brokerIds && sleeve.brokerIds.length > 0) return sleeve;
  const brokerId = sleeve.accountId || defaultBrokerId;
  return { ...sleeve, brokerIds: brokerId ? [brokerId] : [] };
}

export function migrateSleevesBrokerIds(sleeves: Sleeve[], defaultBrokerId: string): Sleeve[] {
  return sleeves.map((sleeve) => migrateSleeveBrokerIds(sleeve, defaultBrokerId));
}

export function validateSleeves(sleeves: Sleeve[]): string[] {
  const errors: string[] = [];
  const total = sleeves.reduce((sum, s) => sum + s.allocationPercent, 0);
  if (total > 100.01) errors.push('Sleeve allocations add up to more than 100% of the account.');
  const seen = new Map<string, string>();
  for (const sleeve of sleeves) {
    if (sleeve.allocationPercent < 0 || sleeve.allocationPercent > 100) {
      errors.push('Sleeve ' + sleeve.name + ' has an allocation outside 0-100%.');
    }
    const weightTotal = sleeve.targetWeights.reduce((sum, w) => sum + w.weight, 0);
    if (Math.abs(weightTotal - 100) > 0.01) {
      errors.push('Sleeve ' + sleeve.name + ' weights add up to ' + weightTotal + '%, not 100%.');
    }
    for (const weight of sleeve.targetWeights) {
      const symbol = weight.symbol.toUpperCase();
      if (seen.has(symbol)) {
        errors.push('Symbol ' + symbol + ' is in more than one sleeve (' + seen.get(symbol) + ' and ' + sleeve.name + ').');
      } else {
        seen.set(symbol, sleeve.name);
      }
    }
  }
  return errors;
}

export function allocateSnapshotToSleeve(snapshot: AccountSnapshot, sleeve: Sleeve): AccountSnapshot {
  const symbols = new Set(sleeve.targetWeights.map((w) => w.symbol.toUpperCase()));
  const positions: PositionHolding[] = snapshot.positions.filter((p) => symbols.has(p.symbol.toUpperCase()));
  const invested = positions.reduce((sum, p) => sum + p.currentValue, 0);
  const allocatedCash = (snapshot.totalCash * sleeve.allocationPercent) / 100;
  const totalValue = invested + allocatedCash;
  return {
    ...snapshot,
    accountId: snapshot.accountId,
    positions,
    settledCash: allocatedCash,
    unsettledCash: 0,
    totalCash: allocatedCash,
    totalInvestedEquity: invested,
    totalAccountValue: totalValue,
  };
}

export function sleeveToRecipe(sleeve: Sleeve): Recipe {
  return {
    id: 'recipe-' + sleeve.id,
    name: sleeve.name,
    targetWeights: sleeve.targetWeights,
    driftBand: sleeve.driftBand ?? { thresholdPercent: 2 },
    cashBuffer: sleeve.cashBuffer ?? { reservePercent: 1, minFloorDollars: 50 },
    excludedHoldings: [],
    createdAt: sleeve.createdAt,
    updatedAt: sleeve.updatedAt,
  };
}

export interface SleevePlan {
  sleeve: Sleeve;
  plan: RebalancePlan;
  sleeveSnapshot: AccountSnapshot;
}

export function calculateSleevePlan(
  sleeve: Sleeve,
  snapshot: AccountSnapshot,
  options: RebalanceOptions = {},
): SleevePlan {
  const sleeveSnapshot = allocateSnapshotToSleeve(snapshot, sleeve);
  const plan = calculateRebalancePlan(sleeveToRecipe(sleeve), sleeveSnapshot, options.cashToDeploy == null ? options : { ...options, cashToDeploy: Math.round(((options.cashToDeploy * sleeve.allocationPercent) / 100) * 100) / 100 });
  return { sleeve, plan, sleeveSnapshot };
}

export function calculateSleevePlans(
  sleeves: Sleeve[],
  snapshot: AccountSnapshot,
  options: RebalanceOptions = {},
): SleevePlan[] {
  return sleeves.map((sleeve) => calculateSleevePlan(sleeve, snapshot, options));
}
