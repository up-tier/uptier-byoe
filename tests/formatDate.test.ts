import { describe, expect, it } from 'vitest';
import { formatDate } from '../src/ui/components/format.js';

// A date-only string names a calendar day, not a moment: it must render as
// written in any timezone (it previously rendered a day early west of UTC,
// because new Date('2027-01-07') parses as UTC midnight).
describe('formatDate', () => {
  it("renders a date-only string as the day written, regardless of timezone", () => {
    expect(formatDate('2027-01-07')).toBe('Jan 7, 2027');
    expect(formatDate('2026-12-31')).toBe('Dec 31, 2026');
  });

  it('still formats full timestamps in local time', () => {
    expect(formatDate('2026-12-07T12:00:00.000Z')).toContain('2026');
  });

  it('passes an unparseable value through', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date');
  });
});
