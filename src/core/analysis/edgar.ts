/**
 * SEC EDGAR financials for AI stock analysis.
 *
 * EDGAR is the SEC's public filing database. Two free endpoints:
 * - https://www.sec.gov/files/company_tickers.json — ticker → CIK map
 * - https://data.sec.gov/api/xbrl/companyfacts/CIK##########.json —
 *   XBRL company facts: every tagged number from the company's filings
 *
 * The SEC asks automated users to send an identifying User-Agent and
 * stay under 10 requests/second. Browsers cannot set User-Agent, so
 * the fetch sends what it can; EDGAR serves CORS-enabled responses
 * for these endpoints.
 *
 * Parsing is pure and exported for tests; fetching is a thin wrapper.
 */
import type { CompanyFinancials, FiscalYearFinancials, QuarterFinancials } from './types.js';

const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';

export interface EdgarTickerEntry {
  cik: string;
  ticker: string;
  title: string;
}

export function parseCompanyTickers(payload: unknown): EdgarTickerEntry[] {
  if (!payload || typeof payload !== 'object') return [];
  const entries: EdgarTickerEntry[] = [];
  for (const row of Object.values(payload as Record<string, unknown>)) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const cik = typeof r.cik_str === 'number' ? String(r.cik_str) : null;
    const ticker = typeof r.ticker === 'string' ? r.ticker.toUpperCase() : null;
    const title = typeof r.title === 'string' ? r.title : '';
    if (cik && ticker) entries.push({ cik: cik.padStart(10, '0'), ticker, title });
  }
  return entries;
}

interface FactPoint {
  start?: string;
  end?: string;
  val?: number;
  fy?: number;
  fp?: string;
  form?: string;
  filed?: string;
  frame?: string;
}

function factSeries(
  facts: Record<string, unknown>,
  concepts: string[],
  unit: string,
): FactPoint[] {
  const usGaap = facts['us-gaap'] as Record<string, unknown> | undefined;
  const dei = facts['dei'] as Record<string, unknown> | undefined;
  for (const concept of concepts) {
    const node = (usGaap?.[concept] ?? dei?.[concept]) as
      | { units?: Record<string, FactPoint[]> }
      | undefined;
    const points = node?.units?.[unit];
    if (Array.isArray(points) && points.length > 0) return points;
  }
  return [];
}

/**
 * Annual values by fiscal year: 10-K points with fp=FY, latest filed
 * wins (restatements replace originals). Keyed by the period-end
 * year, NOT the XBRL `fy` field: `fy` is the fiscal year of the
 * filing, so comparative prior-year columns in a 10-K carry the
 * filing's year and would mislabel every year but the latest
 * (verified against Meta's company facts, Dec 2026).
 */
function annualByYear(points: FactPoint[]): Map<number, FactPoint> {
  const byYear = new Map<number, FactPoint>();
  for (const point of points) {
    if (point.fp !== 'FY' || typeof point.val !== 'number' || !point.end) {
      continue;
    }
    if (point.form !== '10-K' && point.form !== '10-K/A') continue;
    const year = Number(point.end.slice(0, 4));
    if (!Number.isFinite(year)) continue;
    const existing = byYear.get(year);
    if (!existing || (point.filed ?? '') > (existing.filed ?? '')) {
      byYear.set(year, point);
    }
  }
  return byYear;
}

const CONCEPTS: Array<{
  field: keyof Omit<FiscalYearFinancials, 'fiscalYear' | 'periodEnd'>;
  concepts: string[];
  unit: string;
}> = [
  {
    field: 'revenue',
    concepts: [
      'RevenueFromContractWithCustomerExcludingAssessedTax',
      'Revenues',
      'SalesRevenueNet',
    ],
    unit: 'USD',
  },
  { field: 'grossProfit', concepts: ['GrossProfit'], unit: 'USD' },
  { field: 'operatingIncome', concepts: ['OperatingIncomeLoss'], unit: 'USD' },
  { field: 'netIncome', concepts: ['NetIncomeLoss'], unit: 'USD' },
  {
    field: 'operatingCashFlow',
    concepts: ['NetCashProvidedByUsedInOperatingActivities'],
    unit: 'USD',
  },
  {
    field: 'capitalExpenditures',
    concepts: ['PaymentsToAcquirePropertyPlantAndEquipment'],
    unit: 'USD',
  },
  {
    field: 'cashAndEquivalents',
    concepts: ['CashAndCashEquivalentsAtCarryingValue'],
    unit: 'USD',
  },
  {
    field: 'totalDebt',
    concepts: ['LongTermDebtNoncurrent', 'LongTermDebt'],
    unit: 'USD',
  },
  {
    field: 'sharesOutstanding',
    concepts: ['EntityCommonStockSharesOutstanding', 'CommonStockSharesOutstanding'],
    unit: 'shares',
  },
  { field: 'dilutedEps', concepts: ['EarningsPerShareDiluted'], unit: 'USD/shares' },
];

export function parseCompanyFacts(
  payload: unknown,
  ticker: string,
  cik: string,
  maxYears = 6,
): CompanyFinancials {
  const root = (payload ?? {}) as Record<string, unknown>;
  const companyName = typeof root.entityName === 'string' ? root.entityName : ticker;
  const facts = (root.facts ?? {}) as Record<string, unknown>;

  const seriesByField = new Map<string, Map<number, FactPoint>>();
  const allYears = new Set<number>();
  let latestFiling: CompanyFinancials['latestFiling'];
  for (const { field, concepts, unit } of CONCEPTS) {
    const byYear = annualByYear(factSeries(facts, concepts, unit));
    seriesByField.set(field, byYear);
    for (const [year, point] of byYear) {
      allYears.add(year);
      if (
        point.form &&
        point.filed &&
        point.end &&
        (!latestFiling ||
          point.filed > latestFiling.filedDate ||
          (point.filed === latestFiling.filedDate && point.end > latestFiling.periodEnd))
      ) {
        latestFiling = { form: point.form, filedDate: point.filed, periodEnd: point.end };
      }
    }
  }

  const years: FiscalYearFinancials[] = [...allYears]
    .sort((a, b) => a - b)
    .slice(-maxYears)
    .map((fiscalYear) => {
      const row: FiscalYearFinancials = { fiscalYear, periodEnd: '' };
      for (const { field } of CONCEPTS) {
        const point = seriesByField.get(field)?.get(fiscalYear);
        if (point && typeof point.val === 'number') {
          row[field] = point.val;
          if (point.end && point.end > row.periodEnd) row.periodEnd = point.end;
        }
      }
      return row;
    })
    .filter((row) => row.revenue !== undefined || row.netIncome !== undefined);

  // Standalone quarters: income-statement points spanning ~90 days
  // (10-Q filings also carry year-to-date cumulative points, which the
  // duration filter excludes).
  const quarterFields: Array<{
    field: 'revenue' | 'netIncome' | 'dilutedEps';
    concepts: string[];
    unit: string;
  }> = [
    {
      field: 'revenue',
      concepts: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'],
      unit: 'USD',
    },
    { field: 'netIncome', concepts: ['NetIncomeLoss'], unit: 'USD' },
    { field: 'dilutedEps', concepts: ['EarningsPerShareDiluted'], unit: 'USD/shares' },
  ];
  const quarterMap = new Map<string, QuarterFinancials>();
  for (const { field, concepts, unit } of quarterFields) {
    for (const point of factSeries(facts, concepts, unit)) {
      if (!point.start || !point.end || typeof point.val !== 'number') continue;
      if (point.fp !== 'Q1' && point.fp !== 'Q2' && point.fp !== 'Q3') continue;
      const days =
        (Date.parse(point.end) - Date.parse(point.start)) / (24 * 60 * 60 * 1000);
      if (days < 80 || days > 100) continue;
      const key = `${point.fy}-${point.fp}`;
      const row =
        quarterMap.get(key) ??
        ({ fiscalYear: point.fy ?? 0, fiscalPeriod: point.fp, periodEnd: point.end } as QuarterFinancials);
      row[field] = point.val;
      if (point.end > row.periodEnd) row.periodEnd = point.end;
      quarterMap.set(key, row);
    }
  }
  const quarters = [...quarterMap.values()]
    .sort((a, b) => (a.periodEnd < b.periodEnd ? -1 : 1))
    .slice(-8);

  return {
    ticker: ticker.toUpperCase(),
    companyName,
    cik,
    years,
    ...(quarters.length > 0 ? { quarters } : {}),
    latestFiling,
  };
}

let tickerCache: EdgarTickerEntry[] | null = null;

export async function fetchCompanyFinancials(
  ticker: string,
  fetchFn: typeof fetch = fetch,
): Promise<CompanyFinancials> {
  const symbol = ticker.trim().toUpperCase();
  if (!symbol) throw new Error('Enter a ticker symbol.');
  if (!tickerCache) {
    const response = await fetchFn(TICKERS_URL);
    if (!response.ok) {
      throw new Error(`SEC ticker lookup failed (HTTP ${response.status}).`);
    }
    tickerCache = parseCompanyTickers(await response.json());
  }
  const entry = tickerCache.find((e) => e.ticker === symbol);
  if (!entry) {
    throw new Error(
      `${symbol} was not found in SEC EDGAR. ETFs, foreign listings, and some ADRs do not file company financials there.`,
    );
  }
  const response = await fetchFn(
    `https://data.sec.gov/api/xbrl/companyfacts/CIK${entry.cik}.json`,
  );
  if (!response.ok) {
    throw new Error(`SEC financials fetch failed for ${symbol} (HTTP ${response.status}).`);
  }
  const financials = parseCompanyFacts(await response.json(), symbol, entry.cik);
  if (financials.years.length === 0) {
    throw new Error(`SEC EDGAR has no annual financials for ${symbol}.`);
  }
  return financials;
}

/** Test hook: forget the cached ticker map. */
export function clearEdgarTickerCache(): void {
  tickerCache = null;
}
