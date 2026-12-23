import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { getTheme } from '../src/ui/components/theme.js';
import { ThemeToggle } from '../src/ui/components/ThemeToggle.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';

describe('theme toggle', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    useByoeStore.setState({ theme: 'dark' });
  });

  // Two-theme pass: dark is the default theme (the app's original look);
  // the toggle is driven by the persisted store theme, not local state.
  it('defaults to dark when no stored choice exists', () => {
    expect(getTheme()).toBe('dark');
  });
  it('renders a labelled theme switch button offering the light theme when dark is active', () => {
    useByoeStore.setState({ theme: 'dark' });
    const html = renderToStaticMarkup(<ThemeToggle />);
    expect(html).toContain('Switch to light theme');
    expect(html).toContain('aria-label');
  });
  // Note: the light-active render is not asserted here — zustand's SSR
  // server snapshot always yields the store's initial state under
  // renderToStaticMarkup, so a setState before rendering is invisible to
  // it. The flip itself is covered at the store level in
  // tests/themeSettings.test.ts (setTheme persists + applies).
  it('renders the switch in demo mode too (demo defaults dark, switcher is shown)', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    useByoeStore.setState({ theme: 'dark' });
    const html = renderToStaticMarkup(<ThemeToggle />);
    expect(html).toContain('Switch to light theme');
  });
});
