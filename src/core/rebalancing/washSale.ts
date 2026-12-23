import type { LotSelection, PlannedTrade, TaxLot, WashSaleDecision } from '../types/rebalance.js';
import { DEFAULT_LOT_SELECTION_METHOD, realizedGainForSale } from './taxLots.js';

/** The wash-sale window: 30 days before and after a loss sale (US tax rule). */
const WASH_SALE_WINDOW_DAYS = 30;

/**
 * Suggested tax-loss-harvest replacements. These are different funds
 * (different indexes / issuers) from the harvested security, so they are
 * not the same security being repurchased. This is a suggestion list, not
 * tax advice, and it is not a claim that any pair is or is not
 * "substantially identical" under IRS rules -- that determination is
 * fact-specific and the user should check it for their own situation.
 */
export const DEFAULT_REPLACEMENTS: Record<string, string> = {
  VOO: 'VTI',
  SPY: 'VTI',
  IVV: 'VTI',
  VTI: 'SCHB',
  SCHB: 'VTI',
  QQQ: 'VUG',
  VUG: 'QQQ',
  SCHX: 'VTI',
  DIA: 'VTI',
};

export interface RecentPurchase {
  symbol: string;
  quantity: number;
  date: string;
  price?: number;
  /**
   * Which connected account the purchase happened at, when known
   * (reconciled buys carry it; a purchase typed in by hand does not).
   * A purchase whose account differs from the account being traded is
   * cross-account evidence: the wash-sale rule spans accounts, so a
   * buy at broker B blocks a loss sale at broker A.
   */
  accountId?: string;
  /** Display name for `accountId` (e.g. 'Fidelity'), used in reasons. */
  accountName?: string;
}

/**
 * A tax lot held at an account other than the one being traded. Lots are
 * repurchase evidence only — they never feed the loss computation, which
 * uses the traded account's own lots. A lot counts only when its
 * purchaseDate falls inside the 30-day window; a lot with no purchase
 * date cannot be placed in the window and is ignored.
 */
export interface CrossAccountLot {
  lot: TaxLot;
  accountId?: string;
  /** Display name for `accountId` (e.g. 'Schwab'), used in reasons. */
  accountName?: string;
}

export interface WashSaleContext {
  /** Date of the planned sales, ISO. Defaults to today. */
  asOfDate?: string;
  /** Tax lots for the holdings being sold. Loss = cost basis above sale price. */
  taxLots?: TaxLot[];
  /** Purchases of the same (or substantially identical) security, before or after the sale. */
  recentPurchases?: RecentPurchase[];
  /** Groups of symbols treated as substantially identical, e.g. [['VOO', 'IVV']]. */
  identicalGroups?: string[][];
  /** Replacement security per harvested symbol. Defaults to DEFAULT_REPLACEMENTS. */
  replacements?: Record<string, string>;
  /**
   * Latest known price per symbol (uppercase symbol -> price), used to
   * price and size replacement trades. A replacement is priced from the
   * REPLACEMENT symbol's own quote here — never from the sold symbol's
   * price — and when no price is available for the replacement symbol no
   * replacement trade is proposed at all (see evaluateWashSale).
   */
  priceLookup?: Record<string, number>;
  /** 'block' (default) removes the risky trade; 'flag' keeps it and warns. */
  mode?: 'block' | 'flag';
  /**
   * The account the planned sale belongs to. A recent purchase (or a
   * lot) is cross-account when its account differs from this one; the
   * decision reason then names the other account. When unset, every
   * purchase is treated as same-account, as before.
   */
  accountId?: string;
  /** Display name for `accountId`, used when naming the other account. */
  accountName?: string;
  /**
   * Tax lots held at accounts other than `accountId`. A lot bought
   * within 30 days of the sale is a repurchase even when no transaction
   * record exists for it. These lots are evidence only: the loss itself
   * is always computed from `taxLots`, the traded account's own lots.
   */
  otherAccountLots?: CrossAccountLot[];
  /**
   * Which lots a sale consumes. The loss that decides whether a sale is
   * a loss sale (and how large it is) is computed from those lots at the
   * sale price — FIFO by default — never from the position's average
   * cost, so a partial sale of a high-cost lot is recognised as a loss
   * even when the position as a whole is at a gain.
   */
  lotSelection?: LotSelection;
}

export interface WashSaleResult {
  allowedTrades: PlannedTrade[];
  blockedTrades: PlannedTrade[];
  decisions: WashSaleDecision[];
  replacementTrades: PlannedTrade[];
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

function daysBetween(a: string, b: string): number {
  const ms = new Date(a).getTime() - new Date(b).getTime();
  return Math.abs(ms) / (1000 * 60 * 60 * 24);
}

function isIdentical(a: string, b: string, groups: string[][]): boolean {
  const x = normalizeSymbol(a);
  const y = normalizeSymbol(b);
  if (x === y) return true;
  return groups.some((group) => {
    const upper = group.map(normalizeSymbol);
    return upper.includes(x) && upper.includes(y);
  });
}

/**
 * Partial-coverage note, appended to every decision that rests on
 * cross-account evidence. The guard can only see accounts connected to
 * BYOE; a spouse's account, an IRA, or a 401(k) the user never connected
 * is invisible to it, so a clean check here is not a guarantee.
 */
const CROSS_ACCOUNT_COVERAGE_NOTE = 'Checked across your connected accounts — accounts not connected to BYOE (spouse, IRA, 401(k)) are not covered.';

/** Display label for an account in a decision reason. */
function accountLabel(accountId: string | undefined, accountName: string | undefined): string {
  return accountName ?? accountId ?? 'another account';
}

/**
 * True when a purchase (or lot) belongs to an account other than the one
 * being traded. Attribution is optional: a purchase with no account
 * attached is treated as same-account, as before. An id match wins over
 * a name match — two brokers could share a display name.
 */
function isCrossAccount(
  purchaseAccountId: string | undefined,
  purchaseAccountName: string | undefined,
  contextAccountId: string | undefined,
  contextAccountName: string | undefined,
): boolean {
  if (purchaseAccountId && contextAccountId) return purchaseAccountId !== contextAccountId;
  if (purchaseAccountName && contextAccountName) return purchaseAccountName !== contextAccountName;
  return false;
}

/**
 * Realised gain/loss for selling `quantity` shares of `symbol` at
 * `salePrice`, from the lots the selection method consumes. Null when no
 * lots are known for the symbol — the guard then cannot tell a loss sale
 * from a gain sale and says so instead of guessing from an average.
 */
function lossForSale(
  symbol: string,
  quantity: number,
  salePrice: number,
  taxLots: TaxLot[],
  selection: LotSelection,
): number | null {
  const lots = taxLots.filter((lot) => normalizeSymbol(lot.symbol) === normalizeSymbol(symbol));
  if (lots.length === 0) return null;
  const gain = realizedGainForSale(lots, quantity, salePrice, selection);
  return gain === null ? null : Math.max(0, -gain);
}

/**
 * Evaluate planned trades for wash-sale risk.
 *
 * A sale is at risk when it is a loss sale AND the same (or substantially
 * identical) security was bought within 30 days before the sale, or is
 * bought (a planned BUY in the same plan) within 30 days after it.
 * Gain sales are never blocked, and a loss sale with no repurchase in the
 * window is allowed -- that is ordinary tax-loss harvesting.
 */
export function evaluateWashSale(
  trades: PlannedTrade[],
  context: WashSaleContext = {},
): WashSaleResult {
  const asOf = context.asOfDate ?? new Date().toISOString();
  const taxLots = context.taxLots ?? [];
  const purchases = context.recentPurchases ?? [];
  const groups = context.identicalGroups ?? [];
  const replacements = context.replacements ?? DEFAULT_REPLACEMENTS;
  const mode = context.mode ?? 'block';
  const lotSelection: LotSelection = context.lotSelection ?? { method: DEFAULT_LOT_SELECTION_METHOD };

  const buys = trades.filter((t) => t.side === 'BUY');
  const blockedTrades: PlannedTrade[] = [];
  const allowedTrades: PlannedTrade[] = [];
  const replacementTrades: PlannedTrade[] = [];
  const decisions: WashSaleDecision[] = [];
  const blockedBuyIds = new Set<string>();

  for (const trade of trades) {
    if (trade.side !== 'SELL') continue;
    const lossAmount = lossForSale(trade.symbol, trade.shares, trade.estimatedPrice, taxLots, lotSelection);
    if (lossAmount === null || lossAmount <= 0) {
      decisions.push({
        tradeId: trade.id,
        symbol: trade.symbol,
        side: 'SELL',
        action: 'allowed',
        reason:
          lossAmount === null
            ? 'No cost-basis information was supplied, so a wash sale could not be determined for this sale.'
            : 'Sale is not at a loss, so the wash-sale rule does not apply.',
        lossAmount: lossAmount ?? undefined,
      });
      continue;
    }
    // ALL planned repurchases of the sold security are wash-sale
    // repurchases, not just the first one found: every one is blocked.
    const plannedRepurchases = buys.filter((buy) => isIdentical(buy.symbol, trade.symbol, groups));
    const inWindow = purchases.filter(
      (p) => isIdentical(p.symbol, trade.symbol, groups) && daysBetween(p.date, asOf) <= WASH_SALE_WINDOW_DAYS,
    );
    // A cross-account purchase is the more informative trigger when
    // both exist: the reason has to name the other account.
    const recentCross = inWindow.find((p) =>
      isCrossAccount(p.accountId, p.accountName, context.accountId, context.accountName),
    );
    const recent = recentCross ?? inWindow[0];
    const recentIsCrossAccount = recentCross !== undefined;
    // A lot bought recently at another account is a repurchase even
    // when no transaction record exists for it. Lots with no purchase
    // date cannot be placed in the window and are ignored.
    const crossLot = (context.otherAccountLots ?? []).find(
      (entry) =>
        isIdentical(entry.lot.symbol, trade.symbol, groups) &&
        entry.lot.purchaseDate !== undefined &&
        daysBetween(entry.lot.purchaseDate, asOf) <= WASH_SALE_WINDOW_DAYS,
    );
    const repurchase = plannedRepurchases[0] ?? null;
    if (!repurchase && !recent && !crossLot) {
      decisions.push({
        tradeId: trade.id,
        symbol: trade.symbol,
        side: 'SELL',
        action: 'allowed',
        reason:
          'Loss sale of $' +
          lossAmount.toFixed(2) +
          ' with no repurchase of the same security within 30 days -- tax-loss harvesting is allowed.',
        lossAmount,
      });
      continue;
    }
    const purchaseDate = recent?.date ?? crossLot?.lot.purchaseDate ?? asOf;
    const crossAccount = recentIsCrossAccount || (recent === undefined && crossLot !== undefined);
    const boughtWording = repurchase
      ? 'planned to be repurchased in this plan'
      : recent
        ? 'bought on ' +
          purchaseDate +
          (recentIsCrossAccount ? ' at ' + accountLabel(recent.accountId, recent.accountName) : '')
        : 'bought on ' +
          purchaseDate +
          ' (lot held at ' +
          accountLabel(crossLot?.accountId, crossLot?.accountName) +
          ')';
    const reason =
      'Loss sale of $' +
      lossAmount.toFixed(2) +
      ' would trigger a wash sale: the same (or substantially identical) security was ' +
      boughtWording +
      ' within 30 days of the sale.' +
      (crossAccount ? ' ' + CROSS_ACCOUNT_COVERAGE_NOTE : '');
    if (mode === 'flag') {
      decisions.push({ tradeId: trade.id, symbol: trade.symbol, side: 'SELL', action: 'flagged', reason, lossAmount, purchaseDate });
      continue;
    }
    blockedTrades.push(trade);
    const replacementSymbol = replacements[normalizeSymbol(trade.symbol)];
    if (repurchase && replacementSymbol) {
      for (const blockedBuy of plannedRepurchases) {
        blockedBuyIds.add(blockedBuy.id);
        if (!blockedTrades.some((t) => t.id === blockedBuy.id)) blockedTrades.push(blockedBuy);
      }
      // Replacement sizing: redirect the total notional the plan was
      // going to spend repurchasing the sold security into the
      // replacement security, priced from the REPLACEMENT symbol's own
      // quote (priceLookup). The sold symbol's shares/price must never
      // be copied across — the two securities do not cost the same, and
      // the executor's cap and price-deviation checks would otherwise
      // validate the replacement against the wrong price. When no quote
      // for the replacement symbol is available, no replacement trade is
      // proposed: inventing a price would fabricate an order.
      const repurchaseNotional = plannedRepurchases.reduce((sum, buy) => sum + buy.notionalValue, 0);
      const replacementNotional = repurchaseNotional > 0 ? repurchaseNotional : trade.notionalValue;
      const replacementPrice = context.priceLookup?.[normalizeSymbol(replacementSymbol)] ?? 0;
      const allowFractional = plannedRepurchases.some((buy) => buy.isFractional) || trade.isFractional;
      let replacementShares = 0;
      let replacementTradeNotional = replacementNotional;
      if (replacementPrice > 0 && replacementNotional > 0) {
        if (allowFractional) {
          replacementShares = Math.round((replacementNotional / replacementPrice) * 10000) / 10000;
        } else {
          replacementShares = Math.floor(replacementNotional / replacementPrice);
          replacementTradeNotional = Math.round(replacementShares * replacementPrice * 100) / 100;
        }
      }
      if (replacementShares > 0) {
        const replacement: PlannedTrade = {
          id: 'trade-replacement-' + trade.symbol + '-' + Date.now() + '-' + Math.random().toString(36).substring(2, 5),
          symbol: replacementSymbol,
          side: 'BUY',
          shares: replacementShares,
          notionalValue: replacementTradeNotional,
          estimatedPrice: replacementPrice,
          orderType: 'limit',
          limitPrice: Math.round(replacementPrice * 100) / 100,
          currentWeight: 0,
          projectedWeight: trade.projectedWeight,
          reason: 'Tax-loss harvest replacement for ' + trade.symbol + ': buy ' + replacementSymbol + ' instead of repurchasing ' + trade.symbol + ' within 30 days.',
          isFractional: !Number.isInteger(replacementShares),
          status: 'PENDING',
        };
        replacementTrades.push(replacement);
        decisions.push({
          tradeId: trade.id,
          symbol: trade.symbol,
          side: 'SELL',
          action: 'replaced',
          reason: reason + ' Proposed replacement: buy ' + replacementSymbol + ' instead.',
          lossAmount,
          purchaseDate,
          replacementSymbol,
          replacementTradeId: replacement.id,
        });
      } else {
        decisions.push({
          tradeId: trade.id,
          symbol: trade.symbol,
          side: 'SELL',
          action: 'blocked',
          reason:
            reason +
            ' A replacement (' + replacementSymbol + ') was suggested, but no price is available for it, so no replacement order was proposed.',
          lossAmount,
          purchaseDate,
          replacementSymbol,
        });
      }
    } else {
      decisions.push({ tradeId: trade.id, symbol: trade.symbol, side: 'SELL', action: 'blocked', reason, lossAmount, purchaseDate });
    }
  }
  for (const trade of trades) {
    if (trade.side === 'SELL') {
      if (!blockedTrades.some((t) => t.id === trade.id)) allowedTrades.push(trade);
      continue;
    }
    if (blockedBuyIds.has(trade.id)) continue;
    allowedTrades.push(trade);
  }
  return { allowedTrades, blockedTrades, decisions, replacementTrades };
}
