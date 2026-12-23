import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CsvExpectedColumns } from '../src/ui/components/CsvExpectedColumns.js';
import { CsvImportReport } from '../src/ui/components/CsvImportReport.js';
import {
  ETF_HOLDINGS_CSV_SPEC,
  POSITIONS_CSV_SPEC,
  TRANSACTIONS_CSV_SPEC,
} from '../src/core/csvImport.js';
import type { CsvImportResult, CsvRowIssue } from '../src/core/csvImport.js';
import { parseTransactionsCsvDetailed } from '../src/core/rebalancing/reconcile.js';
import { parseBrokerageCsvDetailed } from '../src/core/broker/csvFallbackAdapter.js';
import { parseEtfCsvDetailed } from '../src/core/recipe/etfMirror.js';

const EM_DASH = '\u2014';
const ELLIPSIS = '\u2026';

describe('CsvExpectedColumns', () => {
  it('lists the transactions columns with required, optional and synonyms', () => {
    const html = renderToStaticMarkup(
      <CsvExpectedColumns spec={TRANSACTIONS_CSV_SPEC} example="date,symbol,side,quantity,price,fees,id" />,
    );
    expect(html).toContain('Expected columns');
    expect(html).toContain(`<strong>date</strong> ${EM_DASH} required`);
    expect(html).toContain(`<strong>quantity</strong> ${EM_DASH} required`);
    expect(html).toContain(`<strong>fees</strong> ${EM_DASH} optional`);
    expect(html).toContain(`<strong>id</strong> ${EM_DASH} optional`);
    expect(html).toContain('also accepted: trade_date');
    expect(html).toContain('Example header:');
    expect(html).toContain('date,symbol,side,quantity,price,fees,id');
    expect(html).toContain('Column order does not matter. Extra columns are ignored. Headers are not case-sensitive.');
  });

  it('lists the positions columns and the at-least-one-of rule', () => {
    const html = renderToStaticMarkup(
      <CsvExpectedColumns spec={POSITIONS_CSV_SPEC} example="Symbol,Quantity,Last Price,Current Value,Cost Basis" />,
    );
    expect(html).toContain(`<strong>symbol</strong> ${EM_DASH} required`);
    expect(html).toContain('At least one of: quantity, price.');
    expect(html).toContain(`<strong>cost basis</strong> ${EM_DASH} optional`);
    expect(html).toContain('Symbol,Quantity,Last Price,Current Value,Cost Basis');
  });

  it('lists the ETF holdings columns with the weight note', () => {
    const html = renderToStaticMarkup(
      <CsvExpectedColumns
        spec={ETF_HOLDINGS_CSV_SPEC}
        example="Ticker,Name,Weight (%)"
        note="Weight can be a percentage (7.50) or a fraction (0.075). Extra columns are ignored."
      />,
    );
    expect(html).toContain(`<strong>ticker</strong> ${EM_DASH} required`);
    expect(html).toContain(`<strong>weight</strong> ${EM_DASH} optional`);
    expect(html).toContain('also accepted: weight (%), weight(%), % of fund');
    expect(html).toContain('Weight can be a percentage (7.50) or a fraction (0.075).');
  });
});

describe('CsvImportReport', () => {
  it('renders nothing when there is no result yet', () => {
    expect(renderToStaticMarkup(<CsvImportReport result={null} />)).toBe('');
  });

  it('reports a clean transactions import', () => {
    const csv = [
      'date,symbol,side,quantity,price',
      '2026-01-05,AAPL,buy,10,150.00',
      '2026-01-06,MSFT,sell,5,300.00',
      '',
    ].join('\n');
    const html = renderToStaticMarkup(<CsvImportReport result={parseTransactionsCsvDetailed(csv)} />);
    expect(html).toContain('Imported 2 rows.');
    expect(html).not.toContain('could not be imported');
  });

  it('reports every bad transactions row with its line number and raw value', () => {
    const csv = [
      'date,symbol,side,quantity,price',
      '2026-01-05,AAPL,buy,10,150.00',
      'not-a-date,MSFT,buy,5,300.00',
      '2026-01-06,GOOG,hold,5,100.00',
      '2026-01-07,TSLA,buy,abc,200.00',
      '',
    ].join('\n');
    const result = parseTransactionsCsvDetailed(csv);
    expect(result.errors.map((e) => e.line)).toEqual([3, 4, 5]);
    const wholeFile = renderToStaticMarkup(<CsvImportReport result={result} failWholeFile />);
    expect(wholeFile).toContain('Imported 0 rows, skipped 3 rows.');
    expect(wholeFile).toContain('The file was not imported: 3 rows had errors.');
    expect(wholeFile).toContain('Line 3:');
    expect(wholeFile).toContain('not-a-date');
    expect(wholeFile).toContain('Line 4:');
    expect(wholeFile).toContain('hold');
    expect(wholeFile).toContain('Line 5:');
    expect(wholeFile).toContain('abc');
    const lenient = renderToStaticMarkup(<CsvImportReport result={result} />);
    expect(lenient).toContain('3 rows could not be imported:');
  });

  it('reports pre-validation problems and that nothing was imported', () => {
    const html = renderToStaticMarkup(<CsvImportReport result={parseTransactionsCsvDetailed('')} />);
    expect(html).toContain(`Check the file before importing ${EM_DASH} nothing was imported.`);
    expect(html).toContain('The file is empty.');
  });

  it('reports imported, skipped and bad positions rows', () => {
    const csv = [
      'Symbol,Quantity,Last Price',
      'AAPL,10,150.00',
      'MSFT,abc,300.00',
      'TOTAL,,',
      '',
    ].join('\n');
    const result = parseBrokerageCsvDetailed(csv);
    expect(result.rowsImported).toBe(1);
    expect(result.rowsSkipped).toBe(2);
    expect(result.errors).toHaveLength(1);
    const html = renderToStaticMarkup(<CsvImportReport result={result} />);
    expect(html).toContain('Imported 1 row, skipped 2 rows.');
    expect(html).toContain('1 row could not be imported:');
    expect(html).toContain('Line 3:');
    expect(html).toContain('abc');
    expect(html).toContain('Skipped rows:');
    expect(html).toContain('Line 4:');
  });

  it('reports bad and skipped ETF holdings rows', () => {
    const csv = [
      'Ticker,Name,Weight (%)',
      'AAPL,Apple Inc.,7.50',
      'MSFT,Microsoft Corp.,abc',
      'CASH,Cash,100',
      '',
    ].join('\n');
    const result = parseEtfCsvDetailed(csv);
    expect(result.rowsImported).toBe(1);
    expect(result.rowsSkipped).toBe(2);
    const html = renderToStaticMarkup(<CsvImportReport result={result} />);
    expect(html).toContain('Imported 1 row, skipped 2 rows.');
    expect(html).toContain('Line 3:');
    expect(html).toContain('abc');
    expect(html).toContain('Line 4:');
  });

  it('shows the first 20 issues and counts the rest', () => {
    const errors: CsvRowIssue[] = Array.from({ length: 25 }, (_, i) => ({
      line: i + 2,
      message: `quantity is not a number: bad${i}`,
      rawValue: `bad${i}`,
    }));
    const skipped: CsvRowIssue[] = Array.from({ length: 25 }, (_, i) => ({
      line: 100 + i,
      message: 'Skipped: footer or summary row.',
    }));
    const result: CsvImportResult<never> = {
      items: [],
      rowsImported: 0,
      rowsSkipped: 25,
      errors,
      skipped,
      prevalidationIssues: [],
    };
    const html = renderToStaticMarkup(<CsvImportReport result={result} />);
    expect(html).toContain(`${ELLIPSIS}and 5 more errors.`);
    expect(html).toContain(`${ELLIPSIS}and 5 more skipped rows.`);
    expect(html).toContain('Line 2:');
    expect(html).toContain('Line 21:');
    expect(html).not.toContain('Line 22:');
    expect(html).toContain('Line 119:');
    expect(html).not.toContain('Line 120:');
  });
});
