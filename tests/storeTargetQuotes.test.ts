import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig, Quote } from '../src/core/types/broker.js';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
}));

function makeServer(): BrokerConnectionConfig {
  return {
    id: 'server-1',
    name: 'Robinhood',
    type: 'mcp',
    endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    supportsFractional: true,
    dryRun: true,
    firstConnectReconcile: { status: 'skipped', at: '2026-11-24T00:00:00.000Z' },
  };
}

function makeEmptySnapshot(): AccountSnapshot {
  return {
    accountId: 'server-1',
    brokerName: 'Robinhood',
    settledCash: 10000,
    unsettledCash: 0,
    totalAccountValue: 10000,
    totalInvestedEquity: 0,
    totalCash: 10000,
    positions: [],
    cashSweeps: [],
    lastUpdated: '2026-11-24T10:00:00.000Z',
  };
}

function makeQuoteAdapter(quotes: Record<string, Quote | null>, connected = true) {
  const fetchQuote = vi.fn(
    async (symbol: string): Promise<Quote | null> => quotes[symbol] ?? null,
  );
  return {
    adapter: { isConnected: () => connected, fetchQuote },
    fetchQuote,
  };
}

function installEmptyAccount() {
  useByoeStore.setState({
    brokerAccounts: [makeServer()],
    snapshots: { 'server-1': makeEmptySnapshot() },
    activeBrokerId: 'server-1',
    mcpConnectionStatus: { 'server-1': 'connected' },
    targetPriceLookup: {},
    targetQuotesLoading: false,
  });
  useByoeStore.getState().createNewRecipe('Target Quotes Test', [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ]);
}

describe('store: target quotes for unheld recipe targets', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
    installEmptyAccount();
  });
  it('fetches prices for unheld targets and proposes buys from cash', async () => {
    const { adapter, fetchQuote } = makeQuoteAdapter({
      AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
      MSFT: { symbol: 'MSFT', bid: 399, ask: 401, last: null },
      SCHD: null,
    });
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    const before = useByoeStore.getState().getCalculatedPlan();
    expect(before).not.toBeNull();
    expect(before?.buyOrders).toHaveLength(0);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(fetchQuote).toHaveBeenCalledTimes(3);
    expect(fetchQuote).toHaveBeenCalledWith('AAPL');
    expect(fetchQuote).toHaveBeenCalledWith('MSFT');
    expect(fetchQuote).toHaveBeenCalledWith('SCHD');
    expect(useByoeStore.getState().targetPriceLookup).toEqual({ AAPL: 200, MSFT: 400 });
    expect(useByoeStore.getState().targetQuotesLoading).toBe(false);
    const plan = useByoeStore.getState().getCalculatedPlan();
    expect(plan).not.toBeNull();
    expect(plan).not.toBe(before);
    expect(plan?.buyOrders.map((order) => order.symbol).sort()).toEqual(['AAPL', 'MSFT']);
    expect(plan?.skippedTargets).toContainEqual(
      expect.objectContaining({
        symbol: 'SCHD',
        side: 'BUY',
        reason: 'No price available for SCHD \u2014 quote unavailable; skipped.',
      }),
    );
    expect(useByoeStore.getState().getCalculatedPlan()).toBe(plan);
  });

  it('does not quote targets the account already holds', async () => {
    useByoeStore.setState((state) => ({
      snapshots: {
        ...state.snapshots,
        'server-1': {
          ...makeEmptySnapshot(),
          positions: [{ symbol: 'AAPL', quantity: 10, lastPrice: 200, currentValue: 2000 }],
          settledCash: 8000,
          totalCash: 8000,
          totalInvestedEquity: 2000,
          totalAccountValue: 10000,
        },
      },
    }));
    const { adapter, fetchQuote } = makeQuoteAdapter({
      MSFT: { symbol: 'MSFT', bid: null, ask: null, last: 400 },
      SCHD: { symbol: 'SCHD', bid: null, ask: null, last: 100 },
    });
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(fetchQuote).toHaveBeenCalledTimes(2);
    expect(fetchQuote).not.toHaveBeenCalledWith('AAPL');
    expect(useByoeStore.getState().targetPriceLookup).toEqual({ MSFT: 400, SCHD: 100 });
  });
  it('keeps a previously fetched price when a re-fetch fails', async () => {
    const { adapter, fetchQuote } = makeQuoteAdapter({
      AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
      MSFT: { symbol: 'MSFT', bid: null, ask: null, last: 400 },
      SCHD: { symbol: 'SCHD', bid: null, ask: null, last: 100 },
    });
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({ AAPL: 200, MSFT: 400, SCHD: 100 });
    fetchQuote.mockImplementation(async (symbol: string): Promise<Quote | null> => {
      if (symbol === 'AAPL') throw new Error('quote tool down');
      return null;
    });
    await useByoeStore.getState().refreshTargetQuotes();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({ AAPL: 200, MSFT: 400, SCHD: 100 });
    expect(useByoeStore.getState().targetQuotesLoading).toBe(false);
  });

  it('does nothing when the broker is not connected', async () => {
    const { adapter, fetchQuote } = makeQuoteAdapter({}, false);
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(fetchQuote).not.toHaveBeenCalled();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({});
    expect(useByoeStore.getState().targetQuotesLoading).toBe(false);
  });

  it('does nothing when there is no broker', async () => {
    const { adapter, fetchQuote } = makeQuoteAdapter({
      AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
    });
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    useByoeStore.setState({ brokerAccounts: [], activeBrokerId: '' });
    await useByoeStore.getState().refreshTargetQuotes();
    expect(fetchQuote).not.toHaveBeenCalled();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({});
  });
});
