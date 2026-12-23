import React from 'react';
import { getRecipeTemplates, type RecipeTemplate } from '../../core/recipe/templates.js';

interface TemplatePickerProps {
  /** Id of the currently selected template. */
  selectedId: string;
  onSelect: (template: RecipeTemplate) => void;
}

/**
 * Curated recipe template picker for the recipe creation modal.
 * Shows every template's holdings and weights plus a one-line description
 * before the user applies it. Templates are starting points, not
 * investment advice; the saved recipe is fully editable afterwards.
 */
export const TemplatePicker: React.FC<TemplatePickerProps> = ({ selectedId, onSelect }) => {
  const templates = getRecipeTemplates();
  return (
    <div>
      <p className="mb-2 text-xs text-text-muted">
        Templates are starting points, not investment advice. You can add, remove, or reweight
        every holding after the recipe is created.
      </p>
      <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
        {templates.map((template) => {
          const selected = template.id === selectedId;
          return (
            <button
              key={template.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(template)}
              className={
                selected
                  ? 'w-full rounded-xl border border-emerald-500 bg-emerald-500/10 p-3 text-left'
                  : 'w-full rounded-xl border border-surface-border bg-surface-card p-3 text-left hover:border-surface-muted'
              }
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-text-primary">{template.name}</span>
                <span className="text-xs text-text-muted">{template.holdings.length} holdings</span>
              </span>
              <span className="mt-0.5 block text-xs text-text-muted">{template.description}</span>
              <span className="mt-2 flex flex-wrap gap-1">
                {template.holdings.map((holding) => (
                  <span
                    key={holding.symbol}
                    className="rounded-full bg-surface-dark px-2 py-0.5 text-[11px] font-medium text-text-secondary"
                  >
                    {holding.symbol} {holding.weight}%
                  </span>
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
