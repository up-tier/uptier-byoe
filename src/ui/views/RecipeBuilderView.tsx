import React, { useEffect, useRef, useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import {
  Trash2,
  Lock,
  Unlock,
  Wand2,
  Scale,
  AlertCircle,
  CheckCircle2,
  Download,
  Upload,
} from 'lucide-react';
import { EtfMirrorView } from './EtfMirrorView.js';
import { DirectIndexView } from './DirectIndexView.js';
import { BacktestView } from './BacktestView.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { TickerSearch } from '../components/TickerSearch.js';
import type { Recipe } from '../../core/types/recipe.js';
import {
  MAX_RECIPE_SHARE_BYTES,
  recipeShareFileName,
  serializeRecipeShare,
} from '../../core/recipe/recipeSharing.js';
import { getElectronTextFileApi } from '../../core/storage/tradeStore.js';
import type { RecipesSlice } from '../store/slices/recipesSlice.js';

import { getRecipeTemplate, getRecipeTemplates, templateToAssetWeights } from '../../core/recipe/templates.js';
import { retrimMirrorRecipe } from '../../core/recipe/etfMirror.js';
import {
  buildDirectIndexWeights,
  diffHoldings,
  trackingError,
  type HoldingsDiff,
} from '../../core/recipe/directIndex.js';
import { lookupEtfHoldingsList } from '../../core/recipe/etfHoldings.js';
import { fetchTickerInsideHoldings } from '../../core/recipe/tickerInside.js';
import {
  fetchPriceHistories,
  sourceLabel,
  type PriceHistory,
} from '../../core/backtest/priceHistory.js';
import type { PricePoint } from '../../core/backtest/backtester.js';
  import { TemplatePicker } from './TemplatePicker.js';
  const RECIPE_TEMPLATES = getRecipeTemplates();
  // The curated template library lives in src/core/recipe/templates.json.
 

export const RecipeBuilderView: React.FC<{ initialCreateMode?: 'stocks' | 'etfs' | 'templates' | 'direct-index'; initialStudioTab?: 'recipes' | 'backtest' }> = ({ initialCreateMode, initialStudioTab }) => {
  const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  
  
  const normalizeActiveRecipe = useByoeStore((s) => s.normalizeActiveRecipe);
  const equalizeActiveRecipe = useByoeStore((s) => s.equalizeActiveRecipe);
  const addHoldingToActiveRecipe = useByoeStore((s) => s.addHoldingToActiveRecipe);
  const removeHoldingFromActiveRecipe = useByoeStore((s) => s.removeHoldingFromActiveRecipe);
  const toggleHoldingExclusion = useByoeStore((s) => s.toggleHoldingExclusion);
  const updateCashBuffer = useByoeStore((s) => s.updateCashBuffer);
  const updateDriftThreshold = useByoeStore((s) => s.updateDriftThreshold);
  const createNewRecipe = useByoeStore((s) => s.createNewRecipe);
  const getSleevePlans = useByoeStore((s) => s.getSleevePlans);
  const recipes = useByoeStore((s) => s.recipes);
  const activeRecipeId = useByoeStore((s) => s.activeRecipeId);
  const setActiveRecipe = useByoeStore((s) => s.setActiveRecipe);
  const deleteRecipe = useByoeStore((s) => s.deleteRecipe);

  const DEFAULT_RECIPE_NAME = 'Tech & Dividend Barbell';
  const [selectedRecipeId, setSelectedRecipeId] = useState<string>(() => recipes.find((r) => r.name === DEFAULT_RECIPE_NAME)?.id ?? activeRecipeId ?? recipes[0]?.id ?? '');
  const recipe = recipes.find((r) => r.id === selectedRecipeId) ?? getActiveRecipe();
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const studioTab = initialStudioTab ?? 'recipes';
  const [newWeight, setNewWeight] = useState<number>(10);
  const [addTickerError, setAddTickerError] = useState<string>('');
  const [deleteSymbol, setDeleteSymbol] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<{ label: string; recipe: Recipe } | null>(null);
  const [templateId, setTemplateId] = useState(RECIPE_TEMPLATES[0].id);
  const [templateHoldings, setTemplateHoldings] = useState<Array<{ symbol: string; name?: string; weight: number; sector?: string }>>(templateToAssetWeights(RECIPE_TEMPLATES[0]));
  const [newRecipeName, setNewRecipeName] = useState('');
  const [studioMode, setStudioMode] = useState<'view' | 'create'>(initialCreateMode ? 'create' : 'view');
  const [confirmingRemoveRecipeId, setConfirmingRemoveRecipeId] = useState<string | null>(null);
  const [createMode, setCreateMode] = useState<'stocks' | 'etfs' | 'templates' | 'direct-index'>(initialCreateMode ?? 'templates');
  const [shareMessage, setShareMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [directRefresh, setDirectRefresh] = useState<{
    status: 'idle' | 'fetching' | 'ready' | 'error';
    diff?: HoldingsDiff;
    holdings?: Array<{ symbol: string; name?: string; weight: number }>;
    asOfDate?: string | null;
    error?: string;
  }>({ status: 'idle' });
  const [tracking, setTracking] = useState<{
    status: 'idle' | 'measuring' | 'done' | 'error';
    text?: string;
  }>({ status: 'idle' });
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const hasSyncedFromStore = useRef(false);
  useEffect(() => {
    if (!hasSyncedFromStore.current) {
      // First render: the tab defaults to Tech & Dividend Barbell when it
      // exists, so make that the active recipe (the top-bar picker follows).
      hasSyncedFromStore.current = true;
      if (selectedRecipeId && selectedRecipeId !== activeRecipeId) setActiveRecipe(selectedRecipeId);
      return;
    }
    // Afterwards, a recipe picked elsewhere (top bar, or a newly created
    // recipe) becomes the studio selection.
    if (activeRecipeId && activeRecipeId !== selectedRecipeId) setSelectedRecipeId(activeRecipeId);
  }, [selectedRecipeId, activeRecipeId, setActiveRecipe]);

  const totalActiveWeight = (recipe?.targetWeights ?? [])
    .filter((w) => !w.isExcluded)
    .reduce((acc, curr) => acc + curr.weight, 0);

  const isExact100 = Math.abs(totalActiveWeight - 100.0) < 0.01;

  const snapshotUndo = (label: string) => {
    if (!recipe) return;
    setUndoSnapshot({ label, recipe: JSON.parse(JSON.stringify(recipe)) as Recipe });
  };
  const handleUndo = () => {
    if (!undoSnapshot) return;
    const snap = undoSnapshot.recipe;
    useByoeStore.getState().updateActiveRecipe(() => snap);
    setUndoSnapshot(null);
    setSavedAt(Date.now());
  };

  // Direct-index helpers: re-trim / refresh / tracking error operate on
  // the stored holdings snapshot in recipe.mirror.sources[0].
  const applyDirectIndexBuild = (
    holdings: Array<{ symbol: string; name?: string; weight: number }>,
    asOfDate: string | null,
    topN: number | undefined,
    refreshed: boolean,
  ) => {
    if (!recipe?.directIndex || !recipe.mirror) return;
    const build = buildDirectIndexWeights(holdings, {
      topN,
      excludeSymbols: recipe.excludedHoldings,
      completionSymbol: recipe.directIndex.completionSymbol,
    });
    useByoeStore.getState().updateActiveRecipe((r) => ({
      ...r,
      targetWeights: build.weights.filter((w) => !w.isExcluded),
      mirror: r.mirror
        ? {
            ...r.mirror,
            topNHoldings: topN,
            excludeSymbols: [...r.excludedHoldings],
            sources: r.mirror.sources.map((s, i) =>
              i === 0 ? { ...s, asOfDate, holdings } : s,
            ),
          }
        : r.mirror,
      directIndex: r.directIndex
        ? {
            ...r.directIndex,
            ...(refreshed ? { lastRefreshedAt: new Date().toISOString() } : {}),
          }
        : r.directIndex,
      updatedAt: new Date().toISOString(),
    }));
    setSavedAt(Date.now());
  };

  const handleDirectRefreshFetch = async () => {
    if (!recipe?.directIndex || !recipe.mirror) return;
    setDirectRefresh({ status: 'fetching' });
    try {
      const result = await lookupEtfHoldingsList(
        [recipe.directIndex.etf],
        undefined,
        undefined,
        fetchTickerInsideHoldings,
      );
      const snap = result.snapshots[0];
      if (!snap || snap.holdings.length === 0) {
        setDirectRefresh({
          status: 'error',
          error: result.failures[0]?.message ?? `No holdings found for ${recipe.directIndex.etf}.`,
        });
        return;
      }
      const holdings = snap.holdings.map((h) => ({ symbol: h.symbol, name: h.name, weight: h.weight }));
      setDirectRefresh({
        status: 'ready',
        diff: diffHoldings(recipe.mirror.sources[0]?.holdings ?? [], holdings),
        holdings,
        asOfDate: snap.asOfDate,
      });
    } catch (err) {
      setDirectRefresh({
        status: 'error',
        error: err instanceof Error ? err.message : 'Holdings lookup failed.',
      });
    }
  };

  const handleMeasureTracking = async () => {
    if (!recipe?.directIndex) return;
    setTracking({ status: 'measuring' });
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 365 * 24 * 60 * 60 * 1000);
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const symbols = [
        ...new Set([
          ...recipe.targetWeights.filter((w) => !w.isExcluded).map((w) => w.symbol.toUpperCase()),
          recipe.directIndex.etf,
        ]),
      ];
      const histories = await fetchPriceHistories(symbols, fmt(start), fmt(end));
      const prices = new Map<string, PricePoint[]>();
      const sampleSymbols: string[] = [];
      let benchmarkSource = '';
      for (const symbol of symbols) {
        const entry = histories.get(symbol);
        if (entry && 'points' in entry) {
          const history = entry as PriceHistory;
          prices.set(symbol, history.points);
          if (symbol === recipe.directIndex.etf) benchmarkSource = sourceLabel(history.source);
        } else {
          try {
            const { samplePriceProvider } = await import('../../core/backtest/samplePrices.js');
            prices.set(symbol, await samplePriceProvider().getPrices(symbol, fmt(start), fmt(end)));
            sampleSymbols.push(symbol);
          } catch {
            // Missing prices are handled by trackingError's coverage rule.
          }
        }
      }
      const result = trackingError(
        recipe.targetWeights.filter((w) => !w.isExcluded),
        prices,
        recipe.directIndex.etf,
      );
      if (!result) {
        setTracking({
          status: 'error',
          text: 'Not enough price history to measure tracking error reliably.',
        });
        return;
      }
      setTracking({
        status: 'done',
        text: `Tracking error ≈ ${result.annualizedPercent.toFixed(2)}%/yr vs ${recipe.directIndex.etf} (${result.observations} trading days${benchmarkSource ? `, ${benchmarkSource}` : ''}${sampleSymbols.length > 0 ? `; sample prices for ${sampleSymbols.join(', ')}` : ''}). Fixed-weight estimate, before fees and taxes.`,
      });
    } catch (err) {
      setTracking({
        status: 'error',
        text: err instanceof Error ? err.message : 'Tracking error measurement failed.',
      });
    }
  };
  const handleAddTicker = (ticker: string) => {
    const w = Number(newWeight);
    if (!Number.isFinite(w) || w <= 0 || w > 100) { setAddTickerError('Starting weight must be between 0 and 100.'); return; }
    snapshotUndo('Add ' + ticker);
    addHoldingToActiveRecipe(ticker, w);
    setAddTickerError('');
    setSavedAt(Date.now());
  };

  const handleCreateNew = (e: React.FormEvent) => {
    e.preventDefault();
    if (newRecipeName.trim()) {
      createNewRecipe(newRecipeName.trim(), createMode === 'templates' ? templateHoldings : [], [], createMode === 'templates' ? templateId : undefined);
      setNewRecipeName('');
      setStudioMode('view');
    }
  };
  const closeCreatePanel = () => { setStudioMode('view'); setCreateMode('templates'); };

  // Recipe sharing: export the selected recipe as a portable JSON file, or
  // import a shared recipe file as a new recipe. Same download / file-pick
  // mechanism as backup export / restore (Electron save/open dialog when
  // available, browser download / hidden file input otherwise). Importing
  // only adds a recipe — it never trades or changes holdings.
  const handleExportRecipe = async () => {
    if (!recipe) return;
    setShareBusy(true);
    setShareMessage(null);
    try {
      const json = serializeRecipeShare(recipe);
      const fileName = recipeShareFileName(recipe);
      const fileApi = getElectronTextFileApi();
      if (fileApi) {
        const result = await fileApi.saveTextFile({
          defaultPath: fileName,
          filters: [{ name: 'Uptier BYOE recipe', extensions: ['json'] }],
          contents: json,
          maxBytes: MAX_RECIPE_SHARE_BYTES,
        });
        setShareMessage(result.saved
          ? { kind: 'success', text: `Recipe saved to ${result.filePath}. Share the file however you like — it contains only this recipe.` }
          : { kind: 'success', text: 'Recipe export cancelled — nothing was written.' });
      } else {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
        setShareMessage({ kind: 'success', text: `Recipe downloaded as ${fileName}. Share the file however you like — it contains only this recipe.` });
      }
    } catch (error) {
      setShareMessage({ kind: 'error', text: `Recipe export failed: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setShareBusy(false);
    }
  };

  const importRecipeText = async (text: string) => {
    setShareBusy(true);
    setShareMessage(null);
    try {
      // importRecipe lives on the recipes slice, not on the ByoeStoreState
      // contract (see recipesSlice.ts); getState() + a slice-typed cast
      // reaches it without touching that contract.
      const importRecipe = (useByoeStore.getState() as unknown as RecipesSlice).importRecipe;
      const result = importRecipe(text);
      setSelectedRecipeId(result.id);
      setStudioMode('view');
      setShareMessage({
        kind: 'success',
        text: `Imported “${result.name}” as a new recipe.${result.weightsNormalized ? ' Its weights were scaled slightly to sum to 100%.' : ''} Review it before using it — importing never trades.`,
      });
    } catch (error) {
      setShareMessage({ kind: 'error', text: `Could not import that recipe: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setShareBusy(false);
    }
  };

  const handleImportRecipeClick = async () => {
    const fileApi = getElectronTextFileApi();
    if (fileApi) {
      const result = await fileApi.openTextFile({
        filters: [{ name: 'Uptier BYOE recipe', extensions: ['json'] }],
        maxBytes: MAX_RECIPE_SHARE_BYTES,
      });
      if (result.canceled || result.contents === undefined) return;
      await importRecipeText(result.contents);
    } else {
      importFileInputRef.current?.click();
    }
  };

  const handleImportFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await importRecipeText(await file.text());
  };
  const studioSubNav = (<div className="flex space-x-2" role="tablist" aria-label="Recipe Studio sections"><button type="button" role="tab" aria-selected={studioTab === 'recipes'} onClick={() => setActiveTab('recipes')} className={studioTab === 'recipes' ? 'flex-1 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950' : 'flex-1 rounded-xl border border-surface-border bg-surface-card px-3 py-2 text-xs font-medium text-text-secondary'}>Recipes</button><button type="button" role="tab" aria-selected={studioTab === 'backtest'} onClick={() => setActiveTab('backtest')} className={studioTab === 'backtest' ? 'flex-1 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950' : 'flex-1 rounded-xl border border-surface-border bg-surface-card px-3 py-2 text-xs font-medium text-text-secondary'}>Backtest</button></div>);
  if (studioTab === 'backtest') return (<div className="space-y-6">{studioSubNav}<BacktestView /></div>);

  return (
    <div className="space-y-6">
      {studioSubNav}
      {/* Recipe picker: the recipe this tab shows. Add makes a new one; Remove deletes the selected one. */}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="recipe-studio-picker" className="text-xs font-semibold text-text-secondary">Recipe</label>
        <select id="recipe-studio-picker" aria-label="Recipe" value={selectedRecipeId} onChange={(e) => { setSelectedRecipeId(e.target.value); setActiveRecipe(e.target.value); setStudioMode('view'); }} className="rounded-lg border border-surface-border bg-surface-input px-2 py-1.5 text-xs font-medium text-text-primary">
          {recipes.map((r) => (<option key={r.id} value={r.id}>{r.name}</option>))}
        </select>
        <button type="button" onClick={() => { setNewRecipeName(''); setCreateMode('templates'); setStudioMode('create'); }} className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-card hover:bg-surface-hover text-text-secondary border border-surface-border transition">+ New Recipe</button>
        <button type="button" aria-label={recipe ? 'Remove ' + recipe.name : 'Remove recipe'} disabled={!recipe} onClick={() => { if (recipe) setConfirmingRemoveRecipeId(recipe.id); }} className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-card hover:bg-surface-hover text-text-secondary border border-surface-border transition">Remove</button>
        <button type="button" aria-label={recipe ? 'Export ' + recipe.name + ' as a file' : 'Export recipe as a file'} disabled={!recipe || shareBusy} onClick={() => { void handleExportRecipe(); }} className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-card hover:bg-surface-hover text-text-secondary border border-surface-border transition disabled:opacity-50"><span className="inline-flex items-center gap-1"><Download className="w-3.5 h-3.5" />Export</span></button>
        <button type="button" aria-label="Import a shared recipe file" disabled={shareBusy} onClick={() => { void handleImportRecipeClick(); }} className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-card hover:bg-surface-hover text-text-secondary border border-surface-border transition disabled:opacity-50"><span className="inline-flex items-center gap-1"><Upload className="w-3.5 h-3.5" />Import</span></button>
      </div>
      <input
        ref={importFileInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        aria-label="Import a shared recipe file"
        onChange={(event) => { void handleImportFileSelected(event); }}
      />
      {shareMessage && (
        <p role={shareMessage.kind === 'error' ? 'alert' : 'status'} className={shareMessage.kind === 'error' ? 'rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-800/40 dark:bg-rose-950/60 dark:text-rose-400' : 'rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-800/40 dark:bg-emerald-950/60 dark:text-emerald-400'}>
          {shareMessage.text}
        </p>
      )}
      {studioMode === 'view' && recipe ? (
      <>
      {/* Top Controls Banner */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-3">
            <h2 className="text-lg font-bold text-text-primary">{recipe.name}</h2>{recipe.templateId ? (<p className="mt-1 text-xs text-text-muted">Started from template: {getRecipeTemplate(recipe.templateId)?.name ?? recipe.templateId}</p>) : null}
            {recipe.importedAt ? (<p className="mt-1 text-xs text-text-muted">Imported recipe — shared as a file on {new Date(recipe.importedAt).toLocaleDateString()}</p>) : null}
            <div className="mt-1 flex flex-wrap items-center gap-3 text-xs">
              {savedAt ? <span role="status" className="text-emerald-700 dark:text-emerald-400">Saved {new Date(savedAt).toLocaleTimeString()}</span> : null}
              {undoSnapshot && <button type="button" onClick={handleUndo} className="rounded border border-surface-border px-2 py-1 text-text-secondary hover:bg-surface-hover">Undo {undoSnapshot.label}</button>}
            </div>
            <p className="mt-1 text-xs text-text-muted">Broker assignment: {getSleevePlans().map((p) => `${p.sleeve.name}: ${p.brokerName}`).join(' · ') || 'No sleeves yet — assign a broker to a sleeve in Smart Rebalance.'}</p>
            
          </div>
          <p className="text-xs text-text-muted mt-1">
            Configure target percentage allocations, cash buffer reserve, and employer RSU exclusions.
          </p>
        </div>

        {/* Quick Equalize & Normalize Action Buttons (P0) */}
        <div className="flex items-center space-x-2">
          <button
            onClick={() => { snapshotUndo('Equal-weight'); equalizeActiveRecipe(); setSavedAt(Date.now()); }}
            title="Distribute 100% equally among active holdings"
            className="flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-surface-card hover:bg-surface-hover text-text-secondary text-xs font-semibold border border-surface-border transition shadow-sm"
          >
            <Scale className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Equal-Weight (100%/N)</span>
          </button>

          <button
            onClick={() => { snapshotUndo('Normalize to 100%'); normalizeActiveRecipe(); setSavedAt(Date.now()); }}
            title="Proportionally scale active weights to sum strictly to 100.00%"
            className="flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs font-bold transition shadow-sm"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Auto-Normalize to 100%</span>
          </button>
        </div>
      </div>

      {/* Guardrail Configurations: Drift Band & Cash Buffer */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Drift Threshold Band */}
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-text-secondary">Drift Threshold Band</span>
            <span className="flex items-center gap-1">
              <input type="number" min={0.5} max={10} step={0.5} value={recipe.driftBand.thresholdPercent} aria-label="Drift threshold band in percent" onFocus={() => { if (!undoSnapshot) snapshotUndo('Change drift threshold'); }} onChange={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { updateDriftThreshold(Math.min(10, Math.max(0.5, v))); setSavedAt(Date.now()); } }} className="w-16 rounded border border-surface-border bg-surface-input px-1 py-0.5 text-right font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400" />
              <span className="text-xs font-mono font-bold text-emerald-700 dark:text-emerald-400">%</span>
            </span>
          </div>
          <input
            type="range"
            min="0.5"
            max="10.0"
            step="0.5"
            value={recipe.driftBand.thresholdPercent}
            onChange={(e) => updateDriftThreshold(parseFloat(e.target.value))}
            className="w-full accent-emerald-500 cursor-pointer"
          />
          <div className="mt-1 flex gap-1">{[1, 2, 5, 10].map((p) => (<button key={p} type="button" aria-pressed={recipe.driftBand.thresholdPercent === p} onClick={() => { if (!undoSnapshot) snapshotUndo('Change drift threshold'); updateDriftThreshold(p); setSavedAt(Date.now()); }} className="rounded-full border border-surface-border px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover">{p}%</button>))}</div>
          <p className="text-[11px] text-text-muted mt-1.5">
            Trades are triggered only when asset weights deviate beyond this dead-band threshold.
          </p>
        </div>

        {/* Cash Buffer Reserve */}
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-text-secondary">Cash Buffer Reserve</span>
            <span className="flex items-center gap-1">
              <input type="number" min={0} max={10} step={0.5} value={recipe.cashBuffer.reservePercent} aria-label="Cash buffer reserve in percent" onFocus={() => { if (!undoSnapshot) snapshotUndo('Change cash buffer'); }} onChange={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { updateCashBuffer(Math.min(10, Math.max(0, v))); setSavedAt(Date.now()); } }} className="w-16 rounded border border-surface-border bg-surface-input px-1 py-0.5 text-right font-mono text-xs font-bold text-blue-700 dark:text-blue-400" />
              <span className="text-xs font-mono font-bold text-blue-700 dark:text-blue-400">%</span>
            </span>
          </div>
          <input
            type="range"
            min="0.0"
            max="10.0"
            step="0.5"
            value={recipe.cashBuffer.reservePercent}
            onChange={(e) => updateCashBuffer(parseFloat(e.target.value))}
            className="w-full accent-blue-500 cursor-pointer"
          />
          <div className="mt-1 flex gap-1">{[0, 2, 5, 10].map((p) => (<button key={p} type="button" aria-pressed={recipe.cashBuffer.reservePercent === p} onClick={() => { if (!undoSnapshot) snapshotUndo('Change cash buffer'); updateCashBuffer(p); setSavedAt(Date.now()); }} className="rounded-full border border-surface-border px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover">{p}%</button>))}</div>
          <p className="text-[11px] text-text-muted mt-1.5">
            Safeguards cash from being 100% consumed, preventing overdraft and leaving liquidity for fees.
          </p>
        </div>
      </div>

      {/* Direct-index panel: refresh, re-trim, tracking error */}
      {recipe.directIndex && recipe.mirror ? (
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-text-secondary">
              Direct index: {recipe.directIndex.etf}
              {recipe.mirror.sources[0]?.asOfDate
                ? ` · holdings as of ${recipe.mirror.sources[0].asOfDate}`
                : ''}
              {recipe.directIndex.lastRefreshedAt
                ? ` · refreshed ${new Date(recipe.directIndex.lastRefreshedAt).toLocaleDateString()}`
                : recipe.mirror.mirroredAt
                  ? ` · created ${new Date(recipe.mirror.mirroredAt).toLocaleDateString()}`
                  : ''}
              {recipe.directIndex.completionSymbol
                ? ` · tail held as ${recipe.directIndex.completionSymbol}`
                : ' · no completion holding'}
            </span>
            <span className="flex items-center gap-1" role="group" aria-label="Direct index top-N holdings">
              <span className="text-[11px] text-text-muted mr-1">Hold</span>
              {[25, 50, 75, 100, 0].map((n) => {
                const current = recipe.mirror?.topNHoldings ?? 0;
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={current === n}
                    onClick={() => {
                      if (current === n || !recipe.mirror) return;
                      snapshotUndo('Change direct index top-N');
                      applyDirectIndexBuild(
                        recipe.mirror.sources[0]?.holdings ?? [],
                        recipe.mirror.sources[0]?.asOfDate ?? null,
                        n > 0 ? n : undefined,
                        false,
                      );
                    }}
                    className={current === n
                      ? 'rounded-full border border-purple-500/50 bg-purple-500/20 px-2 py-0.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300'
                      : 'rounded-full border border-surface-border px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover'}
                  >
                    {n === 0 ? 'All' : `Top ${n}`}
                  </button>
                );
              })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={directRefresh.status === 'fetching'}
              onClick={() => void handleDirectRefreshFetch()}
              className="rounded-lg border border-surface-border px-2.5 py-1.5 text-xs text-text-secondary hover:bg-surface-hover disabled:opacity-50"
            >
              {directRefresh.status === 'fetching' ? 'Fetching holdings…' : 'Refresh holdings'}
            </button>
            <button
              type="button"
              disabled={tracking.status === 'measuring'}
              onClick={() => void handleMeasureTracking()}
              className="rounded-lg border border-surface-border px-2.5 py-1.5 text-xs text-text-secondary hover:bg-surface-hover disabled:opacity-50"
            >
              {tracking.status === 'measuring' ? 'Measuring…' : 'Measure tracking error'}
            </button>
          </div>
          {directRefresh.status === 'error' ? (
            <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
              {directRefresh.error}
            </p>
          ) : null}
          {directRefresh.status === 'ready' && directRefresh.diff ? (
            <div className="rounded-xl border border-surface-border bg-surface-input p-3 space-y-2">
              <p className="text-xs text-text-secondary">
                New holdings
                {directRefresh.asOfDate ? ` as of ${directRefresh.asOfDate}` : ''}:{' '}
                {directRefresh.diff.added.length} added
                {directRefresh.diff.added.length > 0
                  ? ` (${directRefresh.diff.added.slice(0, 8).join(', ')}${directRefresh.diff.added.length > 8 ? ', …' : ''})`
                  : ''}
                , {directRefresh.diff.dropped.length} dropped
                {directRefresh.diff.dropped.length > 0
                  ? ` (${directRefresh.diff.dropped.slice(0, 8).join(', ')}${directRefresh.diff.dropped.length > 8 ? ', …' : ''})`
                  : ''}
                , {directRefresh.diff.changed.length} weight changes ≥ 0.1pp.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!directRefresh.holdings) return;
                    snapshotUndo('Refresh direct index holdings');
                    applyDirectIndexBuild(
                      directRefresh.holdings,
                      directRefresh.asOfDate ?? null,
                      recipe.mirror?.topNHoldings,
                      true,
                    );
                    setDirectRefresh({ status: 'idle' });
                  }}
                  className="rounded-lg bg-emerald-500 hover:bg-emerald-600 px-3 py-1.5 text-xs font-bold text-slate-950"
                >
                  Apply refresh
                </button>
                <button
                  type="button"
                  onClick={() => setDirectRefresh({ status: 'idle' })}
                  className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-text-secondary hover:bg-surface-hover"
                >
                  Cancel
                </button>
              </div>
              <p className="text-[11px] text-text-muted">
                Applying rebuilds target weights from the new snapshot. Nothing trades until you
                approve orders in Smart Rebalance.
              </p>
            </div>
          ) : null}
          {tracking.text ? (
            <p
              role={tracking.status === 'error' ? 'alert' : 'status'}
              className={tracking.status === 'error'
                ? 'text-xs font-medium text-red-700 dark:text-red-400'
                : 'text-xs text-text-secondary'}
            >
              {tracking.text}
            </p>
          ) : null}
          <p className="text-[11px] text-text-muted">
            Changing the trim or refreshing rebuilds the holdings below from the stored snapshot,
            respecting your current Do Not Touch exclusions. Manual weight edits will be replaced.
            Tax-loss harvesting scans these positions individually.
          </p>
        </div>
      ) : null}

      {/* ETF Mirror provenance + top-N re-trim (mirrored recipes only) */}
      {recipe.mirror && !recipe.directIndex ? (
        <div className="p-4 rounded-2xl bg-surface-card border border-surface-border">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-text-secondary">
              ETF Mirror source: {recipe.mirror.sources.map((s) => `${s.etfSymbol} ${s.blendWeight}%${s.asOfDate ? ` (holdings as of ${s.asOfDate})` : ''}`).join(' + ')}{recipe.mirror.mirroredAt ? ` · mirrored ${new Date(recipe.mirror.mirroredAt).toLocaleDateString()}` : ''}
            </span>
            <span className="flex items-center gap-1" role="group" aria-label="Mirror top-N holdings">
              <span className="text-[11px] text-text-muted mr-1">Trim to</span>
              {[10, 20, 30, 50, 0].map((n) => {
                const current = recipe.mirror?.topNHoldings ?? 0;
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={current === n}
                    onClick={() => {
                      if (current === n) return;
                      const retrimmed = retrimMirrorRecipe(recipe, n > 0 ? n : undefined);
                      if (!retrimmed) return;
                      snapshotUndo('Change mirror top-N');
                      useByoeStore.getState().updateActiveRecipe((r) => ({
                        ...r,
                        targetWeights: retrimmed.targetWeights,
                        mirror: retrimmed.mirror,
                        updatedAt: new Date().toISOString(),
                      }));
                      setSavedAt(Date.now());
                    }}
                    className={current === n
                      ? 'rounded-full border border-purple-500/50 bg-purple-500/20 px-2 py-0.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300'
                      : 'rounded-full border border-surface-border px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover'}
                  >
                    {n === 0 ? 'All' : `Top ${n}`}
                  </button>
                );
              })}
            </span>
          </div>
          <p className="text-[11px] text-text-muted mt-1.5">
            Changing the trim rebuilds the holdings below from the stored mirror sources (no refetch), respecting your current Do Not Touch exclusions. Manual weight edits will be replaced.
          </p>
        </div>
      ) : null}

      {/* Holdings Basket Editor */}
      <div className="rounded-2xl bg-surface-card border border-surface-border overflow-hidden">
        <div className="px-6 py-4 border-b border-surface-border flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <h3 className="text-sm font-semibold text-text-primary">Recipe Holdings</h3>
            <div className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full text-xs font-mono font-bold ${
              isExact100 ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800/40' : 'bg-rose-100 text-rose-800 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-400 dark:border-rose-800/40'
            }`}>
              {isExact100 ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
              <span>Total: {totalActiveWeight.toFixed(2)}%</span>
            </div>
          </div>

      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-48 flex-1">
          <TickerSearch label="Add ticker" placeholder="e.g. QQQ, GOOGL" existing={recipe.targetWeights.map((w) => w.symbol)} onAdd={handleAddTicker} buttonLabel="Add" />
        </div>
        <div>
          <label htmlFor="new-holding-weight" className="block text-sm font-medium text-text-secondary">Starting weight %</label>
          <input id="new-holding-weight" type="number" min={0} max={100} step={1} value={newWeight} aria-invalid={!!addTickerError} aria-describedby={addTickerError ? "new-holding-weight-err" : undefined} onChange={(e) => setNewWeight(Number(e.target.value))} className="mt-1 w-24 rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary" />
        </div>
      </div>
      {addTickerError && <p id="new-holding-weight-err" role="alert" className="mt-1 text-xs font-medium text-red-700 dark:text-red-400">{addTickerError}</p>}
      <p className="mt-1 text-xs text-text-muted">New holdings start at the weight shown above. Change it before adding.</p>
        </div>

        <div className="divide-y divide-surface-border/50">
          {recipe.targetWeights.map((holding) => {
            const isExcluded = holding.isExcluded || (recipe.excludedHoldings || []).includes(holding.symbol);

            return (
              <div
                key={holding.symbol}
                className={`px-6 py-3.5 flex items-center justify-between transition ${
                  isExcluded ? 'bg-slate-500/10 opacity-75' : 'hover:bg-surface-hover/20'
                }`}
              >
                <div className="flex items-center space-x-4 w-44">
                  <div className="font-mono font-bold text-sm text-text-primary">
                    {holding.symbol}
                  </div>
                  {isExcluded && (
                    <span className="text-[10px] px-2 py-0.5 rounded bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/80 dark:text-amber-400 dark:border-amber-800/60 font-medium">
                      Do Not Touch
                    </span>
                  )}
                </div>

                {/* Weight slider & number input */}
                <div className="flex-1 max-w-md mx-6 flex items-center space-x-4">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    disabled={isExcluded}
                    onFocus={() => { if (!undoSnapshot) snapshotUndo('Change weight'); }}
                    value={holding.weight}
                    onChange={(e) => {
                      const newWeight = parseFloat(e.target.value);
                      useByoeStore.getState().updateActiveRecipe((r) => ({
                        ...r,
                        targetWeights: r.targetWeights.map((w) =>
                          w.symbol === holding.symbol ? { ...w, weight: newWeight } : w
                        ),
                      }));
                    }}
                    className="w-full accent-emerald-500 cursor-pointer disabled:opacity-30"
                  />
                  <span className="flex items-center gap-1">
                    <input type="number" min={0} max={100} step={1} value={holding.weight} aria-label={`Weight for ${holding.symbol} in percent`} onFocus={() => { if (!undoSnapshot) snapshotUndo('Change weight'); }} onChange={(e) => { const v = Number(e.target.value); if (!Number.isFinite(v)) return; const clamped = Math.min(100, Math.max(0, v)); useByoeStore.getState().updateActiveRecipe((r) => ({ ...r, targetWeights: r.targetWeights.map((w) => (w.symbol === holding.symbol ? { ...w, weight: clamped } : w)) })); setSavedAt(Date.now()); }} className="w-16 rounded border border-surface-border bg-surface-input px-1 py-1 text-right font-mono text-xs font-bold text-text-secondary" />
                    <span className="text-xs text-text-muted">%</span>
                  </span>
                </div>

                {/* Action buttons: Exclude / Delete */}
                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => toggleHoldingExclusion(holding.symbol)}
                    title={isExcluded ? 'Include in rebalancing' : 'Flag as Excluded / Employer RSU (Do Not Touch)'}
                    className={`p-1.5 rounded-lg border text-xs transition flex items-center space-x-1 ${
                      isExcluded
                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/30'
                        : 'bg-surface-card text-text-muted border-surface-border hover:text-text-primary hover:bg-surface-hover'
                    }`}
                  >
                    {isExcluded ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    <span className="text-[11px] font-medium">{isExcluded ? 'RSU Protected' : 'Protect'}</span>
                  </button>

                  <button
                    onClick={() => setDeleteSymbol(holding.symbol)}
                    title="Remove from recipe"
                    className="p-1.5 rounded-lg bg-surface-card hover:bg-rose-950/40 text-text-muted hover:text-rose-400 border border-surface-border hover:border-rose-800/50 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      </>) : (
                <div className={`bg-surface-card border border-surface-border p-6 rounded-2xl ${createMode === 'etfs' || createMode === 'direct-index' ? 'max-w-5xl max-h-[90vh] overflow-y-auto' : 'max-w-2xl'} w-full space-y-4`}>
      
            <h3 className="text-sm font-bold text-text-primary">Create New Personal ETF</h3>
            <div className="flex space-x-2">
            <button type="button" onClick={() => setCreateMode('stocks')} className={createMode === 'stocks' ? 'flex-1 px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 text-xs font-bold' : 'flex-1 px-3 py-2 rounded-xl bg-surface-card text-text-secondary text-xs font-bold'}>Choose stocks</button>
                                                                                                                                                                                                                                                                                           <button type="button" onClick={() => setCreateMode('etfs')} className={createMode === 'etfs' ? 'flex-1 px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 text-xs font-bold' : 'flex-1 px-3 py-2 rounded-xl bg-surface-card text-text-secondary text-xs font-bold'}>Copy / mirror ETFs</button><button type="button" onClick={() => setCreateMode('templates')} className={createMode === 'templates' ? 'flex-1 px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 text-xs font-bold' : 'flex-1 px-3 py-2 rounded-xl bg-surface-card text-text-secondary text-xs font-bold'}>Start from a template</button><button type="button" onClick={() => setCreateMode('direct-index')} className={createMode === 'direct-index' ? 'flex-1 px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 text-xs font-bold' : 'flex-1 px-3 py-2 rounded-xl bg-surface-card text-text-secondary text-xs font-bold'}>Direct index</button>
          </div>
            {createMode === 'stocks' || createMode === 'templates' ? (    
            <form onSubmit={handleCreateNew} className="space-y-4">
              <div>
                <label className="text-xs text-text-muted block mb-1">Recipe Name</label>
                <input
                  type="text"
                  placeholder="e.g. Clean Energy Barbell"
                  value={newRecipeName}
                  onChange={(e) => setNewRecipeName(e.target.value)}
                  className="w-full bg-surface-input border border-surface-border text-text-primary text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-emerald-500"
                  autoFocus
                />
          {createMode === 'templates' ? (<TemplatePicker selectedId={templateId} onSelect={(template) => { setTemplateId(template.id); setTemplateHoldings(templateToAssetWeights(template)); }} />) : (<p className="mb-2 text-xs text-text-muted">Starts empty - add your own stocks after creating, or switch to 'Start from a template' for a curated starting basket.</p>)}
             
                                                                </div><div className="flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setStudioMode('view')}
                  className="px-3 py-1.5 rounded-xl text-xs text-text-muted hover:text-text-primary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold text-xs"
                >
                  Create
                </button>
              </div>
            </form>
      ) : createMode === 'direct-index' ? (
            <DirectIndexView onDone={closeCreatePanel} />
      ) : (
            <EtfMirrorView onDone={closeCreatePanel} />
      )}
          </div>
    )}
    <ConfirmDialog
      open={deleteSymbol != null}
      title="Remove holding?"
      confirmLabel="Remove"
      danger
      onConfirm={() => {
        if (deleteSymbol) {
          snapshotUndo('Remove ' + deleteSymbol);
          removeHoldingFromActiveRecipe(deleteSymbol);
          setSavedAt(Date.now());
        }
        setDeleteSymbol(null);
      }}
      onCancel={() => setDeleteSymbol(null)}
    >
      <p>{deleteSymbol ? 'Remove ' + deleteSymbol + ' from ' + recipe.name + '? You can undo it right after.' : 'Remove this holding?'}</p>
    </ConfirmDialog>
    <ConfirmDialog
      open={confirmingRemoveRecipeId != null}
      title="Remove recipe?"
      confirmLabel="Remove recipe"
      danger
      onConfirm={() => {
        if (confirmingRemoveRecipeId) {
          const removedId = confirmingRemoveRecipeId;
          const remaining = recipes.filter((r) => r.id !== removedId);
          deleteRecipe(removedId);
          if (removedId === selectedRecipeId) {
            setSelectedRecipeId(remaining[0]?.id ?? '');
            setStudioMode(remaining.length > 0 ? 'view' : 'create');
          }
        }
        setConfirmingRemoveRecipeId(null);
      }}
      onCancel={() => setConfirmingRemoveRecipeId(null)}
    >
      <p>{'Remove ' + (recipes.find((r) => r.id === confirmingRemoveRecipeId)?.name ?? 'this recipe') + '? This cannot be undone.'}</p>
    </ConfirmDialog>
  </div>
  );
};
