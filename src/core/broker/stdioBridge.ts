/**
 * The stdio bridge between the renderer and Electron main.
 *
 * Stdio MCP servers are spawned by Electron main (see
 * `electron/stdioMcp.ts`); the renderer only talks to them through the
 * `window.byoeApi` bridge exposed by `electron/preload.ts`. This module
 * is the renderer's view of that bridge, in the same style as the OAuth
 * bridge in `src/core/security/mcpOAuthProvider.ts`: a small interface and
 * a `getStdioBridge()` accessor that returns `null` outside the desktop
 * app instead of throwing.
 *
 * Environment values travel to main inside `startStdioServer` only, and
 * main never sends them back (stderr in the exit event is scrubbed of
 * them). They are never written to `localStorage` in plain text: they are
 * stored encrypted by `src/core/security/mcpEnvStore.ts` and decrypted
 * in memory only for the spawn call.
 */

export interface StdioServerOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface StdioOutputEvent {
  sessionId: string;
  /** Stdout bytes, base64-encoded. */
  data: string;
}

export interface StdioExitEvent {
  sessionId: string;
  code: number | null;
  signal: string | null;
  /** Scrubbed stderr captured while the process ran. */
  stderr?: string;
  error?: string;
}

export interface StdioBridge {
  startStdioServer: (options: StdioServerOptions) => Promise<{ sessionId: string }>;
  writeStdioServer: (sessionId: string, data: string) => Promise<void>;
  stopStdioServer: (sessionId: string) => Promise<void>;
  onStdioOutput: (listener: (event: StdioOutputEvent) => void) => () => void;
  onStdioExit: (listener: (event: StdioExitEvent) => void) => () => void;
}

/** Message shown when a stdio server is asked for outside the desktop app. */
export const STDIO_DESKTOP_ONLY_MESSAGE =
  'Stdio MCP servers can only be started in the Uptier desktop app (Electron). ' +
  'In this web preview, use a Streamable HTTP or SSE server instead.';

/** The stdio bridge when this build runs in the desktop app, else null. */
export function getStdioBridge(): StdioBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { byoeApi?: StdioBridge }).byoeApi;
  if (!api || typeof api.startStdioServer !== 'function') return null;
  return api;
}

export function isStdioSupported(): boolean {
  return getStdioBridge() !== null;
}
