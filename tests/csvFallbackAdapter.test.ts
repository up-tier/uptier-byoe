import { describe, it, expect } from 'vitest';
import { parseBrokerageCsv } from '../src/core/broker/csvFallbackAdapter.js';

describe('csvFallbackAdapter', () => {
  it('parses Fidelity CSV with SPAXX money market sweep fund', () => {
    const fidelityCsv = `
Brokerage - Individual
Account Number,Symbol,Description,Quantity,Last Price,Current Value
12345678,AAPL,APPLE INC,25.000,225.50,5637.50
12345678,NVDA,NVIDIA CORP,40.000,135.00,5400.00
12345678,SPAXX,FIDELITY GOVERNMENT MONEY MARKET,1500.000,1.00,1500.00
12345678,Pending Activity,CASH,0,0,0
    `.trim();

    const snapshot = parseBrokerageCsv(fidelityCsv);
    expect(snapshot.brokerName).toBe('Fidelity');
    expect(snapshot.positions.length).toBe(2); // AAPL, NVDA
    expect(snapshot.cashSweeps.length).toBe(1); // SPAXX
    expect(snapshot.cashSweeps[0].symbol).toBe('SPAXX');
    expect(snapshot.cashSweeps[0].balance).toBe(1500.00);

    expect(snapshot.totalCash).toBe(1500.00);
    expect(snapshot.totalInvestedEquity).toBe(11037.50);
    expect(snapshot.totalAccountValue).toBe(12537.50);
  });

  it('parses Vanguard CSV with VMFXX and explicit cash balance', () => {
    const vanguardCsv = `
Investment Name,Symbol,Shares,Share Price,Total Value
Vanguard Total Stock Market,VTI,50,260.00,13000.00
Vanguard Federal Money Market,VMFXX,3200,1.00,3200.00
    `.trim();

    const snapshot = parseBrokerageCsv(vanguardCsv);
    expect(snapshot.brokerName).toBe('Vanguard');
    expect(snapshot.positions.find((p) => p.symbol === 'VTI')).toBeDefined();
    expect(snapshot.cashSweeps.find((c) => c.symbol === 'VMFXX')).toBeDefined();
    expect(snapshot.totalCash).toBe(3200.00);
    expect(snapshot.totalAccountValue).toBe(16200.00);
  });
});
