import { beforeEach, describe, expect, it } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import {
  createSleeve,
  getSleeveBrokerId,
  getSleeveBrokerIds,
  migrateSleeveBrokerIds,
  resolveDefaultSleeveBrokerId,
} from '../src/core/rebalancing/sleeves.js';
import type { Sleeve } from '../src/core/types/sleeve.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';
import { createTickerInsideRegistration } from '../src/core/broker/mcpRegistry.js';
import { canBeStrategyBroker } from '../src/core/types/broker.js';

function makeServer(id: string, name: string): BrokerConnectionConfig {
  return {
    id,
    name,
    type: 'mcp',
    endpointUrl: 'https://' + id + '.example.com/mcp',
    supportsFractional: true,
    dryRun: true,
    firstConnectReconcile: { status: 'skipped', at: '2026-11-24T00:00:00.000Z' },
  };
}

function makeSnapshot(accountId: string, brokerName: string, symbol: string, price: number): AccountSnapshot {
  return {
    accountId,
    brokerName,
    settledCash: 1000,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [{ symbol, quantity: 10, lastPrice: price, currentValue: 10 * price }],
    totalCash: 1000,
    totalInvestedEquity: 10 * price,
    totalAccountValue: 1000 + 10 * price,
    lastUpdated: '2026-11-24T00:00:00.000Z',
  };
}

function makeTrade(): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 1,
    notionalValue: 200,
    estimatedPrice: 200,
    currentWeight: 0.2,
    projectedWeight: 0.24,
    reason: 'Underweight',
    isFractional: false,
    status: 'PENDING',
    orderType: 'limit',
    limitPrice: 200,
  };
}

const ROBINHOOD = 'robinhood';
const ALPACA = 'alpaca';
const MOOMOO = 'moomoo';

function seedTwoBrokers() {
  useByoeStore.setState({
    brokerAccounts: [makeServer(ROBINHOOD, 'Robinhood'), makeServer(ALPACA, 'Alpaca')],
    snapshots: {
      [ROBINHOOD]: makeSnapshot(ROBINHOOD, 'Robinhood', 'AAPL', 200),
      [ALPACA]: makeSnapshot(ALPACA, 'Alpaca', 'MSFT', 300),
    },
    activeBrokerId: ROBINHOOD,
    mcpConnectionStatus: { [ROBINHOOD]: 'connected', [ALPACA]: 'connected' },
    sleeves: [],
    orders: [],
  });
}

describe('per-strategy broker assignment', () => {
  beforeEach(() => {
    seedTwoBrokers();
  });

  it('defaults a new sleeve to its account broker and keeps an explicit assignment', () => {
    const store = useByoeStore.getState();
    const growth = store.addSleeve({
      name: 'Growth',
      accountId: ROBINHOOD,
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      allocationPercent: 50,
    });
    const income = store.addSleeve({
      name: 'Income',
      accountId: ALPACA,
      brokerIds: [ALPACA],
      targetWeights: [{ symbol: 'MSFT', weight: 100 }],
      allocationPercent: 50,
    });
    try {
      expect(getSleeveBrokerIds(growth)).toEqual([ROBINHOOD]);
      expect(getSleeveBrokerId(growth)).toBe(ROBINHOOD);
      expect(getSleeveBrokerIds(income)).toEqual([ALPACA]);
      expect(useByoeStore.getState().sleeves.find((s) => s.id === growth.id)?.brokerIds).toEqual([ROBINHOOD]);
    } finally {
      useByoeStore.getState().removeSleeve(growth.id);
      useByoeStore.getState().removeSleeve(income.id);
    }
  });

  it('lets a sleeve pick Moomoo as its single broker', () => {
    const sleeve = createSleeve({
      name: 'Moomoo paper',
      accountId: MOOMOO,
      brokerIds: [MOOMOO],
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      allocationPercent: 50,
    });
    expect(getSleeveBrokerIds(sleeve)).toEqual([MOOMOO]);
    expect(getSleeveBrokerId(sleeve)).toBe(MOOMOO);
    expect(migrateSleeveBrokerIds(sleeve, MOOMOO).brokerIds).toEqual([MOOMOO]);
  });

  it('migrates sleeves saved before brokerIds existed to their account broker', () => {
    const legacy = createSleeve({
      name: 'Legacy',
      accountId: ROBINHOOD,
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      allocationPercent: 50,
    });
    const withoutBrokerIds = { ...legacy, brokerIds: undefined } as unknown as Sleeve;
    expect(migrateSleeveBrokerIds(withoutBrokerIds, ALPACA).brokerIds).toEqual([ROBINHOOD]);
    const noAccount = { ...legacy, accountId: '', brokerIds: [] } as unknown as Sleeve;
    expect(migrateSleeveBrokerIds(noAccount, ALPACA).brokerIds).toEqual([ALPACA]);
    expect(migrateSleeveBrokerIds(legacy, ALPACA).brokerIds).toEqual([ROBINHOOD]);
  });

  it('plans each sleeve against its own assigned broker snapshot, not the active one', () => {
    const store = useByoeStore.getState();
    const growth = store.addSleeve({
      name: 'Growth',
      accountId: ROBINHOOD,
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      allocationPercent: 50,
    });
    const income = store.addSleeve({
      name: 'Income',
      accountId: ALPACA,
      brokerIds: [ALPACA],
      targetWeights: [{ symbol: 'MSFT', weight: 100 }],
      allocationPercent: 50,
    });
    try {
      const plans = useByoeStore.getState().getSleevePlans();
      expect(plans).toHaveLength(2);
      const growthPlan = plans.find((p) => p.sleeve.id === growth.id);
      const incomePlan = plans.find((p) => p.sleeve.id === income.id);
      expect(growthPlan?.status).toBe('ready');
      expect(incomePlan?.status).toBe('ready');
      if (growthPlan?.status !== 'ready' || incomePlan?.status !== 'ready') {
        throw new Error('expected both sleeve plans to be ready');
      }
      // The active broker is Robinhood, but the Alpaca sleeve must still be
      // planned against Alpaca's snapshot (MSFT), never Robinhood's (AAPL).
      expect(growthPlan.brokerId).toBe(ROBINHOOD);
      expect(growthPlan.brokerName).toBe('Robinhood');
      expect(growthPlan.plan.sleeveSnapshot.accountId).toBe(ROBINHOOD);
      expect(incomePlan.brokerId).toBe(ALPACA);
      expect(incomePlan.brokerName).toBe('Alpaca');
      expect(incomePlan.plan.sleeveSnapshot.accountId).toBe(ALPACA);
      const incomeSymbols = [...incomePlan.plan.plan.sellOrders, ...incomePlan.plan.plan.buyOrders].map((t) => t.symbol);
      expect(incomeSymbols.every((s) => s === 'MSFT')).toBe(true);
    } finally {
      useByoeStore.getState().removeSleeve(growth.id);
      useByoeStore.getState().removeSleeve(income.id);
    }
  });

  it('blocks a sleeve whose assigned broker has no snapshot', () => {
    const store = useByoeStore.getState();
    const growth = store.addSleeve({
      name: 'Growth',
      accountId: ROBINHOOD,
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      allocationPercent: 50,
    });
    const income = store.addSleeve({
      name: 'Income',
      accountId: ALPACA,
      brokerIds: [ALPACA],
      targetWeights: [{ symbol: 'MSFT', weight: 100 }],
      allocationPercent: 50,
    });
    try {
      useByoeStore.setState((state) => ({
        snapshots: { [ROBINHOOD]: state.snapshots[ROBINHOOD] },
      }));
      const plans = useByoeStore.getState().getSleevePlans();
      const growthPlan = plans.find((p) => p.sleeve.id === growth.id);
      const incomePlan = plans.find((p) => p.sleeve.id === income.id);
      expect(growthPlan?.status).toBe('ready');
      expect(incomePlan?.status).toBe('blocked');
      if (incomePlan?.status !== 'blocked') throw new Error('expected the Alpaca sleeve to be blocked');
      expect(incomePlan.brokerId).toBe(ALPACA);
      expect(incomePlan.reason).toBe('Connect Alpaca to run this strategy');
    } finally {
      useByoeStore.getState().removeSleeve(growth.id);
      useByoeStore.getState().removeSleeve(income.id);
    }
  });

  it('blocks order placement when the assigned broker is disconnected', async () => {
    useByoeStore.setState({
      mcpConnectionStatus: { [ROBINHOOD]: 'connected', [ALPACA]: 'disconnected' },
    });
    const result = await useByoeStore.getState().executeMcpOrderBatch(ALPACA, [makeTrade()]);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('Connect Alpaca to run this strategy');
    expect(result.results).toEqual([]);
  });

  it('switching a sleeve to another broker re-routes its plan to that broker', () => {
    const store = useByoeStore.getState();
    const income = store.addSleeve({
      name: 'Income',
      accountId: ALPACA,
      brokerIds: [ALPACA],
      targetWeights: [{ symbol: 'MSFT', weight: 100 }],
      allocationPercent: 50,
    });
    try {
      const before = useByoeStore.getState().getSleevePlans().find((p) => p.sleeve.id === income.id);
      if (before?.status !== 'ready') throw new Error('expected the Alpaca sleeve plan to be ready');
      expect(before.plan.sleeveSnapshot.accountId).toBe(ALPACA);
      useByoeStore.getState().updateSleeve(income.id, { brokerIds: [ROBINHOOD] });
      const moved = useByoeStore.getState().sleeves.find((s) => s.id === income.id);
      expect(moved?.brokerIds).toEqual([ROBINHOOD]);
      expect(moved?.accountId).toBe(ROBINHOOD);
      const after = useByoeStore.getState().getSleevePlans().find((p) => p.sleeve.id === income.id);
      expect(after?.status).toBe('ready');
      if (after?.status !== 'ready') throw new Error('expected the moved sleeve plan to be ready');
      expect(after.brokerId).toBe(ROBINHOOD);
      expect(after.plan.sleeveSnapshot.accountId).toBe(ROBINHOOD);
    } finally {
      useByoeStore.getState().removeSleeve(income.id);
    }
  });
});

describe('resolveDefaultSleeveBrokerId', () => {
  const mcpIds = ['robinhood', 'alpaca'];

  it('keeps the active broker when it is an MCP server', () => {
    expect(resolveDefaultSleeveBrokerId('alpaca', mcpIds, 'csv-broker-1')).toBe('alpaca');
  });

  it('falls back to the first MCP server when the active broker is a CSV-import account', () => {
    // A CSV import makes its account active, but a CSV account is not an MCP
    // server and is not an option in the add-sleeve form: the default must
    // still be an MCP server, or the form displays one broker while the
    // sleeve is created on another.
    expect(resolveDefaultSleeveBrokerId('csv-broker-1', mcpIds, 'csv-broker-1')).toBe('robinhood');
  });

  it('falls back to the first MCP server when no broker is active', () => {
    expect(resolveDefaultSleeveBrokerId('', mcpIds, 'csv-broker-1')).toBe('robinhood');
  });

  it('falls back to the snapshot account when no MCP server is registered', () => {
    expect(resolveDefaultSleeveBrokerId('csv-broker-1', [], 'csv-broker-1')).toBe('csv-broker-1');
  });

  it('returns empty when there is no MCP server and no snapshot account', () => {
    expect(resolveDefaultSleeveBrokerId('', [], undefined)).toBe('');
  });
});

describe('a data-source entry can never be assigned to a strategy', () => {
  beforeEach(() => {
    useByoeStore.setState({
      brokerAccounts: [makeServer(ROBINHOOD, 'Robinhood'), createTickerInsideRegistration()],
      snapshots: { [ROBINHOOD]: makeSnapshot(ROBINHOOD, 'Robinhood', 'AAPL', 200) },
      activeBrokerId: ROBINHOOD,
      mcpConnectionStatus: { [ROBINHOOD]: 'connected' },
      sleeves: [],
      orders: [],
    });
  });

  it('refuses to create a sleeve on the data source', () => {
    expect(() =>
      useByoeStore.getState().addSleeve({
        name: 'Holdings',
        accountId: 'tickerinside',
        brokerIds: ['tickerinside'],
        targetWeights: [{ symbol: 'AAPL', weight: 100 }],
        allocationPercent: 100,
      }),
    ).toThrow('read-only data source');
  });

  it('refuses to move an existing sleeve onto the data source', () => {
    const sleeve = useByoeStore.getState().addSleeve({
      name: 'Core',
      accountId: ROBINHOOD,
      brokerIds: [ROBINHOOD],
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      allocationPercent: 100,
    });
    expect(() => useByoeStore.getState().updateSleeve(sleeve.id, { brokerIds: ['tickerinside'] })).toThrow(
      'read-only data source',
    );
  });

  it('never offers the data source as a default sleeve broker', () => {
    const ids = useByoeStore
      .getState()
      .brokerAccounts.filter((account) => account.type === 'mcp' && canBeStrategyBroker(account))
      .map((account) => account.id);
    expect(ids).not.toContain('tickerinside');
    expect(resolveDefaultSleeveBrokerId('tickerinside', ids, undefined)).toBe(ROBINHOOD);
  });

  it('refuses to make the data source the active broker', () => {
    expect(() => useByoeStore.getState().setActiveBroker('tickerinside')).toThrow('read-only data source');
  });
});
