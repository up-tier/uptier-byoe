/** Recipes slice: the recipe list, the active recipe, and its editors. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { normalizeWeights, equalWeight, createRecipe } from '../../../core/recipe/recipeBuilder.js';
import { parseRecipeShare } from '../../../core/recipe/recipeSharing.js';
import { saveCurrentState } from '../storePersistence.js';
import { initialSaved } from '../initialState.js';
import type { ByoeStoreState } from '../types.js';

/** What importRecipe returns on success (it throws on an invalid file). */
interface ImportRecipeResult {
  /** Fresh id assigned to the imported recipe — never the id in the file. */
  id: string;
  name: string;
  /** True when the file's weights were scaled to sum to 100% on import. */
  weightsNormalized: boolean;
}

// `importRecipe` is not part of ByoeStoreState (../types.ts): the store
// contract file is owned by another workstream, so this slice carries the
// action as an extension. The composed store exposes it at runtime (see
// storeSliceSplit.test.ts, which pins the key list), and callers reach it
// through this slice's type, not through ByoeStoreState.
export type RecipesSlice = Pick<ByoeStoreState, 'recipes' | 'activeRecipeId' | 'getActiveRecipe' | 'setActiveRecipe' | 'updateActiveRecipe' | 'normalizeActiveRecipe' | 'equalizeActiveRecipe' | 'addHoldingToActiveRecipe' | 'removeHoldingFromActiveRecipe' | 'toggleHoldingExclusion' | 'updateCashBuffer' | 'updateDriftThreshold' | 'createNewRecipe' | 'deleteRecipe'> & {
  importRecipe: (text: string) => ImportRecipeResult;
};

export const createRecipesSlice: StateCreator<ByoeStoreState, [], [], RecipesSlice> = (set, get) => ({
  recipes: initialSaved.recipes,

  activeRecipeId: initialSaved.activeRecipeId || initialSaved.recipes[0]?.id || '',

  getActiveRecipe: () => {
    const { recipes, activeRecipeId } = get();
    return recipes.find((r) => r.id === activeRecipeId) || recipes[0];
  },

  setActiveRecipe: (id) => {
    set({ activeRecipeId: id });
    saveCurrentState(get());
  },

  updateActiveRecipe: (updater) => {
    const { recipes, activeRecipeId } = get();
    const updated = recipes.map((r) => (r.id === activeRecipeId ? updater(r) : r));
    set({ recipes: updated });
    saveCurrentState(get());
  },

  normalizeActiveRecipe: () => {
    get().updateActiveRecipe((recipe) => ({
      ...recipe,
      targetWeights: normalizeWeights(recipe.targetWeights),
      updatedAt: new Date().toISOString(),
    }));
  },

  equalizeActiveRecipe: () => {
    get().updateActiveRecipe((recipe) => {
      const symbols = recipe.targetWeights.map((w) => w.symbol);
      const equalized = equalWeight(symbols, recipe.excludedHoldings);
      return {
        ...recipe,
        targetWeights: equalized,
        updatedAt: new Date().toISOString(),
      };
    });
  },

  addHoldingToActiveRecipe: (symbol, weight = 10) => {
    const cleanSym = symbol.trim().toUpperCase();
    if (!cleanSym) return;

    get().updateActiveRecipe((recipe) => {
      if (recipe.targetWeights.some((w) => w.symbol === cleanSym)) return recipe;
      const updated = [
        ...recipe.targetWeights,
        { symbol: cleanSym, weight, isExcluded: false },
      ];
      return {
        ...recipe,
        targetWeights: normalizeWeights(updated),
        updatedAt: new Date().toISOString(),
      };
    });
  },

  removeHoldingFromActiveRecipe: (symbol) => {
    get().updateActiveRecipe((recipe) => {
      const filtered = recipe.targetWeights.filter((w) => w.symbol !== symbol.toUpperCase());
      return {
        ...recipe,
        targetWeights: normalizeWeights(filtered),
        updatedAt: new Date().toISOString(),
      };
    });
  },

  toggleHoldingExclusion: (symbol) => {
    const cleanSym = symbol.trim().toUpperCase();
    get().updateActiveRecipe((recipe) => {
      const isCurrentlyExcluded = (recipe.excludedHoldings || []).includes(cleanSym);
      const newExcluded = isCurrentlyExcluded
        ? (recipe.excludedHoldings || []).filter((s) => s !== cleanSym)
        : [...(recipe.excludedHoldings || []), cleanSym];

      const updatedWeights = recipe.targetWeights.map((w) =>
        w.symbol === cleanSym ? { ...w, isExcluded: !isCurrentlyExcluded } : w
      );

      return {
        ...recipe,
        excludedHoldings: newExcluded,
        targetWeights: normalizeWeights(updatedWeights),
        updatedAt: new Date().toISOString(),
      };
    });
  },

  updateCashBuffer: (reservePercent) => {
    get().updateActiveRecipe((recipe) => ({
      ...recipe,
      cashBuffer: {
        ...recipe.cashBuffer,
        reservePercent: Math.max(0, reservePercent),
      },
      updatedAt: new Date().toISOString(),
    }));
  },

  updateDriftThreshold: (thresholdPercent) => {
    get().updateActiveRecipe((recipe) => ({
      ...recipe,
      driftBand: {
        thresholdPercent: Math.max(0.1, thresholdPercent),
      },
      updatedAt: new Date().toISOString(),
    }));
  },

  createNewRecipe: (name, targetWeights, excluded = [], templateId, mirror, directIndex) => {
    const newRec = { ...createRecipe(name, targetWeights, { excludedHoldings: excluded }), ...(templateId ? { templateId } : {}), ...(mirror ? { mirror } : {}), ...(directIndex ? { directIndex } : {}) };
    set((state) => ({
      recipes: [newRec, ...state.recipes],
      activeRecipeId: newRec.id,
      activeTab: 'recipes',
    }));
    saveCurrentState(get());
    return newRec.id;
  },

  deleteRecipe: (id) => {
    const { recipes, activeRecipeId } = get();
    if (!recipes.some((r) => r.id === id)) return;
    const remaining = recipes.filter((r) => r.id !== id);
    set({
      recipes: remaining,
      activeRecipeId: activeRecipeId === id ? (remaining[0]?.id ?? '') : activeRecipeId,
    });
    saveCurrentState(get());
  },

  /**
   * Import a shared recipe file. The file is validated first (see
   * core/recipe/recipeSharing.ts); on success the recipe is added as a
   * NEW recipe with a fresh id — the id in the file is never reused, so
   * importing can never overwrite an existing recipe — and becomes the
   * active recipe. Importing only adds a recipe: it never trades and
   * never changes holdings. Throws an Error with a human-readable reason
   * for an invalid file, and changes nothing in that case.
   */
  importRecipe: (text) => {
    const { recipe, weightsNormalized } = parseRecipeShare(text);
    const now = new Date().toISOString();
    const imported = {
      ...recipe,
      id: `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      createdAt: now,
      updatedAt: now,
      importedAt: now,
    };
    set((state) => ({
      recipes: [imported, ...state.recipes],
      activeRecipeId: imported.id,
      activeTab: 'recipes',
    }));
    saveCurrentState(get());
    return { id: imported.id, name: imported.name, weightsNormalized };
  },
});
