import { describe, expect, it } from 'vitest';
import { Buffer } from 'node:buffer';
import { ElectronStdioTransport } from '../src/core/broker/electronStdioTransport.js';
import {
  getStdioBridge,
  isStdioSupported,
  STDIO_DESKTOP_ONLY_MESSAGE,
  type StdioBridge,
  type StdioExitEvent,
  type StdioOutputEvent,
  type StdioServerOptions,
} from '../src/core/broker/stdioBridge.js';
import { UniversalMcpAdapter } from '../src/core/broker/mcpAdapter.js';
import type { BrokerConnectionConfig } from '../src/core/types/broker.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/**
 * A fake Electron main, in process: it pretends to spawn a stdio MCP
 * server and answers JSON-RPC the way tests/fixtures/echo-mcp-server.mjs
 * does, so the transport and the adapter can be tested without a real
 * Electron window or a real process.
 */
class MockStdioBridge implements StdioBridge {
  started: StdioServerOptions[] = [];
  stopped: string[] = [];
  private outputListeners: Array<(event: StdioOutputEvent) => void> = [];
  private exitListeners: Array<(event: StdioExitEvent) => void> = [];
  private sessions = new Set<string>();
  private nextSession = 1;

  async startStdioServer(options: StdioServerOptions): Promise<{ sessionId: string }> {
    this.started.push(options);
    const sessionId = `mock-session-${this.nextSession++}`;
    this.sessions.add(sessionId);
    return { sessionId };
  }

  async writeStdioServer(sessionId: string, data: string): Promise<void> {
    if (!this.sessions.has(sessionId)) throw new Error('Unknown stdio session.');
    const text = Buffer.from(data, 'base64').toString('utf-8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      this.respond(sessionId, JSON.parse(line) as Record<string, unknown>);
    }
  }

  async stopStdioServer(sessionId: string): Promise<void> {
    this.stopped.push(sessionId);
    this.sessions.delete(sessionId);
  }

  onStdioOutput(listener: (event: StdioOutputEvent) => void): () => void {
    this.outputListeners.push(listener);
    return () => {
      this.outputListeners = this.outputListeners.filter((entry) => entry !== listener);
    };
  }

  onStdioExit(listener: (event: StdioExitEvent) => void): () => void {
    this.exitListeners.push(listener);
    return () => {
      this.exitListeners = this.exitListeners.filter((entry) => entry !== listener);
    };
  }

  /** Deliver raw stdout text to the transport, split into two chunks. */
  emitOutputSplit(sessionId: string, text: string): void {
    const middle = Math.floor(text.length / 2);
    this.emitOutput(sessionId, text.slice(0, middle));
    this.emitOutput(sessionId, text.slice(middle));
  }

  emitOutput(sessionId: string, text: string): void {
    const data = Buffer.from(text, 'utf-8').toString('base64');
    for (const listener of this.outputListeners) listener({ sessionId, data });
  }

  emitExit(sessionId: string, event: Omit<StdioExitEvent, 'sessionId'>): void {
    for (const listener of this.exitListeners) listener({ sessionId, ...event });
  }

  private respond(sessionId: string, msg: Record<string, unknown>): void {
    if (msg.method === 'notifications/initialized') return;
    const params = (msg.params ?? {}) as Record<string, unknown>;
    if (msg.method === 'initialize') {
      this.send(sessionId, {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'echo-mcp-server', version: '1.0.0' },
        },
      });
      return;
    }
    if (msg.method === 'tools/list') {
      this.send(sessionId, {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [{ name: 'ping', description: 'Replies pong.', inputSchema: { type: 'object', properties: {} } }],
        },
      });
      return;
    }
    if (msg.method === 'tools/call') {
      if (params.name === 'ping') {
        this.send(sessionId, {
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: 'pong' }] },
        });
      } else {
        this.send(sessionId, {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32602, message: `Unknown tool: ${String(params.name)}` },
        });
      }
      return;
    }
    this.send(sessionId, {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${String(msg.method)}` },
    });
  }

  private send(sessionId: string, obj: Record<string, unknown>): void {
    this.emitOutput(sessionId, `${JSON.stringify(obj)}\n`);
  }
}

function stdioConfig(overrides: Partial<BrokerConnectionConfig> = {}): BrokerConnectionConfig {
  const now = new Date().toISOString();
  return {
    id: 'test-stdio',
    name: 'Echo',
    type: 'mcp',
    transport: 'stdio',
    command: 'node',
    args: ['echo-mcp-server.mjs'],
    requiresAuth: false,
    supportsFractional: false,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('ElectronStdioTransport (mocked Electron bridge)', () => {
  it('starts the server through the bridge and exchanges JSON-RPC messages', async () => {
    const bridge = new MockStdioBridge();
    const transport = new ElectronStdioTransport({
      command: 'node',
      args: ['echo-mcp-server.mjs'],
      env: { ECHO_API_KEY: 'test-key' },
      bridge,
    });
    const received: JSONRPCMessage[] = [];
    transport.onmessage = (message) => {
      received.push(message);
    };
    await transport.start();
    expect(bridge.started).toHaveLength(1);
    expect(bridge.started[0]).toEqual({
      command: 'node',
      args: ['echo-mcp-server.mjs'],
      env: { ECHO_API_KEY: 'test-key' },
    });
    await transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } } });
    expect(received).toHaveLength(1);
    expect((received[0] as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe('echo-mcp-server');
    await transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(received).toHaveLength(2);
    await transport.close();
    expect(bridge.stopped).toEqual(['mock-session-1']);
  });

  it('reassembles a message split across stdout chunks', async () => {
    const bridge = new MockStdioBridge();
    const transport = new ElectronStdioTransport({ command: 'node', bridge });
    await transport.start();
    const received: JSONRPCMessage[] = [];
    bridge.emitOutputSplit('mock-session-1', '{"jsonrpc":"2.0","id":9,"result":{"ok":true}}\n');
    transport.onmessage = (message) => {
      received.push(message);
    };
    expect(received).toHaveLength(1);
    expect((received[0] as { result: { ok: boolean } }).result.ok).toBe(true);
    await transport.close();
  });

  it('throws a clear desktop-only error when there is no bridge', async () => {
    expect(getStdioBridge()).toBeNull();
    expect(isStdioSupported()).toBe(false);
    const transport = new ElectronStdioTransport({ command: 'node', bridge: null });
    await expect(transport.start()).rejects.toThrow(STDIO_DESKTOP_ONLY_MESSAGE);
    await expect(transport.start()).rejects.toThrow('desktop app');
  });

  it('reports a server exit as an error and then closes', async () => {
    const bridge = new MockStdioBridge();
    const transport = new ElectronStdioTransport({ command: 'node', bridge });
    const errors: Error[] = [];
    let closed = false;
    transport.onerror = (error) => {
      errors.push(error);
    };
    transport.onclose = () => {
      closed = true;
    };
    await transport.start();
    bridge.emitExit('mock-session-1', { code: 1, signal: null, stderr: 'boom' });
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('node');
    expect(errors[0].message).toContain('boom');
    expect(closed).toBe(true);
  });

  it('close() stops the server session and calls onclose once', async () => {
    const bridge = new MockStdioBridge();
    const transport = new ElectronStdioTransport({ command: 'node', bridge });
    let closeCount = 0;
    transport.onclose = () => {
      closeCount += 1;
    };
    await transport.start();
    await transport.close();
    await transport.close();
    expect(bridge.stopped).toEqual(['mock-session-1']);
    expect(closeCount).toBe(1);
  });

  it('connects a stdio server through the adapter with a mocked bridge', async () => {
    const bridge = new MockStdioBridge();
    const holder = globalThis as unknown as { window?: { byoeApi?: StdioBridge } };
    const previousWindow = holder.window;
    holder.window = { byoeApi: bridge };
    try {
      expect(isStdioSupported()).toBe(true);
      const adapter = new UniversalMcpAdapter(stdioConfig(), {
        envLoader: async () => ({ ECHO_API_KEY: 'test-key' }),
      });
      expect(await adapter.connect()).toBe(true);
      expect(adapter.isConnected()).toBe(true);
      expect(adapter.getTools()).toContain('ping');
      expect(bridge.started[0].env).toEqual({ ECHO_API_KEY: 'test-key' });
      await adapter.disconnect();
      expect(adapter.isConnected()).toBe(false);
    } finally {
      if (previousWindow === undefined) delete holder.window;
      else holder.window = previousWindow;
    }
  });
});
