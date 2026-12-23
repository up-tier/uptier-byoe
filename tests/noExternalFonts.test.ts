import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
import mainTsx from '../src/ui/main.tsx?raw';

// Every app source file, as raw text, so a font loaded from anywhere
// in the app (not just the entry files) is caught. The website
// Note: `?raw` CSS imports are empty strings under Vitest, so CSS files
// are not asserted on here; the family names in src/ui/styles/index.css
// are unchanged ('Plus Jakarta Sans' / 'JetBrains Mono') and @fontsource
// defines those same families locally.
const appSources = import.meta.glob(
  ['../src/**/*.{ts,tsx}', '../electron/**/*.ts'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

const FONT_URL = /fonts\.googleapis\.com|fonts\.gstatic\.com|fonts\.google\.com/;

describe('local fonts (no Google Fonts at runtime)', () => {
  it('loads no font from Google Fonts anywhere in the app', () => {
    expect(indexHtml).not.toMatch(FONT_URL);
    const offenders = Object.entries(appSources)
      .filter(([, text]) => FONT_URL.test(text))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('bundles the fonts the app uses from @fontsource', () => {
    // Latin subsets only (OPT-3): the per-weight entry points would
    // also emit cyrillic/greek/vietnamese/latin-ext files the UI never
    // renders with.
    for (const weight of [400, 500, 600, 700]) {
      expect(mainTsx).toContain(`@fontsource/plus-jakarta-sans/latin-${weight}.css`);
    }
    for (const weight of [400, 500, 600]) {
      expect(mainTsx).toContain(`@fontsource/jetbrains-mono/latin-${weight}.css`);
    }
  });

    it('declares font-src, style-src and img-src in the renderer Content-Security-Policy', () => {
    expect(indexHtml).toContain("font-src 'self'");
    expect(indexHtml).toContain("style-src 'self' 'unsafe-inline'");
    expect(indexHtml).toContain("img-src 'self' data:");
    });
});
