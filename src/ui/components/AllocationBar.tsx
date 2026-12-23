// True 0-100% allocation bar with a target marker (item 8). No *2 / *5 scaling.
export function AllocationBar({ value, target, label }: { value: number; target?: number; label?: string }) {
  const pct = Math.min(100, Math.max(0, value));
  return (
    <div className="relative h-3 w-full overflow-visible rounded-full bg-surface-hover" role="img" aria-label={label ?? `Allocation ${pct.toFixed(1)} percent${target !== undefined ? `, target ${target}%` : ''}`}>
      <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
      {target !== undefined && <div className="absolute -top-1 h-5 w-0.5 bg-text-primary" style={{ left: `${Math.min(100, Math.max(0, target))}%` }} title={`Target ${target}%`} />}
    </div>
  );
}
