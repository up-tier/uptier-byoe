import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const uiRoot = join(srcRoot, 'ui');

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** Extract opening <select ...> tags, brace/string aware (onChange arrows contain '>'). */
function selectTags(src: string): string[] {
  const tags: string[] = [];
  let idx = 0;
  while (true) {
    const start = src.indexOf('<select', idx);
    if (start === -1) break;
    let i = start + '<select'.length;
    let depth = 0;
    let quote: string | null = null;
    while (i < src.length) {
      const c = src[i];
      if (quote) {
        if (c === '\\') { i += 2; continue; }
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === '`') {
        quote = c;
      } else if (c === '{') {
        depth += 1;
      } else if (c === '}') {
        depth -= 1;
      } else if (c === '>' && depth === 0) {
        tags.push(src.slice(start, i + 1));
        break;
      }
      i += 1;
    }
    idx = i + 1;
  }
  return tags;
}

/** Every class string a select can render: the literal className plus each ternary branch. */
function classStrings(tag: string): string[] {
  const m = tag.match(/className="([^"]*)"/);
  if (m) return [m[1]];
  const quoted = [...tag.matchAll(/'([^']*)'/g)].map((x) => x[1]);
  return quoted.filter((s) => s.includes(' ') || s.includes('bg-') || s.includes('text-'));
}

describe('dropdown text colours (native selects + datalist)', () => {
  it('declares color-scheme per theme so native popups follow the theme', () => {
    // Without this, Chromium renders select/datalist/date popups with the
    // light native widget in both themes: in dark theme the near-white
    // option text sits on a white popup (white-on-white). The .dark class
    // already toggles on <html>, so the popup follows the selected theme.
    const css = readFileSync(join(uiRoot, 'styles', 'index.css'), 'utf8');
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light/s);
    expect(css).toMatch(/\.dark\s*\{[^}]*color-scheme:\s*dark/s);
  });

  it('every select uses the input surface and primary text in every branch', () => {
    // One rule for dropdown controls: bg-surface-input + text-text-primary.
    // The Filter Trades sort select shipped with neither (transparent bg,
    // inherited text), and three pickers used secondary text / card surface.
    const files = tsxFiles(uiRoot);
    let count = 0;
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const tag of selectTags(src)) {
        for (const cls of classStrings(tag)) {
          count += 1;
          expect(cls).toContain('bg-surface-input');
          expect(cls).toContain('text-text-primary');
          expect(cls).not.toContain('text-text-secondary');
          expect(cls).not.toContain('bg-surface-card');
        }
      }
    }
    expect(count).toBeGreaterThan(10); // guards the scanner against silently matching nothing
  });

  it('has no custom dropdown menus that could bypass the native popup rule', () => {
    // The app has no custom menu/listbox popovers; the only option lists
    // are native <select> and one <datalist>, both covered by color-scheme.
    const files = tsxFiles(uiRoot);
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src).not.toContain('role="menu"');
      expect(src).not.toContain('role="listbox"');
    }
  });
});
