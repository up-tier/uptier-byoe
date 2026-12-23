/**
 * Proactive tax-loss harvesting scan (competitive review #1).
 *
 * The wash-sale guard in washSale.ts is reactive: it only fires when a
 * planned trade would be a wash sale. This module is the proactive half:
 * it scans taxable accounts for positions sitting on a loss above the
 * user's thresholds and proposes selling the loser and buying a
 * non-substantially-identical substitute (DEFAULT_REPLACEMENTS), staged
 * for explicit user approval in the Tax-Loss Harvest view — the
 * Alphathena "Morning Review" pattern. Nothing here trades, dispatches,
 * or mutates a plan: the scan only produces proposals, and the view
 * dispatches an approved proposal through the existing
 * executeMcpOrderBatch path.
 *
 * Design choices (documented because the scan has to pick them):
 *
 * - Whole-position sales. A proposal sells the entire position, and the
 *   harvestable loss is the realised loss of that full sale computed
 *   from the position's tax lots under the selected lot-selection
 *   method (via realizedGainForSale) — never from the average cost.
 *   A position at an overall gain is never proposed, even if one lot
 *   is underwater; partial-lot harvesting is a future enhancement.
 * - Sale alone when there is no replacement buy. When a symbol has no
 *   entry in DEFAULT_REPLACEMENTS, or no price is known for the
 *   replacement, or the proceeds buy less than one whole share of it,
 *   the proposal is a sale on its own with a `saleOnlyReason`. The
 *   loss harvest itself is the value; the user decides what to do with
 *   the proceeds. A replacement price is NEVER taken from the sold
 *   symbol's price — the two securities do not cost the same, and
 *   inventing a price would fabricate an order.
 * - Taxable accounts only. Roth IRA and Traditional IRA positions are
 *   skipped (harvesting pays nothing there); an account with no
 *   accountType is treated as taxable, matching the pre-type snapshots.
 * - The wash-sale guard is reused, not reimplemented: each candidate
 *   sale is run through evaluateWashSale with the store's recent
 *   purchases, and a non-'allowed' decision skips the candidate.
 * - Re-harvest guard: a symbol harvested within the last 31 days is
 *   skipped. Dismissal guard: a dismissed proposal is not re-proposed
 *   for 31 days unless its harvestable loss has grown by more than 20%
 *   since dismissal (a material change in the loss profile).
 * - The substitute must be held 31 days before an optional switch-back
 *   to the original symbol; every proposal carries `holdSubstituteUntil`
 *   and the view says so. The switch-back itself is not built.
 */
import type { AccountSnapshot } from '../types/portfolio.js';
import type { LotSelection, PlannedTrade, TaxLot } from '../types/rebalance.js';
import { DEFAULT_LOT_SELECTION_METHOD, consumeLots, getPositionLots, realizedGainForSale } from './taxLots.js';
import { DEFAULT_REPLACEMENTS, evaluateWashSale, type RecentPurchase } from './washSale.js';

/** Default minimum harvestable loss (dollars) for a proposal. */
export const DEFAULT_TLH_MIN_LOSS_DOLLARS = 100;
/** Default minimum decline (percent of cost basis) for a proposal. */
export const DEFAULT_TLH_MIN_DECLINE_PERCENT = 5;
/** Days after a harvest during which the same symbol is not re-harvested. */
const TLH_REHARVEST_HOLD_DAYS = 31;
/** Days after a dismissal during which the same loser is not re-proposed (unless its loss grew materially). */
const TLH_DISMISSAL_HOLD_DAYS = 31;
/** Loss growth that counts as a material change, re-proposing a dismissed loser early. */
const TLH_DISMISSAL_MATERIAL_CHANGE_PERCENT = 20;
/** Days the substitute must be held before an optional switch-back to the original symbol. */
const TLH_HOLD_SUBSTITUTE_DAYS = 31;

const QTY_EPS = 1e-6;

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

function daysBetween(aIso: string, bIso: string): number {
  return Math.abs(new Date(aIso).getTime() - new Date(bIso).getTime()) / (1000 * 60 * 60 * 24);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

/** One taxable (or untyped) account to scan, with its broker routing. */
export interface TlhAccountInput {
  snapshot: AccountSnapshot;
  brokerId: string;
  brokerName: string;
  /** Whole-share default: false sizes the replacement buy in whole shares. */
  supportsFractional: boolean;
}

/** A harvest the user already approved and dispatched (symbol + date). */
export interface AcceptedHarvestRecord {
  symbol: string;
  harvestedAt: string;
  lossAmount: number;
  replacementSymbol?: string;
}

/** A proposal the user dismissed (symbol + date + loss at dismissal). */
export interface DismissedHarvestRecord {
  symbol: string;
  dismissedAt: string;
  lossAmount: number;
}

/**
 * One harvest proposal: sell the whole position at a loss, optionally
 * buy the substitute with the proceeds. `saleOnlyReason` is set when
 * there is no replacement buy (no substitute, no replacement price, or
 * proceeds below one share); the sale is still proposed.
 */
export interface TaxLossHarvestProposal {
  id: string;
  symbol: string;
  brokerId: string;
  brokerName: string;
  shares: number;
  currentPrice: number;
  costBasisPerShare: number;
  costBasisTotal: number;
  proceeds: number;
  /** Positive dollars of loss this sale would realise. */
  harvestableLoss: number;
  /** Loss as a percent of the position's cost basis. */
  declinePercent: number;
  /** harvestableLoss × assumed marginal rate — an estimate, not tax advice. */
  estimatedTaxSaved: number;
  replacementSymbol?: string;
  replacementPrice?: number;
  replacementShares?: number;
  replacementNotional?: number;
  saleOnlyReason?: string;
  /** The lots this sale would consume, in consumption order. */
  lotsConsumed: TaxLot[];
  /** Hold the substitute until this date before switching back. */
  holdSubstituteUntil: string;
  scannedAt: string;
}

/** Why a losing position produced no proposal (shown in the view). */
export type TlhSkipReason =
  | 'non-taxable-account'
  | 'excluded'
  | 'harvested-recently'
  | 'wash-sale-blocked'
  | 'dismissed-recently';

export interface SkippedHarvestCandidate {
  symbol: string;
  brokerId: string;
  brokerName: string;
  harvestableLoss: number;
  reason: TlhSkipReason;
  detail: string;
}

export interface TaxLossHarvestScanInput {
  accounts: TlhAccountInput[];
  /**
   * Latest known price per symbol (uppercase symbol -> price), used to
   * price replacement buys. Built from snapshot last prices plus the
   * broker's target quotes. A replacement with no entry here gets no
   * buy — its price is never taken from the sold symbol.
   */
  priceLookup: Record<string, number>;
  /** Symbols flagged "Do Not Touch" (recipe excludedHoldings + isExcluded targets). */
  excludedSymbols: string[];
  minLossDollars: number;
  minDeclinePercent: number;
  assumedMarginalTaxRatePercent: number;
  lotSelection?: LotSelection;
  recentPurchases?: RecentPurchase[];
  acceptedHarvests?: AcceptedHarvestRecord[];
  dismissedProposals?: DismissedHarvestRecord[];
  replacements?: Record<string, string>;
  /** ISO date the scan runs as. Defaults to now. */
  asOfDate?: string;
}

export interface TaxLossHarvestScanResult {
  scannedAt: string;
  proposals: TaxLossHarvestProposal[];
  skipped: SkippedHarvestCandidate[];
  totalHarvestableLoss: number;
  estimatedTaxSaved: number;
}

/** True when harvesting in this account can pay: taxable accounts only. */
export function isTaxableAccount(snapshot: AccountSnapshot): boolean {
  return (
    snapshot.accountType === undefined ||
    snapshot.accountType === 'Taxable' ||
    snapshot.accountType === 'Individual'
  );
}

/**
 * Scan taxable accounts for harvestable losses.
 *
 * Pure: no I/O, no store access, no trades. Every candidate is checked
 * against the thresholds, the 31-day re-harvest and dismissal guards,
 * the "Do Not Touch" list, and the wash-sale guard before it becomes a
 * proposal.
 */
export function scanTaxLossHarvest(input: TaxLossHarvestScanInput): TaxLossHarvestScanResult {
  const asOf = input.asOfDate ?? new Date().toISOString();
  const replacements = input.replacements ?? DEFAULT_REPLACEMENTS;
  const lotSelection: LotSelection = input.lotSelection ?? { method: DEFAULT_LOT_SELECTION_METHOD };
  const excluded = new Set(input.excludedSymbols.map(normalizeSymbol));
  const acceptedHarvests = input.acceptedHarvests ?? [];
  const dismissedProposals = input.dismissedProposals ?? [];
  const recentPurchases = input.recentPurchases ?? [];

  const proposals: TaxLossHarvestProposal[] = [];
  const skipped: SkippedHarvestCandidate[] = [];

  for (const account of input.accounts) {
    const { snapshot, brokerId, brokerName } = account;
    const taxable = isTaxableAccount(snapshot);
    for (const position of snapshot.positions) {
      if (position.isCashEquivalent) continue;
      if (position.quantity <= QTY_EPS) continue;
      const symbol = normalizeSymbol(position.symbol);
      const lots = getPositionLots(position);
      if (lots.length === 0) continue; // No cost basis known: no loss can be computed.
      const price = position.lastPrice;
      if (!(price > 0)) continue;
      const gain = realizedGainForSale(lots, position.quantity, price, lotSelection);
      if (gain === null || gain >= 0) continue; // At a gain (or no basis): not a loser.
      const harvestableLoss = round2(-gain);
      const costBasisTotal = lots.reduce((sum, lot) => sum + lot.quantity * lot.costBasisPerShare, 0);
      if (costBasisTotal <= 0) continue;
      const declinePercent = round2((harvestableLoss / costBasisTotal) * 100);

      // Policy skips: each one is recorded so the view can say why a
      // loser produced no proposal.
      if (!taxable) {
        skipped.push({
          symbol, brokerId, brokerName, harvestableLoss,
          reason: 'non-taxable-account',
          detail: `${symbol} is down ${formatMoney(harvestableLoss)} in ${snapshot.accountType ?? 'this account'}, but harvesting only pays in taxable accounts.`,
        });
        continue;
      }
      if (excluded.has(symbol)) {
        skipped.push({
          symbol, brokerId, brokerName, harvestableLoss,
          reason: 'excluded',
          detail: `${symbol} is flagged "Do Not Touch" (e.g. employer RSUs), so it is never harvested.`,
        });
        continue;
      }
      const recentHarvest = acceptedHarvests.find(
        (record) =>
          normalizeSymbol(record.symbol) === symbol &&
          daysBetween(record.harvestedAt, asOf) < TLH_REHARVEST_HOLD_DAYS,
      );
      if (recentHarvest) {
        skipped.push({
          symbol, brokerId, brokerName, harvestableLoss,
          reason: 'harvested-recently',
          detail: `${symbol} was harvested on ${recentHarvest.harvestedAt.slice(0, 10)}; it is not re-harvested within ${TLH_REHARVEST_HOLD_DAYS} days.`,
        });
        continue;
      }
      const dismissal = dismissedProposals.find((record) => normalizeSymbol(record.symbol) === symbol);
      if (
        dismissal &&
        daysBetween(dismissal.dismissedAt, asOf) < TLH_DISMISSAL_HOLD_DAYS &&
        harvestableLoss <= dismissal.lossAmount * (1 + TLH_DISMISSAL_MATERIAL_CHANGE_PERCENT / 100)
      ) {
        skipped.push({
          symbol, brokerId, brokerName, harvestableLoss,
          reason: 'dismissed-recently',
          detail: `${symbol} was dismissed on ${dismissal.dismissedAt.slice(0, 10)}; it is not re-proposed for ${TLH_DISMISSAL_HOLD_DAYS} days unless its loss grows by more than ${TLH_DISMISSAL_MATERIAL_CHANGE_PERCENT}%.`,
        });
        continue;
      }

      // Thresholds: both must hold.
      if (harvestableLoss < input.minLossDollars || declinePercent < input.minDeclinePercent) continue;

      // Wash-sale guard, reused: a repurchase of the same (or
      // substantially identical) security within 30 days blocks the
      // harvest. The guard sees only this one sell — the replacement
      // buy is a different security, so it cannot trip the guard.
      const sellTrade: PlannedTrade = {
        id: `tlh-sell-${symbol}-${brokerId}`,
        symbol,
        side: 'SELL',
        shares: position.quantity,
        notionalValue: round2(position.quantity * price),
        estimatedPrice: price,
        orderType: 'limit',
        limitPrice: round2(price),
        currentWeight: 0,
        projectedWeight: 0,
        reason: `Tax-loss harvest: sell ${symbol} at a ${formatMoney(harvestableLoss)} loss.`,
        isFractional: !Number.isInteger(position.quantity),
        status: 'PENDING',
      };
      const guard = evaluateWashSale([sellTrade], {
        asOfDate: asOf,
        taxLots: lots,
        recentPurchases,
        lotSelection,
        mode: 'block',
      });
      const decision = guard.decisions.find((d) => d.tradeId === sellTrade.id);
      if (decision && decision.action !== 'allowed') {
        skipped.push({
          symbol, brokerId, brokerName, harvestableLoss,
          reason: 'wash-sale-blocked',
          detail: decision.reason,
        });
        continue;
      }

      // Replacement buy, sized from the sale proceeds and priced from
      // the REPLACEMENT symbol's own quote — never from the sold
      // symbol's price. No price (or no substitute, or proceeds below
      // one share) means a sale-only proposal; see the module header.
      const replacementSymbol = replacements[symbol];
      const proceeds = round2(position.quantity * price);
      const consumption = consumeLots(lots, position.quantity, price, lotSelection);
      const averageCost = costBasisTotal / position.quantity;
      let replacementPrice: number | undefined;
      let replacementShares: number | undefined;
      let replacementNotional: number | undefined;
      let saleOnlyReason: string | undefined;
      if (!replacementSymbol) {
        saleOnlyReason = `No substitute suggestion for ${symbol} — the sale is proposed on its own; use the proceeds as you like.`;
      } else {
        const quoted = input.priceLookup[normalizeSymbol(replacementSymbol)];
        if (!(quoted !== undefined && quoted > 0)) {
          saleOnlyReason =
            `No price is available for ${replacementSymbol}, so no replacement buy is proposed. ` +
            `The replacement price is never taken from the sold symbol's price.`;
        } else {
          replacementPrice = quoted;
          if (account.supportsFractional) {
            replacementShares = round4(proceeds / quoted);
            replacementNotional = round2(replacementShares * quoted);
          } else {
            replacementShares = Math.floor(proceeds / quoted);
            replacementNotional = round2(replacementShares * quoted);
          }
          if (replacementShares <= QTY_EPS) {
            saleOnlyReason = `The sale proceeds buy less than one share of ${replacementSymbol} at ${formatMoney(quoted)}, so no replacement buy is proposed.`;
            replacementPrice = undefined;
            replacementShares = undefined;
            replacementNotional = undefined;
          }
        }
      }

      proposals.push({
        id: `tlh-${symbol}-${brokerId}-${asOf.slice(0, 10)}`,
        symbol,
        brokerId,
        brokerName,
        shares: position.quantity,
        currentPrice: price,
        costBasisPerShare: round2(averageCost),
        costBasisTotal: round2(costBasisTotal),
        proceeds,
        harvestableLoss,
        declinePercent,
        estimatedTaxSaved: round2(harvestableLoss * (input.assumedMarginalTaxRatePercent / 100)),
        replacementSymbol,
        replacementPrice,
        replacementShares,
        replacementNotional,
        saleOnlyReason,
        lotsConsumed: consumption.consumed.map((lot) => ({
          symbol,
          quantity: lot.quantity,
          costBasisPerShare: lot.costBasisPerShare,
          purchaseDate: lot.purchaseDate,
          ...(lot.lotId ? { id: lot.lotId } : {}),
        })),
        holdSubstituteUntil: addDays(asOf, TLH_HOLD_SUBSTITUTE_DAYS).slice(0, 10),
        scannedAt: asOf,
      });
    }
  }

  const totalHarvestableLoss = round2(proposals.reduce((sum, p) => sum + p.harvestableLoss, 0));
  const estimatedTaxSaved = round2(proposals.reduce((sum, p) => sum + p.estimatedTaxSaved, 0));
  return { scannedAt: asOf, proposals, skipped, totalHarvestableLoss, estimatedTaxSaved };
}

function formatMoney(value: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
}

/**
 * The planned trades for an approved proposal, for the existing
 * Approve & Dispatch flow (executeMcpOrderBatch): the sell first, then
 * the replacement buy when the proposal has one. Limit orders at the
 * scanned prices, like the rebalancer's trades. The sell carries the
 * realised loss and the lots it would consume, as the rebalancer's
 * sells do.
 */
export function proposalToPlannedTrades(
  proposal: TaxLossHarvestProposal,
  options: { asOfDate?: string } = {},
): PlannedTrade[] {
  const asOf = options.asOfDate ?? proposal.scannedAt;
  const trades: PlannedTrade[] = [
    {
      id: `tlh-sell-${proposal.symbol}-${proposal.brokerId}-${asOf.slice(0, 10)}`,
      symbol: proposal.symbol,
      side: 'SELL',
      shares: proposal.shares,
      notionalValue: proposal.proceeds,
      estimatedPrice: proposal.currentPrice,
      orderType: 'limit',
      limitPrice: round2(proposal.currentPrice),
      currentWeight: 0,
      projectedWeight: 0,
      reason: `Tax-loss harvest: sell ${proposal.symbol} at a ${formatMoney(proposal.harvestableLoss)} loss.`,
      isFractional: !Number.isInteger(proposal.shares),
      status: 'PENDING',
      realizedGainLoss: -proposal.harvestableLoss,
      lotsConsumed: proposal.lotsConsumed.map((lot) => ({
        lotId: lot.id,
        quantity: lot.quantity,
        costBasisPerShare: lot.costBasisPerShare,
        purchaseDate: lot.purchaseDate,
        gainLoss: round2((proposal.currentPrice - lot.costBasisPerShare) * lot.quantity),
      })),
    },
  ];
  if (
    proposal.replacementSymbol &&
    proposal.replacementPrice !== undefined &&
    proposal.replacementShares !== undefined &&
    proposal.replacementNotional !== undefined
  ) {
    trades.push({
      id: `tlh-buy-${proposal.replacementSymbol}-${proposal.brokerId}-${asOf.slice(0, 10)}`,
      symbol: proposal.replacementSymbol,
      side: 'BUY',
      shares: proposal.replacementShares,
      notionalValue: proposal.replacementNotional,
      estimatedPrice: proposal.replacementPrice,
      orderType: 'limit',
      limitPrice: round2(proposal.replacementPrice),
      currentWeight: 0,
      projectedWeight: 0,
      reason: `Tax-loss harvest replacement for ${proposal.symbol}: buy ${proposal.replacementSymbol} instead of repurchasing ${proposal.symbol} within 30 days. Hold until ${proposal.holdSubstituteUntil} before switching back.`,
      isFractional: !Number.isInteger(proposal.replacementShares),
      status: 'PENDING',
    });
  }
  return trades;
}
