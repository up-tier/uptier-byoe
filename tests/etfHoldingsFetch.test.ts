import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchEtfHoldingsCsv,
  isAllowedEtfHoldingsUrl,
} from '../electron/etfHoldingsFetch.js';
import {
  ETF_HOLDINGS_ACCEPT,
  ETF_HOLDINGS_USER_AGENT,
  getIssuerHoldingsEndpoint,
} from '../src/core/recipe/etfHoldings.js';

/** The IVV holdings URL the registry builds (as of 2026-11-25). */
const IVV_URL = getIssuerHoldingsEndpoint('IVV')?.buildUrl('20261125') ?? '';

const IVV_CSV = [
  'As of Date,25-Nov-2026',
  'Ticker,Name,Weight (%),Shares Held',
  'AAPL,Apple Inc,7.50,1000000',
].join('\n');

describe('isAllowedEtfHoldingsUrl', () => {
  it('allows the exact iShares holdings-file URL', () => {
    expect(isAllowedEtfHoldingsUrl(IVV_URL)).toBe(true);
  });

  it('refuses anything that is not that shape', () => {
    for (const url of [
      'http://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv&asOfDate=20261125',
      'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv',
      'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=json&asOfDate=20261125',
      'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv&asOfDate=2026-11-25',
      'https://example.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv&asOfDate=20261125',
      'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.html?fileType=csv&asOfDate=20261125',
      'not a url',
      '',
    ]) {
      expect(isAllowedEtfHoldingsUrl(url)).toBe(false);
    }
  });
});

describe('fetchEtfHoldingsCsv', () => {
  function fakeResponse(body: string, contentType = 'text/csv') {
    return {
      ok: true,
      status: 200,
      headers: { get: () => contentType },
      text: async () => body,
    };
  }

  it('sends the browser User-Agent and CSV Accept headers', async () => {
    const calls: { url: string; init: { headers: Record<string, string> } }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, init });
      return fakeResponse(IVV_CSV);
    });
    const result = await fetchEtfHoldingsCsv(IVV_URL, fetchImpl);
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.text).toBe(IVV_CSV);
    expect(result.contentType).toBe('text/csv');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(IVV_URL);
    expect(calls[0]?.init.headers['User-Agent']).toBe(ETF_HOLDINGS_USER_AGENT);
    expect(calls[0]?.init.headers.Accept).toBe(ETF_HOLDINGS_ACCEPT);
  });

  it('retries a block page, then returns the CSV', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      const blocked = calls < 3;
      return fakeResponse(
        blocked ? '<html><body>Access Denied</body></html>' : IVV_CSV,
        blocked ? 'text/html' : 'text/csv',
      );
    });
    const result = await fetchEtfHoldingsCsv(IVV_URL, fetchImpl);
    expect(result.ok).toBe(true);
    expect(result.text).toBe(IVV_CSV);
    expect(calls).toBe(3);
  });

  it('returns the block page after the retries are spent', async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse('<html><body>Access Denied</body></html>', 'text/html'),
    );
    const result = await fetchEtfHoldingsCsv(IVV_URL, fetchImpl);
    expect(result.ok).toBe(true);
    expect(result.text).toContain('Access Denied');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('reports a network failure instead of throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('boom');
    });
    const result = await fetchEtfHoldingsCsv(IVV_URL, fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
    expect(result.text).toBe('');
    expect(result.error).toBe('boom');
  });

  it('refuses a URL outside the allowlist', async () => {
    await expect(fetchEtfHoldingsCsv('https://example.com/holdings.csv')).rejects.toThrow(
      'outside the iShares allowlist',
    );
  });
});

describe('holdings IPC wiring', () => {
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
  const preload = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf-8');

  it('registers exactly one holdings channel, validated before fetching', () => {
    expect(main).toContain("ipcMain.handle('byoe:fetch-etf-holdings'");
    expect(main).toContain('isAllowedEtfHoldingsUrl(url)');
    expect(main).toContain('fetchEtfHoldingsCsv(url)');
    expect(preload).toContain(
      'fetchEtfHoldingsCsv: (url: string) => Promise<EtfHoldingsFetchResult>;',
    );
    expect(preload).toContain("ipcRenderer.invoke('byoe:fetch-etf-holdings', url)");
  });
});
