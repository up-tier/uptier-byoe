import templateData from './templates.json';

/**
 * Curated recipe templates, stored as local static data.
 *
 * Templates are starting points only — never investment advice. A recipe saved
 * from a template is an ordinary recipe: every holding can be added, removed or
 * reweighted before saving, and it rebalances, sleeves and wash-sale-guards
 * exactly like any other recipe. No live data, no cloud, no subscription.
 */

interface RecipeTemplateHolding {
  symbol: string;
  name?: string;
  /** Target weight in percent. All holdings of a template sum to 100. */
  weight: number;
  sector?: string;
}

export interface RecipeTemplate {
  id: string;
  name: string;
  description: string;
  holdings: RecipeTemplateHolding[];
}

/** All curated templates, in the order they are shown in the recipe builder. */
export function getRecipeTemplates(): RecipeTemplate[] {
  return (templateData.templates as RecipeTemplate[]).map((template) => ({
    id: template.id,
    name: template.name,
    description: template.description,
    holdings: template.holdings.map((holding) => ({
      symbol: holding.symbol,
      name: holding.name,
      weight: holding.weight,
      sector: holding.sector,
    })),
  }));
}

export function getRecipeTemplate(id: string): RecipeTemplate | undefined {
  return getRecipeTemplates().find((template) => template.id === id);
}

/**
 * Validate one template. Returns a list of problems; an empty list is valid.
 * Weights must sum to 100 (within a cent of rounding) and symbols must be unique.
 */
export function validateRecipeTemplate(template: RecipeTemplate): string[] {
  const issues: string[] = [];
  const label = template.id || '(unknown template)';
  if (!template.id) issues.push('Template is missing an id.');
  if (!template.name) issues.push(`Template ${label} is missing a name.`);
  if (!template.description) issues.push(`Template ${label} is missing a description.`);
  if (template.holdings.length === 0) issues.push(`Template ${label} has no holdings.`);
  const seen = new Set<string>();
  for (const holding of template.holdings) {
    const symbol = holding.symbol.trim().toUpperCase();
    if (!symbol) {
      issues.push(`Template ${label} has a holding with no symbol.`);
      continue;
    }
    if (seen.has(symbol)) issues.push(`Template ${label} lists ${symbol} more than once.`);
    seen.add(symbol);
    if (!(holding.weight > 0)) {
      issues.push(`Template ${label}: ${symbol} has a non-positive weight (${holding.weight}).`);
    }
  }
  const total = template.holdings.reduce((sum, holding) => sum + holding.weight, 0);
  if (Math.abs(total - 100) > 0.01) {
    issues.push(`Template ${label} weights sum to ${total.toFixed(2)}%, not 100%.`);
  }
  return issues;
}

/** Validate the whole library (ids unique, every template valid). */
export function validateRecipeTemplates(
  templates: RecipeTemplate[] = getRecipeTemplates(),
): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const template of templates) {
    if (seen.has(template.id)) issues.push(`Duplicate template id: ${template.id}.`);
    seen.add(template.id);
    issues.push(...validateRecipeTemplate(template));
  }
  return issues;
}

/** Holdings of a template as recipe target weights (same order, weights unchanged). */
export function templateToAssetWeights(
  template: RecipeTemplate,
): Array<{ symbol: string; name?: string; weight: number; sector?: string }> {
  return template.holdings.map((holding) => ({
    symbol: holding.symbol,
    name: holding.name,
    weight: holding.weight,
    sector: holding.sector,
  }));
}
