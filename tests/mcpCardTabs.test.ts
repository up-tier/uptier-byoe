import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regression tests for the MCP server card Connection/Info tabs: each card
// on the Broker Connections screen splits into a Connection tab (actions
// plus that server's per-broker account snapshot) and an Info tab (help
// text only). The Connection tab is the default. Data-source servers such
// as TickerInside have no account snapshot, so no snapshot section is
// rendered for them at all.
// BrokerConnectView was split into src/ui/views/broker/*; the pinned
// strings now live across those files, so read them as one source.
const source = [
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

describe('MCP server card Connection and Info tabs', () => {
  it('gives each MCP server card Connection and Info tabs, defaulting to Connection', () => {
    expect(source).toContain(
      "const [mcpCardTab, setMcpCardTab] = useState<Record<string, 'connection' | 'info'>>({});",
    );
    expect(source).toContain(
      "const mcpTabFor = (id: string) => mcpCardTab[id] ?? 'connection';",
    );
    expect(source).toContain('const cardTab = mcpTabFor(server.id);');
    expect(source).toContain('role="tablist"');
    expect(source).toContain('aria-label={`${server.name} sections`}');
    expect(source).toContain("aria-selected={cardTab === 'connection'}");
    expect(source).toContain("aria-selected={cardTab === 'info'}");
    expect(source).toContain("[server.id]: 'connection'");
    expect(source).toContain("[server.id]: 'info'");
    expect(source).toMatch(/>\s*Connection\s*<\/button>/);
    expect(source).toMatch(/>\s*Info\s*<\/button>/);
  });

  it('renders the per-broker snapshot on the Connection tab only', () => {
    expect(source).toContain('const snapshots = useByoeStore((s) => s.snapshots);');
    expect(source).toContain('const cardSnapshot = snapshots[server.id];');
    expect(source).toContain("{cardTab === 'connection' && cardSnapshot && (");
    expect(source).not.toContain('{cardSnapshot && (');
    expect(source).toContain('>Snapshot</h4>');
    expect(source).toContain('cardSnapshot.totalAccountValue');
    expect(source).toContain('cardSnapshot.totalInvestedEquity');
    expect(source).toContain('cardSnapshot.totalCash');
    expect(source).toContain('cardSnapshot.positions.map');
    expect(source).toContain('cardSnapshot.lastUpdated');
    expect(source).toContain('cardSnapshot.settledCash');
    expect(source).toContain('cardSnapshot.unsettledCash');
  });

  it('shows only help content on the Info tab, with no buttons and no snapshot', () => {
    expect(source).toContain(
      `{cardTab === 'info' && (<><span className="font-semibold text-text-primary">Dry-run mode:</span>`,
    );
    expect(source).toContain("{cardTab === 'info' && isDataSourceConnection(server) && (");
    expect(source).toContain("{cardTab === 'info' && (<div>");
    expect(source).toContain(
      "{cardTab === 'info' && !isDryRunEnabled(server) && !server.tradingConfirmed && (",
    );
    expect(source).toContain(
      "{cardTab === 'info' && !isDryRunEnabled(server) && server.tradingConfirmed && (",
    );
    expect(source).toContain(
      `{cardTab === 'connection' && (<div className="mt-3 flex flex-wrap gap-2">`,
    );
  });

    it('shows the server description and other help text on the Info tab only', () => {
    // The card header (everything before the tablist) is shown on both
    // tabs, so it must not contain any descriptive/help content: the
    // endpoint/command description, the server notes (e.g. Robinhood's
    // "Official Robinhood Trading MCP (Agentic Trading)..."), the
    // auth/transport notes, the OAuth sign-in note, the Strategies line
    // and the fractional/whole-shares capability text all live on Info.
    const header = source.slice(0, source.indexOf('role="tablist"'));
    expect(header).not.toContain('describeMcpServer(server)');
    expect(header).not.toContain('{server.notes}');
    expect(header).not.toContain('Requires API keys');
    expect(header).not.toContain('Requires OAuth sign-in');
    expect(header).not.toContain('Fractional shares');
    expect(header).not.toContain('Whole shares only');
    expect(header).not.toContain("Connecting opens {server.name}&apos;s sign-in page");
    expect(header).not.toContain('Strategies on this broker:');
    // The operational bits of the old meta line stay in the header.
    expect(header).toContain('Account filter:');
    expect(header).toContain('Last connected');
    // Every descriptive render site sits inside the Info-guarded block.
    const infoBlock = source.slice(source.indexOf("{cardTab === 'info' && (<>"));
    expect(infoBlock).toContain('{describeMcpServer(server)}');
    expect(infoBlock).toContain('{server.notes}');
    expect(infoBlock).toContain('Requires API keys');
    expect(infoBlock).toContain('Requires OAuth sign-in');
    expect(infoBlock).toContain('Fractional shares');
    expect(infoBlock).toContain('Whole shares only');
    expect(infoBlock).toContain("Connecting opens {server.name}&apos;s sign-in page");
    expect(infoBlock).toContain('Strategies on this broker:');
    // The Robinhood notes text itself lives in the registry and flows
    // through the Info-only {server.notes} render above.
    const registry = readFileSync(
      new URL('../src/core/broker/mcpRegistry.ts', import.meta.url),
      'utf-8',
    );
    expect(registry).toContain('Official Robinhood Trading MCP (Agentic Trading)');
  });

  it('keeps broker-only Connection rows out of a data-source MCP', () => {
    expect(source).toContain(
      `{(cardTab === 'info' || !isDataSourceConnection(server)) && (<div className="mt-3`,
    );
    expect(source).toContain('{!isDataSourceConnection(server) && (');
    expect(source).toContain("{cardTab === 'connection' && !isDataSourceConnection(server) && (<>");
    expect(source).toContain(
      "{cardTab === 'connection' && !isDataSourceConnection(server) && server.type === 'mcp' && (",
    );
  });
});

describe('MCP server card Reconnect on launch opt-out', () => {
  it('offers a per-server Reconnect on launch checkbox on the Connection tab', () => {
    const connectionActions = source.indexOf(
      "{cardTab === 'connection' && (<div className=\"mt-3 flex flex-wrap gap-2\">",
    );
    expect(connectionActions).toBeGreaterThan(-1);
    expect(source.indexOf('Reconnect on launch', connectionActions)).toBeGreaterThan(connectionActions);
    expect(source).toContain('checked={shouldAutoReconnect(server)}');
    expect(source).toContain('setMcpServerReconnectOnLaunch(server.id, e.target.checked)');
    expect(source).toContain('It never opens a browser sign-in.');
  });
});

describe('MCP card Connection tab layout and data-source content', () => {
  it('renders the Connection actions below the tab panels at full card width', () => {
    expect(source).not.toContain('flex flex-wrap gap-2 shrink-0');
    const actions =
      "{cardTab === 'connection' && (<div className=\"mt-3 flex flex-wrap gap-2\">";
    expect(source).toContain(actions);
    // The actions sit below the tab panels (after the per-card snapshot
    // panel), so the Connection tab content spans the same full card width
    // as the Info tab instead of being squeezed beside a shrink-0 column.
    expect(source.indexOf(actions)).toBeGreaterThan(
      source.indexOf("{cardTab === 'connection' && cardSnapshot && ("),
    );
  });

  it('renders useful Connection content for a data-source MCP with no snapshot, dry-run or order tools', () => {
    const panel =
      "{cardTab === 'connection' && isDataSourceConnection(server) && (";
    expect(source).toContain(panel);
    const panelIndex = source.indexOf(panel);
    const panelEnd = source.indexOf(')}', panelIndex);
    const panelSlice = source.slice(panelIndex, panelEnd);
    expect(source.indexOf('Endpoint: ', panelIndex)).toBeGreaterThan(panelIndex);
    expect(source.indexOf('describeMcpServer(server)', panelIndex)).toBeGreaterThan(panelIndex);
    expect(source.indexOf('Holdings data only: No account, no orders, no dry-run.', panelIndex)).toBeGreaterThan(panelIndex);
    expect(source.indexOf('Connection: ', panelIndex)).toBeGreaterThan(panelIndex);
    expect(source.indexOf('statusLabel(status)', panelIndex)).toBeGreaterThan(panelIndex);
    expect(panelSlice).not.toContain('cardSnapshot');
    expect(panelSlice).not.toContain('isDryRunEnabled');
    expect(panelSlice).not.toContain('discoveredOrderTools');
  });

  it('has no standalone Brokerage snapshot section; snapshots live on the cards', () => {
    expect(source).not.toContain('Brokerage snapshot</h2>');
    expect(source).not.toContain(
      'No snapshot data available. Connect an MCP server or import a brokerage CSV below.',
    );
    expect(source).not.toContain('getActiveBrokerSnapshot');
    expect(source).not.toContain('activeSnapshot');
    expect(source).toContain("{cardTab === 'connection' && cardSnapshot && (");
    expect(source).toContain('CSV Fallback Importer');
  });
});
