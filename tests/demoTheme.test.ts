import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, getTheme } from '../src/ui/components/theme.js';

describe('demo theme (switcher shown; defaults dark, choice kept in the boot cache only)', () => {
  let store = new Map<string, string>();
  let toggle = vi.fn();

  beforeEach(() => {
    // The suite runs in a Node environment, so stub the browser globals
    // the theme code touches instead of relying on a DOM.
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
    toggle = vi.fn();
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle } },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('defaults to dark in demo mode when no theme is stored', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    expect(getTheme()).toBe('dark');
  });

  it('respects a stored light choice in demo mode', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    store.set('uptier-theme', 'light');
    expect(getTheme()).toBe('light');
  });

  it('applies the dark class in demo mode by default', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    expect(applyTheme()).toBe('dark');
    expect(toggle).toHaveBeenCalledWith('dark', true);
    expect(store.get('uptier-theme')).toBe('dark');
  });

  it('switches to light in demo mode when asked', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    expect(applyTheme('light')).toBe('light');
    expect(toggle).toHaveBeenCalledWith('dark', false);
    expect(store.get('uptier-theme')).toBe('light');
  });

  // Two-theme pass: dark is the default theme outside demo mode too (it
  // is the app's original look); light is only ever an explicit choice.
  it('defaults to dark outside demo mode', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    expect(getTheme()).toBe('dark');
  });

  it('applies the dark theme by default outside demo mode', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    expect(applyTheme()).toBe('dark');
    expect(toggle).toHaveBeenCalledWith('dark', true);
    expect(store.get('uptier-theme')).toBe('dark');
  });

  it('still respects an explicitly stored light choice outside demo mode', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    store.set('uptier-theme', 'light');
    expect(getTheme()).toBe('light');
    expect(applyTheme()).toBe('light');
    expect(toggle).toHaveBeenCalledWith('dark', false);
  });

  it('still respects an explicitly stored dark choice outside demo mode', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    store.set('uptier-theme', 'dark');
    expect(getTheme()).toBe('dark');
  });
});
