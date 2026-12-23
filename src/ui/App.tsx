import React, { useEffect, lazy, Suspense, useState } from 'react';
import { useByoeStore } from './store/useByoeStore.js';
import { isDryRunEnabled } from '../core/types/broker.js';
import { Header } from './components/layout/Header.js';
import { Sidebar } from './components/layout/Sidebar.js';
import { DesktopBridgeMissing } from './components/DesktopBridgeMissing.js';
import { isDesktopBridgeMissing } from './desktopBridge.js';
import { TermsAgreement } from './components/TermsAgreement.js';
import { hasAcceptedTerms, recordTermsAcceptance } from './terms.js';
import { DemoBanner } from './components/DemoBanner.js';
import { applyTheme } from './components/theme.js';
import { isDemoMode } from '../core/demo.js';
import {
  startTickerInsideConnection,
  stopTickerInsideConnection,
} from './store/tickerInsideRuntime.js';
import { DashboardView } from './views/DashboardView.js';
const RecipeBuilderView = lazy(() => import('./views/RecipeBuilderView.js').then((m) => ({ default: m.RecipeBuilderView })));
const BrokerConnectView = lazy(() => import('./views/BrokerConnectView.js').then((m) => ({ default: m.BrokerConnectView })));
const RebalanceView = lazy(() => import('./views/RebalanceView.js').then((m) => ({ default: m.RebalanceView })));
const OrdersView = lazy(() => import('./views/OrdersView.js').then((m) => ({ default: m.OrdersView })));
const ReconcileView = lazy(() => import('./views/ReconcileView.js').then((m) => ({ default: m.ReconcileView })));
const AnalyticsView = lazy(() => import('./views/AnalyticsView.js').then((m) => ({ default: m.AnalyticsView })));
const TaxReportView = lazy(() => import('./views/TaxReportView.js').then((m) => ({ default: m.TaxReportView })));
const TaxLossHarvestView = lazy(() => import('./views/TaxLossHarvestView.js').then((m) => ({ default: m.TaxLossHarvestView })));
const SettingsView = lazy(() => import('./views/SettingsView.js').then((m) => ({ default: m.SettingsView })));
const DataExports = lazy(() => import('./views/settings/DataExports.js').then((m) => ({ default: m.DataExports })));
const StockAnalysisView = lazy(() => import('./views/StockAnalysisView.js').then((m) => ({ default: m.StockAnalysisView })));
const AiAnalysisSettings = lazy(() => import('./views/settings/AiAnalysisSettings.js').then((m) => ({ default: m.AiAnalysisSettings })));
import { X, Bell } from 'lucide-react';


export const App: React.FC = () => {
  // Narrow Zustand selectors (perf #1): this component re-renders only when
  // the slices it reads change, instead of on every store mutation.
  const activeTab = useByoeStore((s) => s.activeTab);
  const driftAlert = useByoeStore((s) => s.driftAlert);
  const dismissDriftAlert = useByoeStore((s) => s.dismissDriftAlert);
  const startOrderPolling = useByoeStore((s) => s.startOrderPolling);
  const stopOrderPolling = useByoeStore((s) => s.stopOrderPolling);
  const startDriftScheduler = useByoeStore((s) => s.startDriftScheduler);
  const stopDriftScheduler = useByoeStore((s) => s.stopDriftScheduler);
  const autoReconnectPreviouslyConnectedServers = useByoeStore((s) => s.autoReconnectPreviouslyConnectedServers);
  const brokerAccounts = useByoeStore((s) => s.brokerAccounts);
  const activeBrokerId = useByoeStore((s) => s.activeBrokerId);
const trayEnabled = useByoeStore((s) => s.trayEnabled);
  const theme = useByoeStore((s) => s.theme);
  const coreStateHydrated = useByoeStore((s) => s.coreStateHydrated);
  const coreStateError = useByoeStore((s) => s.coreStateError);
  const resetCorruptCoreState = useByoeStore((s) => s.resetCorruptCoreState);
  // Perf #17: keep views that have been visited mounted (hidden) so backtest
  // results, form drafts and scroll position survive a tab switch. Lazy views
  // still load only on first visit.
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set(['dashboard']));
  const [termsAccepted, setTermsAccepted] = useState<boolean>(() => isDemoMode() || hasAcceptedTerms());
  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);
  const activeBroker = brokerAccounts.find((b) => b.id === activeBrokerId);
  const dryRunActive = isDryRunEnabled(activeBroker);
  // Fail-fast guard: in the packaged desktop app the renderer is loaded
  // from disk (file:) and needs the preload bridge (window.byoeApi). If
  // it is missing the preload failed to load, so broker connections,
  // stdio servers, and saving secrets cannot work; show a blocking
  // warning instead of the normal UI. The intentional web preview runs
  // over http(s) and is not affected.
  const desktopBridgeMissing = isDesktopBridgeMissing();

  // Poll open orders in the background while the app is open (feature #5).
  // Waits for core-state hydration (M1) so polling targets the real
  // broker list, not the boot-time defaults.
  useEffect(() => {
    if (desktopBridgeMissing) return;
    if (!coreStateHydrated) return;
    if (!isDemoMode()) startOrderPolling();
    return () => stopOrderPolling();
  }, [desktopBridgeMissing, coreStateHydrated, startOrderPolling, stopOrderPolling]);

  // Background drift scheduler (CLN-1): runs the persisted schedule
  // (Settings › Background Drift Scan Scheduler) while the app is open
  // and notifies on drift past a sleeve's threshold. Starts after
  // hydration so scans see the real recipes/snapshots; Settings changes
  // re-sync it live via updateSettings.
  useEffect(() => {
    if (desktopBridgeMissing) return;
    if (!coreStateHydrated) return;
    if (!isDemoMode()) startDriftScheduler();
    return () => stopDriftScheduler();
  }, [desktopBridgeMissing, coreStateHydrated, startDriftScheduler, stopDriftScheduler]);

  // Reconnect the servers that were connected when the app last ran, in the
  // background, after the saved state has loaded. Since M1 the saved
  // state hydrates async in encrypted mode, so this effect waits for
  // coreStateHydrated. It never blocks the window from rendering and
  // never opens a browser sign-in.
  useEffect(() => {
    if (desktopBridgeMissing) return;
    if (!coreStateHydrated) return;
    if (!isDemoMode()) void autoReconnectPreviouslyConnectedServers();
  }, [desktopBridgeMissing, coreStateHydrated, autoReconnectPreviouslyConnectedServers]);

  // TickerInside built-in data source: read-only ETF holdings, no
  // sign-in, no setup. Connects automatically at startup and stays
  // connected, separate from the broker MCP servers — it is not a
  // broker entry and never trades. Status shows in Settings.
  useEffect(() => {
    if (desktopBridgeMissing) return;
    if (!coreStateHydrated) return;
    if (!isDemoMode()) startTickerInsideConnection(useByoeStore.getState);
    return () => stopTickerInsideConnection(useByoeStore.getState);
  }, [desktopBridgeMissing, coreStateHydrated]);
// Apply the persisted colour theme once the saved state has hydrated
// (before that, main.tsx has already applied the boot-cache theme, and the
// store still holds the boot value). setTheme applies live on change, so
// this effect's job is the post-hydration correction in encrypted mode.
useEffect(() => {
  if (!coreStateHydrated) return;
  applyTheme(theme);
}, [theme, coreStateHydrated]);
// Tell main whether closing the window hides to the tray (Settings).
// The default is false (closing quits); the tray is created only when
// the persisted setting is on.
useEffect(() => {
  const byoeApi = (
    window as unknown as { byoeApi?: { setTrayEnabled?: (enabled: boolean) => void | Promise<void>}}
  ).byoeApi;
  void byoeApi?.setTrayEnabled?.(trayEnabled);
}, [trayEnabled]);
  if (desktopBridgeMissing) {
    return <DesktopBridgeMissing />;
  }

  // Core-state gate (M1): in encrypted mode the saved state loads async.
  // Until hydration completes the store holds defaults, so the main UI
  // must not render (a user action could save over the real state).
  if (!coreStateHydrated && !coreStateError) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-surface-dark text-text-primary">
        <p className="text-sm text-text-muted" role="status">Loading your saved data…</p>
      </div>
    );
  }

  // Corrupt saved state: the blob was left untouched and saves are
  // blocked. The only ways forward are the explicit reset below or
  // restoring a backup — but the backup UI is behind this gate, so the
  // reset (and the advice to restore the vault/keychain first) is what
  // is offered here.
  if (coreStateError) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-surface-dark text-text-primary">
        <div className="max-w-md space-y-4 rounded-xl border border-red-300 bg-surface-card p-6 shadow-lg" role="alert">
          <h1 className="text-base font-semibold">Your saved data could not be opened</h1>
          <p className="text-sm text-text-secondary">{coreStateError}</p>
          <p className="text-sm text-text-secondary">
            Nothing was overwritten. If the OS keychain was temporarily unavailable, quit and
            restart BYOE once it is back. Otherwise you can start fresh — this deletes the
            unreadable saved state (recipes, broker registrations, snapshots and settings).
            Your trade/order log is stored separately and is not affected.
          </p>
          <button
            type="button"
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white"
            onClick={() => { void resetCorruptCoreState(); }}
          >
            Delete unreadable data and start fresh
          </button>
        </div>
      </div>
    );
  }

  // Terms of Use: show the agreement on first run, before the app can be used.
  if (!termsAccepted) {
    return (
      <TermsAgreement
        mode="first-run"
        onAccept={() => {
          recordTermsAcceptance();
          setTermsAccepted(true);
        }}
      />
    );
  }
    

return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-surface-dark text-text-primary">
      
      {isDemoMode() && <DemoBanner />}
      {/* Top Header */}
      
      <Header />
      {dryRunActive && (
        <div role="status" className="bg-amber-500 px-4 py-2 text-center text-sm font-semibold text-amber-950">Dry-run mode — orders are simulated. No live orders will be placed. Turn dry-run off in Broker Connections to go live.</div>
      )}

      {/* Main Container */}
      <div className="flex flex-1 overflow-hidden relative">
        {/* Sidebar */}
        <Sidebar />

        {/* Content Pane */}
        <main className="flex-1 overflow-y-auto p-6 relative">
          {/* Active Toast Alert Banner if present */}
          {driftAlert && (
            <div className="mb-6 p-4 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between shadow-lg">
              <div className="flex items-center space-x-2.5">
                <Bell className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{driftAlert}</span>
              </div>
              <button
                onClick={dismissDriftAlert}
                className="p-1 rounded-lg hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 transition"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <Suspense fallback={<div role="status" className="p-6 text-sm">Loading view...</div>}>
            {visitedTabs.has('dashboard') && (<div hidden={activeTab !== 'dashboard'}><DashboardView /></div>)}
            {(visitedTabs.has('recipes') || visitedTabs.has('backtest')) && (<div hidden={activeTab !== 'recipes' && activeTab !== 'backtest'}><RecipeBuilderView initialStudioTab={activeTab === 'backtest' ? 'backtest' : 'recipes'} /></div>)}
            {visitedTabs.has('brokers') && (<div hidden={activeTab !== 'brokers'}><BrokerConnectView /></div>)}
            {visitedTabs.has('rebalance') && (<div hidden={activeTab !== 'rebalance'}><RebalanceView /></div>)}
            {visitedTabs.has('orders') && (<div hidden={activeTab !== 'orders'}><OrdersView /></div>)}
            {visitedTabs.has('reconcile') && (<div hidden={activeTab !== 'reconcile'}><ReconcileView /></div>)}
        {visitedTabs.has('analytics') && (<div hidden={activeTab !== 'analytics'}><AnalyticsView /></div>)}
            {visitedTabs.has('tax') && (<div hidden={activeTab !== 'tax'}><TaxReportView /></div>)}
            {visitedTabs.has('tax-harvest') && (<div hidden={activeTab !== 'tax-harvest'}><TaxLossHarvestView /></div>)}
            {visitedTabs.has('settings') && (<div hidden={activeTab !== 'settings'}><SettingsView /></div>)}
            {visitedTabs.has('data-exports') && (<div hidden={activeTab !== 'data-exports'}><DataExports /></div>)}
            {visitedTabs.has('stock-analysis') && (<div hidden={activeTab !== 'stock-analysis'}><StockAnalysisView /></div>)}
            {visitedTabs.has('ai-settings') && (<div hidden={activeTab !== 'ai-settings'}><AiAnalysisSettings /></div>)}
          </Suspense>
        </main>
      </div>
    </div>
  );
};
