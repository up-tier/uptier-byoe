import { describe, expect, it } from 'vitest';
import {
  ALPACA_HOSTED_PAPER_MCP_ENDPOINT,
  ALPACA_HOSTED_PAPER_MCP_SERVER_ID,
  MOOMOO_MCP_ENDPOINT,
  MOOMOO_MCP_SERVER_ID,
  ROBINHOOD_MCP_ENDPOINT,
  TICKERINSIDE_MCP_ENDPOINT,
  TICKERINSIDE_MCP_SERVER_ID,
  applyDryRunDefault,
  buildEnvVarPrefillText,
  createAlpacaHostedPaperRegistration,
  createMoomooRegistration,
  createRobinhoodRegistration,
  createTickerInsideRegistration,
  describeMcpServer,
  inferTransport,
  normalizeMcpServer,
  validateMcpServer,
} from '../src/core/broker/mcpRegistry.js';
import { canBeStrategyBroker, getTradingCapability, isDataSourceConnection, isDryRunEnabled } from '../src/core/types/broker.js';

describe('validateMcpServer', () => {
  it('requires a name and an endpoint for HTTP servers', () => {
    const errors = validateMcpServer({});
    expect(errors).toContain('Name is required.');
    expect(errors).toContain('Endpoint URL is required for an HTTP/SSE server.');
  });

  it('rejects non-https endpoints except loopback, and malformed URLs', () => {
    expect(validateMcpServer({ name: 'X', endpointUrl: 'ftp://example.com/mcp' })).toContain(
      'Endpoint URL must use https:// (http:// is allowed only for localhost).',
    );
    expect(validateMcpServer({ name: 'X', endpointUrl: 'http://example.com/mcp' })).toContain(
      'Endpoint URL must use https:// (http:// is allowed only for localhost).',
    );
    expect(validateMcpServer({ name: 'X', endpointUrl: 'not a url' })).toContain(
      'Endpoint URL is not a valid URL.',
    );
  });

  it('allows http only for loopback hosts', () => {
    expect(validateMcpServer({ name: 'Local', endpointUrl: 'http://localhost:3000/mcp' })).toEqual([]);
    expect(validateMcpServer({ name: 'Local', endpointUrl: 'http://127.0.0.1:3000/mcp' })).toEqual([]);
    expect(validateMcpServer({ name: 'Local', endpointUrl: 'http://[::1]:3000/mcp' })).toEqual([]);
    expect(validateMcpServer({ name: 'Remote', endpointUrl: 'https://example.com/mcp' })).toEqual([]);
  });

  it('accepts a valid Streamable HTTP registration', () => {
    expect(validateMcpServer({ name: 'X', endpointUrl: 'https://example.com/mcp' })).toEqual([]);
  });

  it('requires a command for stdio servers', () => {
    expect(validateMcpServer({ name: 'S', transport: 'stdio' })).toContain(
      'Command is required for a stdio server.',
    );
    expect(validateMcpServer({ name: 'S', transport: 'stdio', command: 'npx' })).toEqual([]);
  });
});

describe('normalizeMcpServer', () => {
  it('trims fields, infers streamable-http and generates an id', () => {
    const normalized = normalizeMcpServer({ name: '  Foo  ', endpointUrl: ' https://example.com/mcp ' });
    expect(normalized.name).toBe('Foo');
    expect(normalized.endpointUrl).toBe('https://example.com/mcp');
    expect(normalized.transport).toBe('streamable-http');
    expect(normalized.type).toBe('mcp');
    expect(normalized.id).toMatch(/^mcp-/);
    expect(normalized.isActive).toBe(true);
  });

  it('keeps stdio command and args and drops the endpoint', () => {
    const normalized = normalizeMcpServer({
      name: 'Local',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'my-server'],
      endpointUrl: 'https://example.com/mcp',
    });
    expect(normalized.command).toBe('npx');
    expect(normalized.args).toEqual(['-y', 'my-server']);
    expect(normalized.endpointUrl).toBeUndefined();
  });
});

describe('Robinhood seed', () => {
  it('is a plain, editable registration for the official server', () => {
    const seed = createRobinhoodRegistration();
    expect(seed.id).toBe('robinhood-mcp');
    expect(seed.name).toBe('Robinhood');
    expect(seed.transport).toBe('streamable-http');
    expect(seed.endpointUrl).toBe(ROBINHOOD_MCP_ENDPOINT);
    expect(seed.endpointUrl).toBe('https://agent.robinhood.com/mcp/trading');
    expect(seed.requiresAuth).toBe(true);
    expect(validateMcpServer(seed)).toEqual([]);
  });
});

describe('inferTransport and describeMcpServer', () => {
  it('infers stdio from a command and streamable-http otherwise', () => {
    expect(inferTransport({ command: 'npx' })).toBe('stdio');
    expect(inferTransport({ endpointUrl: 'https://example.com/mcp' })).toBe('streamable-http');
    expect(inferTransport({ transport: 'sse' })).toBe('sse');
  });

  it('summarizes an endpoint or a command', () => {
    expect(describeMcpServer(createRobinhoodRegistration())).toBe(ROBINHOOD_MCP_ENDPOINT);
    expect(
      describeMcpServer(normalizeMcpServer({ name: 'L', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'] })),
    ).toBe('npx -y pkg');
  });
});

describe('dry-run defaults and trading capability', () => {
  it('seeds Robinhood in dry-run mode with trading not confirmed', () => {
    const robinhood = createRobinhoodRegistration();
    expect(robinhood.dryRun).toBe(true);
    expect(robinhood.tradingConfirmed).toBe(false);
  });

  it('normalize defaults dryRun to true and preserves an explicit opt-out', () => {
    const fresh = normalizeMcpServer({
      id: 'x',
      name: 'X',
      type: 'mcp',
      transport: 'http',
      endpointUrl: 'https://example.com/mcp',
    });
    expect(fresh.dryRun).toBe(true);
    const live = normalizeMcpServer({
      id: 'x',
      name: 'X',
      type: 'mcp',
      transport: 'http',
      endpointUrl: 'https://example.com/mcp',
      dryRun: false,
      tradingConfirmed: true,
    });
    expect(live.dryRun).toBe(false);
    expect(live.tradingConfirmed).toBe(true);
  });

  it('applyDryRunDefault never leaves dryRun unset', () => {
    expect(applyDryRunDefault({ id: 'x' }).dryRun).toBe(true);
    expect(applyDryRunDefault({ id: 'x', dryRun: false }).dryRun).toBe(false);
  });

  it('getTradingCapability distinguishes trading from read-only servers', () => {
    const trading = getTradingCapability(['get_equity_positions', 'place_equity_order']);
    expect(trading.canTrade).toBe(true);
    expect(trading.isReadOnly).toBe(false);
    expect(trading.orderTools).toEqual(['place_equity_order']);
    const readOnly = getTradingCapability(['get_equity_positions']);
    expect(readOnly.canTrade).toBe(false);
    expect(readOnly.isReadOnly).toBe(true);
    expect(readOnly.orderTools).toEqual([]);
    expect(getTradingCapability(undefined).isReadOnly).toBe(true);
    expect(isDryRunEnabled(undefined)).toBe(true);
    expect(isDryRunEnabled({ dryRun: false })).toBe(false);
  });
});

describe('Alpaca (hosted, paper) seed', () => {
  it('is a plain, editable Streamable HTTP registration for the hosted Alpaca server', () => {
    const seed = createAlpacaHostedPaperRegistration();
    expect(seed.id).toBe(ALPACA_HOSTED_PAPER_MCP_SERVER_ID);
    expect(seed.id).toBe('alpaca-hosted-paper');
    expect(seed.name).toBe('Alpaca (hosted, paper)');
    expect(seed.type).toBe('mcp');
    expect(seed.transport).toBe('streamable-http');
    expect(seed.endpointUrl).toBe(ALPACA_HOSTED_PAPER_MCP_ENDPOINT);
    expect(seed.endpointUrl).toBe('https://paper-api.alpaca.markets/mcp');
    expect(seed.command).toBeUndefined();
    expect(seed.args).toBeUndefined();
    expect(seed.requiresAuth).toBe(true);
    expect(seed.supportsFractional).toBe(true);
    expect(validateMcpServer(seed)).toEqual([]);
  });

  it('is paper-first and paper-only: dry-run on, live endpoint not seeded', () => {
    const seed = createAlpacaHostedPaperRegistration();
    expect(seed.dryRun).toBe(true);
    expect(seed.tradingConfirmed).toBe(false);
    expect(seed.tradingMode).toBe('paper');
    expect(seed.notes).toContain('Paper only');
    expect(seed.notes).toContain('no API keys');
    expect(seed.notes).toContain('not seeded');
    expect(seed.notes).toContain('unverified');
  });

  it('keeps its paper mode and endpoint through normalizeMcpServer', () => {
    const normalized = normalizeMcpServer(createAlpacaHostedPaperRegistration());
    expect(normalized.tradingMode).toBe('paper');
    expect(normalized.transport).toBe('streamable-http');
    expect(normalized.endpointUrl).toBe('https://paper-api.alpaca.markets/mcp');
    expect(normalized.command).toBeUndefined();
    expect(normalized.dryRun).toBe(true);
  });
});

describe('Moomoo seed', () => {
  it('is a plain, editable Streamable HTTP registration for the official Moomoo server', () => {
    const seed = createMoomooRegistration();
    expect(seed.id).toBe(MOOMOO_MCP_SERVER_ID);
    expect(seed.id).toBe('moomoo');
    expect(seed.name).toBe('Moomoo');
    expect(seed.type).toBe('mcp');
    expect(seed.transport).toBe('streamable-http');
    expect(seed.endpointUrl).toBe(MOOMOO_MCP_ENDPOINT);
    expect(seed.endpointUrl).toBe('https://mcp.moomoo.com/mcp');
    expect(seed.command).toBeUndefined();
    expect(seed.args).toBeUndefined();
    expect(seed.requiresAuth).toBe(true);
    expect(seed.supportsFractional).toBe(false);
    expect(validateMcpServer(seed)).toEqual([]);
  });

  it('is paper-first: paper trading on, dry run on, live never the default', () => {
    const seed = createMoomooRegistration();
    expect(seed.dryRun).toBe(true);
    expect(seed.tradingConfirmed).toBe(false);
    expect(seed.tradingMode).toBe('paper');
    expect(seed.notes).toContain('Paper-first');
    expect(seed.notes).toContain('SIMULATE');
    expect(seed.notes).toContain('Live trading is opt-in only');
    expect(seed.notes).toContain('not verified live');
  });

  it('keeps its paper mode and endpoint through normalizeMcpServer', () => {
    const normalized = normalizeMcpServer(createMoomooRegistration());
    expect(normalized.tradingMode).toBe('paper');
    expect(normalized.transport).toBe('streamable-http');
    expect(normalized.endpointUrl).toBe('https://mcp.moomoo.com/mcp');
    expect(normalized.command).toBeUndefined();
    expect(normalized.dryRun).toBe(true);
  });
});

describe('createTickerInsideRegistration', () => {
  it('registers a non-trading, read-only Streamable HTTP data source with no auth', () => {
    const entry = createTickerInsideRegistration(new Date('2026-11-28T00:00:00.000Z'));
    expect(entry.id).toBe(TICKERINSIDE_MCP_SERVER_ID);
    expect(entry.id).toBe('tickerinside');
    expect(entry.name).toBe('TickerInside (holdings data, read-only)');
    expect(entry.type).toBe('mcp');
    expect(entry.transport).toBe('streamable-http');
    expect(entry.endpointUrl).toBe(TICKERINSIDE_MCP_ENDPOINT);
    expect(entry.endpointUrl).toBe('https://tickerinside.com/mcp');
    expect(entry.requiresAuth).toBe(false);
    expect(entry.purpose).toBe('data-source');
    expect(entry.command).toBeUndefined();
    expect(entry.args).toBeUndefined();
    expect(entry.createdAt).toBe('2026-11-28T00:00:00.000Z');
    expect(isDataSourceConnection(entry)).toBe(true);
    expect(canBeStrategyBroker(entry)).toBe(false);
  });

  it('leaves the brokers assignable as strategy brokers', () => {
    for (const entry of [createRobinhoodRegistration(), createAlpacaHostedPaperRegistration(), createMoomooRegistration()]) {
      expect(canBeStrategyBroker(entry)).toBe(true);
      expect(isDataSourceConnection(entry)).toBe(false);
    }
  });

  it('keeps purpose when a data-source entry is normalised (edited and saved)', () => {
    const entry = createTickerInsideRegistration();
    const normalised = normalizeMcpServer({ ...entry, notes: 'edited note' });
    expect(normalised.purpose).toBe('data-source');
    expect(normalised.id).toBe('tickerinside');
  });
});

describe('buildEnvVarPrefillText', () => {
  it('prefills the Alpaca env vars, with the paper default set to true', () => {
    expect(buildEnvVarPrefillText('Alpaca')).toBe(
      'ALPACA_API_KEY=\nALPACA_SECRET_KEY=\nALPACA_PAPER_TRADE=true',
    );
    expect(buildEnvVarPrefillText('alpaca')).toBe(buildEnvVarPrefillText('Alpaca'));
    expect(buildEnvVarPrefillText('  Alpaca  ')).toBe(buildEnvVarPrefillText('Alpaca'));
  });

  it('returns an empty string for servers with no known env vars', () => {
    for (const name of ['Robinhood', 'Moomoo', 'TickerInside (holdings data, read-only)', 'Alpaca (paper)', 'Alpaca (hosted, paper)', '']) {
      expect(buildEnvVarPrefillText(name)).toBe('');
    }
  });
});


describe('buildEnvVarPrefillText with stored values', () => {
  it('masks stored Alpaca keys and leaves unstored keys blank', () => {
    const text = buildEnvVarPrefillText('Alpaca', { ALPACA_API_KEY: 'stored-key', ALPACA_SECRET_KEY: 'stored-secret' });
    expect(text).toContain('ALPACA_API_KEY=********');
    expect(text).toContain('ALPACA_SECRET_KEY=********');
    expect(text).toContain('ALPACA_PAPER_TRADE=true');
    expect(text).not.toContain('stored-key');
    expect(text).not.toContain('stored-secret');
  });

  it('uses the same fixed mask regardless of stored length', () => {
    const shortText = buildEnvVarPrefillText('Alpaca', { ALPACA_API_KEY: 'x' });
    const longText = buildEnvVarPrefillText('Alpaca', { ALPACA_API_KEY: 'a-much-longer-stored-value' });
    expect(shortText).toContain('ALPACA_API_KEY=********');
    expect(longText).toContain('ALPACA_API_KEY=********');
    expect(shortText).toContain('ALPACA_SECRET_KEY=');
    expect(shortText).not.toContain('ALPACA_SECRET_KEY=********');
  });

  it('shows a stored paper-trade flag masked, like any other stored key', () => {
    const text = buildEnvVarPrefillText('Alpaca', { ALPACA_PAPER_TRADE: 'false' });
    expect(text).toContain('ALPACA_PAPER_TRADE=********');
    expect(text).not.toContain('false');
  });
});
