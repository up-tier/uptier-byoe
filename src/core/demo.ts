// Public demo mode for the BYOE web app served at /demo.
//
// Demo mode is read-only sample data: no real data connections, no real
// accounts, no real orders, no sign-in and no keys. TickerInside (the
// built-in holdings data source) is not connected in the demo either,
// and it is not a broker entry here any more than in the real app. The
// demo portfolio is a fake $10,000 TickerInside account whose prices and
// holdings are sample data. Nothing entered in demo mode is saved or sent
// anywhere: persistence is disabled while demo mode is active.
import type { BrokerConnectionConfig } from './types/broker.js';
import type { AccountSnapshot } from './types/portfolio.js';
import type { Recipe } from './types/recipe.js';

export const DEMO_BANNER_TEXT =
  'This is purely a demo — no real data connections, no real accounts, no real orders. Data shown is sample/demo data.';

export const DEMO_CAVEATS: readonly string[] = [
  'Nothing you enter is saved or sent anywhere.',
  'Broker connect and order features are disabled in demo mode.',
  'Prices and holdings are sample data.',
  'The demo account is fake: TickerInside has no trading capability, and no trading is ever attempted on it.',
];

export const DEMO_DISABLED_MESSAGE =
  'Disabled in demo mode: this demo uses sample data only — no broker connections and no orders.';

export function demoDisabledMessage(action: string): string {
  return `Disabled in demo mode: ${action} is not available in the public demo. The demo uses sample data only — no broker connections and no orders.`;
}

export const DEMO_ACCOUNT_ID = 'tickerinside-demo-account';
export const DEMO_RECIPE_ID = 'demo-balanced-60-40';
export const DEMO_ACCOUNT_LABEL =
  'Demo account — $10,000 (fake, sample data only)';
/** Fixed sample timestamp for every demo figure, so the demo is deterministic. */
const DEMO_SNAPSHOT_UPDATED_AT = '2026-12-04T21:00:00.000Z';

/**
 * True when the app runs as the public demo: either the demo web build
 * (VITE_DEMO_MODE=true baked in at build time) or any page served under
 * /demo (or with ?demo=1, for local preview). Checked at call time so tests
 * can enable demo mode with a stubbed environment (VITE_DEMO_MODE via import.meta.env or process.env) or a stubbed /demo path.
 */
export function isDemoMode(): boolean {
  const env = (
    import.meta as unknown as {
      env?: Record<string, string | boolean | undefined>;
    }
  ).env; const processEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (env?.VITE_DEMO_MODE === 'true' || env?.VITE_DEMO_MODE === true || processEnv?.VITE_DEMO_MODE === 'true') {
    return true;
  }
  if (typeof window !== 'undefined' && window.location) {
    try {
      const { search } = window.location;
      if (new URLSearchParams(search).get('demo') === '1') return true;
    } catch {
      // A location that cannot be read is not demo mode.
    }
  }
  return false;
}

/**
 * localStorage key remembering that the visitor dismissed the demo banner.
 * The dismissal persists across reloads in the demo; while the banner is
 * closed, DemoBanner shows a small persistent "Demo" badge instead, so the
 * demo stays clearly labelled.
 */
export const DEMO_BANNER_DISMISSED_KEY = 'uptier-demo-banner-dismissed';

export function isDemoBannerDismissed(): boolean {
  try {
    return localStorage.getItem(DEMO_BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDemoBannerDismissed(dismissed: boolean): void {
  try {
    if (dismissed) {
      localStorage.setItem(DEMO_BANNER_DISMISSED_KEY, '1');
    } else {
      localStorage.removeItem(DEMO_BANNER_DISMISSED_KEY);
    }
  } catch {
    // Dismissal is best-effort when storage is unavailable; the banner
    // simply shows again on the next load.
  }
}

/** Sample recipe for the demo: a plain 60/40-style target allocation. */
export function createDemoRecipe(): Recipe {
  return {
    id: DEMO_RECIPE_ID,
    name: 'Demo Balanced 60/40',
    description:
      'Sample recipe for the public demo. Not a recommendation; all figures are sample data.',
    targetWeights: [
      { symbol: 'VTI', name: 'Vanguard Total Stock Market ETF', weight: 36 },
      {
        symbol: 'VXUS',
        name: 'Vanguard Total International Stock ETF',
        weight: 24,
      },
      { symbol: 'BND', name: 'Vanguard Total Bond Market ETF', weight: 28 },
      {
        symbol: 'BNDX',
        name: 'Vanguard Total International Bond ETF',
        weight: 12,
      },
    ],
    driftBand: { thresholdPercent: 5 },
    cashBuffer: { reservePercent: 2 },
    excludedHoldings: [],
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  };
}

/**
 * The demo's only account: a fake $10,000 TickerInside account. It is a
 * sample holdings snapshot (csv-fallback), not a broker connection —
 * TickerInside has no trading capability, so no trading is ever attempted
 * on it.
 */
export function createDemoAccount(): BrokerConnectionConfig {
  return {
    id: DEMO_ACCOUNT_ID,
    name: 'TickerInside demo account — $10,000 (fake, sample data only)',
    type: 'csv-fallback',
    supportsFractional: false,
    isActive: true,
    lastConnected: DEMO_SNAPSHOT_UPDATED_AT,
    notes:
      'Demo account — $10,000 (fake, sample data only). TickerInside has no trading capability; no trading is ever attempted on this account.',
  };
}

/** Sample holdings totalling exactly $10,000 (invested $9,071 + cash $929). */
export function createDemoSnapshot(): AccountSnapshot {
  return {
    accountId: DEMO_ACCOUNT_ID,
    brokerName: 'TickerInside demo account (fake)',
    accountType: 'Taxable',
    settledCash: 929,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [
      {
        symbol: 'VTI',
        quantity: 12,
        lastPrice: 312.45,
        currentValue: 3749.4,
        costBasis: 280,
        unrealizedGainLoss: 389.4,
        unrealizedGainLossPercent: 11.59,
      },
      {
        symbol: 'VXUS',
        quantity: 30,
        lastPrice: 68.2,
        currentValue: 2046,
        costBasis: 62.5,
        unrealizedGainLoss: 171,
        unrealizedGainLossPercent: 9.12,
      },
      {
        symbol: 'BND',
        quantity: 30,
        lastPrice: 74.1,
        currentValue: 2223,
        costBasis: 76,
        unrealizedGainLoss: -57,
        unrealizedGainLossPercent: -2.5,
      },
      {
        symbol: 'BNDX',
        quantity: 15,
        lastPrice: 52.3,
        currentValue: 784.5,
        costBasis: 54,
        unrealizedGainLoss: -25.5,
        unrealizedGainLossPercent: -3.15,
      },
      {
        symbol: 'AAPL',
        quantity: 1,
        lastPrice: 268.1,
        currentValue: 268.1,
        costBasis: 210,
        unrealizedGainLoss: 58.1,
        unrealizedGainLossPercent: 27.67,
      },
    ],
    totalCash: 929,
    totalInvestedEquity: 9071,
    totalAccountValue: 10000,
    lastUpdated: DEMO_SNAPSHOT_UPDATED_AT,
  };
}

/** The demo's only account is the fake sample account. TickerInside
 * itself is a built-in data source, not a broker entry, in the demo
 * just as in the real app. */
export function getDemoBrokerAccounts(): BrokerConnectionConfig[] {
  return [createDemoAccount()];
}

export interface DemoAppStateData {
  recipes: Recipe[];
  activeRecipeId: string;
  brokerAccounts: BrokerConnectionConfig[];
  activeBrokerId: string;
  snapshots: Record<string, AccountSnapshot>;
}

/** Fresh demo state (new objects on every call) for the local store. */
export function getDemoAppStateData(): DemoAppStateData {
  const account = createDemoAccount();
  return {
    recipes: [createDemoRecipe()],
    activeRecipeId: DEMO_RECIPE_ID,
    brokerAccounts: [account],
    activeBrokerId: account.id,
    snapshots: { [account.id]: createDemoSnapshot() },
  };
}
