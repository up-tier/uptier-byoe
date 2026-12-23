import React, { useMemo, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { fetchCompanyFinancials } from '../../core/analysis/edgar.js';
import { fetchMarketSummary, formatMarketSummary } from '../../core/analysis/marketData.js';
import {
  DEMO_META_FINANCIALS,
  DEMO_META_MARKET_SUMMARY,
  DEMO_META_REPORT_MARKDOWN,
} from './demoMetaReport.js';
import {
  buildAnalysisPrompt,
  buildFinancialsTable,
  runAiAnalysis,
  type PortfolioContext,
} from '../../core/analysis/aiProvider.js';
import { hasAiApiKey, loadAiApiKey } from '../../core/analysis/aiKeyStore.js';
import {
  AI_PROVIDER_LABELS,
  type AnalysisReport,
} from '../../core/analysis/types.js';
import { isDemoMode } from '../../core/demo.js';
import { formatMoney } from '../components/format.js';
import { Search, Sparkles, Trash2 } from 'lucide-react';

/** Minimal, safe Markdown rendering: headings, bold, lists, tables, paragraphs. */
function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={i} className="text-text-primary">{part.slice(2, -2)}</strong>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );
}

const MarkdownBlock: React.FC<{ markdown: string }> = ({ markdown }) => {
  const blocks: React.ReactNode[] = [];
  const lines = markdown.split('\n');
  let list: string[] = [];
  let table: string[][] = [];
  const flushList = () => {
    if (list.length > 0) {
      blocks.push(
        <ul key={`ul-${blocks.length}`} className="list-disc pl-5 space-y-1 text-sm text-text-secondary">
          {list.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      list = [];
    }
  };
  const flushTable = () => {
    if (table.length > 0) {
      const [head, ...rows] = table;
      blocks.push(
        <div key={`tbl-${blocks.length}`} className="overflow-x-auto">
          <table className="text-xs text-text-secondary">
            <thead>
              <tr>
                {head.map((cell, i) => (
                  <th key={i} className="border border-surface-border px-2 py-1 text-left font-semibold text-text-primary">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j} className="border border-surface-border px-2 py-1 whitespace-nowrap">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      table = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('|')) {
      flushList();
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (!cells.every((c) => /^-+$/.test(c))) table.push(cells);
      continue;
    }
    flushTable();
    if (line.startsWith('## ')) {
      flushList();
      blocks.push(
        <h3 key={`h-${blocks.length}`} className="text-sm font-bold text-text-primary pt-2">
          {line.slice(3)}
        </h3>,
      );
    } else if (line.startsWith('# ')) {
      flushList();
      blocks.push(
        <h3 key={`h-${blocks.length}`} className="text-base font-bold text-text-primary pt-2">
          {line.slice(2)}
        </h3>,
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      list.push(line.slice(2));
    } else if (line === '') {
      flushList();
    } else {
      flushList();
      blocks.push(
        <p key={`p-${blocks.length}`} className="text-sm leading-relaxed text-text-secondary">
          {renderInline(line)}
        </p>,
      );
    }
  }
  flushList();
  flushTable();
  return <div className="space-y-2">{blocks}</div>;
};

/**
 * Stock Analysis: thorough, grounded AI analysis of one stock.
 * Data from SEC EDGAR, interpretation from the user's own AI token,
 * portfolio context from BYOE. Reports saved locally.
 */
export const StockAnalysisView: React.FC = () => {
  const settings = useByoeStore((s) => s.aiAnalysisSettings);
  const reports = useByoeStore((s) => s.analysisReports);
  const addAnalysisReport = useByoeStore((s) => s.addAnalysisReport);
  const deleteAnalysisReport = useByoeStore((s) => s.deleteAnalysisReport);
  const snapshots = useByoeStore((s) => s.snapshots);
  const recipes = useByoeStore((s) => s.recipes);
  const activeRecipeId = useByoeStore((s) => s.activeRecipeId);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const demo = isDemoMode();

  const [ticker, setTicker] = useState('');
  const [status, setStatus] = useState<'idle' | 'fetching' | 'analyzing' | 'error'>('idle');
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const selected = useMemo(
    () => reports.find((r) => r.id === selectedId) ?? reports[reports.length - 1] ?? null,
    [reports, selectedId],
  );

  const portfolioContext = (symbol: string): PortfolioContext => {
    let shares = 0;
    let marketValue = 0;
    let accountValue = 0;
    for (const snapshot of Object.values(snapshots)) {
      accountValue += snapshot.totalAccountValue;
      for (const position of snapshot.positions) {
        if (position.symbol.toUpperCase() === symbol) {
          shares += position.quantity;
          marketValue += position.currentValue;
        }
      }
    }
    const recipe = recipes.find((r) => r.id === activeRecipeId);
    const recipeWeight = recipe?.targetWeights.find(
      (w) => w.symbol.toUpperCase() === symbol && !w.isExcluded,
    )?.weight;
    return {
      ...(shares > 0
        ? {
            position: {
              shares,
              marketValue,
              weightPercent: accountValue > 0 ? (marketValue / accountValue) * 100 : undefined,
            },
          }
        : {}),
      ...(recipeWeight !== undefined ? { recipeWeightPercent: recipeWeight } : {}),
    };
  };

  const handleAnalyze = async () => {
    const symbol = ticker.trim().toUpperCase();
    if (!symbol) return;
    setError('');
    try {
      if (settings.provider !== 'ollama' && !(await hasAiApiKey(settings.provider))) {
        setStatus('error');
        setError(
          `No ${AI_PROVIDER_LABELS[settings.provider]} API key saved yet. Add your token in Settings > AI Analysis, then run the analysis.`,
        );
        return;
      }
      setStatus('fetching');
      const [financials, market] = await Promise.all([
        fetchCompanyFinancials(symbol),
        fetchMarketSummary(symbol),
      ]);
      const context = portfolioContext(symbol);
      const price =
        market?.lastClose ??
        (context.position && context.position.shares > 0
          ? context.position.marketValue / context.position.shares
          : undefined);
      const marketSummary = market ? formatMarketSummary(market) : undefined;
      setStatus('analyzing');
      const apiKey =
        settings.provider === 'ollama' ? '' : ((await loadAiApiKey(settings.provider)) ?? '');
      const completion = await runAiAnalysis(
        settings,
        apiKey,
        buildAnalysisPrompt(financials, price, context, marketSummary, settings.customPrompt),
      );
      const report: AnalysisReport = {
        id: `analysis-${Date.now()}`,
        ticker: symbol,
        companyName: financials.companyName,
        createdAt: new Date().toISOString(),
        provider: settings.provider,
        model: settings.model,
        markdown: completion.markdown,
        financials,
        priceAtAnalysis: price,
        marketSummary,
        usage: completion.usage,
      };
      addAnalysisReport(report);
      setSelectedId(report.id);
      setStatus('idle');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Analysis failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-xl bg-purple-500/20 text-purple-600 dark:text-purple-400 border border-purple-500/30">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-text-primary">Stock Analysis</h2>
            <p className="text-xs text-text-muted mt-0.5">
              Filed financials from SEC EDGAR, interpreted by your own AI token
              ({AI_PROVIDER_LABELS[settings.provider]} · {settings.model}), with your portfolio
              context. Analysis and education, not investment advice.
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <input
            aria-label="Ticker to analyze"
            value={ticker}
            onChange={(e) => setTicker(e.target.value.toUpperCase())}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (!demo) void handleAnalyze();
              }
            }}
            placeholder="Ticker, e.g. MSFT"
            className="w-40 rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm uppercase text-text-primary"
          />
          <button
            type="button"
            disabled={demo || status === 'fetching' || status === 'analyzing' || ticker.trim() === ''}
            onClick={() => void handleAnalyze()}
            className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-emerald-700 disabled:opacity-50"
          >
            <Search className="w-3.5 h-3.5" />
            {status === 'fetching'
              ? 'Fetching filings…'
              : status === 'analyzing'
                ? 'Analyzing…'
                : 'Analyze'}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ai-settings')}
            className="rounded border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover"
          >
            AI settings
          </button>
        </div>
        {demo ? (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
            Demo mode shows a real report below, generated by Muse from filed data. Install
            BYOE and add your own AI token in Settings &gt; AI Analysis to run analyses on any
            stock.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-xs font-medium text-red-700 dark:text-red-400">
            {error}
          </p>
        ) : null}
      </div>

      {demo ? (
        <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-3">
          <h3 className="text-sm font-bold text-text-primary">
            META — Meta Platforms, Inc.
          </h3>
          <p className="text-xs text-text-secondary">
            Generated by Muse (Meta Muse Spark) on 2026-12-15 · SEC EDGAR + Yahoo Finance
          </p>
          <p className="text-xs text-text-secondary">{DEMO_META_MARKET_SUMMARY}</p>
          <MarkdownBlock markdown={buildFinancialsTable(DEMO_META_FINANCIALS)} />
          <MarkdownBlock markdown={DEMO_META_REPORT_MARKDOWN} />
        </div>
      ) : null}

      {!demo && reports.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Saved reports">
          {[...reports].reverse().map((report) => (
            <span
              key={report.id}
              className={
                selected?.id === report.id
                  ? 'inline-flex items-center gap-1 rounded-full border border-purple-500/50 bg-purple-500/20 px-2.5 py-1 text-[11px] font-semibold text-purple-700 dark:text-purple-300'
                  : 'inline-flex items-center gap-1 rounded-full border border-surface-border px-2.5 py-1 text-[11px] text-text-secondary'
              }
            >
              <button type="button" onClick={() => setSelectedId(report.id)}>
                {report.ticker} · {new Date(report.createdAt).toLocaleDateString()}
              </button>
              <button
                type="button"
                aria-label={`Delete ${report.ticker} report`}
                onClick={() => deleteAnalysisReport(report.id)}
                className="text-text-muted hover:text-red-600"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {!demo && selected ? (
        <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
          <div>
            <h3 className="text-base font-bold text-text-primary">
              {selected.companyName} ({selected.ticker})
            </h3>
            <p className="text-xs text-text-muted mt-0.5">
              {new Date(selected.createdAt).toLocaleString()} · {AI_PROVIDER_LABELS[selected.provider]} ·{' '}
              {selected.model}
              {selected.financials.latestFiling
                ? ` · financials from ${selected.financials.latestFiling.form} filed ${selected.financials.latestFiling.filedDate}`
                : ''}
              {selected.priceAtAnalysis !== undefined
                ? ` · price ${formatMoney(selected.priceAtAnalysis)}`
                : ''}
              {selected.usage?.inputTokens !== undefined
                ? ` · ${selected.usage.inputTokens.toLocaleString()} in / ${(selected.usage.outputTokens ?? 0).toLocaleString()} out tokens`
                : ''}
            </p>
          </div>
          {selected.marketSummary ? (
            <p className="text-xs text-text-secondary">{selected.marketSummary}</p>
          ) : null}
          <MarkdownBlock markdown={buildFinancialsTable(selected.financials)} />
          <MarkdownBlock markdown={selected.markdown} />
          <p className="text-[11px] text-text-muted">
            Generated by {selected.model} from SEC EDGAR filed financials. Figures cite their
            fiscal year; verify against the filing before acting. Analysis and education, not
            investment advice.
          </p>
        </div>
      ) : null}

      {!demo && reports.length === 0 && status === 'idle' ? (
        <p className="text-xs text-text-muted">
          No reports yet. Enter a ticker above — BYOE fetches its filed financials from SEC EDGAR
          and your AI provider writes the analysis from that data.
        </p>
      ) : null}
    </div>
  );
};
