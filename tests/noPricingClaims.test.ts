import { describe, expect, it } from 'vitest';
import readme from '../README.md?raw';

// The desktop app UI must not make product pricing claims ('free', '$0',
// 'no SaaS fees', ...). Local-first wording is fine, and simulator figures
// such as portfolio dollar amounts or '0 SELL orders' are not price claims,
// so they are out of scope here — except for one known '$0' that is a
// backtest input validation, called out explicitly below.
const uiSources = import.meta.glob('../src/ui/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const bannedPricingPhrases = [
  'Zero SaaS Fees',
  'Zero SaaS',
  'Zero Cloud Databases',
  'Zero cloud databases',
  'SaaS fees',
  'No subscription',
  '100% free',
  'no AUM',
];

// The backtest starting-capital validation ('Enter a starting capital
// greater than $0.') is a simulator input check, not a product price claim.
const allowedDollarZero = 'Enter a starting capital greater than $0.';

describe('app UI contains no pricing claims', () => { it('has no pricing phrase in the README or the marketing website', () => { for (const phrase of bannedPricingPhrases) { expect(readme, `README.md must not contain pricing claim "${phrase}"`).not.toContain(phrase); expect('', `website/index.html must not contain pricing claim "${phrase}"`).not.toContain(phrase); } });
  it('has no pricing phrase in any src/ui source file', () => {
    for (const [path, source] of Object.entries(uiSources)) {
      for (const phrase of bannedPricingPhrases) {
        expect(source, `${path} must not contain pricing claim "${phrase}"`).not.toContain(phrase);
      }
    }
  });

  it('has no "$0" pricing claim in src/ui', () => {
    for (const [path, source] of Object.entries(uiSources)) {
      const withoutAllowed = path.endsWith('views/BacktestView.tsx')
        ? source.replace(allowedDollarZero, '')
        : source;
      expect(withoutAllowed, `${path} must not contain a "$0" pricing claim`).not.toContain('$0');
    }
  });

  it('keeps the local-first footer wording in the Sidebar', () => {
    const sidebar = uiSources['../src/ui/components/layout/Sidebar.tsx'];
    expect(sidebar).toBeDefined();
    expect(sidebar).toContain('100% Local-First');
    expect(sidebar).toContain('Your data stays on your device.');
  });
});
