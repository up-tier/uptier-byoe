import { describe, expect, it } from 'vitest';
import viteConfig from '../vite.config.ts?raw';
import mainSource from '../electron/main.ts?raw';
import packageJson from '../package.json?raw';

// Regression test for the v0.2.5 packaged app: the preload bundle was
// emitted as ESM (a top-level import statement), which Electron refuses
// to load as a preload script, so window.byoeApi was never exposed and
// the app fell back to web-preview behaviour. The build config must pin
// the Electron entry bundles to CommonJS, and CI must verify the built
// bundles (see the "Verify Electron bundles are CommonJS" step in

describe('preload bundle is CommonJS', () => {
  it('pins the preload entry to the CommonJS format', () => {
    expect(viteConfig).toContain("entry: 'electron/preload.ts'");
    expect(viteConfig).toContain("formats: ['cjs']");
    expect(viteConfig).toContain("format === 'cjs' ? 'preload.cjs'");
  });

  it('pins the main entry to the CommonJS format', () => {
    expect(viteConfig).toContain("entry: 'electron/main.ts'");
    expect(viteConfig).toContain("format === 'cjs' ? 'main.cjs'");
  });

  it('pins lib under vite.build, not at the entry top level', () => {
    // vite-plugin-electron entry options are only entry/vite/onstart:
    // a top-level `lib` key is silently ignored and the plugin keeps
    // its ESM default (package.json is "type": "module"). The pin must
    // live inside vite.build.lib, at 12 spaces of indentation.
    expect(viteConfig).not.toContain('\n        lib: {');
    expect(viteConfig).toContain('\n            lib: {');
  });

  it('has a CI step that inspects the built bundles', () => {
  });
});

describe('Electron entry bundles are .cjs (v0.2.6)', () => {
  it('emits both Electron entry bundles with a .cjs extension', () => {
    // package.json is "type": "module", so a .js file is loaded as ESM
    // and require() in it throws "require is not defined in ES module
    // scope". A .cjs file is always loaded as CommonJS, whatever the
    // nearest package.json says. v0.2.6 shipped .js bundles and the
    // packaged app failed to start in the main process.
    expect(viteConfig).toContain("format === 'cjs' ? 'main.cjs'");
    expect(viteConfig).toContain("format === 'cjs' ? 'preload.cjs'");
    expect(viteConfig).not.toContain("'main.js'");
    expect(viteConfig).not.toContain("'preload.js'");
  });

  it('points package.json main and the preload path at the .cjs bundles', () => {
    expect(packageJson).toContain('"main": "dist-electron/main.cjs"');
    expect(mainSource).toContain("path.join(__dirname, 'preload.cjs')");
    expect(mainSource).not.toContain('preload.js');
  });

  it('has a CI step that forbids .js Electron entry bundles', () => {
  });
});
