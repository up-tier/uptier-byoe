import { describe, expect, it } from 'vitest';
import {
  getRecipeTemplate,
  getRecipeTemplates,
  templateToAssetWeights,
  validateRecipeTemplate,
  validateRecipeTemplates,
} from '../src/core/recipe/templates.js';
import type { RecipeTemplate } from '../src/core/recipe/templates.js';
import { createRecipe, normalizeWeights, validateRecipe } from '../src/core/recipe/recipeBuilder.js';

describe('recipe templates', () => {
  it('loads eight curated templates with a description and holdings', () => {
    const templates = getRecipeTemplates();
    expect(templates).toHaveLength(8);
    for (const template of templates) {
      expect(template.id).toBeTruthy();
      expect(template.name).toBeTruthy();
      expect(template.description).toBeTruthy();
      expect(template.holdings.length).toBeGreaterThanOrEqual(7);
    }
    const ids = templates.map((template) => template.id);
    expect(ids).toContain('core-broad-market');
    expect(ids).toContain('dividend-growers');
    expect(ids).toContain('tech-leaders');
    expect(ids).toContain('value');
    expect(ids).toContain('healthcare');
    expect(ids).toContain('energy-industrials');
    expect(ids).toContain('esg-broad-market');
    expect(ids).toContain('small-cap-tilt');
  });

  it('weights of every template sum to 100%', () => {
    for (const template of getRecipeTemplates()) {
      const total = template.holdings.reduce((sum, holding) => sum + holding.weight, 0);
      expect(total).toBeCloseTo(100, 6);
    }
  });

  it('the shipped library passes validation', () => {
    expect(validateRecipeTemplates()).toEqual([]);
  });

  it('validation catches bad templates', () => {
    const badWeights: RecipeTemplate = {
      id: 'bad-weights',
      name: 'Bad Weights',
      description: 'Weights do not add up.',
      holdings: [
        { symbol: 'AAPL', weight: 50 },
        { symbol: 'MSFT', weight: 25 },
      ],
    };
    expect(validateRecipeTemplate(badWeights).join(' ')).toContain('not 100%');

    const duplicate: RecipeTemplate = {
      id: 'duplicate',
      name: 'Duplicate',
      description: 'Same symbol twice.',
      holdings: [
        { symbol: 'AAPL', weight: 50 },
        { symbol: 'AAPL', weight: 50 },
      ],
    };
    expect(validateRecipeTemplate(duplicate).join(' ')).toContain('more than once');

    const nonPositive: RecipeTemplate = {
      id: 'non-positive',
      name: 'Non-positive',
      description: 'A zero weight.',
      holdings: [
        { symbol: 'AAPL', weight: 100 },
        { symbol: 'MSFT', weight: 0 },
      ],
    };
    expect(validateRecipeTemplate(nonPositive).join(' ')).toContain('non-positive');

    const duplicateIds = validateRecipeTemplates([
      getRecipeTemplate('value')!,
      getRecipeTemplate('value')!,
    ]);
    expect(duplicateIds.join(' ')).toContain('Duplicate template id');
  });

  it('returns a template by id and its holdings as asset weights', () => {
    const tech = getRecipeTemplate('tech-leaders');
    expect(tech?.name).toBe('Tech Leaders');
    expect(tech?.holdings.map((holding) => holding.symbol)).toContain('NVDA');
    const weights = templateToAssetWeights(tech!);
    expect(weights).toHaveLength(tech!.holdings.length);
    expect(weights.find((holding) => holding.symbol === 'AAPL')?.weight).toBe(18);
    expect(getRecipeTemplate('does-not-exist')).toBeUndefined();
  });

  it('applying a template creates an ordinary recipe that can be edited', () => {
    const template = getRecipeTemplate('core-broad-market')!;
    const recipe = { ...createRecipe('My Core', templateToAssetWeights(template)),
      templateId: template.id,
    };
    expect(recipe.templateId).toBe('core-broad-market');
    expect(recipe.targetWeights).toHaveLength(template.holdings.length);
    expect(validateRecipe(recipe).valid).toBe(true); expect(validateRecipe(recipe).errors).toEqual([]);

    // Edit before saving: drop one holding, reweight another, then renormalize.
    const edited = recipe.targetWeights
      .filter((holding) => holding.symbol !== 'BRK.B')
      .map((holding) => (holding.symbol === 'VOO' ? { ...holding, weight: 31 } : holding));
    const normalized = normalizeWeights(edited);
    const total = normalized.reduce((sum, holding) => sum + holding.weight, 0);
    expect(total).toBeCloseTo(100, 6);
    expect(normalized.find((holding) => holding.symbol === 'BRK.B')).toBeUndefined();
    expect(normalized.find((holding) => holding.symbol === 'VOO')!.weight).toBeGreaterThan(25);
  });
});
