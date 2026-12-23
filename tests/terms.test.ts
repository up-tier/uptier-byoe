import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import {
  TERMS_VERSION,
  TERMS_LAST_UPDATED,
  getTermsAcceptedAt,
  hasAcceptedTerms,
  recordTermsAcceptance,
} from '../src/ui/terms.js';

// Key sentences that must appear verbatim in every surface that shows the
// Terms of Use: the app (src/ui/terms.ts), the website
// (build/LICENSE-TERMS.txt).
const KEY_SENTENCES = [
  'is a local-first tool for building and rebalancing your own stock baskets',
  'It is not investment advice, not a broker, and not a financial advisor',
  'You are solely responsible for your orders, your positions, your losses, and your tax consequences',
  'The software is provided "as is", without warranty of any kind',
  'You are responsible for checking every order before you place it',
  'Your brokerage credentials and tokens stay on your device',
  'contact@uptier.com',
  'governed by the laws of the State of California',
  'They are not legal advice, and they have not been reviewed by a lawyer',
];

const SURFACE_FILES = [
  'src/ui/terms.ts',
  'build/LICENSE-TERMS.txt',
];

function readRepoFile(relativePath: string): string {
  return readFileSync(new URL('../' + relativePath, import.meta.url), 'utf-8');
}

function installLocalStorageMock(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (store.has(key) ? store.get(key) ?? null : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  });
  return store;
}

describe('Terms of Use acceptance (localStorage)', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = installLocalStorageMock();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts unaccepted', () => {
    expect(TERMS_VERSION).toBe(1);
    expect(TERMS_LAST_UPDATED).toBe('2026-11-30');
    expect(hasAcceptedTerms()).toBe(false);
    expect(getTermsAcceptedAt()).toBeNull();
  });

  it('records acceptance with the current version and a timestamp', () => {
    recordTermsAcceptance();
    expect(hasAcceptedTerms()).toBe(true);
    const acceptedAt = getTermsAcceptedAt();
    expect(acceptedAt).not.toBeNull();
    expect(Number.isNaN(new Date(acceptedAt ?? '').getTime())).toBe(false);
  });

  it('asks again when an older terms version was accepted', () => {
    store.set('uptier-byoe:terms-accepted-version', '0');
    store.set('uptier-byoe:terms-accepted-at', new Date().toISOString());
    expect(hasAcceptedTerms()).toBe(false);
  });

  it('does not throw when localStorage is unavailable', () => {
    vi.unstubAllGlobals();
    expect(hasAcceptedTerms()).toBe(false);
    expect(getTermsAcceptedAt()).toBeNull();
    expect(() => recordTermsAcceptance()).not.toThrow();
  });
});

describe('Terms of Use text is the same on every surface', () => {
  for (const file of SURFACE_FILES) {
    it(file + ' contains every key sentence', () => {
      const text = readRepoFile(file);
      for (const sentence of KEY_SENTENCES) {
        expect(text).toContain(sentence);
      }
    });
  }

  it('the installer license is wired into electron-builder for Windows and macOS', () => {
    expect(existsSync(new URL('../build/LICENSE-TERMS.txt', import.meta.url))).toBe(true);
    const builder = readRepoFile('electron-builder.json5');
    expect(builder).toContain('"license": "build/LICENSE-TERMS.txt"');
    expect(builder).toContain('"nsis"');
    expect(builder).toContain('"dmg"');
  });
});

describe('Terms of Use is wired into the app', () => {
  it('App gates first run on terms acceptance', () => {
    const app = readRepoFile('src/ui/App.tsx');
    expect(app).toContain('hasAcceptedTerms()');
    expect(app).toContain('recordTermsAcceptance()');
    expect(app).toContain('<TermsAgreement');
    expect(app).toContain('mode="first-run"');
  });

  it('Settings shows the terms and the acceptance date', () => {
    const settings = readRepoFile('src/ui/views/SettingsView.tsx');
    expect(settings).toContain('Terms of Use');
    expect(settings).toContain('View Terms of Use');
    expect(settings).toContain('<TermsAgreement');
    expect(settings).toContain('mode="view"');
    expect(settings).toContain('getTermsAcceptedAt()');
  });

  it('the agreement screen requires the checkbox before agreeing', () => {
    const agreement = readRepoFile('src/ui/components/TermsAgreement.tsx');
    expect(agreement).toContain('I have read and agree to the Terms of Use.');
    expect(agreement).toContain('I agree and continue');
    expect(agreement).toContain('disabled={!agreed}');
  });
});