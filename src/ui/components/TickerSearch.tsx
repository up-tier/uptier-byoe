import { useId, useMemo, useState } from 'react';
import { normalizeTicker, validateTicker } from './validation';

// Ticker search / autocomplete with validation (item 6). Reuses the
// EtfRecipeCreator lookup pattern: uppercase auto-format, per-field error,
// duplicate detection against `existing`. Suggestions are a curated offline
// list; the actual holdings lookup still runs through lookupEtfHoldingsList.
const COMMON_TICKERS = ['VOO','QQQ','SPY','SCHD','VTI','VXUS','AAPL','MSFT','NVDA','AMZN','GOOGL','META','BRK.B','JPM','V','JNJ','UNH','XOM','HD','PG','MA','LLY','AVGO','COST','MRK','ABBV','PEP','ADBE','CRM','NFLX','AMD','TSLA','PLTR'];
export interface TickerSearchProps {
  label?: string;
  placeholder?: string;
  existing?: string[];
  onAdd: (ticker: string) => void;
  buttonLabel?: string;
}
export function TickerSearch({ label = 'Ticker', placeholder = 'e.g. VOO', existing = [], onAdd, buttonLabel = 'Add' }: TickerSearchProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const suggestions = useMemo(() => {
    const q = value.trim().toUpperCase();
    if (!q) return COMMON_TICKERS.slice(0, 8);
    return COMMON_TICKERS.filter((t) => t.startsWith(q)).slice(0, 8);
  }, [value]);
  const submit = () => {
    const err = validateTicker(value, existing);
    if (err) { setError(err); return; }
    onAdd(normalizeTicker(value));
    setValue(''); setError(null);
  };
  return (
    <div>
      <label htmlFor={listId} className="block text-sm font-medium text-text-secondary">{label}</label>
      <div className="mt-1 flex gap-2">
        <input id={listId} list={`${listId}-opts`} value={value} placeholder={placeholder} aria-invalid={!!error} aria-describedby={error ? `${listId}-err` : undefined}
          onChange={(e) => { setValue(e.target.value.toUpperCase()); if (error) setError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          className={`min-w-0 flex-1 rounded border px-2 py-1.5 text-sm uppercase ${error ? 'border-red-500' : 'border-surface-border'} bg-surface-input text-text-primary`} />
        <datalist id={`${listId}-opts`}>{suggestions.map((t) => <option key={t} value={t} />)}</datalist>
        <button type="button" onClick={submit} className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-emerald-700">{buttonLabel}</button>
      </div>
      {error ? <p id={`${listId}-err`} role="alert" className="mt-1 text-xs font-medium text-red-600">{error}</p> : <p className="mt-1 text-xs text-text-muted">Type a ticker — suggestions appear as you type. Enter adds it.</p>}
    </div>
  );
}
