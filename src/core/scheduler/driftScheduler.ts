import { Recipe } from '../types/recipe.js';
import { AccountSnapshot } from '../types/portfolio.js';
import { calculateRebalancePlan } from '../rebalancing/rebalancer.js';
import type { Sleeve } from '../types/sleeve.js';
import { getSleeveBrokerIds } from '../rebalancing/sleeves.js';

export type SchedulerFrequency = 'daily' | 'weekly' | 'hourly';

export interface SchedulerConfig {
  enabled: boolean;
  frequency: SchedulerFrequency;
  marketDaysOnly: boolean; // US market days (Mon-Fri excl. market holidays), in America/New_York
  marketHoursOnly: boolean; // 9:30 AM - 4:00 PM America/New_York on market days
  lastRun?: string;
}

export interface DriftAlertEvent {
  recipeName: string;
  brokerName: string;
  maxDriftPercent: number;
  thresholdPercent: number;
  timestamp: string;
}

/**
 * US market calendar, evaluated in America/New_York — the market's own
 * timezone — never the user's local clock. (The previous gate read the
 * local time, opened at 9:00 instead of 9:30, and knew no holidays, so
 * a Pacific-Time user was scanned from 3.5 hours after the open until
 * 3 hours past the close, Thanksgiving included.)
 *
 * Holidays are computed from the NYSE calendar rules for the requested
 * year (fixed-date holidays with weekend observance, nth-weekday
 * holidays, and Good Friday from the Easter computus), so the function
 * stays correct for any year without a hand-maintained list going stale.
 * Early-close days (e.g. the day after Thanksgiving) are treated as
 * ordinary market days: the 9:30–16:00 window simply covers them.
 */
const MARKET_TIME_ZONE = 'America/New_York';

interface MarketClockParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  /** 0 = Sunday .. 6 = Saturday, in New York. */
  weekday: number;
  hour: number; // 0-23, in New York
  minute: number; // 0-59, in New York
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

const marketClockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The wall-clock date/time in America/New_York for an instant. */
function marketClockParts(now: Date): MarketClockParts {
  const parts: Record<string, string> = {};
  for (const part of marketClockFormat.formatToParts(now)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAY_INDEX[parts.weekday] ?? 0,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Day of month of the nth occurrence of a weekday (0=Sunday) in a month. */
function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): number {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - firstWeekday + 7) % 7) + (n - 1) * 7;
}

/** Day of month of the last occurrence of a weekday in a month. */
function lastWeekdayOfMonth(year: number, month: number, weekday: number): number {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastWeekday = new Date(Date.UTC(year, month - 1, lastDay)).getUTCDay();
  return lastDay - ((lastWeekday - weekday + 7) % 7);
}

/** Easter Sunday (Gregorian computus) as a UTC timestamp. */
function easterSundayUtc(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=March, 4=April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day);
}

const holidayCache = new Map<number, ReadonlySet<string>>();

/**
 * The US market holidays of a year as ISO dates (YYYY-MM-DD), including
 * the observed date when a fixed-date holiday falls on a weekend
 * (Friday before a Saturday holiday, Monday after a Sunday one).
 */
export function usMarketHolidays(year: number): ReadonlySet<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const holidays = new Set<string>();
  const addFixed = (month: number, day: number) => {
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (weekday === 6) {
      const observed = new Date(Date.UTC(year, month - 1, day - 1));
      holidays.add(isoDate(observed.getUTCFullYear(), observed.getUTCMonth() + 1, observed.getUTCDate()));
    } else if (weekday === 0) {
      const observed = new Date(Date.UTC(year, month - 1, day + 1));
      holidays.add(isoDate(observed.getUTCFullYear(), observed.getUTCMonth() + 1, observed.getUTCDate()));
    } else {
      holidays.add(isoDate(year, month, day));
    }
  };
  addFixed(1, 1); // New Year's Day
  holidays.add(isoDate(year, 1, nthWeekdayOfMonth(year, 1, 1, 3))); // Martin Luther King Jr. Day
  holidays.add(isoDate(year, 2, nthWeekdayOfMonth(year, 2, 1, 3))); // Washington's Birthday
  const goodFriday = new Date(easterSundayUtc(year) - 2 * 24 * 60 * 60 * 1000);
  holidays.add(isoDate(goodFriday.getUTCFullYear(), goodFriday.getUTCMonth() + 1, goodFriday.getUTCDate())); // Good Friday
  holidays.add(isoDate(year, 5, lastWeekdayOfMonth(year, 5, 1))); // Memorial Day
  addFixed(6, 19); // Juneteenth
  addFixed(7, 4); // Independence Day
  holidays.add(isoDate(year, 9, nthWeekdayOfMonth(year, 9, 1, 1))); // Labor Day
  holidays.add(isoDate(year, 11, nthWeekdayOfMonth(year, 11, 4, 4))); // Thanksgiving
  addFixed(12, 25); // Christmas Day
  holidayCache.set(year, holidays);
  return holidays;
}

/** True when the New York date is a weekday that is not a US market holiday. */
function isUsMarketDay(parts: MarketClockParts): boolean {
  if (parts.weekday === 0 || parts.weekday === 6) return false;
  return !usMarketHolidays(parts.year).has(isoDate(parts.year, parts.month, parts.day));
}

/** True when `now` falls inside regular US market hours: a market day, 9:30 AM–4:00 PM in New York. */
export function isUsMarketOpenAt(now: Date): boolean {
  const parts = marketClockParts(now);
  if (!isUsMarketDay(parts)) return false;
  const minutes = parts.hour * 60 + parts.minute;
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

/** Interval for each configured frequency, in milliseconds. */
export function intervalMsForFrequency(frequency: SchedulerFrequency): number {
  switch (frequency) {
    case 'hourly': return 60 * 60 * 1000;
    case 'weekly': return 7 * 24 * 60 * 60 * 1000;
    case 'daily':
    default: return 24 * 60 * 60 * 1000;
  }
}

/**
 * Perf #8: lightweight max-drift pre-check. This is O(positions + targetWeights)
 * arithmetic on the snapshot's current values - no tax lots, no wash-sale
 * evaluation, no order sizing or rounding, no plan object.
 *
 * It mirrors the planner's drift math in calculateRebalancePlan: weights are
 * current value / total account value, each recipe targetWeights entry counts
 * at its weight (or 0 when excluded via isExcluded or excludedHoldings),
 * positions the recipe does not hold count at target weight 0, cash-equivalent
 * positions are skipped, and each per-symbol drift is rounded to 2 decimals
 * exactly as the planner rounds it.
 *
 * It is an upper bound on the drift the full planner can report for the
 * same recipe/snapshot: it also counts excluded holdings, which the planner's
 * maxDriftPercent leaves out, so it can over-estimate drift but never
 * under-estimate it. The scheduler therefore uses it only as a gate:
 * when the light check is within threshold, no full plan is built and no
 * alert can be missed; when it may breach, the full plan is built and
 * decides the alert with the exact semantics.
 */
export function maxDriftPercentLight(recipe: Recipe, snapshot: AccountSnapshot): number {
  const total = snapshot.totalAccountValue;
  if (!total || total <= 0) return 0;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const excluded = new Set((recipe.excludedHoldings ?? []).map((s) => s.toUpperCase()));
  const bySymbol = new Map<string, number>();
  for (const position of snapshot.positions) {
    if (position.isCashEquivalent) continue;
    const value = position.currentValue || position.quantity * position.lastPrice;
    const symbol = position.symbol.toUpperCase();
    bySymbol.set(symbol, (bySymbol.get(symbol) ?? 0) + value);
  }
  let maxDrift = 0;
  for (const target of recipe.targetWeights) {
    const symbol = target.symbol.toUpperCase();
    const isExcluded = target.isExcluded || excluded.has(symbol);
    const targetWeight = isExcluded ? 0 : target.weight;
    const currentWeight = ((bySymbol.get(symbol) ?? 0) / total) * 100;
    maxDrift = Math.max(maxDrift, Math.abs(round2(currentWeight - targetWeight)));
  }
  for (const [symbol, value] of bySymbol) {
    if (!recipe.targetWeights.some((t) => t.symbol.toUpperCase() === symbol)) {
      maxDrift = Math.max(maxDrift, Math.abs(round2((value / total) * 100)));
    }
  }
  return round2(maxDrift);
}

export interface DriftCheckResult {
  recipeId: string;
  recipeName: string;
  brokerName: string;
  maxDriftPercent: number;
  isBalanced: boolean;
  thresholdPercent: number;
}

/**
 * Evaluates drift for a single recipe/snapshot pair. A cheap weight-only
 * check runs first; only when it may breach the threshold is a full
 * rebalance plan built, and only the full plan can raise an alert.
 * Returns null when the pair is within threshold.
 */
export function evaluatePortfolioDrift(
  recipe: Recipe,
  snapshot: AccountSnapshot,
  mode: 'tax-smart' | 'full' = 'tax-smart',
): DriftCheckResult | null {
  const threshold = recipe.driftBand?.thresholdPercent ?? 5;
  if (maxDriftPercentLight(recipe, snapshot) <= threshold) return null;
  const plan = calculateRebalancePlan(recipe, snapshot, {
    mode,
    priceLookup: Object.fromEntries(
      snapshot.positions.map((p) => [p.symbol.toUpperCase(), p.lastPrice]),
    ),
    overrideDriftThreshold: recipe.driftBand?.thresholdPercent,
  });
  if (plan.isBalanced) return null;
  return {
    recipeId: recipe.id,
    recipeName: recipe.name,
    brokerName: snapshot.brokerName,
    maxDriftPercent: plan.maxDriftPercent,
    isBalanced: plan.isBalanced,
    thresholdPercent: plan.driftThresholdPercent,
  };
}

export class DriftScheduler {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private config: SchedulerConfig;
  private alertCallbacks: Set<(event: DriftAlertEvent) => void> = new Set();

  constructor(config: SchedulerConfig) {
    this.config = config;
  }

  /**
   * Subscribes an alert listener. Returns an unsubscribe function; the
   * previously missing removal path meant callbacks could never be freed.
   */
  onAlert(callback: (event: DriftAlertEvent) => void): () => void {
    this.alertCallbacks.add(callback);
    return () => {
      this.alertCallbacks.delete(callback);
    };
  }

  /** Removes a previously registered alert listener. */
  off(callback: (event: DriftAlertEvent) => void): void {
    this.alertCallbacks.delete(callback);
  }

  getIntervalMs(): number {
    return intervalMsForFrequency(this.config.frequency);
  }

  /**
   * Runs one scan over recipe x snapshot pairs, using the cheap light
   * check first and building a full plan only for pairs that may breach
   * their threshold. Returns the alert events raised.
   *
   * Pairing: a recipe has no broker of its own — assignment lives on
   * sleeves (Sleeve.recipeId + the sleeve's broker ids). When `sleeves`
   * is supplied, a recipe is scanned ONLY against snapshots from the
   * brokers its sleeves are assigned to, and a recipe with no sleeve
   * assignment is not scanned at all (it trades nowhere, so drift alerts
   * for arbitrary pairings would be noise). When `sleeves` is omitted,
   * every recipe x snapshot pair is scanned (legacy behaviour for
   * callers that have no sleeve information).
   */
  triggerScan(
    recipes: Recipe[],
    snapshots: AccountSnapshot[],
    mode: 'tax-smart' | 'full' = 'tax-smart',
    sleeves?: Sleeve[],
  ): DriftAlertEvent[] {
    const alerts: DriftAlertEvent[] = [];
    const now = new Date();
    if (!this.config.enabled) return alerts;
    if (this.config.marketDaysOnly) {
      if (!isUsMarketDay(marketClockParts(now))) return alerts;
    }
    if (this.config.marketHoursOnly) {
      if (!isUsMarketOpenAt(now)) return alerts;
    }
    const assignedAccountIds = (recipe: Recipe): Set<string> | null => {
      if (!sleeves) return null; // No assignment information: scan all pairs.
      const ids = new Set<string>();
      for (const sleeve of sleeves) {
        if (sleeve.recipeId === recipe.id) {
          for (const brokerId of getSleeveBrokerIds(sleeve)) ids.add(brokerId);
        }
      }
      return ids;
    };
    for (const recipe of recipes) {
      const accountIds = assignedAccountIds(recipe);
      for (const snapshot of snapshots) {
        if (accountIds !== null && !accountIds.has(snapshot.accountId)) continue;
        const result = evaluatePortfolioDrift(recipe, snapshot, mode);
        if (result) {
          const event: DriftAlertEvent = {
            recipeName: result.recipeName,
            brokerName: result.brokerName,
            maxDriftPercent: result.maxDriftPercent,
            thresholdPercent: result.thresholdPercent,
            timestamp: now.toISOString(),
          };
          alerts.push(event);
          this.alertCallbacks.forEach((cb) => cb(event));
        }
      }
    }
    this.config.lastRun = now.toISOString();
    return alerts;
  }

  /**
   * Starts the scheduler. When intervalMs is omitted the interval is
   * derived from the configured frequency (hourly/daily/weekly) instead of
   * the old fixed 60-minute default. Runs one scan immediately, then on
   * the derived interval.
   */
  start(
    getRecipes: () => Recipe[],
    getSnapshots: () => AccountSnapshot[],
    intervalMs?: number,
    getSleeves?: () => Sleeve[],
  ): void {
    this.stop();
    if (!this.config.enabled) return;
    const interval = intervalMs ?? intervalMsForFrequency(this.config.frequency);
    const scan = () => this.triggerScan(getRecipes(), getSnapshots(), 'tax-smart', getSleeves?.());
    scan();
    this.intervalId = setInterval(scan, interval);
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  getConfig(): SchedulerConfig {
    return this.config;
  }
}
