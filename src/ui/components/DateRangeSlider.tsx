import { useId } from 'react';
import {
  dateToDayIndex,
  dayIndexToDate,
  formatDateRangeLabel,
  formatMonthYear,
  sliderDayCount,
  type DateRange,
} from '../../core/backtest/dateRangeSlider.js';

interface DateRangeSliderProps {
  /** Slider bounds (the available price-history window). */
  bounds: DateRange;
  /** Currently selected start date (YYYY-MM-DD). */
  start: string;
  /** Currently selected end date (YYYY-MM-DD). */
  end: string;
  /**
   * Called with the new range when a handle moves. The range is already
   * clamped: within bounds, with the start before the end.
   */
  onChange: (range: DateRange) => void;
  disabled?: boolean;
}

/**
 * Dual-handle date-range slider for the backtest date range.
 *
 * Two range inputs share one track: the start handle moves the start
 * date, the end handle moves the end date, and neither handle can cross
 * the other - a handle dragged past the other stops one day short of
 * it. The selected range is shown in plain text above the track, so
 * the range is readable without judging handle positions.
 *
 * The slider only chooses the range; it never runs a backtest. The
 * Backtest tab runs the backtest when "Run backtest" is pressed, using
 * the range shown here. The date inputs beside it stay in sync: they
 * show the same start and end dates, and typing a date there moves the
 * handles.
 */
export function DateRangeSlider({ bounds, start, end, onChange, disabled = false }: DateRangeSliderProps) {
  const startInputId = useId();
  const endInputId = useId();
  const totalDays = sliderDayCount(bounds);
  const startIndex = Math.min(Math.max(dateToDayIndex(start, bounds.start), 0), totalDays);
  const endIndex = Math.min(Math.max(dateToDayIndex(end, bounds.start), 0), totalDays);
  const startPct = totalDays > 0 ? (startIndex / totalDays) * 100 : 0;
  const endPct = totalDays > 0 ? (endIndex / totalDays) * 100 : 0;

  const handleStartInput = (value: number): void => {
    // Stop one day short of the end handle so the start stays before the end.
    const nextStart = dayIndexToDate(Math.min(value, Math.max(endIndex - 1, 0)), bounds.start);
    onChange({ start: nextStart, end });
  };

  const handleEndInput = (value: number): void => {
    // Stop one day after the start handle so the end stays after the start.
    const nextEnd = dayIndexToDate(Math.max(value, Math.min(startIndex + 1, totalDays)), bounds.start);
    onChange({ start, end: nextEnd });
  };

  return (
    <div className="date-range-slider">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-text-primary">Date range</span>
        <span className="text-sm font-medium text-text-primary" aria-live="polite">
          {formatDateRangeLabel(start, end)}
        </span>
      </div>
      <div className="relative mt-3 h-6">
        <div className="absolute top-1/2 h-1.5 w-full -translate-y-1/2 rounded-full bg-surface-border" aria-hidden="true" />
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-brand-500"
          style={{ left: `${startPct}%`, width: `${Math.max(endPct - startPct, 0)}%` }}
          aria-hidden="true"
        />
        <input
          id={startInputId}
          type="range"
          min={0}
          max={totalDays}
          step={1}
          value={startIndex}
          disabled={disabled}
          aria-label="Backtest start date"
          aria-valuetext={formatMonthYear(start)}
          onChange={(e) => handleStartInput(Number(e.target.value))}
        />
        <input
          id={endInputId}
          type="range"
          min={0}
          max={totalDays}
          step={1}
          value={endIndex}
          disabled={disabled}
          aria-label="Backtest end date"
          aria-valuetext={formatMonthYear(end)}
          onChange={(e) => handleEndInput(Number(e.target.value))}
        />
      </div>
      <div className="flex justify-between text-xs text-text-muted" aria-hidden="true">
        <span>{formatMonthYear(bounds.start)}</span>
        <span>{formatMonthYear(bounds.end)}</span>
      </div>
      <p className="mt-1 text-xs text-text-muted">
        Drag either handle to choose the range, then run the backtest. The range is not run automatically while
        dragging.
      </p>
    </div>
  );
}
