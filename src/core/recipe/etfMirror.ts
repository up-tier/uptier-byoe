import { AssetWeight, EtfBlendConfig } from '../types/recipe.js';
import { normalizeWeights } from './recipeBuilder.js';
import {
  ETF_HOLDINGS_CSV_SPEC,
  prevalidationFailedResult,
  validateCsvText,
  type CsvImportResult,
  type CsvRowIssue,
} from '../csvImport.js';

export interface ParsedEtfHolding {
  symbol: string;
  name?: string;
  weight: number; // Percentage, e.g. 8.42
}

/**
 * Standard CSV line parser handling quotes and commas.
 */
export function parseCsvLine(text: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (c === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  result.push(cur.trim());
  return result;
}

/**
 * Split CSV text into records (rows), honouring quoted fields: a newline
 * inside a double-quoted field is part of that field, not a record
 * boundary, and a doubled quote ("") inside a quoted field is an escaped
 * quote, not the end of it. CRLF, CR and LF are all accepted as record
 * terminators outside quotes. The returned records keep their quotes so
 * `parseCsvLine` can tokenise them as before. Record indexes correspond
 * to file line numbers only when no quoted field contains a newline.
 */
export function splitCsvRecords(text: string): string[] {
  const records: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
        current += c;
      }
    } else if ((c === '\n' || c === '\r') && !inQuotes) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      records.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  records.push(current);
  return records;
}

/**
 * Decide, for one whole file, whether its weights are fractions (summing
 * to ~1, e.g. 0.0842 for 8.42%) or percents (summing to ~100). The old
 * per-row guess (any weight under 0.5 is a fraction) turned a genuine
 * 0.32% holding in a percent file into 32%. A full issuer file sums to
 * ~1 or ~100, so the file total is the reliable signal; sums far from
 * both (partial excerpts) are taken as percents, the common issuer
 * convention, so a small holding is never inflated.
 * Returns the multiplier that converts a parsed weight to a percent.
 */
function weightScaleForFile(parsedWeights: number[]): number {
  const total = parsedWeights.reduce((sum, w) => sum + (w > 0 ? w : 0), 0);
  if (total >= 0.5 && total <= 1.5) return 100;
  return 1;
}

/**
 * Parses daily issuer holdings CSVs (Invesco QQQ, Schwab SCHD, SPDR SPY, iShares, etc.)
 */
export function parseEtfCsv(csvContent: string): ParsedEtfHolding[] {
  if (!csvContent || csvContent.trim().length === 0) {
    return [];
  }

  const lines = splitCsvRecords(csvContent)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return [];
  }

  // Find header row: look for row containing 'ticker' or 'symbol' or 'holding'
  let headerIndex = -1;
  let headers: string[] = [];

  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const candidateHeaders = parseCsvLine(lines[i]).map((h) => h.replace(/["']/g, '').trim().toLowerCase());
    if (
      candidateHeaders.some((h) =>
        ['ticker', 'symbol', 'holding ticker', 'identifier', 'security ticker'].includes(h)
      )
    ) {
      headerIndex = i;
      headers = candidateHeaders;
      break;
    }
  }

  if (headerIndex === -1) {
    headerIndex = 0;
    headers = parseCsvLine(lines[0]).map((h) => h.replace(/["']/g, '').trim().toLowerCase());
  }

  const symbolIdx = headers.findIndex((h) =>
    ['ticker', 'symbol', 'holding ticker', 'identifier', 'security ticker'].includes(h)
  );

  const weightIdx = headers.findIndex((h) =>
    ['weight', 'weight (%)', 'weight(%)', '% of fund', '% of net assets', 'percentage', 'market value (%)', '% of portfolio'].some((pattern) => h.includes(pattern))
  );

  const nameIdx = headers.findIndex((h) =>
    ['name', 'security name', 'description', 'holding name', 'company'].some((pattern) => h.includes(pattern))
  );

  if (symbolIdx === -1) {
    return [];
  }

  const holdings: ParsedEtfHolding[] = [];

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    const cells = parseCsvLine(line);
    if (cells.length <= symbolIdx) continue;

    const rawSymbol = cells[symbolIdx]?.toUpperCase().replace(/[^A-Z0-9.-]/g, '');
    if (!rawSymbol || rawSymbol === 'CASH' || rawSymbol === 'USD' || rawSymbol.length > 10) {
      continue;
    }

    let rawWeight = 0;
    if (weightIdx !== -1 && cells.length > weightIdx) {
      const weightStr = cells[weightIdx].replace(/[%$,]/g, '').trim();
      const parsedNum = parseFloat(weightStr);
      if (!isNaN(parsedNum)) {
        rawWeight = parsedNum;
      }
    }

    const holdingName = nameIdx !== -1 && cells.length > nameIdx ? cells[nameIdx] : undefined;

    holdings.push({
      symbol: rawSymbol,
      name: holdingName,
      weight: Math.max(0, rawWeight),
    });
  }

  // Fraction-vs-percent is a property of the file, not of each row.
  const scale = weightScaleForFile(holdings.map((h) => h.weight));
  if (scale !== 1) {
    for (const holding of holdings) holding.weight = Math.max(0, holding.weight) * scale;
  }

  return holdings;
}

/** One parsed ETF holdings row, with its 1-based file line number and the raw weight cell. */
interface EtfCsvRow {
  line: number;
  ticker: string;
  name: string | undefined;
  weight: number;
  weightRaw: string;
}

export interface EtfCsvDetailedResult extends CsvImportResult<ParsedEtfHolding> {
  /** Every row that became a holding, in file order (including zero-weight rows). */
  rows: EtfCsvRow[];
}

/**
 * Parse an ETF issuer holdings CSV, collecting per-row problems instead of
 * silently dropping them. Invalid tickers and unparseable weights are
 * reported with their file line and raw value; the holdings themselves are
 * parsed exactly as `parseEtfCsv` parses them (same per-file weight
 * fraction/percent detection).
 */
export function parseEtfCsvDetailed(csvText: string): EtfCsvDetailedResult {
  const prevalidation = validateCsvText(csvText, ETF_HOLDINGS_CSV_SPEC);
  if (!prevalidation.ok) {
    return { ...prevalidationFailedResult<ParsedEtfHolding>(prevalidation), rows: [] };
  }
  const lines = splitCsvRecords(csvText);
  const headerIndex = (prevalidation.headerLine ?? 1) - 1;
  const headers = prevalidation.headers;
  const symbolIdx = headers.findIndex((h) => ['ticker', 'symbol', 'holding ticker', 'identifier', 'security ticker'].includes(h));
  const nameIdx = headers.findIndex((h) =>
    ['name', 'security name', 'description', 'holding name', 'company'].some((pattern) => h.includes(pattern)),
  );
  const weightIdx = headers.findIndex((h) =>
    ['weight', 'weight (%)', 'weight(%)', '% of fund', '% of net assets', 'percentage', 'market value (%)', '% of portfolio'].some(
      (pattern) => h.includes(pattern),
    ),
  );
  const holdings: ParsedEtfHolding[] = [];
  const rows: EtfCsvRow[] = [];
  const errors: CsvRowIssue[] = [];
  const skipped: CsvRowIssue[] = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    if (line.trim() === '') continue;
    const cells = parseCsvLine(line);
    if (cells.length <= symbolIdx) {
      skipped.push({ line: lineNo, rawValue: line, message: 'Row has no ticker cell, so it was skipped.' });
      continue;
    }
    const rawSymbol = cells[symbolIdx]?.toUpperCase().replace(/[^A-Z0-9.-]/g, '');
    if (!rawSymbol) {
      skipped.push({ line: lineNo, column: 'ticker', rawValue: cells[symbolIdx] ?? '', message: 'Row has no ticker, so it was skipped.' });
      continue;
    }
    if (rawSymbol === 'CASH' || rawSymbol === 'USD') {
      skipped.push({ line: lineNo, column: 'ticker', rawValue: rawSymbol, message: `"${rawSymbol}" is a cash holding, not a stock holding, so it was skipped.` });
      continue;
    }
    if (rawSymbol.length > 10) {
      skipped.push({ line: lineNo, column: 'ticker', rawValue: rawSymbol, message: `Ticker "${rawSymbol}" is longer than 10 characters, so the row was skipped.` });
      continue;
    }
    let rawWeight = 0;
    const weightRaw = weightIdx !== -1 && cells.length > weightIdx ? (cells[weightIdx] ?? '') : '';
    if (weightIdx !== -1 && cells.length > weightIdx) {
      const weightStr = cells[weightIdx].replace(/[%$,]/g, '').trim();
      const parsedNum = parseFloat(weightStr);
      if (Number.isNaN(parsedNum)) {
        if (weightStr !== '') {
          errors.push({ line: lineNo, column: 'weight', rawValue: cells[weightIdx] ?? '', message: `Weight "${cells[weightIdx] ?? ''}" is not a number, so the row was skipped.` });
          continue;
        }
      } else {
        rawWeight = parsedNum;
      }
    }
    const holdingName = nameIdx !== -1 && cells.length > nameIdx ? cells[nameIdx] : undefined;
    const holding: ParsedEtfHolding = { symbol: rawSymbol, name: holdingName, weight: Math.max(0, rawWeight) };
    holdings.push(holding);
    rows.push({ line: lineNo, ticker: rawSymbol, name: holdingName, weight: holding.weight, weightRaw });
  }
  // Fraction-vs-percent is a property of the file, not of each row (see
  // weightScaleForFile); apply the file's scale to holdings and rows alike.
  const scale = weightScaleForFile(holdings.map((h) => h.weight));
  if (scale !== 1) {
    for (const holding of holdings) holding.weight = Math.max(0, holding.weight) * scale;
    for (const row of rows) row.weight = Math.max(0, row.weight) * scale;
  }
  return {
    items: holdings,
    rowsImported: holdings.length,
    rowsSkipped: skipped.length + errors.length,
    errors,
    skipped,
    prevalidationIssues: [],
    rows,
  };
}

/**
 * Blends multiple ETF holdings together, applies Top-N filtering, excludes blacklist,
 * and auto-normalizes weights.
 */
export function blendEtfHoldings(config: EtfBlendConfig): AssetWeight[] {
  const { sources, topNHoldings, excludeSymbols = [], normalizeWeights: shouldNormalize = true } = config;

  if (!sources || sources.length === 0) {
    return [];
  }

  const totalSourceWeight = sources.reduce((acc, src) => acc + (src.blendWeight || 1), 0);
  const normalizedSources = sources.map((src) => ({
    ...src,
    blendFactor: totalSourceWeight > 0 ? (src.blendWeight || 1) / totalSourceWeight : 1 / sources.length,
  }));

  const excludedSet = new Set(excludeSymbols.map((s) => s.trim().toUpperCase()));
  const aggregatedMap = new Map<string, { symbol: string; name?: string; accumulatedWeight: number }>();

  for (const src of normalizedSources) {
    const internalSum = src.holdings.reduce((sum, h) => sum + h.weight, 0);
    const weightMultiplier = internalSum > 0 ? 100 / internalSum : 1;

    for (const h of src.holdings) {
      const sym = h.symbol.trim().toUpperCase();
      if (!sym) continue;

      const effectiveWeight = h.weight * weightMultiplier * src.blendFactor;
      const existing = aggregatedMap.get(sym);

      if (existing) {
        existing.accumulatedWeight += effectiveWeight;
        if (!existing.name && h.name) {
          existing.name = h.name;
        }
      } else {
        aggregatedMap.set(sym, {
          symbol: sym,
          name: h.name,
          accumulatedWeight: effectiveWeight,
        });
      }
    }
  }

  const activeHoldings: Array<{ symbol: string; name?: string; weight: number }> = [];
  const excludedHoldings: AssetWeight[] = [];

  for (const [sym, data] of aggregatedMap.entries()) {
    if (excludedSet.has(sym)) {
      excludedHoldings.push({
        symbol: sym,
        name: data.name,
        weight: 0,
        isExcluded: true,
      });
    } else {
      activeHoldings.push({
        symbol: sym,
        name: data.name,
        weight: data.accumulatedWeight,
      });
    }
  }

  activeHoldings.sort((a, b) => b.weight - a.weight);

  const trimmedActive =
    topNHoldings && topNHoldings > 0 ? activeHoldings.slice(0, topNHoldings) : activeHoldings;

  let finalWeights: AssetWeight[] = trimmedActive.map((h) => ({
    symbol: h.symbol,
    name: h.name,
    weight: Math.round(h.weight * 100) / 100,
    isExcluded: false,
  }));

  if (shouldNormalize) {
    finalWeights = normalizeWeights(finalWeights);
  }

  return [...finalWeights, ...excludedHoldings];
}

/**
 * Re-trim a mirrored recipe to a different top-N, re-blending from the
 * holdings snapshots stored in its mirror config — no refetch. The
 * recipe's current exclusions win over the ones recorded at creation,
 * so "Do Not Touch" toggles made since then are respected. Manual
 * weight edits are replaced by the fresh blend. `topNHoldings`
 * undefined keeps every holding. Returns null for a recipe with no
 * mirror config.
 */
export function retrimMirrorRecipe(
  recipe: { mirror?: EtfBlendConfig; excludedHoldings: string[] },
  topNHoldings: number | undefined,
): { targetWeights: AssetWeight[]; mirror: EtfBlendConfig } | null {
  if (!recipe.mirror) return null;
  const mirror: EtfBlendConfig = {
    ...recipe.mirror,
    topNHoldings,
    excludeSymbols: [...recipe.excludedHoldings],
  };
  return { targetWeights: blendEtfHoldings(mirror), mirror };
}
