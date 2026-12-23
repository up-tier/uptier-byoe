import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTickerInsideRegistration } from '../src/core/broker/mcpRegistry.js';
import { DEMO_DISABLED_MESSAGE } from '../src/core/demo.js';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';

describe('demo mode store guards', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    useByoeStore.setState({
      brokerAccounts: [createTickerInsideRegistration()],
      activeBrokerId: 'tickerinside',
      snapshots: {},
      orders: [],
      mcpConnectionStatus: {},
      mcpConnectionErrors: {},
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses to connect to any broker', async () => {
    const connected = await useByoeStore.getState().connectMcpServer('tickerinside');
    expect(connected).toBe(false);
    expect(useByoeStore.getState().mcpConnectionStatus['tickerinside']).toBeUndefined();
  });

  it('refuses to add or update a broker server', async () => {
    const added = await useByoeStore.getState().addMcpServer({
      name: 'Test Broker',
      type: 'mcp',
      endpointUrl: 'https://example.com/mcp',
    });
    expect(added).toEqual({ ok: false, errors: [DEMO_DISABLED_MESSAGE] });
    const updated = await useByoeStore.getState().updateMcpServer('tickerinside', { name: 'Renamed' });
    expect(updated).toEqual({ ok: false, errors: [DEMO_DISABLED_MESSAGE] });
    expect(useByoeStore.getState().brokerAccounts).toHaveLength(1);
  });

  it('refuses to place or cancel orders', async () => {
    const placed = await useByoeStore.getState().executeMcpOrderBatch('tickerinside', []);
    expect(placed).toEqual({ ok: false, results: [], message: DEMO_DISABLED_MESSAGE });
    const cancelled = await useByoeStore.getState().cancelOrder('order-1');
    expect(cancelled).toEqual({ ok: false, message: DEMO_DISABLED_MESSAGE });
    expect(useByoeStore.getState().orders).toHaveLength(0);
  });

  it('refuses to sync open orders and to test a server', async () => {
    const synced = await useByoeStore.getState().syncOpenOrders('tickerinside');
    expect(synced).toBeNull();
    const tested = await useByoeStore.getState().testMcpServer('tickerinside');
    expect(tested).toBe(false);
  });

  it('refuses to import a CSV snapshot or restore a backup', async () => {
    const before = useByoeStore.getState().brokerAccounts;
    useByoeStore.getState().importCsvSnapshot('symbol,quantity\nVTI,10');
    expect(useByoeStore.getState().brokerAccounts).toEqual(before);
    await expect(useByoeStore.getState().restoreBackupJson('{}')).rejects.toThrow(DEMO_DISABLED_MESSAGE);
  });

  it('does not remove a server, fetch live prices or start order polling', async () => {
    await useByoeStore.getState().removeMcpServer('tickerinside');
    expect(useByoeStore.getState().brokerAccounts).toHaveLength(1);
    await useByoeStore.getState().refreshTargetQuotes();
    expect(useByoeStore.getState().targetQuotesLoading).toBe(false);
    useByoeStore.getState().startOrderPolling();
    expect(useByoeStore.getState().orderPolling.active).toBe(false);
  });
});
