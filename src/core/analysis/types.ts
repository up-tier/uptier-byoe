/**
 * AI stock analysis types. The analysis is bring-your-own-token: the
 * user supplies an API key for their chosen provider (stored only in
 * the OS secure vault), BYOE fetches filed financials from SEC EDGAR,
 * and the model interprets that data. Reports are saved locally.
 */

export type AiProviderId = 'anthropic' | 'openai' | 'muse' | 'ollama';

export interface AiAnalysisSettings {
  provider: AiProviderId;
  /** Model name as the provider calls it, e.g. claude-sonnet-4-5. */
  model: string;
  /** Ollama base URL (local server). Ignored for hosted providers. */
  ollamaUrl?: string;
  /**
   * User-edited analysis prompt (the system instruction). Absent or
   * empty means the built-in default. BYOE always appends the data
   * block (EDGAR tables, market summary, position context).
   */
  customPrompt?: string;
}

export const DEFAULT_AI_ANALYSIS_SETTINGS: AiAnalysisSettings = {
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
  ollamaUrl: 'http://localhost:11434',
};

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI',
  muse: 'Meta Muse',
  ollama: 'Ollama (local)',
};

export const AI_PROVIDER_DEFAULT_MODELS: Record<AiProviderId, string> = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-5',
  muse: 'muse-spark-1.3',
  ollama: 'llama3.1',
};

/** One fiscal year of filed financials, dollars (shares are counts). */
export interface FiscalYearFinancials {
  fiscalYear: number;
  /** Period end date, YYYY-MM-DD. */
  periodEnd: string;
  revenue?: number;
  grossProfit?: number;
  operatingIncome?: number;
  netIncome?: number;
  operatingCashFlow?: number;
  capitalExpenditures?: number;
  cashAndEquivalents?: number;
  totalDebt?: number;
  sharesOutstanding?: number;
  dilutedEps?: number;
}

export interface QuarterFinancials {
  fiscalYear: number;
  fiscalPeriod: string;
  periodEnd: string;
  revenue?: number;
  netIncome?: number;
  dilutedEps?: number;
}

export interface CompanyFinancials {
  ticker: string;
  companyName: string;
  cik: string;
  /** Annual series, oldest first, up to the last 6 fiscal years. */
  years: FiscalYearFinancials[];
  /** Recent standalone quarters, oldest first, up to 8. */
  quarters?: QuarterFinancials[];
  /** Most recent filing the data came from, for the as-of stamp. */
  latestFiling?: { form: string; filedDate: string; periodEnd: string };
}

export interface AnalysisReport {
  id: string;
  ticker: string;
  companyName: string;
  createdAt: string;
  provider: AiProviderId;
  model: string;
  /** Markdown report body produced by the model. */
  markdown: string;
  /** Financials snapshot the report was grounded in. */
  financials: CompanyFinancials;
  /** Price used for valuation context, when available. */
  priceAtAnalysis?: number;
  /** One-line market summary (Yahoo/Stooq) shown with the report. */
  marketSummary?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export const MAX_ANALYSIS_REPORTS = 50;
