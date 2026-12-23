import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MIN_WEIGHT_PERCENT,
  DEFAULT_TOP_N,
  ETF_CSV_CACHE_TTL_MS,
  ETF_HOLDINGS_ACCEPT,
  ETF_HOLDINGS_BLOCKED_MESSAGE,
  buildEtfRecipeSource,
  clearEtfCsvCache,
  defaultFetch,
  extractAsOfDateFromCsv,
  getIssuerHoldingsEndpoint,
  getSupportedEtfTickers,
  lookupEtfHoldings,
  lookupEtfHoldingsList,
  mergeEtfSnapshots,
  mergeToAssetWeights,
  parseEtfTickerList,
  parsePastedIssuerCsv,
} from '../src/core/recipe/etfHoldings.js';
import type { HoldingsFetchFn } from '../src/core/recipe/etfHoldings.js';
import type { EtfHoldingsSnapshot } from '../src/core/types/recipe.js';

/** iShares-style holdings CSV, as the issuer publishes it. */
const IVV_CSV = [
  'As of Date,25-Nov-2026',
  'Ticker,Name,Weight (%),Shares Held',
  'AAPL,Apple Inc,7.50,1000000',
  'MSFT,Microsoft Corp,6.50,900000',
  'NVDA,NVIDIA Corp,6.00,800000',
].join('\n');

function snapshot(
  etf: string,
  holdings: Array<{ symbol: string; weight: number }>,
  asOfDate: string | null = '2026-11-25',
): EtfHoldingsSnapshot {
  return {
    etf,
    sourceLabel: 'iShares (BlackRock) daily holdings CSV',
    sourceUrl: `https://example.com/${etf.toLowerCase()}.csv`,
    asOfDate,
    fetchedAt: '2026-11-26T00:00:00.000Z',
    holdings,
  };
}

function fakeFetch(csv: string, ok = true, status = 200): HoldingsFetchFn {
  return async () => ({ ok, status, text: async () => csv });
}

function recordingFetch(csv: string): { fetchFn: HoldingsFetchFn; urls: string[] } {
  const urls: string[] = [];
  const fetchFn: HoldingsFetchFn = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, text: async () => csv };
  };
  return { fetchFn, urls };
}

describe('parseEtfTickerList', () => {
  it('splits on commas and upper-cases', () => {
    expect(parseEtfTickerList('VOO, QQQ')).toEqual({ tickers: ['VOO', 'QQQ'], invalid: [] });
  });

  it('splits on spaces, semicolons and newlines', () => {
    expect(parseEtfTickerList('voo qqq;VTI\nSCHD')).toEqual({
      tickers: ['VOO', 'QQQ', 'VTI', 'SCHD'],
      invalid: [],
    });
  });

  it('de-duplicates in first-seen order', () => {
    expect(parseEtfTickerList('VOO, VOO, QQQ, voo')).toEqual({
      tickers: ['VOO', 'QQQ'],
      invalid: [],
    });
  });

  it('accepts a leading $ and reports non-ticker shapes as invalid', () => {
    expect(parseEtfTickerList('$VOO, QQQ!, ABCDEFGHIJK')).toEqual({
      tickers: ['VOO'],
      invalid: ['QQQ!', 'ABCDEFGHIJK'],
    });
  });

  it('returns empty lists for empty input', () => {
    expect(parseEtfTickerList('')).toEqual({ tickers: [], invalid: [] });
    expect(parseEtfTickerList('   ')).toEqual({ tickers: [], invalid: [] });
  });
});

describe('mergeEtfSnapshots', () => {
  it('sums overlapping tickers and normalizes to 100 (equal blend)', () => {
    const merge = mergeEtfSnapshots([
      snapshot('VOO', [
        { symbol: 'AAPL', weight: 60 },
        { symbol: 'MSFT', weight: 40 },
      ]),
      snapshot('QQQ', [
        { symbol: 'AAPL', weight: 30 },
        { symbol: 'NVDA', weight: 70 },
      ]),
    ]);
    expect(merge.etfs).toEqual(['VOO', 'QQQ']);
    expect(merge.totalHoldingsBeforeTrim).toBe(3);
    expect(merge.trimmed).toEqual([]);
    expect(merge.holdings).toEqual([
      { symbol: 'AAPL', weight: 45, sources: ['VOO', 'QQQ'], sourceWeights: { VOO: 60, QQQ: 30 } },
      { symbol: 'NVDA', weight: 35, sources: ['QQQ'], sourceWeights: { QQQ: 70 } },
      { symbol: 'MSFT', weight: 20, sources: ['VOO'], sourceWeights: { VOO: 40 } },
    ]);
    const total = merge.holdings.reduce((sum, h) => sum + h.weight, 0);
    expect(total).toBeCloseTo(100, 2);
  });

  it('scales each snapshot to 100% first, so a partial file counts as the whole ETF', () => {
    const merge = mergeEtfSnapshots([
      snapshot('VOO', [
        { symbol: 'AAPL', weight: 30 },
        { symbol: 'MSFT', weight: 20 },
      ]),
      snapshot('QQQ', [
        { symbol: 'AAPL', weight: 10 },
        { symbol: 'NVDA', weight: 10 },
      ]),
    ]);
    // VOO is scaled x2 (30+20=50 -> 100), QQQ is scaled x5 (10+10=20 -> 100),
    // then blended equally: AAPL 30+25=55, MSFT 20, NVDA 25.
    expect(merge.holdings).toEqual([
      { symbol: 'AAPL', weight: 55, sources: ['VOO', 'QQQ'], sourceWeights: { VOO: 30, QQQ: 10 } },
      { symbol: 'NVDA', weight: 25, sources: ['QQQ'], sourceWeights: { QQQ: 10 } },
      { symbol: 'MSFT', weight: 20, sources: ['VOO'], sourceWeights: { VOO: 20 } },
    ]);
  });

  it('supports per-ETF blend weights', () => {
    const merge = mergeEtfSnapshots(
      [
        snapshot('VOO', [
          { symbol: 'AAPL', weight: 60 },
          { symbol: 'MSFT', weight: 40 },
        ]),
        snapshot('QQQ', [
          { symbol: 'AAPL', weight: 30 },
          { symbol: 'NVDA', weight: 70 },
        ]),
      ],
      { etfWeights: { VOO: 75, QQQ: 25 } },
    );
    // 75/25 blend: AAPL 45+7.5=52.5, MSFT 30, NVDA 17.5.
    expect(merge.holdings.map((h) => [h.symbol, h.weight])).toEqual([
      ['AAPL', 52.5],
      ['MSFT', 30],
      ['NVDA', 17.5],
    ]);
  });

  it('trims holdings under the minimum weight and records them', () => {
    const merge = mergeEtfSnapshots(
      [
        snapshot('VOO', [
          { symbol: 'AAPL', weight: 99.95 },
          { symbol: 'MSFT', weight: 0.04 },
          { symbol: 'NVDA', weight: 0.01 },
        ]),
      ],
      { minWeightPercent: 0.1, topN: null },
    );
    expect(merge.totalHoldingsBeforeTrim).toBe(3);
    expect(merge.holdings).toEqual([
      { symbol: 'AAPL', weight: 100, sources: ['VOO'], sourceWeights: { VOO: 99.95 } },
    ]);
    expect(merge.trimmed).toEqual([
      { symbol: 'MSFT', weight: 0.04, reason: 'below-min-weight', sources: ['VOO'] },
      { symbol: 'NVDA', weight: 0.01, reason: 'below-min-weight', sources: ['VOO'] },
    ]);
  });

  it('trims beyond Top-N and records them', () => {
    const merge = mergeEtfSnapshots(
      [
        snapshot('VOO', [
          { symbol: 'AAPL', weight: 40 },
          { symbol: 'MSFT', weight: 30 },
          { symbol: 'NVDA', weight: 20 },
          { symbol: 'TSLA', weight: 10 },
        ]),
      ],
      { minWeightPercent: 0, topN: 2 },
    );
    expect(merge.totalHoldingsBeforeTrim).toBe(4);
    expect(merge.holdings.map((h) => [h.symbol, h.weight])).toEqual([
      ['AAPL', 57.14],
      ['MSFT', 42.86],
    ]);
    expect(merge.trimmed).toEqual([
      { symbol: 'NVDA', weight: 20, reason: 'outside-top-n', sources: ['VOO'] },
      { symbol: 'TSLA', weight: 10, reason: 'outside-top-n', sources: ['VOO'] },
    ]);
  });

  it('never trims everything away', () => {
    const merge = mergeEtfSnapshots(
      [
        snapshot('VOO', [
          { symbol: 'AAPL', weight: 40 },
          { symbol: 'MSFT', weight: 30 },
          { symbol: 'NVDA', weight: 30 },
        ]),
      ],
      { minWeightPercent: 60, topN: null },
    );
    expect(merge.holdings).toEqual([
      { symbol: 'AAPL', weight: 100, sources: ['VOO'], sourceWeights: { VOO: 40 } },
    ]);
    expect(merge.trimmed.map((t) => t.symbol)).toEqual(['MSFT', 'NVDA']);
    expect(merge.trimmed.every((t) => t.reason === 'below-min-weight')).toBe(true);
  });

  it('returns an empty merge for no snapshots', () => {
    const merge = mergeEtfSnapshots([]);
    expect(merge.holdings).toEqual([]);
    expect(merge.trimmed).toEqual([]);
    expect(merge.totalHoldingsBeforeTrim).toBe(0);
    expect(merge.etfs).toEqual([]);
    expect(merge.asOfDates).toEqual({});
    expect(merge.sources).toEqual([]);
  });

  it('carries as-of dates and source refs for every ETF', () => {
    const merge = mergeEtfSnapshots([
      snapshot('VOO', [{ symbol: 'AAPL', weight: 100 }], '2026-11-25'),
      snapshot('QQQ', [{ symbol: 'NVDA', weight: 100 }], null),
    ]);
    expect(merge.asOfDates).toEqual({ VOO: '2026-11-25', QQQ: null });
    expect(merge.sources).toEqual([
      {
        etf: 'VOO',
        sourceLabel: 'iShares (BlackRock) daily holdings CSV',
        sourceUrl: 'https://example.com/voo.csv',
        asOfDate: '2026-11-25',
      },
      {
        etf: 'QQQ',
        sourceLabel: 'iShares (BlackRock) daily holdings CSV',
        sourceUrl: 'https://example.com/qqq.csv',
        asOfDate: null,
      },
    ]);
  });

  it('exposes the merge as plain recipe weights', () => {
    const merge = mergeEtfSnapshots([
      snapshot('VOO', [
        { symbol: 'AAPL', weight: 60 },
        { symbol: 'MSFT', weight: 40 },
      ]),
    ]);
    expect(mergeToAssetWeights(merge)).toEqual([
      { symbol: 'AAPL', weight: 60 },
      { symbol: 'MSFT', weight: 40 },
    ]);
  });
});

describe('extractAsOfDateFromCsv', () => {
  it('reads ISO dates', () => {
    expect(
      extractAsOfDateFromCsv('Holdings as of 2026-11-25\nTicker,Name,Weight (%)\nAAPL,Apple,7.5'),
    ).toBe('2026-11-25');
  });

  it('reads DD-Mon-YYYY dates', () => {
    expect(
      extractAsOfDateFromCsv('As of Date,25-Nov-2026\nTicker,Name,Weight (%)\nAAPL,Apple,7.5'),
    ).toBe('2026-11-25');
  });

  it('reads MM/DD/YYYY dates', () => {
    expect(
      extractAsOfDateFromCsv('Holdings as of 11/25/2026\nTicker,Name,Weight (%)\nAAPL,Apple,7.5'),
    ).toBe('2026-11-25');
  });

  it('reads long month dates', () => {
    expect(
      extractAsOfDateFromCsv('Holdings as of November 25, 2026\nTicker,Name,Weight (%)\nAAPL,Apple,7.5'),
    ).toBe('2026-11-25');
  });

  it('returns null when the file states no date', () => {
    expect(extractAsOfDateFromCsv('Ticker,Name,Weight (%)\nAAPL,Apple,7.5')).toBeNull();
  });
});

describe('issuer registry', () => {
  it('supports IVV through iShares', () => {
    expect(getSupportedEtfTickers()).toEqual(['IVV']);
    const endpoint = getIssuerHoldingsEndpoint('IVV');
    expect(endpoint).not.toBeNull();
    expect(endpoint?.issuer).toBe('iShares (BlackRock)');
    expect(endpoint?.buildUrl('20261125')).toBe(
      'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv&asOfDate=20261125',
    );
  });

  it('returns null for an unregistered ETF', () => {
    expect(getIssuerHoldingsEndpoint('VOO')).toBeNull();
    expect(getIssuerHoldingsEndpoint('QQQ')).toBeNull();
  });
});

describe('lookupEtfHoldings', () => {
  const now = new Date('2026-11-26T00:00:00.000Z');
  beforeEach(() => {
    clearEtfCsvCache();
  });

  it('returns a snapshot for a supported ETF', async () => {
    const { fetchFn, urls } = recordingFetch(IVV_CSV);
    const outcome = await lookupEtfHoldings('IVV', fetchFn, now);
    expect(urls).toEqual([
      'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv&asOfDate=20261126',
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.etf).toBe('IVV');
    expect(outcome.snapshot.asOfDate).toBe('2026-11-25');
    expect(outcome.snapshot.fetchedAt).toBe('2026-11-26T00:00:00.000Z');
    expect(outcome.snapshot.sourceLabel).toContain('iShares');
    expect(outcome.snapshot.holdings).toEqual([
      { symbol: 'AAPL', weight: 7.5 },
      { symbol: 'MSFT', weight: 6.5 },
      { symbol: 'NVDA', weight: 6 },
    ]);
  });

  it('fails as unsupported-etf without fetching', async () => {
    const { fetchFn, urls } = recordingFetch(IVV_CSV);
    const outcome = await lookupEtfHoldings('VOO', fetchFn, now);
    expect(urls).toEqual([]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('unsupported-etf');
    expect(outcome.failure.etf).toBe('VOO');
    expect(outcome.failure.message).toContain('IVV');
  });

  it('fails as http-error on a non-OK response', async () => {
    const outcome = await lookupEtfHoldings('IVV', fakeFetch('', false, 404), now);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('http-error');
    expect(outcome.failure.status).toBe(404);
  });

  it('fails as network-error when fetch throws', async () => {
    const throwing: HoldingsFetchFn = async () => {
      throw new Error('boom');
    };
    const outcome = await lookupEtfHoldings('IVV', throwing, now);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('network-error');
  });

  it('fails as blocked when the issuer returns a web page', async () => {
    const outcome = await lookupEtfHoldings(
      'IVV',
      fakeFetch('<html><body>Not a CSV</body></html>'),
      now,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('blocked');
      expect(outcome.failure.message).toBe(ETF_HOLDINGS_BLOCKED_MESSAGE);
  });

  it('fails as empty-holdings when the CSV has no holdings', async () => {
    const outcome = await lookupEtfHoldings(
      'IVV',
      fakeFetch('Ticker,Name,Weight (%)\nCASH,Cash,100'),
      now,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('empty-holdings');
  });

  it('looks up several ETFs and collects successes and failures', async () => {
    const { fetchFn } = recordingFetch(IVV_CSV);
    const result = await lookupEtfHoldingsList(['IVV', 'VOO'], fetchFn, now);
    expect(result.snapshots.map((s) => s.etf)).toEqual(['IVV']);
    expect(result.failures.map((f) => f.etf)).toEqual(['VOO']);
    expect(result.failures[0]?.reason).toBe('unsupported-etf');
  });

  it('reuses a downloaded CSV for a second lookup of the same ETF', async () => {
    const { fetchFn, urls } = recordingFetch(IVV_CSV);
    const first = await lookupEtfHoldings('IVV', fetchFn, now);
    const second = await lookupEtfHoldings('IVV', fetchFn, now);
    expect(urls).toHaveLength(1);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.snapshot).toEqual(first.snapshot);
  });

  it('downloads once for the same ticker listed twice', async () => {
    const { fetchFn, urls } = recordingFetch(IVV_CSV);
    const result = await lookupEtfHoldingsList(['IVV', 'IVV'], fetchFn, now);
    expect(urls).toHaveLength(1);
    expect(result.snapshots.map((s) => s.etf)).toEqual(['IVV', 'IVV']);
    expect(result.failures).toEqual([]);
  });

  it('does not cache a failed fetch', async () => {
    const throwing: HoldingsFetchFn = async () => {
      throw new Error('boom');
    };
    const first = await lookupEtfHoldings('IVV', throwing, now);
    expect(first.ok).toBe(false);
    const { fetchFn, urls } = recordingFetch(IVV_CSV);
    const second = await lookupEtfHoldings('IVV', fetchFn, now);
    expect(second.ok).toBe(true);
    expect(urls).toHaveLength(1);
  });

  it('re-fetches after the cache TTL expires', async () => {
    const { fetchFn, urls } = recordingFetch(IVV_CSV);
    const first = await lookupEtfHoldings('IVV', fetchFn, now);
    expect(first.ok).toBe(true);
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + ETF_CSV_CACHE_TTL_MS + 1);
      const second = await lookupEtfHoldings('IVV', fetchFn, now);
      expect(second.ok).toBe(true);
      expect(urls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('block-page detection', () => {
  const now = new Date('2026-11-26T00:00:00.000Z');

  beforeEach(() => {
    clearEtfCsvCache();
  });

  function responseFetch(
    body: string,
    init: { ok?: boolean; status?: number; contentType?: string } = {},
  ): HoldingsFetchFn {
    return async () => ({
      ok: init.ok ?? true,
      status: init.status ?? 200,
      contentType: init.contentType,
      text: async () => body,
    });
  }

  it('fails as blocked when the body names the block', async () => {
    for (const body of [
      'Access denied by the issuer.',
      'Please solve the captcha to continue.',
      'Reference #18.akamai.net: this request was blocked.',
    ]) {
      const outcome = await lookupEtfHoldings('IVV', responseFetch(body), now);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.failure.reason).toBe('blocked');
      expect(outcome.failure.message).toBe(ETF_HOLDINGS_BLOCKED_MESSAGE);
    }
  });

  it('fails as blocked when the content-type is text/html even for CSV-shaped text', async () => {
    const outcome = await lookupEtfHoldings(
      'IVV',
      responseFetch(IVV_CSV, { contentType: 'text/html; charset=utf-8' }),
      now,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('blocked');
    expect(outcome.failure.message).toBe(ETF_HOLDINGS_BLOCKED_MESSAGE);
  });

  it('fails as blocked on a non-OK HTML response, and keeps the HTTP status', async () => {
    const outcome = await lookupEtfHoldings(
      'IVV',
      responseFetch('<html><body>Forbidden</body></html>', {
        ok: false,
        status: 403,
        contentType: 'text/html',
      }),
      now,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('blocked');
    expect(outcome.failure.status).toBe(403);
    expect(outcome.failure.message).toBe(ETF_HOLDINGS_BLOCKED_MESSAGE);
  });
});

describe('defaultFetch', () => {
  const now = new Date('2026-11-26T00:00:00.000Z');
  const ivvUrl = getIssuerHoldingsEndpoint('IVV')?.buildUrl('20261126');

  beforeEach(() => {
    clearEtfCsvCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('sends the CSV Accept header from the renderer when no desktop bridge exists', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/csv' },
          text: async () => IVV_CSV,
        };
      },
    );
    const outcome = await lookupEtfHoldings('IVV', defaultFetch, now);
    expect(outcome.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(ivvUrl);
    const headers = calls[0]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.Accept).toBe(ETF_HOLDINGS_ACCEPT);
    // A renderer fetch() cannot set User-Agent (forbidden header): the
    // desktop app gets its browser User-Agent from the main process instead.
    expect(headers?.['User-Agent']).toBeUndefined();
  });

  it('retries a block page, then returns the CSV', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      const blocked = calls < 3;
      return {
        ok: true,
        status: 200,
        headers: { get: () => (blocked ? 'text/html' : 'text/csv') },
        text: async () => (blocked ? '<html><body>Access Denied</body></html>' : IVV_CSV),
      };
    });
    const outcome = await lookupEtfHoldings('IVV', defaultFetch, now);
    expect(outcome.ok).toBe(true);
    expect(calls).toBe(3);
  });

  it('uses the desktop bridge when it exists and never calls renderer fetch', async () => {
    const bridgeFetch = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      contentType: 'text/csv',
      text: IVV_CSV,
    }));
    vi.stubGlobal('window', { byoeApi: { fetchEtfHoldingsCsv: bridgeFetch } });
    const rendererFetch = vi.fn(async () => {
      throw new Error('renderer fetch must not run');
    });
    vi.stubGlobal('fetch', rendererFetch);
    const outcome = await lookupEtfHoldings('IVV', defaultFetch, now);
    expect(outcome.ok).toBe(true);
    expect(bridgeFetch).toHaveBeenCalledWith(ivvUrl);
    expect(rendererFetch).not.toHaveBeenCalled();
  });

  it('reports a bridge error as a network failure', async () => {
    vi.stubGlobal('window', {
      byoeApi: {
        fetchEtfHoldingsCsv: async () => ({ ok: false, status: 0, text: '', error: 'boom' }),
      },
    });
    const outcome = await lookupEtfHoldings('IVV', defaultFetch, now);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('network-error');
    expect(outcome.failure.message).toContain('boom');
  });
});

describe('parsePastedIssuerCsv', () => {
  it('builds a snapshot from pasted CSV and uses the stated as-of date', () => {
    const outcome = parsePastedIssuerCsv('VOO', IVV_CSV, '2026-11-25', '2026-11-26T00:00:00.000Z');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.etf).toBe('VOO');
    expect(outcome.snapshot.asOfDate).toBe('2026-11-25');
    expect(outcome.snapshot.sourceLabel).toBe('Pasted issuer holdings CSV');
    expect(outcome.snapshot.holdings).toHaveLength(3);
  });

  it('falls back to the date stated in the CSV when none is given', () => {
    const outcome = parsePastedIssuerCsv('VOO', IVV_CSV, null, '2026-11-26T00:00:00.000Z');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.asOfDate).toBe('2026-11-25');
  });

  it('rejects an invalid ticker', () => {
    const outcome = parsePastedIssuerCsv('!!!', IVV_CSV, null);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('parse-error');
  });

  it('rejects a badly formatted as-of date', () => {
    const outcome = parsePastedIssuerCsv('VOO', IVV_CSV, '25/11/2026');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('parse-error');
  });

  it('fails as empty-holdings when the pasted CSV has no holdings', () => {
    const outcome = parsePastedIssuerCsv('VOO', 'Ticker,Name,Weight (%)\nCASH,Cash,100', null);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('empty-holdings');
  });
});

describe('buildEtfRecipeSource', () => {
  it('caches the snapshots, trim settings and provenance on the recipe source', () => {
    const snapshots = [
      snapshot('VOO', [
        { symbol: 'AAPL', weight: 60 },
        { symbol: 'MSFT', weight: 40 },
      ]),
      snapshot('QQQ', [
        { symbol: 'AAPL', weight: 30 },
        { symbol: 'NVDA', weight: 70 },
      ]),
    ];
    const merge = mergeEtfSnapshots(snapshots);
    const source = buildEtfRecipeSource(snapshots, merge, { minWeightPercent: 0.1, topN: 50 });
    expect(source.etfs).toEqual(['VOO', 'QQQ']);
    expect(source.minWeightPercent).toBe(0.1);
    expect(source.topN).toBe(50);
    expect(source.trimmedCount).toBe(merge.trimmed.length);
    expect(source.sources).toHaveLength(2);
    expect(source.snapshots).toHaveLength(2);
    expect(source.fetchedAt).toBe('2026-11-26T00:00:00.000Z');
  });

  it('defaults to the documented trim settings', () => {
    const snapshots = [snapshot('VOO', [{ symbol: 'AAPL', weight: 100 }])];
    const merge = mergeEtfSnapshots(snapshots);
    const source = buildEtfRecipeSource(snapshots, merge);
    expect(source.minWeightPercent).toBe(DEFAULT_MIN_WEIGHT_PERCENT);
    expect(source.topN).toBe(DEFAULT_TOP_N);
  });
});
