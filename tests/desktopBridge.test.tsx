import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { isDesktopBridgeMissing, isPackagedDesktopBridgeMissing } from '../src/ui/desktopBridge.js';
import { DesktopBridgeMissing } from '../src/ui/components/DesktopBridgeMissing.js';

const appSource = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const preloadSource = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf-8');
const mainSource = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');

describe('isPackagedDesktopBridgeMissing', () => {
  it('is true only for the packaged app (file:) without a bridge', () => {
    expect(isPackagedDesktopBridgeMissing('file:', false)).toBe(true);
  });

  it('is false when the bridge is present', () => {
    expect(isPackagedDesktopBridgeMissing('file:', true)).toBe(false);
  });

  it('is false in the web preview (http/https) even without a bridge', () => {
    expect(isPackagedDesktopBridgeMissing('http:', false)).toBe(false);
    expect(isPackagedDesktopBridgeMissing('https:', false)).toBe(false);
  });

  it('is false without a protocol', () => {
    expect(isPackagedDesktopBridgeMissing(undefined, false)).toBe(false);
  });
});

describe('isDesktopBridgeMissing', () => {
  it('is false in the test environment (no window)', () => {
    expect(isDesktopBridgeMissing()).toBe(false);
  });
});

describe('DesktopBridgeMissing screen', () => {
  it('explains the failure and offers Quit and Retry', () => {
    const markup = renderToStaticMarkup(<DesktopBridgeMissing />);
    expect(markup).toContain('Desktop bridge failed to load');
    expect(markup).toContain('preload.cjs');
    expect(markup).toContain('window.byoeApi is missing');
    expect(markup).toContain('will not work');
    expect(markup).toContain('Do not enter any API keys');
    expect(markup).toContain('Quit app');
    expect(markup).toContain('Retry');
    expect(markup).toContain('tray icon');
    expect(markup).toContain('role="alert"');
  });
});

describe('App wires the bridge-missing guard', () => {
  it('renders the guard instead of the app when the bridge is missing', () => {
    expect(appSource).toContain('isDesktopBridgeMissing()');
    expect(appSource).toContain('if (desktopBridgeMissing) {');
    expect(appSource).toContain('return <DesktopBridgeMissing />;');
  });

  it('skips order polling while the guard is active', () => {
    expect(appSource).toContain('if (desktopBridgeMissing) return;');
  });
});

describe('quitApp bridge', () => {
  it('is exposed in the preload and handled in main', () => {
    expect(preloadSource).toContain("quitApp: () => ipcRenderer.invoke('byoe:quit-app')");
    expect(mainSource).toContain("ipcMain.handle('byoe:quit-app'");
    expect(mainSource).toContain('isQuitting = true;');
  });
});
