import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const mainSource = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
const preloadSource = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
const localStoreSource = readFileSync(new URL('../src/core/storage/localStore.ts', import.meta.url), 'utf8');
// The trayEnabled default moved with the settings slice in the A1 store
// split; the pin below checks the same line, now in settingsSlice.ts.
const storeSource = readFileSync(new URL('../src/ui/store/slices/settingsSlice.ts', import.meta.url), 'utf8');
const backupSource = readFileSync(new URL('../src/core/storage/backup.ts', import.meta.url), 'utf8');
const settingsSource = readFileSync(new URL('../src/ui/views/SettingsView.tsx', import.meta.url), 'utf8');

// Regression test for "closing the app does not quit it": the window
// close handler used to hide to the tray unconditionally, and the tray
// icon was a blank image, so the only way out was Task Manager.
// Closing the window now quits by default; the tray is opt-in via the
// Settings toggle, and only then is a real tray icon created.
describe('window close quits by default, tray is opt-in', () => {
  it('hides to the tray only when tray persistence is on', () => {
    expect(mainSource).toContain('if (!isQuitting && trayEnabled) {');
    expect(mainSource).toContain('let trayEnabled = false;');
  });

  it('does not create the tray at startup', () => {
    expect(mainSource).toContain('app.whenReady().then(async () => {');
    // The only createTray() call is inside the byoe:set-tray-enabled
    // handler; startup must not create the tray on its own.
    expect(mainSource.split('createTray();').length - 1).toBe(1);
  });

  it('creates the tray from the real app icon when enabled', () => {
    expect(mainSource).toContain('nativeImage.createFromPath(candidate)');
    expect(mainSource).toContain("path.join(process.resourcesPath, 'build', 'icon.png')");
    expect(mainSource).toContain("path.join(__dirname, '..', 'build', 'icon.png')");
    expect(mainSource).toContain('const icon = resolveTrayIcon();');
  });

  it('registers a byoe:set-tray-enabled handler that creates or destroys the tray', () => {
    expect(mainSource).toContain("ipcMain.handle('byoe:set-tray-enabled'");
    expect(mainSource).toContain("if (typeof enabled !== 'boolean')");
    expect(mainSource).toContain('trayEnabled = enabled;');
    expect(mainSource).toContain('createTray();');
    expect(mainSource).toContain('destroyTray();');
    expect(mainSource).toContain('tray?.destroy();');
  });

  it('lets the tray Exit item quit the app', () => {
    expect(mainSource).toContain("label: 'Exit',");
    expect(mainSource).toContain('isQuitting = true;');
  });

  it('exposes setTrayEnabled in the preload bridge', () => {
    expect(preloadSource).toContain('setTrayEnabled: (enabled: boolean) => Promise<void>;');
    expect(preloadSource).toContain(
      "setTrayEnabled: (enabled: boolean) => ipcRenderer.invoke('byoe:set-tray-enabled', enabled),",
    );
  });

  it('syncs the persisted tray setting to main from App', () => {
    expect(appSource).toContain('const trayEnabled = useByoeStore((s) => s.trayEnabled);');
    expect(appSource).toContain('void byoeApi?.setTrayEnabled?.(trayEnabled);');
    expect(appSource).toContain('}, [trayEnabled]);');
  });

  it('defaults tray persistence to off for fresh installs', () => {
    expect(localStoreSource).toContain('trayEnabled: false,');
    expect(localStoreSource).not.toContain('trayEnabled: true,');
    expect(storeSource).toContain('trayEnabled: initialSaved.settings.trayEnabled ?? false,');
    expect(storeSource).not.toContain('trayEnabled: initialSaved.settings.trayEnabled ?? true,');
    expect(backupSource).toContain("'localState.settings.trayEnabled') ?? false,");
    expect(backupSource).not.toContain("'localState.settings.trayEnabled') ?? true,");
  });

  it('explains under the tray setting that off means closing quits', () => {
    expect(settingsSource).toContain('When this is off, closing the window quits the app.');
  });
});
