import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SqliteTradeStore,
  createEncryptedFilePersistence,
  createFilePersistence,
} from '../src/core/storage/sqliteStore';
import {
  ENCRYPTED_DB_MAGIC,
  generateDatabaseKey,
} from '../src/core/storage/dbEncryption';
import type { PlacedOrder } from '../src/core/types/orders';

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

async function tempDbPath(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'byoe-sqlite-enc-'));
  return { dir, file: join(dir, 'uptier-byoe.sqlite') };
}

describe('SqliteTradeStore with encrypted file persistence', () => {
  it('writes ciphertext to disk and reopens with the same key', async () => {
    const { dir, file } = await tempDbPath();
    const key = await generateDatabaseKey();
    try {
      const store = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key),
      );
      await store.open();
      await store.saveOrder(makeOrder());
      await store.close();

      const raw = await readFile(file);
      expect(raw.subarray(0, 8).toString('latin1')).toBe(ENCRYPTED_DB_MAGIC);
      expect(Buffer.from(raw).includes(Buffer.from('AAPL'))).toBe(false);
      expect(Buffer.from(raw).includes(Buffer.from('SQLite format'))).toBe(false);

      const reopened = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key),
      );
      await reopened.open();
      expect(await reopened.listOrders()).toHaveLength(1);
      expect((await reopened.listOrders())[0]?.symbol).toBe('AAPL');
      await reopened.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('cannot be opened with a different key', async () => {
    const { dir, file } = await tempDbPath();
    const key = await generateDatabaseKey();
    const otherKey = await generateDatabaseKey();
    try {
      const store = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key),
      );
      await store.open();
      await store.saveOrder(makeOrder());
      await store.close();

      const reopened = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), otherKey),
      );
      await expect(reopened.open()).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads a legacy plaintext database and re-saves it encrypted', async () => {
    const { dir, file } = await tempDbPath();
    const key = await generateDatabaseKey();
    try {
      const plain = new SqliteTradeStore(createFilePersistence(file));
      await plain.open();
      await plain.saveOrder(makeOrder());
      await plain.close();
      expect((await readFile(file)).subarray(0, 15).toString('latin1')).toBe(
        'SQLite format 3',
      );

      const encrypted = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key),
      );
      await encrypted.open();
      expect(await encrypted.listOrders()).toHaveLength(1);
      await encrypted.close();

      const raw = await readFile(file);
      expect(raw.subarray(0, 8).toString('latin1')).toBe(ENCRYPTED_DB_MAGIC);

      const reopened = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key),
      );
      await reopened.open();
      expect(await reopened.listOrders()).toHaveLength(1);
      await reopened.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('SQLite file permissions and legacy plaintext migration', () => {
  it('writes the database file with mode 0o600 and leaves no temp file behind', async () => {
    const { dir, file } = await tempDbPath();
    const key = await generateDatabaseKey();
    try {
      const store = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key),
      );
      await store.open();
      await store.saveOrder(makeOrder());
      await store.close();
      const { mode } = await stat(file);
      expect(mode & 0o777).toBe(0o600);
      const entries = await readdir(dir);
      expect(entries).toContain('uptier-byoe.sqlite');
      expect(entries.filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('calls onLegacyPlaintext when a legacy plaintext database is read', async () => {
    const { dir, file } = await tempDbPath();
    const key = await generateDatabaseKey();
    try {
      const plain = new SqliteTradeStore(createFilePersistence(file));
      await plain.open();
      await plain.saveOrder(makeOrder());
      await plain.close();
      let calls = 0;
      const encrypted = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key, () => {
          calls += 1;
        }),
      );
      await encrypted.open();
      expect(calls).toBeGreaterThan(0);
      expect(await encrypted.listOrders()).toHaveLength(1);
      await encrypted.close();
      let secondCalls = 0;
      const reopened = new SqliteTradeStore(
        createEncryptedFilePersistence(createFilePersistence(file), key, () => {
          secondCalls += 1;
        }),
      );
      await reopened.open();
      expect(secondCalls).toBe(0);
      await reopened.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
