import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_ACCOUNT_ID,
  DEMO_ACCOUNT_LABEL,
  DEMO_BANNER_TEXT,
  DEMO_CAVEATS,
  DEMO_DISABLED_MESSAGE,
  DEMO_RECIPE_ID,
  createDemoAccount,
  createDemoRecipe,
  createDemoSnapshot,
  demoDisabledMessage,
  getDemoAppStateData,
  getDemoBrokerAccounts,
  isDemoMode,
} from '../src/core/demo.js';
import { LocalStoreManager } from '../src/core/storage/localStore.js';

describe('isDemoMode', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('is true when VITE_DEMO_MODE is set to true', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    expect(isDemoMode()).toBe(true);
  });

  it('is false with no demo signal', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    expect(isDemoMode()).toBe(false);
  });


  it('is false on the /byoe product page', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    vi.stubGlobal('window', { location: { pathname: '/byoe', search: '' } });
    expect(isDemoMode()).toBe(false);
  });

  it('is true with ?demo=1', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    vi.stubGlobal('window', { location: { pathname: '/', search: '?demo=1' } });
    expect(isDemoMode()).toBe(true);
  });

  it('is false on other paths', () => {
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    vi.stubGlobal('window', { location: { pathname: '/dashboard', search: '' } });
    expect(isDemoMode()).toBe(false);
  });
});

describe('demo banner copy', () => {
  it('states there are no real data connections, accounts or orders', () => {
    expect(DEMO_BANNER_TEXT).toContain('purely a demo');
    expect(DEMO_BANNER_TEXT).toContain('no real data connections');
    expect(DEMO_BANNER_TEXT).toContain('no real accounts');
    expect(DEMO_BANNER_TEXT).toContain('no real orders');
    expect(DEMO_BANNER_TEXT).toContain('sample/demo data');
  });

  it('lists the demo caveats', () => {
    expect(DEMO_CAVEATS).toHaveLength(4);
    const caveats = DEMO_CAVEATS.join(' ');
    expect(caveats).toContain('Nothing you enter is saved or sent anywhere.');
    expect(caveats).toContain('disabled in demo mode');
    expect(caveats).toContain('sample data');
    expect(caveats).toContain('fake');
  });

  it('labels the demo account as fake', () => {
    expect(DEMO_ACCOUNT_LABEL).toContain('$10,000');
    expect(DEMO_ACCOUNT_LABEL).toContain('fake');
    expect(DEMO_ACCOUNT_LABEL).toContain('sample data only');
  });

  it('explains a disabled action by name', () => {
    expect(demoDisabledMessage('Connect a broker')).toContain('Connect a broker');
    expect(demoDisabledMessage('Connect a broker')).toContain('demo');
    expect(DEMO_DISABLED_MESSAGE).toContain('no broker connections and no orders');
  });
});

describe('demo recipe', () => {
  it('targets weights that sum to 100', () => {
    const recipe = createDemoRecipe();
    expect(recipe.id).toBe(DEMO_RECIPE_ID);
    expect(recipe.name).toBe('Demo Balanced 60/40');
    expect(recipe.targetWeights.reduce((sum, weight) => sum + weight.weight, 0)).toBe(100);
    expect(recipe.targetWeights.map((weight) => weight.symbol)).toEqual(['VTI', 'VXUS', 'BND', 'BNDX']);
    expect(recipe.driftBand.thresholdPercent).toBe(5);
  });
});

describe('demo account and snapshot', () => {
  it('is a clearly labelled fake $10,000 account with no trading capability', () => {
    const account = createDemoAccount();
    expect(account.id).toBe(DEMO_ACCOUNT_ID);
    expect(account.name).toBe('TickerInside demo account — $10,000 (fake, sample data only)');
    expect(account.type).toBe('csv-fallback');
    expect(account.notes ?? '').toContain('Demo account — $10,000 (fake, sample data only)');
    expect(account.notes ?? '').toContain('no trading is ever attempted');
  });

  it('totals exactly $10,000 of sample holdings plus cash', () => {
    const snapshot = createDemoSnapshot();
    expect(snapshot.accountId).toBe(DEMO_ACCOUNT_ID);
    expect(snapshot.totalAccountValue).toBe(10000);
    expect(snapshot.totalCash).toBe(929);
    expect(snapshot.totalInvestedEquity).toBe(9071);
    expect(snapshot.totalCash + snapshot.totalInvestedEquity).toBe(snapshot.totalAccountValue);
    const invested = snapshot.positions.reduce((sum, position) => sum + position.currentValue, 0);
    expect(invested).toBeCloseTo(9071, 2);
    expect(snapshot.positions.map((position) => position.symbol)).toContain('AAPL');
  });
});

describe('demo data sources', () => {
  it('has no TickerInside broker entry — only the fake sample account', () => {
    const accounts = getDemoBrokerAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts.some((account) => account.id === 'tickerinside')).toBe(false);
    expect(accounts.some((account) => account.purpose === 'data-source')).toBe(false);
    expect(accounts.some((account) => account.purpose === 'broker')).toBe(false);
    expect(accounts.find((account) => account.id === DEMO_ACCOUNT_ID)?.type).toBe('csv-fallback');
  });

  it('returns fresh demo state on every call', () => {
    const first = getDemoAppStateData();
    const second = getDemoAppStateData();
    expect(first).not.toBe(second);
    expect(first.recipes).not.toBe(second.recipes);
    expect(first.activeRecipeId).toBe(DEMO_RECIPE_ID);
    expect(first.activeBrokerId).toBe(DEMO_ACCOUNT_ID);
    expect(first.recipes[0]?.id).toBe(DEMO_RECIPE_ID);
    expect(first.snapshots[DEMO_ACCOUNT_ID]?.totalAccountValue).toBe(10000);
  });
});

describe('demo local storage', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('loadState returns the demo recipe, account and snapshot', () => {
    const state = LocalStoreManager.loadState();
    expect(state.recipes.map((recipe) => recipe.id)).toContain(DEMO_RECIPE_ID);
    expect(state.activeRecipeId).toBe(DEMO_RECIPE_ID);
    expect(state.brokerAccounts.map((broker) => broker.id)).not.toContain('tickerinside');
    expect(state.brokerAccounts.map((broker) => broker.id)).toContain(DEMO_ACCOUNT_ID);
    expect(state.activeBrokerId).toBe(DEMO_ACCOUNT_ID);
    expect(state.snapshots[DEMO_ACCOUNT_ID]?.totalAccountValue).toBe(10000);
  });

  it('saveState writes nothing in demo mode', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem,
      removeItem: vi.fn(),
    });
    LocalStoreManager.saveState(LocalStoreManager.loadState());
    expect(setItem).not.toHaveBeenCalled();
  });
});
