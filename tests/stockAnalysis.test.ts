/**
 * AI stock analysis: EDGAR parsing, grounded prompt building, provider
 * request/response handling (mocked fetch), and backup validation of
 * the AI settings (never the key — it lives only in the vault).
 */
import { describe, it, expect } from 'vitest';
import {
  clearEdgarTickerCache,
  fetchCompanyFinancials,
  parseCompanyFacts,
  parseCompanyTickers,
} from '../src/core/analysis/edgar.js';
import { formatMarketSummary, summarizePrices } from '../src/core/analysis/marketData.js';
import {
  buildAnalysisPrompt,
  buildFinancialsTable,
  runAiAnalysis,
} from '../src/core/analysis/aiProvider.js';
import {
  buildBackupData,
  parseBackup,
  serializeBackup,
} from '../src/core/storage/backup.js';
import { DEFAULT_STATE } from '../src/core/storage/localStore.js';

const TICKERS_PAYLOAD = {
  '0': { cik_str: 789019, ticker: 'MSFT', title: 'MICROSOFT CORP' },
  '1': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' },
};

function fact(val: number, fy: number, filed = '2025-07-30') {
  return { end: `${fy}-06-30`, val, fy, fp: 'FY', form: '10-K', filed };
}

const FACTS_PAYLOAD = {
  entityName: 'MICROSOFT CORP',
  facts: {
    'us-gaap': {
      RevenueFromContractWithCustomerExcludingAssessedTax: {
        units: { USD: [fact(245_122_000_000, 2024, '2024-07-30'), fact(281_724_000_000, 2025)] },
      },
      NetIncomeLoss: {
        units: { USD: [fact(88_136_000_000, 2024, '2024-07-30'), fact(101_832_000_000, 2025)] },
      },
      EarningsPerShareDiluted: { units: { 'USD/shares': [fact(13.64, 2025)] } },
      // Quarterly point must be ignored by the annual series.
      GrossProfit: {
        units: {
          USD: [
            { end: '2025-03-31', val: 1, fy: 2025, fp: 'Q3', form: '10-Q', filed: '2025-04-30' },
            fact(193_893_000_000, 2025),
          ],
        },
      },
    },
    dei: {
      EntityCommonStockSharesOutstanding: {
        units: { shares: [fact(7_430_000_000, 2025)] },
      },
    },
  },
};

describe('EDGAR parsing', () => {
  it('parses the ticker map with zero-padded CIKs', () => {
    const entries = parseCompanyTickers(TICKERS_PAYLOAD);
    expect(entries).toContainEqual({ cik: '0000789019', ticker: 'MSFT', title: 'MICROSOFT CORP' });
  });

  it('extracts annual financials, ignoring quarterly points', () => {
    const financials = parseCompanyFacts(FACTS_PAYLOAD, 'MSFT', '0000789019');
    expect(financials.companyName).toBe('MICROSOFT CORP');
    expect(financials.years.map((y) => y.fiscalYear)).toEqual([2024, 2025]);
    const fy25 = financials.years[1];
    expect(fy25.revenue).toBe(281_724_000_000);
    expect(fy25.grossProfit).toBe(193_893_000_000);
    expect(fy25.dilutedEps).toBe(13.64);
    expect(fy25.sharesOutstanding).toBe(7_430_000_000);
    expect(financials.latestFiling).toEqual({
      form: '10-K',
      filedDate: '2025-07-30',
      periodEnd: '2025-06-30',
    });
  });

  it('fetches via ticker lookup then company facts', async () => {
    clearEdgarTickerCache();
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => (url.includes('company_tickers') ? TICKERS_PAYLOAD : FACTS_PAYLOAD),
      };
    }) as unknown as typeof fetch;
    const financials = await fetchCompanyFinancials('msft', fetchFn);
    expect(financials.ticker).toBe('MSFT');
    expect(urls[1]).toContain('CIK0000789019');
  });

  it('explains when a ticker has no EDGAR financials', async () => {
    clearEdgarTickerCache();
    const fetchFn = (async () => ({
      ok: true,
      status: 200,
      json: async () => TICKERS_PAYLOAD,
    })) as unknown as typeof fetch;
    await expect(fetchCompanyFinancials('VOO', fetchFn)).rejects.toThrow(/not found in SEC EDGAR/);
  });
});

describe('fiscal year labeling', () => {
  it('keys annual values by period-end year, not the filing fy field', () => {
    const payload = structuredClone(FACTS_PAYLOAD) as typeof FACTS_PAYLOAD;
    // Comparative column: FY2024 revenue inside the FY2025 10-K (fy=2025).
    payload.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.push(
      { end: '2024-06-30', val: 200_000_000_000, fy: 2025, fp: 'FY', form: '10-K', filed: '2025-08-01' } as never,
    );
    const financials = parseCompanyFacts(payload, 'MSFT', '0000789019');
    const fy2024 = financials.years.find((y) => y.fiscalYear === 2024);
    const fy2025 = financials.years.find((y) => y.fiscalYear === 2025);
    expect(fy2024?.revenue).toBe(200_000_000_000);
    expect(fy2025?.revenue).toBe(281_724_000_000);
  });
});

describe('market data summary', () => {
  it('computes returns, range, and volatility from price points', () => {
    const points = Array.from({ length: 260 }, (_, i) => ({
      date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      close: 100 + i * 0.2,
    }));
    const summary = summarizePrices('MSFT', points, 'Yahoo Finance');
    expect(summary).not.toBeNull();
    expect(summary!.lastClose).toBeCloseTo(151.8, 1);
    expect(summary!.return1yPercent).toBeGreaterThan(40);
    expect(summary!.percentBelowHigh).toBe(0);
    expect(formatMarketSummary(summary!)).toContain('52-week range');
  });

  it('extracts standalone quarters, excluding year-to-date points', () => {
    const payload = structuredClone(FACTS_PAYLOAD) as typeof FACTS_PAYLOAD;
    payload.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.push(
      // Standalone Q1 FY2026: ~92 days.
      { start: '2025-07-01', end: '2025-09-30', val: 77_673_000_000, fy: 2026, fp: 'Q1', form: '10-Q', filed: '2025-10-29' } as never,
      // Year-to-date Q2 point: ~184 days, must be excluded.
      { start: '2025-07-01', end: '2025-12-31', val: 160_000_000_000, fy: 2026, fp: 'Q2', form: '10-Q', filed: '2026-01-28' } as never,
    );
    const financials = parseCompanyFacts(payload, 'MSFT', '0000789019');
    expect(financials.quarters).toHaveLength(1);
    expect(financials.quarters![0]).toMatchObject({ fiscalYear: 2026, fiscalPeriod: 'Q1' });
    expect(financials.quarters![0].revenue).toBe(77_673_000_000);
  });
});

describe('grounded prompt', () => {
  const financials = parseCompanyFacts(FACTS_PAYLOAD, 'MSFT', '0000789019');

  it('builds a readable financials table', () => {
    const table = buildFinancialsTable(financials);
    expect(table).toContain('FY2025');
    expect(table).toContain('$281.72B');
  });

  it('forbids invented numbers and includes position context', () => {
    const prompt = buildAnalysisPrompt(financials, 500, {
      position: { shares: 10, marketValue: 5000, weightPercent: 5 },
    });
    expect(prompt.system).toContain('Use ONLY the numbers');
    expect(prompt.system).toContain('not personalized investment advice');
    expect(prompt.user).toContain('Trailing P/E');
    expect(prompt.user).toContain('holds 10 shares');
  });
});

describe('provider calls', () => {
  const prompt = { system: 'sys', user: 'usr' };

  it('calls Anthropic with the user key and parses text + usage', async () => {
    let seenHeaders: Record<string, string> = {};
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seenHeaders = init.headers as Record<string, string>;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          content: [{ type: 'text', text: '## Business quality\nStrong.' }],
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
      };
    }) as unknown as typeof fetch;
    const result = await runAiAnalysis(
      { provider: 'anthropic', model: 'claude-sonnet-4-5' },
      'sk-test',
      prompt,
      fetchFn,
    );
    expect(seenHeaders['x-api-key']).toBe('sk-test');
    expect(result.markdown).toContain('Business quality');
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 50 });
  });

  it('surfaces a rejected key as a settings problem', async () => {
    const fetchFn = (async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'invalid x-api-key' } }),
    })) as unknown as typeof fetch;
    await expect(
      runAiAnalysis({ provider: 'anthropic', model: 'm' }, 'bad', prompt, fetchFn),
    ).rejects.toThrow(/rejected the API key/);
  });

  it('calls Ollama locally without a key', async () => {
    let seenUrl = '';
    const fetchFn = (async (url: string) => {
      seenUrl = url;
      return {
        ok: true,
        status: 200,
        json: async () => ({ message: { content: 'Local report.' }, eval_count: 42 }),
      };
    }) as unknown as typeof fetch;
    const result = await runAiAnalysis(
      { provider: 'ollama', model: 'llama3.1', ollamaUrl: 'http://localhost:11434/' },
      '',
      prompt,
      fetchFn,
    );
    expect(seenUrl).toBe('http://localhost:11434/api/chat');
    expect(result.markdown).toBe('Local report.');
  });
});

describe('backup validation', () => {
  it('round-trips AI settings and reports, with no key anywhere', () => {
    const state = structuredClone(DEFAULT_STATE);
    state.settings.aiAnalysis = { provider: 'openai', model: 'gpt-5' };
    state.analysisReports = [
      {
        id: 'analysis-1',
        ticker: 'MSFT',
        companyName: 'MICROSOFT CORP',
        createdAt: '2026-12-13T00:00:00.000Z',
        provider: 'openai',
        model: 'gpt-5',
        markdown: '## Business quality\nStrong.',
        financials: parseCompanyFacts(FACTS_PAYLOAD, 'MSFT', '0000789019'),
      },
    ];
    const text = serializeBackup(
      buildBackupData({ orders: [], fills: [], plans: [], snapshots: [], costBasis: {} }, state),
    );
    const parsed = parseBackup(text);
    expect(parsed.localState.settings.aiAnalysis).toEqual({ provider: 'openai', model: 'gpt-5' });
    expect(parsed.localState.analysisReports).toHaveLength(1);
    expect(text).not.toContain('api-key');
  });

  it('sends Meta Muse requests to the OpenAI-compatible Model API', async () => {
    let url = '';
    let body: Record<string, unknown> = {};
    const fetchFn = (async (input: string, init?: RequestInit) => {
      url = String(input);
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '## Report' } }] }),
        { status: 200 },
      );
    }) as typeof fetch;
    const result = await runAiAnalysis(
      { provider: 'muse', model: 'muse-spark-1.3' },
      'LLM|test|key',
      { system: 'sys', user: 'usr' },
      fetchFn,
    );
    expect(url).toBe('https://api.meta.ai/v1/chat/completions');
    expect(body.model).toBe('muse-spark-1.3');
    expect(result.markdown).toBe('## Report');
  });

  it('uses the saved custom prompt instead of the default', () => {
    const financials = parseCompanyFacts(FACTS_PAYLOAD, 'MSFT', '0000789019');
    const custom = buildAnalysisPrompt(financials, 500, {}, undefined, 'My own prompt.');
    expect(custom.system).toBe('My own prompt.');
    expect(custom.user).toContain('Analyze MICROSOFT CORP (MSFT)');
    const fallback = buildAnalysisPrompt(financials, 500, {}, undefined, '   ');
    expect(fallback.system).toContain('careful equity analyst');
  });

  it('rejects an unknown AI provider in a backup', () => {
    const state = structuredClone(DEFAULT_STATE);
    state.settings.aiAnalysis = {
      provider: 'skynet' as never,
      model: 't-800',
    };
    const text = serializeBackup(
      buildBackupData({ orders: [], fills: [], plans: [], snapshots: [], costBasis: {} }, state),
    );
    expect(() => parseBackup(text)).toThrow(/provider must be/);
  });
});
