/**
 * MCP `Transport` over a stdio server spawned by Electron main.
 *
 * The MCP SDK's own `StdioClientTransport` calls `require('child_process')`
 * at load time, which does not exist in the renderer, so it cannot be
 * used here at all. This transport is the replacement: it asks Electron
 * main to spawn the process (see `electron/stdioMcp.ts`) and streams
 * newline-delimited JSON-RPC messages to its stdin / from its stdout
 * through the `window.byoeApi` IPC bridge (`src/core/broker/stdioBridge.ts`).
 *
 * Outside the desktop app there is no bridge, so `start()` throws a clear
 * error saying stdio servers need the desktop app; the adapter turns that
 * into a failed connect, exactly as it does for any other transport error.
 *
 * Environment values are held only in memory for the spawn call and are
 * never logged: stdout is JSON-RPC, and stderr is only surfaced through
 * the exit event, already scrubbed of env values by main.
 */
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import {
  getStdioBridge,
  STDIO_DESKTOP_ONLY_MESSAGE,
  type StdioBridge,
  type StdioServerOptions,
} from './stdioBridge.js';

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64(data: string): string {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export class ElectronStdioTransport implements Transport {
  private readonly options: StdioServerOptions;
  private readonly bridge: StdioBridge | null;
  private stdioSessionId: string | null = null;
  private started = false;
  private closed = false;
  private buffer = '';
  private queuedMessages: JSONRPCMessage[] = [];
  private unsubscribeOutput: (() => void) | null = null;
  private unsubscribeExit: (() => void) | null = null;
  private onmessageHandler: ((message: JSONRPCMessage) => void) | undefined;

  onclose?: () => void;
  onerror?: (error: Error) => void;

  constructor(options: StdioServerOptions & { bridge?: StdioBridge | null }) {
    this.options = {
      command: options.command,
      args: options.args ?? [],
      env: options.env ?? {},
    };
    this.bridge = options.bridge !== undefined ? options.bridge : getStdioBridge();
  }

  /**
   * The SDK sets `onmessage` after constructing the transport (in
   * `Client.connect`, before `start()`), but a message can already arrive
   * while it is being set: queue messages until a handler exists, then
   * deliver them in order.
   */
  get onmessage(): ((message: JSONRPCMessage) => void) | undefined {
    return this.onmessageHandler;
  }

  set onmessage(handler: ((message: JSONRPCMessage) => void) | undefined) {
    this.onmessageHandler = handler;
    if (handler) {
      const queued = this.queuedMessages;
      this.queuedMessages = [];
      for (const message of queued) handler(message);
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    if (!this.bridge) {
      throw new Error(STDIO_DESKTOP_ONLY_MESSAGE);
    }
    const bridge = this.bridge;
    this.unsubscribeOutput = bridge.onStdioOutput((event) => {
      if (event.sessionId === this.stdioSessionId) this.handleOutput(event.data);
    });
    this.unsubscribeExit = bridge.onStdioExit((event) => {
      if (event.sessionId === this.stdioSessionId) this.handleExit(event);
    });
    try {
      const { sessionId } = await bridge.startStdioServer(this.options);
      this.stdioSessionId = sessionId;
      this.started = true;
    } catch (error) {
      this.unsubscribe();
      throw error;
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.started || !this.stdioSessionId || !this.bridge) {
      throw new Error('Stdio MCP transport is not started.');
    }
    await this.bridge.writeStdioServer(this.stdioSessionId, encodeBase64(`${JSON.stringify(message)}\n`));
  }

  async close(): Promise<void> {
    if (!this.started && !this.stdioSessionId) return;
    const stdioSessionId = this.stdioSessionId;
    const bridge = this.bridge;
    this.started = false;
    this.stdioSessionId = null;
    this.unsubscribe();
    if (stdioSessionId && bridge) {
      try {
        await bridge.stopStdioServer(stdioSessionId);
      } catch {
        // The process may already be gone; closing is best-effort.
      }
    }
    this.finishClose();
  }

  private handleOutput(data: string): void {
    this.buffer += decodeBase64(data);
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) this.deliverLine(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private deliverLine(line: string): void {
    let message: JSONRPCMessage;
    try {
      message = JSON.parse(line) as JSONRPCMessage;
    } catch {
      this.onerror?.(new Error('Stdio MCP server sent a line that is not JSON.'));
      return;
    }
    if (this.onmessageHandler) {
      this.onmessageHandler(message);
    } else {
      this.queuedMessages.push(message);
    }
  }

  private handleExit(event: { code: number | null; signal: string | null; stderr?: string; error?: string }): void {
    if (this.closed) return;
    const wasStarted = this.started;
    this.started = false;
    this.stdioSessionId = null;
    this.unsubscribe();
    if (wasStarted && (event.error || event.code !== 0)) {
      const detail = event.error ?? `exited with code ${event.code ?? 'unknown'}`;
      const stderr = event.stderr ? `: ${event.stderr}` : '';
      this.onerror?.(
        new Error(`Stdio MCP server "${this.options.command}" ${detail}${stderr}`),
      );
    }
    this.finishClose();
  }

  private unsubscribe(): void {
    this.unsubscribeOutput?.();
    this.unsubscribeExit?.();
    this.unsubscribeOutput = null;
    this.unsubscribeExit = null;
  }

  private finishClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}
