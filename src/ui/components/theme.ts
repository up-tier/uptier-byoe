// Theme application (two themes: dark + light). tailwind.config.js sets
// darkMode: 'class' and every UI colour comes from the CSS variables in
// styles/index.css, so toggling the `dark` class on <html> re-themes the
// whole app. DARK is the default theme: it is the app's original look, and
// index.html ships with class="dark" so first paint is already dark.
//
// The persisted source of truth is the app settings (AppStateData
// settings.theme, changed via the store's setTheme action — Settings ›
// Appearance or the header toggle). This module owns only the DOM side
// plus the localStorage boot cache below: main.tsx applies the cached
// theme before first render (core state may hydrate async, M1), and
// setTheme keeps the cache in sync with the persisted setting.
//
// and offers the same switcher; the choice there lives only in this boot
// cache, since demo mode never persists app state.
export type Theme = 'light' | 'dark';

const KEY = 'uptier-theme';

export function getTheme(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'light') return 'light';
    return 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme?: Theme): Theme {
  const t = theme ?? getTheme();
  // Guarded: the store's setTheme calls this, and the store also runs in
  // non-DOM contexts (tests, static renders) where there is no document.
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', t === 'dark');
  }
  try { localStorage.setItem(KEY, t); } catch { /* storage unavailable */ }
  return t;
}
