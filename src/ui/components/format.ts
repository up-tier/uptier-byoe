// Shared money / date / percent formatting (item 16). One formatter everywhere.
export function formatMoney(value: number, opts: { decimals?: number } = {}): string {
  const decimals = opts.decimals ?? 2;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
}
export function formatMoney0(value: number): string { return formatMoney(value, { decimals: 0 }); }
export function formatPercent(value: number, decimals = 2): string { return `${value.toFixed(decimals)}%`; }
/** Share counts: whole shares print plain; fractional shares (the plan rounds
 * to 4 decimals) print with at most 4 decimals and no trailing zeros. */
export function formatShares(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}
/** One-line trade instruction for copying to the clipboard, e.g.
 * `BUY 12 shares of VTI @ $250.00 limit (~$3,000.00)`. The limit price is
 * the price the order will actually be placed at, so it belongs in the
 * instruction; when a trade has no limit price, the estimated price is
 * shown with ~ instead. */
export function formatTradeInstruction(trade: {
  side: string;
  shares: number;
  symbol: string;
  notionalValue: number;
  estimatedPrice: number;
  limitPrice?: number;
}): string {
  const price =
    trade.limitPrice !== undefined && trade.limitPrice > 0
      ? `$${trade.limitPrice.toFixed(2)} limit`
      : `~$${trade.estimatedPrice.toFixed(2)}`;
  return `${trade.side} ${formatShares(trade.shares)} shares of ${trade.symbol} @ ${price} (~$${trade.notionalValue.toFixed(2)})`;
}
export function formatDate(value: string | number | Date): string {
  // A date-only string ('2027-01-07') names a calendar day, not a moment:
  // new Date() parses it as UTC midnight, which renders as the previous day
  // in timezones west of UTC. Parse it as local noon so the day renders as
  // written in any timezone.
  if (typeof value === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
      if (!Number.isNaN(d.getTime())) {
        return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
      }
      return value;
    }
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
}
export function formatDateTime(value: string | number | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}
/** Human-readable, dated export filename, e.g. rebalance-plan-2026-11-27.csv (item 16). */
export function datedFilename(base: string, ext = 'csv', date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${base}-${y}-${m}-${d}.${ext}`;
}
export function downloadTextFile(filename: string, content: string, mime = 'text/csv'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
