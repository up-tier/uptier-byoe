import { describe, expect, it } from 'vitest';
import {
  lookupEtfHoldings,
  lookupEtfHoldingsList,
  parsePastedIssuerCsv,
  type HoldingsFetchFn,
} from '../src/core/recipe/etfHoldings.js';
import type { TickerInsideHoldingsFetcher } from '../src/core/recipe/tickerInside.js';
import type { EtfHoldingsSnapshot } from '../src/core/types/recipe.js';

/** iShares-style holdings CSV, as the issuer publishes it. */
const IVV_CSV = [
  'As of Date,25-Nov-2026',
  'Ticker,Name,Weight (%),Shares Held',
  'AAPL,Apple Inc,7.50,1000000',
  'MSFT,Microsoft Corp,6.50,900000',
  'NVDA,NVIDIA Corp,6.00,800000',
].join('\n');

/** The bot-block page iShares returns to automated downloads. */
const BLOCK_PAGE = '<html><body>Not a CSV</body></html>';

const NOW_BLOCKED = new Date('2026-11-28T00:00:00.000Z');
const NOW_SUCCESS = new Date('2026-11-29T00:00:00.000Z');
const NOW_SEQUENCE = new Date('2026-11-30T00:00:00.000Z');
const NOW_LIST = new Date('2026-12-01T00:00:00.000Z');

function tickerInsideSnapshot(etf: string): EtfHoldingsSnapshot {
  return {
    etf,
    sourceLabel: 'TickerInside (SEC Form N-PORT)',
    sourceUrl: `https://tickerinside.com/etf/${etf.toLowerCase()}`,
    asOfDate: '2026-09-30',
    fetchedAt: '2026-11-28T12:00:00.000Z',
    holdings: [
      { symbol: 'NVDA', weight: 8.38 },
      { symbol: 'AAPL', weight: 7.37 },
    ],
  };
}

function fakeFetch(csv: string, ok = true, status = 200): HoldingsFetchFn {
  return async () => ({ ok, status, text: async () => csv });
}

function recordingFetcher(error?: Error): {
  fetcher: TickerInsideHoldingsFetcher;
  calls: string[];
} {
  const calls: string[] = [];
  const fetcher: TickerInsideHoldingsFetcher = async (etf) => {
    calls.push(etf);
    if (error) throw error;
    return tickerInsideSnapshot(etf);
  };
  return { fetcher, calls };
}

describe('lookupEtfHoldings with the TickerInside fallback', () => {
  it('falls back to TickerInside when the iShares download is blocked', async () => {
    const { fetcher, calls } = recordingFetcher();
    const outcome = await lookupEtfHoldings('IVV', fakeFetch(BLOCK_PAGE), NOW_BLOCKED, fetcher);
    expect(calls).toEqual(['IVV']);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot).toEqual(tickerInsideSnapshot('IVV'));
    expect(outcome.snapshot.sourceLabel).toBe('TickerInside (SEC Form N-PORT)');
    expect(outcome.snapshot.asOfDate).toBe('2026-09-30');
  });

  it('falls back to TickerInside when the iShares fetch throws', async () => {
    const { fetcher, calls } = recordingFetcher();
    const throwing: HoldingsFetchFn = async () => {
      throw new Error('boom');
    };
    const outcome = await lookupEtfHoldings('IVV', throwing, NOW_BLOCKED, fetcher);
    expect(calls).toEqual(['IVV']);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.etf).toBe('IVV');
  });

  it('falls back to TickerInside on an issuer HTTP error', async () => {
    const { fetcher, calls } = recordingFetcher();
    const outcome = await lookupEtfHoldings('IVV', fakeFetch('', false, 404), NOW_BLOCKED, fetcher);
    expect(calls).toEqual(['IVV']);
    expect(outcome.ok).toBe(true);
  });

  it('never calls TickerInside when the iShares CSV succeeds', async () => {
    const { fetcher, calls } = recordingFetcher();
    const outcome = await lookupEtfHoldings('IVV', fakeFetch(IVV_CSV), NOW_SUCCESS, fetcher);
    expect(calls).toEqual([]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.sourceLabel).toBe('iShares (BlackRock) daily holdings CSV');
    expect(outcome.snapshot.asOfDate).toBe('2026-11-25');
    expect(outcome.snapshot.holdings).toEqual([
      { symbol: 'AAPL', weight: 7.5 },
      { symbol: 'MSFT', weight: 6.5 },
      { symbol: 'NVDA', weight: 6 },
    ]);
  });

  it('uses TickerInside for an ETF with no issuer file, without fetching', async () => {
    const { fetcher, calls } = recordingFetcher();
    const mustNotFetch: HoldingsFetchFn = async () => {
      throw new Error('must not fetch');
    };
    const outcome = await lookupEtfHoldings('VOO', mustNotFetch, NOW_BLOCKED, fetcher);
    expect(calls).toEqual(['VOO']);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.etf).toBe('VOO');
    expect(outcome.snapshot.sourceLabel).toBe('TickerInside (SEC Form N-PORT)');
  });

  it('reports unsupported-etf for an unregistered ETF when no fallback is wired in', async () => {
    const outcome = await lookupEtfHoldings('VOO', fakeFetch(IVV_CSV), NOW_BLOCKED);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('unsupported-etf');
    expect(outcome.failure.etf).toBe('VOO');
  });

  it('returns the issuer failure when TickerInside also fails', async () => {
    const { fetcher } = recordingFetcher(new Error('MCP down'));
    const outcome = await lookupEtfHoldings('IVV', fakeFetch(BLOCK_PAGE), NOW_BLOCKED, fetcher);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.reason).toBe('blocked');
    expect(outcome.failure.message).toContain('TickerInside fallback also failed: MCP down');
  });

  it('does not cache the TickerInside result as an issuer CSV', async () => {
    const { fetcher } = recordingFetcher();
    const fallback = await lookupEtfHoldings('IVV', fakeFetch(BLOCK_PAGE), NOW_SEQUENCE, fetcher);
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) return;
    expect(fallback.snapshot.sourceLabel).toBe('TickerInside (SEC Form N-PORT)');
    const direct = await lookupEtfHoldings('IVV', fakeFetch(IVV_CSV), NOW_SEQUENCE);
    expect(direct.ok).toBe(true);
    if (!direct.ok) return;
    expect(direct.snapshot.sourceLabel).toBe('iShares (BlackRock) daily holdings CSV');
    const cached = await lookupEtfHoldings('IVV', fakeFetch(BLOCK_PAGE), NOW_SEQUENCE);
    expect(cached.ok).toBe(true);
    if (!cached.ok) return;
    expect(cached.snapshot.sourceLabel).toBe('iShares (BlackRock) daily holdings CSV');
  });

  it('looks up a list through the fallback', async () => {
    const { fetcher, calls } = recordingFetcher();
    const result = await lookupEtfHoldingsList(
      ['IVV', 'VOO'],
      fakeFetch(BLOCK_PAGE),
      NOW_LIST,
      fetcher,
    );
    expect(calls).toEqual(['IVV', 'VOO']);
    expect(result.failures).toEqual([]);
    expect(result.snapshots.map((snapshot) => snapshot.etf)).toEqual(['IVV', 'VOO']);
    expect(result.snapshots[0].sourceLabel).toBe('TickerInside (SEC Form N-PORT)');
  });

  it('still resolves an ETF from a pasted issuer CSV', () => {
    const outcome = parsePastedIssuerCsv('VOO', IVV_CSV, '2026-11-25', '2026-11-26T00:00:00.000Z');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.etf).toBe('VOO');
    expect(outcome.snapshot.asOfDate).toBe('2026-11-25');
    expect(outcome.snapshot.sourceLabel).toBe('Pasted issuer holdings CSV');
    expect(outcome.snapshot.holdings).toHaveLength(3);
  });
});
