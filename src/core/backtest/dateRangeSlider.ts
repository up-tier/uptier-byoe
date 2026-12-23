/**
 * Date-range slider for the historical backtester (see BacktestView).
 *
 * The slider works in whole days: its bounds are a 10-year window ending
 * today - Yahoo Finance and the Stooq fallback return daily history for
 * at most the life of a ticker, so 10 years is a sensible maximum that
 * SPY, QQQ and most recipe tickers cover - and each handle is a day
 * offset from the window start. All date maths is UTC, so the slider,
 * the date inputs and the backtest engine (which compares YYYY-MM-DD
 * strings) always agree, whatever the local timezone.
 *
 * The slider only chooses the range; it never runs a backtest. The range
 * is applied when the user runs the backtest ("Run backtest").
 */

export interface DateRange {
  start: string;
  end: string;
}

/** How far back the slider reaches, in years. */
const BACKTEST_SLIDER_YEARS = 10;
/** The default backtest length, in years. */
const BACKTEST_DEFAULT_YEARS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toISODate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Parse a YYYY-MM-DD date as UTC midnight, or null when invalid. */
function parseISODate(value: string): Date | null {
  if (!DATE_PATTERN.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date;
}

function addYears(date: Date, years: number): Date {
  const next = new Date(date.getTime());
  next.setUTCFullYear(next.getUTCFullYear() + years);
  return next;
}

/** Today (UTC), as YYYY-MM-DD. */
function todayString(now: Date = new Date()): string {
  return toISODate(now);
}

/**
 * The slider bounds for `now` (default: today): the 10-year window
 * ending today. `end` is today; `start` is the same calendar day 10
 * years earlier.
 */
export function backtestSliderBounds(now: Date = new Date()): DateRange {
  const end = todayString(now);
  const startDate = parseISODate(end) ?? now;
  return { start: toISODate(addYears(startDate, -BACKTEST_SLIDER_YEARS)), end };
}

/** The default backtest range: the last 5 years, ending today. */
export function defaultBacktestRange(now: Date = new Date()): DateRange {
  const end = todayString(now);
  const startDate = parseISODate(end) ?? now;
  return { start: toISODate(addYears(startDate, -BACKTEST_DEFAULT_YEARS)), end };
}

/** Whole days from `min` to `date` (0 at the window start). */
export function dateToDayIndex(date: string, min: string): number {
  const target = parseISODate(date);
  const base = parseISODate(min);
  if (!target || !base) return 0;
  return Math.round((target.getTime() - base.getTime()) / DAY_MS);
}

/** The date `days` after `min`, as YYYY-MM-DD. */
export function dayIndexToDate(days: number, min: string): string {
  const base = parseISODate(min);
  if (!base) return min;
  return toISODate(new Date(base.getTime() + days * DAY_MS));
}

/** Number of days in the slider window (the maximum handle value). */
export function sliderDayCount(bounds: DateRange): number {
  return dateToDayIndex(bounds.end, bounds.start);
}

/**
 * Clamp a range into the slider bounds and keep it valid: both ends
 * inside [min, max] and start strictly before end. An unparseable or
 * empty end falls back to the bound it sits against (start to min, end
 * to max). When the ends would cross, the end moves one day after the
 * start when that fits in the window; otherwise the start moves one day
 * before the end.
 */
export function clampDateRange(start: string, end: string, bounds: DateRange): DateRange {
  const { start: min, end: max } = bounds;
  let nextStart = parseISODate(start) ? start : min;
  if (nextStart < min) nextStart = min;
  if (nextStart > max) nextStart = max;
  let nextEnd = parseISODate(end) ? end : max;
  if (nextEnd < min) nextEnd = min;
  if (nextEnd > max) nextEnd = max;
  if (nextStart >= nextEnd) {
    const startDate = parseISODate(nextStart);
    const endCandidate = startDate ? toISODate(new Date(startDate.getTime() + DAY_MS)) : null;
    if (endCandidate && endCandidate <= max) {
      nextEnd = endCandidate;
    } else {
      const endDate = parseISODate(nextEnd);
      nextStart = endDate ? toISODate(new Date(endDate.getTime() - DAY_MS)) : min;
    }
  }
  return { start: nextStart, end: nextEnd };
}

/** "Jan 2021" for a YYYY-MM-DD date; the raw value when unparseable. */
export function formatMonthYear(date: string): string {
  const parsed = parseISODate(date);
  if (!parsed) return date;
  return `${MONTH_NAMES[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
}

/** "Jan 2021 - Nov 2026" for a date range. */
export function formatDateRangeLabel(start: string, end: string): string {
  return `${formatMonthYear(start)} \u2013 ${formatMonthYear(end)}`;
}
