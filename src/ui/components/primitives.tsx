import type { ReactNode } from 'react';

// Small shared primitives: EmptyState (item 20), Glossary (item 18),
// FieldError + DisabledReason (items 2, 4).
export function EmptyState({ title, body, actionLabel, onAction }: { title: string; body?: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <div className="rounded-lg border border-dashed border-surface-border p-6 text-center">
      <p className="font-medium text-text-primary">{title}</p>
      {body && <p className="mt-1 text-sm text-text-muted">{body}</p>}
      {actionLabel && onAction && <button type="button" onClick={onAction} className="mt-3 rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-700">{actionLabel}</button>}
    </div>
  );
}
const GLOSSARY: Record<string, string> = {
  drift: 'Drift is how far a holding has moved from its target weight, in percentage points (pp).',
  pp: 'Percentage points (pp) measure the difference between two percentages.',
  'wash sale': 'A wash sale is selling a security at a loss and buying the same (or a substantially identical) one within 30 days — the loss may not be deductible.',
  CAGR: 'Compound annual growth rate — the average yearly growth rate over a period.',
  Sharpe: 'The Sharpe ratio measures return earned per unit of risk (volatility). Higher is better.',
  turnover: 'Turnover is how much of a portfolio is bought/sold in a year, as a share of its value.',
  RSU: 'Restricted stock units — company shares that vest (become yours) over time.',
  MCP: 'Model Context Protocol — the way this app talks to a broker server over stdio (a local process) or SSE (a web stream).',
  stdio: 'stdio runs a broker server as a local process on this computer.',
  SSE: 'SSE (server-sent events) connects to a broker server over a web address.',
};
export function Glossary({ term, children }: { term: string; children?: ReactNode }) {
  const def = GLOSSARY[term.toLowerCase()] ?? GLOSSARY[term];
  return <span className="border-b border-dotted border-surface-muted cursor-help" title={def ?? term} aria-label={def ? `${term}: ${def}` : term}>{children ?? term}</span>;
}
export function FieldError({ message, id }: { message?: string | null; id?: string }) {
  if (!message) return null;
  return <p id={id} role="alert" className="mt-1 text-xs font-medium text-red-600">{message}</p>;
}
export function DisabledReason({ reason }: { reason?: string | null }) {
  if (!reason) return null;
  return <p className="mt-1 text-xs text-text-muted">{reason}</p>;
}
