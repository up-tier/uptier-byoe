import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DemoBanner } from '../src/ui/components/DemoBanner.js';
import {
  DEMO_ACCOUNT_LABEL,
  DEMO_BANNER_DISMISSED_KEY,
  DEMO_BANNER_TEXT,
  DEMO_CAVEATS,
  isDemoBannerDismissed,
  setDemoBannerDismissed,
} from '../src/core/demo.js';

describe('DemoBanner', () => {
  let store = new Map<string, string>();

  beforeEach(() => {
    // The suite runs in a Node environment, so stub localStorage with a
    // fresh in-memory store for every test.
    store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the banner text, caveats, fake account label and data source', () => {
    const html = renderToStaticMarkup(<DemoBanner />);
    expect(html).toContain(DEMO_BANNER_TEXT);
    for (const caveat of DEMO_CAVEATS) {
      expect(html).toContain(caveat);
    }
    expect(html).toContain(DEMO_ACCOUNT_LABEL);
    expect(html).toContain('TickerInside');
    expect(html).toContain('read-only');
    expect(html).toContain('data-testid="demo-banner"');
  });

  it('has a labelled close button for dismissing the banner', () => {
    const html = renderToStaticMarkup(<DemoBanner />);
    expect(html).toContain('data-testid="demo-banner-close"');
    expect(html).toContain('aria-label="Dismiss demo banner"');
    expect(html).toContain('×');
  });

  it('shows a persistent Demo badge instead of the banner when dismissed', () => {
    setDemoBannerDismissed(true);
    const html = renderToStaticMarkup(<DemoBanner />);
    expect(html).toContain('data-testid="demo-badge"');
    expect(html).toContain('Demo');
    expect(html).not.toContain('data-testid="demo-banner"');
    expect(html).not.toContain(DEMO_BANNER_TEXT);
  });

  it('remembers the dismissal in localStorage and restores the banner', () => {
    expect(isDemoBannerDismissed()).toBe(false);
    setDemoBannerDismissed(true);
    expect(store.get(DEMO_BANNER_DISMISSED_KEY)).toBe('1');
    expect(isDemoBannerDismissed()).toBe(true);
    // A fresh render with the dismissal stored is a reload: the banner
    // stays closed and the badge remains.
    expect(renderToStaticMarkup(<DemoBanner />)).toContain('data-testid="demo-badge"');
    setDemoBannerDismissed(false);
    expect(store.get(DEMO_BANNER_DISMISSED_KEY)).toBeUndefined();
    expect(isDemoBannerDismissed()).toBe(false);
    expect(renderToStaticMarkup(<DemoBanner />)).toContain('data-testid="demo-banner"');
  });
});
