import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { TradeStore } from './tradeStore';
import type { OrderFill, PlacedOrder } from '../types/orders';
import type { RebalancePlan } from '../types/rebalance';
import type { AccountSnapshot } from '../types/portfolio';
import {
  decryptDatabaseBytes,
  encryptDatabaseBytes,
  isEncryptedDatabaseBytes,
} from './dbEncryption';
import type { BackupTables } from './backup';
import { validateBackupTables } from './backup';

/**
 * SQLite trade/order log, built on sql.js (SQLite compiled to WebAssembly).
 * sql.js keeps the database in memory, so every write is flushed to the
 * backing file through a `SqlitePersistence` adapter. The file itself is a
 * standard SQLite database and can be opened with any SQLite tool.
 *
 * This module is Node-only (Electron main process and tests). The renderer
 * never imports it; it talks to the store over the IPC bridge instead.
 */

/** Reads/writes the raw database bytes. The file adapter below is the real
 * one; tests use a temp-dir file or the in-memory adapter. */
export interface SqlitePersistence {
  read(): Promise<Uint8Array | null>;
  write(data: Uint8Array): Promise<void>;
  /**
   * True when the bytes returned by the last `read()` should be re-saved
   * through `write()` before they count as stored in the persistence's
   * current format. The encrypted wrapper reports true after reading a
   * legacy plaintext database, so opening it migrates the file to
   * encryption. Absent (or false) means the bytes are already stored as-is.
   */
  needsRewriteAfterRead?: () => boolean;
}

/** File-backed persistence: `filePath` is the SQLite file, e.g. the Electron
 * user-data folder's `uptier-byoe.sqlite`. */
export function createFilePersistence(filePath: string): SqlitePersistence {
  return {
    async read() {
      try {
        if (!existsSync(filePath)) return null;
        const raw = await readFile(filePath);
        return new Uint8Array(raw);
      } catch {
        return null;
      }
    },
    async write(data: Uint8Array): Promise<void> {
      const dir = dirname(filePath);
      await mkdir(dir, { recursive: true });
      const tempPath = join(dir, `.${basename(filePath)}.${randomUUID()}.tmp`);
      try {
        await writeFile(tempPath, data, { mode: 0o600 });
        await rename(tempPath, filePath);
      } catch (error) {
        await unlink(tempPath).catch(() => undefined);
        throw error;
      }
    },
  };
}

/**
 * Wrap another persistence so the database bytes are encrypted at rest
 * (AES-256-GCM, see `dbEncryption.ts`). Reads of a legacy plaintext file
 * return the bytes unchanged, so an existing unencrypted database keeps
 * working and is re-saved encrypted on the next write. Reads of an
 * encrypted file with the wrong key (or a tampered file) throw. When
 * `onLegacyPlaintext` is given, it is called whenever a legacy plaintext
 * file is read, so the caller can warn that the database is being migrated
 * to encryption.
 */
export function createEncryptedFilePersistence(
  inner: SqlitePersistence,
  key: Uint8Array,
  onLegacyPlaintext?: () => void,
): SqlitePersistence {
  let legacyPlaintext = false;
  return {
    async read(): Promise<Uint8Array | null> {
      const bytes = await inner.read();
      if (bytes == null) {
        legacyPlaintext = false;
        return null;
      }
      if (!isEncryptedDatabaseBytes(bytes)) {
        legacyPlaintext = true;
        onLegacyPlaintext?.();
        return bytes;
      }
      legacyPlaintext = false;
      return decryptDatabaseBytes(bytes, key);
    },
    async write(data: Uint8Array): Promise<void> {
      await inner.write(await encryptDatabaseBytes(data, key));
    },
    needsRewriteAfterRead(): boolean {
      return legacyPlaintext;
    },
  };
}

/** In-memory persistence, for tests that do not need a file on disk. */
export function createMemoryPersistence(): SqlitePersistence & { data: Uint8Array | null } {
  const holder: { data: Uint8Array | null } = { data: null };
  return {
    get data() {
      return holder.data;
    },
    async read() {
      return holder.data;
    },
    async write(data: Uint8Array): Promise<void> {
      holder.data = data;
    },
  };
}

/** How many rebalance plans to keep; older plans are pruned on save. */
const MAX_RETAINED_PLANS = 200;
/** How many snapshots to keep per broker server; older ones are pruned on save. */
const MAX_RETAINED_SNAPSHOTS_PER_BROKER = 100;

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  broker_order_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  order_type TEXT NOT NULL,
  quantity REAL NOT NULL,
  filled_quantity REAL NOT NULL DEFAULT 0,
  limit_price REAL,
  status TEXT NOT NULL,
  origin TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 0,
  broker_server_id TEXT,
  plan_id TEXT,
  placed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  note TEXT
);
CREATE TABLE IF NOT EXISTS fills (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  broker_order_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quantity REAL NOT NULL,
  price REAL,
  filled_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  recipe_id TEXT,
  created_at TEXT NOT NULL,
  mode TEXT NOT NULL,
  total_account_value REAL NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  broker_server_id TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  total_account_value REAL NOT NULL,
  total_cash REAL NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cost_basis (
  symbol TEXT PRIMARY KEY,
  cost_basis_per_share REAL NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_placed_at ON orders (placed_at DESC);
CREATE INDEX IF NOT EXISTS idx_fills_order_id ON fills (order_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_broker_taken_at ON snapshots (broker_server_id, taken_at DESC);
CREATE INDEX IF NOT EXISTS idx_plans_created_at ON plans (created_at DESC);
`;

/**
 * Where sql.js loads its .wasm from. In a packaged Electron app the wasm is
 * copied next to the app (resourcesPath); in dev/tests it resolves from
 * node_modules. Falls back to the bare file name and lets sql.js fail loudly.
 */
function locateSqlWasm(file: string): string {
  const require = createRequire(import.meta.url);
  if (process.resourcesPath && existsSync(join(process.resourcesPath, file))) {
    return join(process.resourcesPath, file);
  }
  try {
    return require.resolve(`sql.js/dist/${file}`);
  } catch {
    return file;
  }
}

function asText(value: SqlValue): string {
  return typeof value === 'string' ? value : '';
}

function asTextOrNull(value: SqlValue): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: SqlValue): number {
  return typeof value === 'number' ? value : 0;
}

function asNumberOrNull(value: SqlValue): number | null {
  return typeof value === 'number' ? value : null;
}

export class SqliteTradeStore implements TradeStore {
  private readonly persistence: SqlitePersistence;
  private db: Database | null = null;
  private dirty = false;

  constructor(persistence: SqlitePersistence) {
    this.persistence = persistence;
  }

  async open(): Promise<void> {
    if (this.db) return;
    const SQL = await initSqlJs({ locateFile: locateSqlWasm });
    const bytes = await this.persistence.read();
    const fresh = !bytes || bytes.length === 0;
    this.db = bytes && bytes.length > 0 ? new SQL.Database(bytes) : new SQL.Database();
    this.db.run(SCHEMA_V1);
    // A fresh database needs its schema written to disk, and a legacy
    // plaintext database read through the encrypted wrapper needs to be
    // re-saved encrypted (migration). An existing database in its current
    // format is unchanged by the IF NOT EXISTS statements above, so opening
    // it writes nothing. Indexes for an existing database are created in
    // memory here and persisted on the next mutation.
    if (fresh || this.persistence.needsRewriteAfterRead?.()) {
      this.markDirty();
      await this.persist();
    }
  }

  async close(): Promise<void> {
    if (!this.db) return;
    await this.persist();
    this.db.close();
    this.db = null;
  }

  private ensureOpen(): Database {
    if (!this.db) throw new Error('The SQLite trade store has not been opened yet.');
    return this.db;
  }

  private markDirty(): void {
    this.dirty = true;
  }

  private async persist(): Promise<void> {
    if (!this.db || !this.dirty) return;
    await this.persistence.write(this.db.export());
    this.dirty = false;
  }

  private upsertOrder(order: PlacedOrder): void {
    this.ensureOpen().run(
      `INSERT OR REPLACE INTO orders
        (id, broker_order_id, symbol, side, order_type, quantity, filled_quantity, limit_price, status, origin, dry_run, broker_server_id, plan_id, placed_at, updated_at, expires_at, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        order.id,
        order.brokerOrderId,
        order.symbol,
        order.side,
        order.orderType,
        order.quantity,
        order.filledQuantity,
        order.limitPrice,
        order.status,
        order.origin,
        order.dryRun ? 1 : 0,
        order.brokerServerId,
        order.planId,
        order.placedAt,
        order.updatedAt,
        order.expiresAt,
        order.note,
      ],
    );
  }

  private upsertSnapshot(brokerServerId: string, snapshot: AccountSnapshot): void {
    this.ensureOpen().run(
      `INSERT OR REPLACE INTO snapshots (id, broker_server_id, taken_at, total_account_value, total_cash, json) VALUES (?, ?, ?, ?, ?, ?)`,
      [
        `${brokerServerId}:${snapshot.lastUpdated}`,
        brokerServerId,
        snapshot.lastUpdated,
        snapshot.totalAccountValue,
        snapshot.totalCash,
        JSON.stringify(snapshot),
      ],
    );
  }

  private upsertCostBasis(symbol: string, costBasisPerShare: number): void {
    this.ensureOpen().run(
      `INSERT OR REPLACE INTO cost_basis (symbol, cost_basis_per_share, updated_at) VALUES (?, ?, ?)`,
      [symbol, costBasisPerShare, new Date().toISOString()],
    );
  }

  private pruneSnapshots(brokerServerId: string): void {
    this.ensureOpen().run(
      'DELETE FROM snapshots WHERE broker_server_id = ? AND id NOT IN (SELECT id FROM snapshots WHERE broker_server_id = ? ORDER BY taken_at DESC LIMIT ?)',
      [brokerServerId, brokerServerId, MAX_RETAINED_SNAPSHOTS_PER_BROKER],
    );
  }

  async saveOrder(order: PlacedOrder): Promise<void> {
    this.upsertOrder(order);
    this.markDirty();
    await this.persist();
  }

  async updateOrder(order: PlacedOrder): Promise<void> {
    this.upsertOrder(order);
    this.markDirty();
    await this.persist();
  }

  /** Save several orders in one transaction with a single persist. */
  async saveOrders(orders: PlacedOrder[]): Promise<void> {
    if (orders.length === 0) return;
    const db = this.ensureOpen();
    db.run('BEGIN TRANSACTION');
    try {
      for (const order of orders) this.upsertOrder(order);
      db.run('COMMIT');
    } catch (error) {
      db.run('ROLLBACK');
      throw error;
    }
    this.markDirty();
    await this.persist();
  }

  async listOrders(limit?: number): Promise<PlacedOrder[]> {
    const db = this.ensureOpen();
    const rows =
      limit === undefined
        ? db.exec('SELECT * FROM orders ORDER BY placed_at DESC')
        : db.exec('SELECT * FROM orders ORDER BY placed_at DESC LIMIT ?', [limit]);
    if (rows.length === 0) return [];
    return rows[0].values.map((row) => SqliteTradeStore.orderFromRow(row));
  }

  private getOrderById(id: string): PlacedOrder | null {
    const rows = this.ensureOpen().exec('SELECT * FROM orders WHERE id = ?', [id]);
    if (rows.length === 0 || rows[0].values.length === 0) return null;
    return SqliteTradeStore.orderFromRow(rows[0].values[0]);
  }

  async recordFill(fill: OrderFill): Promise<void> {
    const db = this.ensureOpen();
    db.run(
      `INSERT OR REPLACE INTO fills (id, order_id, broker_order_id, symbol, side, quantity, price, filled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [fill.id, fill.orderId, fill.brokerOrderId, fill.symbol, fill.side, fill.quantity, fill.price, fill.filledAt],
    );
    const order = this.getOrderById(fill.orderId);
    if (order && fill.quantity > 0) {
      const filledQuantity = Math.min(order.quantity, (order.filledQuantity ?? 0) + fill.quantity);
      const filled = filledQuantity >= order.quantity;
      this.upsertOrder({ ...order, filledQuantity, status: filled ? 'filled' : 'partially-filled', updatedAt: fill.filledAt });
    }
    this.markDirty();
    await this.persist();
  }

  async listFills(orderId?: string): Promise<OrderFill[]> {
    const db = this.ensureOpen();
    const rows = orderId
      ? db.exec('SELECT * FROM fills WHERE order_id = ? ORDER BY filled_at DESC', [orderId])
      : db.exec('SELECT * FROM fills ORDER BY filled_at DESC');
    if (rows.length === 0) return [];
    return rows[0].values.map((row) => SqliteTradeStore.fillFromRow(row));
  }

  async savePlan(plan: RebalancePlan): Promise<void> {
    const db = this.ensureOpen();
    db.run(
      `INSERT OR REPLACE INTO plans (id, recipe_id, created_at, mode, total_account_value, json) VALUES (?, ?, ?, ?, ?, ?)`,
      [plan.id, null, plan.timestamp, plan.mode, plan.totalAccountValue, JSON.stringify(plan)],
    );
    db.run('DELETE FROM plans WHERE id NOT IN (SELECT id FROM plans ORDER BY created_at DESC LIMIT ?)', [
      MAX_RETAINED_PLANS,
    ]);
    this.markDirty();
    await this.persist();
  }

  async listPlans(limit?: number): Promise<RebalancePlan[]> {
    const db = this.ensureOpen();
    const rows =
      limit === undefined
        ? db.exec('SELECT json FROM plans ORDER BY created_at DESC')
        : db.exec('SELECT json FROM plans ORDER BY created_at DESC LIMIT ?', [limit]);
    if (rows.length === 0) return [];
    return rows[0].values.map((row) => JSON.parse(asText(row[0])) as RebalancePlan);
  }

  async saveSnapshot(brokerServerId: string, snapshot: AccountSnapshot): Promise<void> {
    this.upsertSnapshot(brokerServerId, snapshot);
    this.pruneSnapshots(brokerServerId);
    this.markDirty();
    await this.persist();
  }

  /** Save a snapshot and its cost-basis rows in one transaction with a single persist. */
  async saveSnapshotWithCostBasis(
    brokerServerId: string,
    snapshot: AccountSnapshot,
    costBasis: Record<string, number>,
  ): Promise<void> {
    const db = this.ensureOpen();
    db.run('BEGIN TRANSACTION');
    try {
      this.upsertSnapshot(brokerServerId, snapshot);
      this.pruneSnapshots(brokerServerId);
      for (const [symbol, perShare] of Object.entries(costBasis)) {
        this.upsertCostBasis(symbol, perShare);
      }
      db.run('COMMIT');
    } catch (error) {
      db.run('ROLLBACK');
      throw error;
    }
    this.markDirty();
    await this.persist();
  }

  async listSnapshots(brokerServerId: string, limit?: number): Promise<AccountSnapshot[]> {
    const db = this.ensureOpen();
    const rows =
      limit === undefined
        ? db.exec('SELECT json FROM snapshots WHERE broker_server_id = ? ORDER BY taken_at DESC', [
            brokerServerId,
          ])
        : db.exec(
            'SELECT json FROM snapshots WHERE broker_server_id = ? ORDER BY taken_at DESC LIMIT ?',
            [brokerServerId, limit],
          );
    if (rows.length === 0) return [];
    return rows[0].values.map((row) => JSON.parse(asText(row[0])) as AccountSnapshot);
  }

  async getCostBasis(symbol: string): Promise<number | null> {
    const rows = this.ensureOpen().exec(
      'SELECT cost_basis_per_share FROM cost_basis WHERE symbol = ?',
      [symbol],
    );
    if (rows.length === 0 || rows[0].values.length === 0) return null;
    return asNumberOrNull(rows[0].values[0][0]);
  }

  async setCostBasis(symbol: string, costBasisPerShare: number): Promise<void> {
    this.upsertCostBasis(symbol, costBasisPerShare);
    this.markDirty();
    await this.persist();
  }

  async listCostBasis(): Promise<Record<string, number>> {
    const rows = this.ensureOpen().exec('SELECT symbol, cost_basis_per_share FROM cost_basis');
    const costBasis: Record<string, number> = {};
    for (const row of rows.flatMap(({ values }) => values)) {
      costBasis[asText(row[0])] = asNumber(row[1]);
    }
    return costBasis;
  }

  /** Export every table for a backup (feature #2). Snapshots carry their broker server id. */
  async exportBackup(): Promise<BackupTables> {
    const snapshotRows = this.ensureOpen().exec(
      'SELECT broker_server_id, json FROM snapshots ORDER BY taken_at DESC',
    );
    return {
      orders: await this.listOrders(),
      fills: await this.listFills(),
      plans: await this.listPlans(),
      snapshots: snapshotRows.flatMap(({ values }) =>
        values.map((row) => ({
          brokerServerId: asText(row[0]),
          snapshot: JSON.parse(asText(row[1])) as AccountSnapshot,
        })),
      ),
      costBasis: await this.listCostBasis(),
    };
  }

  /**
   * Replace every table with validated backup data. Validation runs first,
   * and the replace runs in one transaction, so a bad backup changes nothing.
   * The file is re-encrypted on save by the persistence layer.
   */
  async restoreBackup(tables: BackupTables): Promise<void> {
    const validated = validateBackupTables(tables);
    const db = this.ensureOpen();
    db.run('BEGIN TRANSACTION');
    try {
      db.run('DELETE FROM orders');
      db.run('DELETE FROM fills');
      db.run('DELETE FROM plans');
      db.run('DELETE FROM snapshots');
      db.run('DELETE FROM cost_basis');
      for (const order of validated.orders) this.upsertOrder(order);
      for (const fill of validated.fills) {
        db.run(
          `INSERT OR REPLACE INTO fills (id, order_id, broker_order_id, symbol, side, quantity, price, filled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [fill.id, fill.orderId, fill.brokerOrderId, fill.symbol, fill.side, fill.quantity, fill.price, fill.filledAt],
        );
      }
      for (const plan of validated.plans) {
        db.run(
          `INSERT OR REPLACE INTO plans (id, recipe_id, created_at, mode, total_account_value, json) VALUES (?, ?, ?, ?, ?, ?)`,
          [plan.id, null, plan.timestamp, plan.mode, plan.totalAccountValue, JSON.stringify(plan)],
        );
      }
      for (const entry of validated.snapshots) {
        db.run(
          `INSERT OR REPLACE INTO snapshots (id, broker_server_id, taken_at, total_account_value, total_cash, json) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            `${entry.brokerServerId}:${entry.snapshot.lastUpdated}`,
            entry.brokerServerId,
            entry.snapshot.lastUpdated,
            entry.snapshot.totalAccountValue,
            entry.snapshot.totalCash,
            JSON.stringify(entry.snapshot),
          ],
        );
      }
      for (const [symbol, costBasis] of Object.entries(validated.costBasis)) {
        db.run(
          `INSERT OR REPLACE INTO cost_basis (symbol, cost_basis_per_share, updated_at) VALUES (?, ?, ?)`,
          [symbol, costBasis, new Date().toISOString()],
        );
      }
      db.run('COMMIT');
    } catch (error) {
      db.run('ROLLBACK');
      throw error;
    }
    this.markDirty();
    await this.persist();
  }

  /**
   * Delete orders (and their fills) placed before `days` days ago. Orders
   * are never pruned automatically — they are the tax audit trail — so this
   * is an explicit maintenance operation only.
   */
  async pruneOrdersOlderThan(days: number): Promise<{ orders: number; fills: number }> {
    const db = this.ensureOpen();
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const count = (sql: string, params: SqlValue[]): number => {
      const rows = db.exec(sql, params);
      return rows.length === 0 || rows[0].values.length === 0 ? 0 : asNumber(rows[0].values[0][0]);
    };
    const fills = count('SELECT COUNT(*) FROM fills WHERE order_id IN (SELECT id FROM orders WHERE placed_at < ?)', [cutoff]);
    const orders = count('SELECT COUNT(*) FROM orders WHERE placed_at < ?', [cutoff]);
    db.run('BEGIN TRANSACTION');
    try {
      db.run('DELETE FROM fills WHERE order_id IN (SELECT id FROM orders WHERE placed_at < ?)', [cutoff]);
      db.run('DELETE FROM orders WHERE placed_at < ?', [cutoff]);
      db.run('COMMIT');
    } catch (error) {
      db.run('ROLLBACK');
      throw error;
    }
    this.markDirty();
    await this.persist();
    return { orders, fills };
  }

  private static orderFromRow(row: SqlValue[]): PlacedOrder {
    return {
      id: asText(row[0]),
      brokerOrderId: asTextOrNull(row[1]),
      symbol: asText(row[2]),
      side: asText(row[3]) as PlacedOrder['side'],
      orderType: asText(row[4]) as PlacedOrder['orderType'],
      quantity: asNumber(row[5]),
      filledQuantity: asNumber(row[6]),
      limitPrice: asNumberOrNull(row[7]),
      status: asText(row[8]) as PlacedOrder['status'],
      origin: asText(row[9]) as PlacedOrder['origin'],
      dryRun: asNumber(row[10]) === 1,
      brokerServerId: asTextOrNull(row[11]),
      planId: asTextOrNull(row[12]),
      placedAt: asText(row[13]),
      updatedAt: asText(row[14]),
      expiresAt: asTextOrNull(row[15]),
      note: asTextOrNull(row[16]),
    };
  }

  private static fillFromRow(row: SqlValue[]): OrderFill {
    return {
      id: asText(row[0]),
      orderId: asText(row[1]),
      brokerOrderId: asTextOrNull(row[2]),
      symbol: asText(row[3]),
      side: asText(row[4]) as OrderFill['side'],
      quantity: asNumber(row[5]),
      price: asNumberOrNull(row[6]),
      filledAt: asText(row[7]),
    };
  }
}
