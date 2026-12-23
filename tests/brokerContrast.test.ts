import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regression test for the black-on-dark Broker Connections labels (v0.2.0):
// the MCP Servers card uses the theme-aware surface-card token (white in
// light mode, #1e293b in dark mode), so headings and body text there must
// use theme-aware tokens, not a single dark or light token that would be
// unreadable in one of the themes.
// BrokerConnectView was split into src/ui/views/broker/*; the pinned
// strings now live across those files, so read them as one source.
//
// Two-theme pass: the view was converted from slate dark: pairs to the
// semantic tokens (text-text-primary / text-text-muted / bg-surface-input),
// so the pins below name the tokens instead of the old slate pairs. The
// intent is unchanged: theme-aware headings, no dim slate-500 body text,
// and form fields whose typed values stay visible in both themes.
const source = [
  '../src/ui/views/broker/useMcpServerForm.ts',
  '../src/ui/views/BrokerConnectView.tsx',
  '../src/ui/views/broker/McpServerCard.tsx',
  '../src/ui/views/broker/McpServerForm.tsx',
  '../src/ui/views/broker/CsvImporter.tsx',
  '../src/ui/views/broker/AutoReconcileBanners.tsx',
  '../src/ui/views/broker/brokerConnectShared.ts',
]
  .map((path) => readFileSync(new URL(path, import.meta.url), 'utf-8'))
  .join('\n');

describe('BrokerConnectView contrast', () => {
  it('renders the MCP Servers heading in a theme-aware colour', () => {
    expect(source).toContain('text-lg font-semibold text-text-primary');
    expect(source).toContain(
      '<span className="font-semibold text-text-primary">{server.name}</span>',
    );
  });

  it('uses no dim slate-500 body text anywhere in the view', () => {
    expect(source).not.toContain('text-slate-500');
  });

  it('uses no raw slate palette classes anywhere in the view (tokens only)', () => {
    // The two-theme conversion replaced every slate class in this view
    // with a surface/text token or a paired semantic status colour.
    // One exemption: text-slate-950 is the filled-primary button text
    // (white on emerald-500 is 2.54:1 and fails WCAG AA; slate-950 is
    // 7.95:1). It only ever appears paired with a solid emerald fill,
    // which reads the same in both themes, so it is not a theme bug.
    const slateMatches = source.match(/(?:bg|text|border|divide|ring)-slate-\d+/g) ?? [];
    expect(slateMatches.every((m) => m === 'text-slate-950')).toBe(true);
    for (const line of source.split('\n')) {
      if (line.includes('text-slate-950')) {
        expect(line).toMatch(/bg-emerald-(500|600)/);
      }
    }
  });

  it('gives form fields a theme input surface and primary text so typed values are visible', () => {
    expect(source).toContain('bg-surface-input px-3 py-2 text-sm text-text-primary');
  });

  it('uses no phantom brand-primary classes (brand has numeric shades only)', () => {
    // text-brand-primary / bg-brand-primary/10 generated no CSS at all:
    // the Active badge and the heading icons rendered unstyled.
    expect(source).not.toContain('brand-primary');
    expect(source).toContain(
      'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300',
    );
  });

  it('keeps the success toast readable (slate-950 on emerald-500, not white on emerald-600)', () => {
    // White on emerald-600 is 3.77:1 and fails WCAG AA for the toast's
    // text size; slate-950 on emerald-500 is 7.95:1, the same pairing
    // as the filled primary buttons.
    const toast = readFileSync(
      new URL('../src/ui/components/Toast.tsx', import.meta.url),
      'utf-8',
    );
    expect(toast).toContain('bg-emerald-500 text-slate-950');
    expect(toast).not.toContain('bg-emerald-600 text-white');
  });
});
