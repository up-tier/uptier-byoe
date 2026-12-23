import type { Quote } from '../types/broker.js';
import type { PlannedTrade } from '../types/rebalance.js';

/** Warn when the limit price is more than this far from the midpoint. */
export const MIDPOINT_WARN_DEVIATION_PCT = 1;
/** Require confirmation when the limit price is more than this far from the midpoint. */
export const MIDPOINT_FAR_DEVIATION_PCT = 5;

type MidpointLevel = 'ok' | 'warn' | 'far' | 'unknown';

export interface MidpointCheck {
  level: MidpointLevel;
  quoteAvailable: boolean;
  midpoint: number | null;
  spreadPct: number | null;
  deviationPct: number | null;
  crossing: boolean;
  message: string;
}

export interface MidpointCheckResult {
  trade: PlannedTrade;
  check: MidpointCheck;
}

const money = (n: number) => `$${n.toFixed(2)}`;

/**
 * Compare one limit price with the current bid/ask quote.
 *
 * Never blocks the order and never changes the price: a limit far from the
 * midpoint is flagged so the user can confirm it, and a missing quote is
 * reported as unknown so the order is not blocked on a guess.
 */
export function checkLimitPriceAgainstQuote(args: {
  symbol: string;
  side: 'BUY' | 'SELL';
  limitPrice: number;
  quote: Quote | null;
}): MidpointCheck {
  const { symbol, side, limitPrice, quote } = args;
  if (!quote) {
    return {
      level: 'unknown',
      quoteAvailable: false,
      midpoint: null,
      spreadPct: null,
      deviationPct: null,
      crossing: false,
      message: `No quote available for ${symbol} - the midpoint check was skipped. The order is not blocked on a guess.`,
    };
  }
  if (quote.bid === null || quote.ask === null) {
    return {
      level: 'unknown',
      quoteAvailable: true,
      midpoint: null,
      spreadPct: null,
      deviationPct: null,
      crossing: false,
      message: `The quote for ${symbol} has no bid or ask, so the midpoint check was skipped. The order is not blocked on a guess.`,
    };
  }
  const midpoint = (quote.bid + quote.ask) / 2;
  const spreadPct = midpoint > 0 ? ((quote.ask - quote.bid) / midpoint) * 100 : null;
  const deviationPct = midpoint > 0 ? ((limitPrice - midpoint) / midpoint) * 100 : null;
  const crossing = side === 'BUY' ? limitPrice > quote.ask : limitPrice < quote.bid;
  const absDeviation = Math.abs(deviationPct ?? 0);
  const direction = deviationPct !== null && deviationPct >= 0 ? 'above' : 'below';
  const base = `Limit ${side === 'BUY' ? 'buy' : 'sell'} at ${money(limitPrice)} is ${absDeviation.toFixed(1)}% ${direction} the midpoint ${money(midpoint)} (bid ${money(quote.bid)} / ask ${money(quote.ask)})`;
  const crossText = crossing ? ` and ${side === 'BUY' ? 'above the ask' : 'below the bid'}` : '';
  if (absDeviation > MIDPOINT_FAR_DEVIATION_PCT) {
    return {
      level: 'far',
      quoteAvailable: true,
      midpoint,
      spreadPct,
      deviationPct,
      crossing,
      message: `${base}${crossText} - ${side === 'BUY' ? 'you may overpay' : 'you may sell too cheaply'}. Confirm to place it unchanged.`,
    };
  }
  if (crossing || absDeviation > MIDPOINT_WARN_DEVIATION_PCT) {
    return {
      level: 'warn',
      quoteAvailable: true,
      midpoint,
      spreadPct,
      deviationPct,
      crossing,
      message: `${base}${crossText}.`,
    };
  }
  return {
    level: 'ok',
    quoteAvailable: true,
    midpoint,
    spreadPct,
    deviationPct,
    crossing,
    message: `${base}.`,
  };
}

/**
 * Check each trade's limit price against a quote, fetching one quote per
 * distinct symbol. Trades without a limit price are reported as unknown:
 * the midpoint check only applies to limit orders.
 */
export async function checkTradesAgainstQuotes(
  trades: PlannedTrade[],
  fetchQuote: (symbol: string) => Promise<Quote | null>,
): Promise<MidpointCheckResult[]> {
  const quotes = new Map<string, Quote | null>();
  const results: MidpointCheckResult[] = [];
  for (const trade of trades) {
    if (!quotes.has(trade.symbol)) {
      quotes.set(trade.symbol, await fetchQuote(trade.symbol));
    }
    const limitPrice = trade.limitPrice;
    if (limitPrice === undefined || limitPrice === null) {
      results.push({
        trade,
        check: {
          level: 'unknown',
          quoteAvailable: false,
          midpoint: null,
          spreadPct: null,
          deviationPct: null,
          crossing: false,
          message: `No limit price for ${trade.symbol} - the midpoint check only applies to limit orders.`,
        },
      });
      continue;
    }
    results.push({
      trade,
      check: checkLimitPriceAgainstQuote({
        symbol: trade.symbol,
        side: trade.side,
        limitPrice,
        quote: quotes.get(trade.symbol) ?? null,
      }),
    });
  }
  return results;
}
