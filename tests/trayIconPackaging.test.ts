import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regression test for the blank tray icon: resolveTrayIcon() in
// electron/main.ts looks for build/icon.png in the packaged resources, but
// electron-builder only ships what extraResources lists. The icon file was
// in the repo and the resolver was correct, yet the packaged app had no
// icon.png at either candidate path, so the tray fell back to an empty image.
const builderSource = readFileSync(
  new URL('../electron-builder.json5', import.meta.url),
  'utf-8',
);
const mainSource = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
const icon = readFileSync(new URL('../build/icon.png', import.meta.url));

describe('tray icon packaging', () => {
  it('ships build/icon.png as an extra resource', () => {
    expect(builderSource).toContain('"from": "build/icon.png"');
    expect(builderSource).toContain('"to": "build/icon.png"');
  });

  it('has a non-empty icon file to ship', () => {
    expect(icon.length).toBeGreaterThan(0);
  });

  it('keeps the packaged icon path matching the resolver', () => {
    expect(mainSource).toContain("path.join(process.resourcesPath, 'build', 'icon.png')");
  });
});
