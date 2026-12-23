import { parseBrokerageCsvDetailed } from '../broker/csvFallbackAdapter.js';
import {
  TRANSACTIONS_CSV_SPEC,
  emptyCsvImportResult,
  formatCsvPrevalidationIssues,
  formatCsvRowIssue,
  prevalidationFailedResult,
  validateCsvText,
  type CsvImportResult,
  type CsvRowIssue,
} from '../csvImport.js';
import { parseCsvLine } from '../recipe/etfMirror.js';
import type { IBrokerAdapter } from '../types/broker.js';
import type { AccountSnapshot } from '../types/portfolio.js';
import type { LotSelection, RealizedGainRecord } from '../types/rebalance.js';
import type {
  CorrectedHolding,
  ExternalSide,
  ExternalTransaction,
  PlannedMatch,
  PositionMismatch,
  ReconcileExpected,
  ReconcileExternal,
  ReconciliationReport,
  TransactionMatch,
} from '../types/reconcile.js';
import type { RecentPurchase } from './washSale.js';
import {
  applyBuyToLots,
  consumeLots,
  getPositionLots,
  lotsTotalQuantity,
  realizedGainForSale,
} from './taxLots.js';

/** Price differences larger than this (relative) are flagged as a mismatch. */
const PRICE_TOLERANCE = 0.02;
const QTY_EPS = 1e-6;

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

/**
 * Idempotency key for one external transaction.
 * When the broker supplies an id it is the key; otherwise the key is the
 * natural key date|symbol|side|quantity|price. The same file reconciled
 * twice therefore produces the same keys, and a second apply is a no-op.
 */
export function transactionDedupeKey(tx: ExternalTransaction): string {
  if (tx.id && tx.id.trim()) return 'id:' + tx.id.trim();
  return [
    'tx',
    tx.date,
    normalizeSymbol(tx.symbol),
    tx.side,
    String(tx.quantity),
    String(tx.price),
  ].join('|');
}

function parseNumber(raw: string, field: string, row: number): number {
  const value = Number(raw.replace(/[$,]/g, '').trim());
  if (!Number.isFinite(value)) {
    throw new Error('Reconcile CSV row ' + row + ': ' + field + ' is not a number: ' + raw);
  }
  return value;
}

function findHeaderIndex(lines: string[], required: string[][]): number {
  for (let i = 0; i < Math.min(lines.length, 25); i += 1) {
    const lower = lines[i].toLowerCase();
    if (required.every((alts) => alts.some((a) => lower.includes(a)))) return i;
  }
  return -1;
}

function pickIndex(header: string[], alts: string[]): number {
  return header.findIndex((h) => alts.includes(h.trim().toLowerCase()));
}

/**
 * Parse a brokerage transactions CSV.
 * Columns (case-insensitive, synonyms accepted):
 * date, symbol, side (buy/sell), quantity, price, fees (optional), id (optional).
 */
/**
 * Parse a brokerage transactions CSV, collecting every bad row instead of
 * throwing on the first one. The file still fails as a whole when any row
 * is bad: `items` is empty in that case. Line numbers are 1-based file
 * lines. See `parseTransactionsCsv` for the accepted columns.
 */
export function parseTransactionsCsvDetailed(csvText: string): CsvImportResult<ExternalTransaction> {
  const prevalidation = validateCsvText(csvText, TRANSACTIONS_CSV_SPEC);
  if (!prevalidation.ok) {
    return prevalidationFailedResult<ExternalTransaction>(prevalidation);
  }
  // Keep blank lines out of the row scan, but keep their file line numbers.
  const lines = csvText
    .split(/\r?\n/)
    .map((text, index) => ({ text, line: index + 1 }))
    .filter((entry) => entry.text.trim().length > 0);
  const headerIndex = findHeaderIndex(
    lines.map((entry) => entry.text),
    [
      ['date'],
      ['symbol', 'ticker'],
      ['side', 'action', 'type'],
      ['quantity', 'qty', 'shares'],
      ['price'],
    ],
  );
  if (headerIndex < 0) {
    // Unreachable after pre-validation, but keep the old error as a guard.
    return {
      ...emptyCsvImportResult<ExternalTransaction>(),
      errors: [{ line: 1, message: 'Transactions CSV needs a header row with date, symbol, side, quantity and price columns.' }],
    };
  }
  const header = parseCsvLine(lines[headerIndex].text);
  const dateIdx = pickIndex(header, ['date', 'trade_date', 'trade date', 'transaction_date', 'transaction date']);
  const symbolIdx = pickIndex(header, ['symbol', 'ticker', 'security']);
  const sideIdx = pickIndex(header, ['side', 'action', 'type']);
  const qtyIdx = pickIndex(header, ['quantity', 'qty', 'shares']);
  const priceIdx = pickIndex(header, ['price', 'execution_price', 'trade_price', 'trade price']);
  const feesIdx = pickIndex(header, ['fees', 'fee', 'commission']);
  const idIdx = pickIndex(header, ['id', 'transaction_id', 'trade_id', 'order_id']);
  const txs: ExternalTransaction[] = [];
  const errors: CsvRowIssue[] = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i].text);
    const rowNo = lines[i].line;
    if (row.every((cell) => cell.trim() === '')) continue;
    const rawSide = (row[sideIdx] ?? '').trim().toLowerCase();
    let side: ExternalSide;
    if (['buy', 'b', 'bought', 'purchased', 'long'].includes(rawSide)) side = 'buy';
    else if (['sell', 's', 'sold', 'short'].includes(rawSide)) side = 'sell';
    else {
      errors.push({ line: rowNo, column: 'side', rawValue: row[sideIdx] ?? '', message: `Reconcile CSV row ${rowNo}: unknown side "${row[sideIdx]}."` });
      continue;
    }
    const dateRaw = (row[dateIdx] ?? '').trim();
    const date = new Date(dateRaw);
    if (Number.isNaN(date.getTime())) {
      errors.push({ line: rowNo, column: 'date', rawValue: dateRaw, message: `Reconcile CSV row ${rowNo}: invalid date "${dateRaw}."` });
      continue;
    }
    const quantity = parseCsvNumber(row[qtyIdx] ?? '', 'quantity', rowNo, errors);
    const price = parseCsvNumber(row[priceIdx] ?? '', 'price', rowNo, errors);
    if (quantity === null || price === null) continue;
    if (quantity <= 0) {
      errors.push({ line: rowNo, column: 'quantity', rawValue: row[qtyIdx] ?? '', message: `Reconcile CSV row ${rowNo}: quantity must be positive.` });
      continue;
    }
    if (price < 0) {
      errors.push({ line: rowNo, column: 'price', rawValue: row[priceIdx] ?? '', message: `Reconcile CSV row ${rowNo}: price must not be negative.` });
      continue;
    }
    const tx: ExternalTransaction = {
      date: date.toISOString().slice(0, 10),
      symbol: normalizeSymbol(row[symbolIdx] ?? ''),
      side,
      quantity,
      price,
    };
    const feesRaw = feesIdx >= 0 ? (row[feesIdx] ?? '').trim() : '';
    if (feesRaw !== '') {
      const fees = parseCsvNumber(feesRaw, 'fees', rowNo, errors);
      if (fees === null) continue;
      tx.fees = fees;
    }
    const idRaw = idIdx >= 0 ? (row[idIdx] ?? '').trim() : '';
    if (idRaw !== '') tx.id = idRaw;
    txs.push(tx);
  }
  if (errors.length > 0) {
    // Strict: one bad row fails the whole file.
    return { items: [], rowsImported: 0, rowsSkipped: errors.length, errors, skipped: [], prevalidationIssues: [] };
  }
  return { items: txs, rowsImported: txs.length, rowsSkipped: 0, errors: [], skipped: [], prevalidationIssues: [] };
}

/** Parse a number the way `parseNumber` does, but record an issue instead of throwing. Returns null on failure. */
function parseCsvNumber(raw: string, field: string, rowNo: number, errors: CsvRowIssue[]): number | null {
  try {
    return parseNumber(raw, field, rowNo);
  } catch (error) {
    errors.push({
      line: rowNo,
      column: field,
      rawValue: raw,
      message: error instanceof Error ? error.message : `Reconcile CSV row ${rowNo}: ${field} is not a number: ${raw}`,
    });
    return null;
  }
}

/**
 * Parse a brokerage transactions CSV. Strict: the first bad row fails the
 * whole file. Use `parseTransactionsCsvDetailed` for every bad row.
 */
export function parseTransactionsCsv(csvText: string): ExternalTransaction[] {
  const detailed = parseTransactionsCsvDetailed(csvText);
  if (detailed.prevalidationIssues.length > 0) {
    throw new Error(formatCsvPrevalidationIssues(detailed.prevalidationIssues));
  }
  if (detailed.errors.length > 0) {
    throw new Error(detailed.errors[0].message);
  }
  return detailed.items;
}

/**
 * Parse a positions snapshot (CSV or a JSON AccountSnapshot), collecting
 * per-row problems instead of returning a silent empty snapshot. A file
 * with no usable positions has no items and carries an error.
 */
export function parsePositionsSnapshotDetailed(text: string, brokerName?: string): CsvImportResult<AccountSnapshot> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { positions?: unknown }).positions)) {
        return {
          ...emptyCsvImportResult<AccountSnapshot>(),
          errors: [{ line: 1, message: 'Positions JSON must be an AccountSnapshot with a positions array.' }],
        };
      }
      const snapshot = parsed as AccountSnapshot;
      return { items: [snapshot], rowsImported: snapshot.positions.length, rowsSkipped: 0, errors: [], skipped: [], prevalidationIssues: [] };
    } catch (error) {
      return {
        ...emptyCsvImportResult<AccountSnapshot>(),
        errors: [{ line: 1, message: error instanceof Error ? `Positions JSON could not be parsed: ${error.message}` : 'Positions JSON could not be parsed.' }],
      };
    }
  }
  return parseBrokerageCsvDetailed(text, brokerName);
}

/**
 * Parse a positions snapshot. A file with no usable positions now throws
 * instead of returning an empty snapshot; use `parsePositionsSnapshotDetailed`
 * for the per-row reasons.
 */
export function parsePositionsSnapshot(text: string, brokerName?: string): AccountSnapshot {
  const detailed = parsePositionsSnapshotDetailed(text, brokerName);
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

/**
 * The buys in a set of external transactions, as wash-sale purchase
 * history. `source` attributes the buys to the account they were
 * reconciled from, so the guard can tell a buy at broker B from one at
 * the account being traded — the wash-sale rule spans accounts.
 */
export function toRecentPurchases(
  transactions: ExternalTransaction[],
  source?: { accountId?: string; accountName?: string },
): RecentPurchase[] {
  return transactions
    .filter((tx) => tx.side === 'buy')
    .map((tx) => ({
      symbol: tx.symbol,
      quantity: tx.quantity,
      date: tx.date,
      price: tx.price,
      accountId: source?.accountId,
      accountName: source?.accountName,
    }));
}

export interface ReconcileOptions {
  asOfDate?: string;
  alreadyAppliedKeys?: string[];
  /**
   * Which lots a sell consumes (FIFO by default). The same selection
   * the rebalancer plans with, so a planned sale and the reconciled
   * sale agree on the realised gain/loss.
   */
  lotSelection?: LotSelection;
}

interface MutableHolding {
  quantity: number;
  costBasisPerShare: number;
  lastPrice: number;
  /** True once a real basis is known (expected cost basis, stored lots, or a buy). */
  hasBasis: boolean;
  lots: import('../types/rebalance.js').TaxLot[];
  source: CorrectedHolding['source'];
}

export function reconcile(
  expected: ReconcileExpected,
  external: ReconcileExternal,
  options: ReconcileOptions = {},
): ReconciliationReport {
  const sourceName = external.sourceName ?? 'External activity';
  const alreadyApplied = new Set(options.alreadyAppliedKeys ?? []);
  const allTransactions = external.transactions ?? [];
  const alreadyAppliedKeys = allTransactions
    .filter((tx) => alreadyApplied.has(transactionDedupeKey(tx)))
    .map((tx) => transactionDedupeKey(tx));
  const newTransactions = allTransactions.filter(
    (tx) => !alreadyApplied.has(transactionDedupeKey(tx)),
  );

  // --- Match external transactions against planned trades -----------------
  const planned = expected.plannedTrades;
  const remaining = new Map<string, number>();
  const matchedByPlanned = new Map<string, number>();
  const reasonsByPlanned = new Map<string, string[]>();
  for (const p of planned) {
    remaining.set(p.id, p.shares);
    matchedByPlanned.set(p.id, 0);
    reasonsByPlanned.set(p.id, []);
  }
  const sortedTx = [...newTransactions].sort((a, b) =>
    a.date === b.date ? a.symbol.localeCompare(b.symbol) : a.date.localeCompare(b.date),
  );
  const txMatches: TransactionMatch[] = [];
  for (const tx of sortedTx) {
    const side = tx.side === 'buy' ? 'BUY' : 'SELL';
    const candidates = planned.filter(
      (p) =>
        normalizeSymbol(p.symbol) === tx.symbol &&
        p.side === side &&
        (remaining.get(p.id) ?? 0) > QTY_EPS,
    );
    const reasons: string[] = [];
    if (candidates.length === 0) {
      txMatches.push({
        transaction: tx,
        dedupeKey: transactionDedupeKey(tx),
        status: 'unplanned',
        matchedQuantity: 0,
        reasons: ['No planned ' + side.toLowerCase() + ' trade for ' + tx.symbol + '.'],
      });
      continue;
    }
    candidates.sort((a, b) => {
      const da = a.estimatedPrice ? Math.abs(a.estimatedPrice - tx.price) : Number.MAX_VALUE;
      const db = b.estimatedPrice ? Math.abs(b.estimatedPrice - tx.price) : Number.MAX_VALUE;
      return da - db;
    });
    const plan = candidates[0];
    const plannedRemaining = remaining.get(plan.id) ?? 0;
    const matchedQuantity = Math.min(tx.quantity, plannedRemaining);
    remaining.set(plan.id, plannedRemaining - matchedQuantity);
    matchedByPlanned.set(plan.id, (matchedByPlanned.get(plan.id) ?? 0) + matchedQuantity);
    if (plan.estimatedPrice && plan.estimatedPrice > 0) {
      const diff = Math.abs(tx.price - plan.estimatedPrice) / plan.estimatedPrice;
      if (diff > PRICE_TOLERANCE) {
        reasons.push(
          'Price $' + tx.price.toFixed(2) + ' vs planned $' + plan.estimatedPrice.toFixed(2) +
          ' (' + (diff * 100).toFixed(1) + '% difference).',
        );
      }
    }
    if (tx.quantity > plan.shares + QTY_EPS) {
      reasons.push(
        'Quantity ' + tx.quantity + ' exceeds planned ' + plan.shares + ' shares; ' +
        (tx.quantity - matchedQuantity).toFixed(4).replace(/\.?0+$/, '') + ' shares unplanned.',
      );
    } else if (matchedQuantity < tx.quantity - QTY_EPS) {
      reasons.push('Only ' + matchedQuantity + ' of ' + tx.quantity + ' shares matched a planned trade.');
    }
    const full = matchedQuantity >= tx.quantity - QTY_EPS && matchedQuantity >= plan.shares - QTY_EPS;
    const status = full && reasons.length === 0 ? 'matched' : 'partial';
    if (reasons.length > 0) reasonsByPlanned.get(plan.id)?.push(...reasons);
    txMatches.push({
      transaction: tx,
      dedupeKey: transactionDedupeKey(tx),
      status,
      plannedTradeId: plan.id,
      matchedQuantity,
      reasons,
    });
  }

  const plannedMatches: PlannedMatch[] = planned.map((p) => {
    const matched = matchedByPlanned.get(p.id) ?? 0;
    const reasons = [...(reasonsByPlanned.get(p.id) ?? [])];
    let status: PlannedMatch['status'];
    if (matched <= QTY_EPS) {
      status = 'missing';
      reasons.push('Planned trade did not happen in the external activity.');
    } else if (matched < p.shares - QTY_EPS) {
      status = 'partial';
      reasons.push('Only ' + matched + ' of ' + p.shares + ' planned shares happened.');
    } else {
      status = 'matched';
    }
    return { plannedTrade: p, status, matchedQuantity: matched, reasons };
  });

  // --- Corrected holdings: expected holdings, then external trades -------
  const lotSelection: LotSelection = options.lotSelection ?? { method: 'fifo' };
  const realizedGains: RealizedGainRecord[] = [];
  const holdings = new Map<string, MutableHolding>();
  for (const h of expected.holdings) {
    holdings.set(normalizeSymbol(h.symbol), {
      quantity: h.quantity,
      costBasisPerShare: h.costBasis ?? h.lastPrice,
      lastPrice: h.lastPrice,
      hasBasis: h.costBasis !== undefined || (h.lots?.length ?? 0) > 0,
      lots: getPositionLots(h),
      source: 'expected',
    });
  }
  let correctedCashDelta = 0;
  const positionMismatches: PositionMismatch[] = [];
  for (const tx of sortedTx) {
    const entry = holdings.get(tx.symbol) ?? {
      quantity: 0,
      costBasisPerShare: tx.price,
      lastPrice: tx.price,
      hasBasis: false,
      lots: [],
      source: 'transaction' as const,
    };
    const feesPerShare = (tx.fees ?? 0) / tx.quantity;
    if (tx.side === 'buy') {
      const totalCost = entry.quantity * entry.costBasisPerShare + tx.quantity * (tx.price + feesPerShare);
      entry.quantity += tx.quantity;
      entry.costBasisPerShare = entry.quantity > 0 ? totalCost / entry.quantity : 0;
      // Buys add a lot (merging same-day/same-price buys); the lot's
      // per-share cost includes fees, matching the average above.
      entry.lots = applyBuyToLots(entry.lots, tx.symbol, tx.quantity, tx.price + feesPerShare, tx.date);
      entry.hasBasis = true;
      entry.lastPrice = tx.price;
      entry.source = 'transaction';
      correctedCashDelta -= tx.quantity * tx.price + (tx.fees ?? 0);
    } else {
      if (tx.quantity > entry.quantity + QTY_EPS) {
        positionMismatches.push({
          symbol: tx.symbol,
          field: 'quantity',
          expected: entry.quantity,
          actual: tx.quantity,
          reason: 'Sold ' + tx.quantity + ' shares of ' + tx.symbol + ' but only ' + entry.quantity + ' were held; quantity clamped to 0.',
        });
      }
      // Sells consume lots per the selected method and record the
      // realised gain/loss from the consumed lots, not the average.
      // When no lots are known, the average cost is the fallback; when
      // no basis is known at all, no record is made (a gain of ~0
      // against the sale price would be invented data).
      const sellQuantity = Math.min(tx.quantity, entry.quantity);
      if (entry.hasBasis && sellQuantity > QTY_EPS) {
        const gainLoss =
          realizedGainForSale(entry.lots, sellQuantity, tx.price, lotSelection) ??
          (tx.price - entry.costBasisPerShare) * sellQuantity;
        const consumption = consumeLots(entry.lots, sellQuantity, tx.price, lotSelection);
        entry.lots = consumption.remainingLots;
        const dedupeKey = transactionDedupeKey(tx);
        realizedGains.push({
          id: 'rg-' + dedupeKey,
          symbol: tx.symbol,
          quantity: sellQuantity,
          salePrice: tx.price,
          proceeds: sellQuantity * tx.price,
          costBasis: sellQuantity * tx.price - gainLoss,
          gainLoss,
          date: tx.date,
          source: 'reconcile',
          dedupeKey,
        });
      } else {
        entry.lots = consumeLots(entry.lots, sellQuantity, tx.price, lotSelection).remainingLots;
      }
      entry.quantity = Math.max(0, entry.quantity - tx.quantity);
      entry.lastPrice = tx.price;
      if (entry.quantity <= QTY_EPS) entry.costBasisPerShare = 0;
      entry.source = 'transaction';
      correctedCashDelta += tx.quantity * tx.price - (tx.fees ?? 0);
    }
    holdings.set(tx.symbol, entry);
  }

  // --- Positions snapshot: authoritative for quantity / price -------------
  let corrected: CorrectedHolding[];
  const snapshot = external.positions;
  if (snapshot && snapshot.positions.length > 0) {
    const txCorrected = new Map(holdings);
    corrected = [];
    for (const pos of snapshot.positions) {
      const sym = normalizeSymbol(pos.symbol);
      const txEntry = txCorrected.get(sym);
      if (txEntry) {
        if (Math.abs(txEntry.quantity - pos.quantity) > QTY_EPS) {
          positionMismatches.push({
            symbol: sym, field: 'quantity', expected: txEntry.quantity, actual: pos.quantity,
            reason: 'Snapshot holds ' + pos.quantity + ' shares of ' + sym + ' but transactions imply ' + txEntry.quantity + '.',
          });
        }
        if (pos.lastPrice > 0 && txEntry.lastPrice > 0 && Math.abs(txEntry.lastPrice - pos.lastPrice) / txEntry.lastPrice > PRICE_TOLERANCE) {
          positionMismatches.push({
            symbol: sym, field: 'price', expected: txEntry.lastPrice, actual: pos.lastPrice,
            reason: 'Snapshot price $' + pos.lastPrice.toFixed(2) + ' differs from last transaction price $' + txEntry.lastPrice.toFixed(2) + '.',
          });
        }
      } else {
        positionMismatches.push({
          symbol: sym, field: 'unexpected', expected: 0, actual: pos.quantity,
          reason: 'Snapshot holds ' + pos.quantity + ' shares of ' + sym + ' that no expected holding or transaction explains.',
        });
      }
      const costBasisPerShare = txEntry?.costBasisPerShare ?? pos.costBasis ?? pos.lastPrice;
      // Lots follow the transactions when they explain the snapshot
      // quantity; otherwise the snapshot's own lots, else one lot
      // synthesised from the (average) cost basis. A snapshot quantity
      // the lots cannot explain falls back to the average lot so the
      // basis stays right even when lot detail is lost.
      let lots: import('../types/rebalance.js').TaxLot[] | undefined;
      const txLots = txEntry?.lots ?? [];
      if (txEntry && Math.abs(lotsTotalQuantity(txLots) - pos.quantity) <= QTY_EPS && txLots.length > 0) {
        lots = txLots;
      } else if (pos.lots && pos.lots.length > 0 && Math.abs(lotsTotalQuantity(pos.lots) - pos.quantity) <= QTY_EPS) {
        lots = pos.lots;
      } else if (pos.quantity > QTY_EPS) {
        // One lot at the average basis: the snapshot quantity is not
        // explained by any lot list, so lot detail is dropped rather
        // than carried at the wrong quantity.
        const lot: import('../types/rebalance.js').TaxLot = {
          symbol: sym,
          quantity: pos.quantity,
          costBasisPerShare,
        };
        lots = [lot];
      }
      corrected.push({
        symbol: sym,
        quantity: pos.quantity,
        lastPrice: pos.lastPrice,
        currentValue: pos.currentValue ?? pos.quantity * pos.lastPrice,
        costBasisPerShare,
        costBasisTotal: costBasisPerShare * pos.quantity,
        lots,
        source: 'snapshot',
      });
      txCorrected.delete(sym);
    }
    for (const [sym, entry] of txCorrected) {
      if (entry.quantity > QTY_EPS) {
        positionMismatches.push({
          symbol: sym, field: 'missing', expected: entry.quantity, actual: 0,
          reason: 'Expected / transaction-corrected holding of ' + entry.quantity + ' shares of ' + sym + ' is absent from the snapshot.',
        });
      }
    }
  } else {
    corrected = [...holdings.entries()]
      .filter(([, e]) => e.quantity > QTY_EPS)
      .map(([symbol, e]) => ({
        symbol,
        quantity: e.quantity,
        lastPrice: e.lastPrice,
        currentValue: e.quantity * e.lastPrice,
        costBasisPerShare: e.costBasisPerShare,
        costBasisTotal: e.costBasisPerShare * e.quantity,
        lots: e.lots.length > 0 ? e.lots : undefined,
        source: e.source,
      }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
  }

  const summary = {
    matched: txMatches.filter((m) => m.status === 'matched').length,
    partial: txMatches.filter((m) => m.status === 'partial').length,
    unplanned: txMatches.filter((m) => m.status === 'unplanned').length,
    missing: plannedMatches.filter((m) => m.status === 'missing').length,
    mismatched: positionMismatches.length,
  };
  return {
    generatedAt: new Date().toISOString(),
    sourceName,
    transactions: txMatches,
    planned: plannedMatches,
    positionMismatches,
    correctedHoldings: corrected,
    correctedCashDelta,
    realizedGains,
    summary,
    alreadyAppliedKeys,
    newTransactions,
    appliedKeys: newTransactions.map((tx) => transactionDedupeKey(tx)),
  };
}

export function reconcileWithSnapshot(
  snapshot: AccountSnapshot,
  expected: ReconcileExpected,
  options: ReconcileOptions & { transactions?: ExternalTransaction[] } = {},
): ReconciliationReport {
  const positions = snapshot.positions ?? [];
  if (positions.length === 0) {
    throw new Error(
      `Live snapshot from ${snapshot.brokerName} is empty: it has no positions to reconcile against, so nothing was marked as reconciled.`,
    );
  }
  const sourceName = 'Live snapshot (' + snapshot.brokerName + ')';
  if (expected.holdings.length === 0) {
    // BYOE has no local holdings yet: adopt the live snapshot as the
    // baseline instead of flagging every live position as unplanned.
    const baseline = reconcile(
      { holdings: positions, plannedTrades: expected.plannedTrades },
      { transactions: options.transactions ?? [], positions: snapshot, sourceName },
      options,
    );
    return { ...baseline, baselineAdopted: true };
  }
  return reconcile(
    expected,
    { transactions: options.transactions ?? [], positions: snapshot, sourceName },
    options,
  );
}

/**
 * Reconcile against a live snapshot from a connected MCP registry server.
 * The caller supplies the adapter (in the app this is the active broker's
 * adapter via getMcpAdapter); no sign-in happens here and no trade is placed.
 */
export async function reconcileWithLiveSnapshot(
  adapter: Pick<IBrokerAdapter, 'fetchSnapshot'>,
  expected: ReconcileExpected,
  options: ReconcileOptions & { transactions?: ExternalTransaction[] } = {},
): Promise<ReconciliationReport> {
  const snapshot: AccountSnapshot = await adapter.fetchSnapshot();
  return reconcileWithSnapshot(snapshot, expected, options);
}
