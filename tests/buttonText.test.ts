import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui');

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** Extract the opening <button ...> tags, brace/string aware (onClick arrows contain '>'). */
function buttonTags(src: string): string[] {
  const tags: string[] = [];
  let idx = 0;
  while (true) {
    const start = src.indexOf('<button', idx);
    if (start === -1) break;
    let i = start + '<button'.length;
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

/** Every class string a button can render: the literal className plus each ternary branch. */
function classStrings(tag: string): string[] {
  const m = tag.match(/className="([^"]*)"/);
  if (m) return [m[1]];
  const quoted = [...tag.matchAll(/'([^']*)'/g)].map((x) => x[1]);
  return quoted.filter((s) => s.includes(' ') || s.includes('bg-') || s.includes('text-'));
}

const SOLID_FILLED = /bg-(emerald|green|red|blue|sky|amber|purple|slate)-(500|600|400|900)(?![\d/])/;

describe('button text colours (one rule per variant)', () => {
  const files = tsxFiles(root);

  it('has no phantom button classes (bg-brand-primary, bg-accent, text-accent generate no CSS)', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const tag of buttonTags(src)) {
        expect(tag).not.toContain('bg-brand-primary');
        expect(tag).not.toContain('bg-accent');
        expect(tag).not.toContain('text-accent');
      }
    }
  });

  it('filled primary buttons (solid emerald/green) use near-black text, never white', () => {
    // White on emerald-500 is 2.54:1 and on emerald-600 3.77:1 (both fail
    // WCAG AA); slate-950 is 7.95:1 / 5.35:1. Brand-500/600 are the same
    // greens (#22c55e / #16a34a).
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const tag of buttonTags(src)) {
        for (const cls of classStrings(tag)) {
          if (/\bbg-(emerald|green)-(500|600)(?![\d/])/.test(cls)) {
            expect(cls).toContain('text-slate-950');
            expect(cls).not.toMatch(/(^|\s)text-white(\s|$)/);
          }
        }
      }
    }
  });

  it('danger red and info blue filled buttons keep white text', () => {
    // White on red-600 is 4.83:1 and on blue-600 5.17:1 (both pass AA).
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const tag of buttonTags(src)) {
        for (const cls of classStrings(tag)) {
          if (/\bbg-(red|blue)-600(?![\d/])/.test(cls)) {
            expect(cls).toMatch(/(^|\s)text-white(\s|$)/);
          }
          if (/\bbg-(sky|amber)-600(?![\d/])/.test(cls)) {
            // White fails here (sky 4.10, amber 3.19); slate-950 passes.
            expect(cls).toContain('text-slate-950');
          }
        }
      }
    }
  });

  it('ghost/outline buttons never use filled-button text colours', () => {
    // A bordered/surface button with white or near-black text would be a
    // filled button's text on a card surface; ghost text is a theme token.
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const tag of buttonTags(src)) {
        for (const cls of classStrings(tag)) {
          if (!cls.includes('border')) continue;
          if (SOLID_FILLED.test(cls)) continue; // filled button: other rules
          expect(cls).not.toMatch(/(^|\s)text-white(\s|$)/);
          expect(cls).not.toContain('text-slate-950');
        }
      }
    }
  });
});
