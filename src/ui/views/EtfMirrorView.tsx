import React, { useState, useMemo } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { blendEtfHoldings, parseEtfCsvDetailed } from '../../core/recipe/etfMirror.js';
import { ETF_HOLDINGS_CSV_SPEC } from '../../core/csvImport.js';
import { extractAsOfDateFromCsv, lookupEtfHoldingsList } from '../../core/recipe/etfHoldings.js';
import { fetchTickerInsideHoldings } from '../../core/recipe/tickerInside.js';
import { AllocationBar } from '../components/AllocationBar.js';
import { SliderField } from '../components/SliderField.js';
import { CsvFileInput } from '../components/CsvFileInput.js';
import { CsvExpectedColumns } from '../components/CsvExpectedColumns.js';
import { CsvImportReport } from '../components/CsvImportReport.js';
import { TickerSearch } from '../components/TickerSearch.js';
import { FieldError } from '../components/primitives.js';
import { EtfMirrorSource } from '../../core/types/recipe.js';
import {
  Layers,
  Sparkles,
  Scissors,
  ShieldBan,
  FileSpreadsheet,
} from 'lucide-react';

const PRESET_ETFS: Record<string, { name: string; holdings: Array<{ symbol: string; weight: number }> }> = {
  QQQ: {
    name: 'Invesco NASDAQ 100 ETF',
    holdings: [
      { symbol: 'AAPL', weight: 8.8 },
      { symbol: 'MSFT', weight: 8.2 },
      { symbol: 'NVDA', weight: 7.9 },
      { symbol: 'AMZN', weight: 5.3 },
      { symbol: 'META', weight: 5.1 },
      { symbol: 'AVGO', weight: 4.6 },
      { symbol: 'TSLA', weight: 3.2 },
      { symbol: 'GOOGL', weight: 2.8 },
      { symbol: 'COST', weight: 2.5 },
      { symbol: 'AMD', weight: 2.1 },
      { symbol: 'NFLX', weight: 1.9 },
      { symbol: 'INTC', weight: 1.5 },
    ],
  },
  SCHD: {
    name: 'Schwab US Dividend Equity ETF',
    holdings: [
      { symbol: 'AVGO', weight: 4.8 },
      { symbol: 'HD', weight: 4.5 },
      { symbol: 'TXN', weight: 4.3 },
      { symbol: 'CSCO', weight: 4.2 },
      { symbol: 'LMT', weight: 4.1 },
      { symbol: 'CVX', weight: 4.0 },
      { symbol: 'ABBV', weight: 3.9 },
      { symbol: 'PFE', weight: 3.8 },
      { symbol: 'MRK', weight: 3.7 },
      { symbol: 'PEP', weight: 3.5 },
      { symbol: 'KO', weight: 3.4 },
      { symbol: 'UPS', weight: 3.2 },
    ],
  },
  SPY: {
    name: 'SPDR S&P 500 ETF Trust',
    holdings: [
      { symbol: 'MSFT', weight: 7.1 },
      { symbol: 'AAPL', weight: 6.9 },
      { symbol: 'NVDA', weight: 6.4 },
      { symbol: 'AMZN', weight: 3.8 },
      { symbol: 'META', weight: 2.6 },
      { symbol: 'GOOGL', weight: 2.2 },
      { symbol: 'BRK.B', weight: 1.8 },
      { symbol: 'LLY', weight: 1.6 },
      { symbol: 'JPM', weight: 1.4 },
      { symbol: 'TSLA', weight: 1.3 },
    ],
  },
};

export const EtfMirrorView: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const createNewRecipe = useByoeStore((s) => s.createNewRecipe);

  const [selectedPresets, setSelectedPresets] = useState<Record<string, number>>({
    QQQ: 60,
    SCHD: 40,
  });

  const [topN, setTopN] = useState<number>(10);
  const [excludedInput, setExcludedInput] = useState<string>('');
  const [blendName, setBlendName] = useState<string>('');
  const [customCsvText, setCustomCsvText] = useState<string>('');
  const [customBlendWeight, setCustomBlendWeight] = useState<number>(30);
  const [csvError, setCsvError] = useState<string>('');
  const [extraEtf, setExtraEtf] = useState<{ ticker: string; asOfDate: string | null; holdings: Array<{ symbol: string; weight: number }> } | null>(null);
  const [extraWeight, setExtraWeight] = useState<number>(50);
  const [extraError, setExtraError] = useState<string>('');
  const [blendNameError, setBlendNameError] = useState<string>('');
  const [showCsvBox, setShowCsvBox] = useState<boolean>(false);

  // Parse custom CSV if provided
  const customCsvResult = useMemo(() => {
    if (!customCsvText.trim()) return null;
    return parseEtfCsvDetailed(customCsvText);
  }, [customCsvText]);
  const customHoldings = customCsvResult?.items ?? null;

  // The blend inputs, shared by the live preview and recipe creation:
  // the created recipe stores them as its mirror config so Recipe
  // Studio can re-trim it to a different top-N later.
  const mirrorSources = useMemo(() => {
    const sources: EtfMirrorSource[] = Object.entries(selectedPresets)
      .filter(([_, weight]) => weight > 0)
      .map(([ticker, weight]) => ({
        etfSymbol: ticker,
        blendWeight: weight,
        asOfDate: null,
        holdings: PRESET_ETFS[ticker]?.holdings || [],
      }));

    if (customHoldings && customHoldings.length > 0) {
      sources.push({
        etfSymbol: 'CUSTOM',
        blendWeight: customBlendWeight,
        asOfDate: extractAsOfDateFromCsv(customCsvText),
        holdings: customHoldings,
      });
      if (extraEtf) {
        sources.push({ etfSymbol: extraEtf.ticker, blendWeight: extraWeight, asOfDate: extraEtf.asOfDate, holdings: extraEtf.holdings });
      }
    }
    return sources;
  }, [selectedPresets, customHoldings, customCsvText, customBlendWeight, extraEtf, extraWeight]);

  const excludeSymbols = useMemo(
    () =>
      excludedInput
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length > 0),
    [excludedInput],
  );

  // Compute live blended result
  const blendedResult = useMemo(
    () =>
      blendEtfHoldings({
        sources: mirrorSources,
        topNHoldings: topN > 0 ? topN : undefined,
        excludeSymbols,
        normalizeWeights: true,
      }),
    [mirrorSources, topN, excludeSymbols],
  );

  const activeHoldings = blendedResult.filter((h) => !h.isExcluded);
  const excludedHoldings = blendedResult.filter((h) => h.isExcluded);

  const addSearchedEtf = async (ticker: string) => {
    setExtraError('');
    const result = await lookupEtfHoldingsList([ticker], undefined, undefined, fetchTickerInsideHoldings);
    const snap = result.snapshots[0];
    if (!snap || !snap.holdings || snap.holdings.length === 0) {
      setExtraError(result.failures[0]?.message ?? `No holdings were found for ${ticker}. Nothing was added.`);
      return;
    }
    setExtraEtf({ ticker, asOfDate: snap.asOfDate, holdings: snap.holdings.map((h) => ({ symbol: h.symbol, weight: h.weight })) });
  };

  const handleCreateRecipe = () => {
    if (!blendName.trim()) { setBlendNameError('Give the blend a name before saving it as a recipe.'); return; }
    setBlendNameError('');
    const excludedList = excludedInput
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0);

    createNewRecipe(blendName, activeHoldings, excludedList, undefined, {
      sources: mirrorSources,
      topNHoldings: topN > 0 ? topN : undefined,
      excludeSymbols: excludedList,
      normalizeWeights: true,
      mirroredAt: new Date().toISOString(),
    }); onDone?.();
  };

  return (
    <div className="space-y-6">
      {/* Title Card */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-xl bg-purple-500/20 text-purple-600 dark:text-purple-400 border border-purple-500/30">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-text-primary">ETF Mirror & Multi-Blend Studio</h2>
            <p className="text-xs text-text-muted mt-0.5">
              Mirror holdings from leading ETFs, blend weights, trim to Top-N holdings, and strip out employer RSUs.
            </p>
          </div>
        </div>
      </div>

      {/* Configuration Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Source Selection & Ratios */}
        <div className="space-y-4">
          <div className="p-5 rounded-2xl bg-surface-card border border-surface-border space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider">
                1. Select ETFs & Blend Ratio
              </h3>
              <button
                onClick={() => setShowCsvBox(!showCsvBox)}
                className="text-[11px] text-purple-700 hover:text-purple-600 dark:text-purple-400 dark:hover:text-purple-300 flex items-center space-x-1"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Custom CSV</span>
              </button>
            </div>

            <div className="space-y-3">
              {Object.entries(PRESET_ETFS).map(([ticker, data]) => {
                const currentWeight = selectedPresets[ticker] ?? 0;
                const isSelected = currentWeight > 0;

                return (
                  <div
                    key={ticker}
                    className={`p-3 rounded-xl border transition ${
                      isSelected
                        ? 'bg-surface-hover border-purple-500/40'
                        : 'bg-surface-elevated border-surface-border'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center space-x-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(e) => {
                            setSelectedPresets((prev) => ({
                              ...prev,
                              [ticker]: e.target.checked ? 50 : 0,
                            }));
                          }}
                          className="accent-purple-500 rounded"
                        />
                        <span className="font-mono font-bold text-xs text-text-primary">{ticker}</span>
                        <span className="text-[10px] text-text-muted truncate max-w-[120px]">
                          {data.name}
                        </span>
                      </div>
                      <span className="text-xs font-mono font-bold text-purple-700 dark:text-purple-300">
                        {currentWeight}%
                      </span>
                    </div>

                    {isSelected && (
                      <input
                        type="range"
                        min="5"
                        max="100"
                        step="5"
                        value={currentWeight}
                        onChange={(e) => {
                          const val = parseInt(e.target.value);
                          setSelectedPresets((prev) => ({
                            ...prev,
                            [ticker]: val,
                          }));
                        }}
                        className="w-full accent-purple-500 cursor-pointer"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* Custom CSV Drawer */}
            {showCsvBox && (
              <div className="pt-2 border-t border-surface-border">
                <label className="text-[11px] font-semibold text-text-secondary block mb-1">
        <div className="mt-6 border-t border-surface-border pt-4">
          <TickerSearch label="Search any ETF to add to the blend" placeholder="e.g. VOO" existing={[...Object.keys(selectedPresets).filter((t) => selectedPresets[t] > 0), ...(extraEtf ? [extraEtf.ticker] : [])]} onAdd={addSearchedEtf} buttonLabel="Look up" />
          {extraError && <p role="alert" className="mt-1 text-xs font-medium text-red-700 dark:text-red-400">{extraError}</p>}
          {extraEtf && (
            <div className="mt-3 rounded-lg border border-purple-500/40 bg-purple-500/10 p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-text-secondary">{extraEtf.ticker} — added to blend</span>
                <button type="button" onClick={() => setExtraEtf(null)} className="text-xs text-text-muted underline">Remove</button>
              </div>
              <div className="mt-2"><SliderField label={`${extraEtf.ticker} weight`} value={extraWeight} min={5} max={100} step={5} onChange={setExtraWeight} hint={`Blended at ${extraWeight}% of the recipe.`} /></div>
            </div>
          )}
        </div>
                  Paste Issuer Holdings CSV
                </label>
    <CsvExpectedColumns spec={ETF_HOLDINGS_CSV_SPEC} example="Ticker,Name,Weight (%)" note="Weight can be a percentage (7.50) or a fraction (0.075). Extra columns are ignored." />
        <CsvFileInput label="Upload a holdings CSV file" onText={(text) => setCustomCsvText(text)} onError={(msg) => setCsvError(msg)} />
                <textarea
                  rows={4}
                  placeholder="Ticker,Name,Weight (%)&#10;AAPL,Apple,12.5&#10;MSFT,Microsoft,10.2"
                  value={customCsvText}
                  onChange={(e) => setCustomCsvText(e.target.value)}
                  className="w-full bg-surface-input border border-surface-border text-text-secondary text-xs rounded-xl p-2 font-mono focus:outline-none focus:border-purple-500"
                />
        {csvError && <p role="alert" className="mt-1 text-xs font-medium text-red-700 dark:text-red-400">{csvError}</p>}
      {customCsvResult && customCsvText.includes('\n') && <CsvImportReport result={customCsvResult} />}
        <div className="mt-3"><SliderField label="Custom holdings blend weight" value={customBlendWeight} min={0} max={100} step={5} onChange={setCustomBlendWeight} hint={`Custom CSV holdings are blended at ${customBlendWeight}% of the recipe.`} /></div>
              </div>
            )}
          </div>

          {/* Slicing & Exclusion Controls */}
          <div className="p-5 rounded-2xl bg-surface-card border border-surface-border space-y-4">
            <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider">
              2. Trimming & RSU Protection
            </h3>

            {/* Top-N Holdings Trim */}
            <div>
              <div className="flex items-center justify-between mb-1.5 text-xs">
                <span className="text-text-secondary flex items-center space-x-1.5">
                  <Scissors className="w-3.5 h-3.5 text-text-muted" />
                  <span>Trim to Top-N Holdings</span>
                </span>
                <span className="font-mono font-bold text-text-secondary">
                  {topN === 0 ? 'All' : `Top ${topN}`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[10, 20, 30, 0].map((n) => (
                  <button
                    key={n}
                    onClick={() => setTopN(n)}
                    className={`py-1.5 rounded-lg text-xs font-semibold border transition ${
                      topN === n
                        ? 'bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-500/50'
                        : 'bg-surface-input border-surface-border text-text-muted hover:text-text-primary'
                    }`}
                  >
                    {n === 0 ? 'All' : `Top ${n}`}
                  </button>
                ))}
              </div>
            </div>

            {/* Excluded RSUs */}
            <div>
              <label className="text-xs text-text-secondary flex items-center space-x-1.5 mb-1.5">
                <ShieldBan className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Exclude RSUs / "Do Not Touch"</span>
              </label>
              <input
                type="text"
                placeholder="e.g. NVDA, AMZN (comma-separated)"
                value={excludedInput}
                onChange={(e) => setExcludedInput(e.target.value)}
                className="w-full bg-surface-input border border-surface-border text-text-primary text-xs rounded-xl px-3 py-2 uppercase placeholder:normal-case placeholder:text-text-muted focus:outline-none focus:border-purple-500 font-mono"
              />
              <p className="text-[10px] text-text-muted mt-1">
                Stripped from active recipe; remaining weights will auto-normalize strictly to 100%.
              </p>
            </div>
          </div>
        </div>

        {/* Right 2 Columns: Live Preview Table */}
        <div className="lg:col-span-2 rounded-2xl bg-surface-card border border-surface-border flex flex-col justify-between overflow-hidden">
          <div>
            <div className="px-6 py-4 border-b border-surface-border flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-text-primary">Blended Recipe Preview</h3>
                <p className="text-xs text-text-muted mt-0.5">
                  {activeHoldings.length} assets • Auto-normalized strictly to 100.00%
                </p>
              </div>

              {/* Recipe Name & Save CTA */}
              <div className="flex items-center space-x-3">
                <input
                  type="text"
                  placeholder="e.g. Tech & High-Dividend Blend" value={blendName}
                  onChange={(e) => setBlendName(e.target.value)}
                  className="bg-surface-input border border-surface-border text-text-secondary text-xs rounded-xl px-3 py-1.5 focus:outline-none focus:border-purple-500 w-52 font-medium"
                />
                <button
                  onClick={handleCreateRecipe}
                  className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-purple-500 hover:bg-purple-600 text-slate-950 font-bold text-xs transition shadow-sm"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Save as Recipe</span>
                </button>
        <FieldError message={blendNameError} />
              </div>
            </div>

            {/* Holdings Table */}
            <div className="overflow-x-auto max-h-[460px]">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-elevated text-text-muted border-b border-surface-border sticky top-0">
                  <tr>
                    <th className="px-6 py-3 font-semibold">Rank</th>
                    <th className="px-4 py-3 font-semibold">Symbol</th>
                    <th className="px-4 py-3 font-semibold text-right">Target Weight</th>
                    <th className="px-6 py-3 font-semibold">Weight Share</th>
                    <th className="px-4 py-3 font-semibold text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-border/50 text-text-secondary">
                  {activeHoldings.map((h, idx) => (
                    <tr key={h.symbol} className="hover:bg-surface-hover/40 transition">
                      <td className="px-6 py-2.5 font-mono text-text-muted">#{idx + 1}</td>
                      <td className="px-4 py-2.5 font-mono font-bold text-text-primary">{h.symbol}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-purple-700 dark:text-purple-300">
                        {h.weight.toFixed(2)}%
                      </td>
                      <td className="px-6 py-2.5 w-64">
                        <AllocationBar value={h.weight} />
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/40 font-medium">
                          Active
                        </span>
                      </td>
                    </tr>
                  ))}

                  {/* Excluded Rows */}
                  {excludedHoldings.map((h) => (
                    <tr key={h.symbol} className="bg-slate-500/10 opacity-60">
                      <td className="px-6 py-2.5 font-mono text-text-muted">—</td>
                      <td className="px-4 py-2.5 font-mono font-bold text-text-muted">{h.symbol}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-text-muted">0.00%</td>
                      <td className="px-6 py-2.5">
                        <span className="text-[10px] text-amber-700 dark:text-amber-400 font-mono">RSU Excluded</span>
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-400 dark:border-amber-800/40 font-medium">
                          Do Not Touch
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
