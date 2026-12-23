import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataExports } from '../src/ui/views/settings/DataExports.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('Settings submenu: Data & exports', () => {
  it('nests a Data & exports entry under Settings in the sidebar, like Broker Connections', () => {
    const sidebar = read('src/ui/components/layout/Sidebar.tsx');
    expect(sidebar).toContain("setActiveTab('data-exports')");
    expect(sidebar).toContain('Data &amp; exports');
    // The Settings group stays open for the new tab, as it does for brokers.
    expect(sidebar).toContain("activeTab === 'data-exports'");
  });

  it('adds data-exports as a navigation tab and renders DataExports for it', () => {
    expect(read('src/ui/store/types.ts')).toContain("'data-exports'");
    const app = read('src/ui/App.tsx');
    expect(app).toContain("visitedTabs.has('data-exports')");
    expect(app).toContain('<DataExports />');
  });

  it('moves backup & restore and audit-log exports out of the Orders page', () => {
    const orders = read('src/ui/views/OrdersView.tsx');
    expect(orders).not.toContain('Backup &amp; restore');
    expect(orders).not.toContain('Export audit logs (CSV)');
    expect(orders).not.toContain('restoreBackupJson');
    expect(orders).toContain('Orders');
  });

  it('renders both sections in the DataExports view', () => {
    const html = renderToStaticMarkup(<DataExports />);
    expect(html).toContain('Backup &amp; restore');
    expect(html).toContain('Export audit logs (CSV)');
    expect(html).toContain('Export backup (.json)');
    expect(html).toContain('Restore from backup…');
    expect(html).toContain('Export orders &amp; fills (.csv)');
    expect(html).toContain('Export rebalance plans (.csv)');
  });
});
