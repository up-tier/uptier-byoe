/**
 * Tax-loss harvesting scan engine tests (competitive review #1).
 *
 * The scan is pure: snapshots + price lookup + lots in, proposals out.
 * These tests pin the thresholds, the replacement rules (never priced
 * from the sold symbol), the taxable-only gate, the RSU skip, the
 * 31-day re-harvest and dismissal guards, and the reused wash-sale
 * guard — plus the planned trades an approved proposal dispatches.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TLH_MIN_DECLINE_PERCENT,
  DEFAULT_TLH_MIN_LOSS_DOLLARS,
  isTaxableAccount,
  proposalToPlannedTrades,
  scanTaxLossHarvest,
  type TaxLossHarvestScanInput,
  type TlhAccountInput,
  type TlhSkipReason,
} from '../src/core/rebalancing/taxLossHarvest.js';
import type { AccountSnapshot, PositionHolding } from '../src/core/types/portfolio.js';
import type { TaxLot } from '../src/core/types/rebalance.js';

const AS_OF = '2026-12-07T12:00:00.000Z';

function lot(symbol: string, quantity: number, costBasisPerShare: number, purchaseDate?: string): TaxLot {
  return { symbol, quantity, costBasisPerShare, purchaseDate };
}

function position(
  symbol: string,
  quantity: number,
  lastPrice: number,
  lots: TaxLot[],
  extra: Partial<PositionHolding> = {},
): PositionHolding {
  const costBasis = lots.reduce((sum, l) => sum + l.quantity * l.costBasisPerShare, 0) / Math.max(1, quantity);
  return {
    symbol,
    quantity,
    lastPrice,
    currentValue: quantity * lastPrice,
    costBasis,
    lots,
    ...extra,
  };
}

function snapshot(
  accountId: string,
  positions: PositionHolding[],
  accountType?: AccountSnapshot['accountType'],
): AccountSnapshot {
  return {
    accountId,
    brokerName: 'Test Broker',
    accountType,
    settledCash: 0,
    unsettledCash: 0,
    cashSweeps: [],
    positions,
    totalCash: 0,
    totalInvestedEquity: positions.reduce((sum, p) => sum + p.currentValue, 0),
    totalAccountValue: positions.reduce((sum, p) => sum + p.currentValue, 0),
    lastUpdated: AS_OF,
  };
}

/** VOO: 10 shares, cost $500, now $450 — a $500 loss, 10% down. */
function vooLoser(price = 450): PositionHolding {
  return position('VOO', 10, price, [lot('VOO', 10, 500, '2025-01-15')]);
}

function baseInput(overrides: Partial<TaxLossHarvestScanInput> = {}): TaxLossHarvestScanInput {
  const account: TlhAccountInput = {
    snapshot: snapshot('acc-1', [vooLoser()], 'Taxable'),
    brokerId: 'acc-1',
    brokerName: 'Test Broker',
    supportsFractional: false,
  };
  return {
    accounts: [account],
    priceLookup: { VTI: 250 },
    excludedSymbols: [],
    minLossDollars: DEFAULT_TLH_MIN_LOSS_DOLLARS,
    minDeclinePercent: DEFAULT_TLH_MIN_DECLINE_PERCENT,
    assumedMarginalTaxRatePercent: 22,
    asOfDate: AS_OF,
    ...overrides,
  };
}

describe('scanTaxLossHarvest', () => {
  it('proposes selling the loser and buying the substitute with the proceeds', () => {
    const result = scanTaxLossHarvest(baseInput());
    expect(result.proposals).toHaveLength(1);
    const proposal = result.proposals[0];
    expect(proposal.symbol).toBe('VOO');
    expect(proposal.harvestableLoss).toBe(500);
    expect(proposal.declinePercent).toBe(10);
    expect(proposal.proceeds).toBe(4500);
    expect(proposal.estimatedTaxSaved).toBe(110); // $500 × 22%
    // Replacement: VTI at $250 from the lookup, whole shares: $4,500 / $250 = 18.
    expect(proposal.replacementSymbol).toBe('VTI');
    expect(proposal.replacementPrice).toBe(250);
    expect(proposal.replacementShares).toBe(18);
    expect(proposal.replacementNotional).toBe(4500);
    expect(proposal.saleOnlyReason).toBeUndefined();
    // The substitute must be held 31 days before switching back.
    expect(proposal.holdSubstituteUntil).toBe('2027-01-07');
    expect(proposal.lotsConsumed).toHaveLength(1);
    expect(proposal.lotsConsumed[0].costBasisPerShare).toBe(500);
    expect(result.totalHarvestableLoss).toBe(500);
    expect(result.estimatedTaxSaved).toBe(110);
  });

  it('sizes the replacement buy in fractional shares when the broker supports them', () => {
    const input = baseInput();
    input.accounts[0].supportsFractional = true;
    input.priceLookup = { VTI: 333 };
    const result = scanTaxLossHarvest(input);
    const proposal = result.proposals[0];
    // $4,500 / $333 = 13.5135 shares (4dp), not floored to 13.
    expect(proposal.replacementShares).toBe(13.5135);
    expect(proposal.replacementNotional).toBe(4500); // 13.5135 × $333 = $4,499.9955 → $4,500.00
  });

  it('skips a loser below the minimum loss threshold', () => {
    const input = baseInput();
    input.accounts[0].snapshot = snapshot('acc-1', [vooLoser(495)], 'Taxable'); // $50 loss
    expect(scanTaxLossHarvest(input).proposals).toHaveLength(0);
  });

  it('skips a loser below the minimum decline percent', () => {
    const input = baseInput();
    // $500 loss is above the dollar threshold, but only 2% down on a $25,000 basis.
    input.accounts[0].snapshot = snapshot(
      'acc-1',
      [position('VOO', 50, 490, [lot('VOO', 50, 500, '2025-01-15')])],
      'Taxable',
    );
    expect(scanTaxLossHarvest(input).proposals).toHaveLength(0);
  });

  it('proposes a loss exactly at the thresholds', () => {
    const input = baseInput({ minLossDollars: 500, minDeclinePercent: 10 });
    expect(scanTaxLossHarvest(input).proposals).toHaveLength(1);
  });

  it('skips positions at a gain and positions with no known cost basis', () => {
    const input = baseInput();
    input.accounts[0].snapshot = snapshot(
      'acc-1',
      [
        vooLoser(550), // at a gain
        { symbol: 'XYZ', quantity: 5, lastPrice: 10, currentValue: 50 }, // no basis at all
      ],
      'Taxable',
    );
    expect(scanTaxLossHarvest(input).proposals).toHaveLength(0);
  });

  it('harvests a position with only an average cost basis, via the synthesised lot', () => {
    const input = baseInput();
    input.accounts[0].snapshot = snapshot(
      'acc-1',
      [{ symbol: 'VOO', quantity: 10, lastPrice: 450, currentValue: 4500, costBasis: 500 }],
      'Taxable',
    );
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].harvestableLoss).toBe(500);
  });

  it('consumes lots in FIFO order for the proposal', () => {
    const input = baseInput();
    input.accounts[0].snapshot = snapshot(
      'acc-1',
      [
        position('VOO', 20, 400, [
          lot('VOO', 10, 500, '2024-01-10'),
          lot('VOO', 10, 300, '2025-06-01'),
        ]),
      ],
      'Taxable',
    );
    // Full sale: (400-500)*10 + (400-300)*10 = -$1,000 + $1,000 = $0 net — no loss.
    // At $350: (350-500)*10 + (350-300)*10 = -$1,500 + $500 = -$1,000 loss, 12.5% down.
    input.accounts[0].snapshot.positions[0].lastPrice = 350;
    input.accounts[0].snapshot.positions[0].currentValue = 20 * 350;
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].harvestableLoss).toBe(1000);
    expect(result.proposals[0].lotsConsumed.map((l) => l.purchaseDate)).toEqual(['2024-01-10', '2025-06-01']);
  });

  it('skips non-taxable accounts and records why', () => {
    expect(isTaxableAccount(snapshot('a', [], 'Roth IRA'))).toBe(false);
    expect(isTaxableAccount(snapshot('a', [], 'Traditional IRA'))).toBe(false);
    expect(isTaxableAccount(snapshot('a', [], 'Taxable'))).toBe(true);
    expect(isTaxableAccount(snapshot('a', [], 'Individual'))).toBe(true);
    expect(isTaxableAccount(snapshot('a', []))).toBe(true); // untyped: treated as taxable

    const input = baseInput();
    input.accounts = [
      { snapshot: snapshot('ira', [vooLoser()], 'Roth IRA'), brokerId: 'ira', brokerName: 'IRA Broker', supportsFractional: false },
      { snapshot: snapshot('trad', [vooLoser()], 'Traditional IRA'), brokerId: 'trad', brokerName: 'IRA Broker', supportsFractional: false },
      { snapshot: snapshot('tax', [vooLoser()], 'Taxable'), brokerId: 'tax', brokerName: 'Tax Broker', supportsFractional: false },
    ];
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].brokerId).toBe('tax');
    expect(result.skipped).toHaveLength(2);
    const reasons: TlhSkipReason[] = result.skipped.map((s) => s.reason);
    expect(reasons).toEqual(['non-taxable-account', 'non-taxable-account']);
  });

  it('skips excluded / "Do Not Touch" holdings', () => {
    const input = baseInput({ excludedSymbols: ['voo'] });
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toBe('excluded');
  });

  it('does not re-harvest a symbol harvested within the last 31 days', () => {
    const harvestedRecently = baseInput({
      acceptedHarvests: [{ symbol: 'VOO', harvestedAt: '2026-11-20T10:00:00.000Z', lossAmount: 500, replacementSymbol: 'VTI' }],
    });
    const result = scanTaxLossHarvest(harvestedRecently);
    expect(result.proposals).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('harvested-recently');

    const harvestedLongAgo = baseInput({
      acceptedHarvests: [{ symbol: 'VOO', harvestedAt: '2026-10-01T10:00:00.000Z', lossAmount: 500, replacementSymbol: 'VTI' }],
    });
    expect(scanTaxLossHarvest(harvestedLongAgo).proposals).toHaveLength(1);
  });

  it('skips a loser whose sale would be wash-sale-blocked by a recent repurchase', () => {
    const input = baseInput({
      recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-11-25T00:00:00.000Z' }],
    });
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toBe('wash-sale-blocked');
    expect(result.skipped[0].detail).toContain('wash sale');
  });

  it('proposes the harvest when the repurchase is outside the 30-day window', () => {
    const input = baseInput({
      recentPurchases: [{ symbol: 'VOO', quantity: 5, date: '2026-10-01T00:00:00.000Z' }],
    });
    expect(scanTaxLossHarvest(input).proposals).toHaveLength(1);
  });

  it('does not re-propose a dismissed loser within 31 days unless its loss grew materially', () => {
    const dismissed = baseInput({
      dismissedProposals: [{ symbol: 'VOO', dismissedAt: '2026-11-25T00:00:00.000Z', lossAmount: 500 }],
    });
    const result = scanTaxLossHarvest(dismissed);
    expect(result.proposals).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('dismissed-recently');

    // Same dismissal, but the loss has grown 30% since ($500 -> $650): re-propose.
    const grown = baseInput({
      dismissedProposals: [{ symbol: 'VOO', dismissedAt: '2026-11-25T00:00:00.000Z', lossAmount: 500 }],
    });
    grown.accounts[0].snapshot = snapshot('acc-1', [vooLoser(435)], 'Taxable'); // $650 loss
    expect(scanTaxLossHarvest(grown).proposals).toHaveLength(1);

    // Dismissal older than 31 days: re-propose even at the same loss.
    const stale = baseInput({
      dismissedProposals: [{ symbol: 'VOO', dismissedAt: '2026-10-01T00:00:00.000Z', lossAmount: 500 }],
    });
    expect(scanTaxLossHarvest(stale).proposals).toHaveLength(1);
  });

  it('proposes a sale alone when the symbol has no substitute mapping', () => {
    const input = baseInput();
    input.accounts[0].snapshot = snapshot(
      'acc-1',
      [position('AAPL', 10, 150, [lot('AAPL', 10, 200, '2025-02-01')])],
      'Taxable',
    );
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(1);
    const proposal = result.proposals[0];
    expect(proposal.replacementSymbol).toBeUndefined();
    expect(proposal.replacementShares).toBeUndefined();
    expect(proposal.saleOnlyReason).toContain('No substitute suggestion');
  });

  it('proposes a sale alone when the replacement has no price — never priced from the sold symbol', () => {
    const input = baseInput({ priceLookup: {} });
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(1);
    const proposal = result.proposals[0];
    expect(proposal.replacementSymbol).toBe('VTI');
    expect(proposal.replacementPrice).toBeUndefined();
    expect(proposal.replacementShares).toBeUndefined();
    expect(proposal.saleOnlyReason).toContain('No price is available for VTI');
    expect(proposal.saleOnlyReason).toContain('never taken from the sold symbol');
  });

  it('proposes a sale alone when the proceeds buy less than one whole share of the substitute', () => {
    const input = baseInput({ priceLookup: { VTI: 10000 } });
    const result = scanTaxLossHarvest(input);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].replacementShares).toBeUndefined();
    expect(result.proposals[0].saleOnlyReason).toContain('less than one share');
  });

  it('skips cash equivalents', () => {
    const input = baseInput();
    input.accounts[0].snapshot = snapshot(
      'acc-1',
      [position('VOO', 10, 450, [lot('VOO', 10, 500, '2025-01-15')], { isCashEquivalent: true })],
      'Taxable',
    );
    expect(scanTaxLossHarvest(input).proposals).toHaveLength(0);
  });
});

describe('proposalToPlannedTrades', () => {
  it('builds the sell + replacement buy for the existing dispatch flow', () => {
    const [proposal] = scanTaxLossHarvest(baseInput()).proposals;
    const trades = proposalToPlannedTrades(proposal);
    expect(trades).toHaveLength(2);
    const [sell, buy] = trades;
    expect(sell.side).toBe('SELL');
    expect(sell.symbol).toBe('VOO');
    expect(sell.shares).toBe(10);
    expect(sell.orderType).toBe('limit');
    expect(sell.limitPrice).toBe(450);
    expect(sell.realizedGainLoss).toBe(-500);
    expect(sell.lotsConsumed).toHaveLength(1);
    expect(buy.side).toBe('BUY');
    expect(buy.symbol).toBe('VTI');
    expect(buy.shares).toBe(18);
    expect(buy.estimatedPrice).toBe(250);
    expect(buy.limitPrice).toBe(250);
    expect(buy.reason).toContain('Hold until 2027-01-07');
  });

  it('builds only the sell for a sale-only proposal', () => {
    const [proposal] = scanTaxLossHarvest(baseInput({ priceLookup: {} })).proposals;
    const trades = proposalToPlannedTrades(proposal);
    expect(trades).toHaveLength(1);
    expect(trades[0].side).toBe('SELL');
  });
});
