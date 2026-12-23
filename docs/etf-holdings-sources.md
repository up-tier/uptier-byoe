# ETF holdings sources

How Uptier BYOE gets ETF holdings, which sources were investigated and not
used, and how to add a new issuer. The lookup code lives in
`src/core/recipe/etfHoldings.ts`; this document holds the research notes so
the source file stays focused on the registry and the lookup.

## What is used today

- Primary source: the ETF issuer's own daily holdings CSV file, fetched over HTTPS. The registry in `etfHoldings.ts`
maps an ETF ticker to the issuer file that publishes its holdings. Adding an issuer is one registry entry (ticker,
issuer, URL builder). The lookup never invents holdings: if the issuer file cannot be fetched, or an ETF has no
registered file, the TickerInside MCP fallback below is tried first; only if that also fails does the lookup report
a typed failure (`unsupported-etf` for an unregistered ETF) and the UI offers the paste-CSV fallback instead.
- Seeded: iShares (BlackRock) daily holdings CSVs, e.g. IVV (iShares Core
S&P 500 ETF). The iShares download endpoint returns the holdings CSV for
the requested as-of date.
- Paste-CSV fallback: the user downloads the holdings CSV from the issuer and pastes it in. This is the last resort
when neither the issuer file nor the TickerInside MCP fallback returns holdings.
- TickerInside MCP fallback: when the issuer file cannot be fetched (blocked or failed download) or the ETF has no
registered issuer file, the lookup calls the `get_etf_holdings` tool on the hosted TickerInside MCP server
(`https://tickerinside.com/mcp`, Streamable HTTP, no key, no auth; see `src/core/recipe/tickerInside.ts`). The tool is
discovered at runtime with tools/list and the adapter prefers the exact `get_etf_holdings` name, falling back to any tool
whose name mentions holdings. The result is mapped into the same snapshot shape as the CSV path (ticker, weight, no
holding names — the MCP payload carries none), with the source label `TickerInside (<holdings_source>)` and the
`holdings_as_of` date the result carries. A successful issuer fetch never calls the MCP. MCP results are cached per ETF
for up to an hour, like the CSV cache.
- Every lookup result is either a snapshot (holdings + source label +
source URL + as-of date + fetched-at time) or a typed failure. The
snapshot is cached on the saved recipe (`Recipe.etfSource`) so the recipe
stays reviewable offline and its provenance is never lost.
- A downloaded CSV is also reused within a session: it is kept in memory for
up to an hour (`ETF_CSV_CACHE_TTL_MS` in `src/core/recipe/etfHoldings.ts`),
so mirroring an ETF and then building a recipe from it, or listing the
same ticker twice, downloads the file once. Failures are never cached.

## How the download works

- `User-Agent` is a forbidden header in a renderer `fetch()`, so the desktop
  app downloads through the Electron main process: the renderer calls
  `window.byoeApi.fetchEtfHoldingsCsv(url)`, the preload exposes it over the
  single `byoe:fetch-etf-holdings` IPC channel, and main fetches with a
  browser-like `User-Agent` plus `Accept: text/csv,application/csv,text/plain,*/*`
  (`electron/etfHoldingsFetch.ts`). The channel only accepts the iShares
  holdings-file URL shape (https, `www.ishares.com`, the
  `/us/products/<id>/<slug>/<file>.ajax` path, `fileType=csv`, an 8-digit
  `asOfDate`); anything else is refused before fetching.
- In the web / Vite preview there is no main process, so the renderer fetches
directly with the same `Accept` header but no `User-Agent` (the browser
overrides it). A blocked iShares response is therefore more likely there;
the TickerInside MCP fallback covers it first, and the paste-CSV fallback remains as the last resort.
- A bot-block page is detected explicitly (`isBlockPageResponse` in
  `src/core/recipe/etfHoldings.ts`): a `text/html` content type, or `<html`,
  `<!doctype html`, `access denied`, `captcha`, or `akamai` in the first
  2,000 bytes of the body. A blocked download fails with
  "iShares blocked the automated download — paste the issuer CSV instead"
  and the HTML is never parsed as holdings.
- A blocked response is retried twice (500 ms, then 1,000 ms) before the
  lookup gives up; a valid CSV still parses as before.

## TickerInside MCP fallback: two data layers, one honest label

The fallback calls the hosted TickerInside MCP server (`https://tickerinside.com/mcp`, Streamable HTTP, no key, no auth)
and its `get_etf_holdings` tool. The tool name was discovered live with a tools/list call (2026-11-28): it takes
`{ticker, holdings}` — `holdings` is how many of the largest holdings to return, 0-500, default 25 — and BYOE asks
for 500 so a full fund is returned. The adapter discovers the tools at runtime, prefers the exact `get_etf_holdings` name,
and falls back to any tool whose name mentions holdings if the name ever differs. The MCP payload carries no holding
names, only ticker and weight.

TickerInside covers 5,401 US ETFs (live API page, revised 2026-11-28): 473 from the issuers' own files, read nightly,
and the rest from SEC Form N-PORT filings and other fund files. The two layers differ in freshness, and the snapshot
shows which layer each result came from. Never present N-PORT-dated holdings as daily issuer data:

- Issuer-file layer (`TickerInside (issuer file)`): fresh, read from the issuer's own file the night before. In the
2026-11-28 live check, IVV and SPY were as of 2026-11-25.
- N-PORT layer (`TickerInside (SEC Form N-PORT)`): dated to the quarter the holdings were filed for, so it can be months
old — quote the as-of date shown. In the 2026-11-28 live check, VOO was as of 2026-09-30 and QQQ as of 2026-06-30.

Attribution: TickerInside data is CC BY 4.0. Credit TickerInside with a link to the fund page wherever the holdings are
shown. The snapshot's `sourceUrl` points at it (e.g. `https://tickerinside.com/etf/voo`); credit by name where a link is
not possible. BYOE shows the source label and links the source URL with the holdings.

## Adding an issuer

Only add an entry after verifying it against the live issuer site. A wrong
product id could return another fund's holdings, which is worse than a
lookup failure, so do not guess ids or URLs. A stable CSV URL must be
confirmed first.

## Sources investigated and NOT used

These were checked and rejected. They are recorded here so nobody re-tries
them blindly.

- SEC EDGAR N-PORT filings (`data.sec.gov` is keyless and reachable, but N-PORT holdings carry CUSIP/name/% of net assets
and no ticker symbol, so they cannot build a ticker-based recipe without a CUSIP-to-ticker map, and no keyless one exists).
Direct N-PORT reading is still not used. Ticker-mapped N-PORT holdings now arrive through the TickerInside MCP fallback
above, which does the CUSIP-to-ticker mapping for us.
- Yahoo Finance `quoteSummary` topHoldings: needs a crumb + cookie, so it
is not a simple keyless fetch (and it only returns the top 10).
- Invesco's old holdings-download URL redirects to the ETF list page.
- Vanguard's portfolio-holdings sub-path 404s; no stable CSV URL was verified. VOO/VTI therefore resolve through the
TickerInside MCP fallback (N-PORT data) until a Vanguard CSV URL is confirmed, with paste-CSV as the last resort.
