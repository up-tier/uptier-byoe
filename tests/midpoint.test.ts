import { describe, expect, it } from 'vitest';
import {
  checkLimitPriceAgainstQuote,
  checkTradesAgainstQuotes,
  MIDPOINT_FAR_DEVIATION_PCT,
  MIDPOINT_WARN_DEVIATION_PCT,
} from '../src/core/orders/midpoint.js';
import type { Quote } from '../src/core/types/broker.js';
import type { PlannedTrade } from '../src/core/types/rebalance.js';

const quote: Quote = { symbol: 'AAPL', bid: 99, ask: 99.5, last: 99.25 };

function trade(overrides: Partial<PlannedTrade> = {}): PlannedTrade {
  return {
    id: 'trade-1',
    symbol: 'AAPL',
    side: 'BUY',
    shares: 10,
    notionalValue: 992.5,
    estimatedPrice: 99.25,
    orderType: 'limit',
    limitPrice: 99.25,
    currentWeight: 0,
    projectedWeight: 0,
    reason: 'rebalance',
    ...overrides,
  };
}

describe('checkLimitPriceAgainstQuote', () => {
  it('is ok at the midpoint', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'BUY', limitPrice: 99.25, quote });
    expect(check.level).toBe('ok');
    expect(check.midpoint).toBeCloseTo(99.25);
    expect(check.spreadPct).toBeCloseTo(0.503, 2);
    expect(check.deviationPct).toBeCloseTo(0);
    expect(check.crossing).toBe(false);
    expect(check.quoteAvailable).toBe(true);
  });

  it('is ok at the ask for a buy', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'BUY', limitPrice: 99.5, quote });
    expect(check.level).toBe('ok');
    expect(check.crossing).toBe(false);
  });

  it('warns when a buy crosses above the ask', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'BUY', limitPrice: 99.75, quote });
    expect(check.level).toBe('warn');
    expect(check.crossing).toBe(true);
    expect(check.message).toContain('above the ask');
  });

  it('warns when a sell crosses below the bid', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'SELL', limitPrice: 98.5, quote });
    expect(check.level).toBe('warn');
    expect(check.crossing).toBe(true);
    expect(check.message).toContain('below the bid');
  });

  it('warns on deviation over 1% even without crossing a wide spread', () => {
    const wide: Quote = { symbol: 'WIDE', bid: 90, ask: 110, last: 100 };
    const check = checkLimitPriceAgainstQuote({ symbol: 'WIDE', side: 'BUY', limitPrice: 102, quote: wide });
    expect(check.level).toBe('warn');
    expect(check.crossing).toBe(false);
    expect(check.deviationPct).toBeCloseTo(2);
  });

  it('is far for a buy well above the ask', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'BUY', limitPrice: 105, quote });
    expect(check.level).toBe('far');
    expect(check.crossing).toBe(true);
    expect(check.deviationPct).toBeCloseTo(5.79, 1);
    expect(check.message).toContain('overpay');
    expect(check.message).toContain('Confirm');
  });

  it('is far for a sell well below the bid', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'SELL', limitPrice: 93, quote });
    expect(check.level).toBe('far');
    expect(check.crossing).toBe(true);
    expect(check.deviationPct).toBeCloseTo(-6.3, 1);
    expect(check.message).toContain('sell too cheaply');
  });

  it('is unknown when there is no quote, and never blocks on a guess', () => {
    const check = checkLimitPriceAgainstQuote({ symbol: 'AAPL', side: 'BUY', limitPrice: 105, quote: null });
    expect(check.level).toBe('unknown');
    expect(check.quoteAvailable).toBe(false);
    expect(check.message).toContain('not blocked on a guess');
  });

  it('is unknown when the quote has no bid or ask', () => {
    const check = checkLimitPriceAgainstQuote({
      symbol: 'AAPL',
      side: 'BUY',
      limitPrice: 105,
      quote: { symbol: 'AAPL', bid: null, ask: null, last: 99.25 },
    });
    expect(check.level).toBe('unknown');
    expect(check.quoteAvailable).toBe(true);
  });

  it('uses the documented thresholds', () => {
    expect(MIDPOINT_WARN_DEVIATION_PCT).toBe(1);
    expect(MIDPOINT_FAR_DEVIATION_PCT).toBe(5);
  });
});

describe('checkTradesAgainstQuotes', () => {
  it('fetches one quote per distinct symbol and checks each trade', async () => {
    const fetched: string[] = [];
    const results = await checkTradesAgainstQuotes(
      [trade(), trade({ id: 'trade-2', shares: 5 }), trade({ id: 'trade-3', symbol: 'MSFT', limitPrice: 300 })],
      async (symbol) => {
        fetched.push(symbol);
        return symbol === 'AAPL' ? quote : { symbol: 'MSFT', bid: 299, ask: 301, last: 300 };
      },
    );
    expect(fetched).toEqual(['AAPL', 'MSFT']);
    expect(results).toHaveLength(3);
    expect(results[0].check.level).toBe('ok');
    expect(results[2].check.level).toBe('ok');
  });

  it('reports a trade without a limit price as unknown', async () => {
    const results = await checkTradesAgainstQuotes([trade({ limitPrice: undefined, orderType: 'market' })], async () => quote);
    expect(results[0].check.level).toBe('unknown');
    expect(results[0].check.message).toContain('limit orders');
  });

  it('reports every trade as unknown when no quote is available', async () => {
    const results = await checkTradesAgainstQuotes([trade()], async () => null);
    expect(results[0].check.level).toBe('unknown');
  });
});
