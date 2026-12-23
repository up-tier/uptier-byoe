import { beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BacktestView } from '../src/ui/views/BacktestView.js';
import { DateRangeSlider } from '../src/ui/components/DateRangeSlider.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import {
  backtestSliderBounds,
  clampDateRange,
  dateToDayIndex,
  dayIndexToDate,
  defaultBacktestRange,
  formatDateRangeLabel,
  formatMonthYear,
  sliderDayCount,
  type DateRange,
} from '../src/core/backtest/dateRangeSlider.js';
import { runBacktest } from '../src/core/backtest/backtester.js';
import { samplePriceProvider } from '../src/core/backtest/samplePrices.js';
import type { Recipe } from '../src/core/types/recipe.js';

/** Fixed "today" so the slider bounds never depend on the real clock. */
const NOW = new Date('2026-11-27T18:00:00Z');
const BOUNDS: DateRange = { start: '2016-11-27', end: '2026-11-27' };

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ],
  driftBand: { thresholdPercent: 2 },
  cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00Z',
  updatedAt: '2026-11-26T00:00:00Z',
};

describe('backtest date-range slider bounds', () => {
  it('spans 10 years ending today', () => {
    expect(backtestSliderBounds(NOW)).toEqual(BOUNDS);
    expect(sliderDayCount(BOUNDS)).toBe(3652);
  });

  it('defaults to the last 5 years', () => {
    expect(defaultBacktestRange(NOW)).toEqual({ start: '2021-11-27', end: '2026-11-27' });
  });

  it('converts dates to day offsets and back', () => {
    expect(dateToDayIndex('2016-11-27', BOUNDS.start)).toBe(0);
    expect(dateToDayIndex('2021-11-27', BOUNDS.start)).toBe(1826);
    expect(dateToDayIndex('2026-11-27', BOUNDS.start)).toBe(3652);
    expect(dayIndexToDate(0, BOUNDS.start)).toBe('2016-11-27');
    expect(dayIndexToDate(1826, BOUNDS.start)).toBe('2021-11-27');
    expect(dayIndexToDate(3652, BOUNDS.start)).toBe('2026-11-27');
    expect(dayIndexToDate(dateToDayIndex('2024-06-15', BOUNDS.start), BOUNDS.start)).toBe('2024-06-15');
  });

  it('labels the range in plain text', () => {
    expect(formatMonthYear('2021-01-15')).toBe('Jan 2021');
    expect(formatMonthYear('2026-11-27')).toBe('Nov 2026');
    expect(formatDateRangeLabel('2021-11-27', '2026-11-27')).toBe('Nov 2021 \u2013 Nov 2026');
  });
});

describe('clampDateRange', () => {
  it('leaves a range inside the window unchanged', () => {
    expect(clampDateRange('2021-01-01', '2024-12-31', BOUNDS)).toEqual({ start: '2021-01-01', end: '2024-12-31' });
  });

  it('clamps both ends into the window', () => {
    expect(clampDateRange('2010-05-01', '2030-01-01', BOUNDS)).toEqual(BOUNDS);
  });

  it('keeps the start before the end when the ends cross', () => {
    expect(clampDateRange('2024-06-01', '2024-03-01', BOUNDS)).toEqual({ start: '2024-06-01', end: '2024-06-02' });
    expect(clampDateRange('2024-06-01', '2024-06-01', BOUNDS)).toEqual({ start: '2024-06-01', end: '2024-06-02' });
  });

  it('pulls the start back when the end cannot move forward', () => {
    expect(clampDateRange('2026-11-27', '2026-11-27', BOUNDS)).toEqual({ start: '2026-11-26', end: '2026-11-27' });
  });

  it('falls back to the bounds for empty or invalid ends', () => {
    expect(clampDateRange('', '2024-05-01', BOUNDS)).toEqual({ start: '2016-11-27', end: '2024-05-01' });
    expect(clampDateRange('2024-01-01', '', BOUNDS)).toEqual({ start: '2024-01-01', end: '2026-11-27' });
    expect(clampDateRange('not-a-date', '2024-05-01', BOUNDS)).toEqual({ start: '2016-11-27', end: '2024-05-01' });
  });
});

describe('DateRangeSlider', () => {
  it('renders both handles on the shared window with the selected range labelled', () => {
    const html = renderToStaticMarkup(
      <DateRangeSlider bounds={BOUNDS} start="2021-11-27" end="2026-11-27" onChange={() => undefined} />,
    );
    expect(html).toContain('Nov 2021 \u2013 Nov 2026');
    expect(html).toContain('Backtest start date');
    expect(html).toContain('Backtest end date');
    expect(html).toContain('Nov 2016');
    expect(html).toContain('Nov 2026');
    expect(html).toContain('aria-valuetext="Nov 2021"');
    expect(html).toContain('aria-valuetext="Nov 2026"');
    // Both handles share the 10-year window (0..3652 days from the start).
    expect(html).toContain('min="0"');
    expect(html).toContain('max="3652"');
    expect(html).toContain('value="1826"');
    expect(html).toContain('value="3652"');
  });
});

describe('BacktestView date-range slider', () => {
  beforeEach(() => {
    useByoeStore.setState({
      recipes: [sampleRecipe],
      activeRecipeId: 'rec-1',
      snapshots: {},
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
    });
  });

  it('shows the slider and the date inputs in sync on the default range', () => {
    const html = renderToStaticMarkup(<BacktestView />);
    const defaults = defaultBacktestRange();
    const bounds = backtestSliderBounds();
    expect(html).toContain('Date range');
    expect(html).toContain(formatDateRangeLabel(defaults.start, defaults.end));
    expect(html).toContain('Backtest start date');
    expect(html).toContain('Backtest end date');
    // The date inputs show the same range the slider handles sit on.
    expect(html).toContain(`value="${defaults.start}"`);
    expect(html).toContain(`value="${defaults.end}"`);
    // The date inputs carry no min/max: a browser clamps a typed date to
    // min/max mid-typing, which would snap a half-typed year to the window
    // edge. The slider bounds the range instead, and typed dates are clamped
    // on blur and when the backtest runs.
    expect(html).not.toContain(`min="${bounds.start}"`);
    expect(html).not.toContain(`max="${bounds.end}"`);
  });
});

describe('backtest with a slider-chosen range', () => {
  it('runs the recipe against SPY and QQQ over the chosen range', async () => {
    const range = clampDateRange('2024-03-01', '2024-10-31', backtestSliderBounds(NOW));
    expect(range).toEqual({ start: '2024-03-01', end: '2024-10-31' });
    const result = await runBacktest(
      sampleRecipe,
      { start: range.start, end: range.end, initialCapital: 10000, rebalance: 'monthly' },
      samplePriceProvider(),
    );
    expect(result.start).toBe('2024-03-01');
    expect(result.end).toBe('2024-10-31');
    expect(result.series.map((s) => s.label)).toEqual(['Growth & Dividend', 'SPY', 'QQQ']);
    expect(result.dates.length).toBeGreaterThanOrEqual(2);
    for (const series of result.series) {
      expect(series.values.length).toBe(result.dates.length);
      expect(Number.isFinite(series.finalValue)).toBe(true);
    }
  });
});
