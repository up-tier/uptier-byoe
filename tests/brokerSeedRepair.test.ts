import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STATE,
  SEEDED_BROKER_VERSION,
  applyBrokerSeed,
} from '../src/core/storage/localStore.js';
import {
  createAlpacaHostedPaperRegistration,
  createRobinhoodRegistration,
  createTickerInsideRegistration,
} from '../src/core/broker/mcpRegistry.js';
import type { BrokerConnectionConfig } from '../src/core/broker/mcpRegistry.js';

describe('applyBrokerSeed retirement', () => {
  it('prunes the seeded TickerInside entry from an older seed version', () => {
    const state = {
      ...DEFAULT_STATE,
      brokerAccounts: [
        createRobinhoodRegistration(),
        createAlpacaHostedPaperRegistration(),
        createTickerInsideRegistration(),
      ],
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
    };
    const upgraded = applyBrokerSeed(state);
    expect(
      upgraded.brokerAccounts.find((account) => account.id === 'tickerinside'),
    ).toBeUndefined();
    expect(upgraded.seededBrokerVersion).toBe(SEEDED_BROKER_VERSION);
  });

  it('prunes a renamed seeded TickerInside entry too', () => {
    const state = {
      ...DEFAULT_STATE,
      brokerAccounts: [
        createRobinhoodRegistration(),
        createAlpacaHostedPaperRegistration(),
        { ...createTickerInsideRegistration(), name: 'My holdings feed' },
      ],
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
    };
    const upgraded = applyBrokerSeed(state);
    expect(
      upgraded.brokerAccounts.find((account) => account.id === 'tickerinside'),
    ).toBeUndefined();
  });

  it('leaves a user-owned server untouched', () => {
    const own: BrokerConnectionConfig = {
      ...createRobinhoodRegistration(),
      id: 'my-own-server',
      name: 'My own server',
      requiresAuth: true,
    };
    const state = {
      ...DEFAULT_STATE,
      brokerAccounts: [createRobinhoodRegistration(), own],
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
    };
    const upgraded = applyBrokerSeed(state);
    const mine = upgraded.brokerAccounts.find((account) => account.id === 'my-own-server');
    expect(mine).toBeDefined();
    expect(mine?.requiresAuth).toBe(true);
    expect(mine?.name).toBe('My own server');
  });

  it('does not touch requiresAuth on broker seeds', () => {
    const state = {
      ...DEFAULT_STATE,
      brokerAccounts: [
        { ...createRobinhoodRegistration(), requiresAuth: false },
        createAlpacaHostedPaperRegistration(),
        createTickerInsideRegistration(),
      ],
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
    };
    const upgraded = applyBrokerSeed(state);
    const robinhood = upgraded.brokerAccounts.find(
      (account) => account.id === 'robinhood-mcp',
    );
    expect(robinhood?.requiresAuth).toBe(false);
  });

  it('removes the retired seeded local Alpaca entry on upgrade', () => {
    const state = {
      ...DEFAULT_STATE,
      brokerAccounts: [
        { ...createRobinhoodRegistration(), id: 'alpaca-mcp', name: 'Alpaca' },
        createTickerInsideRegistration(),
      ],
      seededBrokerVersion: SEEDED_BROKER_VERSION - 1,
    };
    const upgraded = applyBrokerSeed(state);
    expect(upgraded.brokerAccounts.map((account) => account.id)).toEqual([
      'robinhood-mcp',
      'alpaca-hosted-paper',
      'moomoo',
    ]);
    expect(upgraded.seededBrokerVersion).toBe(SEEDED_BROKER_VERSION);
  });
});
