import { MAX_CSV_ISSUES_SHOWN, formatCsvRowIssue, type CsvImportResult } from '../../core/csvImport.js';

interface CsvImportReportProps {
  result: CsvImportResult<unknown> | null;
  /** The whole file fails when any row is bad (transactions), instead of importing the good rows. */
  failWholeFile?: boolean;
}

/** Import outcome box: pre-validation problems, counts, and the first 20 row errors / skipped rows. */
export function CsvImportReport({ result, failWholeFile = false }: CsvImportReportProps) {
  if (!result) return null;
  const hasPrevalidation = result.prevalidationIssues.length > 0;
  const shownErrors = result.errors.slice(0, MAX_CSV_ISSUES_SHOWN);
  const shownSkipped = result.skipped.slice(0, MAX_CSV_ISSUES_SHOWN);
  return (
    <div
      role="status"
      className="mt-2 rounded-lg border border-surface-border bg-surface-elevated p-3 text-xs text-text-muted"
    >
      {hasPrevalidation ? (
        <div>
          <p className="font-semibold text-rose-700 dark:text-rose-300">
            Check the file before importing — nothing was imported.
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {result.prevalidationIssues.map((issue, index) => (
              <li key={index}>{issue.message}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="font-semibold text-text-secondary">
          Imported {result.rowsImported} row{result.rowsImported === 1 ? '' : 's'}
          {result.rowsSkipped > 0 && `, skipped ${result.rowsSkipped} row${result.rowsSkipped === 1 ? '' : 's'}`}.
        </p>
      )}
      {result.errors.length > 0 && (
        <div className="mt-2">
          <p className="font-semibold text-rose-700 dark:text-rose-300">
            {failWholeFile
              ? `The file was not imported: ${result.errors.length} row${result.errors.length === 1 ? '' : 's'} had errors.`
              : `${result.errors.length} row${result.errors.length === 1 ? '' : 's'} could not be imported:`}
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {shownErrors.map((issue, index) => (
              <li key={index}>{formatCsvRowIssue(issue)}</li>
            ))}
          </ul>
          {result.errors.length > shownErrors.length && (
            <p className="mt-1">…and {result.errors.length - shownErrors.length} more errors.</p>
          )}
        </div>
      )}
      {result.skipped.length > 0 && (
        <div className="mt-2">
          <p className="font-semibold">Skipped rows:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {shownSkipped.map((issue, index) => (
              <li key={index}>{formatCsvRowIssue(issue)}</li>
            ))}
          </ul>
          {result.skipped.length > shownSkipped.length && (
            <p className="mt-1">…and {result.skipped.length - shownSkipped.length} more skipped rows.</p>
          )}
        </div>
      )}
    </div>
  );
}
