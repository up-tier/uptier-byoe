import { describe, it, expect } from 'vitest';
import { parseEtfCsv, blendEtfHoldings } from '../src/core/recipe/etfMirror.js';

describe('etfMirror', () => {
  it('parses standard ETF issuer holdings CSV format', () => {
    const csvData = `
Ticker,Name,Weight (%),Shares Held
AAPL,Apple Inc.,12.50,1500000
MSFT,Microsoft Corp.,10.20,1200000
NVDA,NVIDIA Corp.,8.40,900000
AVGO,Broadcom Inc.,5.10,300000
    `.trim();

    const parsed = parseEtfCsv(csvData);
    expect(parsed.length).toBe(4);
    expect(parsed[0].symbol).toBe('AAPL');
    expect(parsed[0].weight).toBe(12.50);
    expect(parsed[2].symbol).toBe('NVDA');
  });

  it('blends multiple ETFs, trims to Top-N, and strips excluded holdings', () => {
    const etf1 = {
      etfSymbol: 'QQQ',
      blendWeight: 0.6, // 60%
      holdings: [
        { symbol: 'AAPL', weight: 10 },
        { symbol: 'MSFT', weight: 10 },
        { symbol: 'NVDA', weight: 10 },
        { symbol: 'AMZN', weight: 5 },
        { symbol: 'META', weight: 5 },
      ],
    };

    const etf2 = {
      etfSymbol: 'SCHD',
      blendWeight: 0.4, // 40%
      holdings: [
        { symbol: 'AVGO', weight: 8 },
        { symbol: 'HD', weight: 8 },
        { symbol: 'TXN', weight: 8 },
        { symbol: 'AAPL', weight: 4 }, // Overlap in both ETFs!
      ],
    };

    // We blend them, trim to Top-4, and exclude 'NVDA' (e.g. employee RSU)
    const result = blendEtfHoldings({
      sources: [etf1, etf2],
      topNHoldings: 4,
      excludeSymbols: ['NVDA'],
      normalizeWeights: true,
    });

    // NVDA should be tagged as excluded
    const nvda = result.find((w) => w.symbol === 'NVDA');
    expect(nvda?.isExcluded).toBe(true);
    expect(nvda?.weight).toBe(0);

    // Active holdings should sum strictly to 100.00%
    const active = result.filter((w) => !w.isExcluded);
    expect(active.length).toBeLessThanOrEqual(4);

    const sum = active.reduce((acc, curr) => acc + curr.weight, 0);
    expect(Math.round(sum * 100) / 100).toBe(100.00);

    // AAPL was in both ETFs: (10% of 60%) + (4% scaled from 28% in ETF2) => should be high weight
    const aapl = active.find((w) => w.symbol === 'AAPL');
    expect(aapl).toBeDefined();
    expect(aapl!.weight).toBeGreaterThan(15);
  });
});
