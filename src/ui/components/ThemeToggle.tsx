import { Moon, Sun } from 'lucide-react';
import { useByoeStore } from '../store/useByoeStore.js';

// Header theme toggle: flips the persisted store theme (Settings ›
// Appearance is the same setting). Dark is the default theme. The demo
// shows the same switcher; its choice lives only in the boot cache, since
// demo mode never persists app state.
export function ThemeToggle() {
  const theme = useByoeStore((s) => s.theme);
  const setTheme = useByoeStore((s) => s.setTheme);
  return (
    <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      className="rounded-lg border border-surface-border bg-surface-card p-2 text-text-secondary hover:bg-surface-hover">
      {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}
