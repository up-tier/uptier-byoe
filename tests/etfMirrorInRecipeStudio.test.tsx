import { beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EtfMirrorView } from '../src/ui/views/EtfMirrorView.js';
import { RecipeBuilderView } from '../src/ui/views/RecipeBuilderView.js';
import { Sidebar } from '../src/ui/components/layout/Sidebar.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';

// RecipeBuilderView reads the active recipe's target weights on render,
// so the store needs a recipe to be active (as in the real app).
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

describe('ETF Mirror & Blend inside Recipe Studio', () => {
  it('offers Copy / mirror ETFs as a starting point in create mode', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView initialCreateMode="etfs" />);
    expect(html).toContain('Choose stocks');
    expect(html).toContain('Start from a template');
    expect(html).toContain('Copy / mirror ETFs');
    expect(html).toContain('ETF Mirror &amp; Multi-Blend Studio');
  });

  it('renders the mirror flow (presets, look-up, trim and save) from the mode', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView initialCreateMode="etfs" />);
    expect(html).toContain('QQQ');
    expect(html).toContain('SCHD');
    expect(html).toContain('SPY');
    // The ETF look-up lives inside the Custom CSV drawer (closed by default).
    expect(html).toContain('Custom CSV');
    expect(html).toContain('Trim to Top-N Holdings');
    expect(html).toContain('Save as Recipe');
  });

  it('does not show the mirror flow before create mode opens', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('New Recipe');
    expect(html).not.toContain('ETF Mirror &amp; Multi-Blend Studio');
  });

  it('has no standalone ETF Mirror entry in the sidebar', () => {
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toContain('Recipe Studio');
    expect(html).not.toContain('ETF Mirror');
  });

  it('keeps the mirror flow available as the Recipe Studio mode component', () => {
    const html = renderToStaticMarkup(<EtfMirrorView />);
    expect(html).toContain('ETF Mirror &amp; Multi-Blend Studio');
    expect(html).toContain('Save as Recipe');
  });
});
