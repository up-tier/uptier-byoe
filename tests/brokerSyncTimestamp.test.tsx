import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrokerConnectView } from '../src/ui/views/BrokerConnectView.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { formatDateTime } from '../src/ui/components/format.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const syncedAt = '2026-12-03T20:22:00.000Z';

// Same shape as the Alpaca fixtures in tests/brokerSelector.test.tsx, plus a
// last sync time.
const alpaca: BrokerConnectionConfig = {
  id: 'alpaca-mcp',
  name: 'Alpaca',
  type: 'mcp',
  transport: 'stdio',
  command: 'uvx',
  args: ['alpacahq-mcp-server'],
  requiresAuth: true,
  supportsFractional: true,
  tradingMode: 'paper',
  isActive: true,
  createdAt: '2026-11-25T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  notes: 'Paper trading',
  dryRun: true,
  tradingConfirmed: true,
  lastSyncAt: syncedAt,
  lastConnected: syncedAt,
  lastSnapshotAccountId: 'mcp-alpaca',
  lastSnapshotAccountName: 'Alpaca',
};

const snapshot: AccountSnapshot = {
  brokerName: 'Alpaca',
  accountId: 'mcp-alpaca',
  accountType: 'Taxable',
  positions: [
    { symbol: 'VTI', quantity: 10, lastPrice: 200, currentValue: 2000, costBasis: 190 },
    { symbol: 'QQQ', quantity: 5, lastPrice: 400, currentValue: 2000, costBasis: 380 },
  ],
  cashSweeps: [],
  totalAccountValue: 25000.5,
  totalInvestedEquity: 7200,
  totalCash: 1000,
  settledCash: 1000,
  unsettledCash: 0,
  lastUpdated: syncedAt,
};

// The card Connection tab is where the sync and snapshot times now live
// (the standalone Brokerage snapshot section is gone). A fixture set via
// setState is not visible to the card in a renderToStaticMarkup render: the
// card reads brokerAccounts and snapshots through zustand selectors, which
// render from the store initial state under SSR. So the time on the card is
// asserted against the view source (as in tests/mcpCardTabs.test.ts), with
// the data itself asserted against the store below.
// BrokerConnectView was split into src/ui/views/broker/*; the pinned
// strings now live across those files, so read them as one source.
const viewSource = [
  '../src/ui/views/broker/useMcpServerForm.ts',
  '../src/ui/views/BrokerConnectView.tsx',
  '../src/ui/views/broker/McpServerCard.tsx',
  '../src/ui/views/broker/McpServerForm.tsx',
  '../src/ui/views/broker/CsvImporter.tsx',
  '../src/ui/views/broker/AutoReconcileBanners.tsx',
  '../src/ui/views/broker/brokerConnectShared.ts',
]
  .map((path) => readFileSync(new URL(path, import.meta.url), 'utf-8'))
  .join('\n');

describe('Broker Connections sync timestamps', () => {
  it('shows the time, not just the date, for the last successful sync and snapshot', () => {
    useByoeStore.setState({
      brokerAccounts: [alpaca],
      activeBrokerId: 'alpaca-mcp',
      snapshots: { 'alpaca-mcp': snapshot },
    });
    expect(useByoeStore.getState().snapshots['alpaca-mcp']).toBeDefined();
    expect(useByoeStore.getState().getActiveBrokerSnapshot()).toBeDefined();
    const html = renderToStaticMarkup(<BrokerConnectView />).replace(/<!-- -->/g, ''); // strip React SSR separators between text and interpolated values
    const expected = formatDateTime(syncedAt);
    // The shared helper renders date + time in the viewer's timezone
    // (e.g. "Dec 3, 2026, 8:22 PM" in UTC, "Dec 3, 2026, 12:22 PM" in PT).
    // Assert the card uses it, so a time is always shown regardless of timezone.
    expect(expected).toMatch(/\d{1,2}:\d{2}\s?[AP]M/);
    // Snapshot panel: on the card Connection tab, with the time.
    expect(viewSource).toContain("{cardTab === 'connection' && cardSnapshot && (");
    expect(viewSource).toContain('Updated {formatDateTime(cardSnapshot.lastUpdated)}');
    // Sync row: on the card Connection tab, with the time.
    expect(viewSource).toContain("{cardTab === 'connection' && !isDataSourceConnection(server) && (");
    expect(viewSource).toContain('formatDateTime(server.lastSyncAt)');
    // The view still renders the sync row.
    expect(html).toContain('Last successful sync:');
  });
});
