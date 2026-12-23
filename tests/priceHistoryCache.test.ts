import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cacheKey,
  fetchDailyPrices,
  fetchPriceHistories,
  MAX_CACHE_ENTRIES,
  PRICE_HISTORY_MAX_CONCURRENT_FETCHES,
  PriceFetchError,
  yahooChartUrl,
} from '../src/core/backtest/priceHistory.js';
import type { StorageLike } from '../src/core/backtest/priceHistory.js';

// Perf #5: cover the price-history cache behaviours — partial-range merging,
// expired-entry deletion, the entry cap, in-flight dedup, the fetch
// concurrency cap, and abort-signal plumbing. The byte cap shares the prune
// path with the entry cap but is not exercised here with multi-megabyte
// entries.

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

const YAHOO_JANUARY = {
  chart: {
    result: [
      {
        timestamp: [1706659200],
        indicators: {
          quote: [{ close: [470] }],
          adjclose: [{ adjclose: [475] }],
        },
      },
    ],
    error: null,
  },
};

const YAHOO_MARCH = {
  chart: {
    result: [
      {
        timestamp: [1711670400],
        indicators: {
          quote: [{ close: [495] }],
          adjclose: [{ adjclose: [500] }],
        },
      },
    ],
    error: null,
  },
};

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

function stubFetchWithInit(
  handler: (url: string, init?: { signal?: AbortSignal }) => StubResponse,
): typeof fetch {
  return (async (url: string, init?: { signal?: AbortSignal }) =>
    handler(url, init)) as unknown as typeof fetch;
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

function keyedStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    keys: () => [...store.keys()],
  };
}

function fakeLocalStorage(): {
  store: Map<string, string>;
  length: number;
  key: (index: number) => string | null;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
} {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function seedCachedHistory(
  storage: StorageLike,
  symbol: string,
  points: { date: string; close: number }[],
  fetchedAt: string,
): void {
  storage.setItem(
    cacheKey(symbol),
    JSON.stringify({
      symbol: symbol.toUpperCase(),
      points,
      source: 'yahoo',
      adjusted: true,
      asOf: points[points.length - 1].date,
      fetchedAt,
      fromCache: false,
    }),
  );
}

describe('fetchDailyPrices partial cache', () => {
  it('fetches only the missing prefix and merges it with the cached series', async () => {
    const storage = memoryStorage();
    seedCachedHistory(
      storage,
      'SPY',
      [
        { date: '2024-02-29', close: 482 },
        { date: '2024-03-29', close: 500 },
      ],
      new Date().toISOString(),
    );
    const calls: string[] = [];
    const fetchImpl = stubFetch((url) => {
      calls.push(url);
      return jsonResponse(YAHOO_JANUARY);
    });
    const history = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', {
      fetchImpl,
      storage,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(yahooChartUrl('SPY', '2024-01-31', '2024-02-29'));
    expect(history.fromCache).toBe(false);
    expect(history.source).toBe('yahoo');
    expect(history.points).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
    const cached = JSON.parse(storage.store.get(cacheKey('SPY')) ?? '{}') as {
      points: { date: string; close: number }[];
    };
    expect(cached.points).toHaveLength(3);
    expect(cached.points[0]).toEqual({ date: '2024-01-31', close: 475 });
  });

  it('fetches only the missing suffix and merges it with the cached series', async () => {
    const storage = memoryStorage();
    seedCachedHistory(
      storage,
      'SPY',
      [
        { date: '2024-01-31', close: 475 },
        { date: '2024-02-29', close: 482 },
      ],
      new Date().toISOString(),
    );
    const calls: string[] = [];
    const fetchImpl = stubFetch((url) => {
      calls.push(url);
      return jsonResponse(YAHOO_MARCH);
    });
    const history = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', {
      fetchImpl,
      storage,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(yahooChartUrl('SPY', '2024-02-29', '2024-03-29'));
    expect(history.points).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
  });

  it('falls back to a full fetch when the partial fetch fails', async () => {
    const storage = memoryStorage();
    seedCachedHistory(
      storage,
      'SPY',
      [
        { date: '2024-02-29', close: 482 },
        { date: '2024-03-29', close: 500 },
      ],
      new Date().toISOString(),
    );
    const calls: string[] = [];
    let attempts = 0;
    const fetchImpl = stubFetch((url) => {
      calls.push(url);
      attempts += 1;
      return attempts === 1 ? jsonResponse({}, 429) : jsonResponse(YAHOO_FIXTURE);
    });
    const history = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', {
      fetchImpl,
      storage,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(yahooChartUrl('SPY', '2024-01-31', '2024-02-29'));
    expect(calls[1]).toBe(yahooChartUrl('SPY', '2024-01-31', '2024-03-29'));
    expect(history.points).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
  });
});

describe('fetchDailyPrices cache expiry and eviction', () => {
  it('deletes an expired cache entry on read instead of leaving it behind', async () => {
    const storage = keyedStorage();
    seedCachedHistory(
      storage,
      'SPY',
      [
        { date: '2024-01-31', close: 475 },
        { date: '2024-02-29', close: 482 },
        { date: '2024-03-29', close: 500 },
      ],
      new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    );
    const fetchImpl = stubFetch((url) =>
      url.includes('stooq.com') ? textResponse('error', 503) : jsonResponse({}, 500),
    );
    let error: unknown;
    try {
      await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', { fetchImpl, storage });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PriceFetchError);
    expect(storage.store.has(cacheKey('SPY'))).toBe(false);
  });

  it('evicts the oldest entry when the entry cap is reached', async () => {
    const storage = keyedStorage();
    for (let i = 0; i < MAX_CACHE_ENTRIES; i += 1) {
      seedCachedHistory(
        storage,
        `SYM${i}`,
        [{ date: '2024-01-31', close: 100 }],
        new Date(Date.now() - (MAX_CACHE_ENTRIES - i) * 60_000).toISOString(),
      );
    }
    expect(storage.store.size).toBe(MAX_CACHE_ENTRIES);
    const fetchImpl = stubFetch(() => jsonResponse(YAHOO_FIXTURE));
    const history = await fetchDailyPrices('NEW', '2024-01-31', '2024-03-29', {
      fetchImpl,
      storage,
    });
    expect(history.points).toHaveLength(3);
    expect(storage.store.has(cacheKey('SYM0'))).toBe(false);
    expect(storage.store.has(cacheKey('SYM1'))).toBe(true);
    expect(storage.store.has(cacheKey('NEW'))).toBe(true);
    expect(storage.store.size).toBe(MAX_CACHE_ENTRIES);
  });
});

describe('fetchDailyPrices in-flight dedup', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shares one network fetch between concurrent calls with default options', async () => {
    const local = fakeLocalStorage();
    let calls = 0;
    const fetchImpl = stubFetch(() => {
      calls += 1;
      return jsonResponse(YAHOO_FIXTURE);
    });
    vi.stubGlobal('fetch', fetchImpl);
    vi.stubGlobal('localStorage', local);
    const [first, second] = await Promise.all([
      fetchDailyPrices('SPY', '2024-01-31', '2024-03-29'),
      fetchDailyPrices('SPY', '2024-01-31', '2024-03-29'),
    ]);
    expect(calls).toBe(1);
    expect(first.points).toEqual(second.points);
    expect(first.points).toEqual([
      { date: '2024-01-31', close: 475 },
      { date: '2024-02-29', close: 482 },
      { date: '2024-03-29', close: 500 },
    ]);
    expect(local.store.has(cacheKey('SPY'))).toBe(true);
    const third = await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29');
    expect(calls).toBe(1);
    expect(third.fromCache).toBe(true);
  });
});

describe('fetchPriceHistories concurrency', () => {
  it('caps simultaneous fetches at PRICE_HISTORY_MAX_CONCURRENT_FETCHES', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchImpl = (async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse(YAHOO_FIXTURE);
      } finally {
        inFlight -= 1;
      }
    }) as unknown as typeof fetch;
    const symbols = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ'];
    const results = await fetchPriceHistories(symbols, '2024-01-31', '2024-03-29', {
      fetchImpl,
      storage: null,
    });
    expect(results.size).toBe(symbols.length);
    for (const result of results.values()) {
      expect(result).toHaveProperty('points');
    }
    expect(maxInFlight).toBe(PRICE_HISTORY_MAX_CONCURRENT_FETCHES);
  });
});

describe('fetchDailyPrices abort signal', () => {
  it('passes the abort signal to the price fetches and rejects when it is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const calls: string[] = [];
    const inits: ({ signal?: AbortSignal } | undefined)[] = [];
    const fetchImpl = stubFetchWithInit((url, init) => {
      calls.push(url);
      inits.push(init);
      if (init?.signal?.aborted) {
        const error = new Error('The operation was aborted.');
        error.name = 'AbortError';
        throw error;
      }
      return jsonResponse(YAHOO_FIXTURE);
    });
    let error: unknown;
    try {
      await fetchDailyPrices('SPY', '2024-01-31', '2024-03-29', {
        fetchImpl,
        storage: memoryStorage(),
        signal: controller.signal,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PriceFetchError);
    expect((error as Error).message).toContain('The operation was aborted.');
    expect(calls).toHaveLength(2);
    expect(inits[0]?.signal).toBe(controller.signal);
    expect(inits[1]?.signal).toBe(controller.signal);
  });
});
