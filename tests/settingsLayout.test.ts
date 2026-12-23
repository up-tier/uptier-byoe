import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const settingsSource = readFileSync(join(root, 'src/ui/views/SettingsView.tsx'), 'utf8');
const sidebarSource = readFileSync(join(root, 'src/ui/components/layout/Sidebar.tsx'), 'utf8');
const appSource = readFileSync(join(root, 'src/ui/App.tsx'), 'utf8');
const driftMonitorSource = readFileSync(join(root, 'src/ui/components/DriftMonitor.tsx'), 'utf8');
const rebalanceSource = readFileSync(join(root, 'src/ui/views/RebalanceView.tsx'), 'utf8');

describe('Settings reorganisation', () => {
  it('removes the vault architecture and roadmap sections from the Settings page', () => {
    expect(settingsSource).not.toContain('Local-First Vault Architecture');
    expect(settingsSource).not.toContain('Product Roadmap & Release Milestones');
    expect(settingsSource).not.toContain('Local-First Security Vault');
  });

  it('keeps the drift scan card, tray checkbox and Terms of Use on the Settings page', () => {
    expect(settingsSource).toContain('Background Drift Scan Scheduler');
    expect(settingsSource).toContain('Persist in OS System Tray when main window is closed');
    expect(settingsSource).toContain('When this is off, closing the window quits the app.');
    expect(settingsSource).toContain('Terms of Use');
  });

  it('renames the sidebar entry to Settings and nests Broker Connections under it', () => {
    expect(sidebarSource).toContain("{ id: 'settings', label: 'Settings', icon: Settings }");
    expect(sidebarSource).not.toContain('Settings & Vault');
    expect(sidebarSource).not.toContain("{ id: 'brokers', label: 'Broker Connections', icon: Link2 }");
    expect(sidebarSource).toContain('Broker Connections');
    expect(sidebarSource).toContain("setActiveTab('brokers')");
  });

  it('still mounts the Broker Connections page for the brokers tab', () => {
    expect(appSource).toContain("visitedTabs.has('brokers')");
    expect(appSource).toContain('BrokerConnectView');
  });
});

describe('Global drift threshold placement', () => {
  it('exposes the global threshold only on the Settings page', () => {
    expect(settingsSource).toContain('Global drift threshold (pp)');
    expect(settingsSource).toContain('setDefaultDriftThreshold');
    expect(driftMonitorSource).not.toContain('Global drift threshold (pp)');
    expect(rebalanceSource).not.toContain('Global drift threshold (pp)');
  });
});
