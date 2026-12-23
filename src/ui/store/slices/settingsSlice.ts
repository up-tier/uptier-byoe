/** Settings slice: drift thresholds and scheduler/tray settings, drift checks, and toast/drift-alert notifications. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { computeDriftReport, DEFAULT_DRIFT_THRESHOLD_PP, isValidDriftThresholdPp } from '../../../core/rebalancing/drift.js';
import { DEFAULT_ASSUMED_MARGINAL_TAX_RATE_PERCENT, DEFAULT_LOT_SELECTION_METHOD } from '../../../core/rebalancing/taxLots.js';
import type { LotSelectionMethod } from '../../../core/types/rebalance.js';
import { saveCurrentState } from '../storePersistence.js';
import { initialSaved } from '../initialState.js';
import { syncDriftScheduler, stopDriftScheduler } from '../driftSchedulerRuntime.js';
import { isDemoMode } from '../../../core/demo.js';
import {
  DEFAULT_TLH_MIN_DECLINE_PERCENT,
  DEFAULT_TLH_MIN_LOSS_DOLLARS,
  scanTaxLossHarvest,
  type AcceptedHarvestRecord,
  type DismissedHarvestRecord,
  type TaxLossHarvestProposal,
  type TaxLossHarvestScanInput,
} from '../../../core/rebalancing/taxLossHarvest.js';
import { formatMoney } from '../../components/format.js';
import { applyTheme, getTheme } from '../../components/theme.js';
import type { ByoeStoreState, AssignedSleevePlan } from '../types.js';
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  MAX_ANALYSIS_REPORTS,
  type AiAnalysisSettings,
  type AnalysisReport,
} from '../../../core/analysis/types.js';

export type SettingsSlice = Pick<ByoeStoreState, 'driftThresholdPercent' | 'driftSchedulerEnabled' | 'driftSchedulerFrequency' | 'marketHoursOnly' | 'trayEnabled' | 'theme' | 'setTheme' | 'lotSelectionMethod' | 'setLotSelectionMethod' | 'assumedMarginalTaxRatePercent' | 'setAssumedMarginalTaxRatePercent' | 'lastDriftCheck' | 'setDefaultDriftThreshold' | 'updateSettings' | 'setSleeveDriftThreshold' | 'runDriftCheck' | 'driftAlert' | 'dismissDriftAlert' | 'showToast' | 'startDriftScheduler' | 'stopDriftScheduler' | 'tlhEnabled' | 'tlhMinLossDollars' | 'tlhMinDeclinePercent' | 'setTlhEnabled' | 'setTlhMinLossDollars' | 'setTlhMinDeclinePercent' | 'tlhProposals' | 'tlhLastScanAt' | 'tlhLastScanSkipped' | 'tlhAcceptedHarvests' | 'tlhDismissedProposals' | 'runTlhScan' | 'getTlhEstimate' | 'recordTlhHarvest' | 'dismissTlhProposal' | 'aiAnalysisSettings' | 'setAiAnalysisSettings' | 'analysisReports' | 'addAnalysisReport' | 'deleteAnalysisReport'>;

/**
 * Assemble the scan input from the current store state: every snapshot
 * with its broker's fractional-share flag, a price lookup from snapshot
 * last prices plus broker target quotes (for replacement pricing), and
 * the "Do Not Touch" symbols from every recipe. Null when there is
 * nothing to scan.
 */
function buildTlhScanInput(state: ByoeStoreState): TaxLossHarvestScanInput | null {
  const entries = Object.entries(state.snapshots);
  if (entries.length === 0) return null;
  const priceLookup: Record<string, number> = {};
  for (const snapshot of Object.values(state.snapshots)) {
    for (const position of snapshot.positions) {
      priceLookup[position.symbol.toUpperCase()] = position.lastPrice;
    }
  }
  // Broker quotes for symbols the account does not hold yet (the
  // replacement may be one of them); they are fresher than a stale
  // snapshot price, so they win on overlap.
  Object.assign(priceLookup, state.targetPriceLookup);
  return {
    accounts: entries.map(([brokerId, snapshot]) => {
      const broker = state.brokerAccounts.find((b) => b.id === brokerId);
      return {
        snapshot,
        brokerId,
        brokerName: broker?.name ?? snapshot.brokerName,
        supportsFractional: broker?.supportsFractional ?? false,
      };
    }),
    priceLookup,
    excludedSymbols: state.recipes.flatMap((recipe) => [
      ...(recipe.excludedHoldings ?? []),
      ...(recipe.targetWeights ?? []).filter((t) => t.isExcluded).map((t) => t.symbol),
    ]),
    minLossDollars: state.tlhMinLossDollars,
    minDeclinePercent: state.tlhMinDeclinePercent,
    assumedMarginalTaxRatePercent: state.assumedMarginalTaxRatePercent,
    lotSelection: { method: state.lotSelectionMethod },
    recentPurchases: state.washSaleRecentPurchases,
    acceptedHarvests: state.tlhAcceptedHarvests,
    dismissedProposals: state.tlhDismissedProposals,
  };
}

export const createSettingsSlice: StateCreator<ByoeStoreState, [], [], SettingsSlice> = (set, get) => ({
  driftThresholdPercent: isValidDriftThresholdPp(
    initialSaved.settings.defaultDriftThresholdPercent,
  )
    ? initialSaved.settings.defaultDriftThresholdPercent
    : DEFAULT_DRIFT_THRESHOLD_PP,

  driftSchedulerEnabled: initialSaved.settings.driftSchedulerEnabled ?? true,

  driftSchedulerFrequency: initialSaved.settings.driftSchedulerFrequency ?? 'daily',

  marketHoursOnly: initialSaved.settings.marketHoursOnly ?? true,

  trayEnabled: initialSaved.settings.trayEnabled ?? false,

  // Theme: the persisted setting wins; state saved before the setting
  // existed falls back to the boot cache (which the old header toggle
  // wrote), and from there to the dark default. In encrypted mode
  // initialSaved is the default state at boot, so the boot cache is what
  // this reads until hydrateCoreState applies the saved theme.
  theme:
    initialSaved.settings.theme === 'light' || initialSaved.settings.theme === 'dark'
      ? initialSaved.settings.theme
      : getTheme(),

  setTheme: (theme) => {
    set({ theme });
    // Apply immediately (toggles .dark on <html> and refreshes the boot
    // cache) and persist with the rest of the settings.
    applyTheme(theme);
    saveCurrentState(get());
  },

  // Tax lots: which lots a sale consumes. The rebalancer, the wash-sale
  // guard and reconcile all read this one setting.
  lotSelectionMethod: ((): LotSelectionMethod => {
    const saved = initialSaved.settings.lotSelectionMethod;
    return saved === 'fifo' || saved === 'highest-cost' || saved === 'specific'
      ? saved
      : DEFAULT_LOT_SELECTION_METHOD;
  })(),

  setLotSelectionMethod: (method) => {
    if (method !== 'fifo' && method !== 'highest-cost' && method !== 'specific') return;
    // Picks only mean anything under 'specific': leaving the method
    // clears them, so they can never silently apply if the user comes
    // back to 'specific' later (or to a different recipe/snapshot).
    set({ lotSelectionMethod: method, ...(method === 'specific' ? {} : { specificLotIds: [] }) });
    saveCurrentState(get());
  },

  // Assumed marginal tax rate for the Tax report's estimated-tax-saved
  // figure. Clamped to a sane 0–100% range; it is an assumption the user
  // edits, not a rate the app looks up.
  assumedMarginalTaxRatePercent:
    typeof initialSaved.settings.assumedMarginalTaxRatePercent === 'number' &&
    Number.isFinite(initialSaved.settings.assumedMarginalTaxRatePercent)
      ? Math.min(100, Math.max(0, initialSaved.settings.assumedMarginalTaxRatePercent))
      : DEFAULT_ASSUMED_MARGINAL_TAX_RATE_PERCENT,

  setAssumedMarginalTaxRatePercent: (ratePercent) => {
    if (!Number.isFinite(ratePercent)) return;
    set({ assumedMarginalTaxRatePercent: Math.min(100, Math.max(0, ratePercent)) });
    saveCurrentState(get());
  },

  lastDriftCheck: initialSaved.lastDriftCheck ?? null,

  setDefaultDriftThreshold: (thresholdPercent) => {
    if (!isValidDriftThresholdPp(thresholdPercent)) return;
    set({ driftThresholdPercent: thresholdPercent });
    saveCurrentState(get());
  },

  updateSettings: (patch) => {
    set((state) => ({
      driftSchedulerEnabled: patch.driftSchedulerEnabled ?? state.driftSchedulerEnabled,
      driftSchedulerFrequency: patch.driftSchedulerFrequency ?? state.driftSchedulerFrequency,
      marketHoursOnly: patch.marketHoursOnly ?? state.marketHoursOnly,
      trayEnabled: patch.trayEnabled ?? state.trayEnabled,
    }));
    saveCurrentState(get());
    // The scheduler settings are live: re-sync the running scheduler so
    // a toggle in Settings takes effect now, not on the next launch.
    syncDriftScheduler(get);
  },

  startDriftScheduler: () => {
    syncDriftScheduler(get);
  },

  stopDriftScheduler: () => {
    stopDriftScheduler();
  },

  setSleeveDriftThreshold: (sleeveId, thresholdPercent) => {
    if (thresholdPercent !== null && !isValidDriftThresholdPp(thresholdPercent)) {
      return;
    }
    set((state) => ({
      sleeves: state.sleeves.map((sleeve) => {
        if (sleeve.id !== sleeveId) return sleeve;
        const next = { ...sleeve, updatedAt: new Date().toISOString() };
        if (thresholdPercent === null) {
          delete next.driftBand;
        } else {
          next.driftBand = { thresholdPercent };
        }
        return next;
      }),
    }));
    saveCurrentState(get());
  },

  runDriftCheck: () => {
    const state = get();
    // Strictly the active broker snapshot. The legacy getter falls back to
    // another broker snapshot, so a check could report Broker A drift while
    // the plan and the live gate see Broker B empty state and propose nothing.
    const snapshot = state.getActiveBrokerSnapshot();
    if (!snapshot) {
      // No snapshot for the active broker: record the absence clearly.
      // Drop any stored check, so the UI shows no drift check yet instead
      // of another broker stale drift.
      if (state.lastDriftCheck !== null) {
        set({ lastDriftCheck: null });
        saveCurrentState(get());
      }
      return null;
    }
    const assigned = state.getSleevePlans();
    const record = computeDriftReport({
      sleevePlans: assigned
        .filter(
          (plan): plan is Extract<AssignedSleevePlan, { status: 'ready' }> =>
            plan.status === 'ready',
        )
        .map((plan) => ({
          plan: plan.plan,
          brokerId: plan.brokerId,
          brokerName: plan.brokerName,
        })),
      blockedSleeves: assigned
        .filter(
          (plan): plan is Extract<AssignedSleevePlan, { status: 'blocked' }> =>
            plan.status === 'blocked',
        )
        .map((plan) => ({
          sleeveId: plan.sleeve.id,
          sleeveName: plan.sleeve.name,
          reason: plan.reason,
        })),
      sleeves: state.sleeves,
      recipePlan: state.getCalculatedPlan(),
      recipe: state.getActiveRecipe(),
      snapshot,
      globalThresholdPp: state.driftThresholdPercent,
    });
    set({ lastDriftCheck: record });
    saveCurrentState(get());
    return record;
  },

  driftAlert: null,

  dismissDriftAlert: () => set({ driftAlert: null }),

  // Tax-loss harvesting (competitive review #1). The settings and the
  // accepted/dismissed harvest records live in store state and are
  // saved with the rest of the state on every change — but the
  // persistence shape (AppStateData in core/storage/localStore.ts and
  // buildAppStateData/appStateDataToStorePatch in storePersistence.ts)
  // does not know these keys yet, so they are NOT persisted across
  // reloads until the coordinator adds them there (same gap as
  // backup.ts, which does not validate them either). The reads below
  // are written forward-compatibly — once the keys exist in saved
  // state they load; until then the defaults below apply and the
  // records live in memory only.
  tlhEnabled: (initialSaved.settings as { tlhEnabled?: unknown }).tlhEnabled === true,

  tlhMinLossDollars: (() => {
    const saved = (initialSaved.settings as { tlhMinLossDollars?: unknown }).tlhMinLossDollars;
    return typeof saved === 'number' && Number.isFinite(saved) && saved >= 0
      ? saved
      : DEFAULT_TLH_MIN_LOSS_DOLLARS;
  })(),

  tlhMinDeclinePercent: (() => {
    const saved = (initialSaved.settings as { tlhMinDeclinePercent?: unknown }).tlhMinDeclinePercent;
    return typeof saved === 'number' && Number.isFinite(saved) && saved >= 0
      ? Math.min(100, saved)
      : DEFAULT_TLH_MIN_DECLINE_PERCENT;
  })(),

  setTlhEnabled: (enabled) => {
    set({ tlhEnabled: enabled });
    saveCurrentState(get());
    // The scheduled scan rides the drift-scheduler cadence: re-sync
    // the runtime so enabling starts the timer now and disabling stops
    // it, instead of waiting for the next launch.
    syncDriftScheduler(get);
  },

  setTlhMinLossDollars: (dollars) => {
    if (!Number.isFinite(dollars) || dollars < 0) return;
    set({ tlhMinLossDollars: dollars });
    saveCurrentState(get());
  },

  setTlhMinDeclinePercent: (percent) => {
    if (!Number.isFinite(percent) || percent < 0) return;
    set({ tlhMinDeclinePercent: Math.min(100, percent) });
    saveCurrentState(get());
  },

  aiAnalysisSettings:
    (initialSaved.settings as { aiAnalysis?: AiAnalysisSettings }).aiAnalysis ??
    DEFAULT_AI_ANALYSIS_SETTINGS,

  setAiAnalysisSettings: (settings) => {
    set({ aiAnalysisSettings: settings });
    saveCurrentState(get());
  },

  analysisReports: (initialSaved as { analysisReports?: AnalysisReport[] }).analysisReports ?? [],

  addAnalysisReport: (report) => {
    set((state) => ({
      analysisReports: [...state.analysisReports, report].slice(-MAX_ANALYSIS_REPORTS),
    }));
    saveCurrentState(get());
  },

  deleteAnalysisReport: (id) => {
    set((state) => ({
      analysisReports: state.analysisReports.filter((r) => r.id !== id),
    }));
    saveCurrentState(get());
  },

  tlhProposals: (initialSaved as { tlhProposals?: TaxLossHarvestProposal[] }).tlhProposals ?? [],

  tlhLastScanAt: (initialSaved as { tlhLastScanAt?: string | null }).tlhLastScanAt ?? null,

  tlhLastScanSkipped: [],

  tlhAcceptedHarvests: (initialSaved as { tlhAcceptedHarvests?: AcceptedHarvestRecord[] }).tlhAcceptedHarvests ?? [],

  tlhDismissedProposals:
    (initialSaved as { tlhDismissedProposals?: DismissedHarvestRecord[] }).tlhDismissedProposals ?? [],

  runTlhScan: (options) => {
    // Demo mode never scans: it is a fixed sample portfolio and its
    // Settings copy directs web-preview users to run drift checks from
    // Smart Rebalance; the same applies to harvesting.
    if (isDemoMode()) return null;
    const state = get();
    const input = buildTlhScanInput(state);
    if (!input) return null;
    const result = scanTaxLossHarvest(input);
    set({
      tlhProposals: result.proposals,
      tlhLastScanAt: result.scannedAt,
      tlhLastScanSkipped: result.skipped,
    });
    saveCurrentState(get());
    if (options?.notify && result.proposals.length > 0) {
      const count = result.proposals.length;
      get().showToast(
        'Tax-loss harvest opportunities',
        `${count} position${count === 1 ? '' : 's'} show ${formatMoney(result.totalHarvestableLoss)} of harvestable losses (about ${formatMoney(result.estimatedTaxSaved)} estimated tax saved). Open Tax-Loss Harvest to review — nothing was traded.`,
      );
    }
    return result;
  },

  getTlhEstimate: () => {
    if (isDemoMode()) return { candidateCount: 0, totalHarvestableLoss: 0, estimatedTaxSaved: 0 };
    const input = buildTlhScanInput(get());
    if (!input) return { candidateCount: 0, totalHarvestableLoss: 0, estimatedTaxSaved: 0 };
    const result = scanTaxLossHarvest(input);
    return {
      candidateCount: result.proposals.length,
      totalHarvestableLoss: result.totalHarvestableLoss,
      estimatedTaxSaved: result.estimatedTaxSaved,
    };
  },

  recordTlhHarvest: (proposal, { dryRun }) => {
    const state = get();
    const tlhProposals = state.tlhProposals.filter((p) => p.id !== proposal.id);
    if (dryRun) {
      // A dry-run dispatch simulated the trades and placed nothing:
      // the proposal leaves the list, but nothing is recorded — a
      // later scan will propose it again.
      set({ tlhProposals });
      saveCurrentState(get());
      return;
    }
    const record: AcceptedHarvestRecord = {
      symbol: proposal.symbol,
      harvestedAt: new Date().toISOString(),
      lossAmount: proposal.harvestableLoss,
      ...(proposal.replacementSymbol ? { replacementSymbol: proposal.replacementSymbol } : {}),
    };
    set({ tlhProposals, tlhAcceptedHarvests: [...state.tlhAcceptedHarvests, record] });
    saveCurrentState(get());
  },

  dismissTlhProposal: (proposalId) => {
    const state = get();
    const proposal = state.tlhProposals.find((p) => p.id === proposalId);
    if (!proposal) return;
    set({
      tlhProposals: state.tlhProposals.filter((p) => p.id !== proposalId),
      tlhDismissedProposals: [
        ...state.tlhDismissedProposals,
        {
          symbol: proposal.symbol,
          dismissedAt: new Date().toISOString(),
          lossAmount: proposal.harvestableLoss,
        },
      ],
    });
    saveCurrentState(get());
  },

  showToast: (title, body) => {
    if (typeof (window as any).byoeApi?.showNotification === 'function') {
      (window as any).byoeApi.showNotification(title, body);
    }
    set({ driftAlert: `${title}: ${body}` });
  },
});
