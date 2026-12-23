import { beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecipeBuilderView } from '../src/ui/views/RecipeBuilderView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { Recipe } from '../src/core/types/recipe.js';

// RecipeBuilderView reads the active recipe on render, so the store needs
// recipes to be active (as in the real app, where a recipe is always active).
const barbellRecipe: Recipe = {
  id: 'default-tech-dividend',
  name: 'Tech & Dividend Barbell',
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

const growthRecipe: Recipe = {
  id: 'rec-2',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 50.0 },
    { symbol: 'MSFT', weight: 50.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

beforeEach(() => {
  // The active recipe is deliberately not the Barbell: the Recipes tab
  // defaults its picker to the Barbell when it is available.
  useByoeStore.setState({ recipes: [barbellRecipe, growthRecipe], activeRecipeId: 'rec-2', activeTab: 'recipes' });
});

// Rendered output uses the store's initial (seeded) state: zustand v5
// serves its initial state to renderToStaticMarkup, so these render tests
// only ever see the seeded Tech & Dividend Barbell recipe. The
// Barbell-absent picker fallback cannot be rendered here; the store-level
// fallback is covered by the deleteRecipe tests below.
describe('Recipes tab picker', () => {
  it('labels the tab Recipes, not Create', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('>Recipes<');
    expect(html).not.toContain('>Create<');
  });

  it('defaults the dropdown to Tech & Dividend Barbell when it is available', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('Tech &amp; Dividend Barbell');
    expect(html).toMatch(/<option[^>]*value="default-tech-dividend"[^>]*selected/);
  });


  it('offers Add and Remove beside the dropdown for the selected recipe', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('New Recipe');
    expect(html).toContain('Remove');
    expect(html).toContain('Remove Tech &amp; Dividend Barbell');
  });

  it('does not show the remove confirmation before Remove is clicked', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).not.toContain('Remove recipe?');
  });

  it('shows the selected recipe details in view mode, not the create form', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('Tech &amp; Dividend Barbell');
    expect(html).toContain('Recipe Holdings');
    expect(html).not.toContain('Create New Personal ETF');
    expect(html).not.toContain('Recipe Name');
  });

  it('shows the create form instead of the recipe details in create mode', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView initialCreateMode="templates" />);
    expect(html).toContain('Create New Personal ETF');
    expect(html).toContain('Recipe Name');
    expect(html).not.toContain('Recipe Holdings');
  });
});

describe('deleteRecipe', () => {
  it('removes the recipe and falls back to another recipe when the active one is removed', () => {
    useByoeStore.setState({ recipes: [barbellRecipe, growthRecipe], activeRecipeId: 'default-tech-dividend' });
    useByoeStore.getState().deleteRecipe('default-tech-dividend');
    const state = useByoeStore.getState();
    expect(state.recipes.map((r) => r.id)).toEqual(['rec-2']);
    expect(state.activeRecipeId).toBe('rec-2');
  });

  it('keeps the active recipe when a different recipe is removed', () => {
    useByoeStore.setState({ recipes: [barbellRecipe, growthRecipe], activeRecipeId: 'default-tech-dividend' });
    useByoeStore.getState().deleteRecipe('rec-2');
    const state = useByoeStore.getState();
    expect(state.recipes.map((r) => r.id)).toEqual(['default-tech-dividend']);
    expect(state.activeRecipeId).toBe('default-tech-dividend');
  });

  it('leaves no active recipe when the last recipe is removed', () => {
    useByoeStore.setState({ recipes: [barbellRecipe], activeRecipeId: 'default-tech-dividend' });
    useByoeStore.getState().deleteRecipe('default-tech-dividend');
    const state = useByoeStore.getState();
    expect(state.recipes).toEqual([]);
    expect(state.activeRecipeId).toBe('');
  });

  it('ignores unknown recipe ids', () => {
    useByoeStore.setState({ recipes: [barbellRecipe, growthRecipe], activeRecipeId: 'default-tech-dividend' });
    useByoeStore.getState().deleteRecipe('no-such-recipe');
    const state = useByoeStore.getState();
    expect(state.recipes.map((r) => r.id)).toEqual(['default-tech-dividend', 'rec-2']);
    expect(state.activeRecipeId).toBe('default-tech-dividend');
  });
});
