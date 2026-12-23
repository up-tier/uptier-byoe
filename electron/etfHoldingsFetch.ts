/**
 * Main-process download of an issuer holdings CSV.
 *
 * The renderer cannot send a browser `User-Agent` -- `fetch()` in a page
 * forbids the header -- so the download runs here, in main, where the
 * header is just a header. The renderer reaches this only through the
 * single allowlisted `byoe:fetch-etf-holdings` IPC channel (electron/main.ts
 * + electron/preload.ts): main validates the URL against the iShares
 * holdings-file shape before fetching, and nothing else is fetched.
 */

import {
  ETF_HOLDINGS_ACCEPT,
  ETF_HOLDINGS_MAX_RETRIES,
  ETF_HOLDINGS_RETRY_DELAY_MS,
  ETF_HOLDINGS_USER_AGENT,
  isBlockPageResponse,
  type EtfHoldingsFetchResult,
} from '../src/core/recipe/etfHoldings.js';

/**
 * True only for the exact shape of an iShares holdings-file URL the
 * registry builds (`getIssuerHoldingsEndpoint` in etfHoldings.ts):
 * https, www.ishares.com, /us/products/<id>/<slug>/<id>.ajax with
 * fileType=csv and an 8-digit asOfDate. Anything else is refused, so a
 * compromised renderer cannot turn this channel into a generic fetcher.
 */
export function isAllowedEtfHoldingsUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'www.ishares.com') return false;
  if (!/^\/us\/products\/\d+\/[^/]+\/\d+\.ajax$/.test(parsed.pathname)) return false;
  if (parsed.searchParams.get('fileType') !== 'csv') return false;
  if (!/^\d{8}$/.test(parsed.searchParams.get('asOfDate') ?? '')) return false;
  return true;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Download a holdings CSV with a browser-like `User-Agent` and `Accept`,
 * retrying a bot-block page twice with backoff. `fetchImpl` is injectable
 * for tests; production passes the main-process global `fetch`.
 */
/** Minimal fetch shape the main-process download needs (injectable for tests). */
export type HoldingsDownloadFetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  text: () => Promise<string>;
}>;

export async function fetchEtfHoldingsCsv(
  url: string,
  fetchImpl: HoldingsDownloadFetch = fetch,
): Promise<EtfHoldingsFetchResult> {
  if (!isAllowedEtfHoldingsUrl(url)) {
    throw new Error(`Refusing to fetch a holdings URL outside the iShares allowlist: ${url}`);
  }
  let last: EtfHoldingsFetchResult = { ok: false, status: 0, text: '' };
  for (let attempt = 0; attempt <= ETF_HOLDINGS_MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: {
          'User-Agent': ETF_HOLDINGS_USER_AGENT,
          Accept: ETF_HOLDINGS_ACCEPT,
        },
      });
      const contentType = response.headers.get('content-type') ?? undefined;
      const text = await response.text();
      last = { ok: response.ok, status: response.status, contentType, text };
      if (!isBlockPageResponse(text, contentType) || attempt === ETF_HOLDINGS_MAX_RETRIES) {
        return last;
      }
    } catch (error) {
      return {
        ok: false,
        status: 0,
        text: '',
        error: error instanceof Error ? error.message : 'Holdings download failed',
      };
    }
    await sleep(ETF_HOLDINGS_RETRY_DELAY_MS[attempt] ?? 1000);
  }
  return last;
}
