import { describe, expect, it } from 'vitest';
import { formatShares, formatTradeInstruction } from '../src/ui/components/format.js';

const buy = {
  side: 'BUY',
  shares: 12,
  symbol: 'VTI',
  notionalValue: 3012.45,
  estimatedPrice: 251.04,
  limitPrice: 251.04,
};

describe('copied trade instructions', () => {
  it('includes the limit price the order will be placed at', () => {
    expect(formatTradeInstruction(buy)).toBe('BUY 12 shares of VTI @ $251.04 limit (~$3012.45)');
    expect(formatTradeInstruction({ ...buy, side: 'SELL', limitPrice: 74.1 })).toContain('@ $74.10 limit');
  });

  it('falls back to the estimated price when a trade has no limit price', () => {
    const { limitPrice: _dropped, ...noLimit } = buy;
    expect(formatTradeInstruction(noLimit)).toBe('BUY 12 shares of VTI @ ~$251.04 (~$3012.45)');
  });

  it('prints whole shares plain and fractional shares trimmed to 4 decimals', () => {
    expect(formatShares(12)).toBe('12');
    expect(formatShares(3.4729)).toBe('3.4729');
    expect(formatShares(0.5)).toBe('0.5');
    expect(formatShares(2.25)).toBe('2.25');
    expect(formatTradeInstruction({ ...buy, shares: 3.4729, notionalValue: 1083.25 })).toBe(
      'BUY 3.4729 shares of VTI @ $251.04 limit (~$1083.25)',
    );
  });
});
