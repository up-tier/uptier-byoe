import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { StdioMcpSession, formatSpawnError, scrubSecrets, validateStdioCommand, type StdioMcpExitInfo } from '../electron/stdioMcp.js';

const FIXTURE = join(process.cwd(), 'tests/fixtures/echo-mcp-server.mjs');
const LEAK_FIXTURE = join(process.cwd(), 'tests/fixtures/leak-stderr.mjs');

/** A tiny JSON-RPC client over a StdioMcpSession, for tests only. */
class TestRpcClient {
  private session: StdioMcpSession | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, (msg: Record<string, unknown>) => void>();
  private exitInfo: StdioMcpExitInfo | null = null;
  private readonly exitListeners: Array<(info: StdioMcpExitInfo) => void> = [];

  async start(): Promise<void> {
    const session = new StdioMcpSession(
      { command: 'node', args: [FIXTURE] },
      {
        onStdout: (chunk) => this.onStdout(chunk.toString('utf-8')),
        onExit: (info) => {
          this.exitInfo = info;
          for (const listener of this.exitListeners) listener(info);
        },
        onError: () => undefined,
      },
    );
    this.session = session;
    await session.start();
  }

  private onStdout(text: string): void {
    this.buffer += text;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const resolve = this.pending.get(msg.id as number);
        if (resolve) {
          this.pending.delete(msg.id as number);
          resolve(msg);
        }
      }
      newline = this.buffer.indexOf('\n');
    }
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.session) throw new Error('TestRpcClient is not started.');
    const id = this.nextId++;
    const session = this.session;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No response to ${method} within 5s`)), 5000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      session.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })}\n`);
    });
  }

  waitForExit(): Promise<StdioMcpExitInfo> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((resolve) => {
      this.exitListeners.push(resolve);
    });
  }

  kill(): void {
    this.session?.kill();
  }
}

describe('StdioMcpSession (real spawn, Electron main code)', () => {
  it('spawns a trivial stdio MCP server and talks JSON-RPC to it', async () => {
    const client = new TestRpcClient();
    await client.start();
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      });
      const initResult = init.result as { serverInfo: { name: string } };
      expect(initResult.serverInfo.name).toBe('echo-mcp-server');
      const tools = await client.request('tools/list');
      const toolList = (tools.result as { tools: Array<{ name: string }> }).tools;
      expect(toolList.map((tool) => tool.name)).toContain('ping');
      const call = await client.request('tools/call', { name: 'ping', arguments: {} });
      const content = (call.result as { content: Array<{ text: string }> }).content;
      expect(content[0].text).toBe('pong');
    } finally {
      client.kill();
      const exit = await client.waitForExit();
      expect(exit.signal).toBe('SIGTERM');
    }
  });

  it('rejects a disallowed command at construction without leaking the secret', () => {
    const secret = 'super-secret-value-123';
    let error: unknown;
    try {
      new StdioMcpSession(
        { command: 'definitely-not-a-real-command-xyz', env: { MY_SECRET: secret } },
        { onStdout: () => undefined, onExit: () => undefined, onError: () => undefined },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/not allowed/);
    expect(message).toContain('uvx');
    expect(message).not.toContain(secret);
  });

  it('formats a spawn failure so it names only the command', () => {
    const secret = 'super-secret-value-123';
    const error = formatSpawnError('node', { code: 'ENOENT' });
    expect(error.message).toContain('command not found');
    expect(error.message).toContain('node');
    expect(error.message).not.toContain(secret);
  });

  it('scrubs env values out of stderr when the process exits immediately', async () => {
    const secret = 'super-secret-value-123';
    let exitInfo: StdioMcpExitInfo | null = null;
    const session = new StdioMcpSession(
      {
        command: 'node',
        args: [LEAK_FIXTURE],
        env: { MY_SECRET: secret },
      },
      {
        onStdout: () => undefined,
        onExit: (info) => {
          exitInfo = info;
        },
        onError: () => undefined,
      },
    );
    await session.start();
    await new Promise<void>((resolve) => {
      const check = () => {
        if (exitInfo) resolve();
        else setTimeout(check, 25);
      };
      check();
    });
    expect(exitInfo).not.toBeNull();
    expect((exitInfo as StdioMcpExitInfo).code).toBe(3);
    expect((exitInfo as StdioMcpExitInfo).stderr).toContain('[redacted]');
    expect((exitInfo as StdioMcpExitInfo).stderr).not.toContain(secret);
  });

  it('scrubSecrets replaces every secret, in plain, base64 and URL-encoded forms', () => {
    expect(scrubSecrets('a super-secret-value-123 b', ['super-secret-value-123'])).toBe('a [redacted] b');
    // Short values are redacted only as whole tokens, so ordinary words are not mangled.
    expect(scrubSecrets('abc abc', ['abc'])).toBe('[redacted] [redacted]');
    expect(scrubSecrets('xabcy zabc', ['abc'])).toBe('xabcy zabc');
    expect(scrubSecrets('a x b', ['x'])).toBe('a [redacted] b');
    expect(scrubSecrets('axe', ['x'])).toBe('axe');
    // Base64 form of 'abc' is 'YWJj'.
    expect(scrubSecrets('leaked YWJj here', ['abc'])).toBe('leaked [redacted] here');
    // URL-encoded form of 'a b' is 'a%20b'.
    expect(scrubSecrets('leaked a%20b here', ['a b'])).toBe('leaked [redacted] here');
    expect(scrubSecrets('leaked a b here', ['a b'])).toBe('leaked [redacted] here');
    expect(scrubSecrets('nothing to hide', [''])).toBe('nothing to hide');
  });
});

describe('validateStdioCommand', () => {
  it('allows the standard launchers with plain arguments', () => {
    expect(() => validateStdioCommand('node', ['server.mjs'])).not.toThrow();
    expect(() => validateStdioCommand('uvx', ['my-mcp-server'])).not.toThrow();
    expect(() => validateStdioCommand('python3', ['/abs/path/server.py'])).not.toThrow();
    expect(() => validateStdioCommand('npx', ['-y', 'my-server'])).not.toThrow();
  });

  it('rejects binaries outside the allowlist, including absolute paths', () => {
    expect(() => validateStdioCommand('curl', [])).toThrow(/not allowed/);
    expect(() => validateStdioCommand('/bin/sh', [])).toThrow(/not allowed/);
    expect(() => validateStdioCommand(process.execPath, [])).toThrow(/not allowed/);
    expect(() => validateStdioCommand('rm', ['-rf'])).toThrow(/not allowed/);
  });

  it('rejects arguments with whitespace or shell metacharacters', () => {
    expect(() => validateStdioCommand('node', ['a b'])).toThrow(/not allowed/);
    expect(() => validateStdioCommand('node', ['a;b'])).toThrow(/not allowed/);
    expect(() => validateStdioCommand('node', ['$(whoami)'])).toThrow(/not allowed/);
    expect(() => validateStdioCommand('node', [''])).toThrow(/not allowed/);
  });

  it('rejects args that are not an array of strings', () => {
    expect(() => validateStdioCommand('node', 'not-an-array')).toThrow(/array/);
    expect(() => validateStdioCommand('node', [42])).toThrow(/not allowed/);
  });
});

