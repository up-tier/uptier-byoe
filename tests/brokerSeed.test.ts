import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_STATE,
  LocalStoreManager,
  SEEDED_BROKER_VERSION,
  applyBrokerSeed,
  getSeededBrokerAccounts,
} from '../src/core/storage/localStore.js';
import {
  createAlpacaHostedPaperRegistration,
  createRobinhoodRegistration,
} from '../src/core/broker/mcpRegistry.js';
import type { BrokerConnectionConfig } from '../src/core/broker/mcpRegistry.js';

// LocalStore guards on `window` and reads `localStorage`, both of which are
// absent in Vitest's default node environment. Install both mocks so
// loadState exercises the stored-list path instead of the fresh-install path.
const STORAGE_KEY = 'uptier_byoe_state_v2'; // M1: state moved to the v2 key (encrypted when a keychain is available; plaintext fallback in tests, which have no vault bridge)

function installStorageMock() {
  const store = new Map<string, string>();
  (globalThis as any).window = globalThis;
  (globalThis as any).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    length: 0,
    key: () => null,
  };
  return store;
}

function editedRobinhood(): BrokerConnectionConfig {
  return { ...createRobinhoodRegistration(), name: 'My Robinhood', dryRun: false };
}

function storedState(
  brokerAccounts: BrokerConnectionConfig[],
  seededBrokerVersion?: number,
) {
  return {
    ...DEFAULT_STATE,
    brokerAccounts,
    seededBrokerVersion,
  };
}

function readStored(store: Map<string, string>) {
  const raw = store.get(STORAGE_KEY);
  expect(raw).toBeDefined();
  return JSON.parse(raw as string);
}

describe('broker seed (SEED-ONCE-PER-UPGRADE)', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = installStorageMock();
  });

  it('adds the missing seeded brokers (Alpaca hosted paper and Moomoo) to an existing stored list that only has Robinhood', () => {
    LocalStoreManager.saveState(storedState([editedRobinhood()]));
    const loaded = LocalStoreManager.loadState();
    expect(loaded.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      
      'alpaca-hosted-paper',
      'moomoo',
    ]);
    expect(loaded.brokerAccounts[0].name).toBe('My Robinhood');
    expect(loaded.brokerAccounts[0].dryRun).toBe(false);
    expect(loaded.brokerAccounts[1].name).toBe('Alpaca (hosted, paper)');
    expect(loaded.brokerAccounts[1].tradingMode).toBe('paper');
    expect(loaded.brokerAccounts[1].dryRun).toBe(true);
    expect(loaded.brokerAccounts[1].transport).toBe('streamable-http');
    expect(loaded.brokerAccounts[1].endpointUrl).toBe('https://paper-api.alpaca.markets/mcp');
    expect(loaded.brokerAccounts[2].name).toBe('Moomoo');
    expect(loaded.brokerAccounts[2].tradingMode).toBe('paper');
    expect(loaded.brokerAccounts[2].dryRun).toBe(true);
    expect(loaded.brokerAccounts[2].transport).toBe('streamable-http');
    expect(loaded.brokerAccounts[2].endpointUrl).toBe('https://mcp.moomoo.com/mcp');
    expect(loaded.seededBrokerVersion).toBe(SEEDED_BROKER_VERSION);
    // The seeded state is persisted, so a relaunch does not seed again.
    expect(readStored(store).brokerAccounts.map((account: BrokerConnectionConfig) => account.id)).toEqual([
      'robinhood-mcp',
      
      'alpaca-hosted-paper',
      'moomoo',
    ]);
  });

  it('does not duplicate or overwrite an existing Robinhood entry', () => {
    LocalStoreManager.saveState(storedState([editedRobinhood(), createAlpacaHostedPaperRegistration()]));
    const loaded = LocalStoreManager.loadState();
    expect(loaded.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      
      'alpaca-hosted-paper',
      'moomoo',
    ]);
    expect(loaded.brokerAccounts[0].name).toBe('My Robinhood');
    expect(loaded.brokerAccounts[0].dryRun).toBe(false);
    expect(loaded.brokerAccounts[1].name).toBe('Alpaca (hosted, paper)');
    expect(loaded.brokerAccounts[2].name).toBe('Moomoo');
    expect(loaded.brokerAccounts[2].tradingMode).toBe('paper');
    expect(loaded.brokerAccounts[2].dryRun).toBe(true);
    expect(loaded.seededBrokerVersion).toBe(SEEDED_BROKER_VERSION);
  });

  it('leaves a fresh install unchanged', () => {
    const loaded = LocalStoreManager.loadState();
    expect(loaded).toEqual(DEFAULT_STATE);
    expect(loaded.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      
      'alpaca-hosted-paper',
      'moomoo',
      'mock-fidelity-csv',
    ]);
    expect(store.get(STORAGE_KEY)).toBeUndefined();
  });

  it('does not resurrect a deliberately deleted broker', () => {
    const fidelity = DEFAULT_STATE.brokerAccounts.find(
      (account) => account.id === 'mock-fidelity-csv',
    ) as BrokerConnectionConfig;
    LocalStoreManager.saveState(storedState([editedRobinhood(), fidelity], SEEDED_BROKER_VERSION));
    const loaded = LocalStoreManager.loadState();
    expect(loaded.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      'mock-fidelity-csv',
    ]);
    expect(loaded.seededBrokerVersion).toBe(SEEDED_BROKER_VERSION);
  });

  it('does not re-add a broker deleted after an earlier seed run', () => {
    LocalStoreManager.saveState(storedState([editedRobinhood()], SEEDED_BROKER_VERSION));
    const loaded = LocalStoreManager.loadState();
    expect(loaded.brokerAccounts.map((account) => account.id)).toEqual(['robinhood-mcp']);
  });

  it('does not re-add Moomoo after it was deliberately deleted', () => {
    LocalStoreManager.saveState(storedState([editedRobinhood(), createAlpacaHostedPaperRegistration()], SEEDED_BROKER_VERSION));
    const loaded = LocalStoreManager.loadState();
    expect(loaded.brokerAccounts.map((account) => account.id)).toEqual(['robinhood-mcp', 'alpaca-hosted-paper']);
    expect(loaded.brokerAccounts.length).toBe(2);
  });

  it('seeds Moomoo paper-first with dry-run on', () => {
    const seeded = applyBrokerSeed({
      ...DEFAULT_STATE,
      brokerAccounts: [editedRobinhood()],
      seededBrokerVersion: undefined,
    });
    const moomoo = seeded.brokerAccounts.find(
      (account) => account.id === 'moomoo',
    );
    expect(moomoo?.name).toBe('Moomoo');
    expect(moomoo?.tradingMode).toBe('paper');
    expect(moomoo?.dryRun).toBe(true);
    expect(moomoo?.requiresAuth).toBe(true);
    expect(moomoo?.supportsFractional).toBe(false);
    expect(moomoo?.notes).toContain('SIMULATE');
    expect(moomoo?.notes).toContain('not verified live');
  });

  it('seeds Alpaca (hosted, paper) paper-first with dry-run on', () => {
    const seeded = applyBrokerSeed({
      ...DEFAULT_STATE,
      brokerAccounts: [editedRobinhood()],
      seededBrokerVersion: undefined,
    });
    const hosted = seeded.brokerAccounts.find((account) => account.id === 'alpaca-hosted-paper');
    expect(hosted).toBeDefined();
    expect(hosted?.name).toBe('Alpaca (hosted, paper)');
    expect(hosted?.transport).toBe('streamable-http');
    expect(hosted?.endpointUrl).toBe('https://paper-api.alpaca.markets/mcp');
    expect(hosted?.command).toBeUndefined();
    expect(hosted?.tradingMode).toBe('paper');
    expect(hosted?.dryRun).toBe(true);
    expect(hosted?.requiresAuth).toBe(true);
    expect(hosted?.supportsFractional).toBe(true);
    expect(hosted?.tradingConfirmed).toBe(false);
    expect(hosted?.notes).toContain('Paper only');
    expect(hosted?.notes).toContain('not seeded');
  });
});

describe('applyBrokerSeed', () => {
  it('leaves an already-seeded state untouched', () => {
    const state = {
      ...DEFAULT_STATE,
      brokerAccounts: [editedRobinhood()],
      seededBrokerVersion: SEEDED_BROKER_VERSION,
    };
    expect(applyBrokerSeed(state)).toBe(state);
  });

  it('merges only the missing seeded brokers without touching edited entries', () => {
    const state = { ...DEFAULT_STATE, brokerAccounts: [editedRobinhood()], seededBrokerVersion: undefined };
    const seeded = applyBrokerSeed(state);
    expect(seeded.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      
      'alpaca-hosted-paper',
      'moomoo',
    ]);
    expect(seeded.brokerAccounts[0].name).toBe('My Robinhood');
    expect(seeded.brokerAccounts[0].dryRun).toBe(false);
    
    expect(seeded.brokerAccounts[1].name).toBe('Alpaca (hosted, paper)');
    expect(seeded.brokerAccounts[1].endpointUrl).toBe('https://paper-api.alpaca.markets/mcp');
    expect(seeded.brokerAccounts[2].name).toBe('Moomoo');
  });
});

describe('TickerInside retirement', () => {
  it('is not seeded as a broker entry', () => {
    const seeded = getSeededBrokerAccounts();
    expect(seeded.find((account) => account.id === 'tickerinside')).toBeUndefined();
    expect(
      DEFAULT_STATE.brokerAccounts.find((account) => account.id === 'tickerinside'),
    ).toBeUndefined();
  });

  it('prunes the seeded TickerInside entry from saved state on upgrade', () => {
    const state = {
      ...DEFAULT_STATE,
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
      brokerAccounts: [
        editedRobinhood(),
        createAlpacaHostedPaperRegistration(),
        {
          ...createAlpacaHostedPaperRegistration(),
          id: 'tickerinside',
          name: 'TickerInside (holdings data, read-only)',
          purpose: 'data-source' as const,
        },
      ],
    };
    const migrated = applyBrokerSeed(state);
    expect(migrated.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      'alpaca-hosted-paper',
      'moomoo',
    ]);
    expect(migrated.seededBrokerVersion).toBe(SEEDED_BROKER_VERSION);
  });

  it('moves the active broker off the retired TickerInside entry', () => {
    const state = {
      ...DEFAULT_STATE,
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
      activeBrokerId: 'tickerinside',
      brokerAccounts: [
        editedRobinhood(),
        {
          ...createAlpacaHostedPaperRegistration(),
          id: 'tickerinside',
          name: 'TickerInside (holdings data, read-only)',
          purpose: 'data-source' as const,
        },
      ],
    };
    const migrated = applyBrokerSeed(state);
    expect(migrated.activeBrokerId).toBe('robinhood-mcp');
  });
});
