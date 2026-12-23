import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { getMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { BrokerConnectionConfig, McpConnectionStatus, Quote } from '../src/core/types/broker.js';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
}));

function makeServer(id: string, name: string, purpose?: 'broker' | 'data-source'): BrokerConnectionConfig {
  const server: BrokerConnectionConfig = {
    id,
    name,
    type: 'mcp',
    endpointUrl: `https://example.com/mcp/${id}`,
    supportsFractional: true,
    dryRun: true,
    firstConnectReconcile: { status: 'skipped', at: '2026-11-24T00:00:00.000Z' },
  };
  if (purpose !== undefined) server.purpose = purpose;
  return server;
}

function makeEmptySnapshot(serverId: string, brokerName: string): AccountSnapshot {
  return {
    accountId: serverId,
    brokerName,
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

function makeQuoteAdapter(
  quotes: Record<string, Quote | null>,
  connected = true,
  supportsQuotes?: boolean,
) {
  const fetchQuote = vi.fn(
    async (symbol: string): Promise<Quote | null> => quotes[symbol] ?? null,
  );
  return {
    adapter: {
      isConnected: () => connected,
      fetchQuote,
      ...(supportsQuotes === undefined ? {} : { supportsQuotes: () => supportsQuotes }),
    },
    fetchQuote,
  };
}

function installEmptyAccount(servers: BrokerConnectionConfig[], activeId: string) {
  const active = servers.find((server) => server.id === activeId) ?? servers[0];
  const mcpConnectionStatus: Record<string, McpConnectionStatus> = {};
  for (const server of servers) mcpConnectionStatus[server.id] = 'connected';
  useByoeStore.setState({
    brokerAccounts: servers,
    snapshots: { [activeId]: makeEmptySnapshot(activeId, active.name) },
    activeBrokerId: activeId,
    mcpConnectionStatus,
    targetPriceLookup: {},
    targetQuoteError: null,
    targetQuoteSource: {},
    targetQuotesLoading: false,
  });
  useByoeStore.getState().createNewRecipe('Target Quotes Fallback Test', [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ]);
}

describe('store: multi-MCP target quote fallback', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
  });

  it('sets a clear error when every target fails on the active broker', async () => {
    const alpaca = makeServer('alpaca', 'Alpaca');
    installEmptyAccount([alpaca], 'alpaca');
    const { adapter, fetchQuote } = makeQuoteAdapter({});
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(fetchQuote).toHaveBeenCalledTimes(3);
    expect(useByoeStore.getState().targetPriceLookup).toEqual({});
    expect(useByoeStore.getState().targetQuoteError).toBe(
      'Could not fetch prices for AAPL, MSFT, SCHD \u2014 the broker did not return quotes (tried Alpaca).',
    );
    expect(useByoeStore.getState().targetQuotesLoading).toBe(false);
  });

  it('falls back to a second connected MCP and records which server supplied each price', async () => {
    const alpaca = makeServer('alpaca', 'Alpaca');
    const robinhood = makeServer('robinhood', 'Robinhood');
    installEmptyAccount([alpaca, robinhood], 'alpaca');
    const alpacaQuotes = makeQuoteAdapter({});
    const robinhoodQuotes = makeQuoteAdapter({
      AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
      MSFT: { symbol: 'MSFT', bid: 399, ask: 401, last: null },
      SCHD: { symbol: 'SCHD', bid: null, ask: null, last: 100 },
    });
    vi.mocked(getMcpAdapter).mockImplementation((server: BrokerConnectionConfig) =>
      (server.id === 'robinhood' ? robinhoodQuotes.adapter : alpacaQuotes.adapter) as never,
    );
    await useByoeStore.getState().refreshTargetQuotes();
    expect(alpacaQuotes.fetchQuote).toHaveBeenCalledTimes(3);
    expect(robinhoodQuotes.fetchQuote).toHaveBeenCalledTimes(3);
    expect(useByoeStore.getState().targetPriceLookup).toEqual({ AAPL: 200, MSFT: 400, SCHD: 100 });
    expect(useByoeStore.getState().targetQuoteSource).toEqual({
      AAPL: 'Robinhood',
      MSFT: 'Robinhood',
      SCHD: 'Robinhood',
    });
    expect(useByoeStore.getState().targetQuoteError).toBeNull();
  });

  it('retries after the broker connects and clears the error', async () => {
    const alpaca = makeServer('alpaca', 'Alpaca');
    installEmptyAccount([alpaca], 'alpaca');
    const disconnected = makeQuoteAdapter({}, false);
    vi.mocked(getMcpAdapter).mockReturnValue(disconnected.adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(disconnected.fetchQuote).not.toHaveBeenCalled();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({});
    expect(useByoeStore.getState().targetQuoteError).toBe(
      'Could not fetch prices for AAPL, MSFT, SCHD \u2014 no broker is connected.',
    );
    const connected = makeQuoteAdapter({
      AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
      MSFT: { symbol: 'MSFT', bid: null, ask: null, last: 400 },
      SCHD: { symbol: 'SCHD', bid: null, ask: null, last: 100 },
    });
    vi.mocked(getMcpAdapter).mockReturnValue(connected.adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(connected.fetchQuote).toHaveBeenCalledTimes(3);
    expect(useByoeStore.getState().targetPriceLookup).toEqual({ AAPL: 200, MSFT: 400, SCHD: 100 });
    expect(useByoeStore.getState().targetQuoteError).toBeNull();
  });

  it('reports when no connected MCP exposes a quote tool', async () => {
    const alpaca = makeServer('alpaca', 'Alpaca');
    installEmptyAccount([alpaca], 'alpaca');
    const { adapter, fetchQuote } = makeQuoteAdapter({}, true, false);
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(fetchQuote).not.toHaveBeenCalled();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({});
    expect(useByoeStore.getState().targetQuoteError).toBe(
      'Could not fetch prices for AAPL, MSFT, SCHD \u2014 no connected MCP exposes a quote tool (tried Alpaca).',
    );
  });

  it('never takes a price from a data source without a quote tool', async () => {
    const alpaca = makeServer('alpaca', 'Alpaca');
    const tickerInside = makeServer('tickerinside', 'TickerInside', 'data-source');
    installEmptyAccount([alpaca, tickerInside], 'alpaca');
    const alpacaQuotes = makeQuoteAdapter({});
    const tickerInsideQuotes = makeQuoteAdapter(
      {
        AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
      },
      true,
      false,
    );
    vi.mocked(getMcpAdapter).mockImplementation((server: BrokerConnectionConfig) =>
      (server.id === 'tickerinside' ? tickerInsideQuotes.adapter : alpacaQuotes.adapter) as never,
    );
    await useByoeStore.getState().refreshTargetQuotes();
    expect(alpacaQuotes.fetchQuote).toHaveBeenCalledTimes(3);
    expect(tickerInsideQuotes.fetchQuote).not.toHaveBeenCalled();
    expect(useByoeStore.getState().targetPriceLookup).toEqual({});
    expect(useByoeStore.getState().targetQuoteError).toBe(
      'Could not fetch prices for AAPL, MSFT, SCHD \u2014 the broker did not return quotes (tried Alpaca).',
    );
  });

  it('proposes buys from cash on a drift check after quotes arrive', async () => {
    const alpaca = makeServer('alpaca', 'Alpaca');
    installEmptyAccount([alpaca], 'alpaca');
    const { adapter } = makeQuoteAdapter({
      AAPL: { symbol: 'AAPL', bid: null, ask: null, last: 200 },
      MSFT: { symbol: 'MSFT', bid: null, ask: null, last: 400 },
      SCHD: { symbol: 'SCHD', bid: null, ask: null, last: 100 },
    });
    vi.mocked(getMcpAdapter).mockReturnValue(adapter as never);
    await useByoeStore.getState().refreshTargetQuotes();
    const record = useByoeStore.getState().runDriftCheck();
    expect(record).not.toBeNull();
    const plan = useByoeStore.getState().getCalculatedPlan();
    expect(plan).not.toBeNull();
    expect(plan?.buyOrders.map((order) => order.symbol).sort()).toEqual(['AAPL', 'MSFT', 'SCHD']);
  });
});
