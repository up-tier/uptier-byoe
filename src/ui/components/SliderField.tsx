import { useId } from 'react';

// Slider + editable number in sync (item 3), as DateRangeSlider + date inputs do.
export interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}
export function SliderField({ label, value, min, max, step = 0.1, unit = '%', hint, error, disabled, onChange }: SliderFieldProps) {
  const id = useId();
  const numId = `${id}-num`;
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  return (
    <div>
      <label htmlFor={numId} className="block text-sm font-medium text-text-secondary">{label}</label>
      <div className="mt-1 flex items-center gap-3">
        <input id={id} type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(clamp(Number(e.target.value)))} className="min-w-0 flex-1" />
        <span className="flex items-center gap-1">
          <input id={numId} type="number" aria-label={`${label} (number)`} aria-invalid={!!error} min={min} max={max} step={step} value={Number.isFinite(value) ? value : ''} disabled={disabled} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(clamp(v)); }} className={`w-20 rounded border px-2 py-1 text-sm ${error ? 'border-red-500 aria-invalid:border-red-500' : 'border-surface-border'} bg-surface-input text-text-primary`} />
          {unit && <span className="text-sm text-text-secondary">{unit}</span>}
        </span>
      </div>
      {error ? <p role="alert" className="mt-1 text-xs font-medium text-red-600">{error}</p> : hint ? <p className="mt-1 text-xs text-text-muted">{hint}</p> : null}
    </div>
  );
}
