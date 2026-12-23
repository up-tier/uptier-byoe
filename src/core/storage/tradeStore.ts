import type { OrderFill, PlacedOrder } from '../types/orders';
import type { RebalancePlan } from '../types/rebalance';
import type { AccountSnapshot } from '../types/portfolio';
import type { BackupTables } from './backup';
import { validateBackupTables } from './backup';

/**
 * Where the trade and order log lives.
 *
 * - `sqlite-electron`: a real SQLite database in the Electron user-data folder
 *   (implemented by `SqliteTradeStore`, reached from the renderer over IPC).
 * - `localstorage-web`: the web/Vite preview, which has no SQLite. Orders,
 *   fills, plans, snapshots and cost basis are kept in a localStorage JSON
 *   blob instead, and the UI must say so. Never silently pretend it is SQLite.
 */
export type TradeStoreBackend = 'sqlite-electron' | 'localstorage-web';

export interface TradeStore {
  listOrders(limit?: number): Promise<PlacedOrder[]>;
  saveOrder(order: PlacedOrder): Promise<void>;
  updateOrder(order: PlacedOrder): Promise<void>;
  /** Save several orders at once (one transaction / one write where supported). Optional: stores without batch support save one by one. */
  saveOrders?(orders: PlacedOrder[]): Promise<void>;
  recordFill(fill: OrderFill): Promise<void>;
  listFills(orderId?: string): Promise<OrderFill[]>;
  savePlan(plan: RebalancePlan): Promise<void>;
  listPlans(limit?: number): Promise<RebalancePlan[]>;
  saveSnapshot(brokerServerId: string, snapshot: AccountSnapshot): Promise<void>;
  /** Save a snapshot and its cost-basis rows together. */
  saveSnapshotWithCostBasis?(
    brokerServerId: string,
    snapshot: AccountSnapshot,
    costBasis: Record<string, number>,
  ): Promise<void>;
  listSnapshots(brokerServerId: string, limit?: number): Promise<AccountSnapshot[]>;
  getCostBasis(symbol: string): Promise<number | null>;
  setCostBasis(symbol: string, costBasisPerShare: number): Promise<void>;
  listCostBasis(): Promise<Record<string, number>>;
  exportBackup(): Promise<BackupTables>;
  restoreBackup(tables: BackupTables): Promise<void>;
}

/** Operation names the Electron IPC bridge dispatches to the SQLite store. */
export type TradeStoreOp =
  | 'listOrders'
  | 'saveOrder'
  | 'updateOrder'
  | 'saveOrders'
  | 'recordFill'
  | 'listFills'
  | 'savePlan'
  | 'listPlans'
  | 'saveSnapshot'
  | 'saveSnapshotWithCostBasis'
  | 'listSnapshots'
  | 'getCostBasis'
  | 'setCostBasis'
  | 'listCostBasis'
  | 'exportBackup'
  | 'restoreBackup';

export function tradeStoreBackendLabel(backend: TradeStoreBackend): string {
  return backend === 'sqlite-electron'
    ? 'SQLite database in the Electron user-data folder'
    : 'Browser localStorage (web preview — SQLite is Electron-only)';
}

/** How the trade/order log is stored, as reported by the Electron main process. */
type StorageMode = 'encrypted-sqlite' | 'plaintext-sqlite' | 'localstorage-fallback' | 'web-preview';

export interface StorageInfo {
  mode: StorageMode;
  encrypted: boolean;
  keychainAvailable: boolean;
}

/** Plain-language label for the storage encryption state, shown in the UI. */
export function storageInfoLabel(info: StorageInfo): string {
  switch (info.mode) {
    case 'encrypted-sqlite':
      return 'Encrypted at rest (AES-256-GCM; the key is held in the OS keychain).';
    case 'plaintext-sqlite':
      return 'Not encrypted at rest — the OS keychain is unavailable on this machine.';
    case 'localstorage-fallback':
      return 'Trade recording unavailable — the encrypted database could not be opened, so orders and fills are not being saved.';
    case 'web-preview':
      return 'Web preview — in-memory/localStorage, not encrypted the same way.';
  }
}

/** Ask the Electron main process for the storage/encryption state. */
export async function fetchStorageInfo(): Promise<StorageInfo> {
  const api = (globalThis as unknown as {
    byoeApi?: { getStorageInfo?: () => Promise<StorageInfo> };
  }).byoeApi;
  if (api?.getStorageInfo) {
    try {
      return await api.getStorageInfo();
    } catch {
      return { mode: 'localstorage-fallback', encrypted: false, keychainAvailable: false };
    }
  }
  return { mode: 'web-preview', encrypted: false, keychainAvailable: false };
}

/** Options/result for the Electron native file dialogs (backup/CSV export). */
interface TextFileFilter {
  name: string;
  extensions: string[];
}

export interface SaveTextFileOptions {
  defaultPath: string;
  filters: TextFileFilter[];
  contents: string;
  /**
   * Optional size cap for this file, in bytes (backups pass
   * MAX_BACKUP_BYTES). Main clamps it to its own hard ceiling, so a
   * caller can raise the default text cap for a backup but never
   * beyond the main-process maximum.
   */
  maxBytes?: number;
}

export interface SaveTextFileResult {
  saved: boolean;
  filePath?: string;
}

export interface OpenTextFileOptions {
  filters: TextFileFilter[];
  /** Optional size cap for this file, in bytes — see SaveTextFileOptions.maxBytes. */
  maxBytes?: number;
}

export interface OpenTextFileResult {
  canceled: boolean;
  filePath?: string;
  contents?: string;
}

export interface TextFileApi {
  saveTextFile: (options: SaveTextFileOptions) => Promise<SaveTextFileResult>;
  openTextFile: (options: OpenTextFileOptions) => Promise<OpenTextFileResult>;
}

/** The Electron file-dialog bridge, or null in the web preview. */
export function getElectronTextFileApi(): TextFileApi | null {
  const api = (globalThis as unknown as { byoeApi?: Partial<TextFileApi> }).byoeApi;
  if (api?.saveTextFile && api?.openTextFile) {
    return { saveTextFile: api.saveTextFile, openTextFile: api.openTextFile };
  }
  return null;
}

interface LocalStorageTradeStoreData {
  orders: PlacedOrder[];
  fills: OrderFill[];
  plans: RebalancePlan[];
  snapshots: { brokerServerId: string; snapshot: AccountSnapshot }[];
  costBasis: Record<string, number>;
}

const LOCAL_STORAGE_TRADE_STORE_KEY = 'uptier_byoe_trade_store_v1';

function emptyLocalStorageTradeStoreData(): LocalStorageTradeStoreData {
  return { orders: [], fills: [], plans: [], snapshots: [], costBasis: {} };
}

/**
 * Web-preview fallback for the trade store. Same interface as the SQLite
 * store, backed by one localStorage JSON blob (with an in-memory fallback when
 * localStorage is unavailable, e.g. in tests running under Node).
 */
export class LocalStorageTradeStore implements TradeStore {
  private memory: LocalStorageTradeStoreData = emptyLocalStorageTradeStoreData();
  private readonly storageAvailable: boolean;

  constructor() {
    this.storageAvailable = LocalStorageTradeStore.detectStorage();
  }

  private static detectStorage(): boolean {
    try {
      if (typeof localStorage === 'undefined') return false;
      const probe = '__uptier_byoe_trade_store_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return true;
    } catch {
      return false;
    }
  }

  private read(): LocalStorageTradeStoreData {
    if (!this.storageAvailable) return this.memory;
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_TRADE_STORE_KEY);
      if (!raw) return emptyLocalStorageTradeStoreData();
      const parsed = JSON.parse(raw) as Partial<LocalStorageTradeStoreData>;
      return {
        orders: Array.isArray(parsed.orders) ? parsed.orders : [],
        fills: Array.isArray(parsed.fills) ? parsed.fills : [],
        plans: Array.isArray(parsed.plans) ? parsed.plans : [],
        snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
        costBasis: parsed.costBasis && typeof parsed.costBasis === 'object' ? parsed.costBasis : {},
      };
    } catch {
      return emptyLocalStorageTradeStoreData();
    }
  }

  private write(data: LocalStorageTradeStoreData): void {
    if (!this.storageAvailable) {
      this.memory = data;
      return;
    }
    try {
      localStorage.setItem(LOCAL_STORAGE_TRADE_STORE_KEY, JSON.stringify(data));
    } catch {
      this.memory = data;
    }
  }

  private upsertOrder(order: PlacedOrder): void {
    const data = this.read();
    const index = data.orders.findIndex((existing) => existing.id === order.id);
    if (index >= 0) data.orders[index] = order;
    else data.orders.push(order);
    this.write(data);
  }

  async listOrders(limit?: number): Promise<PlacedOrder[]> {
    const orders = this.read().orders;
    return limit === undefined ? orders : orders.slice(0, limit);
  }

  async saveOrder(order: PlacedOrder): Promise<void> {
    this.upsertOrder(order);
  }

  async updateOrder(order: PlacedOrder): Promise<void> {
    this.upsertOrder(order);
  }

  async saveOrders(orders: PlacedOrder[]): Promise<void> {
    const data = this.read();
    for (const order of orders) {
      const index = data.orders.findIndex((existing) => existing.id === order.id);
      if (index >= 0) data.orders[index] = order;
      else data.orders.push(order);
    }
    this.write(data);
  }

  async recordFill(fill: OrderFill): Promise<void> {
    const data = this.read();
    const index = data.fills.findIndex((existing) => existing.id === fill.id);
    if (index >= 0) data.fills[index] = fill;
    else data.fills.push(fill);
    const order = data.orders.find((existing) => existing.id === fill.orderId);
    if (order && fill.quantity > 0) {
      const filledQuantity = Math.min(order.quantity, (order.filledQuantity ?? 0) + fill.quantity);
      const filled = filledQuantity >= order.quantity;
      data.orders = data.orders.map((existing) =>
        existing.id === fill.orderId
          ? { ...existing, filledQuantity, status: filled ? 'filled' : 'partially-filled', updatedAt: fill.filledAt }
          : existing,
      );
    }
    this.write(data);
  }

  async listFills(orderId?: string): Promise<OrderFill[]> {
    const fills = this.read().fills;
    return orderId ? fills.filter((fill) => fill.orderId === orderId) : fills;
  }

  async savePlan(plan: RebalancePlan): Promise<void> {
    const data = this.read();
    const index = data.plans.findIndex((existing) => existing.id === plan.id);
    if (index >= 0) data.plans[index] = plan;
    else data.plans.push(plan);
    this.write(data);
  }

  async listPlans(limit?: number): Promise<RebalancePlan[]> {
    const plans = [...this.read().plans].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return limit === undefined ? plans : plans.slice(0, limit);
  }

  async saveSnapshot(brokerServerId: string, snapshot: AccountSnapshot): Promise<void> {
    const data = this.read();
    const index = data.snapshots.findIndex(
      (entry) => entry.brokerServerId === brokerServerId && entry.snapshot.lastUpdated === snapshot.lastUpdated,
    );
    if (index >= 0) data.snapshots[index] = { brokerServerId, snapshot };
    else data.snapshots.push({ brokerServerId, snapshot });
    this.write(data);
  }

  async saveSnapshotWithCostBasis(
    brokerServerId: string,
    snapshot: AccountSnapshot,
    costBasis: Record<string, number>,
  ): Promise<void> {
    const data = this.read();
    const index = data.snapshots.findIndex(
      (entry) => entry.brokerServerId === brokerServerId && entry.snapshot.lastUpdated === snapshot.lastUpdated,
    );
    if (index >= 0) data.snapshots[index] = { brokerServerId, snapshot };
    else data.snapshots.push({ brokerServerId, snapshot });
    for (const [symbol, perShare] of Object.entries(costBasis)) {
      data.costBasis[symbol] = perShare;
    }
    this.write(data);
  }

  async listSnapshots(brokerServerId: string, limit?: number): Promise<AccountSnapshot[]> {
    const snapshots = this.read()
      .snapshots.filter((entry) => entry.brokerServerId === brokerServerId)
      .map((entry) => entry.snapshot)
      .sort((a, b) => b.lastUpdated.localeCompare(a.lastUpdated));
    return limit === undefined ? snapshots : snapshots.slice(0, limit);
  }

  async getCostBasis(symbol: string): Promise<number | null> {
    const value = this.read().costBasis[symbol];
    return typeof value === 'number' ? value : null;
  }

  async setCostBasis(symbol: string, costBasisPerShare: number): Promise<void> {
    const data = this.read();
    data.costBasis[symbol] = costBasisPerShare;
    this.write(data);
  }

  async listCostBasis(): Promise<Record<string, number>> {
    return { ...this.read().costBasis };
  }

  async exportBackup(): Promise<BackupTables> {
    const data = this.read();
    return {
      orders: [...data.orders],
      fills: [...data.fills],
      plans: [...data.plans],
      snapshots: [...data.snapshots],
      costBasis: { ...data.costBasis },
    };
  }

  async restoreBackup(tables: BackupTables): Promise<void> {
    const validated = validateBackupTables(tables);
    this.write({
      orders: validated.orders,
      fills: validated.fills,
      plans: validated.plans,
      snapshots: validated.snapshots,
      costBasis: validated.costBasis,
    });
  }
}

type TradeStoreBridge = {
  tradeStoreInvoke: (op: TradeStoreOp, payload?: unknown) => Promise<unknown>;
};

function getElectronTradeStoreBridge(): TradeStoreBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { byoeApi?: TradeStoreBridge }).byoeApi;
  return api && typeof api.tradeStoreInvoke === 'function' ? api : null;
}

/**
 * Electron renderer implementation: every operation is dispatched over IPC to
 * the SQLite store in the main process. The renderer never touches sql.js.
 */
export class ElectronIpcTradeStore implements TradeStore {
  private async invoke<T>(op: TradeStoreOp, payload?: unknown): Promise<T> {
    const bridge = getElectronTradeStoreBridge();
    if (!bridge) {
      throw new Error('The Electron trade-store bridge is not available in this window.');
    }
    return (await bridge.tradeStoreInvoke(op, payload)) as T;
  }

  async listOrders(limit?: number): Promise<PlacedOrder[]> {
    return this.invoke<PlacedOrder[]>('listOrders', { limit });
  }

  async saveOrder(order: PlacedOrder): Promise<void> {
    await this.invoke('saveOrder', order);
  }

  async updateOrder(order: PlacedOrder): Promise<void> {
    await this.invoke('updateOrder', order);
  }

  async saveOrders(orders: PlacedOrder[]): Promise<void> {
    await this.invoke('saveOrders', orders);
  }

  async recordFill(fill: OrderFill): Promise<void> {
    await this.invoke('recordFill', fill);
  }

  async listFills(orderId?: string): Promise<OrderFill[]> {
    return this.invoke<OrderFill[]>('listFills', { orderId });
  }

  async savePlan(plan: RebalancePlan): Promise<void> {
    await this.invoke('savePlan', plan);
  }

  async listPlans(limit?: number): Promise<RebalancePlan[]> {
    return this.invoke<RebalancePlan[]>('listPlans', { limit });
  }

  async saveSnapshot(brokerServerId: string, snapshot: AccountSnapshot): Promise<void> {
    await this.invoke('saveSnapshot', { brokerServerId, snapshot });
  }

  async saveSnapshotWithCostBasis(
    brokerServerId: string,
    snapshot: AccountSnapshot,
    costBasis: Record<string, number>,
  ): Promise<void> {
    await this.invoke('saveSnapshotWithCostBasis', { brokerServerId, snapshot, costBasis });
  }

  async listSnapshots(brokerServerId: string, limit?: number): Promise<AccountSnapshot[]> {
    return this.invoke<AccountSnapshot[]>('listSnapshots', { brokerServerId, limit });
  }

  async getCostBasis(symbol: string): Promise<number | null> {
    return this.invoke<number | null>('getCostBasis', { symbol });
  }

  async setCostBasis(symbol: string, costBasisPerShare: number): Promise<void> {
    await this.invoke('setCostBasis', { symbol, costBasisPerShare });
  }

  async listCostBasis(): Promise<Record<string, number>> {
    return this.invoke<Record<string, number>>('listCostBasis');
  }

  async exportBackup(): Promise<BackupTables> {
    return this.invoke<BackupTables>('exportBackup');
  }

  async restoreBackup(tables: BackupTables): Promise<void> {
    await this.invoke('restoreBackup', tables);
  }
}

let cachedTradeStore: TradeStore | null = null;
let cachedTradeStoreBackend: TradeStoreBackend | null = null;

/**
 * The trade store for this runtime: SQLite over IPC inside Electron, the
 * localStorage fallback in the web/Vite preview. Cached after first use.
 */
export function getTradeStore(): TradeStore {
  if (!cachedTradeStore) {
    const bridge = getElectronTradeStoreBridge();
    cachedTradeStoreBackend = bridge ? 'sqlite-electron' : 'localstorage-web';
    cachedTradeStore = bridge ? new ElectronIpcTradeStore() : new LocalStorageTradeStore();
  }
  return cachedTradeStore;
}

export function getTradeStoreBackend(): TradeStoreBackend {
  getTradeStore();
  return cachedTradeStoreBackend ?? 'localstorage-web';
}
