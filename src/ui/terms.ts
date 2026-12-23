// Terms of Use for uptier BYOE.
//
// The text here is the same core text shown on the website (/terms) and in
// the installer's license page (build/LICENSE-TERMS.txt). Keep the sentences
// in sync across all three surfaces - tests/terms.test.ts checks that the
// key sentences appear verbatim in each one.
//
// Version 1, 30 November 2026. Written in plain language; this is a
// disclaimer, not legal advice, and it has not been reviewed by a lawyer.

export const TERMS_VERSION = 1;

export const TERMS_LAST_UPDATED = '2026-11-30';

export const TERMS_LAST_UPDATED_DISPLAY = '30 November 2026';

export interface TermsSection {
  heading: string;
  body: string;
}

export const TERMS_INTRO =
  'These terms are written in plain language. They are not legal advice, and they have not been reviewed by a lawyer. If you do not agree with them, do not install or use the software.';

export const TERMS_SECTIONS: TermsSection[] = [
  {
    heading: '1. What this software is',
    body: 'uptier BYOE ("Bring Your Own ETF") is a local-first tool for building and rebalancing your own stock baskets. It is not investment advice, not a broker, and not a financial advisor. Nothing in the software, on uptier.com, or in anything the software produces is a recommendation to buy or sell any security.',
  },
  {
    heading: '2. You trade at your own risk',
    body: 'You are solely responsible for your orders, your positions, your losses, and your tax consequences. Trading stocks and ETFs involves risk, including the risk of losing money. Past performance - of any basket, backtest, or strategy the software shows - does not guarantee future results.',
  },
  {
    heading: '3. No warranty; no liability',
    body: 'The software is provided "as is", without warranty of any kind. To the fullest extent allowed by law, uptier and its author are not liable for any losses, damages, or errors - including software bugs, price-data errors, and errors by your broker or by any broker or MCP service connected to the software.',
  },
  {
    heading: '4. Check every order',
    body: 'You are responsible for checking every order before you place it: the security, the quantity, the price, and the account. Dry-run (paper) mode and order confirmations help you catch mistakes. They do not guarantee an outcome.',
  },
  {
    heading: '5. Your credentials stay on your device',
    body: "Your brokerage credentials and tokens stay on your device. You are responsible for keeping your device and your accounts secure - including your operating-system login, disk encryption where available, and your broker's own security settings.",
  },
  {
    heading: '6. Contact and governing law',
    body: 'Questions about these terms: contact@uptier.com. These terms are governed by the laws of the State of California, USA.',
  },
];

export const TERMS_AGREEMENT =
  'By installing or using uptier BYOE, you agree to these terms.';

const TERMS_ACCEPTED_VERSION_KEY = 'uptier-byoe:terms-accepted-version';
const TERMS_ACCEPTED_AT_KEY = 'uptier-byoe:terms-accepted-at';

function readLocalStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null;
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/** True when the user has accepted the current version of the terms. */
export function hasAcceptedTerms(): boolean {
  const storage = readLocalStorage();
  if (!storage) return false;
  try {
    return storage.getItem(TERMS_ACCEPTED_VERSION_KEY) === String(TERMS_VERSION);
  } catch {
    return false;
  }
}

/** Record that the user accepted the current version of the terms. */
export function recordTermsAcceptance(): void {
  const storage = readLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(TERMS_ACCEPTED_VERSION_KEY, String(TERMS_VERSION));
    storage.setItem(TERMS_ACCEPTED_AT_KEY, new Date().toISOString());
  } catch (error) {
    console.error('[byoe] Failed to record terms acceptance:', error);
  }
}

/** ISO timestamp of the user's acceptance, or null when not accepted. */
export function getTermsAcceptedAt(): string | null {
  const storage = readLocalStorage();
  if (!storage) return null;
  try {
    return storage.getItem(TERMS_ACCEPTED_AT_KEY);
  } catch {
    return null;
  }
}