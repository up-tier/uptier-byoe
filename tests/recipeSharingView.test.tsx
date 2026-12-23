/**
 * Recipe sharing (#7): the Recipe Builder exposes Export / Import buttons
 * for the selected recipe. Rendered with renderToStaticMarkup, like the
 * other Recipe Studio view tests — so this asserts presence and labels,
 * not the file-dialog interaction.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecipeBuilderView } from '../src/ui/views/RecipeBuilderView.js';

describe('Recipe Builder sharing buttons', () => {
  it('shows Export and Import buttons next to the recipe picker', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('aria-label="Export ');
    expect(html).toContain('>Export</span>');
    expect(html).toContain('aria-label="Import a shared recipe file"');
    expect(html).toContain('>Import</span>');
  });

  it('offers a hidden JSON file input for import', () => {
    const html = renderToStaticMarkup(<RecipeBuilderView />);
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".json,application/json"');
  });
});
