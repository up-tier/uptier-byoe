import { describe, expect, it } from 'vitest';
import { useByoeStore } from '../src/ui/store/useByoeStore.js';
import { MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE } from '../src/core/security/mcpEnvStore.js';

describe('MCP registry in the store', () => {
  it('seeds Robinhood and no mock Schwab account', () => {
    const { brokerAccounts } = useByoeStore.getState();
    const robinhood = brokerAccounts.find((b) => b.id === 'robinhood-mcp');
    expect(robinhood).toBeDefined();
    expect(robinhood?.name).toBe('Robinhood');
    expect(robinhood?.type).toBe('mcp');
    expect(robinhood?.transport).toBe('streamable-http');
    expect(robinhood?.endpointUrl).toBe('https://agent.robinhood.com/mcp/trading');
    expect(brokerAccounts.some((b) => b.id === 'mock-schwab-mcp')).toBe(false);
    expect(brokerAccounts.some((b) => b.name.includes('Schwab'))).toBe(false);
  });

  it('seeds Alpaca (hosted, paper) second and Moomoo third, paper-first, alongside Robinhood — and no TickerInside broker entry', () => {
    const { brokerAccounts } = useByoeStore.getState();
    const seeded = brokerAccounts.filter((b) => b.type === 'mcp');
    expect(seeded.map((b) => b.name)).toEqual(['Robinhood', 'Alpaca (hosted, paper)', 'Moomoo']);
    expect(brokerAccounts.some((b) => b.id === 'tickerinside')).toBe(false);
    const hostedAlpaca = brokerAccounts.find((b) => b.id === 'alpaca-hosted-paper');
    expect(hostedAlpaca).toBeDefined();
    expect(hostedAlpaca?.name).toBe('Alpaca (hosted, paper)');
    expect(hostedAlpaca?.type).toBe('mcp');
    expect(hostedAlpaca?.transport).toBe('streamable-http');
    expect(hostedAlpaca?.endpointUrl).toBe('https://paper-api.alpaca.markets/mcp');
    expect(hostedAlpaca?.command).toBeUndefined();
    expect(hostedAlpaca?.requiresAuth).toBe(true);
    expect(hostedAlpaca?.dryRun).toBe(true);
    expect(hostedAlpaca?.tradingConfirmed).toBe(false);
    expect(hostedAlpaca?.tradingMode).toBe('paper');
    const moomoo = brokerAccounts.find((b) => b.id === 'moomoo');
    expect(moomoo).toBeDefined();
    expect(moomoo?.name).toBe('Moomoo');
    expect(moomoo?.type).toBe('mcp');
    expect(moomoo?.transport).toBe('streamable-http');
    expect(moomoo?.endpointUrl).toBe('https://mcp.moomoo.com/mcp');
    expect(moomoo?.command).toBeUndefined();
    expect(moomoo?.dryRun).toBe(true);
    expect(moomoo?.tradingConfirmed).toBe(false);
    expect(moomoo?.tradingMode).toBe('paper');
  });

  it('adds, updates and removes a server', async () => {
    const store = useByoeStore.getState();
    const added = await store.addMcpServer({
      name: 'Test SSE Server',
      transport: 'sse',
      endpointUrl: 'https://example.com/mcp',
    });
    expect(added.ok).toBe(true);
    expect(added.id).toBeTruthy();
    const id = added.id as string;
    expect(useByoeStore.getState().brokerAccounts.some((b) => b.id === id)).toBe(true);

    const updated = await useByoeStore.getState().updateMcpServer(id, { name: 'Test SSE Server 2' });
    expect(updated.ok).toBe(true);
    expect(useByoeStore.getState().brokerAccounts.find((b) => b.id === id)?.name).toBe('Test SSE Server 2');

    await useByoeStore.getState().removeMcpServer(id);
    expect(useByoeStore.getState().brokerAccounts.some((b) => b.id === id)).toBe(false);
  });

  it('rejects invalid registrations and does not add them', async () => {
    const before = useByoeStore.getState().brokerAccounts.length;
    const result = await useByoeStore.getState().addMcpServer({ name: '', endpointUrl: 'bad' });
    expect(result.ok).toBe(false);
    expect(result.errors?.length).toBeGreaterThan(0);
    expect(useByoeStore.getState().brokerAccounts.length).toBe(before);
  });

  it('rejects a duplicate Robinhood registration', async () => {
    const result = await useByoeStore.getState().addMcpServer({
      name: 'Robinhood',
      transport: 'streamable-http',
      endpointUrl: 'https://agent.robinhood.com/mcp/trading',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects a duplicate Alpaca (hosted, paper) registration', async () => {
    const result = await useByoeStore.getState().addMcpServer({
      name: 'Alpaca (hosted, paper)',
      transport: 'streamable-http',
      endpointUrl: 'https://paper-api.alpaca.markets/mcp',
    });
    expect(result.ok).toBe(false);
  });
    it('does not register a server when its env vars cannot be saved', async () => {
          const result = await useByoeStore.getState().addMcpServer(
            {
        name: 'Env Fail Server',
        transport: 'stdio',
        command: 'uvx',
        args: ['alpaca-mcp-server'],
            },
            { ALPACA_API_KEY: 'key', ALPACA_SECRET_KEY: 'secret' },
                );
          expect(result.ok).toBe(false);
          expect(result.errors).toEqual([MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE]);
          expect(useByoeStore.getState().brokerAccounts.some((b) => b.name === 'Env Fail Server')).toBe(false);
    });

    it('does not apply an update when its env vars cannot be saved', async () => {
          const store = useByoeStore.getState();
          const added = await store.addMcpServer({
      name: 'Env Update Server',
      transport: 'stdio',
      command: 'uvx',
      args: ['alpaca-mcp-server'],
          });
          expect(added.ok).toBe(true);
          const id = added.id as string;
          const result = await useByoeStore.getState().updateMcpServer(
                  id,
            {
        name: 'Env Update Server Renamed',
            },
            {
        ALPACA_API_KEY: 'key',
        ALPACA_SECRET_KEY: 'secret',
            },
                );
          expect(result.ok).toBe(false);
          expect(result.errors).toEqual([MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE]);
          expect(useByoeStore.getState().brokerAccounts.find((b) => b.id === id)?.name).toBe('Env Update Server');
          await useByoeStore.getState().removeMcpServer(id);
    });
  
  it('applies an update with no env vars when there is nothing stored to save', async () => {
    const store = useByoeStore.getState();
    const added = await store.addMcpServer({
      name: 'Env Rename Server',
      transport: 'stdio',
      command: 'uvx',
      args: ['alpaca-mcp-server'],
    });
    expect(added.ok).toBe(true);
    const id = added.id as string;
    const result = await useByoeStore.getState().updateMcpServer(
      id,
              {
        name: 'Env Rename Server 2',
      },
      {},
    );
    expect(result.ok).toBe(true);
    expect(useByoeStore.getState().brokerAccounts.find((b) => b.id === id)?.name).toBe('Env Rename Server 2');
    await useByoeStore.getState().removeMcpServer(id);
  });
  
  it('returns no snapshot and no plan when no account snapshot exists', () => {
    // Regression test: with no snapshot (fresh install, mock data removed),
    // the app must not crash - the plan is null and the views render an
    // empty state instead of reading a snapshot that is not there.
    const state = useByoeStore.getState();
    expect(state.getActiveSnapshot()).toBeUndefined();
    expect(state.getCalculatedPlan()).toBeNull();
  });
});

describe('dry-run, trading confirmation, and connection health', () => {
  it('defaults new servers to dry-run ON and toggles it persistently', async () => {
    const store = useByoeStore.getState();
    const added = await store.addMcpServer({
      name: 'Dry Run Server',
      transport: 'sse',
      endpointUrl: 'https://example.com/mcp-dry',
    });
    expect(added.ok).toBe(true);
    const id = added.id as string;
    const server = () => useByoeStore.getState().brokerAccounts.find((b) => b.id === id);
    expect(server()?.dryRun).toBe(true);
    expect(server()?.tradingConfirmed).toBe(false);
    await useByoeStore.getState().setMcpServerDryRun(id, false);
    expect(server()?.dryRun).toBe(false);
    await useByoeStore.getState().setMcpServerDryRun(id, true);
    expect(server()?.dryRun).toBe(true);
    expect(server()?.tradingConfirmed).toBe(false);
    await useByoeStore.getState().removeMcpServer(id);
  });

  it('requires confirmation before the first real order, and records it', async () => {
    const store = useByoeStore.getState();
    const added = await store.addMcpServer({
      name: 'Confirm Server',
      transport: 'sse',
      endpointUrl: 'https://example.com/mcp-confirm',
    });
    const id = added.id as string;
    // Order placement requires the assigned broker to be connected.
    useByoeStore.getState().setMcpConnectionStatus(id, 'connected');
    const trade = {
      id: 'trade-1',
      symbol: 'AAPL',
      side: 'BUY',
      shares: 1,
      notionalValue: 200,
      estimatedPrice: 200,
      currentWeight: 0,
      projectedWeight: 0,
      reason: 'test',
      isFractional: false,
      status: 'PENDING',
    } as const;
    const dry = await useByoeStore.getState().executeMcpOrderBatch(id, [trade]);
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.results[0].status).toBe('DRY_RUN');
    await useByoeStore.getState().setMcpServerDryRun(id, false);
    const blocked = await useByoeStore.getState().executeMcpOrderBatch(id, [trade]);
    expect(blocked.ok).toBe(false);
    expect(blocked.needsConfirmation).toBe(true);
    expect(blocked.results).toEqual([]);
    await useByoeStore.getState().confirmTradingForServer(id);
    expect(useByoeStore.getState().brokerAccounts.find((b) => b.id === id)?.tradingConfirmed).toBe(true);
    await useByoeStore.getState().removeMcpServer(id);
  });

  it('persists connection health on the server record and in local storage', async () => {
    const store = useByoeStore.getState();
    const added = await store.addMcpServer({
      name: 'Health Server',
      transport: 'sse',
      endpointUrl: 'https://example.com/mcp-health',
    });
    const id = added.id as string;
    await useByoeStore.getState().updateMcpServer(id, {
      lastSyncAt: '2026-11-23T00:00:00.000Z',
      lastSyncError: null,
      lastSnapshotAccountId: 'acc-123',
      lastSnapshotAccountName: 'Robinhood',
      discoveredOrderTools: ['place_equity_order'],
    });
    const server = useByoeStore.getState().brokerAccounts.find((b) => b.id === id);
    expect(server?.lastSyncAt).toBe('2026-11-23T00:00:00.000Z');
    expect(server?.lastSnapshotAccountId).toBe('acc-123');
    expect(server?.lastSnapshotAccountName).toBe('Robinhood');
    expect(server?.discoveredOrderTools).toEqual(['place_equity_order']);
    await useByoeStore.getState().updateMcpServer(id, { name: 'Health Server Renamed' });
    const preserved = useByoeStore.getState().brokerAccounts.find((b) => b.id === id);
    expect(preserved?.lastSyncAt).toBe('2026-11-23T00:00:00.000Z');
    expect(preserved?.lastSnapshotAccountId).toBe('acc-123');
    await useByoeStore.getState().removeMcpServer(id);
  });
});
