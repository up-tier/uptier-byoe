import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearTickerInsideHoldingsCache,
  fetchTickerInsideHoldings,
  mapTickerInsideHoldingsResult,
  pickTickerInsideHoldingsTool,
  TICKERINSIDE_HOLDINGS_LIMIT,
  type TickerInsideMcpClient,
} from '../src/core/recipe/tickerInside.js';

/** Live-shaped `get_etf_holdings` payload for VOO (SEC Form N-PORT). */
const VOO_MCP_RESULT = {
  ticker: 'VOO',
  holdings_as_of: '2026-09-30',
  holdings_source: 'SEC Form N-PORT',
  freshness:
    'Holdings as filed with the SEC for the quarter ended 2026-09-30. No daily issuer file is read for this ETF, so quote that date.',
  page_url: 'https://tickerinside.com/etf/voo',
  holdings: [
    { ticker: 'NVDA', weight_pct: 8.38 },
    { ticker: 'AAPL', weight_pct: 7.37 },
    { ticker: 'MSFT', weight_pct: 6.5 },
    { ticker: 'PSKY', weight_pct: 0.01 },
  ],
};

/** Live-shaped `get_etf_holdings` payload for IVV (issuer file). */
const IVV_MCP_RESULT = {
  ticker: 'IVV',
  holdings_as_of: '2026-11-25',
  holdings_source: 'issuer file',
  page_url: 'https://tickerinside.com/etf/ivv',
  holdings: [
    { ticker: 'AAPL', weight_pct: 8.37 },
    { ticker: 'MSFT', weight_pct: 5.87 },
    { ticker: 'NVDA', weight_pct: 5.28 },
  ],
};

const NOW = new Date('2026-11-28T12:00:00.000Z');

class FakeMcpClient implements TickerInsideMcpClient {
  connectCalls = 0;
  disconnectCalls = 0;
  connected = false;
  failNextToolCall = false;
  toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

  constructor(
    private readonly tools: string[] = ['get_etf_holdings'],
    private readonly results: Record<string, unknown> = { VOO: VOO_MCP_RESULT },
    private readonly connectOk = true,
  ) {}

  async connect(): Promise<boolean> {
    this.connectCalls += 1;
    this.connected = this.connectOk;
    return this.connectOk;
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getLastError(): string | null {
    return this.connectOk ? null : 'connection refused';
  }

  getTools(): string[] {
    return [...this.tools];
  }

  async callToolByName(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    this.toolCalls.push({ name, args });
    if (this.failNextToolCall) {
      this.failNextToolCall = false;
      throw new Error('session expired');
    }
    return this.results[String(args.ticker)] ?? this.results.VOO;
  }
}

describe('mapTickerInsideHoldingsResult', () => {
  it('maps a VOO N-PORT payload with weights and the N-PORT as-of date', () => {
    const snapshot = mapTickerInsideHoldingsResult(VOO_MCP_RESULT, 'voo', NOW);
    expect(snapshot.etf).toBe('VOO');
    expect(snapshot.asOfDate).toBe('2026-09-30');
    expect(snapshot.sourceLabel).toBe('TickerInside (SEC Form N-PORT)');
    expect(snapshot.sourceUrl).toBe('https://tickerinside.com/etf/voo');
    expect(snapshot.fetchedAt).toBe('2026-11-28T12:00:00.000Z');
    expect(snapshot.holdings).toEqual([
      { symbol: 'NVDA', weight: 8.38 },
      { symbol: 'AAPL', weight: 7.37 },
      { symbol: 'MSFT', weight: 6.5 },
      { symbol: 'PSKY', weight: 0.01 },
    ]);
    expect(snapshot.holdings[0].name).toBeUndefined();
  });

  it('maps an IVV issuer-file payload with the fresh as-of date', () => {
    const snapshot = mapTickerInsideHoldingsResult(IVV_MCP_RESULT, 'IVV', NOW);
    expect(snapshot.asOfDate).toBe('2026-11-25');
    expect(snapshot.sourceLabel).toBe('TickerInside (issuer file)');
    expect(snapshot.sourceUrl).toBe('https://tickerinside.com/etf/ivv');
    expect(snapshot.holdings[0]).toEqual({ symbol: 'AAPL', weight: 8.37 });
  });

  it('sorts by weight, drops zero weights, and merges duplicates', () => {
    const snapshot = mapTickerInsideHoldingsResult(
      {
        holdings_as_of: '2026-11-25',
        holdings_source: 'issuer file',
        holdings: [
          { ticker: 'MSFT', weight_pct: 2 },
          { ticker: 'AAPL', weight_pct: 6 },
          { ticker: 'MSFT', weight_pct: 3 },
          { ticker: 'ZERO', weight_pct: 0 },
          { ticker: 'BAD', weight_pct: 'nope' },
          { ticker: '', weight_pct: 9 },
        ],
      },
      'IVV',
      NOW,
    );
    expect(snapshot.holdings).toEqual([
      { symbol: 'AAPL', weight: 6 },
      { symbol: 'MSFT', weight: 5 },
    ]);
  });

  it('falls back to the fund page URL and a bare TickerInside label', () => {
    const snapshot = mapTickerInsideHoldingsResult(
      { holdings_as_of: '2026-11-25', holdings: [{ ticker: 'AAPL', weight_pct: 8 }] },
      'ivv',
      NOW,
    );
    expect(snapshot.sourceLabel).toBe('TickerInside');
    expect(snapshot.sourceUrl).toBe('https://tickerinside.com/etf/ivv');
  });

  it('throws when the date, list, or holdings are missing', () => {
    expect(() => mapTickerInsideHoldingsResult({ holdings: [] }, 'VOO', NOW)).toThrow(
      /no holdings date/,
    );
    expect(() =>
      mapTickerInsideHoldingsResult({ holdings_as_of: '2026-09-30' }, 'VOO', NOW),
    ).toThrow(/no holdings list/);
    expect(() =>
      mapTickerInsideHoldingsResult({ holdings_as_of: '2026-09-30', holdings: [] }, 'VOO', NOW),
    ).toThrow(/no holdings with a weight/);
    expect(() => mapTickerInsideHoldingsResult(null, 'VOO', NOW)).toThrow(
      /unexpected holdings result/,
    );
  });
});

describe('pickTickerInsideHoldingsTool', () => {
  it('prefers the exact get_etf_holdings tool', () => {
    expect(
      pickTickerInsideHoldingsTool(['list_etfs', 'get_etf_holdings', 'get_fund_holdings']),
    ).toBe('get_etf_holdings');
  });

  it('matches the exact name case-insensitively', () => {
    expect(pickTickerInsideHoldingsTool(['GET_ETF_HOLDINGS'])).toBe('GET_ETF_HOLDINGS');
  });

  it('falls back to any tool whose name mentions holdings', () => {
    expect(pickTickerInsideHoldingsTool(['list_etfs', 'get_fund_holdings'])).toBe(
      'get_fund_holdings',
    );
  });

  it('throws listing the discovered tools when there is no holdings tool', () => {
    expect(() => pickTickerInsideHoldingsTool(['list_etfs', 'search'])).toThrow(
      /list_etfs, search/,
    );
    expect(() => pickTickerInsideHoldingsTool([])).toThrow(/none/);
  });
});

describe('fetchTickerInsideHoldings', () => {
  beforeEach(() => {
    clearTickerInsideHoldingsCache();
  });

  it('calls get_etf_holdings with the ticker and the full 500 holdings', async () => {
    const client = new FakeMcpClient();
    const snapshot = await fetchTickerInsideHoldings('voo', NOW, client);
    expect(client.connectCalls).toBe(1);
    expect(client.toolCalls).toEqual([
      { name: 'get_etf_holdings', args: { ticker: 'VOO', holdings: 500 } },
    ]);
    expect(client.toolCalls[0].args.holdings).toBe(TICKERINSIDE_HOLDINGS_LIMIT);
    expect(snapshot.etf).toBe('VOO');
    expect(snapshot.asOfDate).toBe('2026-09-30');
    expect(snapshot.sourceLabel).toBe('TickerInside (SEC Form N-PORT)');
  });

  it('uses the discovered holdings tool name when the server renames it', async () => {
    const client = new FakeMcpClient(['list_etfs', 'get_fund_holdings'], {
      VOO: VOO_MCP_RESULT,
    });
    const snapshot = await fetchTickerInsideHoldings('VOO', NOW, client);
    expect(client.toolCalls[0].name).toBe('get_fund_holdings');
    expect(snapshot.etf).toBe('VOO');
  });

  it('throws when the MCP server cannot be reached', async () => {
    const client = new FakeMcpClient(['get_etf_holdings'], { VOO: VOO_MCP_RESULT }, false);
    await expect(fetchTickerInsideHoldings('VOO', NOW, client)).rejects.toThrow(
      /Could not connect to TickerInside/,
    );
    expect(client.toolCalls).toEqual([]);
  });

  it('caches per ticker and refetches after clearing', async () => {
    const client = new FakeMcpClient(['get_etf_holdings'], {
      VOO: VOO_MCP_RESULT,
      IVV: IVV_MCP_RESULT,
    });
    await fetchTickerInsideHoldings('VOO', NOW, client);
    await fetchTickerInsideHoldings('voo', NOW, client);
    expect(client.toolCalls).toHaveLength(1);
    await fetchTickerInsideHoldings('IVV', NOW, client);
    expect(client.toolCalls).toHaveLength(2);
    expect(client.toolCalls[1].args).toEqual({ ticker: 'IVV', holdings: 500 });
    clearTickerInsideHoldingsCache();
    await fetchTickerInsideHoldings('VOO', NOW, client);
    expect(client.toolCalls).toHaveLength(3);
  });

  it('refetches after the one-hour cache TTL', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'));
      const client = new FakeMcpClient(['get_etf_holdings'], { VOO: VOO_MCP_RESULT });
      await fetchTickerInsideHoldings('VOO', NOW, client);
      expect(client.toolCalls).toHaveLength(1);
      vi.setSystemTime(new Date('2026-11-28T12:59:00.000Z'));
      await fetchTickerInsideHoldings('VOO', NOW, client);
      expect(client.toolCalls).toHaveLength(1);
      vi.setSystemTime(new Date('2026-11-28T13:01:00.000Z'));
      await fetchTickerInsideHoldings('VOO', NOW, client);
      expect(client.toolCalls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses the automatic startup connection instead of reconnecting', async () => {
    const client = new FakeMcpClient();
    client.connected = true;
    const snapshot = await fetchTickerInsideHoldings('VOO', NOW, client);
    expect(snapshot.etf).toBe('VOO');
    expect(client.connectCalls).toBe(0);
    expect(client.disconnectCalls).toBe(0);
  });

  it('reconnects once when the shared session has gone stale', async () => {
    const client = new FakeMcpClient();
    client.connected = true;
    client.failNextToolCall = true;
    const snapshot = await fetchTickerInsideHoldings('VOO', NOW, client);
    expect(snapshot.etf).toBe('VOO');
    expect(client.disconnectCalls).toBe(1);
    expect(client.connectCalls).toBe(1);
    expect(client.toolCalls).toHaveLength(2);
  });
});
