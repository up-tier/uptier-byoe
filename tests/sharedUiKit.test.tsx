import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { datedFilename, formatDate, formatMoney, formatPercent } from '../src/ui/components/format.js';
import { normalizeTicker, validateAllocationTotal, validatePositiveNumber, validateTicker } from '../src/ui/components/validation.js';
import { AllocationBar } from '../src/ui/components/AllocationBar.js';
import { ConfirmDialog } from '../src/ui/components/ConfirmDialog.js';
import { SliderField } from '../src/ui/components/SliderField.js';
import { EmptyState, Glossary } from '../src/ui/components/primitives.js';

describe('shared format utils (item 16)', () => {
  it('formats money and dates consistently', () => {
    expect(formatMoney(1234.5)).toBe('$1,234.50');
    expect(formatMoney(0)).toBe('$0.00');
    expect(formatPercent(12.3456)).toBe('12.35%');
    expect(formatDate('2026-11-27')).toContain('2026');
  });
  it('builds human-readable dated filenames', () => {
    expect(datedFilename('rebalance-plan', 'csv', new Date(2026, 10, 27))).toBe('rebalance-plan-2026-11-27.csv');
  });
});
describe('shared validation (items 2, 6, 12)', () => {
  it('uppercases and validates tickers, and flags duplicates', () => {
    expect(normalizeTicker(' voo ')).toBe('VOO');
    expect(validateTicker('')).toBeTruthy();
    expect(validateTicker('123456')).toBeTruthy();
    expect(validateTicker('VOO')).toBeNull();
    expect(validateTicker('voo', ['VOO'])).toContain('already');
  });
  it('rejects bad numbers instead of silently substituting', () => {
    expect(validatePositiveNumber('', 'Capital').error).toContain('required');
    expect(validatePositiveNumber('abc', 'Capital').error).toContain('number');
    expect(validatePositiveNumber('-5', 'Capital', { min: 0 }).error).toContain('at least');
    expect(validatePositiveNumber('5000', 'Capital').value).toBe(5000);
  });
  it('flags allocations over 100%', () => {
    expect(validateAllocationTotal([60, 50])).toContain('over 100%');
    expect(validateAllocationTotal([60, 40])).toBeNull();
  });
});
describe('shared components (items 1, 3, 8, 18, 20)', () => {
  it('AllocationBar renders a true 0-100% width with a target marker', () => {
    const html = renderToStaticMarkup(<AllocationBar value={25} target={50} />);
    expect(html).toContain('width:25%');
    expect(html).toContain('left:50%');
    expect(html).toContain('Allocation 25.0 percent');
  });
  it('ConfirmDialog renders an alertdialog with confirm/cancel when open, nothing when closed', () => {
    const open = renderToStaticMarkup(<ConfirmDialog open title="Delete?" onConfirm={vi.fn()} onCancel={vi.fn()} confirmLabel="Delete" />);
    expect(open).toContain('alertdialog');
    expect(open).toContain('Delete');
    expect(renderToStaticMarkup(<ConfirmDialog open={false} title="Delete?" onConfirm={vi.fn()} onCancel={vi.fn()} />)).toBe('');
  });
  it('SliderField renders a slider and a synced number input with aria-invalid on error', () => {
    const html = renderToStaticMarkup(<SliderField label="Drift threshold" value={2} min={0} max={10} step={0.5} onChange={() => {}} error="Too high" />);
    expect(html).toContain('type="range"');
    expect(html).toContain('type="number"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('Too high');
  });
  it('EmptyState shows a next-step action and Glossary explains jargon', () => {
    const html = renderToStaticMarkup(<EmptyState title="No snapshot" body="Run a rebalance first." actionLabel="Go to Rebalance" onAction={() => {}} />);
    expect(html).toContain('Go to Rebalance');
    const g = renderToStaticMarkup(<Glossary term="drift" />);
    expect(g).toContain('Drift is how far');
  });
});
