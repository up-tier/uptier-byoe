import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { calculateCashFlowFirstOrders } from '../src/core/rebalancing/cashFlowFirst.js';
import { createRecipe } from '../src/core/recipe/recipeBuilder.js';
import { runBacktestFromSeries, type PricePoint } from '../src/core/backtest/backtester.js';
import {
  DriftScheduler,
  isUsMarketOpenAt,
  usMarketHolidays,
} from '../src/core/scheduler/driftScheduler.js';
import { parseEtfCsv, splitCsvRecords } from '../src/core/recipe/etfMirror.js';
import { parseBrokerageCsvDetailed } from '../src/core/broker/csvFallbackAdapter.js';
import { McpOAuthProvider, getClientInfo } from '../src/core/security/mcpOAuthProvider.js';
import { startPkceLoopbackListener } from '../src/core/security/pkceLoopback.js';
import { StdioMcpSession, childEnvironment, type StdioMcpExitInfo } from '../electron/stdioMcp.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Sleeve } from '../src/core/types/sleeve.js';
import type { AssetDrift } from '../src/core/types/rebalance.js';

/**
 * Tests for the 2026-12-05 source-review fixes (F2-F10, M3, M4, S2, S3,
 * L9). Each describe block names the finding it pins.
 */

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: 'recipe-1',
    name: 'Test',
    targetWeights: [
      { symbol: 'VOO', weight: 50 },
      { symbol: 'VTI', weight: 50 },
    ],
    driftBand: { thresholdPercent: 2 },
    cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
    excludedHoldings: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    accountId: 'acc-1',
    brokerName: 'Test',
    settledCash: 0,
    unsettledCash: 0,
    cashSweeps: [],
    positions: [
      { symbol: 'VOO', quantity: 40, lastPrice: 200, currentValue: 8000 },
      { symbol: 'VTI', quantity: 10, lastPrice: 200, currentValue: 2000 },
    ],
    totalCash: 0,
    totalInvestedEquity: 10000,
    totalAccountValue: 10000,
    lastUpdated: '2026-11-23T00:00:00.000Z',
    ...overrides,
  };
}

describe('F2: plan cash totals are recomputed after the wash-sale guard', () => {
  it('projected residual cash matches the final (post-guard) trade list', () => {
    const plan = calculateRebalancePlan(makeRecipe(), makeSnapshot(), {
      mode: 'full',
      washSale: {
        asOfDate: '2026-11-23T00:00:00.000Z',
        taxLots: [{ symbol: 'VOO', quantity: 40, costBasisPerShare: 250 }],
        recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-13T00:00:00.000Z' }],
      },
    });
    // The guard blocked the VOO loss sale, so the final trade list is
    // what the cash totals must describe.
    expect(plan.sellOrders.map((t) => t.symbol)).not.toContain('VOO');
    const sellTotal = plan.sellOrders.reduce((sum, t) => sum + t.notionalValue, 0);
    const buyTotal = plan.buyOrders.reduce((sum, t) => sum + t.notionalValue, 0);
    // availableCash in this fixture is max(0, totalCash - reserve) = max(0, 0 - 100) = 0.
    expect(plan.availableCashToDeploy).toBeCloseTo(Math.round(sellTotal * 100) / 100, 2);
    expect(plan.projectedResidualCash).toBeCloseTo(
      Math.round((sellTotal - buyTotal + plan.reservedCashBuffer) * 100) / 100,
      2,
    );
  });
});

describe('F4: the full/tax-smart planner applies the $250k per-order cap', () => {
  it('caps a tax-smart buy at $250,000', () => {
    const recipe = makeRecipe({
      targetWeights: [{ symbol: 'AAPL', weight: 100 }],
      driftBand: { thresholdPercent: 2 },
    });
    const snapshot = makeSnapshot({
      positions: [],
      totalCash: 1_000_000,
      totalInvestedEquity: 0,
      totalAccountValue: 1_000_000,
    });
    const plan = calculateRebalancePlan(recipe, snapshot, {
      mode: 'tax-smart',
      priceLookup: { AAPL: 100 },
    });
    expect(plan.buyOrders.length).toBeGreaterThan(0);
    expect(plan.buyOrders.every((t) => t.notionalValue <= 250_000)).toBe(true);
    expect(plan.buyOrders[0].notionalValue).toBe(250_000);
  });

  it('caps a full-rebalance sell at $250,000', () => {
    const recipe = makeRecipe({
      targetWeights: [
        { symbol: 'AAPL', weight: 10 },
        { symbol: 'MSFT', weight: 90 },
      ],
      driftBand: { thresholdPercent: 2 },
    });
    const snapshot = makeSnapshot({
      positions: [
        { symbol: 'AAPL', quantity: 6000, lastPrice: 100, currentValue: 600_000 },
        { symbol: 'MSFT', quantity: 4000, lastPrice: 100, currentValue: 400_000 },
      ],
      totalCash: 0,
      totalInvestedEquity: 1_000_000,
      totalAccountValue: 1_000_000,
    });
    const plan = calculateRebalancePlan(recipe, snapshot, { mode: 'full' });
    const aaplSell = plan.sellOrders.find((t) => t.symbol === 'AAPL');
    expect(aaplSell).toBeDefined();
    expect(aaplSell?.notionalValue).toBe(250_000);
  });
});

describe('F7: duplicate snapshot positions are summed, not overwritten', () => {
  it('sums two positions of the same symbol', () => {
    const recipe = makeRecipe({ targetWeights: [{ symbol: 'AAPL', weight: 100 }] });
    const snapshot = makeSnapshot({
      positions: [
        { symbol: 'AAPL', quantity: 10, lastPrice: 100, currentValue: 1000 },
        { symbol: 'AAPL', quantity: 5, lastPrice: 100, currentValue: 500 },
      ],
      totalCash: 0,
      totalInvestedEquity: 1500,
      totalAccountValue: 1500,
    });
    const plan = calculateRebalancePlan(recipe, snapshot, { mode: 'full' });
    const drift = plan.drifts.find((d) => d.symbol === 'AAPL');
    expect(drift?.currentValue).toBe(1500);
    expect(drift?.currentQuantity).toBe(15);
  });

  it('createRecipe matches excluded holdings case-insensitively', () => {
    const recipe = createRecipe('Case Test', [{ symbol: 'VOO', weight: 100 }], {
      excludedHoldings: ['voo'],
    });
    expect(recipe.targetWeights[0].isExcluded).toBe(true);
    expect(recipe.targetWeights[0].weight).toBe(0);
  });
});

describe('F9/F7: backtester date sorting, excluded legs, duplicate symbols', () => {
  const recipe: Recipe = makeRecipe({
    targetWeights: [
      { symbol: 'AAA', weight: 50 },
      { symbol: 'BBB', weight: 50 },
    ],
  });

  it('picks the latest point in each month even when the series is unsorted', () => {
    const series = new Map<string, PricePoint[]>([
      [
        'AAA',
        [
          { date: '2026-01-30', close: 100 },
          { date: '2026-02-27', close: 120 },
          { date: '2026-01-05', close: 50 },
          { date: '2026-02-02', close: 110 },
        ],
      ],
      [
        'BBB',
        [
          { date: '2026-01-30', close: 100 },
          { date: '2026-02-27', close: 100 },
        ],
      ],
    ]);
    const result = runBacktestFromSeries(
      recipe,
      { start: '2026-01-01', end: '2026-02-28', benchmarks: [], rebalance: 'none' },
      series,
    );
    // AAA month-end closes are 100 (Jan) and 120 (Feb): $5,000 -> $6,000.
    // BBB is flat: $5,000. Total $11,000. Array-order month-end picks
    // would have used 50/110 and produced a different total.
    expect(result.series[0].finalValue).toBeCloseTo(11_000, 6);
  });

  it('does not invest an excluded leg; its weight stays in cash', () => {
    const excludedRecipe: Recipe = makeRecipe({
      targetWeights: [
        { symbol: 'AAA', weight: 50, isExcluded: true },
        { symbol: 'BBB', weight: 50 },
      ],
    });
    const series = new Map<string, PricePoint[]>([
      [
        'AAA',
        [
          { date: '2026-01-30', close: 100 },
          { date: '2026-02-27', close: 200 },
        ],
      ],
      [
        'BBB',
        [
          { date: '2026-01-30', close: 100 },
          { date: '2026-02-27', close: 100 },
        ],
      ],
    ]);
    const result = runBacktestFromSeries(
      excludedRecipe,
      { start: '2026-01-01', end: '2026-02-28', benchmarks: [], rebalance: 'none' },
      series,
    );
    // AAA doubled but is excluded: $5,000 stays cash, BBB stays $5,000.
    expect(result.series[0].finalValue).toBeCloseTo(10_000, 6);
  });

  it('throws on duplicate symbols instead of silently dropping a leg', () => {
    const dupRecipe: Recipe = makeRecipe({
      targetWeights: [
        { symbol: 'AAA', weight: 50 },
        { symbol: 'aaa', weight: 50 },
      ],
    });
    const series = new Map<string, PricePoint[]>([
      [
        'AAA',
        [
          { date: '2026-01-30', close: 100 },
          { date: '2026-02-27', close: 100 },
        ],
      ],
    ]);
    expect(() =>
      runBacktestFromSeries(
        dupRecipe,
        { start: '2026-01-01', end: '2026-02-28', benchmarks: [] },
        series,
      ),
    ).toThrow(/Duplicate symbols/);
  });
});

describe('F10: cash-flow-first fractional flag and order IDs', () => {
  function drift(overrides: Partial<AssetDrift>): AssetDrift {
    return {
      symbol: 'AAA',
      targetWeight: 10,
      actualWeight: 0,
      driftPercent: -10,
      targetValue: 1000,
      currentValue: 0,
      deltaValue: 1000,
      exceedsThreshold: true,
      currentQuantity: 0,
      lastPrice: 100,
      isExcluded: false,
      ...overrides,
    };
  }

  it('stamps isFractional from the actual share count', () => {
    const whole = calculateCashFlowFirstOrders({
      drifts: [drift({})],
      prices: new Map([['AAA', 100]]),
      availableCash: 1000,
      reservedCashBuffer: 0,
      totalAccountValue: 10000,
      driftThreshold: 5,
      supportsFractional: true,
    });
    expect(whole.buyOrders[0].shares).toBe(10);
    expect(whole.buyOrders[0].isFractional).toBe(false);
    expect(whole.buyOrders[0].id).toMatch(/^trade-AAA-buy-\d+-[a-z0-9]+$/);

    const fractional = calculateCashFlowFirstOrders({
      drifts: [drift({})],
      prices: new Map([['AAA', 300]]),
      availableCash: 1000,
      reservedCashBuffer: 0,
      totalAccountValue: 10000,
      driftThreshold: 5,
      supportsFractional: true,
    });
    expect(Number.isInteger(fractional.buyOrders[0].shares)).toBe(false);
    expect(fractional.buyOrders[0].isFractional).toBe(true);
  });
});

describe('F3: US market gate in America/New_York, with holidays', () => {
  it('computes the 2026 holiday calendar from the NYSE rules', () => {
    const holidays = usMarketHolidays(2026);
    expect(holidays.has('2026-01-01')).toBe(true); // New Year's Day
    expect(holidays.has('2026-04-03')).toBe(true); // Good Friday
    expect(holidays.has('2026-07-03')).toBe(true); // Jul 4 is a Saturday: observed Friday
    expect(holidays.has('2026-11-26')).toBe(true); // Thanksgiving
    expect(holidays.has('2026-12-25')).toBe(true); // Christmas
    expect(holidays.has('2026-11-27')).toBe(false); // Day after Thanksgiving is a market day
  });

  it('opens at 9:30 ET, not 9:00, whatever the local clock says', () => {
    // Monday 2026-12-07: 14:00 UTC is 09:00 EST — before the open.
    expect(isUsMarketOpenAt(new Date('2026-12-07T14:00:00Z'))).toBe(false);
    // 14:30 UTC is 09:30 EST — the open.
    expect(isUsMarketOpenAt(new Date('2026-12-07T14:30:00Z'))).toBe(true);
    // 15:00 UTC is 10:00 EST — inside hours (it is 07:00 in Los Angeles:
    // a local-clock gate would have said "closed" until 9:00 PT).
    expect(isUsMarketOpenAt(new Date('2026-12-07T15:00:00Z'))).toBe(true);
    // 21:00 UTC is 16:00 EST — the close.
    expect(isUsMarketOpenAt(new Date('2026-12-07T21:00:00Z'))).toBe(false);
    // Saturday and Thanksgiving are never open.
    expect(isUsMarketOpenAt(new Date('2026-12-05T15:00:00Z'))).toBe(false);
    expect(isUsMarketOpenAt(new Date('2026-11-26T15:00:00Z'))).toBe(false);
  });

  it('gates triggerScan on ET market hours', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-07T14:00:00Z')); // Mon 09:00 EST
      const scheduler = new DriftScheduler({
        enabled: true,
        frequency: 'daily',
        marketDaysOnly: false,
        marketHoursOnly: true,
      });
      const breaching = makeSnapshot({
        positions: [
          { symbol: 'VOO', quantity: 48, lastPrice: 200, currentValue: 9600 },
          { symbol: 'VTI', quantity: 2, lastPrice: 200, currentValue: 400 },
        ],
      });
      expect(scheduler.triggerScan([makeRecipe()], [breaching])).toEqual([]);
      vi.setSystemTime(new Date('2026-12-07T15:00:00Z')); // Mon 10:00 EST
      expect(scheduler.triggerScan([makeRecipe()], [breaching])).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('scans only recipe x snapshot pairs assigned through sleeves', () => {
    const scheduler = new DriftScheduler({
      enabled: true,
      frequency: 'daily',
      marketDaysOnly: false,
      marketHoursOnly: false,
    });
    const recipe = makeRecipe();
    const breachingFor = (accountId: string, brokerName: string): AccountSnapshot =>
      makeSnapshot({
        accountId,
        brokerName,
        positions: [
          { symbol: 'VOO', quantity: 48, lastPrice: 200, currentValue: 9600 },
          { symbol: 'VTI', quantity: 2, lastPrice: 200, currentValue: 400 },
        ],
      });
    const snap1 = breachingFor('acc-1', 'Broker One');
    const snap2 = breachingFor('acc-2', 'Broker Two');
    const sleeve: Sleeve = {
      id: 'sleeve-1',
      name: 'Sleeve',
      accountId: 'acc-2',
      brokerIds: ['acc-2'],
      recipeId: 'recipe-1',
      targetWeights: recipe.targetWeights,
      allocationPercent: 100,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    // No sleeve information: every pair is scanned (legacy behaviour).
    expect(scheduler.triggerScan([recipe], [snap1, snap2])).toHaveLength(2);
    // With sleeves: only the assigned broker's snapshot is scanned.
    const assigned = scheduler.triggerScan([recipe], [snap1, snap2], 'tax-smart', [sleeve]);
    expect(assigned).toHaveLength(1);
    expect(assigned[0].brokerName).toBe('Broker Two');
    // A recipe no sleeve assigns is not scanned at all.
    const other = makeRecipe({ id: 'recipe-2', name: 'Unassigned' });
    expect(scheduler.triggerScan([other], [snap1], 'tax-smart', [sleeve])).toEqual([]);
  });
});

describe('L9: quote-aware CSV record splitting', () => {
  it('does not split a record on a newline inside a quoted field', () => {
    const records = splitCsvRecords('a,b\n"x\ny",2\nc,d');
    expect(records).toEqual(['a,b', '"x\ny",2', 'c,d']);
  });

  it('parses an ETF CSV whose quoted names contain newlines', () => {
    const holdings = parseEtfCsv(
      'Ticker,Name,Weight (%)\nAAPL,"Apple\nInc.",7.5\nMSFT,Microsoft,92.5',
    );
    expect(holdings.map((h) => h.symbol)).toEqual(['AAPL', 'MSFT']);
    expect(holdings[0].name).toContain('Apple');
    expect(holdings[0].weight).toBeCloseTo(7.5);
  });

  it('parses a brokerage CSV whose quoted description contains a newline', () => {
    const csv = [
      'Symbol,Description,Quantity,Last Price,Current Value',
      'AAPL,"Apple\nInc.",10,200,2000',
      'MSFT,Microsoft,5,400,2000',
    ].join('\n');
    const result = parseBrokerageCsvDetailed(csv);
    expect(result.items[0]?.positions.map((p) => p.symbol)).toEqual(['AAPL', 'MSFT']);
  });
});

describe('M3/L4: OAuth client info and PKCE verifier live in the secure vault', () => {
  const serverUrl = 'https://broker.example/mcp';

  function installFakeWindow(vaultFailsFor?: string) {
    const vault = new Map<string, string>();
    const store = new Map<string, string>();
    const localStorage = {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key);
      }),
    };
    const byoeApi = {
      isEncryptionAvailable: true,
      secureVaultSet: vi.fn(async (key: string, value: string) => {
        if (key === vaultFailsFor) throw new Error('vault unavailable');
        vault.set(key, value);
      }),
      secureVaultGet: vi.fn(async (key: string) => vault.get(key) ?? null),
      secureVaultDelete: vi.fn(async (key: string) => {
        vault.delete(key);
      }),
      startMcpOAuthLoopback: vi.fn(async () => ({ port: 4321 })),
      updateMcpOAuthState: vi.fn(async () => {}),
      waitForOAuthCode: vi.fn(async () => 'code'),
      openExternal: vi.fn(async () => {}),
    };
    vi.stubGlobal('window', { byoeApi, localStorage });
    return { vault, store, localStorage, byoeApi };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stores client information in the vault, never in localStorage', async () => {
    const { vault, localStorage } = installFakeWindow();
    const provider = new McpOAuthProvider(serverUrl);
    await provider.saveClientInformation({
      client_id: 'client-123',
      client_secret: 'shh',
      redirect_uris: ['http://127.0.0.1:4321/callback'],
    } as never);
    expect(vault.get(`mcp-client:${serverUrl}`)).toContain('client-123');
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it('stores the PKCE verifier in the vault and reads it back', async () => {
    const { vault, localStorage } = installFakeWindow();
    const provider = new McpOAuthProvider(serverUrl);
    await provider.saveCodeVerifier('verifier-abc');
    expect(vault.get(`mcp-verifier:${serverUrl}`)).toBe('verifier-abc');
    expect(localStorage.setItem).not.toHaveBeenCalled();
    await expect(provider.codeVerifier()).resolves.toBe('verifier-abc');
  });

  it('migrates a legacy localStorage verifier into the vault on read', async () => {
    const { vault, store, localStorage } = installFakeWindow();
    store.set(`uptier-mcp-verifier:${serverUrl}`, 'legacy-verifier');
    const provider = new McpOAuthProvider(serverUrl);
    await expect(provider.codeVerifier()).resolves.toBe('legacy-verifier');
    expect(vault.get(`mcp-verifier:${serverUrl}`)).toBe('legacy-verifier');
    expect(localStorage.removeItem).toHaveBeenCalledWith(`uptier-mcp-verifier:${serverUrl}`);
  });

  it('migrates legacy client information on getClientInfo', async () => {
    const { vault, store } = installFakeWindow();
    store.set(`uptier-mcp-client:${serverUrl}`, JSON.stringify({ client_id: 'legacy-1' }));
    const info = await getClientInfo(serverUrl);
    expect(info?.client_id).toBe('legacy-1');
    expect(vault.get(`mcp-client:${serverUrl}`)).toContain('legacy-1');
    expect(store.has(`uptier-mcp-client:${serverUrl}`)).toBe(false);
  });

  it('surfaces a vault failure in saveTokens instead of swallowing it', async () => {
    installFakeWindow(`mcp-tokens:${serverUrl}`);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const provider = new McpOAuthProvider(serverUrl);
    await provider.saveTokens({ access_token: 'tok', token_type: 'Bearer' } as never);
    expect(errorSpy).toHaveBeenCalled();
    // The session stays usable from the in-memory copy.
    await expect(provider.tokens()).resolves.toMatchObject({ access_token: 'tok' });
  });
});

describe('M4: the PKCE loopback rejects callbacks while no state is set', () => {
  it('fails closed on a null expected state, then accepts the set state', async () => {
    const listener = await startPkceLoopbackListener(null);
    try {
      const first = listener.waitForCode();
      const firstOutcome = expect(first).rejects.toThrow(/State mismatch/);
      const bad = await fetch(
        `http://127.0.0.1:${listener.port}/callback?code=x&state=anything`,
      );
      expect(bad.status).toBe(400);
      await firstOutcome;

      listener.setExpectedState('expected-state-123');
      const second = listener.waitForCode();
      const ok = await fetch(
        `http://127.0.0.1:${listener.port}/callback?code=the-code&state=expected-state-123`,
      );
      expect(ok.status).toBe(200);
      await expect(second).resolves.toBe('the-code');
    } finally {
      listener.close();
    }
  });
});

describe('S3: stdio children do not inherit secret-like environment variables', () => {
  it('strips inherited secrets but keeps explicit server env', () => {
    const env = childEnvironment(
      {
        PATH: '/usr/bin',
        NORMAL_VAR: 'keep',
        GITHUB_TOKEN: 'inherited-token',
        AWS_SECRET_ACCESS_KEY: 'inherited-secret',
        MY_API_KEY: 'inherited-key',
        SSH_AUTH_SOCK: '/tmp/agent.sock',
      },
      { GITHUB_TOKEN: 'explicit-token', PLAIN: 'value' },
    );
    expect(env.PATH).toBe('/usr/bin');
    expect(env.NORMAL_VAR).toBe('keep');
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.MY_API_KEY).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBe('explicit-token');
    expect(env.PLAIN).toBe('value');
  });
});

describe('S2: stderr scrubbing survives chunk boundaries', () => {
  it('redacts a secret written to stderr in two chunks', async () => {
    const secret = 'chunk-boundary-secret-98765';
    const fixture = join(process.cwd(), 'tests/fixtures/leak-stderr-split.mjs');
    const exitInfo = await new Promise<StdioMcpExitInfo>((resolve, reject) => {
      const session = new StdioMcpSession(
        { command: 'node', args: [fixture], env: { MY_SECRET: secret } },
        {
          onStdout: () => undefined,
          onExit: (info) => resolve(info),
          onError: (error) => reject(error),
        },
      );
      session.start().catch(reject);
    });
    expect(exitInfo.stderr).toContain('[redacted]');
    expect(exitInfo.stderr).not.toContain(secret);
  });
});
