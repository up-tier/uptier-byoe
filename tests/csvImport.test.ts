import { describe, expect, it } from 'vitest';
import { parseBrokerageCsv, parseBrokerageCsvDetailed } from '../src/core/broker/csvFallbackAdapter.js';
import {
  ETF_HOLDINGS_CSV_SPEC,
  POSITIONS_CSV_SPEC,
  TRANSACTIONS_CSV_SPEC,
  suggestClosestHeader,
  validateCsvText,
} from '../src/core/csvImport.js';
import { parseTransactionsCsv, parseTransactionsCsvDetailed, parsePositionsSnapshotDetailed } from '../src/core/rebalancing/reconcile.js';
import { parseEtfCsv, parseEtfCsvDetailed } from '../src/core/recipe/etfMirror.js';
import { parseIssuerCsvSnapshotDetailed, parsePastedIssuerCsv } from '../src/core/recipe/etfHoldings.js';

describe('validateCsvText', () => {
  it('rejects an empty file', () => {
    const result = validateCsvText('', TRANSACTIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues[0].message).toMatch(/empty/i);
  });

  it('rejects whitespace-only input', () => {
    const result = validateCsvText('  \n  \n', TRANSACTIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues[0].message).toMatch(/empty/i);
  });

  it('names a missing required column and its accepted names', () => {
    const result = validateCsvText('date,symbol,side,quantity\n2026-01-05,AAPL,buy,10', TRANSACTIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/Missing required column "price"/);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/execution_price/);
  });

  it('reports all missing columns at once', () => {
    const result = validateCsvText('date,symbol\n2026-01-05,AAPL', TRANSACTIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    const text = result.issues.map((issue) => issue.message).join(' ');
    expect(text).toMatch(/Missing required column "side"/);
    expect(text).toMatch(/Missing required column "quantity"/);
    expect(text).toMatch(/Missing required column "price"/);
  });

  it('suggests the intended column for a misspelled header', () => {
    expect(suggestClosestHeader('quantitiy', ['quantity', 'qty', 'shares'])).toBe('quantity');
    const result = validateCsvText('date,symbol,side,quantitiy,price\n2026-01-05,AAPL,buy,10,150', TRANSACTIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/Did you mean "quantity"/);
    expect(result.issues.some((issue) => issue.suggestion === 'quantity')).toBe(true);
  });

  it('detects a semicolon-delimited file', () => {
    const result = validateCsvText(
      'date;symbol;side;quantity;price\n2026-01-05;AAPL;buy;10;150',
      TRANSACTIONS_CSV_SPEC,
    );
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/semicolon-delimited/);
  });

  it('detects a tab-delimited file', () => {
    const result = validateCsvText(
      'date\tsymbol\tside\tquantity\tprice\n2026-01-05\tAAPL\tbuy\t10\t150',
      TRANSACTIONS_CSV_SPEC,
    );
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/tab-delimited/);
  });

  it('detects HTML pasted by mistake', () => {
    const result = validateCsvText('<!DOCTYPE html><html><body>Blocked</body></html>', ETF_HOLDINGS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/HTML page/);
  });

  it('reports no header row in the scanned lines', () => {
    const result = validateCsvText('hello world\njust some text\nmore text', TRANSACTIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/No header row found/);
  });

  it('accepts synonyms and any column order', () => {
    const result = validateCsvText(
      'trade_date,ticker,action,qty,trade_price,commission\n2026-01-05,AAPL,buy,10,150,1',
      TRANSACTIONS_CSV_SPEC,
    );
    expect(result.ok).toBe(true);
    expect(result.headerLine).toBe(1);
  });

  it('accepts a header row below a title line', () => {
    const result = validateCsvText(
      'Brokerage statement\ndate,symbol,side,quantity,price\n2026-01-05,AAPL,buy,10,150',
      TRANSACTIONS_CSV_SPEC,
    );
    expect(result.ok).toBe(true);
    expect(result.headerLine).toBe(2);
  });

  it('requires a symbol and a quantity or price column for positions', () => {
    const result = validateCsvText('symbol,description\nAAPL,Apple Inc.', POSITIONS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/At least one of these columns is required/);
  });

  it('accepts JSON for positions snapshots', () => {
    const result = validateCsvText('{"positions": []}', POSITIONS_CSV_SPEC);
    expect(result.ok).toBe(true);
  });

  it('requires a ticker column for ETF holdings', () => {
    const result = validateCsvText('Name,Weight (%)\nApple Inc.,7.5', ETF_HOLDINGS_CSV_SPEC);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/Missing required column "ticker"/);
  });
});

describe('parseTransactionsCsvDetailed', () => {
  const good = 'date,symbol,side,quantity,price\n2026-01-05,AAPL,buy,10,150\n2026-01-06,MSFT,sell,5,400';

  it('imports a good file', () => {
    const result = parseTransactionsCsvDetailed(good);
    expect(result.rowsImported).toBe(2);
    expect(result.items).toHaveLength(2);
    expect(result.errors).toEqual([]);
    expect(result.items[0]).toMatchObject({ date: '2026-01-05', symbol: 'AAPL', side: 'buy', quantity: 10, price: 150 });
  });

  it('reports every bad row with its file line number and raw value', () => {
    const bad = [
      'date,symbol,side,quantity,price',
      '2026-01-05,AAPL,buy,10,150',
      '',
      'not-a-date,MSFT,buy,5,400',
      '2026-01-07,VOO,hold,2,500',
      '2026-01-08,QQQ,buy,abc,300',
    ].join('\n');
    const result = parseTransactionsCsvDetailed(bad);
    expect(result.items).toEqual([]);
    expect(result.rowsImported).toBe(0);
    expect(result.errors).toHaveLength(3);
    expect(result.errors.map((issue) => issue.line)).toEqual([4, 5, 6]);
    expect(result.errors.map((issue) => issue.rawValue)).toEqual(['not-a-date', 'hold', 'abc']);
    expect(result.errors[0].column).toBe('date');
    expect(result.errors[1].column).toBe('side');
    expect(result.errors[2].column).toBe('quantity');
  });

  it('fails the whole file on a single bad row', () => {
    const result = parseTransactionsCsvDetailed(
      'date,symbol,side,quantity,price\n2026-01-05,AAPL,buy,10,150\n2026-01-06,MSFT,sell,-5,400',
    );
    expect(result.items).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toMatch(/quantity must be positive/);
  });

  it('keeps the legacy parser throwing on the first bad row', () => {
    expect(() =>
      parseTransactionsCsv('date,symbol,side,quantity,price\n2026-11-20,VOO,hold,2,500\n'),
    ).toThrow(/unknown side/);
    expect(parseTransactionsCsv(good)).toHaveLength(2);
  });

  it('reports pre-validation problems instead of rows', () => {
    const result = parseTransactionsCsvDetailed('date,symbol,side,quantity\n2026-01-05,AAPL,buy,10');
    expect(result.prevalidationIssues.length).toBeGreaterThan(0);
    expect(result.items).toEqual([]);
  });
});

describe('parseBrokerageCsvDetailed', () => {
  it('errors on an empty file instead of returning an empty snapshot', () => {
    const result = parseBrokerageCsvDetailed('');
    expect(result.items).toEqual([]);
    expect(result.prevalidationIssues.length).toBeGreaterThan(0);
    expect(() => parseBrokerageCsv('')).toThrow(/empty/i);
  });

  it('errors on a file with a header but no usable positions', () => {
    const result = parseBrokerageCsvDetailed('Symbol,Quantity,Last Price\n');
    expect(result.items).toEqual([]);
    expect(result.errors.map((issue) => issue.message).join(' ')).toMatch(/No usable positions/);
    expect(() => parseBrokerageCsv('Symbol,Quantity,Last Price\n')).toThrow(/No usable positions/);
  });

  it('reports an unparseable number per row and still imports the good rows', () => {
    const csv = [
      'Symbol,Quantity,Last Price,Current Value',
      'AAPL,10,150,1500',
      'MSFT,abc,400,4000',
      'VOO,5,500,2500',
      'Total,,,',
    ].join('\n');
    const result = parseBrokerageCsvDetailed(csv);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].positions.map((position) => position.symbol)).toEqual(['AAPL', 'VOO']);
    expect(result.rowsImported).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ line: 3, column: 'quantity', rawValue: 'abc' });
    expect(result.errors[0].message).toMatch(/is not a number/);
    expect(result.skipped.some((issue) => issue.line === 5 && issue.message.includes('Footer'))).toBe(true);
  });

  it('imports a Fidelity-style file with a cash sweep', () => {
    const csv = [
      'Fidelity Investments',
      'Symbol,Description,Quantity,Last Price,Current Value',
      'SPAXX,Fidelity Government Money Market,100,1,100',
      'AAPL,Apple Inc,10,150,1500',
    ].join('\n');
    const result = parseBrokerageCsvDetailed(csv);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].brokerName).toBe('Fidelity');
    expect(result.items[0].positions.map((position) => position.symbol)).toEqual(['AAPL']);
    expect(result.items[0].cashSweeps.map((sweep) => sweep.symbol)).toEqual(['SPAXX']);
    expect(result.items[0].cashSweeps[0].balance).toBe(100);
  });

  it('errors on a file whose rows are all zero', () => {
    const result = parseBrokerageCsvDetailed('Symbol,Quantity,Last Price\nAAPL,0,150\n');
    expect(result.items).toEqual([]);
    expect(result.errors.map((issue) => issue.message).join(' ')).toMatch(/No usable positions/);
    expect(result.skipped.some((issue) => issue.rawValue === 'AAPL')).toBe(true);
  });
});

describe('parsePositionsSnapshotDetailed', () => {
  it('parses a JSON AccountSnapshot', () => {
    const result = parsePositionsSnapshotDetailed(
      JSON.stringify({ positions: [{ symbol: 'AAPL', quantity: 1, lastPrice: 100, currentValue: 100 }] }),
    );
    expect(result.items).toHaveLength(1);
    expect(result.rowsImported).toBe(1);
  });

  it('reports invalid JSON per row instead of throwing', () => {
    const result = parsePositionsSnapshotDetailed('{not json');
    expect(result.items).toEqual([]);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

describe('parseEtfCsvDetailed', () => {
  const good = 'Ticker,Name,Weight (%)\nAAPL,Apple Inc.,7.5\nMSFT,Microsoft Corp.,6.2';

  it('imports a good file and matches the legacy parser', () => {
    const result = parseEtfCsvDetailed(good);
    expect(result.rowsImported).toBe(2);
    expect(result.items).toEqual(parseEtfCsv(good));
    expect(result.errors).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it('detects fraction weights per file: a file summing to ~1 is scaled to percents', () => {
    // Weights are fractions of the fund (0.075 + 0.5 + 0.425 = 1.0), so
    // every row is converted — including the 0.5 row the old per-row
    // guess (0 < w < 0.5) used to leave unscaled.
    const result = parseEtfCsvDetailed('Ticker,Weight (%)\nAAPL,0.075\nMSFT,0.5\nNVDA,0.425');
    expect(result.items[0].weight).toBeCloseTo(7.5);
    expect(result.items[1].weight).toBeCloseTo(50);
    expect(result.items[2].weight).toBeCloseTo(42.5);
  });

  it('detects percent weights per file: a small holding in a percent file is not inflated', () => {
    // The file sums to ~100, so it is already in percents: the genuine
    // 0.32% holding stays 0.32 (the old per-row guess turned it into 32).
    const result = parseEtfCsvDetailed('Ticker,Weight (%)\nAAPL,7.5\nTINY,0.32\nMSFT,92.18');
    expect(result.items[0].weight).toBeCloseTo(7.5);
    expect(result.items[1].weight).toBeCloseTo(0.32);
    expect(result.items[2].weight).toBeCloseTo(92.18);
  });

  it('reports an unparseable weight per row with its line and raw value', () => {
    const csv = ['Ticker,Name,Weight (%)', 'AAPL,Apple Inc.,7.5', 'GOOG,Alphabet Inc.,abc'].join('\n');
    const result = parseEtfCsvDetailed(csv);
    expect(result.items.map((holding) => holding.symbol)).toEqual(['AAPL']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ line: 3, column: 'weight', rawValue: 'abc' });
  });

  it('skips over-long tickers and cash rows, listing them', () => {
    const csv = ['Ticker,Weight (%)', 'AAPL,7.5', 'VERYLONGTICKER,5', 'CASH,100'].join('\n');
    const result = parseEtfCsvDetailed(csv);
    expect(result.items.map((holding) => holding.symbol)).toEqual(['AAPL']);
    expect(result.skipped.map((issue) => issue.line)).toEqual([3, 4]);
  });
});

describe('parseIssuerCsvSnapshotDetailed and parsePastedIssuerCsv', () => {
  const csv = [
    'Ticker,Name,Weight (%)',
    'AAPL,Apple Inc.,7.5',
    'MSFT,Microsoft Corp.,0',
    'VERYLONGTICKER,Bad Ticker,5',
    'GOOG,Alphabet Inc.,abc',
  ].join('\n');

  it('reports zero-weight, invalid-ticker and bad-weight rows instead of dropping them silently', () => {
    const { outcome, importResult } = parseIssuerCsvSnapshotDetailed('VOO', 'Test source', '', csv);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.holdings.map((holding) => holding.symbol)).toEqual(['AAPL']);
    expect(importResult.rowsImported).toBe(1);
    expect(importResult.errors).toHaveLength(1);
    expect(importResult.errors[0]).toMatchObject({ line: 5, column: 'weight', rawValue: 'abc' });
    expect(importResult.skipped.map((issue) => issue.line)).toContain(3);
    expect(importResult.skipped.map((issue) => issue.line)).toContain(4);
    expect(importResult.skipped.find((issue) => issue.line === 3)?.message).toMatch(/weight of 0/);
  });

  it('carries the import result through a pasted issuer CSV', () => {
    const outcome = parsePastedIssuerCsv('VOO', csv, null);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.holdings.map((holding) => holding.symbol)).toEqual(['AAPL']);
    expect(outcome.importResult?.skipped.map((issue) => issue.line)).toContain(3);
    expect(outcome.importResult?.errors).toHaveLength(1);
  });

  it('pre-validates a pasted CSV and reports all problems', () => {
    const outcome = parsePastedIssuerCsv('VOO', 'Ticker;Name;Weight (%)\nAAPL;Apple;7.5', null);
    expect(outcome.ok).toBe(false);
    expect(outcome.importResult?.prevalidationIssues.map((issue) => issue.message).join(' ')).toMatch(/semicolon-delimited/);
  });

  it('fails a paste with no ticker column', () => {
    const outcome = parsePastedIssuerCsv('VOO', 'Name,Weight (%)\nApple Inc.,7.5', null);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('parse-error');
    expect(outcome.importResult?.prevalidationIssues.map((issue) => issue.message).join(' ')).toMatch(
      /Missing required column "ticker"/,
    );
  });
});
