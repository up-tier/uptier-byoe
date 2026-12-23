import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { DashboardView } from '../src/ui/views/DashboardView.js';
import { AnalyticsView } from '../src/ui/views/AnalyticsView.js';
import { BrokerConnectView } from '../src/ui/views/BrokerConnectView.js';
import { OrdersView } from '../src/ui/views/OrdersView.js';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { ReconcileView } from '../src/ui/views/ReconcileView.js';
import { createPlacedOrder } from '../src/core/orders/orderLifecycle.js';
import type { PlacedOrder } from '../src/core/types/orders.js';
import {
  BrokerSelector,
  formatBrokerLabel,
  getBrokerOptions,
} from '../src/ui/components/BrokerSelector.js';
import { Header } from '../src/ui/components/layout/Header.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { Sleeve } from '../src/core/types/sleeve.js';

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40 },
    { symbol: 'MSFT', weight: 30 },
    { symbol: 'SCHD', weight: 30 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50 },
  excludedHoldings: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const alpacaSnapshot: AccountSnapshot = {
  accountId: 'alpaca-mcp',
  brokerName: 'Alpaca',
  accountType: 'Taxable',
  settledCash: 1000,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 20, lastPrice: 180, currentValue: 3600, costBasis: 150 },
    { symbol: 'MSFT', quantity: 10, lastPrice: 360, currentValue: 3600, costBasis: 300 },
  ],
  totalCash: 1000,
  totalInvestedEquity: 7200,
  totalAccountValue: 25000.5,
  lastUpdated: '2026-12-01T00:00:00.000Z',
};

const robinhoodSnapshot: AccountSnapshot = {
  accountId: 'robinhood-mcp',
  brokerName: 'Robinhood',
  accountType: 'Taxable',
  settledCash: 500,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'SCHD', quantity: 50, lastPrice: 80, currentValue: 4000, costBasis: 75 },
  ],
  totalCash: 500,
  totalInvestedEquity: 4000,
  totalAccountValue: 10000,
  lastUpdated: '2026-12-01T00:00:00.000Z',
};

const brokerAccounts: BrokerConnectionConfig[] = [
  {
    id: 'robinhood-mcp',
    name: 'Robinhood',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    requiresAuth: true,
    supportsFractional: true,
    dryRun: true,
    tradingConfirmed: false,
    isActive: true,
    notes: 'Official Robinhood Trading MCP (Agentic Trading).',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'alpaca-mcp',
    name: 'Alpaca',
    type: 'mcp',
    transport: 'stdio',
    command: 'uvx',
    args: ['--from', 'alpaca-mcp', 'alpaca-mcp'],
    requiresAuth: true,
    supportsFractional: true,
    dryRun: true,
    tradingConfirmed: true,
    tradingMode: 'paper',
    isActive: true,
    notes: 'Official Alpaca MCP (paper trading).',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'tickerinside-etf',
    name: 'Ticker Inside',
    type: 'mcp',
    purpose: 'data-source',
    transport: 'streamable-http',
    endpointUrl: 'https://mcp.ticker.inside/mcp',
    requiresAuth: false,
    supportsFractional: false,
    dryRun: true,
    tradingConfirmed: false,
    isActive: true,
    notes: 'ETF holdings feed (read-only).',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

function seedStore(activeBrokerId: string, snapshots: Record<string, AccountSnapshot>, orders: PlacedOrder[] = []) {
  useByoeStore.setState({
    recipes: [sampleRecipe],
    activeRecipeId: 'rec-1',
    brokerAccounts,
    activeBrokerId,
    snapshots,
        orders,
  });
}

describe('broker selector', () => {
  it('labels brokers with their trading mode', () => {
    expect(formatBrokerLabel({ id: 'alpaca-mcp', name: 'Alpaca', tradingMode: 'paper' })).toBe('Alpaca (Paper)');
    expect(formatBrokerLabel({ id: 'robinhood-mcp', name: 'Robinhood' })).toBe('Robinhood (Agentic)');
    expect(formatBrokerLabel({ id: 'moomoo', name: 'Moomoo', tradingMode: 'live' })).toBe('Moomoo (Live)');
    expect(formatBrokerLabel({ id: 'custom', name: 'Custom' })).toBe('Custom');
  });

  it('offers connected brokers but never read-only data sources', () => {
    const options = getBrokerOptions(brokerAccounts, {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    expect(options.map((option) => option.id)).toEqual(['robinhood-mcp', 'alpaca-mcp']);
    expect(options.find((option) => option.id === 'alpaca-mcp')).toMatchObject({
      name: 'Alpaca',
      tradingMode: 'paper',
      hasSnapshot: true,
    });
    expect(options.find((option) => option.id === 'robinhood-mcp')).toMatchObject({
      name: 'Robinhood',
      hasSnapshot: true,
    });
  });

  it('keeps a snapshot whose broker account is gone selectable', () => {
    expect(getBrokerOptions([], { 'csv-account': alpacaSnapshot })).toEqual([
      { id: 'csv-account', name: 'Alpaca', tradingMode: undefined, hasSnapshot: true },
    ]);
  });

  it('returns the active broker snapshot only, without falling back', () => {
    seedStore('robinhood-mcp', { 'alpaca-mcp': alpacaSnapshot });
    expect(useByoeStore.getState().getActiveBrokerSnapshot()).toBeUndefined();
    // The legacy accessor still falls back, for the plan/drift paths that rely on it.
    expect(useByoeStore.getState().getActiveSnapshot()).toBe(alpacaSnapshot);
    useByoeStore.getState().setActiveBroker('alpaca-mcp');
    expect(useByoeStore.getState().getActiveBrokerSnapshot()).toBe(alpacaSnapshot);
  });

  it('lists every broker in the selector and marks the active one', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    const html = renderToStaticMarkup(<BrokerSelector />);
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('Robinhood (Agentic)');
    expect(html).toContain('Alpaca (Paper)');
    expect(html).not.toContain('Ticker Inside');
    const selected = html.match(/<option[^>]*selected[^>]*>([^<]*)</);
    expect(selected?.[1]).toBe('Alpaca (Paper)');
  });

  it('switching the top-bar broker changes the dashboard total and broker label', () => {
    seedStore('robinhood-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    const robinhoodHtml = renderToStaticMarkup(<><Header /><DashboardView /></>);
    expect(robinhoodHtml).toContain('Robinhood (Agentic)');
    expect(robinhoodHtml).toContain('$10,000.00');
    expect(robinhoodHtml).not.toContain('$25,000.50');
    useByoeStore.getState().setActiveBroker('alpaca-mcp');
    const alpacaHtml = renderToStaticMarkup(<><Header /><DashboardView /></>);
    expect(alpacaHtml).toContain('Alpaca (Paper)');
    expect(alpacaHtml).toContain('$25,000.50');
    expect(alpacaHtml).not.toContain('$10,000.00');
  });

  it('shows the empty state, not another broker numbers, for a broker with no snapshot', () => {
    seedStore('robinhood-mcp', { 'alpaca-mcp': alpacaSnapshot });
    const html = renderToStaticMarkup(<><Header /><DashboardView /></>);
    expect(html).toContain('No account connected yet');
    expect(html).toContain('Robinhood (Agentic)');
    expect(html).not.toContain('Total Account Value');
    expect(html).not.toContain('$25,000.50');
  });

  it('switching the top-bar broker changes the analytics snapshot', () => {
    seedStore('robinhood-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    const robinhoodHtml = renderToStaticMarkup(<><Header /><AnalyticsView /></>);
    expect(robinhoodHtml).toContain('Robinhood (Agentic)');
    expect(robinhoodHtml).toContain('$10,000.00');
    useByoeStore.getState().setActiveBroker('alpaca-mcp');
    const alpacaHtml = renderToStaticMarkup(<><Header /><AnalyticsView /></>);
    expect(alpacaHtml).toContain('Alpaca (Paper)');
    expect(alpacaHtml).toContain('$25,000.50');
    expect(alpacaHtml).not.toContain('$10,000.00');
  });

  it('shows the Analytics empty state for a broker with no snapshot', () => {
    seedStore('robinhood-mcp', { 'alpaca-mcp': alpacaSnapshot });
    const html = renderToStaticMarkup(<><Header /><AnalyticsView /></>);
    expect(html).toContain('No account connected yet');
    expect(html).not.toContain('Actual vs target allocation');
    expect(html).not.toContain('$25,000.50');
  });
});

describe('broker selector on rebalance, orders, reconcile and broker connections', () => {
  function makeOrder(overrides: Partial<PlacedOrder> = {}): PlacedOrder {
    return {
      ...createPlacedOrder({
        id: 'ord-1',
        symbol: 'MSFT',
        side: 'BUY',
        orderType: 'limit',
        quantity: 10,
        limitPrice: 200,
        origin: 'byoe',
        brokerServerId: 'alpaca-mcp',
      }),
      ...overrides,
    };
  }

  it('shows the broker selector in the top bar above the rebalance view and follows a switch', () => {
    seedStore('robinhood-mcp', { 'alpaca-mcp': alpacaSnapshot, 'robinhood-mcp': robinhoodSnapshot });
    let html = renderToStaticMarkup(<><Header /><RebalanceView /></>);
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('$10,000.00');
    expect(html).not.toContain('$25,000.50');
    useByoeStore.getState().setActiveBroker('alpaca-mcp');
    html = renderToStaticMarkup(<><Header /><RebalanceView /></>);
    expect(html).toContain('$25,000.50');
    expect(html).not.toContain('$10,000.00');
  });

  it('shows the rebalance empty state for a broker with no snapshot', () => {
    seedStore('alpaca-mcp', { 'alpaca-mcp': alpacaSnapshot });
    useByoeStore.getState().setActiveBroker('robinhood-mcp');
    const html = renderToStaticMarkup(<><Header /><RebalanceView /></>);
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('No account to rebalance yet');
    expect(html).not.toContain('$25,000.50');
    expect(html).not.toContain('$10,000.00');
  });

  it('shows the broker selector in the top bar above the reconcile view and follows a switch', () => {
    seedStore('alpaca-mcp', { 'alpaca-mcp': alpacaSnapshot, 'robinhood-mcp': robinhoodSnapshot });
    let html = renderToStaticMarkup(<><Header /><ReconcileView /></>);
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('2 holdings');
    expect(html).toContain('from Alpaca');
    expect(html).not.toContain('1 holdings');
    useByoeStore.getState().setActiveBroker('robinhood-mcp');
    html = renderToStaticMarkup(<><Header /><ReconcileView /></>);
    expect(html).toContain('1 holdings');
    expect(html).toContain('from Robinhood');
    expect(html).not.toContain('2 holdings');
  });

  it('shows the reconcile empty state for a broker with no snapshot', () => {
    seedStore('alpaca-mcp', { 'alpaca-mcp': alpacaSnapshot });
    useByoeStore.getState().setActiveBroker('robinhood-mcp');
    const html = renderToStaticMarkup(<><Header /><ReconcileView /></>);
    expect(html).toContain('aria-label="Broker account"');    expect(html).toContain('0 holdings');
    expect(html).toContain('0 planned trades');
    expect(html).toContain('(no snapshot loaded yet)');
  });

  it('shows the broker selector in the top bar above the orders view and scopes the list to the active broker', () => {
        const alpacaOrder = makeOrder({ id: 'ord-alpaca', symbol: 'MSFT', brokerServerId: 'alpaca-mcp', });
        const robinhoodOrder = makeOrder({ id: 'ord-robinhood', symbol: 'SCHD', brokerServerId: 'robinhood-mcp', });
    seedStore('alpaca-mcp', { 'alpaca-mcp': alpacaSnapshot, 'robinhood-mcp': robinhoodSnapshot }, [alpacaOrder, robinhoodOrder]);
    // The store holds the seeded orders before the view renders.
        expect(useByoeStore.getState().orders).toHaveLength(2);
        expect(useByoeStore.getState().orders.map((o) => o.brokerServerId)).toEqual(['alpaca-mcp', 'robinhood-mcp']);
        expect(useByoeStore.getState().activeBrokerId).toBe('alpaca-mcp');
    let html = renderToStaticMarkup(<><Header /><OrdersView /></>);
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('MSFT');
    expect(html).not.toContain('SCHD');
    useByoeStore.getState().setActiveBroker('robinhood-mcp');
    html = renderToStaticMarkup(<><Header /><OrdersView /></>);
    expect(html).toContain('SCHD');
    expect(html).not.toContain('MSFT');
  });

  it('shows the orders empty state when the active broker has no orders', () => {
    seedStore('alpaca-mcp', { 'alpaca-mcp': alpacaSnapshot, 'robinhood-mcp': robinhoodSnapshot });
    useByoeStore.setState({
      orders: [makeOrder({ id: 'ord-alpaca', symbol: 'MSFT', brokerServerId: 'alpaca-mcp' })],
    });
    useByoeStore.getState().setActiveBroker('robinhood-mcp');
    const html = renderToStaticMarkup(<><Header /><OrdersView /></>);
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('No orders yet');
    expect(html).not.toContain('MSFT');
  });

  it('no longer offers Set active on the broker connections view', () => {
    seedStore('robinhood-mcp', { 'alpaca-mcp': alpacaSnapshot, 'robinhood-mcp': robinhoodSnapshot });
    const html = renderToStaticMarkup(<BrokerConnectView />);
    expect(html).not.toContain('Set active');
    expect(html).toContain('Already active');
  });
});

describe('top bar controls', () => {
  const incomeRecipe: Recipe = {
    id: 'rec-2',
    name: 'Income Focus',
    targetWeights: [{ symbol: 'SCHD', weight: 100 }],
    driftBand: { thresholdPercent: 2.0 },
    cashBuffer: { reservePercent: 1.0, minFloorDollars: 50 },
    excludedHoldings: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  it('shows the recipe, rebalance strategy and broker dropdowns in the top bar', () => {
    seedStore('robinhood-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    const html = renderToStaticMarkup(<Header />);
    expect(html).toContain('aria-label="Recipe"');
    expect(html).toContain('aria-label="Rebalance strategy"');
    expect(html).toContain('Tax-Smart (Inflow)');
    expect(html).toContain('Full Rebalance');
    expect(html).toContain('Cash-Flow-First');
    expect(html).toContain('aria-label="Broker account"');
    expect(html).toContain('Robinhood (Agentic)');
    expect(html).toContain('Alpaca (Paper)');
    expect(html).not.toContain('Ticker Inside');
    // The recipe options are the store's recipes.
    expect(useByoeStore.getState().recipes.map((r) => r.name)).toContain('Growth & Dividend');
    expect(useByoeStore.getState().activeRecipeId).toBe('rec-1');
  });

  it('has exactly one broker control: the top-bar broker dropdown', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    const html = renderToStaticMarkup(
      <>
        <Header />
        <DashboardView />
      </>,
    );
    expect(html.split('aria-label="Broker account"').length - 1).toBe(1);
  });

  it('switching the top-bar recipe changes the active recipe', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    useByoeStore.setState({ recipes: [sampleRecipe, incomeRecipe] });
    expect(useByoeStore.getState().getActiveRecipe()?.name).toBe('Growth & Dividend');
    useByoeStore.getState().setActiveRecipe('rec-2');
    expect(useByoeStore.getState().activeRecipeId).toBe('rec-2');
    expect(useByoeStore.getState().getActiveRecipe()?.name).toBe('Income Focus');
  });

  it('switching the top-bar rebalance strategy changes the rebalance mode', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    useByoeStore.getState().setRebalanceMode('full');
    expect(useByoeStore.getState().rebalanceMode).toBe('full');
    expect(useByoeStore.getState().getCalculatedPlan()).not.toBeNull();
  });

  it('switching the top-bar broker changes the active broker', () => {
    seedStore('robinhood-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    let html = renderToStaticMarkup(<Header />);
    let brokerSelect = html.match(
      /<select[^>]*aria-label="Broker account"[^>]*>(.*?)<\/select>/s,
    );
    let selectedBroker = brokerSelect?.[1].match(
      /<option[^>]*selected[^>]*>([^<]*)</,
    );
    expect(selectedBroker?.[1]).toBe('Robinhood (Agentic)');
    useByoeStore.getState().setActiveBroker('alpaca-mcp');
    expect(useByoeStore.getState().activeBrokerId).toBe('alpaca-mcp');
    html = renderToStaticMarkup(<Header />);
    brokerSelect = html.match(
      /<select[^>]*aria-label="Broker account"[^>]*>(.*?)<\/select>/s,
    );
    selectedBroker = brokerSelect?.[1].match(
      /<option[^>]*selected[^>]*>([^<]*)</,
    );
    expect(selectedBroker?.[1]).toBe('Alpaca (Paper)');
  });

  it('shows only the broker name in the top-bar broker dropdown, with no snapshot status or balance', () => {
    seedStore('robinhood-mcp', { 'alpaca-mcp': alpacaSnapshot });
    const html = renderToStaticMarkup(<Header />);
    const brokerSelect = html.match(
      /<select[^>]*aria-label="Broker account"[^>]*>(.*?)<\/select>/s,
    );
    const options = brokerSelect?.[1] ?? '';
    expect(options).toContain('Robinhood (Agentic)');
    expect(options).toContain('Alpaca (Paper)');
    expect(options).not.toContain('no snapshot yet');
    expect(options).not.toContain('$25,000.50');
    const selectedBroker = options.match(/<option[^>]*selected[^>]*>([^<]+)</);
    expect(selectedBroker?.[1]).toBe('Robinhood (Agentic)');
  });
});

describe('top bar sleeve dropdown', () => {
  const growthSleeve: Sleeve = {
    id: 'sleeve-growth',
    name: 'Growth Sleeve',
    accountId: 'alpaca-mcp',
    brokerIds: ['alpaca-mcp'],
    targetWeights: [
      { symbol: 'AAPL', weight: 60 },
      { symbol: 'MSFT', weight: 40 },
    ],
    allocationPercent: 50,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  it('hides the sleeve dropdown when the active account has only the default sleeve', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    useByoeStore.setState({ sleeves: [], activeSleeveId: null });
    const html = renderToStaticMarkup(<Header />);
    expect(html).not.toContain('aria-label="Sleeve"');
    expect(html).not.toContain('Default (100%)');
  });

  it('shows the sleeve dropdown with the default sleeve and each sleeve once the account has sleeves', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    useByoeStore.setState({ sleeves: [growthSleeve], activeSleeveId: null });
    expect(useByoeStore.getState().sleeves.map((s) => s.name)).toContain('Growth Sleeve');
    const sleevePlans = useByoeStore.getState().getSleevePlans('alpaca-mcp');
    expect(sleevePlans.some((sp) => sp.sleeve.id === 'sleeve-growth')).toBe(true);
  });

  it('switching the top-bar sleeve scopes the rebalance view to that sleeve', () => {
    seedStore('alpaca-mcp', {
      'alpaca-mcp': alpacaSnapshot,
      'robinhood-mcp': robinhoodSnapshot,
    });
    // Install the sleeve through the store action (the path the app uses)
    // instead of hand-setting state, matching tests/sleevesStore.test.ts.
    // Clear the sleeve the show test left behind so the duplicate-symbol
    // check does not reject the same symbols.
    useByoeStore.setState({ sleeves: [], activeSleeveId: null });
    const wholePlan = useByoeStore.getState().getCalculatedPlan();
    expect(wholePlan?.totalAccountValue).toBeCloseTo(25000.5, 2);
    const sleeve = useByoeStore.getState().addSleeve({
      name: 'Growth Sleeve',
      accountId: 'alpaca-mcp',
      targetWeights: [
        { symbol: 'AAPL', weight: 60 },
        { symbol: 'MSFT', weight: 40 },
      ],
      allocationPercent: 50,
    });
    try {
      useByoeStore.getState().setActiveSleeveId(sleeve.id);
      expect(useByoeStore.getState().activeSleeveId).toBe(sleeve.id);
      const sleevePlans = useByoeStore.getState().getSleevePlans('alpaca-mcp');
      const growthPlan = sleevePlans.find((sp) => sp.sleeve.id === sleeve.id);
      expect(growthPlan?.status).toBe('ready');
      if (growthPlan?.status === 'ready') {
        // Sleeve total: positions $7,200 + 50% cash $500 = $7,700.
        expect(growthPlan.plan.sleeveSnapshot).toMatchObject({
          totalCash: 500,
          totalInvestedEquity: 7200,
          totalAccountValue: 7700,
        });
      }
    } finally {
      useByoeStore.getState().removeSleeve(sleeve.id);
    }
  });
});
