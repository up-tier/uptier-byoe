/**
 * Share and Dollar Notional Rounding Adapters for whole-share vs fractional brokerages.
 */

export interface RoundingResult {
  shares: number;
  dollarAmount: number;
  remainderCash: number;
}

/**
 * Calculates order size adapted to fractional or whole-share capabilities.
 */
export function calculateOrderSize(
  targetDollarDelta: number,
  lastPrice: number,
  side: 'BUY' | 'SELL',
  supportsFractional: boolean,
  currentSharesOwned = 0
): RoundingResult {
  if (lastPrice <= 0) {
    return { shares: 0, dollarAmount: 0, remainderCash: targetDollarDelta };
  }

  const absDollarTarget = Math.abs(targetDollarDelta);

  if (supportsFractional) {
    // Fractional shares: 4 decimal places precision, 2 decimals for dollars
    let shares = Math.round((absDollarTarget / lastPrice) * 10000) / 10000;
    if (side === 'SELL' && shares > currentSharesOwned) {
      shares = currentSharesOwned;
    }
    const dollarAmount = Math.round(shares * lastPrice * 100) / 100;
    return {
      shares,
      dollarAmount,
      remainderCash: Math.round((absDollarTarget - dollarAmount) * 100) / 100,
    };
  }

  // Whole share mode
  if (side === 'BUY') {
    // Floor buy shares to strictly avoid overdraft
    const wholeShares = Math.floor(absDollarTarget / lastPrice);
    const dollarAmount = Math.round(wholeShares * lastPrice * 100) / 100;
    return {
      shares: wholeShares,
      dollarAmount,
      remainderCash: Math.round((absDollarTarget - dollarAmount) * 100) / 100,
    };
  } else {
    // SELL: Round or floor to owned quantity
    let wholeShares = Math.round(absDollarTarget / lastPrice);
    if (wholeShares > currentSharesOwned) {
      wholeShares = Math.floor(currentSharesOwned);
    }
    const dollarAmount = Math.round(wholeShares * lastPrice * 100) / 100;
    return {
      shares: wholeShares,
      dollarAmount,
      remainderCash: Math.round((absDollarTarget - dollarAmount) * 100) / 100,
    };
  }
}
