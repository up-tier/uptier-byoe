import { describe, it, expect } from 'vitest';
import { normalizeWeights, equalWeight, validateRecipe, createRecipe } from '../src/core/recipe/recipeBuilder.js';
import { AssetWeight } from '../src/core/types/recipe.js';

describe('recipeBuilder', () => {
  it('normalizes uneven weights to exactly 100.00%', () => {
    const raw: AssetWeight[] = [
      { symbol: 'AAPL', weight: 30 },
      { symbol: 'MSFT', weight: 30 },
      { symbol: 'NVDA', weight: 30 },
    ];

    const normalized = normalizeWeights(raw);
    const sum = normalized.reduce((acc, curr) => acc + curr.weight, 0);

    expect(Math.round(sum * 100) / 100).toBe(100.00);
    // 3 equal items: 33.33, 33.33, 33.34
    expect(normalized.some((w) => w.weight === 33.34)).toBe(true);
    expect(normalized.some((w) => w.weight === 33.33)).toBe(true);
  });

  it('keeps excluded assets at 0.00% target weight', () => {
    const raw: AssetWeight[] = [
      { symbol: 'AAPL', weight: 50 },
      { symbol: 'GOOGL', weight: 50 },
      { symbol: 'AMZN', weight: 50, isExcluded: true }, // Employer RSU "Do Not Touch"
    ];

    const normalized = normalizeWeights(raw);
    const amzn = normalized.find((w) => w.symbol === 'AMZN');
    const aapl = normalized.find((w) => w.symbol === 'AAPL');
    const googl = normalized.find((w) => w.symbol === 'GOOGL');

    expect(amzn?.weight).toBe(0);
    expect(aapl?.weight).toBe(50.00);
    expect(googl?.weight).toBe(50.00);

    const sum = normalized.reduce((acc, curr) => acc + curr.weight, 0);
    expect(sum).toBe(100.00);
  });

  it('generates equal-weight distribution strictly summing to 100.00%', () => {
    const symbols = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'META', 'TSLA'];
    const weights = equalWeight(symbols);

    const sum = weights.reduce((acc, curr) => acc + curr.weight, 0);
    expect(Math.round(sum * 100) / 100).toBe(100.00);
    expect(weights.length).toBe(7);
  });

  it('validates valid recipes and flags invalid configurations', () => {
    const valid = createRecipe('Tech Titans', [
      { symbol: 'AAPL', weight: 50 },
      { symbol: 'MSFT', weight: 50 },
    ]);
    expect(validateRecipe(valid).valid).toBe(true);

    const invalid = {
      ...valid,
      name: '',
      driftBand: { thresholdPercent: 0 },
    };
    const validation = validateRecipe(invalid);
    expect(validation.valid).toBe(false);
    expect(validation.errors.length).toBeGreaterThanOrEqual(2);
  });
});
