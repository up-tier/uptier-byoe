// Guard against the v0.2.14 blank screen: the packaged app loads
// dist/index.html with BrowserWindow.loadFile() (file://), so every asset
// dist/index.html references must exist inside dist/ and be reachable with
// a relative URL. An absolute "/assets/..." reference resolves to the
// filesystem root under file:// and fails with net::ERR_FILE_NOT_FOUND,
// leaving a window with menus and no UI at all.
//
// Run after `npm run build`. CI runs this in the desktop workflow's test
// job, which gates the release and packaging jobs, so a broken base path
// can never ship again. The demo build is served over https from /demo, so
// absolute /demo/... references are allowed there (VITE_DEMO_MODE=true)
// and are checked against dist-demo/ instead.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const isDemo = process.env.VITE_DEMO_MODE === 'true';
const outDir = join(repoRoot, isDemo ? 'dist-demo' : 'dist');
const indexHtml = join(outDir, 'index.html');

function fail(message) {
  console.error(`check-packaged-renderer-assets: FAIL\n${message}`);
  process.exit(1);
}

if (!existsSync(indexHtml)) {
  fail(
    `${indexHtml} not found. Run 'npm run build' first` +
      '.',
  );
}

const html = readFileSync(indexHtml, 'utf-8');
const refs = [...html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)].map(
  (match) => match[1],
);

const failures = [];
const checked = [];
let sawJs = false;
let sawCss = false;

for (const ref of refs) {
  // External, inline and fragment references are not files in the package.
  if (
    /^(https?:)?\/\//i.test(ref) ||
    ref.startsWith('data:') ||
    ref.startsWith('#') ||
    ref.startsWith('mailto:')
  ) {
    continue;
  }
  const path = ref.split(/[?#]/, 1)[0];
  if (!path) continue;

  if (path.startsWith('/')) {
    if (isDemo && path.startsWith('/demo/')) {
      // Served over https from /demo: strip the mount point and check the
      // file inside dist-demo/.
      const file = join(outDir, path.slice('/demo/'.length));
      if (!existsSync(file) || !statSync(file).isFile()) {
        failures.push(`${ref} resolves to ${file}, which is not in the demo build output.`);
      } else {
        checked.push(ref);
        if (file.endsWith('.js')) sawJs = true;
        if (file.endsWith('.css')) sawCss = true;
      }
      continue;
    }
    failures.push(
      `${ref} is an absolute path. The packaged app loads dist/index.html over file://, ` +
        `where an absolute path resolves to the filesystem root instead of dist/ ` +
        `(this is what made v0.2.14 open to a blank window). ` +
        `The packaged Vite base must stay relative ('./').`,
    );
    continue;
  }

  const file = resolve(outDir, decodeURIComponent(path));
  if (!file.startsWith(outDir)) {
    failures.push(`${ref} escapes the build output directory (${file}).`);
    continue;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    failures.push(
      `${ref} resolves to ${file}, which is not in the build output. ` +
        `electron-builder packages dist/ verbatim, so the packaged app would fail to load it.`,
    );
    continue;
  }
  checked.push(ref);
  if (file.endsWith('.js')) sawJs = true;
  if (file.endsWith('.css')) sawCss = true;
}

if (!sawJs) {
  failures.push('dist/index.html references no JavaScript bundle that exists in the build output.');
}
if (!sawCss) {
  failures.push('dist/index.html references no CSS bundle that exists in the build output.');
}

if (failures.length > 0) {
  fail(failures.map((failure) => `  - ${failure}`).join('\n'));
}

console.log(
  `check-packaged-renderer-assets: OK — ${checked.length} asset(s) referenced by ` +
    `${indexHtml} all exist in ${outDir}:\n${checked.map((ref) => `  - ${ref}`).join('\n')}`,
);
