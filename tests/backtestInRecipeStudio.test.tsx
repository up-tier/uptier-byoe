import { beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BacktestView } from '../src/ui/views/BacktestView.js';
import { RecipeBuilderView } from '../src/ui/views/RecipeBuilderView.js';
import { Sidebar } from '../src/ui/components/layout/Sidebar.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';

// RecipeBuilderView reads the active recipe on render, so the store needs
// an active recipe (as in the real app, where a recipe is always active).
const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40.0 },
    { symbol: 'MSFT', weight: 30.0 },
    { symbol: 'SCHD', weight: 30.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

beforeEach(() => {
  useByoeStore.setState({ recipes: [sampleRecipe], activeRecipeId: 'rec-1', activeTab: 'recipes' });
});

describe('Backtest inside Recipe Studio', () => {
  it('offers Backtest as a tab of Recipe Studio', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('Recipes');
    expect(html).toContain('Backtest');
    expect(html).toContain('Recipe Holdings');
  });

  it('renders the backtest view for the active recipe in Backtest mode', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView initialStudioTab="backtest" />);
    expect(html).toContain('Run a recipe against real historical prices');
    expect(html).toContain('Tech &amp; Dividend Barbell'); // the picker lists the store's active recipe, which here is the default seeded recipe
    expect(html).toContain('Run backtest');
    expect(html).toContain('SPY');
    expect(html).toContain('QQQ');
    expect(html).toContain('No backtest yet');
    expect(html).toContain('Past performance');
  });

  it('does not show the backtest view in Recipes mode', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('Recipe Holdings');
    expect(html).not.toContain('Run a recipe against real historical prices');
    expect(html).not.toContain('No backtest yet');
  });

  it('has no standalone Backtest entry in the sidebar', () => {
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toContain('Recipe Studio');
    expect(html).not.toContain('Backtest');
  });

  it('keeps the backtest view itself unchanged', () => {
    const html = renderToStaticMarkup(<BacktestView />);
    expect(html).toContain('Run a recipe against real historical prices');
    expect(html).toContain('Run backtest');
  });
});
