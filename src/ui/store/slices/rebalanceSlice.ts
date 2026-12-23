/** Rebalance slice: rebalance mode, sleeves, wash-sale purchases, reconciliation, and the memoised plan calculators. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { Recipe } from '../../../core/types/recipe.js';
import { AccountSnapshot } from '../../../core/types/portfolio.js';
import { BrokerConnectionConfig, isDataSourceConnection } from '../../../core/types/broker.js';
import { RebalanceMode, RebalancePlan } from '../../../core/types/rebalance.js';
import { calculateRebalancePlan } from '../../../core/rebalancing/rebalancer.js';
import type { RecentPurchase, CrossAccountLot } from '../../../core/rebalancing/washSale.js';
import type { Sleeve } from '../../../core/types/sleeve.js';
import { calculateSleevePlans, createSleeve, getSleeveBrokerBlockedMessage, getSleeveBrokerId, getSleeveBrokerIds, migrateSleevesBrokerIds, validateSleeves } from '../../../core/rebalancing/sleeves.js';
import type { PlacedOrder } from '../../../core/types/orders.js';
import { toRecentPurchases } from '../../../core/rebalancing/reconcile.js';
import { getLotId, getPositionLots } from '../../../core/rebalancing/taxLots.js';
import type { RealizedGainRecord } from '../../../core/types/rebalance.js';
import type { ReconciliationRecord } from '../../../core/types/reconcile.js';
import { saveCurrentState } from '../storePersistence.js';
import { initialSaved } from '../initialState.js';
import type { ByoeStoreState, AssignedSleevePlan } from '../types.js';

export type RebalanceSlice = Pick<ByoeStoreState, 'washSaleRecentPurchases' | 'reconciliationHistory' | 'taxRealizedGains' | 'sleeves' | 'rebalanceMode' | 'setRebalanceMode' | 'cashFlowCashToDeploy' | 'setCashFlowCashToDeploy' | 'specificLotIds' | 'setSpecificLotIds' | 'setSpecificLotIdsForSymbol' | 'getCalculatedPlan' | 'addWashSalePurchase' | 'applyReconciliation' | 'clearReconciliationHistory' | 'clearWashSalePurchases' | 'addSleeve' | 'updateSleeve' | 'removeSleeve' | 'getSleevePlans' | 'markTradeComplete'>;

/** Order-sensitive equality for the specific-lot pick list (pick order matters to the engine). */
function sameStringList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Dedupe pick ids, preserving first-seen order; blank ids are dropped. */
function cleanPickIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The picks that can actually apply to a plan against this snapshot:
 * ids naming a lot the snapshot still holds. Picks made against an
 * earlier recipe or snapshot (a different account, a sold lot, a
 * reconciled holding) are dropped here, never passed to the engine, so
 * a stale pick can never silently change a new plan. The stored list is
 * left alone — the picker only ever shows lots from the live snapshot,
 * so a stale id simply has no checkbox.
 */
function effectiveSpecificLotIds(state: ByoeStoreState, snapshot: AccountSnapshot): string[] {
  const known = new Set<string>();
  for (const position of snapshot.positions) {
    for (const lot of getPositionLots(position)) known.add(getLotId(lot));
  }
  return state.specificLotIds.filter((id) => known.has(id));
}

/** Every lot id the snapshots hold for one symbol (all accounts). */
function lotIdsForSymbol(state: ByoeStoreState, symbol: string): Set<string> {
  const wanted = symbol.trim().toUpperCase();
  const ids = new Set<string>();
  for (const snapshot of Object.values(state.snapshots)) {
    for (const position of snapshot.positions) {
      if (position.symbol.trim().toUpperCase() !== wanted) continue;
      for (const lot of getPositionLots(position)) ids.add(getLotId(lot));
    }
  }
  return ids;
}

/**
 * Memoised plan results. getCalculatedPlan/getSleevePlans are called on
 * every render of the views that show them, but a plan only changes when
 * one of its inputs changes, so the last result is reused while every input
 * is the same object (zustand replaces these on mutation, never in place).
 * The calendar day is part of the key because the wash-sale window is
 * day-granular. Callers treat the returned plan as read-only.
 */
type CalculatedPlanCache = {
  recipe: Recipe | null;
  snapshot: AccountSnapshot | null;
  /** Every snapshot: the guard also reads lots held at other accounts. */
  snapshots: Record<string, AccountSnapshot>;
  mode: RebalanceMode;
  supportsFractional: boolean;
  orders: PlacedOrder[];
  purchases: RecentPurchase[];
  lotSelectionMethod: string;
  specificLotIds: string[];
  day: string;
  priceLookup: Record<string, number>;
  plan: RebalancePlan | null; cashToDeploy: number | undefined;
};
let calculatedPlanCache: CalculatedPlanCache | null = null;

type SleevePlansCache = {
  sleeves: Sleeve[];
  brokerAccounts: BrokerConnectionConfig[];
  snapshots: Record<string, AccountSnapshot>;
  mode: RebalanceMode;
  purchases: RecentPurchase[];
  lotSelectionMethod: string;
  specificLotIds: string[];
  day: string;
  accountId: string | undefined;
  priceLookup: Record<string, number>;
  plans: AssignedSleevePlan[]; cashToDeploy: number | undefined;
};
let sleevePlansCache: SleevePlansCache | null = null;

/**
 * Tax lots held at every connected account except `excludeAccountId`,
 * each labelled with the account it belongs to. These are repurchase
 * evidence for the wash-sale guard: a lot bought recently at another
 * broker blocks a loss sale here even when no transaction record exists
 * for the buy. Lots with no purchase date are passed through and
 * ignored by the guard — getPositionLots synthesises one from the
 * average cost when no lot detail is stored, and that lot has no date.
 */
function crossAccountLots(state: ByoeStoreState, excludeAccountId: string | undefined): CrossAccountLot[] {
  const lots: CrossAccountLot[] = [];
  for (const [id, snapshot] of Object.entries(state.snapshots)) {
    if (excludeAccountId !== undefined && id === excludeAccountId) continue;
    const accountName = state.brokerAccounts.find((b) => b.id === id)?.name ?? snapshot.brokerName;
    for (const position of snapshot.positions) {
      for (const lot of getPositionLots(position)) {
        lots.push({ lot, accountId: id, accountName });
      }
    }
  }
  return lots;
}

export const createRebalanceSlice: StateCreator<ByoeStoreState, [], [], RebalanceSlice> = (set, get) => ({
  washSaleRecentPurchases: initialSaved.washSaleRecentPurchases ?? [],

  reconciliationHistory: initialSaved.reconciliationHistory ?? [],

  // Realised gains/losses recorded by applyReconciliation (the Tax
  // report's source). Persisted via AppStateData.taxRealizedGains.
  taxRealizedGains: initialSaved.taxRealizedGains ?? [],

  sleeves: migrateSleevesBrokerIds(
    initialSaved.sleeves ?? [],
    // Legacy sleeves default to the active/connected MCP, or the first
    // registered one -- not a CSV-import account, which can sit first in
    // brokerAccounts after an import.
    initialSaved.brokerAccounts.find((b) => b.type === 'mcp')?.id ??
      initialSaved.brokerAccounts[0]?.id ?? '',
  ),

  rebalanceMode: initialSaved.settings.defaultMode,

  setRebalanceMode: (mode) => { set({ rebalanceMode: mode }); saveCurrentState(get()); }, cashFlowCashToDeploy: null, setCashFlowCashToDeploy: (amount) => { set({ cashFlowCashToDeploy: amount }); },

  // Specific-lot picks (competitive review #4). Session-only: the field
  // is initialised here, never read from initialSaved and never written
  // to AppStateData, so picks do not survive a restart — a pick is only
  // meaningful against the snapshot it was made from. The plan getters
  // pass only the picks that name lots in the plan's snapshot.
  specificLotIds: [],
  setSpecificLotIds: (ids) => { set({ specificLotIds: cleanPickIds(ids) }); },
  setSpecificLotIdsForSymbol: (symbol, ids) => {
    const state = get();
    const owned = lotIdsForSymbol(state, symbol);
    const kept = state.specificLotIds.filter((id) => !owned.has(id));
    set({ specificLotIds: [...kept, ...cleanPickIds(ids)] });
  },

  getCalculatedPlan: () => {
    const recipe = get().getActiveRecipe();
    const snapshot = get().getActiveBrokerSnapshot();
    // No account snapshot yet (e.g. a fresh install with no broker connected
    // and no CSV imported): there is nothing to rebalance, so there is no plan.
    if (!recipe || !snapshot) return null;
    const mode = get().rebalanceMode;
    const broker = get().brokerAccounts.find((b) => b.id === get().activeBrokerId);
    const day = new Date().toISOString().slice(0, 10);
    const orders = get().orders;
    const purchases = get().washSaleRecentPurchases;
    const snapshots = get().snapshots;
    const lotSelectionMethod = get().lotSelectionMethod;
    const specificLotIds = get().specificLotIds;
    // Picks only apply when they name lots this snapshot holds (see
    // effectiveSpecificLotIds); anything else is stale and ignored.
    const effectiveLotIds = effectiveSpecificLotIds(get(), snapshot);
    const supportsFractional = broker?.supportsFractional ?? false; const cashToDeploy = get().cashFlowCashToDeploy ?? undefined;
    const priceLookup = get().targetPriceLookup;
    if (
      calculatedPlanCache &&
      calculatedPlanCache.recipe === recipe &&
      calculatedPlanCache.snapshot === snapshot &&
      calculatedPlanCache.snapshots === snapshots &&
      calculatedPlanCache.mode === mode &&
      calculatedPlanCache.supportsFractional === supportsFractional &&
      calculatedPlanCache.orders === orders &&
      calculatedPlanCache.purchases === purchases &&
      calculatedPlanCache.lotSelectionMethod === lotSelectionMethod &&
      sameStringList(calculatedPlanCache.specificLotIds, specificLotIds) &&
      calculatedPlanCache.day === day && calculatedPlanCache.cashToDeploy === cashToDeploy &&
      calculatedPlanCache.priceLookup === priceLookup
    ) {
      return calculatedPlanCache.plan;
    }
    const plan = calculateRebalancePlan(recipe, snapshot, {
      mode,
      supportsFractional: broker?.supportsFractional ?? false, cashToDeploy,
      priceLookup,
    pendingOrders: orders,
    lotSelection: { method: lotSelectionMethod, specificLotIds: effectiveLotIds },
    washSale: {
      asOfDate: new Date().toISOString(),
      taxLots: snapshot.positions.flatMap((position) => getPositionLots(position)),
      lotSelection: { method: lotSelectionMethod, specificLotIds: effectiveLotIds },
      recentPurchases: purchases,
      // Cross-account: a buy (or a recently bought lot) at another
      // connected broker is a repurchase for this account's loss sale.
      accountId: get().activeBrokerId,
      accountName: broker?.name,
      otherAccountLots: crossAccountLots(get(), get().activeBrokerId),
    },
    });
    calculatedPlanCache = { recipe, snapshot, snapshots, mode, supportsFractional, orders, purchases, lotSelectionMethod, specificLotIds, day, plan, cashToDeploy, priceLookup };
    return plan;
  },

  addWashSalePurchase: (purchase) => {
    set((state) => ({ washSaleRecentPurchases: [...state.washSaleRecentPurchases, purchase] })); saveCurrentState(get()); },

  applyReconciliation: (report, sourceName) => {
    const state = get();
    // Strictly the active broker snapshot (same fix as runDriftCheck): the
    // legacy getter falls back to another broker snapshot, which would
    // write that broker cash into this broker snapshot.
    const snapshot = state.getActiveBrokerSnapshot();
    const activeId = state.activeBrokerId;
    const broker = state.brokerAccounts.find((b) => b.id === activeId);
    // Attribute the buys to the account they were reconciled from, so
    // the wash-sale guard can tell a buy at this broker from a buy at
    // another connected broker. The dedupe also compares the account:
    // the same symbol/date/quantity bought at two brokers is two buys.
    const newPurchases = toRecentPurchases(report.newTransactions, {
      accountId: activeId || undefined,
      accountName: broker?.name,
    }).filter(
      (p) => !state.washSaleRecentPurchases.some((e) => e.symbol === p.symbol && e.date === p.date && e.quantity === p.quantity && (e.accountId ?? undefined) === (p.accountId ?? undefined)),
    );
    let snapshots = state.snapshots;
    if (snapshot && activeId) {
      const positions = report.correctedHoldings.map((h) => ({
        symbol: h.symbol,
        quantity: h.quantity,
        lastPrice: h.lastPrice,
        currentValue: h.currentValue,
        costBasis: h.costBasisPerShare,
        lots: h.lots,
      }));
      const totalInvestedEquity = positions.reduce((sum, pos) => sum + pos.currentValue, 0);
      const totalCash = snapshot.settledCash + snapshot.unsettledCash + (snapshot.cashSweeps ?? []).reduce((sum, c) => sum + c.balance, 0);
      snapshots = {
        ...state.snapshots,
        [activeId]: {
          ...snapshot,
          positions,
          totalInvestedEquity,
          totalAccountValue: totalInvestedEquity + totalCash,
          lastUpdated: new Date().toISOString(),
        },
      };
    }
    const record: ReconciliationRecord = {
      id: 'rec-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
      appliedAt: new Date().toISOString(),
      sourceName,
      summary: report.summary,
      appliedKeys: report.appliedKeys,
      correctedHoldings: report.correctedHoldings,
      transactionCount: report.newTransactions.length,
      unplannedCount: report.summary.unplanned,
      missingCount: report.summary.missing,
    };
    // Realised gains from the sells in this reconcile, appended to the
    // Tax report's record. Deduped by id: reconcile is idempotent via
    // appliedKeys, but applyReconciliation itself can be called twice
    // with the same report, and a sale must never be counted twice.
    const knownGainIds = new Set(state.taxRealizedGains.map((record) => record.id));
    const newGains: RealizedGainRecord[] = (report.realizedGains ?? []).filter(
      (record) => !knownGainIds.has(record.id),
    );
    set({
      snapshots,
      washSaleRecentPurchases: [...state.washSaleRecentPurchases, ...newPurchases],
      reconciliationHistory: [...state.reconciliationHistory, record],
      taxRealizedGains: [...state.taxRealizedGains, ...newGains],
    });
    saveCurrentState(get());
  },

  clearReconciliationHistory: () => {
    set({ reconciliationHistory: [] });
    saveCurrentState(get());
  },

  clearWashSalePurchases: () => { set({ washSaleRecentPurchases: [] }); saveCurrentState(get()); },

  addSleeve: (input) => {
    const account = get().brokerAccounts.find((b) => b.id === input.accountId);
    if (account && isDataSourceConnection(account)) {
      throw new Error(`${account.name} is a read-only data source and cannot be assigned to a strategy.`);
    }
    const sleeve = createSleeve(input);
    const next = [...get().sleeves, sleeve];
    const errors = validateSleeves(next.filter((s) => s.accountId === input.accountId));
    if (errors.length > 0) throw new Error(errors.join(' '));
    set({ sleeves: next });
    saveCurrentState(get());
    return sleeve;
  },

  updateSleeve: (id, updates) => {
    if (updates.brokerIds) {
      for (const brokerId of updates.brokerIds) {
        const account = get().brokerAccounts.find((b) => b.id === brokerId);
        if (account && isDataSourceConnection(account)) {
          throw new Error(`${account.name} is a read-only data source and cannot be assigned to a strategy.`);
        }
      }
    }
    const next = get().sleeves.map((s) => {
      if (s.id !== id) return s;
      const merged = { ...s, ...updates, updatedAt: new Date().toISOString() };
      // The sleeve's account is its primary (first) assigned broker.
      if (updates.brokerIds && updates.brokerIds.length > 0) merged.accountId = updates.brokerIds[0];
      return merged;
    });
    const sleeve = next.find((s) => s.id === id);
    if (!sleeve) return;
    const errors = validateSleeves(next.filter((s) => s.accountId === sleeve.accountId));
    if (errors.length > 0) throw new Error(errors.join(' '));
    set({ sleeves: next });
    saveCurrentState(get());
  },

  removeSleeve: (id) => {
    set((state) => ({ sleeves: state.sleeves.filter((s) => s.id !== id), activeSleeveId: state.activeSleeveId === id ? null : state.activeSleeveId }));
    saveCurrentState(get());
  },

  getSleevePlans: (accountId) => { const cashToDeploy = get().cashFlowCashToDeploy ?? undefined;
    const priceLookup = get().targetPriceLookup;
    const state = get();
    const day = new Date().toISOString().slice(0, 10);
    const lotSelectionMethod = state.lotSelectionMethod;
    const specificLotIds = state.specificLotIds;
    if (
      sleevePlansCache &&
      sleevePlansCache.sleeves === state.sleeves &&
      sleevePlansCache.brokerAccounts === state.brokerAccounts &&
      sleevePlansCache.snapshots === state.snapshots &&
      sleevePlansCache.mode === state.rebalanceMode &&
      sleevePlansCache.purchases === state.washSaleRecentPurchases &&
      sleevePlansCache.lotSelectionMethod === lotSelectionMethod &&
      sameStringList(sleevePlansCache.specificLotIds, specificLotIds) &&
      sleevePlansCache.day === day &&
      sleevePlansCache.accountId === accountId && sleevePlansCache.cashToDeploy === cashToDeploy &&
      sleevePlansCache.priceLookup === priceLookup
    ) {
      return sleevePlansCache.plans;
    }
    // Only sleeves assigned to the requested broker (when one is given);
    // otherwise every sleeve. Each sleeve is routed by its own assigned
    // broker -- never by the active broker -- so two strategies on
    // different brokers are planned against different snapshots in the
    // same call, and a sleeve whose broker has no snapshot is reported
    // as blocked instead of being planned against another broker.
    const sleeves = state.sleeves.filter(
      (s) => !accountId || getSleeveBrokerIds(s).includes(accountId) || s.accountId === accountId,
    );
    if (sleeves.length === 0) return [];
    const byBroker = new Map<string, Sleeve[]>();
    for (const sleeve of sleeves) {
      const brokerId = getSleeveBrokerId(sleeve);
      const group = byBroker.get(brokerId) ?? [];
      group.push(sleeve);
      byBroker.set(brokerId, group);
    }
    const assigned: AssignedSleevePlan[] = [];
    for (const [brokerId, group] of byBroker) {
      const broker = state.brokerAccounts.find((b) => b.id === brokerId);
      const brokerName = broker?.name ?? brokerId;
      // With an explicit account, that account's snapshot is the source;
      // otherwise each broker's own snapshot.
      const snapshot = accountId ? state.snapshots[accountId] : state.snapshots[brokerId];
      if (!brokerId) {
        for (const sleeve of group) {
          assigned.push({
            status: 'blocked',
            sleeve,
            brokerId: '',
            brokerName: '',
            reason: 'No broker assigned to this strategy yet. Choose a broker for it in the Rebalance tab.',
          });
        }
        continue;
      }
      if (!snapshot) {
        for (const sleeve of group) {
          assigned.push({
            status: 'blocked',
            sleeve,
            brokerId,
            brokerName,
            reason:
              broker?.type === 'mcp'
                ? getSleeveBrokerBlockedMessage(brokerName)
                : `No snapshot for ${brokerName} yet. Connect or import holdings to run this strategy.`,
          });
        }
        continue;
      }
      const sleevePlans = calculateSleevePlans(group, snapshot, {
        mode: state.rebalanceMode,
        supportsFractional: broker?.supportsFractional ?? false, cashToDeploy,
        priceLookup,
        // Picks are per snapshot: a sleeve on another broker never sees
        // this broker's picks (see effectiveSpecificLotIds).
        lotSelection: { method: lotSelectionMethod, specificLotIds: effectiveSpecificLotIds(state, snapshot) },
        washSale: {
          asOfDate: new Date().toISOString(),
          taxLots: snapshot.positions.flatMap((position) => getPositionLots(position)),
          lotSelection: { method: lotSelectionMethod, specificLotIds: effectiveSpecificLotIds(state, snapshot) },
          recentPurchases: state.washSaleRecentPurchases,
          // Cross-account, per broker group: a buy (or a recently
          // bought lot) at another connected broker is a repurchase
          // for this broker's loss sale.
          accountId: brokerId,
          accountName: brokerName,
          otherAccountLots: crossAccountLots(state, brokerId),
        },
      });
      for (const sleevePlan of sleevePlans) {
        assigned.push({ status: 'ready', sleeve: sleevePlan.sleeve, plan: sleevePlan, brokerId, brokerName });
      }
    }
    sleevePlansCache = {
      sleeves: state.sleeves,
      brokerAccounts: state.brokerAccounts,
      snapshots: state.snapshots,
      mode: state.rebalanceMode,
      purchases: state.washSaleRecentPurchases,
      lotSelectionMethod,
      specificLotIds,
      day,
      accountId,
      plans: assigned, cashToDeploy, priceLookup,
    };
    return assigned;
  },

  markTradeComplete: (tradeId) => {
    // In live UI, lets user check off trades in the manual checklist
    get().showToast('Order Recorded', `Marked trade ${tradeId.slice(-6)} as completed.`);
  },
});
