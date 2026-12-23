import { AccountSnapshot, PositionHolding, CashSweepFund } from '../types/portfolio.js';
import {
  POSITIONS_CSV_SPEC,
  emptyCsvImportResult,
  formatCsvPrevalidationIssues,
  formatCsvRowIssue,
  prevalidationFailedResult,
  validateCsvText,
  type CsvImportResult,
  type CsvRowIssue,
} from '../csvImport.js';
import { parseCsvLine, splitCsvRecords } from '../recipe/etfMirror.js';

// Recognized brokerage cash sweep and money market tickers
const KNOWN_CASH_SWEEP_TICKERS = new Set([
  'SPAXX', // Fidelity Government Money Market
  'FDRXX', // Fidelity Government Cash Reserves
  'FCASH', // Fidelity Cash
  'FZFXX', // Fidelity Treasury Money Market
  'SPRXX', // Fidelity Money Market
  'FZDXX', // Fidelity Money Market Premium
  'VMFXX', // Vanguard Federal Money Market
  'VMMXX', // Vanguard Prime Money Market
  'SWVXX', // Schwab Value Advantage Money Fund
  'SNVXX', // Schwab Treasury Money Fund
  'SNOXX', // Schwab Government Money Fund
]);

/**
 * Universal CSV Position Parser for Fidelity, Vanguard, Schwab, and Robinhood exports.
 */
/**
 * Parse a brokerage positions CSV, collecting per-row problems instead of
 * silently dropping them. Unparseable quantity/price/value cells are
 * reported per row and the row is skipped (never imported as 0); footer
 * and total rows, cash rows and zero rows are listed as skipped; a file
 * with no usable positions has no items and carries an error. Broker
 * detection, cash sweeps and cost-basis handling are unchanged.
 */
export function parseBrokerageCsvDetailed(csvContent: string, defaultBrokerName = 'Manual Broker'): CsvImportResult<AccountSnapshot> {
  const prevalidation = validateCsvText(csvContent, POSITIONS_CSV_SPEC);
  if (!prevalidation.ok) {
    return prevalidationFailedResult<AccountSnapshot>(prevalidation);
  }
  const result: AccountSnapshot = {
    accountId: `acc-${Date.now().toString().slice(-6)}`,
    brokerName: defaultBrokerName,
    settledCash: 0,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [],
    totalCash: 0,
    totalInvestedEquity: 0,
    totalAccountValue: 0,
    lastUpdated: new Date().toISOString(),
  };
  // Keep blank records out of the row scan, but keep their record numbers.
  // The split is quote-aware: a newline inside a quoted field (e.g. a
  // quoted description) does not start a new record.
  const entries = splitCsvRecords(csvContent)
    .map((text, index) => ({ text: text.trim(), line: index + 1 }))
    .filter((entry) => entry.text.length > 0);
  if (entries.length === 0) {
    return {
      ...emptyCsvImportResult<AccountSnapshot>(),
      errors: [{ line: 1, message: 'No usable positions found in this file. Check that it has a symbol column and a quantity or price column, and at least one row with a quantity or value above zero.' }],
    };
  }
  // Detect format & broker by content signatures
  const fullText = csvContent.slice(0, 2000).toLowerCase();
  if (fullText.includes('fidelity') || fullText.includes('spaxx') || fullText.includes('fdrxx')) {
    result.brokerName = 'Fidelity';
  } else if (fullText.includes('vanguard') || fullText.includes('vmfxx')) {
    result.brokerName = 'Vanguard';
  } else if (fullText.includes('schwab') || fullText.includes('swvxx')) {
    result.brokerName = 'Charles Schwab';
  } else if (fullText.includes('robinhood')) {
    result.brokerName = 'Robinhood';
  }
  // Find header row
  let headerIndex = -1;
  let headers: string[] = [];
  for (let i = 0; i < Math.min(entries.length, 25); i++) {
    const candidate = parseCsvLine(entries[i].text).map((h) => h.toLowerCase().trim());
    const hasSymbol = candidate.some((h) => ['symbol', 'ticker', 'investment name'].includes(h));
    const hasQuantity = candidate.some((h) => ['quantity', 'shares', 'qty'].includes(h));
    const hasPrice = candidate.some((h) => ['last price', 'price', 'share price', 'closing price'].includes(h));
    if (hasSymbol && (hasQuantity || hasPrice)) {
      headerIndex = i;
      headers = candidate;
      break;
    }
  }
  if (headerIndex < 0) {
    return {
      ...emptyCsvImportResult<AccountSnapshot>(),
      errors: [{ line: 1, message: 'No usable positions found in this file. Check that it has a symbol column and a quantity or price column, and at least one row with a quantity or value above zero.' }],
    };
  }
  const symbolIdx = headers.findIndex((h) => ['symbol', 'ticker'].includes(h));
  const descIdx = headers.findIndex((h) => ['description', 'investment name', 'name'].includes(h));
  const qtyIdx = headers.findIndex((h) => ['quantity', 'shares', 'qty'].includes(h));
  const priceIdx = headers.findIndex((h) => ['last price', 'share price', 'price', 'current price'].includes(h));
  const valIdx = headers.findIndex((h) => ['current value', 'total value', 'market value', 'value'].includes(h));
  const costTotalIdx = headers.findIndex((h) => ['cost basis', 'total cost', 'total cost basis', 'cost'].includes(h));
  const costPerShareIdx = headers.findIndex((h) => ['avg cost', 'average cost', 'cost per share', 'avg price', 'average price'].includes(h));
  const positions: PositionHolding[] = [];
  const cashSweeps: CashSweepFund[] = [];
  let explicitCash = 0;
  const errors: CsvRowIssue[] = [];
  const skipped: CsvRowIssue[] = [];
  let badRows = 0;
  for (let i = headerIndex + 1; i < entries.length; i++) {
    const line = entries[i].text;
    const lineNo = entries[i].line;
    const lowerLine = line.toLowerCase();
    // Skip summary footer rows or disclaimers
    if (
      lowerLine.startsWith('date') ||
      lowerLine.startsWith('disclaimer') ||
      lowerLine.startsWith('total') ||
      lowerLine.startsWith('account total') ||
      lowerLine.includes('pending activity')
    ) {
      skipped.push({ line: lineNo, rawValue: line, message: 'Footer/summary row skipped.' });
      continue;
    }
    const cells = parseCsvLine(line);
    if (cells.length < 2) {
      skipped.push({ line: lineNo, rawValue: line, message: 'Row has fewer than 2 columns, so it was skipped.' });
      continue;
    }
    let symbol = symbolIdx !== -1 ? (cells[symbolIdx] ?? '').trim().toUpperCase() : '';
    const desc = descIdx !== -1 ? (cells[descIdx] ?? '').trim() : '';
    if (!symbol && descIdx !== -1 && symbolIdx === -1) symbol = desc.toUpperCase();
    if (symbol === 'TOTAL' || symbol === 'ACCOUNT TOTAL') {
      skipped.push({ line: lineNo, column: 'symbol', rawValue: symbol, message: 'Footer/total row skipped.' });
      continue;
    }
    if (!symbol && (desc.toLowerCase().includes('cash') || lowerLine.includes('cash'))) {
      const cashRaw = valIdx !== -1 ? cells[valIdx] : cells[cells.length - 1];
      const parsedCash = parseMoneyStrict(cashRaw, 'value', lineNo, errors);
      if (!parsedCash.valid) {
        badRows++;
        continue;
      }
      if (parsedCash.value > 0) {
        explicitCash += parsedCash.value;
        skipped.push({ line: lineNo, column: 'value', rawValue: cashRaw ?? '', message: `Counted as cash ($${parsedCash.value}), not as a position.` });
      } else {
        skipped.push({ line: lineNo, message: 'Cash row with no amount, so it was skipped.' });
      }
      continue;
    }
    if (!symbol || symbol.includes('**') || symbol.length > 12) {
      skipped.push({ line: lineNo, column: 'symbol', rawValue: symbol || line, message: `Row has no usable symbol ("${symbol || line}"), so it was skipped.` });
      continue;
    }
    const quantity = parseMoneyStrict(qtyIdx !== -1 ? cells[qtyIdx] : undefined, 'quantity', lineNo, errors);
    const lastPrice = parseMoneyStrict(priceIdx !== -1 ? cells[priceIdx] : undefined, 'price', lineNo, errors);
    const value = parseMoneyStrict(valIdx !== -1 ? cells[valIdx] : undefined, 'value', lineNo, errors);
    if (!quantity.valid || !lastPrice.valid || !value.valid) {
      badRows++;
      continue;
    }
    let currentValue = value.value;
    if (currentValue === 0 && quantity.value > 0 && lastPrice.value > 0) {
      currentValue = Math.round(quantity.value * lastPrice.value * 100) / 100;
    }
    if (KNOWN_CASH_SWEEP_TICKERS.has(symbol) || desc.toLowerCase().includes('money market')) {
      cashSweeps.push({ symbol, name: desc || `${symbol} Cash Sweep`, balance: currentValue });
    } else if (quantity.value > 0 || currentValue > 0) {
      const costTotal = parseMoneyStrict(costTotalIdx !== -1 ? cells[costTotalIdx] : undefined, 'cost basis', lineNo, errors, false);
      const costPerShare = parseMoneyStrict(costPerShareIdx !== -1 ? cells[costPerShareIdx] : undefined, 'cost per share', lineNo, errors, false);
      const costBasis =
        costTotal.value > 0 && quantity.value > 0
          ? Math.round((costTotal.value / quantity.value) * 100) / 100
          : costPerShare.value > 0
            ? Math.round(costPerShare.value * 100) / 100
            : undefined;
      positions.push({
        symbol,
        quantity: quantity.value,
        lastPrice: lastPrice.value > 0 ? lastPrice.value : quantity.value > 0 ? currentValue / quantity.value : 0,
        currentValue,
        costBasis,
        isCashEquivalent: false,
      });
    } else {
      skipped.push({ line: lineNo, column: 'symbol', rawValue: symbol, message: `"${symbol}" has zero quantity and zero value, so it was skipped.` });
    }
  }
  // Calculate consolidated balances
  const totalSweepCash = cashSweeps.reduce((acc, c) => acc + c.balance, 0);
  const totalInvestedEquity = positions.reduce((acc, p) => acc + p.currentValue, 0);
  const totalCash = explicitCash + totalSweepCash;
  const totalAccountValue = totalInvestedEquity + totalCash;
  result.settledCash = explicitCash;
  result.cashSweeps = cashSweeps;
  result.positions = positions;
  result.totalCash = Math.round(totalCash * 100) / 100;
  result.totalInvestedEquity = Math.round(totalInvestedEquity * 100) / 100;
  result.totalAccountValue = Math.round(totalAccountValue * 100) / 100;
  const usable = positions.length > 0 || cashSweeps.length > 0 || explicitCash > 0;
  if (!usable) {
    errors.push({ line: 1, message: 'No usable positions found in this file. Check that it has a symbol column and a quantity or price column, and at least one row with a quantity or value above zero.' });
    return { items: [], rowsImported: 0, rowsSkipped: skipped.length + badRows, errors, skipped, prevalidationIssues: [] };
  }
  return { items: [result], rowsImported: positions.length + cashSweeps.length, rowsSkipped: skipped.length + badRows, errors, skipped, prevalidationIssues: [] };
}

/**
 * Parse a number the way `extractNumber` does, but record an issue instead
 * of silently returning 0. `fatal` rows are skipped; non-fatal ones (cost
 * basis) are imported without that number. Returns null only for fatal failures.
 */
function parseMoneyStrict(
  raw: string | undefined,
  column: string,
  lineNo: number,
  errors: CsvRowIssue[],
  fatal = true,
): { value: number; valid: boolean } {
  if (raw === undefined) return { value: 0, valid: true };
  const trimmed = raw.trim();
  if (trimmed === '') return { value: 0, valid: true };
  const clean = raw.replace(/[$, %"\s]/g, '').trim();
  const parsed = Number(clean);
  if (Number.isNaN(parsed)) {
    errors.push({
      line: lineNo,
      column,
      rawValue: raw,
      message: fatal
        ? `${column} "${raw}" is not a number, so the row was skipped.`
        : `${column} "${raw}" is not a number, so it was ignored.`,
    });
    return { value: 0, valid: !fatal };
  }
  return { value: parsed, valid: true };
}

/**
 * Parse a brokerage positions CSV. A file with no usable positions now
 * throws instead of returning an empty snapshot; use
 * `parseBrokerageCsvDetailed` for the per-row reasons.
 */
export function parseBrokerageCsv(csvContent: string, defaultBrokerName = 'Manual Broker'): AccountSnapshot {
  const detailed = parseBrokerageCsvDetailed(csvContent, defaultBrokerName);
  if (detailed.prevalidationIssues.length > 0) {
    throw new Error(formatCsvPrevalidationIssues(detailed.prevalidationIssues));
  }
  if (detailed.items.length === 0) {
    if (detailed.errors.length > 0) {
      throw new Error(detailed.errors.map((issue) => formatCsvRowIssue(issue)).join('\n'));
    }
    throw new Error('No usable positions found in this file.');
  }
  return detailed.items[0];
}
