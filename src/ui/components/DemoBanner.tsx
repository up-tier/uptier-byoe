import { useState } from 'react';
import {
  DEMO_ACCOUNT_LABEL,
  DEMO_BANNER_TEXT,
  DEMO_CAVEATS,
  isDemoBannerDismissed,
  setDemoBannerDismissed,
} from '../../core/demo.js';

/**
 * Big, unmissable banner shown at the top of every screen in demo mode.
 * App renders it once, above the header, so it stays visible on every demo
 * view. It is deliberately loud: amber background, dark bold text, full
 * width, and it carries the caveats — not just the headline.
 *
 * Like a cookie-consent banner, it can be dismissed with the close (X)
 * button. Closing hides it for the session and remembers the dismissal in
 * localStorage, so it stays closed on reload in the demo. The banner is
 * not removed: while it is closed, a small persistent "Demo" badge stays
 * on screen (clicking it brings the banner back), so a visitor who closed
 * the banner never mistakes the demo for the real app.
 */
export function DemoBanner() {
  const [dismissed, setDismissed] = useState(isDemoBannerDismissed);

  function dismiss() {
    setDemoBannerDismissed(true);
    setDismissed(true);
  }

  function restore() {
    setDemoBannerDismissed(false);
    setDismissed(false);
  }

  if (dismissed) {
    return (
      <button
        type="button"
        data-testid="demo-badge"
        aria-label="Demo — show demo notice again"
        title="Demo — show demo notice again"
        onClick={restore}
        className="fixed bottom-3 right-3 z-50 rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-slate-950 shadow-lg hover:bg-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
      >
        Demo
      </button>
    );
  }

  return (
    <div
      data-testid="demo-banner"
      role="banner"
      className="relative w-full bg-amber-400 px-4 py-3 text-center text-slate-950"
    >
      <button
        type="button"
        data-testid="demo-banner-close"
        aria-label="Dismiss demo banner"
        title="Dismiss demo banner"
        onClick={dismiss}
        className="absolute right-2 top-2 rounded px-2 py-1 text-xl font-bold leading-none text-slate-950 hover:bg-amber-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
      >
        ×
      </button>
      <p className="text-base font-extrabold leading-snug sm:text-lg">
        {DEMO_BANNER_TEXT}
      </p>
      <ul className="mx-auto mt-1 flex max-w-4xl flex-wrap items-center justify-center gap-x-4 gap-y-0.5 text-xs font-semibold sm:text-sm">
        {DEMO_CAVEATS.map((caveat) => (
          <li key={caveat}>{caveat}</li>
        ))}
      </ul>
      <p className="mt-1 text-xs font-semibold sm:text-sm">
        {DEMO_ACCOUNT_LABEL} · Data source: TickerInside (read-only, no login
        required)
      </p>
    </div>
  );
}
