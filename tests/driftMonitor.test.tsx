import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DriftMonitor } from '../src/ui/components/DriftMonitor.js';
import { RebalanceView } from '../src/ui/views/RebalanceView.js';
import { SettingsView } from '../src/ui/views/SettingsView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { calculateRebalancePlan } from '../src/core/rebalancing/rebalancer.js';
import { computeDriftReport } from '../src/core/rebalancing/drift.js';
import type { Recipe } from '../src/core/types/recipe.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const sampleRecipe: Recipe = {
  id: 'rec-1',
  name: 'Growth & Dividend',
  targetWeights: [
    { symbol: 'AAPL', weight: 40.0 },
    { symbol: 'MSFT', weight: 30.0 },
    { symbol: 'SCHD', weight: 30.0 },
  ],
  driftBand: { thresholdPercent: 2.0 },
  cashBuffer: { reservePercent: 1.0, minFloorDollars: 50.0 },
  excludedHoldings: [],
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

const sampleSnapshot: AccountSnapshot = {
  accountId: 'acc-1',
  brokerName: 'Robinhood',
  settledCash: 2000.0,
  unsettledCash: 0,
  cashSweeps: [],
  positions: [
    { symbol: 'AAPL', quantity: 30, lastPrice: 200.0, currentValue: 6000.0 },
    { symbol: 'MSFT', quantity: 5, lastPrice: 400.0, currentValue: 2000.0 },
  ],
  totalCash: 2000.0,
  totalInvestedEquity: 8000.0,
  totalAccountValue: 10000.0,
  lastUpdated: '2026-11-26T15:30:00.000Z',
};

const flatRecipe: Recipe = {
  ...sampleRecipe,
  id: 'rec-flat',
  targetWeights: [
    { symbol: 'AAA', weight: 50 },
    { symbol: 'BBB', weight: 50 },
  ],
};

const flatSnapshot: AccountSnapshot = {
  ...sampleSnapshot,
  positions: [
    { symbol: 'AAA', quantity: 50, lastPrice: 100, currentValue: 5000 },
    { symbol: 'BBB', quantity: 50, lastPrice: 100, currentValue: 5000 },
  ],
  totalCash: 0,
  totalInvestedEquity: 10000,
  totalAccountValue: 10000,
};

function reportFor(recipe: Recipe, snapshot: AccountSnapshot, globalThresholdPp?: number) {
  return computeDriftReport({
    sleevePlans: [],
    sleeves: [],
    recipePlan: calculateRebalancePlan(recipe, snapshot, { mode: 'full' }),
    recipe,
    snapshot,
    globalThresholdPp,
  });
}

describe('DriftMonitor', () => {
  it('shows the within-threshold state and per-holding drift', () => {
    const report = reportFor(flatRecipe, flatSnapshot);
    const html = renderToStaticMarkup(
      <DriftMonitor
        report={report}
        sleeves={[]}
        lastDriftCheck={report}
        onSleeveThresholdChange={() => {}}
        onCheckDrift={() => {}}
      />,
    );
    expect(html).toContain('Within threshold — no rebalance needed');
    expect(html).toContain('AAA');
    expect(html).toContain('Drift monitoring');
    expect(html).toContain('as of 2026-11-26');
  });

  it('shows over-threshold holdings and the no-price warning', () => {
    const snapshot: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [
        ...sampleSnapshot.positions,
        { symbol: 'ZZZ', quantity: 10, lastPrice: 0, currentValue: 0 },
      ],
    };
    const report = reportFor(sampleRecipe, snapshot);
    const html = renderToStaticMarkup(
      <DriftMonitor
        report={report}
        sleeves={[]}
        lastDriftCheck={report}
        onSleeveThresholdChange={() => {}}
        onCheckDrift={() => {}}
      />,
    );
    expect(html).toContain('Over threshold');
    expect(html).toContain('AAPL');
    expect(html).toContain('+20.00 pp');
    expect(html).toContain('No price');
    expect(html).toContain('drift unknown');
    expect(html).toContain('Holdings without a price');
  });

  it('says so clearly when no drift check has run yet', () => {
    const html = renderToStaticMarkup(
      <DriftMonitor
        report={null}
        sleeves={[]}
        lastDriftCheck={null}
        onSleeveThresholdChange={() => {}}
        onCheckDrift={() => {}}
      />,
    );
    expect(html).toContain('No drift check yet');
    expect(html).not.toContain('Within threshold — no rebalance needed');
  });

  it('says the portfolio has no holdings yet instead of reporting within threshold', () => {
    const emptySnapshot: AccountSnapshot = {
      ...sampleSnapshot,
      positions: [],
      settledCash: 10000,
      totalCash: 10000,
      totalInvestedEquity: 0,
      totalAccountValue: 10000,
    };
    const report = reportFor(sampleRecipe, emptySnapshot);
    expect(report.overallIsOverThreshold).toBe(false);
    expect(report.recipe?.isEmptyPortfolio).toBe(true);
    const html = renderToStaticMarkup(
      <DriftMonitor report={report} sleeves={[]} lastDriftCheck={report} onSleeveThresholdChange={() => {}} onCheckDrift={() => {}} />,
    );
    expect(html).toContain('No holdings yet');
    expect(html).not.toContain('Within threshold');
    expect(html).not.toContain('Drift is over threshold');
  });
});

describe('Rebalance tab drift gate', () => {
  beforeEach(() => {
    useByoeStore.setState({
      recipes: [sampleRecipe, flatRecipe],
      activeRecipeId: 'rec-1',
      snapshots: {},
      activeBrokerId: 'acc-1',
      sleeves: [],
      brokerAccounts: [],
      driftThresholdPercent: 5,
      lastDriftCheck: null,
    });
  });

  it('within threshold shows no trades, only the no-rebalance banner', () => {
    useByoeStore.setState({
      activeRecipeId: 'rec-flat',
      snapshots: { 'acc-1': flatSnapshot },
    });
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Within threshold — no rebalance needed');
    expect(html).toContain('Review plan anyway');
    expect(html).not.toContain('Review Orders');
    expect(html).not.toContain('Sell orders');
    expect(html).not.toContain('Buy orders');
  });

  it('over threshold proposes the existing rebalance plan', () => {
    useByoeStore.setState({
      activeRecipeId: 'rec-1',
      snapshots: { 'acc-1': sampleSnapshot },
    });
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).not.toContain('Within threshold — no rebalance needed');
    // Tax-smart is the default mode: cash is deployed into underweight holdings.
    expect(html).toContain('Review Orders');
    expect(html).toContain('Buy orders');
    expect(html).toContain('MSFT');
    expect(html).toContain('Approve &amp; Dispatch');
  });

  it('does not propose a plan when the active broker has no snapshot', () => {
    useByoeStore.setState({ activeRecipeId: 'rec-1', activeBrokerId: 'acc-2', snapshots: { 'acc-1': sampleSnapshot } });
    // A manual drift check must not surface the other broker drift either.
    expect(useByoeStore.getState().runDriftCheck()).toBeNull();
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('No account to rebalance yet');
    expect(html).not.toContain('Approve &amp; Dispatch');
    expect(html).not.toContain('Inflow Orders');
  });
  it('Settings exposes the global threshold', () => {
    const driftedSnapshot: AccountSnapshot = {
      ...flatSnapshot,
      positions: [
        { symbol: 'AAA', quantity: 53, lastPrice: 100, currentValue: 5300 },
        { symbol: 'BBB', quantity: 47, lastPrice: 100, currentValue: 4700 },
        ],
    };
    useByoeStore.setState({
      activeRecipeId: 'rec-flat',
      snapshots: { 'acc-1': driftedSnapshot },
    });
    const html = renderToStaticMarkup(<RebalanceView />);
    expect(html).toContain('Within threshold — no rebalance needed');
    const settingsHtml = renderToStaticMarkup(<SettingsView />);
    expect(settingsHtml).toContain('Global drift threshold (pp)');
    expect(settingsHtml).toContain('value="5"');
    useByoeStore.getState().setDefaultDriftThreshold(2);
    expect(useByoeStore.getState().driftThresholdPercent).toBe(2);
  });
  it('shows a busy state while a manual check is running', () => {
    const report = reportFor(flatRecipe, flatSnapshot);
    const html = renderToStaticMarkup(
      <DriftMonitor
        report={report}
        sleeves={[]}
        lastDriftCheck={report}
        onSleeveThresholdChange={() => {}}
        onCheckDrift={() => {}}
        checking
      />,
    );
    expect(html).toContain('Checking…');
    expect(html).toContain('disabled');
  });

  it('shows the plain Check drift button when idle', () => {
    const report = reportFor(flatRecipe, flatSnapshot);
    const html = renderToStaticMarkup(
      <DriftMonitor
        report={report}
        sleeves={[]}
        lastDriftCheck={report}
        onSleeveThresholdChange={() => {}}
        onCheckDrift={() => {}}
        checking={false}
      />,
    );
    expect(html).toContain('Check drift');
    expect(html).not.toContain('Checking…');
  });

  it('changing the global threshold flips the drift gate', () => {
      const driftedSnapshot: AccountSnapshot = {
        ...flatSnapshot,
        positions: [
          { symbol: 'AAA', quantity: 53, lastPrice: 100, currentValue: 5300 },
          { symbol: 'BBB', quantity: 47, lastPrice: 100, currentValue: 4700 },
          ],
      };
      useByoeStore.setState({
        activeRecipeId: 'rec-flat',
        snapshots: { 'acc-1': driftedSnapshot },
      });
      expect(reportFor(flatRecipe, driftedSnapshot, 5).overallIsOverThreshold).toBe(false);
      useByoeStore.getState().setDefaultDriftThreshold(2);
      expect(useByoeStore.getState().driftThresholdPercent).toBe(2);
      const overReport = reportFor(flatRecipe, driftedSnapshot, 2);
      expect(overReport.globalThresholdPp).toBe(2);
      expect(overReport.overallIsOverThreshold).toBe(true);
    });
});
