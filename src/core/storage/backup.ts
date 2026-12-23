/**
 * Backup and restore.
 *
 * A backup is a versioned JSON document:
 *
 *   {
 *     "format": "uptier-byoe-backup",
 *     "version": 1,
 *     "exportedAt": "<ISO timestamp>",
 *     "app": "uptier-byoe",
 *     "tables": { orders, fills, plans, snapshots, costBasis },
 *     "localState": { ... }           // recipes, broker accounts, settings
 *   }
 *
 * Backups are deliberately plaintext: the trade log is the user's own
 * record and must stay readable without the app. They contain no broker
 * credentials, OAuth tokens, or environment variables — those live only in
 * the OS keychain (Electron safeStorage) or the MCP env vault and are never
 * exported. Treat a backup file like any other personal financial record:
 * keep it somewhere only you can read it.
 *
 * Restore is strict: every nested object is schema-validated and rebuilt
 * from known fields only, so a crafted backup cannot inject arbitrary local
 * state. Broker accounts are re-validated against the same rules as a new
 * registration (https endpoints, allowlisted stdio commands), and any key
 * the app does not recognise — including a top-level `mcpServers` key — is
 * dropped, never restored. Files larger than MAX_BACKUP_BYTES are rejected
 * before parsing.
 */
import type { ExcessPendingOrder, OrderFill, PlacedOrder } from '../types/orders.js';
import type {
  AssetDrift,
  LotSelectionMethod,
  PlannedTrade,
  RealizedGainRecord,
  RebalancePlan,
  TaxLot,
  WashSaleDecision,
} from '../types/rebalance.js';
import type { AccountSnapshot, CashSweepFund, PositionHolding } from '../types/portfolio.js';
import type { BrokerConnectionConfig } from '../types/broker.js';
import type { AssetWeight, DirectIndexConfig, EtfBlendConfig, Recipe } from '../types/recipe.js';
import type { Sleeve } from '../types/sleeve.js';
import type { AppStateData } from './localStore.js';

export const BACKUP_FORMAT = 'uptier-byoe-backup';
export const BACKUP_VERSION = 1;

/**
 * Backups larger than this are rejected before parsing, so a crafted file
 * cannot exhaust memory in JSON.parse. The limit is the documented
 * 100 MB (README): the renderer restore validator here and the main
 * process file-dialog cap are kept at the same value, so a backup the
 * docs say is acceptable is accepted at every layer.
 */
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;

export const BACKUP_PLAINTEXT_WARNING =
  'Backups are plaintext and contain your trade history. ' +
  'They never include broker credentials, OAuth tokens, or environment variables. ' +
  'Store the file somewhere only you can read it.';

/** The trade-log tables a backup carries. */
export interface BackupTables {
  orders: PlacedOrder[];
  fills: OrderFill[];
  plans: RebalancePlan[];
  snapshots: Array<{ brokerServerId: string; snapshot: AccountSnapshot }>;
  costBasis: Record<string, number>;
}

export interface BackupData {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  app: 'uptier-byoe';
  tables: BackupTables;
  localState: AppStateData;
}

export interface BackupSummary {
  exportedAt: string;
  orders: number;
  fills: number;
  plans: number;
  snapshots: number;
  costBasisEntries: number;
  recipes: number;
  brokerAccounts: number;
}

export function buildBackupData(
  tables: BackupTables,
  localState: AppStateData,
  exportedAt: string = new Date().toISOString(),
): BackupData {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    app: 'uptier-byoe',
    tables,
    localState,
  };
}

export function serializeBackup(data: BackupData): string {
  return JSON.stringify(data, null, 2);
}

export function summarizeBackup(data: BackupData): BackupSummary {
  return {
    exportedAt: data.exportedAt,
    orders: data.tables.orders.length,
    fills: data.tables.fills.length,
    plans: data.tables.plans.length,
    snapshots: data.tables.snapshots.length,
    costBasisEntries: Object.keys(data.tables.costBasis).length,
    recipes: data.localState.recipes.length,
    brokerAccounts: data.localState.brokerAccounts.length,
  };
}

export function formatBackupSummary(summary: BackupSummary): string {
  return [
    `Exported ${summary.exportedAt}`,
    `${summary.orders} order(s), ${summary.fills} fill(s), ${summary.plans} rebalance plan(s)`,
    `${summary.snapshots} snapshot(s), ${summary.costBasisEntries} cost-basis entr(ies)`,
    `${summary.recipes} recipe(s), ${summary.brokerAccounts} broker registration(s)`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Validation. `parseBackup` throws a plain Error with a human-readable reason
// for anything that is not a backup this version of the app wrote. Restore
// validates first and only then touches the database, so a bad file can
// never half-restore. Every validator rebuilds a clean object from known
// fields only; unknown keys are dropped, never carried into the restored
// state. A field that is present but has the wrong type always fails —
// restore never guesses.
// ---------------------------------------------------------------------------
function fail(reason: string): never {
  throw new Error(`Invalid backup file: ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${what} must be an object`);
  return value;
}

function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) fail(`${what} must be an array`);
  return value;
}

function asString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(`${what} must be a non-empty string`);
  return value;
}

function asOptionalString(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  return asString(value, what);
}

function asFiniteNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${what} must be a number`);
  return value;
}

function asOptionalNumber(value: unknown, what: string): number | null {
  if (value === null || value === undefined) return null;
  return asFiniteNumber(value, what);
}

function asBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') fail(`${what} must be a boolean`);
  return value;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    fail(`${what} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

/** An array whose every entry must be a string. */
function asStringArray(value: unknown, what: string): string[] {
  return asArray(value, what).map((entry, i) => asString(entry, `${what}[${i}]`));
}

/** An optional finite number: absent or null restores as undefined. */
function asOptionalFiniteNumber(value: unknown, what: string): number | undefined {
  if (value === null || value === undefined) return undefined;
  return asFiniteNumber(value, what);
}

/** An optional string: absent or null restores as undefined. */
function asOptionalStringValue(value: unknown, what: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  return asString(value, what);
}

/** An optional boolean: absent or null restores as undefined. */
function asOptionalBooleanValue(value: unknown, what: string): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  return asBoolean(value, what);
}

/** An optional enum value: absent or null restores as undefined. */
function asOptionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  what: string,
): T | undefined {
  if (value === null || value === undefined) return undefined;
  return asEnum(value, allowed, what);
}

/**
 * Recursively copy a plain JSON value, failing on anything that is not JSON
 * data or nested too deeply. Used for the history/report records restore
 * does not interpret (reconciliation history, drift checks, recent
 * purchases): their structure is preserved, but no value can smuggle in a
 * non-JSON payload.
 */
function sanitizeJsonValue(value: unknown, what: string, depth = 0): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`${what} must be a finite number`);
    return value;
  }
  if (depth >= 10) fail(`${what} is nested too deeply`);
  if (Array.isArray(value)) {
    return value.map((entry, i) => sanitizeJsonValue(entry, `${what}[${i}]`, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeJsonValue(entry, `${what}.${key}`, depth + 1);
    }
    return out;
  }
  fail(`${what} is not valid JSON data`);
}

const ORDER_STATUSES = [
  'planned',
  'placed',
  'pending',
  'partially-filled',
  'filled',
  'cancelled',
  'expired',
  'failed',
] as const;

function validateOrder(value: unknown, index: number): PlacedOrder {
  const row = asRecord(value, `orders[${index}]`);
  return {
    id: asString(row.id, `orders[${index}].id`),
    brokerOrderId: asOptionalString(row.brokerOrderId, `orders[${index}].brokerOrderId`),
    symbol: asString(row.symbol, `orders[${index}].symbol`),
    side: asEnum(row.side, ['BUY', 'SELL'], `orders[${index}].side`),
    orderType: asEnum(row.orderType, ['market', 'limit'], `orders[${index}].orderType`),
    quantity: asFiniteNumber(row.quantity, `orders[${index}].quantity`),
    filledQuantity: asFiniteNumber(row.filledQuantity, `orders[${index}].filledQuantity`),
    limitPrice: asOptionalNumber(row.limitPrice, `orders[${index}].limitPrice`),
    status: asEnum(row.status, ORDER_STATUSES, `orders[${index}].status`),
    origin: asEnum(row.origin, ['byoe', 'external'], `orders[${index}].origin`),
    dryRun: asBoolean(row.dryRun, `orders[${index}].dryRun`),
    brokerServerId: asOptionalString(row.brokerServerId, `orders[${index}].brokerServerId`),
    planId: asOptionalString(row.planId, `orders[${index}].planId`),
    placedAt: asString(row.placedAt, `orders[${index}].placedAt`),
    updatedAt: asString(row.updatedAt, `orders[${index}].updatedAt`),
    expiresAt: asOptionalString(row.expiresAt, `orders[${index}].expiresAt`),
    note: asOptionalString(row.note, `orders[${index}].note`),
  };
}

function validateFill(value: unknown, index: number): OrderFill {
  const row = asRecord(value, `fills[${index}]`);
  return {
    id: asString(row.id, `fills[${index}].id`),
    orderId: asString(row.orderId, `fills[${index}].orderId`),
    brokerOrderId: asOptionalString(row.brokerOrderId, `fills[${index}].brokerOrderId`),
    symbol: asString(row.symbol, `fills[${index}].symbol`),
    side: asEnum(row.side, ['BUY', 'SELL'], `fills[${index}].side`),
    quantity: asFiniteNumber(row.quantity, `fills[${index}].quantity`),
    price: asOptionalNumber(row.price, `fills[${index}].price`),
    filledAt: asString(row.filledAt, `fills[${index}].filledAt`),
  };
}

function validateAssetDrift(value: unknown, label: string): AssetDrift {
  const row = asRecord(value, label);
  return {
    symbol: asString(row.symbol, `${label}.symbol`),
    targetWeight: asFiniteNumber(row.targetWeight, `${label}.targetWeight`),
    actualWeight: asFiniteNumber(row.actualWeight, `${label}.actualWeight`),
    driftPercent: asFiniteNumber(row.driftPercent, `${label}.driftPercent`),
    targetValue: asFiniteNumber(row.targetValue, `${label}.targetValue`),
    currentValue: asFiniteNumber(row.currentValue, `${label}.currentValue`),
    deltaValue: asFiniteNumber(row.deltaValue, `${label}.deltaValue`),
    exceedsThreshold: asBoolean(row.exceedsThreshold, `${label}.exceedsThreshold`),
    currentQuantity: asFiniteNumber(row.currentQuantity, `${label}.currentQuantity`),
    lastPrice: asFiniteNumber(row.lastPrice, `${label}.lastPrice`),
    isExcluded: asBoolean(row.isExcluded, `${label}.isExcluded`),
  };
}

function validatePlannedTrade(value: unknown, label: string): PlannedTrade {
  const row = asRecord(value, label);
  const shares = asFiniteNumber(row.shares, `${label}.shares`);
  if (shares <= 0) fail(`${label}.shares must be greater than zero`);
  const notionalValue = asFiniteNumber(row.notionalValue, `${label}.notionalValue`);
  if (notionalValue < 0) fail(`${label}.notionalValue must be zero or greater`);
  const estimatedPrice = asFiniteNumber(row.estimatedPrice, `${label}.estimatedPrice`);
  if (estimatedPrice < 0) fail(`${label}.estimatedPrice must be zero or greater`);
  const trade: PlannedTrade = {
    id: asString(row.id, `${label}.id`),
    symbol: asString(row.symbol, `${label}.symbol`),
    side: asEnum(row.side, ['BUY', 'SELL'], `${label}.side`),
    shares,
    notionalValue,
    estimatedPrice,
    currentWeight: asFiniteNumber(row.currentWeight, `${label}.currentWeight`),
    projectedWeight: asFiniteNumber(row.projectedWeight, `${label}.projectedWeight`),
    reason: asString(row.reason, `${label}.reason`),
    isFractional: asBoolean(row.isFractional, `${label}.isFractional`),
    status: asEnum(
      row.status,
      ['PENDING', 'EXECUTING', 'FILLED', 'SKIPPED', 'MANUAL_DONE'],
      `${label}.status`,
    ),
  };
  const orderType = asOptionalEnum(row.orderType, ['market', 'limit'], `${label}.orderType`);
  if (orderType !== undefined) trade.orderType = orderType;
  const limitPrice = asOptionalFiniteNumber(row.limitPrice, `${label}.limitPrice`);
  if (limitPrice !== undefined) {
    if (limitPrice <= 0) fail(`${label}.limitPrice must be greater than zero`);
    trade.limitPrice = limitPrice;
  }
  return trade;
}

function validateWashSaleDecision(value: unknown, label: string): WashSaleDecision {
  const row = asRecord(value, label);
  const decision: WashSaleDecision = {
    tradeId: asString(row.tradeId, `${label}.tradeId`),
    symbol: asString(row.symbol, `${label}.symbol`),
    side: asEnum(row.side, ['SELL', 'BUY'], `${label}.side`),
    action: asEnum(
      row.action,
      ['blocked', 'flagged', 'replaced', 'allowed'],
      `${label}.action`,
    ),
    reason: asString(row.reason, `${label}.reason`),
  };
  const lossAmount = asOptionalFiniteNumber(row.lossAmount, `${label}.lossAmount`);
  if (lossAmount !== undefined) decision.lossAmount = lossAmount;
  const purchaseDate = asOptionalStringValue(row.purchaseDate, `${label}.purchaseDate`);
  if (purchaseDate !== undefined) decision.purchaseDate = purchaseDate;
  const replacementSymbol = asOptionalStringValue(row.replacementSymbol, `${label}.replacementSymbol`);
  if (replacementSymbol !== undefined) decision.replacementSymbol = replacementSymbol;
  const replacementTradeId = asOptionalStringValue(
    row.replacementTradeId,
    `${label}.replacementTradeId`,
  );
  if (replacementTradeId !== undefined) decision.replacementTradeId = replacementTradeId;
  return decision;
}

function validateExcessPendingOrder(value: unknown, label: string): ExcessPendingOrder {
  const row = asRecord(value, label);
  const pendingQuantity = asFiniteNumber(row.pendingQuantity, `${label}.pendingQuantity`);
  if (pendingQuantity < 0) fail(`${label}.pendingQuantity must be zero or greater`);
  const excessQuantity = asFiniteNumber(row.excessQuantity, `${label}.excessQuantity`);
  if (excessQuantity < 0) fail(`${label}.excessQuantity must be zero or greater`);
  return {
    symbol: asString(row.symbol, `${label}.symbol`),
    side: asEnum(row.side, ['BUY', 'SELL'], `${label}.side`),
    pendingQuantity,
    excessQuantity,
    brokerOrderId: asOptionalString(row.brokerOrderId, `${label}.brokerOrderId`),
    reason: asString(row.reason, `${label}.reason`),
  };
}

function validatePlan(value: unknown, index: number): RebalancePlan {
  const label = `plans[${index}]`;
  const row = asRecord(value, label);
  const plan: RebalancePlan = {
    id: asString(row.id, `${label}.id`),
    timestamp: asString(row.timestamp, `${label}.timestamp`),
    mode: asEnum(row.mode, ['tax-smart', 'full', 'cash-flow-first'], `${label}.mode`),
    driftThresholdPercent: asFiniteNumber(row.driftThresholdPercent, `${label}.driftThresholdPercent`),
    cashBufferPercent: asFiniteNumber(row.cashBufferPercent, `${label}.cashBufferPercent`),
    totalAccountValue: asFiniteNumber(row.totalAccountValue, `${label}.totalAccountValue`),
    reservedCashBuffer: asFiniteNumber(row.reservedCashBuffer, `${label}.reservedCashBuffer`),
    availableCashToDeploy: asFiniteNumber(row.availableCashToDeploy, `${label}.availableCashToDeploy`),
    drifts: asArray(row.drifts, `${label}.drifts`).map((drift, i) =>
      validateAssetDrift(drift, `${label}.drifts[${i}]`),
    ),
    trades: asArray(row.trades, `${label}.trades`).map((trade, i) =>
      validatePlannedTrade(trade, `${label}.trades[${i}]`),
    ),
    sellOrders: asArray(row.sellOrders, `${label}.sellOrders`).map((trade, i) =>
      validatePlannedTrade(trade, `${label}.sellOrders[${i}]`),
    ),
    buyOrders: asArray(row.buyOrders, `${label}.buyOrders`).map((trade, i) =>
      validatePlannedTrade(trade, `${label}.buyOrders[${i}]`),
    ),
    projectedResidualCash: asFiniteNumber(row.projectedResidualCash, `${label}.projectedResidualCash`),
    maxDriftPercent: asFiniteNumber(row.maxDriftPercent, `${label}.maxDriftPercent`),
    isBalanced: asBoolean(row.isBalanced, `${label}.isBalanced`),
  };
  if (row.washSaleDecisions !== undefined) {
    plan.washSaleDecisions = asArray(row.washSaleDecisions, `${label}.washSaleDecisions`).map((entry, i) =>
      validateWashSaleDecision(entry, `${label}.washSaleDecisions[${i}]`),
    );
  }
  if (row.blockedTrades !== undefined) {
    plan.blockedTrades = asArray(row.blockedTrades, `${label}.blockedTrades`).map((entry, i) =>
      validatePlannedTrade(entry, `${label}.blockedTrades[${i}]`),
    );
  }
  if (row.pendingOrdersApplied !== undefined) {
    plan.pendingOrdersApplied = asStringArray(row.pendingOrdersApplied, `${label}.pendingOrdersApplied`);
  }
  if (row.excessPending !== undefined) {
    plan.excessPending = asArray(row.excessPending, `${label}.excessPending`).map((entry, i) =>
      validateExcessPendingOrder(entry, `${label}.excessPending[${i}]`),
    );
  }
  return plan;
}

/** One tax lot on a position. Lots whose symbol does not match the position are dropped as corrupt. */
function validateTaxLot(value: unknown, label: string): TaxLot {
  const row = asRecord(value, label);
  const lot: TaxLot = {
    symbol: asString(row.symbol, `${label}.symbol`),
    quantity: asFiniteNumber(row.quantity, `${label}.quantity`),
    costBasisPerShare: asFiniteNumber(row.costBasisPerShare, `${label}.costBasisPerShare`),
  };
  if (lot.quantity <= 0) fail(`${label}.quantity must be positive`);
  if (lot.costBasisPerShare < 0) fail(`${label}.costBasisPerShare must not be negative`);
  const purchaseDate = asOptionalStringValue(row.purchaseDate, `${label}.purchaseDate`);
  if (purchaseDate !== undefined) lot.purchaseDate = purchaseDate;
  return lot;
}

function validateRealizedGain(value: unknown, index: number): RealizedGainRecord {
  const label = `localState.taxRealizedGains[${index}]`;
  const row = asRecord(value, label);
  const record: RealizedGainRecord = {
    id: asString(row.id, `${label}.id`),
    symbol: asString(row.symbol, `${label}.symbol`),
    quantity: asFiniteNumber(row.quantity, `${label}.quantity`),
    salePrice: asFiniteNumber(row.salePrice, `${label}.salePrice`),
    proceeds: asFiniteNumber(row.proceeds, `${label}.proceeds`),
    costBasis: asFiniteNumber(row.costBasis, `${label}.costBasis`),
    gainLoss: asFiniteNumber(row.gainLoss, `${label}.gainLoss`),
    date: asString(row.date, `${label}.date`),
    source: 'reconcile',
  };
  const dedupeKey = asOptionalStringValue(row.dedupeKey, `${label}.dedupeKey`);
  if (dedupeKey !== undefined) record.dedupeKey = dedupeKey;
  return record;
}

function validatePosition(value: unknown, label: string): PositionHolding {
  const row = asRecord(value, label);
  const position: PositionHolding = {
    symbol: asString(row.symbol, `${label}.symbol`),
    quantity: asFiniteNumber(row.quantity, `${label}.quantity`),
    lastPrice: asFiniteNumber(row.lastPrice, `${label}.lastPrice`),
    currentValue: asFiniteNumber(row.currentValue, `${label}.currentValue`),
  };
  const costBasis = asOptionalFiniteNumber(row.costBasis, `${label}.costBasis`);
  if (costBasis !== undefined) position.costBasis = costBasis;
  const unrealizedGainLoss = asOptionalFiniteNumber(row.unrealizedGainLoss, `${label}.unrealizedGainLoss`);
  if (unrealizedGainLoss !== undefined) position.unrealizedGainLoss = unrealizedGainLoss;
  const unrealizedGainLossPercent = asOptionalFiniteNumber(
    row.unrealizedGainLossPercent,
    `${label}.unrealizedGainLossPercent`,
  );
  if (unrealizedGainLossPercent !== undefined) {
    position.unrealizedGainLossPercent = unrealizedGainLossPercent;
  }
  const isCashEquivalent = asOptionalBooleanValue(row.isCashEquivalent, `${label}.isCashEquivalent`);
  if (isCashEquivalent !== undefined) position.isCashEquivalent = isCashEquivalent;
  if (row.lots !== undefined) {
    const lots = asArray(row.lots, `${label}.lots`)
      .map((lot, i) => validateTaxLot(lot, `${label}.lots[${i}]`))
      .filter((lot) => lot.symbol.toUpperCase() === position.symbol.toUpperCase());
    if (lots.length > 0) position.lots = lots;
  }
  return position;
}

function validateCashSweepFund(value: unknown, label: string): CashSweepFund {
  const row = asRecord(value, label);
  return {
    symbol: asString(row.symbol, `${label}.symbol`),
    name: asString(row.name, `${label}.name`),
    balance: asFiniteNumber(row.balance, `${label}.balance`),
  };
}

function validateSnapshotObject(value: unknown, label: string): AccountSnapshot {
  const row = asRecord(value, label);
  // The cash and sweep fields are required by the snapshot type, but older
  // backups may predate them; a missing field restores as its zero value
  // rather than failing the whole restore.
  const snapshot: AccountSnapshot = {
    accountId: asString(row.accountId, `${label}.accountId`),
    brokerName: row.brokerName === undefined ? '' : asString(row.brokerName, `${label}.brokerName`),
    settledCash:
      row.settledCash === undefined ? 0 : asFiniteNumber(row.settledCash, `${label}.settledCash`),
    unsettledCash:
      row.unsettledCash === undefined
        ? 0
        : asFiniteNumber(row.unsettledCash, `${label}.unsettledCash`),
    cashSweeps:
      row.cashSweeps === undefined
        ? []
        : asArray(row.cashSweeps, `${label}.cashSweeps`).map((fund, i) =>
            validateCashSweepFund(fund, `${label}.cashSweeps[${i}]`),
          ),
    positions: asArray(row.positions, `${label}.positions`).map((position, i) =>
      validatePosition(position, `${label}.positions[${i}]`),
    ),
    totalCash: row.totalCash === undefined ? 0 : asFiniteNumber(row.totalCash, `${label}.totalCash`),
    totalInvestedEquity:
      row.totalInvestedEquity === undefined
        ? 0
        : asFiniteNumber(row.totalInvestedEquity, `${label}.totalInvestedEquity`),
    totalAccountValue: asFiniteNumber(row.totalAccountValue, `${label}.totalAccountValue`),
    lastUpdated: asString(row.lastUpdated, `${label}.lastUpdated`),
  };
  const accountType = asOptionalEnum(
    row.accountType,
    ['Individual', 'Roth IRA', 'Traditional IRA', 'Taxable'],
    `${label}.accountType`,
  );
  if (accountType !== undefined) snapshot.accountType = accountType;
  return snapshot;
}

function validateSnapshotEntry(
  value: unknown,
  index: number,
): { brokerServerId: string; snapshot: AccountSnapshot } {
  const label = `snapshots[${index}]`;
  const row = asRecord(value, label);
  return {
    brokerServerId: asString(row.brokerServerId, `${label}.brokerServerId`),
    snapshot: validateSnapshotObject(row.snapshot, `${label}.snapshot`),
  };
}

function validateCostBasis(value: unknown): Record<string, number> {
  const row = asRecord(value, 'tables.costBasis');
  const out: Record<string, number> = {};
  for (const [symbol, perShare] of Object.entries(row)) {
    if (typeof perShare !== 'number' || !Number.isFinite(perShare) || perShare < 0) {
      fail(`tables.costBasis.${symbol} must be a non-negative number`);
    }
    out[symbol] = perShare;
  }
  return out;
}

export function validateBackupTables(value: unknown): BackupTables {
  const tables = asRecord(value, 'tables');
  return {
    orders: asArray(tables.orders, 'tables.orders').map(validateOrder),
    fills: asArray(tables.fills, 'tables.fills').map(validateFill),
    plans: asArray(tables.plans, 'tables.plans').map(validatePlan),
    snapshots: asArray(tables.snapshots, 'tables.snapshots').map(validateSnapshotEntry),
    costBasis: validateCostBasis(tables.costBasis),
  };
}

/**
 * The same endpoint rule as MCP server registration: https, or http only for
 * loopback. A backup must never smuggle in a plain-http remote broker
 * endpoint.
 */
function validateEndpointUrl(value: unknown, label: string): string {
  const url = asString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    fail(`${label} is not a valid URL`);
  }
  if (parsed.protocol === 'https:') return url;
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]')
  ) {
    return url;
  }
  fail(`${label} must use https:// (http:// is allowed only for localhost)`);
}

/** The launchers a restored stdio broker may use. Mirrors electron/stdioMcp.ts. */
const ALLOWED_STDIO_COMMANDS = ['uvx', 'uv', 'npx', 'node', 'python3', 'python'] as const;

/**
 * Characters that must never appear in a restored stdio argument. The list
 * mirrors the live validator in electron/stdioMcp.ts (which also rejects
 * whitespace); it is duplicated here so core/storage stays Electron-free.
 */
const FORBIDDEN_STDIO_ARG_CHARS = new Set([
  ';',
  String.fromCharCode(36), // $
  String.fromCharCode(92), // backslash
  '|',
  '&',
  '<',
  '>',
  '`',
  '"',
  "'",
  '(',
  ')',
  '{',
  '}',
]);

function validateStdioArgs(value: unknown, label: string): string[] {
  return asArray(value, label).map((arg, i) => {
    if (typeof arg !== 'string' || arg.length === 0) {
      fail(`${label}[${i}] must be a non-empty string`);
    }
    for (const ch of arg) {
      if (ch <= ' ' || FORBIDDEN_STDIO_ARG_CHARS.has(ch)) {
        fail(`${label}[${i}] contains characters that are not allowed`);
      }
    }
    return arg;
  });
}

/**
 * Re-validate a broker account exactly as a new registration is validated:
 * the endpoint must be https (or http loopback), a stdio command must be an
 * allowlisted launcher with safe arguments, and a csv-fallback account must
 * not carry any server fields at all. A crafted backup therefore cannot
 * inject an arbitrary command or a plain-http broker.
 */
function validateBrokerAccount(value: unknown, index: number): BrokerConnectionConfig {
  const label = `localState.brokerAccounts[${index}]`;
  const row = asRecord(value, label);
  const type = asEnum(row.type, ['mcp', 'csv-fallback'], `${label}.type`);
  const account: BrokerConnectionConfig = {
    id: asString(row.id, `${label}.id`),
    name: asString(row.name, `${label}.name`),
    type,
    supportsFractional: asBoolean(row.supportsFractional, `${label}.supportsFractional`),
    isActive: asBoolean(row.isActive, `${label}.isActive`),
  };
  if (type === 'csv-fallback') {
    // A csv-fallback account is a local file reader: it must never carry a
    // transport, endpoint, or command. Anything else is a crafted entry.
    for (const key of ['transport', 'endpointUrl', 'command', 'args'] as const) {
      if (row[key] !== undefined) {
        fail(`${label} must not carry ${key} for a csv-fallback account`);
      }
    }
  } else {
    const transport = asOptionalEnum(
      row.transport,
      ['streamable-http', 'sse', 'stdio'],
      `${label}.transport`,
    );
    if (transport !== undefined) account.transport = transport;
    if (transport === 'stdio') {
      if (row.endpointUrl !== undefined) {
        fail(`${label} must not carry endpointUrl for a stdio server`);
      }
      const command = asString(row.command, `${label}.command`);
      if (!(ALLOWED_STDIO_COMMANDS as readonly string[]).includes(command)) {
        fail(`${label}.command is not allowed`);
      }
      account.command = command;
      if (row.args !== undefined) account.args = validateStdioArgs(row.args, `${label}.args`);
    } else if (transport === 'streamable-http' || transport === 'sse') {
      if (row.command !== undefined || row.args !== undefined) {
        fail(`${label} must not carry command or args for an HTTP/SSE server`);
      }
      account.endpointUrl = validateEndpointUrl(row.endpointUrl, `${label}.endpointUrl`);
    } else {
      // No transport recorded (older backups): validate whichever fields
      // are present instead of assuming one.
      if (row.endpointUrl !== undefined) {
        account.endpointUrl = validateEndpointUrl(row.endpointUrl, `${label}.endpointUrl`);
      }
      if (row.command !== undefined) {
        const command = asString(row.command, `${label}.command`);
        if (!(ALLOWED_STDIO_COMMANDS as readonly string[]).includes(command)) {
          fail(`${label}.command is not allowed`);
        }
        account.command = command;
      }
      if (row.args !== undefined) account.args = validateStdioArgs(row.args, `${label}.args`);
    }
  }
  const accountFilter = asOptionalStringValue(row.accountFilter, `${label}.accountFilter`);
  if (accountFilter !== undefined) account.accountFilter = accountFilter;
  const notes = asOptionalStringValue(row.notes, `${label}.notes`);
  if (notes !== undefined) account.notes = notes;
  const requiresAuth = asOptionalBooleanValue(row.requiresAuth, `${label}.requiresAuth`);
  if (requiresAuth !== undefined) account.requiresAuth = requiresAuth;
  const dryRun = asOptionalBooleanValue(row.dryRun, `${label}.dryRun`);
  if (dryRun !== undefined) account.dryRun = dryRun;
  const tradingConfirmed = asOptionalBooleanValue(row.tradingConfirmed, `${label}.tradingConfirmed`);
  if (tradingConfirmed !== undefined) account.tradingConfirmed = tradingConfirmed;
  const tradingMode = asOptionalEnum(row.tradingMode, ['paper', 'live'], `${label}.tradingMode`);
  if (tradingMode !== undefined) account.tradingMode = tradingMode;
  // Nullable sync fields: absent means "never synced", which restores as null.
  account.lastSyncAt = asOptionalString(row.lastSyncAt, `${label}.lastSyncAt`);
  account.lastSyncError = asOptionalString(row.lastSyncError, `${label}.lastSyncError`);
  account.lastSnapshotAccountId = asOptionalString(
    row.lastSnapshotAccountId,
    `${label}.lastSnapshotAccountId`,
  );
  account.lastSnapshotAccountName = asOptionalString(
    row.lastSnapshotAccountName,
    `${label}.lastSnapshotAccountName`,
  );
  if (row.discoveredOrderTools !== undefined) {
    account.discoveredOrderTools = asStringArray(
      row.discoveredOrderTools,
      `${label}.discoveredOrderTools`,
    );
  }
  const createdAt = asOptionalStringValue(row.createdAt, `${label}.createdAt`);
  if (createdAt !== undefined) account.createdAt = createdAt;
  const updatedAt = asOptionalStringValue(row.updatedAt, `${label}.updatedAt`);
  if (updatedAt !== undefined) account.updatedAt = updatedAt;
  const lastConnected = asOptionalStringValue(row.lastConnected, `${label}.lastConnected`);
  if (lastConnected !== undefined) account.lastConnected = lastConnected;
  const autoReconcileOnFirstConnect = asOptionalBooleanValue(
    row.autoReconcileOnFirstConnect,
    `${label}.autoReconcileOnFirstConnect`,
  );
  if (autoReconcileOnFirstConnect !== undefined) {
    account.autoReconcileOnFirstConnect = autoReconcileOnFirstConnect;
  }
  if (row.firstConnectReconcile !== undefined) {
    const firstConnect = asRecord(row.firstConnectReconcile, `${label}.firstConnectReconcile`);
    account.firstConnectReconcile = {
      status: asEnum(
        firstConnect.status,
        ['pending', 'ready', 'dismissed', 'applied', 'error', 'skipped'],
        `${label}.firstConnectReconcile.status`,
      ),
      at: asOptionalString(firstConnect.at, `${label}.firstConnectReconcile.at`),
      error: asOptionalString(firstConnect.error, `${label}.firstConnectReconcile.error`),
    };
  }
  return account;
}

function validateAssetWeight(value: unknown, label: string): AssetWeight {
  const row = asRecord(value, label);
  const weight: AssetWeight = {
    symbol: asString(row.symbol, `${label}.symbol`),
    weight: asFiniteNumber(row.weight, `${label}.weight`),
  };
  const name = asOptionalStringValue(row.name, `${label}.name`);
  if (name !== undefined) weight.name = name;
  const isExcluded = asOptionalBooleanValue(row.isExcluded, `${label}.isExcluded`);
  if (isExcluded !== undefined) weight.isExcluded = isExcluded;
  const sector = asOptionalStringValue(row.sector, `${label}.sector`);
  if (sector !== undefined) weight.sector = sector;
  return weight;
}

function validateMirror(value: unknown, label: string): EtfBlendConfig {
  const row = asRecord(value, label);
  const sources = asArray(row.sources, `${label}.sources`);
  if (sources.length === 0 || sources.length > 20) {
    fail(`${label}.sources must contain between 1 and 20 sources`);
  }
  const mirror: EtfBlendConfig = {
    sources: sources.map((entry, i) => {
      const srcLabel = `${label}.sources[${i}]`;
      const src = asRecord(entry, srcLabel);
      const holdings = asArray(src.holdings, `${srcLabel}.holdings`);
      if (holdings.length > 2000) fail(`${srcLabel}.holdings must contain at most 2000 holdings`);
      return {
        etfSymbol: asString(src.etfSymbol, `${srcLabel}.etfSymbol`),
        blendWeight: asFiniteNumber(src.blendWeight, `${srcLabel}.blendWeight`),
        asOfDate: asOptionalString(src.asOfDate, `${srcLabel}.asOfDate`),
        holdings: holdings.map((holding, j) => {
          const hLabel = `${srcLabel}.holdings[${j}]`;
          const h = asRecord(holding, hLabel);
          const name = asOptionalStringValue(h.name, `${hLabel}.name`);
          return {
            symbol: asString(h.symbol, `${hLabel}.symbol`),
            ...(name !== undefined ? { name } : {}),
            weight: asFiniteNumber(h.weight, `${hLabel}.weight`),
          };
        }),
      };
    }),
    excludeSymbols: asStringArray(row.excludeSymbols ?? [], `${label}.excludeSymbols`),
    normalizeWeights: asOptionalBooleanValue(row.normalizeWeights, `${label}.normalizeWeights`) ?? true,
  };
  const mirroredAt = asOptionalStringValue(row.mirroredAt, `${label}.mirroredAt`);
  if (mirroredAt !== undefined) mirror.mirroredAt = mirroredAt;
  const topNHoldings = asOptionalFiniteNumber(row.topNHoldings, `${label}.topNHoldings`);
  if (topNHoldings !== undefined) {
    if (!Number.isInteger(topNHoldings) || topNHoldings <= 0) {
      fail(`${label}.topNHoldings must be a positive integer`);
    }
    mirror.topNHoldings = topNHoldings;
  }
  return mirror;
}

function validateRecipe(value: unknown, index: number): Recipe {
  const label = `localState.recipes[${index}]`;
  const row = asRecord(value, label);
  const driftBand = asRecord(row.driftBand, `${label}.driftBand`);
  const cashBuffer = asRecord(row.cashBuffer, `${label}.cashBuffer`);
  const recipe: Recipe = {
    id: asString(row.id, `${label}.id`),
    name: asString(row.name, `${label}.name`),
    targetWeights: asArray(row.targetWeights, `${label}.targetWeights`).map((entry, i) =>
      validateAssetWeight(entry, `${label}.targetWeights[${i}]`),
    ),
    driftBand: {
      thresholdPercent: asFiniteNumber(driftBand.thresholdPercent, `${label}.driftBand.thresholdPercent`),
    },
    cashBuffer: {
      reservePercent: asFiniteNumber(cashBuffer.reservePercent, `${label}.cashBuffer.reservePercent`),
    },
    excludedHoldings: asStringArray(row.excludedHoldings, `${label}.excludedHoldings`),
    createdAt: asString(row.createdAt, `${label}.createdAt`),
    updatedAt: asString(row.updatedAt, `${label}.updatedAt`),
  };
  const description = asOptionalStringValue(row.description, `${label}.description`);
  if (description !== undefined) recipe.description = description;
  const templateId = asOptionalStringValue(row.templateId, `${label}.templateId`);
  if (templateId !== undefined) recipe.templateId = templateId;
  const importedAt = asOptionalStringValue(row.importedAt, `${label}.importedAt`);
  if (importedAt !== undefined) recipe.importedAt = importedAt;
  const minFloorDollars = asOptionalFiniteNumber(
    cashBuffer.minFloorDollars,
    `${label}.cashBuffer.minFloorDollars`,
  );
  if (minFloorDollars !== undefined) recipe.cashBuffer.minFloorDollars = minFloorDollars;
  if (row.mirror !== undefined) {
    recipe.mirror = validateMirror(row.mirror, `${label}.mirror`);
  }
  if (row.directIndex !== undefined) {
    const diLabel = `${label}.directIndex`;
    const di = asRecord(row.directIndex, diLabel);
    const directIndex: DirectIndexConfig = {
      etf: asString(di.etf, `${diLabel}.etf`),
      completionSymbol: asOptionalString(di.completionSymbol, `${diLabel}.completionSymbol`),
    };
    const lastRefreshedAt = asOptionalStringValue(di.lastRefreshedAt, `${diLabel}.lastRefreshedAt`);
    if (lastRefreshedAt !== undefined) directIndex.lastRefreshedAt = lastRefreshedAt;
    recipe.directIndex = directIndex;
  }
  if (row.etfSource !== undefined) {
    const source = asRecord(row.etfSource, `${label}.etfSource`);
    recipe.etfSource = {
      etfs: asStringArray(source.etfs, `${label}.etfSource.etfs`),
      fetchedAt: asString(source.fetchedAt, `${label}.etfSource.fetchedAt`),
      minWeightPercent: asFiniteNumber(source.minWeightPercent, `${label}.etfSource.minWeightPercent`),
      topN: source.topN === null ? null : asFiniteNumber(source.topN, `${label}.etfSource.topN`),
      trimmedCount: asFiniteNumber(source.trimmedCount, `${label}.etfSource.trimmedCount`),
      sources: asArray(source.sources, `${label}.etfSource.sources`).map((entry, i) => {
        const ref = asRecord(entry, `${label}.etfSource.sources[${i}]`);
        return {
          etf: asString(ref.etf, `${label}.etfSource.sources[${i}].etf`),
          sourceLabel: asString(ref.sourceLabel, `${label}.etfSource.sources[${i}].sourceLabel`),
          sourceUrl: asString(ref.sourceUrl, `${label}.etfSource.sources[${i}].sourceUrl`),
          asOfDate: asOptionalString(ref.asOfDate, `${label}.etfSource.sources[${i}].asOfDate`),
        };
      }),
      snapshots: asArray(source.snapshots, `${label}.etfSource.snapshots`).map((entry, i) => {
        const snap = asRecord(entry, `${label}.etfSource.snapshots[${i}]`);
        return {
          etf: asString(snap.etf, `${label}.etfSource.snapshots[${i}].etf`),
          sourceLabel: asString(snap.sourceLabel, `${label}.etfSource.snapshots[${i}].sourceLabel`),
          sourceUrl: asString(snap.sourceUrl, `${label}.etfSource.snapshots[${i}].sourceUrl`),
          asOfDate: asOptionalString(snap.asOfDate, `${label}.etfSource.snapshots[${i}].asOfDate`),
          fetchedAt: asString(snap.fetchedAt, `${label}.etfSource.snapshots[${i}].fetchedAt`),
          holdings: asArray(snap.holdings, `${label}.etfSource.snapshots[${i}].holdings`).map((holding, j) =>
            validateAssetWeight(holding, `${label}.etfSource.snapshots[${i}].holdings[${j}]`),
          ),
        };
      }),
    };
  }
  return recipe;
}

function validateSleeve(value: unknown, index: number): Sleeve {
  const label = `localState.sleeves[${index}]`;
  const row = asRecord(value, label);
  const allocationPercent = asFiniteNumber(row.allocationPercent, `${label}.allocationPercent`);
  if (allocationPercent < 0 || allocationPercent > 100) {
    fail(`${label}.allocationPercent must be between 0 and 100`);
  }
  const sleeve: Sleeve = {
    id: asString(row.id, `${label}.id`),
    name: asString(row.name, `${label}.name`),
    accountId: asString(row.accountId, `${label}.accountId`),
    brokerIds: asStringArray(row.brokerIds, `${label}.brokerIds`),
    targetWeights: asArray(row.targetWeights, `${label}.targetWeights`).map((entry, i) =>
      validateAssetWeight(entry, `${label}.targetWeights[${i}]`),
    ),
    allocationPercent,
    createdAt: asString(row.createdAt, `${label}.createdAt`),
    updatedAt: asString(row.updatedAt, `${label}.updatedAt`),
  };
  const recipeId = asOptionalStringValue(row.recipeId, `${label}.recipeId`);
  if (recipeId !== undefined) sleeve.recipeId = recipeId;
  if (row.driftBand !== undefined) {
    const driftBand = asRecord(row.driftBand, `${label}.driftBand`);
    sleeve.driftBand = {
      thresholdPercent: asFiniteNumber(driftBand.thresholdPercent, `${label}.driftBand.thresholdPercent`),
    };
  }
  if (row.cashBuffer !== undefined) {
    const cashBuffer = asRecord(row.cashBuffer, `${label}.cashBuffer`);
    const buffer: { reservePercent: number; minFloorDollars?: number } = {
      reservePercent: asFiniteNumber(cashBuffer.reservePercent, `${label}.cashBuffer.reservePercent`),
    };
    const minFloorDollars = asOptionalFiniteNumber(
      cashBuffer.minFloorDollars,
      `${label}.cashBuffer.minFloorDollars`,
    );
    if (minFloorDollars !== undefined) buffer.minFloorDollars = minFloorDollars;
    sleeve.cashBuffer = buffer;
  }
  return sleeve;
}

function validateLocalState(value: unknown): AppStateData {
  const state = asRecord(value, 'localState');
  const recipes = asArray(state.recipes, 'localState.recipes').map((recipe, i) =>
    validateRecipe(recipe, i),
  );
  const activeRecipeId = asOptionalString(state.activeRecipeId, 'localState.activeRecipeId');
  const brokerAccounts = asArray(state.brokerAccounts, 'localState.brokerAccounts').map((account, i) =>
    validateBrokerAccount(account, i),
  );
  const snapshots: Record<string, AccountSnapshot> = {};
  for (const [key, entry] of Object.entries(asRecord(state.snapshots, 'localState.snapshots'))) {
    snapshots[key] = validateSnapshotObject(entry, `localState.snapshots.${key}`);
  }
  const sleeves = asArray(state.sleeves, 'localState.sleeves').map((sleeve, i) =>
    validateSleeve(sleeve, i),
  );
  const auditLogs = asArray(state.auditLogs, 'localState.auditLogs').map((plan, i) =>
    validatePlan(plan, i),
  );
  const settingsRecord = asRecord(state.settings, 'localState.settings');
  const settings: AppStateData['settings'] = {
    driftSchedulerEnabled: asBoolean(
      settingsRecord.driftSchedulerEnabled,
      'localState.settings.driftSchedulerEnabled',
    ),
    driftSchedulerFrequency: asEnum(
      settingsRecord.driftSchedulerFrequency,
      ['daily', 'weekly', 'hourly'],
      'localState.settings.driftSchedulerFrequency',
    ),
    marketHoursOnly: asBoolean(settingsRecord.marketHoursOnly, 'localState.settings.marketHoursOnly'),
  trayEnabled: asOptionalBooleanValue(settingsRecord.trayEnabled, 'localState.settings.trayEnabled') ?? false,
    defaultMode: asEnum(
      settingsRecord.defaultMode,
      ['tax-smart', 'full', 'cash-flow-first'],
      'localState.settings.defaultMode',
    ),
    supportsFractional: asBoolean(
      settingsRecord.supportsFractional,
      'localState.settings.supportsFractional',
    ),
  };
  const defaultDriftThresholdPercent = asOptionalFiniteNumber(
    settingsRecord.defaultDriftThresholdPercent,
    'localState.settings.defaultDriftThresholdPercent',
  );
  if (defaultDriftThresholdPercent !== undefined) {
    settings.defaultDriftThresholdPercent = defaultDriftThresholdPercent;
  }
  if (settingsRecord.lotSelectionMethod !== undefined) {
    settings.lotSelectionMethod = asEnum(
      settingsRecord.lotSelectionMethod,
      ['fifo', 'highest-cost', 'specific'] satisfies LotSelectionMethod[],
      'localState.settings.lotSelectionMethod',
    );
  }
  const assumedMarginalTaxRatePercent = asOptionalFiniteNumber(
    settingsRecord.assumedMarginalTaxRatePercent,
    'localState.settings.assumedMarginalTaxRatePercent',
  );
  if (assumedMarginalTaxRatePercent !== undefined) {
    if (assumedMarginalTaxRatePercent < 0 || assumedMarginalTaxRatePercent > 100) {
      fail('localState.settings.assumedMarginalTaxRatePercent must be between 0 and 100');
    }
    settings.assumedMarginalTaxRatePercent = assumedMarginalTaxRatePercent;
  }
  const tlhEnabled = asOptionalBooleanValue(
    settingsRecord.tlhEnabled,
    'localState.settings.tlhEnabled',
  );
  if (tlhEnabled !== undefined) settings.tlhEnabled = tlhEnabled;
  const tlhMinLossDollars = asOptionalFiniteNumber(
    settingsRecord.tlhMinLossDollars,
    'localState.settings.tlhMinLossDollars',
  );
  if (tlhMinLossDollars !== undefined) {
    if (tlhMinLossDollars < 0) {
      fail('localState.settings.tlhMinLossDollars must not be negative');
    }
    settings.tlhMinLossDollars = tlhMinLossDollars;
  }
  const tlhMinDeclinePercent = asOptionalFiniteNumber(
    settingsRecord.tlhMinDeclinePercent,
    'localState.settings.tlhMinDeclinePercent',
  );
  if (tlhMinDeclinePercent !== undefined) {
    if (tlhMinDeclinePercent < 0 || tlhMinDeclinePercent > 100) {
      fail('localState.settings.tlhMinDeclinePercent must be between 0 and 100');
    }
    settings.tlhMinDeclinePercent = tlhMinDeclinePercent;
  }
  if (settingsRecord.aiAnalysis !== undefined) {
    const ai = asRecord(settingsRecord.aiAnalysis, 'localState.settings.aiAnalysis');
    const provider = asString(ai.provider, 'localState.settings.aiAnalysis.provider');
    if (
      provider !== 'anthropic' &&
      provider !== 'openai' &&
      provider !== 'muse' &&
      provider !== 'ollama'
    ) {
      fail('localState.settings.aiAnalysis.provider must be anthropic, openai, muse, or ollama');
    }
    const ollamaUrl = asOptionalStringValue(ai.ollamaUrl, 'localState.settings.aiAnalysis.ollamaUrl');
    const customPrompt = asOptionalStringValue(
      ai.customPrompt,
      'localState.settings.aiAnalysis.customPrompt',
    );
    settings.aiAnalysis = {
      provider,
      model: asString(ai.model, 'localState.settings.aiAnalysis.model'),
      ...(ollamaUrl !== undefined ? { ollamaUrl } : {}),
      ...(customPrompt !== undefined ? { customPrompt } : {}),
    };
  }
  const firstConnectReconcileReport =
    state.firstConnectReconcileReport === undefined || state.firstConnectReconcileReport === null
      ? null
      : (sanitizeJsonValue(
          state.firstConnectReconcileReport,
          'localState.firstConnectReconcileReport',
        ) as AppStateData['firstConnectReconcileReport']);
  // Rebuild from known fields only. Anything else in the file — including a
  // top-level `mcpServers` key or any other unknown key — is dropped, never restored.
  const localState: AppStateData = {
    recipes,
    activeRecipeId,
    brokerAccounts,
    snapshots,
    sleeves,
    firstConnectReconcileReport,
    auditLogs,
    settings,
  };
  const seededBrokerVersion = asOptionalFiniteNumber(
    state.seededBrokerVersion,
    'localState.seededBrokerVersion',
  );
  if (seededBrokerVersion !== undefined) localState.seededBrokerVersion = seededBrokerVersion;
  if (state.washSaleRecentPurchases !== undefined) {
    localState.washSaleRecentPurchases = asArray(
      state.washSaleRecentPurchases,
      'localState.washSaleRecentPurchases',
    ).map((entry, i) =>
      sanitizeJsonValue(entry, `localState.washSaleRecentPurchases[${i}]`),
    ) as AppStateData['washSaleRecentPurchases'];
  }
  if (state.reconciliationHistory !== undefined) {
    localState.reconciliationHistory = asArray(
      state.reconciliationHistory,
      'localState.reconciliationHistory',
    ).map((entry, i) =>
      sanitizeJsonValue(entry, `localState.reconciliationHistory[${i}]`),
    ) as AppStateData['reconciliationHistory'];
  }
  if (state.taxRealizedGains !== undefined) {
    localState.taxRealizedGains = asArray(
      state.taxRealizedGains,
      'localState.taxRealizedGains',
    ).map((entry, i) => validateRealizedGain(entry, i));
  }
  // Tax-loss harvesting records are JSON-safe blobs (same treatment as the
  // purchase/reconciliation histories above); the TLH slice reads them
  // with defaults, so a malformed entry degrades to an empty list.
  if (state.tlhProposals !== undefined) {
    localState.tlhProposals = asArray(state.tlhProposals, 'localState.tlhProposals').map(
      (entry, i) => sanitizeJsonValue(entry, `localState.tlhProposals[${i}]`),
    ) as AppStateData['tlhProposals'];
  }
  if (state.tlhAcceptedHarvests !== undefined) {
    localState.tlhAcceptedHarvests = asArray(
      state.tlhAcceptedHarvests,
      'localState.tlhAcceptedHarvests',
    ).map((entry, i) =>
      sanitizeJsonValue(entry, `localState.tlhAcceptedHarvests[${i}]`),
    ) as AppStateData['tlhAcceptedHarvests'];
  }
  if (state.analysisReports !== undefined) {
    localState.analysisReports = asArray(state.analysisReports, 'localState.analysisReports')
      .slice(-50)
      .map((entry, i) =>
        sanitizeJsonValue(entry, `localState.analysisReports[${i}]`),
      ) as AppStateData['analysisReports'];
  }
  if (state.tlhDismissedProposals !== undefined) {
    localState.tlhDismissedProposals = asArray(
      state.tlhDismissedProposals,
      'localState.tlhDismissedProposals',
    ).map((entry, i) =>
      sanitizeJsonValue(entry, `localState.tlhDismissedProposals[${i}]`),
    ) as AppStateData['tlhDismissedProposals'];
  }
  const tlhLastScanAt = asOptionalStringValue(state.tlhLastScanAt, 'localState.tlhLastScanAt');
  if (tlhLastScanAt !== undefined) localState.tlhLastScanAt = tlhLastScanAt;
  if (state.lastDriftCheck !== undefined && state.lastDriftCheck !== null) {
    localState.lastDriftCheck = sanitizeJsonValue(
      state.lastDriftCheck,
      'localState.lastDriftCheck',
    ) as AppStateData['lastDriftCheck'];
  }
  return localState;
}

function validateBackupData(value: unknown): BackupData {
  const data = asRecord(value, 'backup');
  if (data.format !== BACKUP_FORMAT) fail(`format must be ${BACKUP_FORMAT}`);
  if (data.version !== BACKUP_VERSION) fail(`version ${data.version} is not supported`);
  if (typeof data.exportedAt !== 'string' || data.exportedAt.length === 0) {
    fail('exportedAt must be a non-empty string');
  }
  if (data.app !== 'uptier-byoe') fail("app must be 'uptier-byoe'");
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: data.exportedAt,
    app: 'uptier-byoe',
    tables: validateBackupTables(data.tables),
    localState: validateLocalState(data.localState),
  };
}

export function parseBackup(text: string): BackupData {
  if (text.length > MAX_BACKUP_BYTES) {
    fail(`Backup file is too large (max ${MAX_BACKUP_BYTES} bytes).`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('Backup file is not valid JSON.');
  }
  return validateBackupData(parsed);
}
