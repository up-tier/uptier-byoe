/**
 * Drift monitoring for rebalancing (src/core/rebalancing/drift.ts).
 *
 * A rebalance needs a reason. This module is that reason: it measures how far
 * each holding (and each sleeve) has moved from its target weight and decides
 * whether the move is big enough to be worth rebalancing at all.
 *
 * Units — percentage points, not percent:
 *   Drift is reported in *percentage points* (pp): current weight minus target
 *   weight, where both weights are percentages of the sleeve (or account) value.
 *   A holding targeted at 20% that now sits at 27% has drifted +7 pp. The
 *   relative change (+35%) is also reported, as `driftPercent`, but the
 *   threshold is always compared against pp. Why pp: a 5% relative move on a
 *   1% target is 0.05 pp of the portfolio — noise, not a rebalance. A 5 pp move
 *   is 5% of the portfolio either way, so one threshold means the same thing
 *   for a 2% holding and a 40% holding. This matches the existing planner
 *   convention: `AssetDrift.driftPercent` in rebalancer.ts is already a
 *   percentage-point difference (actualWeight - targetWeight).
 *
 * Thresholds — global default, per-sleeve override:
 *   The default threshold is 5 pp (`DEFAULT_DRIFT_THRESHOLD_PP`). A sleeve can
 *   override it with its own drift band (`Sleeve.driftBand.thresholdPercent`);
 *   a sleeve with no band uses the global default. The threshold is a strict
 *   breach: |drift| must be *greater than* the threshold. Exactly at the
 *   threshold is still "within threshold".
 *
 * This is a *different* threshold from the recipe drift band (default 2.0)
 *   that the planner and the background drift scheduler already use. That band
 *   is the trade-level dead band: it decides whether an individual trade is
 *   worth making once a rebalance is already running, and it drives the
 *   scheduler's toast notifications. The threshold here is the coarser gate
 *   in front of the whole rebalance: below it, BYOE does not propose trades
 *   at all ("Within threshold - no rebalance needed").
 *
 * Prices — snapshot only, never invented:
 *   Drift is computed from the holdings and prices BYOE already has: the
 *   account snapshot's positions and their last prices (the last prices the
 *   broker / CSV import supplied - the snapshot has no separate prices map).
 *   BYOE has no live-price API key, and none is added here. A holding the
 *   snapshot cannot value at all (shares held, no price, $0 value) is
 *   reported with drift unknown (`driftPp: null`, `hasPrice: false`) and is
 *   *not* counted as breaching; its value is not invented as $0. A holding
 *   with no shares is worth $0 whatever the price, so its drift is known
 *   without one. One exception: a target the account does not hold may
 *   carry a live price fetched from the broker's own quote tool (a real
 *   broker quote, never invented) so a buy can be proposed from cash. A
 *   target with no quote stays unpriced and is skipped, never priced by
 *   invention. Weights are computed
 *   from effective holdings (current + pending buys - pending sells), the
 *   same holdings the planner uses, so a pending order that already fixes
 *   the drift does not trigger another rebalance.
 *
 * This module is pure: it takes plans the planner already computed
 *   (`calculateSleevePlans` / `calculateRebalancePlan`) and the snapshot, and
 *   returns a serialisable `DriftCheckRecord` that the store persists.
 */
import type { AssetDrift, RebalancePlan } from '../types/rebalance.js';
import type { SleevePlan } from './sleeves.js';
import type { AccountSnapshot } from '../types/portfolio.js';
import type { Sleeve } from '../types/sleeve.js';
import type { Recipe } from '../types/recipe.js';

/** Global default drift threshold, in percentage points. */
export const DEFAULT_DRIFT_THRESHOLD_PP = 5;

/** Largest threshold a user can set, in percentage points. */
export const MAX_DRIFT_THRESHOLD_PP = 100;

type DriftPriceSource = 'snapshot' | 'none';

export interface HoldingDrift {
  symbol: string;
  /** Target weight, % of the sleeve (or account) value. */
  targetWeightPercent: number;
  /** Current (effective) weight, % of the sleeve value. Null when no price. */
  currentWeightPercent: number | null;
  /** Current weight minus target weight, in percentage points. Null when no price. */
  driftPp: number | null;
  /** Relative drift: driftPp / targetWeight * 100. Null when no price or target is 0. */
  driftPercent: number | null;
  /** Current (effective) value in dollars. Null when no price. */
  currentValue: number | null;
  /** Target value in dollars. Null when no price. */
  targetValue: number | null;
  /** Effective share count. Null when no price. */
  shares: number | null;
  /** Snapshot price used. Null when no price was available. */
  price: number | null;
  priceSource: DriftPriceSource;
  hasPrice: boolean;
  isExcluded: boolean;
  /** True when the holding has a price and |driftPp| is strictly over the threshold. */
  isOverThreshold: boolean;
}

export interface SleeveDrift {
  sleeveId: string;
  sleeveName: string;
  brokerId: string;
  brokerName: string;
  /** Threshold applied to this sleeve, in percentage points. */
  thresholdPp: number;
  /** Where the threshold came from: the sleeve's own band, or the global default. */
  thresholdSource: 'sleeve' | 'global-default';
  /** Sleeve allocation value in dollars (from the sleeve plan). */
  totalValue: number;
  holdings: HoldingDrift[];
  /** Largest |driftPp| among priced, non-excluded holdings. 0 when there are none. */
  maxAbsDriftPp: number;
  breachedSymbols: string[];
  holdingsWithoutPrice: string[];
  isOverThreshold: boolean;
  /** True when the sleeve holds no positions at all. */
  isEmptyPortfolio: boolean;
  status: 'ready' | 'blocked';
  blockedReason?: string;
}

export interface RecipeDrift {
  thresholdPp: number;
  totalValue: number;
  holdings: HoldingDrift[];
  maxAbsDriftPp: number;
  breachedSymbols: string[];
  holdingsWithoutPrice: string[];
  isOverThreshold: boolean;
  /** True when the portfolio holds no positions at all (cash only, if any). */
  isEmptyPortfolio: boolean;
}

export interface DriftCheckRecord {
  /** When the check ran (ISO timestamp). */
  checkedAt: string;
  /** Snapshot date the check is as of (YYYY-MM-DD), or the check date when no snapshot exists. */
  asOfDate: string;
  /** Global default threshold (pp) in force for this check. */
  globalThresholdPp: number;
  sleeves: SleeveDrift[];
  /** Drift of the active recipe as a whole, when a recipe plan exists. Null otherwise. */
  recipe: RecipeDrift | null;
  overallIsOverThreshold: boolean;
  /** Every symbol, across sleeves and recipe, that had no usable price. */
  holdingsWithoutPrice: string[];
  /** Prices the check used, by symbol. Source is always 'snapshot': BYOE has no live feed. */
  pricesUsed: Record<string, { price: number; source: 'snapshot' }>;
}

export function isValidDriftThresholdPp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_DRIFT_THRESHOLD_PP
  );
}

/**
 * Resolve the threshold for one sleeve: its own drift band when set and valid,
 * otherwise the global default. The recipe band is deliberately *not* consulted
 * here: it is the planner's trade-level dead band, not the rebalance gate.
 */
export function resolveDriftThresholdPp(
  sleeve: Sleeve | undefined,
  globalThresholdPp: number = DEFAULT_DRIFT_THRESHOLD_PP,
): { thresholdPp: number; source: 'sleeve' | 'global-default' } {
  const own = sleeve?.driftBand?.thresholdPercent;
  if (isValidDriftThresholdPp(own)) {
    return { thresholdPp: own, source: 'sleeve' };
  }
  const fallback = isValidDriftThresholdPp(globalThresholdPp)
    ? globalThresholdPp
    : DEFAULT_DRIFT_THRESHOLD_PP;
  return { thresholdPp: fallback, source: 'global-default' };
}

/** Strict breach: drift must be *greater than* the threshold, not equal to it. */
export function isDriftOverThreshold(
  driftPp: number | null,
  thresholdPp: number,
): boolean {
  if (driftPp === null) return false;
  return Math.abs(driftPp) > thresholdPp;
}


function holdingDriftFromAssetDrift(drift: AssetDrift, thresholdPp: number): HoldingDrift {
  const price = drift.lastPrice > 0 ? drift.lastPrice : null;
  const hasPrice = price !== null;
  // The planner values a holding from the snapshot: a position's currentValue
  // (or zero shares, worth $0). Drift is only unknown when the snapshot
  // cannot value the holding at all - shares held, but no price and a $0
  // current value. A zero-share holding is worth $0 whatever the price, so
  // its drift (-target weight) is known without a price.
  const canValue =
    hasPrice || drift.currentQuantity === 0 || drift.currentValue > 0;
  if (!canValue) {
    return {
      symbol: drift.symbol,
      targetWeightPercent: drift.targetWeight,
      currentWeightPercent: null,
      driftPp: null,
      driftPercent: null,
      currentValue: null,
      targetValue: drift.targetValue,
      shares: drift.currentQuantity,
      price: null,
      priceSource: 'none',
      hasPrice: false,
      isExcluded: drift.isExcluded,
      isOverThreshold: false,
    };
  }
  const driftPp = drift.driftPercent;
  return {
    symbol: drift.symbol,
    targetWeightPercent: drift.targetWeight,
    currentWeightPercent: drift.actualWeight,
    driftPp,
    driftPercent:
      drift.targetWeight > 0
        ? Math.round((driftPp / drift.targetWeight) * 100 * 100) / 100
        : null,
    currentValue: drift.currentValue,
    targetValue: drift.targetValue,
    shares: drift.currentQuantity,
    price,
    priceSource: hasPrice ? 'snapshot' : 'none',
    hasPrice,
    isExcluded: drift.isExcluded,
    isOverThreshold: !drift.isExcluded && isDriftOverThreshold(driftPp, thresholdPp),
  };
}

function unknownPriceHolding(
  symbol: string,
  targetWeightPercent: number,
): HoldingDrift {
  return {
    symbol,
    targetWeightPercent,
    currentWeightPercent: null,
    driftPp: null,
    driftPercent: null,
    currentValue: null,
    targetValue: null,
    shares: null,
    price: null,
    priceSource: 'none',
    hasPrice: false,
    isExcluded: false,
    isOverThreshold: false,
  };
}

function summariseHoldings(
  holdings: HoldingDrift[],
  isEmptyPortfolio = false,
): {
  maxAbsDriftPp: number;
  breachedSymbols: string[];
  holdingsWithoutPrice: string[];
  isOverThreshold: boolean;
  isEmptyPortfolio: boolean;
} {
  const counted = holdings.filter((h) => !h.isExcluded && h.driftPp !== null);
  const maxAbsDriftPp = counted.reduce(
    (max, h) => Math.max(max, Math.abs(h.driftPp as number)),
    0,
  );
  const breachedSymbols = holdings
    .filter((h) => h.isOverThreshold)
    .map((h) => h.symbol);
  return {
    maxAbsDriftPp,
    breachedSymbols,
    // Drift unknown because the snapshot cannot value the holding (no price).
    holdingsWithoutPrice: holdings
      .filter((h) => h.driftPp === null)
      .map((h) => h.symbol),
    // An account with no holdings at all is not 'over threshold': there is
    // nothing to drift from. The empty state is reported separately so
    // the UI can offer the initial buy plan instead of a drift breach.
    isOverThreshold: isEmptyPortfolio ? false : breachedSymbols.length > 0,
    isEmptyPortfolio,
  };
}

export function computeSleeveDrift(input: {
  sleevePlan: SleevePlan;
  brokerId?: string;
  brokerName?: string;
  globalThresholdPp?: number;
}): SleeveDrift {
  const { sleevePlan } = input;
  const sleeve = sleevePlan.sleeve;
  const { thresholdPp, source } = resolveDriftThresholdPp(
    sleeve,
    input.globalThresholdPp ?? DEFAULT_DRIFT_THRESHOLD_PP,
  );
  const holdings: HoldingDrift[] = sleevePlan.plan.drifts.map((drift) =>
    holdingDriftFromAssetDrift(drift, thresholdPp),
  );
  const reported = new Set(holdings.map((h) => h.symbol.toUpperCase()));
  for (const target of sleeve.targetWeights ?? []) {
    if (!reported.has(target.symbol.toUpperCase())) {
      holdings.push(unknownPriceHolding(target.symbol.toUpperCase(), target.weight));
    }
  }
  const isEmptyPortfolio =
    sleevePlan.plan.drifts.length > 0 &&
    sleevePlan.plan.drifts.every((drift) => drift.currentQuantity === 0);
  const summary = summariseHoldings(holdings, isEmptyPortfolio);
  return {
    sleeveId: sleeve.id,
    sleeveName: sleeve.name,
    brokerId: input.brokerId ?? '',
    brokerName: input.brokerName ?? '',
    thresholdPp,
    thresholdSource: source,
    totalValue: sleevePlan.sleeveSnapshot.totalAccountValue,
    holdings,
    ...summary,
    status: 'ready',
  };
}

export function computeRecipeDrift(input: {
  recipePlan: RebalancePlan;
  recipe: Recipe | null;
  globalThresholdPp?: number;
}): RecipeDrift {
  const thresholdPp = isValidDriftThresholdPp(input.globalThresholdPp)
    ? (input.globalThresholdPp as number)
    : DEFAULT_DRIFT_THRESHOLD_PP;
  const holdings = input.recipePlan.drifts.map((drift) =>
    holdingDriftFromAssetDrift(drift, thresholdPp),
  );
  const reported = new Set(holdings.map((h) => h.symbol.toUpperCase()));
  for (const target of input.recipe?.targetWeights ?? []) {
    if (!reported.has(target.symbol.toUpperCase())) {
      holdings.push(unknownPriceHolding(target.symbol.toUpperCase(), target.weight));
    }
  }
  return {
    thresholdPp,
    totalValue: input.recipePlan.totalAccountValue,
    holdings,
    ...summariseHoldings(
      holdings,
      input.recipePlan.drifts.length > 0 &&
        input.recipePlan.drifts.every((drift) => drift.currentQuantity === 0),
    ),
  };
}

export interface ComputeDriftReportInput {
  /**
   * Ready sleeve plans with the broker each sleeve is assigned to, as
   * returned by getSleevePlans (each plan carries its sleeve and its
   * allocated snapshot).
   */
  sleevePlans: { plan: SleevePlan; brokerId: string; brokerName: string }[];
  /** Blocked sleeves (no broker / no snapshot) — reported, not treated as drifting. */
  blockedSleeves?: { sleeveId: string; sleeveName: string; reason: string }[];
  sleeves: Sleeve[];
  recipePlan: RebalancePlan | null;
  /** The active recipe, for target weights the plan itself does not carry. */
  recipe: Recipe | null;
  snapshot: AccountSnapshot | null;
  globalThresholdPp?: number;
  /** Override for tests; defaults to now. */
  checkedAt?: string;
}

/**
 * One drift check across every sleeve (plus the active recipe as a whole).
 * The record is serialisable and is what the store persists as the last
 * drift check, with the as-of date and the prices used.
 */
export function computeDriftReport(input: ComputeDriftReportInput): DriftCheckRecord {
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const globalThresholdPp = isValidDriftThresholdPp(input.globalThresholdPp)
    ? (input.globalThresholdPp as number)
    : DEFAULT_DRIFT_THRESHOLD_PP;
  const sleeves: SleeveDrift[] = input.sleevePlans.map(
    ({ plan, brokerId, brokerName }) =>
      computeSleeveDrift({
        sleevePlan: plan,
        brokerId,
        brokerName,
        globalThresholdPp,
      }),
  );
  for (const blocked of input.blockedSleeves ?? []) {
    const sleeve = input.sleeves.find((s) => s.id === blocked.sleeveId);
    const { thresholdPp, source } = resolveDriftThresholdPp(sleeve, globalThresholdPp);
    sleeves.push({
      sleeveId: blocked.sleeveId,
      sleeveName: blocked.sleeveName,
      brokerId: '',
      brokerName: '',
      thresholdPp,
      thresholdSource: source,
      totalValue: 0,
      holdings: [],
      maxAbsDriftPp: 0,
      breachedSymbols: [],
      holdingsWithoutPrice: [],
      isOverThreshold: false,
      // A blocked sleeve was never evaluated, so its holdings are
      // unknown — not empty. It must not read as an empty portfolio.
      isEmptyPortfolio: false,
      status: 'blocked',
      blockedReason: blocked.reason,
    });
  }
  const recipe = input.recipePlan
    ? computeRecipeDrift({
        recipePlan: input.recipePlan,
        recipe: input.recipe ?? null,
        globalThresholdPp,
      })
    : null;
  const holdingsWithoutPrice = Array.from(
    new Set([
      ...sleeves.flatMap((s) => s.holdingsWithoutPrice),
      ...(recipe?.holdingsWithoutPrice ?? []),
    ]),
  );
  // Prices used: every priced position in the snapshot. AccountSnapshot has
  // no separate prices map - positions' last prices are the only prices.
  const pricesUsed: DriftCheckRecord['pricesUsed'] = {};
  if (input.snapshot) {
    for (const position of input.snapshot.positions ?? []) {
      if (position.lastPrice > 0) {
        pricesUsed[position.symbol.toUpperCase()] = {
          price: position.lastPrice,
          source: 'snapshot',
        };
      }
    }
  }
  return {
    checkedAt,
    asOfDate: input.snapshot?.lastUpdated?.slice(0, 10) || checkedAt.slice(0, 10),
    globalThresholdPp,
    sleeves,
    recipe,
    overallIsOverThreshold:
      sleeves.some((s) => s.isOverThreshold) || recipe?.isOverThreshold === true,
    holdingsWithoutPrice,
    pricesUsed,
  };
}

/**
 * The gate the Rebalance tab applies: a rebalance is only proposed when the
 * drift check found a breach. With no check yet (null), do not block — the
 * tab behaves as it did before drift monitoring existed. An account with no
 * holdings at all is also proposable: the initial buy plan from cash is the
 * action, not a drift breach.
 */
export function shouldProposeRebalance(
  report: DriftCheckRecord | null,
): boolean {
  if (!report) return true;
  if (report.recipe?.isEmptyPortfolio) return true;
  if (report.sleeves.some((s) => s.isEmptyPortfolio)) return true;
  return report.overallIsOverThreshold;
}
