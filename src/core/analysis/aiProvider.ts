/**
 * Bring-your-own-token AI providers for stock analysis.
 *
 * The user's API key goes only to their chosen provider, directly from
 * their machine. BYOE never sees or stores the key outside the OS
 * secure vault (see aiKeyStore.ts), and never proxies the request.
 *
 * The prompt is grounded: the model receives the filed financials as
 * a data block and is instructed to use only those numbers, cite the
 * fiscal year for each figure, and say when the data cannot answer
 * something instead of filling gaps from memory.
 */
import type { AiAnalysisSettings, CompanyFinancials } from './types.js';

export interface PortfolioContext {
  /** Direct holding, when the user owns the stock. */
  position?: { shares: number; marketValue: number; weightPercent?: number };
  /** Recipe target weight, when the stock is in the active recipe. */
  recipeWeightPercent?: number;
}

function formatDollars(value: number | undefined): string {
  if (value === undefined) return 'n/a';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export function buildFinancialsTable(financials: CompanyFinancials): string {
  const header =
    '| Fiscal year | Revenue | Gross profit | Operating income | Net income | Operating cash flow | CapEx | Cash | Long-term debt | Diluted EPS |';
  const divider = '|---|---|---|---|---|---|---|---|---|---|';
  const rows = financials.years.map((y) =>
    [
      `FY${y.fiscalYear} (ended ${y.periodEnd})`,
      formatDollars(y.revenue),
      formatDollars(y.grossProfit),
      formatDollars(y.operatingIncome),
      formatDollars(y.netIncome),
      formatDollars(y.operatingCashFlow),
      formatDollars(y.capitalExpenditures),
      formatDollars(y.cashAndEquivalents),
      formatDollars(y.totalDebt),
      y.dilutedEps !== undefined ? `$${y.dilutedEps.toFixed(2)}` : 'n/a',
    ].join(' | '),
  );
  return [header, divider, ...rows.map((r) => `| ${r} |`)].join('\n');
}

function buildQuartersTable(financials: CompanyFinancials): string | null {
  if (!financials.quarters || financials.quarters.length === 0) return null;
  const rows = financials.quarters.map(
    (q) =>
      `| FY${q.fiscalYear} ${q.fiscalPeriod} (ended ${q.periodEnd}) | ${formatDollars(q.revenue)} | ${formatDollars(q.netIncome)} | ${q.dilutedEps !== undefined ? `$${q.dilutedEps.toFixed(2)}` : 'n/a'} |`,
  );
  return [
    '| Quarter | Revenue | Net income | Diluted EPS |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n');
}

/** Built-in analysis prompt; users can review and replace it in Settings. */
export const DEFAULT_ANALYSIS_PROMPT = [
  'You are a careful equity analyst writing for a self-directed investor.',
  'You will be given filed financial data from SEC EDGAR. Use ONLY the numbers in the data block for quantitative claims; never invent or recall figures from memory.',
  'Cite the fiscal year for every figure you use (for example "FY2025 revenue").',
  'If the data cannot support a claim, say so plainly instead of speculating.',
  'This is analysis and education, not personalized investment advice. Do not tell the reader to buy or sell; lay out the evidence and the trade-offs.',
  'Write in Markdown with these sections: ## Business quality, ## Financial trends, ## Valuation, ## Risks, ## Bull case / Bear case, ## Portfolio fit.',
  'Be specific and concise. Prefer computed ratios from the data (margins, growth rates, free cash flow) over adjectives.',
].join(' ');

export function buildAnalysisPrompt(
  financials: CompanyFinancials,
  price: number | undefined,
  context: PortfolioContext,
  marketSummary?: string,
  customPrompt?: string,
): { system: string; user: string } {
  const system = customPrompt?.trim() ? customPrompt.trim() : DEFAULT_ANALYSIS_PROMPT;

  const lines: string[] = [
    `Analyze ${financials.companyName} (${financials.ticker}).`,
    '',
    'Filed annual financials (SEC EDGAR, XBRL company facts):',
    buildFinancialsTable(financials),
  ];
  const quartersTable = buildQuartersTable(financials);
  if (quartersTable) {
    lines.push('', 'Recent standalone quarters (SEC EDGAR):', quartersTable);
  }
  if (marketSummary) {
    lines.push('', `Market data: ${marketSummary}`);
  }
  if (financials.latestFiling) {
    lines.push(
      '',
      `Most recent filing in this data: ${financials.latestFiling.form} filed ${financials.latestFiling.filedDate}, period ended ${financials.latestFiling.periodEnd}.`,
    );
  }
  if (price !== undefined) {
    lines.push('', `Current price: $${price.toFixed(2)} per share.`);
    const latest = financials.years[financials.years.length - 1];
    if (latest?.dilutedEps && latest.dilutedEps > 0) {
      lines.push(
        `Trailing P/E on FY${latest.fiscalYear} diluted EPS: ${(price / latest.dilutedEps).toFixed(1)}x.`,
      );
    }
    if (latest?.sharesOutstanding) {
      lines.push(
        `Market capitalization at that price: ${formatDollars(price * latest.sharesOutstanding)}.`,
      );
    }
  }
  if (context.position) {
    lines.push(
      '',
      `The reader holds ${context.position.shares} shares (${formatDollars(context.position.marketValue)}${context.position.weightPercent !== undefined ? `, ${context.position.weightPercent.toFixed(1)}% of their account` : ''}). Address concentration and what would change the thesis for an existing holder.`,
    );
  }
  if (context.recipeWeightPercent !== undefined) {
    lines.push(
      '',
      `The stock is ${context.recipeWeightPercent.toFixed(1)}% of the reader's target recipe.`,
    );
  }
  return { system, user: lines.join('\n') };
}

export interface AiCompletion {
  markdown: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

async function readError(response: Response, provider: string): Promise<Error> {
  let detail = '';
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    detail = body.error?.message ?? '';
  } catch {
    // Non-JSON error body; the status line is enough.
  }
  if (response.status === 401 || response.status === 403) {
    return new Error(`${provider} rejected the API key (HTTP ${response.status}). Check the key in Settings > AI Analysis.`);
  }
  return new Error(`${provider} request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}.`);
}

export async function runAiAnalysis(
  settings: AiAnalysisSettings,
  apiKey: string,
  prompt: { system: string; user: string },
  fetchFn: typeof fetch = fetch,
): Promise<AiCompletion> {
  if (settings.provider === 'anthropic') {
    const response = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        // Required for direct browser calls; the key is the user's own.
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: settings.model,
        max_tokens: 4096,
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
      }),
    });
    if (!response.ok) throw await readError(response, 'Anthropic');
    const body = (await response.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const markdown = (body.content ?? [])
      .filter((block) => block.type === 'text' && block.text)
      .map((block) => block.text)
      .join('\n');
    if (!markdown) throw new Error('Anthropic returned an empty report.');
    return {
      markdown,
      usage: {
        inputTokens: body.usage?.input_tokens,
        outputTokens: body.usage?.output_tokens,
      },
    };
  }

  if (settings.provider === 'openai' || settings.provider === 'muse') {
    // Meta's Model API is OpenAI-compatible: same wire format, Muse
    // models (muse-spark-1.3, muse-wonder-1.0), key from dev.meta.ai.
    const baseUrl =
      settings.provider === 'muse' ? 'https://api.meta.ai/v1' : 'https://api.openai.com/v1';
    const providerName = settings.provider === 'muse' ? 'Meta Muse' : 'OpenAI';
    const response = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
      }),
    });
    if (!response.ok) throw await readError(response, providerName);
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const markdown = body.choices?.[0]?.message?.content ?? '';
    if (!markdown) throw new Error(`${providerName} returned an empty report.`);
    return {
      markdown,
      usage: {
        inputTokens: body.usage?.prompt_tokens,
        outputTokens: body.usage?.completion_tokens,
      },
    };
  }

  // Ollama: local server, no key.
  const base = (settings.ollamaUrl ?? 'http://localhost:11434').replace(/\/$/, '');
  let response: Response;
  try {
    response = await fetchFn(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: settings.model,
        stream: false,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
      }),
    });
  } catch {
    throw new Error(
      `Could not reach Ollama at ${base}. Is it running? Start it with "ollama serve" and pull the model first.`,
    );
  }
  if (!response.ok) throw await readError(response, 'Ollama');
  const body = (await response.json()) as {
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  const markdown = body.message?.content ?? '';
  if (!markdown) throw new Error('Ollama returned an empty report.');
  return {
    markdown,
    usage: { inputTokens: body.prompt_eval_count, outputTokens: body.eval_count },
  };
}
