import type { CsvFormatSpec } from '../../core/csvImport.js';

interface CsvExpectedColumnsProps {
  /** The format spec: required and optional columns with their accepted names. */
  spec: CsvFormatSpec;
  /** Example header line, exactly as the parser accepts it. */
  example: string;
  note?: string;
}

/** Compact "Expected columns" box shown next to a CSV file picker or paste box. */
export function CsvExpectedColumns({ spec, example, note }: CsvExpectedColumnsProps) {
  const required = spec.columns.filter((column) => column.required);
  const optional = spec.columns.filter((column) => !column.required);
  return (
    <div className="mt-2 rounded-lg border border-surface-border bg-surface-elevated p-3 text-xs text-text-muted">
      <p className="font-semibold text-text-secondary">Expected columns</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {required.map((column) => (
          <li key={column.name}>
            <strong>{column.name}</strong> — required
            {column.aliases.length > 1 && (
              <> (also accepted: {column.aliases.filter((alias) => alias !== column.name).join(', ')})</>
            )}
          </li>
        ))}
        {optional.map((column) => (
          <li key={column.name}>
            <strong>{column.name}</strong> — optional
            {column.aliases.length > 1 && (
              <> (also accepted: {column.aliases.filter((alias) => alias !== column.name).join(', ')})</>
            )}
          </li>
        ))}
      </ul>
      {spec.atLeastOneOf && (
        <p className="mt-1">
          At least one of: {spec.atLeastOneOf.map((group) => group.join(' or ')).join(', ')}.
        </p>
      )}
      <p className="mt-1">
        Example header: <code className="rounded bg-surface-hover px-1 py-0.5">{example}</code>
      </p>
      {note && <p className="mt-1">{note}</p>}
      <p className="mt-1">Column order does not matter. Extra columns are ignored. Headers are not case-sensitive.</p>
    </div>
  );
}
