// Shared inline-validation helpers (item 2). Never silently substitute a value:
// validators return an error string, callers show it per-field with aria-invalid.
export function normalizeTicker(raw: string): string { return raw.trim().toUpperCase().replace(/[^A-Z.-]/g, ''); }
export function validateTicker(raw: string, existing: string[] = []): string | null {
  const t = raw.trim().toUpperCase();
  if (!t) return 'Enter a ticker symbol.';
  if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(t)) return 'Use 1-5 letters, e.g. VOO or BRK.B.';
  if (existing.map((e) => e.toUpperCase()).includes(t)) return `${t} is already in this recipe.`;
  return null;
}
export function validatePositiveNumber(raw: string, label: string, opts: { min?: number; max?: number } = {}): { value?: number; error?: string } {
  if (raw.trim() === '') return { error: `${label} is required.` };
  const v = Number(raw);
  if (!Number.isFinite(v)) return { error: `${label} must be a number.` };
  if (opts.min !== undefined && v < opts.min) return { error: `${label} must be at least ${opts.min}.` };
  if (opts.max !== undefined && v > opts.max) return { error: `${label} must be at most ${opts.max}.` };
  return { value: v };
}
export function validateAllocationTotal(weights: number[]): string | null {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total > 100) return `Allocations add up to ${total.toFixed(1)}% — over 100%. Reduce a weight or normalize.`;
  return null;
}
