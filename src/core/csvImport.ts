/**
 * Shared CSV import helpers: expected-column specs, pre-validation and
 * structured per-row import results.
 *
 * The parsers themselves stay format-compatible (same headers, synonyms,
 * case-insensitivity and number handling). This module only describes
 * what they accept and reports problems, before and during an import.
 */
import { parseCsvLine, splitCsvRecords } from './recipe/etfMirror.js';

interface CsvColumnSpec {
  /** Canonical header name shown in the UI. */
  name: string;
  /** All header names the parser accepts for this column (lowercase, exact match). */
  aliases: string[];
  required: boolean;
}

export interface CsvFormatSpec {
  columns: CsvColumnSpec[];
  /** Groups of column names where at least one group must be present (for example quantity OR price). */
  atLeastOneOf?: string[][];
  /** Lines scanned for the header row. Defaults to 25. */
  scanLines?: number;
  /** Allow a JSON document instead of CSV (positions snapshots). */
  allowJson?: boolean;
  /** Match headers by substring (ETF issuer files use "Weight (%)" and similar). */
  matchSubstring?: boolean;
}

/** Transactions CSV: date, symbol, side, quantity, price are required; fees and id are optional. */
export const TRANSACTIONS_CSV_SPEC: CsvFormatSpec = {
  scanLines: 25,
  columns: [
    { name: 'date', aliases: ['date', 'trade_date', 'trade date', 'transaction_date', 'transaction date'], required: true },
    { name: 'symbol', aliases: ['symbol', 'ticker', 'security'], required: true },
    { name: 'side', aliases: ['side', 'action', 'type'], required: true },
    { name: 'quantity', aliases: ['quantity', 'qty', 'shares'], required: true },
    { name: 'price', aliases: ['price', 'execution_price', 'trade_price', 'trade price'], required: true },
    { name: 'fees', aliases: ['fees', 'fee', 'commission'], required: false },
    { name: 'id', aliases: ['id', 'transaction_id', 'trade_id', 'order_id'], required: false },
  ],
};

/** Positions snapshot CSV: a symbol column and a quantity or price column are required. */
export const POSITIONS_CSV_SPEC: CsvFormatSpec = {
  scanLines: 25,
  allowJson: true,
  columns: [
    { name: 'symbol', aliases: ['symbol', 'ticker', 'investment name'], required: true },
    { name: 'description', aliases: ['description', 'investment name', 'name'], required: false },
    { name: 'quantity', aliases: ['quantity', 'shares', 'qty'], required: false },
    { name: 'price', aliases: ['last price', 'share price', 'price', 'current price'], required: false },
    { name: 'value', aliases: ['current value', 'total value', 'market value', 'value'], required: false },
    { name: 'cost basis', aliases: ['cost basis', 'total cost', 'total cost basis', 'cost'], required: false },
    { name: 'cost per share', aliases: ['avg cost', 'average cost', 'cost per share', 'avg price', 'average price'], required: false },
  ],
  atLeastOneOf: [['quantity'], ['price']],
};

/** ETF issuer holdings CSV: a ticker/symbol column is required; weight and name are optional. */
export const ETF_HOLDINGS_CSV_SPEC: CsvFormatSpec = {
  scanLines: 15,
  matchSubstring: true,
  columns: [
    { name: 'ticker', aliases: ['ticker', 'symbol', 'holding ticker', 'identifier', 'security ticker'], required: true },
    { name: 'name', aliases: ['name', 'security name', 'description', 'holding name', 'company'], required: false },
    { name: 'weight', aliases: ['weight', 'weight (%)', 'weight(%)', '% of fund', '% of net assets', 'percentage', 'market value (%)', '% of portfolio'], required: false },
  ],
};

export interface CsvPrevalidationIssue {
  message: string;
  suggestion?: string;
}

export interface CsvPrevalidation {
  ok: boolean;
  issues: CsvPrevalidationIssue[];
  /** 1-based file line of the header row, or null when no header was found (or JSON was allowed). */
  headerLine: number | null;
  /** Lowercased, trimmed header cells of the header row. */
  headers: string[];
}

/** Edit distance between two strings (insertions, deletions, substitutions). */
function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let previous = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const current = [i];
    for (let j = 1; j <= n; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[n];
}

/** Closest known header name for a misspelled header, or null when nothing is close enough to suggest. */
export function suggestClosestHeader(header: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = levenshteinDistance(header, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  if (best === null || bestDistance > 2 || header.length < 4) return null;
  return best;
}

function normalizeHeaderCell(cell: string): string {
  return cell.trim().toLowerCase();
}

function cellMatches(cell: string, alias: string, matchSubstring: boolean): boolean {
  return cell === alias || (matchSubstring && cell.includes(alias));
}

function columnPresent(headers: string[], column: CsvColumnSpec, matchSubstring: boolean): boolean {
  return headers.some((header) => column.aliases.some((alias) => cellMatches(header, alias, matchSubstring)));
}

function allAliases(spec: CsvFormatSpec): string[] {
  return spec.columns.flatMap((column) => column.aliases);
}

/**
 * Check a CSV file or paste before anything is imported. Reports ALL
 * problems found: an empty file, non-CSV content, a wrong delimiter,
 * no header row, missing required columns and misspelled headers.
 * Nothing is imported when any issue is reported.
 */
export function validateCsvText(text: string, spec: CsvFormatSpec): CsvPrevalidation {
  const issues: CsvPrevalidationIssue[] = [];
  const scanLines = spec.scanLines ?? 25;
  const matchSubstring = spec.matchSubstring ?? false;
  // Quote-aware record split: a newline inside a quoted field must not
  // be mistaken for a row boundary during the header/delimiter scan.
  const lines = splitCsvRecords(text);
  if (text.trim() === '') {
    return {
      ok: false,
      issues: [{ message: 'The file is empty. Add a header row and at least one data row.' }],
      headerLine: null,
      headers: [],
    };
  }
  const trimmed = text.trimStart();
  if (spec.allowJson && trimmed.startsWith('{')) {
    return { ok: true, issues: [], headerLine: null, headers: [] };
  }
  if (/^</.test(trimmed) || /<(?:!doctype|html|head|body)\b/i.test(text.slice(0, 2000))) {
    issues.push({
      message:
        'This looks like an HTML page, not a CSV file. Download the CSV file itself (or copy its table) instead of pasting a web page.',
    });
    return { ok: false, issues, headerLine: null, headers: [] };
  }
  // Wrong delimiter: a semicolon- or tab-delimited file parses as a single column.
  const sampleLines = lines.filter((line) => line.trim() !== '').slice(0, 5);
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  for (const line of sampleLines) {
    commas += (line.match(/,/g) ?? []).length;
    semicolons += (line.match(/;/g) ?? []).length;
    tabs += (line.match(/\t/g) ?? []).length;
  }
  if (semicolons >= 2 && commas <= 1) {
    issues.push({
      message: `This file looks semicolon-delimited (found ${semicolons} semicolons and ${commas} commas in the first lines). Save or export it with commas as the separator and try again.`,
    });
  } else if (tabs >= 2 && commas <= 1) {
    issues.push({
      message: `This file looks tab-delimited (found ${tabs} tabs and ${commas} commas in the first lines). Save or export it with commas as the separator and try again.`,
    });
  }
  // Find the header row: the first scanned line containing a known column name.
  const known = allAliases(spec);
  let headerLine: number | null = null;
  let headers: string[] = [];
  const scanned = Math.min(scanLines, lines.length);
  for (let i = 0; i < scanned; i++) {
    const cells = parseCsvLine(lines[i]).map((cell) => normalizeHeaderCell(cell));
    if (cells.some((cell) => known.some((alias) => cellMatches(cell, alias, matchSubstring)))) {
      headerLine = i + 1;
      headers = cells;
      break;
    }
  }
  if (headerLine === null) {
    const expected = spec.columns
      .filter((column) => column.required)
      .map((column) => column.name)
      .join(', ');
    issues.push({ message: `No header row found in the first ${scanLines} lines. Expected a header row with ${expected}.` });
    return { ok: false, issues, headerLine: null, headers: [] };
  }
  for (const column of spec.columns.filter((column) => column.required)) {
    if (!columnPresent(headers, column, matchSubstring)) {
      issues.push({ message: `Missing required column "${column.name}". Accepted names: ${column.aliases.join(', ')}.` });
    }
  }
  if (spec.atLeastOneOf) {
    const anyPresent = spec.atLeastOneOf.some((group) =>
      group.some((name) => {
        const column = spec.columns.find((candidate) => candidate.name === name);
        return column !== undefined && columnPresent(headers, column, matchSubstring);
      }),
    );
    if (!anyPresent) {
      issues.push({
        message: `At least one of these columns is required: ${spec.atLeastOneOf.map((group) => group.join(' or ')).join(', ')}.` ,
      });
    }
  }
  // Misspelled headers that look like a known column (extra columns are ignored).
  for (const cell of headers) {
    if (cell === '' || known.some((alias) => cellMatches(cell, alias, matchSubstring))) continue;
    const suggestion = suggestClosestHeader(cell, known);
    if (suggestion) {
      issues.push({ message: `Header "${cell}" is not recognised. Did you mean "${suggestion}"?`, suggestion });
    }
  }
  return { ok: issues.length === 0, issues, headerLine, headers };
}

/** One row that failed to import or was skipped, with its 1-based file line number and the raw value that failed. */
export interface CsvRowIssue {
  line: number;
  column?: string;
  rawValue?: string;
  message: string;
}

/** Structured outcome of an import: what was imported, what was skipped, and why. */
export interface CsvImportResult<T> {
  items: T[];
  rowsImported: number;
  rowsSkipped: number;
  errors: CsvRowIssue[];
  skipped: CsvRowIssue[];
  prevalidationIssues: CsvPrevalidationIssue[];
}

/** How many issues the UI shows before summarising the rest as "and N more". */
export const MAX_CSV_ISSUES_SHOWN = 20;

export function emptyCsvImportResult<T>(): CsvImportResult<T> {
  return { items: [], rowsImported: 0, rowsSkipped: 0, errors: [], skipped: [], prevalidationIssues: [] };
}

export function prevalidationFailedResult<T>(prevalidation: CsvPrevalidation): CsvImportResult<T> {
  return { ...emptyCsvImportResult<T>(), prevalidationIssues: prevalidation.issues };
}

export function formatCsvRowIssue(issue: CsvRowIssue): string {
  return `Line ${issue.line}: ${issue.message}`;
}

export function formatCsvPrevalidationIssues(issues: CsvPrevalidationIssue[]): string {
  return issues.map((issue) => issue.message).join(' ');
}
