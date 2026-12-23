import { AssetWeight, Recipe, DriftBandConfig, CashBufferConfig } from '../types/recipe.js';

/**
 * Normalizes asset weights to sum to exactly 100.00%.
 * Excluded assets retain 0.00% target weight.
 */
export function normalizeWeights(weights: AssetWeight[]): AssetWeight[] {
  const activeAssets = weights.filter((w) => !w.isExcluded && w.weight > 0);
  if (activeAssets.length === 0) {
    return weights.map((w) => ({ ...w, weight: 0 }));
  }

  const rawSum = activeAssets.reduce((sum, item) => sum + item.weight, 0);
  if (rawSum === 0) {
    return weights.map((w) => ({ ...w, weight: 0 }));
  }

  // First pass: scaled down with 2 decimal precision
  let currentTotal = 0;
  const normalizedActive = activeAssets.map((asset) => {
    const scaled = Math.round((asset.weight / rawSum) * 10000) / 100;
    currentTotal += scaled;
    return {
      ...asset,
      weight: scaled,
    };
  });

  // Adjust remainder due to rounding to ensure strict 100.00%
  const diff = Math.round((100.00 - currentTotal) * 100) / 100;
  if (diff !== 0 && normalizedActive.length > 0) {
    // Apply delta to largest active position to minimize percentage impact
    let maxIdx = 0;
    for (let i = 1; i < normalizedActive.length; i++) {
      if (normalizedActive[i].weight > normalizedActive[maxIdx].weight) {
        maxIdx = i;
      }
    }
    normalizedActive[maxIdx].weight = Math.round((normalizedActive[maxIdx].weight + diff) * 100) / 100;
  }

  // Merge back with excluded/zeroed assets
  const activeMap = new Map(normalizedActive.map((item) => [item.symbol.toUpperCase(), item]));
  return weights.map((w) => {
    const key = w.symbol.toUpperCase();
    if (activeMap.has(key)) {
      return activeMap.get(key)!;
    }
    return {
      ...w,
      weight: 0,
    };
  });
}

/**
 * Creates an equal-weight distribution for a list of symbols summing strictly to 100.00%.
 */
export function equalWeight(symbols: string[], excludedSymbols: string[] = []): AssetWeight[] {
  const cleanSymbols = Array.from(new Set(symbols.map((s) => s.trim().toUpperCase()))).filter((s) => s.length > 0);
  const excludedSet = new Set(excludedSymbols.map((s) => s.trim().toUpperCase()));
  const activeSymbols = cleanSymbols.filter((s) => !excludedSet.has(s));
  const allAssets: AssetWeight[] = cleanSymbols.map((symbol) => {
    if (excludedSet.has(symbol)) {
      return {
        symbol,
        weight: 0,
        isExcluded: true,
      };
    }
    return {
      symbol,
      weight: 1,
    };
  });

  // Handle case where all symbols are excluded
  if (activeSymbols.length === 0) {
    return allAssets;
  }

  // Equal weight distribution for active symbols
  const baseWeight = Math.floor((100 / activeSymbols.length) * 100) / 100;
  const remainder = Math.round((100 - baseWeight * activeSymbols.length) * 100) / 100;
  const equalAssets = activeSymbols.map((symbol, index) => {
    const weight = index < remainder * 100 ? baseWeight + 0.01 : baseWeight;
    return { symbol, weight };
  });

  return normalizeWeights([...equalAssets, ...allAssets.filter((a) => a.isExcluded)]);
}

/**
 * Validates a recipe for required structure and constraints.
 * Returns a list of validation issues, empty if valid.
 */
export function validateRecipe(recipe: Recipe): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!recipe.name || recipe.name.trim() === '') {
    errors.push('Recipe name is required.');
  }

  if (!recipe.targetWeights || recipe.targetWeights.length === 0) {
    errors.push('Recipe must contain at least one holding.');
  }

  const totalWeight = recipe.targetWeights.reduce((sum, asset) => sum + asset.weight, 0);
  if (Math.abs(totalWeight - 100) > 0.05) {
    errors.push(`Target weights must total 100%. Current total: ${totalWeight.toFixed(2)}%`);
  }

  const symbols = recipe.targetWeights.map((asset) => asset.symbol.trim().toUpperCase());
  const uniqueSymbols = new Set(symbols);
  if (uniqueSymbols.size !== symbols.length) {
    errors.push('Duplicate symbols found in target weights.');
  }

  if (symbols.some((s) => s === '')) {
    errors.push('Holding symbol cannot be empty.');
  }

  if (recipe.targetWeights.some((asset) => asset.weight < 0)) {
    errors.push('Holding weight cannot be negative.');
  }

  if (!recipe.driftBand || recipe.driftBand.thresholdPercent <= 0) {
    errors.push('Drift threshold must be greater than 0%.');
  }

  if (!recipe.cashBuffer || recipe.cashBuffer.reservePercent < 0) {
    errors.push('Cash buffer reserve cannot be negative.');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function createRecipe(
  name: string,
  targetWeights: AssetWeight[],
  options?: {
    description?: string;
    driftBandPercent?: number;
    cashBufferPercent?: number;
    excludedHoldings?: string[];
  }
): Recipe {
  const now = new Date().toISOString();
  const driftBand: DriftBandConfig = {
    thresholdPercent: options?.driftBandPercent ?? 2.0,
  };
  const cashBuffer: CashBufferConfig = {
    reservePercent: options?.cashBufferPercent ?? 1.0,
    minFloorDollars: 50.0,
  };

  // Exclusion matching is case-insensitive: symbols are normalised to
  // uppercase on both sides, so a lowercase exclusion ('voo') cannot
  // silently miss the holding it names ('VOO').
  const excludedSet = new Set(
    (options?.excludedHoldings ?? []).map((s) => s.trim().toUpperCase()),
  );
  const normalizedWeights = normalizeWeights(
    targetWeights.map((w) => ({
      ...w,
      isExcluded: excludedSet.has(w.symbol.trim().toUpperCase()),
    }))
  );

  return {
    id: `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    name,
    description: options?.description ?? '',
    targetWeights: normalizedWeights,
    driftBand,
    cashBuffer,
    excludedHoldings: options?.excludedHoldings ?? [],
    createdAt: now,
    updatedAt: now,
  };
}
