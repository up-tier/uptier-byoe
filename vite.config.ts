import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import { visualizer } from 'rollup-plugin-visualizer';
import path from 'path';


// Vitest sets VITEST=true. The electron-renderer plugin rewrites Node
// builtin imports (node:child_process, node:fs, ...) to a require() shim
// for the browser bundle; that shim cannot run in Vitest ESM test
// environment, so it would make main-process code untestable. Skip it
// under Vitest only: dev and production builds are unaffected.
const isVitest = process.env.VITEST === 'true'; /* Demo web build: VITE_DEMO_MODE=true builds a browser-only bundle served from ./ (no Electron). */ const isDemoWeb = process.env.VITE_DEMO_MODE === 'true';

// Bundle report: only when ANALYZE=true, so a normal build stays fast.
// Run npm run analyze to write dist/stats.html.
const analyzeBundle = process.env.ANALYZE === 'true';


// The header shows the app version from package.json at build time, so the
// displayed version can never drift from the released one again.
const appVersion = (JSON.parse(
  readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'),
) as { version: string }).version;


// Packaged app loads dist/index.html via loadFile on file protocol: keep base relative so asset URLs resolve inside dist.
// An absolute slash base made the v0.2.14 bundles 404 and left a blank window.
export default defineConfig({ base: './',
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
  },
  plugins: [
    react(),
    // Demo-only SEO head: index.html is shared with the packaged Electron
    // app, so the demo title/canonical/OG tags are injected only for the
    // VITE_DEMO_MODE web build and never reach the desktop window.
    ...(isDemoWeb
      ? [
          {
            name: 'demo-seo-head',
            transformIndexHtml: (html: string) =>
              html.replace(
                '<title>Uptier BYOE - Bring Your Own ETF</title>',
                [
                  '<title>Uptier BYOE Demo — Bring Your Own ETF | uptier.com</title>',
                  '<meta name="description" content="Try Uptier BYOE in your browser: build a custom stock basket and see local-first rebalancing at work. No account needed." />',
                  '<link rel="canonical" href="https://www.uptier.com./" />',
                  '<meta property="og:type" content="website" />',
                  '<meta property="og:site_name" content="uptier" />',
                  '<meta property="og:title" content="Uptier BYOE Demo — Bring Your Own ETF" />',
                  '<meta property="og:description" content="Try Uptier BYOE in your browser: build a custom stock basket and see local-first rebalancing at work. No account needed." />',
                  '<meta property="og:url" content="https://www.uptier.com./" />',
                  '<meta property="og:image" content="https://www.uptier.com/uptier-logo-gradient.png" />',
                  '<meta property="og:image:alt" content="uptier logo" />',
                  '<meta name="twitter:card" content="summary" />',
                ].join('\n    '),
              ),
          },
        ]
      : []),
    ...(isDemoWeb ? [] : [electron([
      {
        entry: 'electron/main.ts',
        // Pin CommonJS: Electron loads this bundle as CommonJS, but the
        // plugin defaults to ESM because package.json is "type": "module".
        // lib belongs under vite.build: the plugin's entry options are
        // only entry/vite/onstart, so a top-level lib key is ignored.
        // fileName must return a .cjs name for the CJS bundle: package.json has
        // "type": "module", so a .js file is loaded as ESM and require() in it throws
        // "require is not defined in ES module scope" (v0.2.6); .cjs is always CommonJS.
        vite: {
          build: {
            outDir: 'dist-electron',
            lib: {
              entry: 'electron/main.ts',
              formats: ['cjs'],
              fileName: (format) =>
                format === 'cjs' ? 'main.cjs' : `main.${format}.js`,
            },
            rollupOptions: {
              external: ['electron', 'sql.js']
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        // v0.2.5 shipped an ESM preload; Electron refused to load it, so
        // window.byoeApi was never exposed. Pin CommonJS (see above).
        onstart(options) {
          options.reload();
        },
        vite: {
          build: {
            outDir: 'dist-electron',
            lib: {
              entry: 'electron/preload.ts',
              formats: ['cjs'],
              fileName: (format) =>
                format === 'cjs' ? 'preload.cjs' : `preload.${format}.js`,
            },
            rollupOptions: {
              external: ['electron']
            },
          },
        },
      },
    ])]),
    ...(isVitest ? [] : [renderer()]),
    ...(analyzeBundle
      ? [
          visualizer({
            filename: 'dist/stats.html',
            template: 'treemap',
            gzipSize: true,
            brotliSize: true,
          }),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    },
  },
  // No manualChunks here: this config drives three builds (renderer,
  // Electron main, Electron preload) and a top-level manualChunks map
  // leaks into the electron entry builds, where packages the entry never
  // imports (e.g. @modelcontextprotocol/sdk in preload) fail to resolve
  // and break the build. Bundle splitting comes from React.lazy()
  // dynamic imports instead.
  build: {
    chunkSizeWarningLimit: 1000,
    sourcemap: false,
  },
  server: {
    port: 5173,
  },
});
