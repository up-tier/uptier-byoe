import { describe, expect, it } from 'vitest';
import {
  cacheKey,
  createCachedPriceProvider,
  fetchDailyPrices,
  fetchPriceHistories,
  historyToProvider,
  parseStooqCsv,
  parseYahooChart,
  PriceFetchError,
  sourceLabel,
  stooqCsvUrl,
  yahooChartUrl,
} from '../src/core/backtest/priceHistory.js';
import type { StorageLike } from '../src/core/backtest/priceHistory.js';

const YAHOO_FIXTURE = {
  chart: {
    result: [
      {
        timestamp: [1706659200, 1709164800, 1711670400],
        indicators: {
          quote: [{ close: [470, 480, 495] }],
          adjclose: [{ adjclose: [475, 482, 500] }],
        },
      },
    ],
    error: null,
  },
};

const STOOQ_CSV =
  'Date,Open,High,Low,Close,Volume\n' +
  '2024-01-31,470,475,468,475,1000\n' +
  '2024-02-29,480,485,478,482,1100\n' +
  '2024-03-29,495,500,490,500,1200\n';

interface StubResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

function jsonResponse(body: unknown, status = 200): StubResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function textResponse(body: string, status = 200): StubResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new Error('not json');
    },
    text: async () => body,
  };
}

function stubFetch(handler: (url: string) => StubResponse): typeof fetch {
  return (async (url: string) => handler(url)) as unknown as typeof fetch;
}

function memoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

describe('parseYahooChart', () => {
  it('prefers adjusted closes and returns points sorted by date', () => {
    expect(parseYahooChart(YAHOO_FIXTURE)).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
  });

  it('falls back to raw closes and skips null prices', () => {
    const data = {
      chart: {
        result: [
          {
            timestamp: [1706659200, 1709164800, 1711670400],
            indicators: { quote: [{ close: [470, null, 495] }] },
          },
        ],
      },
    };
    expect(parseYahooChart(data)).toEqual([
      { date: '2024-01-31', close: 470 },
      { date: '2024-03-29', close: 495 },
    ]);
  });

  it('returns an empty array for empty or malformed payloads', () => {
    expect(parseYahooChart(null)).toEqual([]);
    expect(parseYahooChart({})).toEqual([]);
    expect(parseYahooChart({ chart: { result: [] } })).toEqual([]);
    expect(parseYahooChart({ chart: { result: [{ timestamp: 'nope' }] } })).toEqual([]);
  });
});

describe('parseStooqCsv', () => {
  it('parses Date,Close rows and skips bad rows', () => {
    const csv =
      'Date,Open,High,Low,Close,Volume\n' +
      '2024-01-31,470,475,468,475,1000\n' +
      '2024-02-29,480,485,478,482,1100\n' +
      'bad,line\n' +
      '2024-03-29,495,500,490,,1200\n';
    expect(parseStooqCsv(csv)).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
    ]);
  });
});

describe('price source URLs and labels', () => {
  it('builds a Yahoo chart URL with a period window and daily interval', () => {
    const url = yahooChartUrl('spy', '2024-01-01', '2024-03-31');
    expect(url).toContain('query1.finance.yahoo.com/v8/finance/chart/SPY');
    expect(url).toContain('period1=1704067200');
    expect(url).toContain('period2=1711929600');
    expect(url).toContain('interval=1d');
  });

  it('builds a Stooq CSV URL for a US symbol', () => {
    expect(stooqCsvUrl('SPY')).toBe('https://stooq.com/q/d/l/?s=spy.us&i=d');
  });

  it('labels each source, including sample data', () => {
    expect(sourceLabel('yahoo')).toContain('Yahoo Finance');
    expect(sourceLabel('stooq')).toContain('Stooq');
    expect(sourceLabel('sample')).toBe('Sample data');
  });
});

describe('fetchDailyPrices', () => {
  it('fetches adjusted closes from Yahoo and caches them locally', async () => {
    const calls: string[] = [];
    const fetchImpl = stubFetch((url) => {
      calls.push(url);
      return jsonResponse(YAHOO_FIXTURE);
    });
    const storage = memoryStorage();
    const history = await fetchDailyPrices('spy', '2024-01-31', '2024-03-29', { fetchImpl, storage });
    expect(history.symbol).toBe('SPY');
    expect(history.source).toBe('yahoo');
    expect(history.adjusted).toBe(true);
    expect(history.asOf).toBe('2024-03-29');
    expect(history.fromCache).toBe(false);
    expect(history.points).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
    expect(calls[0]).toContain('query1.finance.yahoo.com');
    expect(storage.store.has(cacheKey('SPY'))).toBe(true);
  });

  it('serves a fresh cache entry without touching the network', async () => {
    const storage = memoryStorage();
    const fetchImpl = stubFetch(() => jsonResponse(YAHOO_FIXTURE));
    const first = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', { fetchImpl, storage });
    const throwing = stubFetch(() => {
      throw new Error('network down');
    });
    const cached = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', { fetchImpl: throwing, storage });
    expect(cached.fromCache).toBe(true);
    expect(cached.points).toEqual(first.points);
    expect(cached.source).toBe('yahoo');
  });

  it('refetches when the cached entry is older than 24 hours', async () => {
    const storage = memoryStorage();
    storage.setItem(
      cacheKey('SPY'),
      JSON.stringify({
        symbol: 'SPY',
        points: [
          { date: '2024-01-31', close: 1 },
          { date: '2024-02-29', close: 1 },
          { date: '2024-03-29', close: 1 },
        ],
        source: 'yahoo',
        adjusted: true,
        asOf: '2024-03-29',
        fetchedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
        fromCache: false,
      }),
    );
    let calls = 0;
    const fetchImpl = stubFetch(() => {
      calls += 1;
      return jsonResponse(YAHOO_FIXTURE);
    });
    const fresh = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', { fetchImpl, storage });
    expect(calls).toBe(1);
    expect(fresh.fromCache).toBe(false);
    expect(fresh.points[0].close).toBe(475);
  });

  it('falls back to Stooq when Yahoo fails, and marks the series as unadjusted for dividends', async () => {
    const fetchImpl = stubFetch((url) =>
      url.includes('stooq.com') ? textResponse(STOOQ_CSV) : jsonResponse({}, 429),
    );
    const history = await fetchDailyPrices('SPY', '2024-01-01', '2024-03-31', {
      fetchImpl,
      storage: memoryStorage(),
    });
    expect(history.source).toBe('stooq');
    expect(history.adjusted).toBe(false);
    expect(history.points).toHaveLength(3);
    expect(history.asOf).toBe('2024-03-29');
  });

  it('throws a PriceFetchError when every source fails, and invents no prices', async () => {
    const fetchImpl = stubFetch((url) =>
      url.includes('stooq.com') ? textResponse('error', 404) : jsonResponse({}, 500),
    );
    let error: unknown;
    try {
      await fetchDailyPrices('SPY', '2024-01-01', '2024-03-31', { fetchImpl, storage: memoryStorage() });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PriceFetchError);
    expect((error as Error).message).toContain('Yahoo Finance');
    expect((error as Error).message).toContain('Stooq');
  });
});

describe('fetchPriceHistories', () => {
  it('returns a failure entry for one symbol without blocking the others', async () => {
    const fetchImpl = stubFetch((url) => {
      if (url.includes('/chart/SPY')) return jsonResponse(YAHOO_FIXTURE);
      return jsonResponse({}, 500);
    });
    const results = await fetchPriceHistories(['SPY', 'QQQ'], '2024-01-31', '2024-03-29', {
      fetchImpl,
      storage: memoryStorage(),
    });
    expect(results.get('SPY')).toMatchObject({ symbol: 'SPY', source: 'yahoo' });
    const qqq = results.get('QQQ');
    expect(qqq && 'message' in qqq).toBe(true);
  });
});

describe('historyToProvider and createCachedPriceProvider', () => {
  it('builds a PriceProvider from fetched histories', async () => {
    const storage = memoryStorage();
    const fetchImpl = stubFetch(() => jsonResponse(YAHOO_FIXTURE));
    const history = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', { fetchImpl, storage });
    const provider = historyToProvider([history]);
    await expect(provider.getPrices('SPY', '2024-02-01', '2024-03-31')).resolves.toEqual([
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
  });

  it('fetches through the cached provider on demand', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(YAHOO_FIXTURE));
    const provider = createCachedPriceProvider({ fetchImpl, storage: memoryStorage() });
    await expect(provider.getPrices('SPY', '2024-01-31', '2024-03-29')).resolves.toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
  });
});
