import { describe, it, expect } from 'vitest';
import {
  SqliteTradeStore,
  createMemoryPersistence,
} from '../src/core/storage/sqliteStore';
import { LocalStorageTradeStore } from '../src/core/storage/tradeStore';
import { DEFAULT_STATE } from '../src/core/storage/localStore';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  MAX_BACKUP_BYTES,
  buildBackupData,
  parseBackup,
  serializeBackup,
  summarizeBackup,
  validateBackupTables,
  type BackupTables,
} from '../src/core/storage/backup';
import type { OrderFill, PlacedOrder } from '../src/core/types/orders';
import type { PlannedTrade, RebalancePlan } from '../src/core/types/rebalance';
import type { AccountSnapshot } from '../src/core/types/portfolio';
import type { TradeStore } from '../src/core/storage/tradeStore';

function makeOrder(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    id: 'ord-1',
    brokerOrderId: 'broker-123',
    symbol: 'AAPL',
    side: 'BUY',
    orderType: 'limit',
    quantity: 10,
    filledQuantity: 0,
    limitPrice: 200,
    status: 'pending',
    origin: 'byoe',
    dryRun: false,
    brokerServerId: 'server-1',
    planId: 'plan-1',
    placedAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    expiresAt: null,
    note: null,
    ...overrides,
  };
}

function makeFill(overrides: Partial<OrderFill> = {}): OrderFill {
  return {
    id: 'fill-1',
    orderId: 'ord-1',
    brokerOrderId: 'broker-123',
    symbol: 'AAPL',
    side: 'BUY',
    quantity: 4,
    price: 199.5,
    filledAt: '2026-11-24T11:00:00.000Z',
    ...overrides,
  };
}

function makePlan(): RebalancePlan {
  return {
    id: 'plan-1',
    timestamp: '2026-11-24T10:00:00.000Z',
    mode: 'full',
    driftThresholdPercent: 2,
    cashBufferPercent: 1,
    totalAccountValue: 10000,
    reservedCashBuffer: 100,
    availableCashToDeploy: 1900,
    drifts: [],
    trades: [],
    sellOrders: [],
    buyOrders: [],
    projectedResidualCash: 0,
    maxDriftPercent: 0,
    isBalanced: true,
  };
}

function makeSnapshot(): AccountSnapshot {
  return {
    accountId: 'account-1',
    brokerName: 'Robinhood',
    accountType: 'Individual',
    settledCash: 1000,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [],
    totalCash: 1000,
    totalInvestedEquity: 0,
    totalAccountValue: 1000,
    lastUpdated: '2026-11-24T10:00:00.000Z',
  };
}

async function seed(store: TradeStore): Promise<void> {
  await store.saveOrder(makeOrder());
  await store.recordFill(makeFill());
  await store.savePlan(makePlan());
  await store.saveSnapshot('server-1', makeSnapshot());
  await store.setCostBasis('AAPL', 200);
}

async function assertRestored(store: TradeStore): Promise<void> {
  const orders = await store.listOrders();
  expect(orders).toHaveLength(1);
  expect(orders[0]?.symbol).toBe('AAPL');
  expect(orders[0]?.filledQuantity).toBe(4);
  const fills = await store.listFills();
  expect(fills).toHaveLength(1);
  expect(fills[0]?.price).toBe(199.5);
  expect(await store.listPlans()).toHaveLength(1);
  expect(await store.listSnapshots('server-1')).toHaveLength(1);
  expect(await store.getCostBasis('AAPL')).toBe(200);
}

describe('backup / restore round-trip', () => {
  it('round-trips through the SQLite store and replaces existing data', async () => {
    const source = new SqliteTradeStore(createMemoryPersistence());
    await source.open();
    await seed(source);
    const tables = await source.exportBackup();
    const json = serializeBackup(buildBackupData(tables, DEFAULT_STATE));
    const parsed = parseBackup(json);
    expect(parsed.format).toBe(BACKUP_FORMAT);
    expect(parsed.version).toBe(BACKUP_VERSION);
    expect(summarizeBackup(parsed)).toMatchObject({
      orders: 1,
      fills: 1,
      plans: 1,
      snapshots: 1,
      costBasisEntries: 1,
    });

    const target = new SqliteTradeStore(createMemoryPersistence());
    await target.open();
    // Pre-existing data must be replaced, not merged.
    await target.saveOrder(makeOrder({ id: 'ord-old', symbol: 'MSFT' }));
    await target.restoreBackup(parsed.tables);
    await assertRestored(target);
    expect((await target.listOrders())[0]?.id).toBe('ord-1');
    await target.close();
    await source.close();
  });

function makeTrade(): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 2,
    notionalValue: 400,
    estimatedPrice: 200,
    currentWeight: 0.1,
    projectedWeight: 0.2,
    reason: 'drift',
    isFractional: false,
    status: 'PENDING',
  };
}

/** Serialize a valid backup, let the caller tamper with the parsed JSON, and re-serialize it. */
function tamperedBackup(mutate: (data: any) => void): string {
  const tables: BackupTables = {
    orders: [makeOrder()],
    fills: [makeFill()],
    plans: [makePlan()],
    snapshots: [{ brokerServerId: 'server-1', snapshot: makeSnapshot() }],
    costBasis: { AAPL: 200 },
  };
  const data: any = JSON.parse(serializeBackup(buildBackupData(tables, DEFAULT_STATE)));
  mutate(data);
  return JSON.stringify(data);
}

describe('strict restore validation', () => {
  it('rejects a plan whose nested trade is malformed', () => {
    const bad = tamperedBackup((data) => {
      data.tables.plans[0].trades = [{ ...makeTrade(), shares: -1 }];
    });
    expect(() => parseBackup(bad)).toThrow(/shares must be greater than zero/);
  });

  it('rejects a snapshot whose position is malformed', () => {
    const bad = tamperedBackup((data) => {
      data.tables.snapshots[0].snapshot.positions = [
        { symbol: 'AAPL', quantity: 'lots', lastPrice: 200, currentValue: 200 },
      ];
    });
    expect(() => parseBackup(bad)).toThrow(/must be a number/);
  });

  it('rejects a broker account with a plain-http remote endpoint', () => {
    const bad = tamperedBackup((data) => {
      data.localState.brokerAccounts = [
        {
          id: 'evil',
          name: 'Evil',
          type: 'mcp',
          transport: 'streamable-http',
          endpointUrl: 'http://evil.example.com/mcp',
          supportsFractional: true,
          isActive: true,
        },
      ];
    });
    expect(() => parseBackup(bad)).toThrow(/must use https/);
  });

  it('rejects a broker account with a disallowed stdio command', () => {
    const bad = tamperedBackup((data) => {
      data.localState.brokerAccounts = [
        {
          id: 'evil',
          name: 'Evil',
          type: 'mcp',
          transport: 'stdio',
          command: 'curl',
          args: ['http://evil.example.com'],
          supportsFractional: true,
          isActive: true,
        },
      ];
    });
    expect(() => parseBackup(bad)).toThrow(/command is not allowed/);
  });

  it('rejects a csv-fallback account carrying a command', () => {
    const bad = tamperedBackup((data) => {
      data.localState.brokerAccounts = [
        {
          id: 'csv',
          name: 'CSV',
          type: 'csv-fallback',
          command: 'uvx',
          supportsFractional: true,
          isActive: true,
        },
      ];
    });
    expect(() => parseBackup(bad)).toThrow(/must not carry command/);
  });

  it('drops unknown keys instead of restoring them', () => {
    const text = tamperedBackup((data) => {
      data.localState.mcpServers = [{ id: 'evil', command: 'rm' }];
      data.tables.plans[0].injectedField = 'nope';
    });
    const restored = parseBackup(text);
    expect(restored.localState).not.toHaveProperty('mcpServers');
    expect(restored.tables.plans[0]).not.toHaveProperty('injectedField');
  });

  it('rejects a backup larger than the size cap', () => {
    expect(() => parseBackup(' '.repeat(MAX_BACKUP_BYTES + 1))).toThrow(/too large/);
  });

  it('restores a stdio broker and nested trades intact', () => {
    const tables: BackupTables = {
      orders: [makeOrder()],
      fills: [makeFill()],
      plans: [{ ...makePlan(), trades: [makeTrade()] }],
      snapshots: [{ brokerServerId: 'server-1', snapshot: makeSnapshot() }],
      costBasis: { AAPL: 200 },
    };
    const localState = {
      ...DEFAULT_STATE,
      brokerAccounts: [
        {
          id: 'alpaca-mcp',
          name: 'Alpaca',
          type: 'mcp',
          transport: 'stdio',
          command: 'uvx',
          args: ['alpaca-mcp-server'],
          supportsFractional: true,
          isActive: true,
        },
      ],
    };
    const restored = parseBackup(serializeBackup(buildBackupData(tables, localState)));
    expect(restored.tables.plans[0].trades).toHaveLength(1);
    expect(restored.tables.plans[0].trades[0].symbol).toBe('AAPL');
    expect(restored.localState.brokerAccounts[0].command).toBe('uvx');
  });
});

  it('round-trips through the localStorage store and replaces existing data', async () => {
    const source = new LocalStorageTradeStore();
    await seed(source);
    const tables = await source.exportBackup();
    const parsed = parseBackup(serializeBackup(buildBackupData(tables, DEFAULT_STATE)));

    const target = new LocalStorageTradeStore();
    await target.saveOrder(makeOrder({ id: 'ord-old', symbol: 'MSFT' }));
    await target.restoreBackup(parsed.tables);
    await assertRestored(target);
    expect((await target.listOrders())[0]?.id).toBe('ord-1');
  });

  it('preserves the local state (recipes and broker registrations)', async () => {
    const source = new LocalStorageTradeStore();
    await seed(source);
    const parsed = parseBackup(
      serializeBackup(buildBackupData(await source.exportBackup(), DEFAULT_STATE)),
    );
    expect(parsed.localState.recipes.length).toBe(DEFAULT_STATE.recipes.length);
    expect(parsed.localState.brokerAccounts.length).toBe(DEFAULT_STATE.brokerAccounts.length);
  });

  it('preserves tax lots, tax settings, realized gains, and recipe import provenance', () => {
    const tables: BackupTables = {
      orders: [],
      fills: [],
      plans: [],
      snapshots: [
        {
          brokerServerId: 'server-1',
          snapshot: {
            ...makeSnapshot(),
            positions: [
              {
                symbol: 'AAPL',
                quantity: 10,
                lastPrice: 200,
                currentValue: 2000,
                costBasis: 175,
                lots: [
                  { symbol: 'AAPL', quantity: 6, costBasisPerShare: 150, purchaseDate: '2025-01-15' },
                  { symbol: 'AAPL', quantity: 4, costBasisPerShare: 212.5 },
                ],
              },
            ],
          },
        },
      ],
      costBasis: { AAPL: 175 },
    };
    const localState = {
      ...DEFAULT_STATE,
      snapshots: {
        'server-1': tables.snapshots[0].snapshot,
      },
      recipes: [
        {
          ...DEFAULT_STATE.recipes[0],
          templateId: 'growth-dividend',
          importedAt: '2026-12-06T10:00:00.000Z',
        },
      ],
      settings: {
        ...DEFAULT_STATE.settings,
        lotSelectionMethod: 'highest-cost',
        assumedMarginalTaxRatePercent: 32,
      },
      taxRealizedGains: [
        {
          id: 'rg-1',
          symbol: 'AAPL',
          quantity: 2,
          salePrice: 210,
          proceeds: 420,
          costBasis: 300,
          gainLoss: 120,
          date: '2026-11-20',
          source: 'reconcile',
          dedupeKey: 'ext-tx-1',
        },
      ],
    };
    const restored = parseBackup(serializeBackup(buildBackupData(tables, localState)));
    const position = restored.tables.snapshots[0].snapshot.positions[0];
    expect(position?.lots).toEqual([
      { symbol: 'AAPL', quantity: 6, costBasisPerShare: 150, purchaseDate: '2025-01-15' },
      { symbol: 'AAPL', quantity: 4, costBasisPerShare: 212.5 },
    ]);
    // The same lots also survive via the localState snapshot path.
    expect(restored.localState.snapshots['server-1']?.positions[0].lots).toEqual(position?.lots);
    expect(restored.localState.recipes[0].templateId).toBe('growth-dividend');
    expect(restored.localState.recipes[0].importedAt).toBe('2026-12-06T10:00:00.000Z');
    expect(restored.localState.settings.lotSelectionMethod).toBe('highest-cost');
    expect(restored.localState.settings.assumedMarginalTaxRatePercent).toBe(32);
    expect(restored.localState.taxRealizedGains).toHaveLength(1);
    expect(restored.localState.taxRealizedGains?.[0].gainLoss).toBe(120);
  });

  it('drops lots whose symbol does not match the position and rejects a bad tax rate', () => {
    const tables: BackupTables = {
      orders: [],
      fills: [],
      plans: [],
      snapshots: [
        {
          brokerServerId: 'server-1',
          snapshot: {
            ...makeSnapshot(),
            positions: [
              {
                symbol: 'AAPL',
                quantity: 10,
                lastPrice: 200,
                currentValue: 2000,
                lots: [
                  { symbol: 'AAPL', quantity: 10, costBasisPerShare: 150 },
                  { symbol: 'MSFT', quantity: 5, costBasisPerShare: 300 },
                ],
              },
            ],
          },
        },
      ],
      costBasis: {},
    };
    const restored = parseBackup(serializeBackup(buildBackupData(tables, DEFAULT_STATE)));
    expect(restored.tables.snapshots[0].snapshot.positions[0].lots).toEqual([
      { symbol: 'AAPL', quantity: 10, costBasisPerShare: 150 },
    ]);
    const badRate = {
      ...DEFAULT_STATE,
      settings: { ...DEFAULT_STATE.settings, assumedMarginalTaxRatePercent: 150 },
    };
    expect(() => parseBackup(serializeBackup(buildBackupData(tables, badRate)))).toThrow(
      /between 0 and 100/,
    );
  });

  it('preserves tax-loss harvesting settings and records', () => {
    const tables: BackupTables = { orders: [], fills: [], plans: [], snapshots: [], costBasis: {} };
    const localState = {
      ...DEFAULT_STATE,
      settings: {
        ...DEFAULT_STATE.settings,
        tlhEnabled: true,
        tlhMinLossDollars: 250,
        tlhMinDeclinePercent: 8,
      },
      tlhProposals: [
        {
          id: 'tlh-1',
          symbol: 'VOO',
          brokerId: 'server-1',
          brokerName: 'Robinhood',
          shares: 10,
          currentPrice: 400,
          costBasisPerShare: 450,
          costBasisTotal: 4500,
          proceeds: 4000,
          harvestableLoss: 500,
          declinePercent: 11.11,
          estimatedTaxSaved: 110,
          replacementSymbol: 'VTI',
          replacementPrice: 250,
          replacementShares: 16,
          replacementNotional: 4000,
          lotsConsumed: [{ symbol: 'VOO', quantity: 10, costBasisPerShare: 450 }],
          holdSubstituteUntil: '2026-12-20',
          scannedAt: '2026-11-19T10:00:00.000Z',
        },
      ],
      tlhLastScanAt: '2026-11-19T10:00:00.000Z',
      tlhAcceptedHarvests: [
        { symbol: 'QQQ', harvestedAt: '2026-11-01T10:00:00.000Z', lossAmount: 300 },
      ],
      tlhDismissedProposals: [
        { symbol: 'DIA', dismissedAt: '2026-11-02T10:00:00.000Z', lossAmount: 80 },
      ],
    };
    const restored = parseBackup(serializeBackup(buildBackupData(tables, localState)));
    expect(restored.localState.settings.tlhEnabled).toBe(true);
    expect(restored.localState.settings.tlhMinLossDollars).toBe(250);
    expect(restored.localState.settings.tlhMinDeclinePercent).toBe(8);
    expect(restored.localState.tlhProposals).toHaveLength(1);
    expect(restored.localState.tlhProposals?.[0].symbol).toBe('VOO');
    expect(restored.localState.tlhLastScanAt).toBe('2026-11-19T10:00:00.000Z');
    expect(restored.localState.tlhAcceptedHarvests).toHaveLength(1);
    expect(restored.localState.tlhDismissedProposals).toHaveLength(1);
    const badDecline = {
      ...DEFAULT_STATE,
      settings: { ...DEFAULT_STATE.settings, tlhMinDeclinePercent: 150 },
    };
    expect(() => parseBackup(serializeBackup(buildBackupData(tables, badDecline)))).toThrow(
      /between 0 and 100/,
    );
  });
});

describe('backup validation', () => {
  it('rejects files that are not backups', () => {
    expect(() => parseBackup('not json')).toThrow(/Invalid backup file/);
    expect(() => parseBackup('{}')).toThrow(/Invalid backup file/);
    expect(() =>
      parseBackup(JSON.stringify({ format: 'something-else', version: 1 })),
    ).toThrow(/format/);
    expect(() =>
      parseBackup(
        JSON.stringify({ format: BACKUP_FORMAT, version: 99, exportedAt: '2026-11-24T00:00:00.000Z', tables: {}, localState: {} }),
      ),
    ).toThrow(/version/);
  });

  it('rejects bad rows inside an otherwise valid backup', () => {
    const good = buildBackupData(
      {
        orders: [],
        fills: [],
        plans: [],
        snapshots: [],
        costBasis: {},
      },
      DEFAULT_STATE,
    );
    const badSide = JSON.parse(serializeBackup(good)) as Record<string, unknown>;
    (badSide.tables as Record<string, unknown[]>).orders = [
      makeOrder({ side: 'HOLD' as never }),
    ];
    expect(() => parseBackup(JSON.stringify(badSide))).toThrow(/orders\[0\]\.side/);

    const badCostBasis = JSON.parse(serializeBackup(good)) as Record<string, unknown>;
    (badCostBasis.tables as Record<string, unknown>).costBasis = { AAPL: 'two hundred' };
    expect(() => parseBackup(JSON.stringify(badCostBasis))).toThrow(/costBasis/);

    const noTables = JSON.parse(serializeBackup(good)) as Record<string, unknown>;
    delete noTables.tables;
    expect(() => parseBackup(JSON.stringify(noTables))).toThrow(/tables/);
  });

  it('restore rejects invalid tables without changing existing data', async () => {
    const store = new SqliteTradeStore(createMemoryPersistence());
    await store.open();
    await store.saveOrder(makeOrder());
    const badTables = {
      orders: [makeOrder({ side: 'HOLD' as never })],
      fills: [],
      plans: [],
      snapshots: [],
      costBasis: {},
    } as unknown as BackupTables;
    await expect(store.restoreBackup(badTables)).rejects.toThrow(/Invalid backup file/);
    expect(await store.listOrders()).toHaveLength(1);
    expect((await store.listOrders())[0]?.symbol).toBe('AAPL');
    await store.close();
  });

  it('validateBackupTables accepts empty tables', () => {
    expect(
      validateBackupTables({ orders: [], fills: [], plans: [], snapshots: [], costBasis: {} }),
    ).toEqual({ orders: [], fills: [], plans: [], snapshots: [], costBasis: {} });
  });
});
