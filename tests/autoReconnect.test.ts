import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/core/broker/mcpAdapterInstances.js', () => ({
  getMcpAdapter: vi.fn(),
  invalidateMcpAdapter: vi.fn(),
}));

import { getMcpAdapter, invalidateMcpAdapter } from '../src/core/broker/mcpAdapterInstances.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import {
  AUTO_RECONNECT_TIMEOUT_MS,
  shouldAutoReconnect,
  withTimeout,
} from '../src/core/broker/autoReconnect.js';
import { buildAppStateData } from '../src/ui/store/storePersistence.js';

function makeServer(id: string, overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  return {
    id,
    name: id,
    type: 'mcp',
    endpointUrl: 'https://agent.example.com/mcp',
    supportsFractional: true,
    dryRun: true,
    firstConnectReconcile: { status: 'skipped', at: '2026-11-24T00:00:00.000Z' },
    ...overrides,
  };
}

type FakeAdapter = {
  connect: ReturnType<typeof vi.fn>;
  getLastError: () => string | null;
  getDiscoveredOrderTools: () => string[];
};

function fakeAdapter(options: {
  connect?: (opts?: { allowInteractiveAuth?: boolean }) => Promise<boolean>;
  lastError?: string | null;
} = {}): FakeAdapter {
  return {
    connect: vi.fn(async (opts?: { allowInteractiveAuth?: boolean }) => {
      if (options.connect) return options.connect(opts);
      return true;
    }),
    getLastError: () => options.lastError ?? null,
    getDiscoveredOrderTools: () => [],
  };
}

function installAdapters(adapters: Record<string, FakeAdapter>) {
  vi.mocked(getMcpAdapter).mockImplementation(
    ((server: BrokerConnectionConfig) => adapters[server.id]) as never,
  );
  vi.mocked(invalidateMcpAdapter).mockImplementation((async () => {}) as never);
}

function seedServers(servers: BrokerConnectionConfig[], extra: Record<string, unknown> = {}) {
  useByoeStore.setState({
    brokerAccounts: servers,
    mcpConnectionStatus: {},
    mcpConnectionErrors: {},
    autoReconcileReport: null,
    activeBrokerId: servers[0]?.id ?? '',
    snapshots: {},
    orders: [],
    ...extra,
  });
}

describe('shouldAutoReconnect', () => {
  it('opts out when explicitly false, even for a server that connected before', () => {
    expect(
      shouldAutoReconnect(
        makeServer('server-1', { lastConnected: '2026-12-02T00:00:00.000Z', reconnectOnLaunch: false }),
      ),
    ).toBe(false);
  });

  it('opts in when explicitly true, even before the first connect', () => {
    expect(shouldAutoReconnect(makeServer('server-1', { reconnectOnLaunch: true }))).toBe(true);
  });

  it('defaults to on for a server that has connected before', () => {
    expect(
      shouldAutoReconnect(makeServer('server-1', { lastConnected: '2026-12-02T00:00:00.000Z' })),
    ).toBe(true);
  });

  it('defaults to off for a server that never connected', () => {
    expect(shouldAutoReconnect(makeServer('server-1'))).toBe(false);
  });
});

describe('withTimeout', () => {
  it('resolves with the value when the promise beats the timeout', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 100, 'too slow')).resolves.toBe('ok');
  });

  it('rejects with the message when the promise outlasts the timeout', async () => {
    await expect(withTimeout(new Promise(() => {}), 10, 'too slow')).rejects.toThrow('too slow');
  });

  it('gives auto-reconnect a 30 second per-server budget', () => {
    expect(AUTO_RECONNECT_TIMEOUT_MS).toBe(30_000);
  });
});

describe('autoReconnectPreviouslyConnectedServers', () => {
  beforeEach(() => {
    vi.mocked(getMcpAdapter).mockReset();
    vi.mocked(invalidateMcpAdapter).mockReset();
  });

  it('reconnects servers that were connected when the app last ran, without interactive OAuth', async () => {
    const first = fakeAdapter();
    const second = fakeAdapter();
    installAdapters({ 'server-1': first, 'server-2': second });
    seedServers([
      makeServer('server-1', { lastConnected: '2026-12-02T10:00:00.000Z' }),
      makeServer('server-2', { lastConnected: '2026-12-02T11:00:00.000Z' }),
    ]);
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    expect(first.connect).toHaveBeenCalledTimes(1);
    expect(first.connect).toHaveBeenCalledWith({ allowInteractiveAuth: false });
    expect(second.connect).toHaveBeenCalledTimes(1);
    expect(second.connect).toHaveBeenCalledWith({ allowInteractiveAuth: false });
    const state = useByoeStore.getState();
    expect(state.mcpConnectionStatus['server-1']).toBe('connected');
    expect(state.mcpConnectionStatus['server-2']).toBe('connected');
    expect(state.brokerAccounts.find((b) => b.id === 'server-1')?.reconnectOnLaunch).toBe(true);
    expect(state.brokerAccounts.find((b) => b.id === 'server-2')?.reconnectOnLaunch).toBe(true);
  });

  it('does not reconnect a server that was deliberately disconnected', async () => {
    const adapter = fakeAdapter();
    installAdapters({ 'server-1': adapter });
    seedServers([makeServer('server-1', { lastConnected: '2026-12-02T10:00:00.000Z' })]);
    await useByoeStore.getState().disconnectMcpServer('server-1');
    expect(useByoeStore.getState().brokerAccounts[0]?.reconnectOnLaunch).toBe(false);
    expect(useByoeStore.getState().mcpConnectionStatus['server-1']).toBe('disconnected');
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    expect(adapter.connect).not.toHaveBeenCalled();
    expect(useByoeStore.getState().mcpConnectionStatus['server-1']).toBe('disconnected');
  });

  it('does not reconnect a server that never connected', async () => {
    const adapter = fakeAdapter();
    installAdapters({ 'server-1': adapter });
    seedServers([makeServer('server-1')]);
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it('does not attempt a non-MCP server, even one with a lastConnected stamp', async () => {
    const adapter = fakeAdapter();
    installAdapters({ 'csv-1': adapter });
    seedServers([
      makeServer('csv-1', { type: 'csv-fallback', lastConnected: '2026-12-02T10:00:00.000Z' }),
    ]);
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    expect(adapter.connect).not.toHaveBeenCalled();
    expect(useByoeStore.getState().mcpConnectionStatus['csv-1']).toBeUndefined();
  });

  it('leaves a failed server in Error and still reconnects the others', async () => {
    const failing = fakeAdapter({ connect: async () => false, lastError: 'boom' });
    const working = fakeAdapter();
    installAdapters({ 'server-1': failing, 'server-2': working });
    seedServers([
      makeServer('server-1', { lastConnected: '2026-12-02T10:00:00.000Z' }),
      makeServer('server-2', { lastConnected: '2026-12-02T11:00:00.000Z' }),
    ]);
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    const state = useByoeStore.getState();
    expect(state.mcpConnectionStatus['server-1']).toBe('error');
    expect(state.mcpConnectionErrors['server-1']).toBe('boom');
    expect(state.brokerAccounts.find((b) => b.id === 'server-1')?.lastSyncError).toBe('boom');
    expect(state.mcpConnectionStatus['server-2']).toBe('connected');
    expect(working.connect).toHaveBeenCalledTimes(1);
  });

  it('times out a hanging reconnect and still reconnects the others', async () => {
    const hanging = fakeAdapter({ connect: () => new Promise<boolean>(() => {}) });
    const working = fakeAdapter();
    installAdapters({ 'server-1': hanging, 'server-2': working });
    seedServers([
      makeServer('server-1', { lastConnected: '2026-12-02T10:00:00.000Z' }),
      makeServer('server-2', { lastConnected: '2026-12-02T11:00:00.000Z' }),
    ]);
    const started = Date.now();
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers({ timeoutMs: 50 });
    expect(Date.now() - started).toBeLessThan(5000);
    const state = useByoeStore.getState();
    expect(state.mcpConnectionStatus['server-1']).toBe('error');
    expect(state.mcpConnectionErrors['server-1']).toMatch(/timed out/);
    expect(state.mcpConnectionStatus['server-2']).toBe('connected');
  });

  it('skips servers that are already connected', async () => {
    const adapter = fakeAdapter();
    installAdapters({ 'server-1': adapter });
    seedServers([makeServer('server-1', { lastConnected: '2026-12-02T10:00:00.000Z' })], {
      mcpConnectionStatus: { 'server-1': 'connected' },
    });
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it('does not re-fire the first-connect reconcile for a grandfathered server', async () => {
    const adapter = fakeAdapter();
    installAdapters({ 'server-1': adapter });
    seedServers([makeServer('server-1', { lastConnected: '2026-12-02T10:00:00.000Z' })]);
    await useByoeStore.getState().autoReconnectPreviouslyConnectedServers();
    const state = useByoeStore.getState();
    expect(state.autoReconcileReport).toBeNull();
    expect(state.brokerAccounts[0]?.firstConnectReconcile?.status).toBe('skipped');
  });

  it('a manual connect enables reconnect by default but keeps an explicit opt-out', async () => {
    const adapter = fakeAdapter();
    installAdapters({ 'server-1': adapter });
    seedServers([makeServer('server-1')]);
    await useByoeStore.getState().connectMcpServer('server-1');
    expect(useByoeStore.getState().brokerAccounts[0]?.reconnectOnLaunch).toBe(true);
    useByoeStore.getState().setMcpServerReconnectOnLaunch('server-1', false);
    expect(useByoeStore.getState().brokerAccounts[0]?.reconnectOnLaunch).toBe(false);
    await useByoeStore.getState().connectMcpServer('server-1');
    expect(useByoeStore.getState().brokerAccounts[0]?.reconnectOnLaunch).toBe(false);
  });
});

describe('activeBrokerId persistence', () => {
  it('buildAppStateData carries the active broker so it survives a restart', () => {
    seedServers([makeServer('server-1'), makeServer('server-2')], { activeBrokerId: 'server-2' });
    const saved = buildAppStateData(useByoeStore.getState());
    expect(saved.activeBrokerId).toBe('server-2');
    expect(saved.brokerAccounts.map((b) => b.id)).toEqual(['server-1', 'server-2']);
  });

  it('buildAppStateData carries the per-server reconnect flag', () => {
    seedServers([
      makeServer('server-1', { reconnectOnLaunch: false }),
      makeServer('server-2', { reconnectOnLaunch: true }),
    ]);
    const saved = buildAppStateData(useByoeStore.getState());
    expect(saved.brokerAccounts.find((b) => b.id === 'server-1')?.reconnectOnLaunch).toBe(false);
    expect(saved.brokerAccounts.find((b) => b.id === 'server-2')?.reconnectOnLaunch).toBe(true);
  });
});
