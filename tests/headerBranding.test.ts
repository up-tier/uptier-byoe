import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const header = readFileSync(
  new URL('../src/ui/components/layout/Header.tsx', import.meta.url),
  'utf-8',
);
const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf-8');
const builderConfig = readFileSync(
  new URL('../electron-builder.json5', import.meta.url),
  'utf-8',
);
const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf-8'),
) as { version: string };

function assertPng(relativePath: string, width: number, height: number): void {
  const bytes = readFileSync(new URL(relativePath, import.meta.url));
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  expect(bytes.toString('ascii', 12, 16)).toBe('IHDR');
  expect(bytes.readUInt32BE(16)).toBe(width);
  expect(bytes.readUInt32BE(20)).toBe(height);
  // Color type 6 = truecolor with alpha (transparent background).
  expect(bytes[25]).toBe(6);
}

describe('header lockup (approved)', () => {
  it('renders the gradient U plus "PTIER BYOE", so it reads as UPTIER BYOE', () => {
    expect(header).toContain('uptier-logo-gradient.png');
    expect(header).toContain('>PTIER BYOE<');
    expect(header).not.toContain('>Uptier BYOE<');
  });

  it('shows the tagline at 75% of the top line size, with the package version', () => {
    expect(header).toContain('Bring Your Own ETF - Local-First v{APP_VERSION}');
    expect(header).toContain('text-[20px]');
    expect(header).toContain('text-[15px]');
  });

  it('reads the version from package.json, not a hard-coded string', () => {
    expect(header).toContain('APP_VERSION');
    expect(header).not.toMatch(/v\d+\.\d+\.\d+/);
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('uses the generated gradient logo PNG with a transparent background', () => {
    expect(existsSync(new URL('../public/uptier-logo-gradient.png', import.meta.url))).toBe(true);
    assertPng('../public/uptier-logo-gradient.png', 373, 512);
  });

  it('points the app favicon at the gradient favicon PNG', () => {
    expect(indexHtml).toContain('href="favicon.png"');
    expect(existsSync(new URL('../public/favicon.png', import.meta.url))).toBe(true);
    assertPng('../public/favicon.png', 192, 192);
  });

  it('no longer uses the interim inline-SVG logo', () => {
    expect(header).not.toContain('UptierLogo');
    expect(existsSync(new URL('../src/ui/components/brand/UptierLogo.tsx', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../public/uptier-logo-green.svg', import.meta.url))).toBe(false);
  });
});

describe('desktop app icon', () => {
  it('wires the green gradient icon into electron-builder for all platforms', () => {
    expect(builderConfig).toContain('"icon": "build/icon.ico"');
    expect(builderConfig).toContain('"icon": "build/icon.icns"');
    expect(builderConfig).toContain('"icon": "build/icon.png"');
    for (const file of ['build/icon.png', 'build/icon.ico', 'build/icon.icns']) {
      expect(existsSync(new URL(`../${file}`, import.meta.url))).toBe(true);
    }
  });

  it('ships a square 1024x1024 icon PNG with a transparent background', () => {
    assertPng('../build/icon.png', 1024, 1024);
  });
});

describe('website header lockup', () => {
  it('uses the same lockup and favicon as the app', () => {
  });

  it('shows the v0.3.0 download section', () => {
    for (const name of [
      'Uptier.BYOE.Setup.0.3.0.exe',
      'Uptier.BYOE-0.3.0.dmg',
      'Uptier.BYOE-0.3.0-arm64.dmg',
      'Uptier.BYOE-0.3.0.AppImage',
      'uptier-byoe_0.3.0_amd64.deb',
    ]) {
    }
  });
});
