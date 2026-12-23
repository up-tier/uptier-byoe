import { contextBridge, ipcRenderer } from 'electron';
import type {
  OpenTextFileOptions,
  OpenTextFileResult,
  SaveTextFileOptions,
  SaveTextFileResult,
  StorageInfo,
} from '../src/core/storage/tradeStore.js';
import type { EtfHoldingsFetchResult } from '../src/core/recipe/etfHoldings.js';

/**
 * The only bridge between the renderer and Electron main. The renderer
 * never gets `child_process`, `shell`, or any other Node capability: it
 * asks main to do privileged work through these methods, and main decides
 * what is allowed.
 *
 * This preload runs sandboxed (see main.ts: `sandbox: true`), so it uses
 * no Node APIs at all - not even `process.platform`, which main reports
 * over a synchronous IPC channel instead.
 *
 * Secrets: there is deliberately NO generic encrypt/decrypt bridge.
 * The renderer can only store / load / delete a secret under an
 * allowlisted, named key in the main-process secure vault
 * (`secureVaultSet` / `secureVaultGet` / `secureVaultDelete`, keys
 * `mcp-env:<serverId>`, `mcp-tokens:<serverUrl>`,
 * `mcp-client:<serverUrl>`, `mcp-verifier:<serverUrl>` and
 * `state:core-state-key` — the one named key for the encrypted core app
 * state, see src/core/storage/stateEncryption.ts). A renderer
 * compromise must not become a decryption oracle for every stored token.
 *
 * Stdio MCP servers: `startStdioServer` asks main to spawn the server
 * process; the renderer then streams JSON-RPC messages to its stdin with
 * `writeStdioServer` and receives its stdout with `onStdioOutput`, and is
 * told when the process exits with `onStdioExit`. Environment values are
 * passed to main inside the `startStdioServer` call only, and main never
 * sends them back: stderr in the exit event is scrubbed of them.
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

export interface ByoeApi {
  platform: string;
  /** True only when the OS keychain is actually available (main process). */
  isEncryptionAvailable: boolean;
  /** Named secure vault in the main process (see secureVault.ts). */
  secureVaultSet: (key: string, value: string) => Promise<void>;
  secureVaultGet: (key: string) => Promise<string | null>;
  secureVaultDelete: (key: string) => Promise<void>;
  showNotification: (title: string, body: string) => void;
  startMcpOAuthLoopback: (state: string | null) => Promise<{ port: number }>;
  updateMcpOAuthState: (state: string) => Promise<void>;
  waitForOAuthCode: () => Promise<string>;
  startStdioServer: (options: StdioServerOptions) => Promise<{ sessionId: string }>;
  writeStdioServer: (sessionId: string, data: string) => Promise<void>;
  stopStdioServer: (sessionId: string) => Promise<void>;
  onStdioOutput: (listener: (event: StdioOutputEvent) => void) => () => void;
  onStdioExit: (listener: (event: StdioExitEvent) => void) => () => void;
  tradeStoreInvoke: (op: string, payload?: unknown) => Promise<unknown>;
  getStorageInfo: () => Promise<StorageInfo>;
  saveTextFile: (options: SaveTextFileOptions) => Promise<SaveTextFileResult>;
  openTextFile: (options: OpenTextFileOptions) => Promise<OpenTextFileResult>;
  getStorageEncryptionInfo: () => Promise<StorageInfo>;
  openExternal: (url: string) => Promise<void>;
  /** Ask main to quit the app (the bridge-missing guard's Quit button). */
  quitApp: () => Promise<void>;
  /** Tell main whether closing the window hides to the tray (Settings). */
  setTrayEnabled: (enabled: boolean) => Promise<void>;
  /**
   * Download one issuer holdings CSV in the main process, which can send
   * a browser `User-Agent` (the renderer cannot). Main only fetches an
   * iShares holdings-file URL; anything else is refused there.
   */
  fetchEtfHoldingsCsv: (url: string) => Promise<EtfHoldingsFetchResult>;
  isMac: boolean;
  isWindows: boolean;
  isLinux: boolean;
}

// The preload is sandboxed, so the platform and the real safeStorage
// availability are reported by the main process over synchronous IPC.
function syncMain<T>(channel: string, fallback: T): T {
  try {
    const value = ipcRenderer.sendSync(channel);
    return value === undefined || value === null ? fallback : (value as T);
  } catch {
    return fallback;
  }
}

const platform = syncMain<string>('byoe:platform', 'unknown');
const encryptionAvailable = syncMain<boolean>('byoe:is-encryption-available', false);

contextBridge.exposeInMainWorld('byoeApi', {
  platform,
  isEncryptionAvailable: encryptionAvailable === true,
  secureVaultSet: (key: string, value: string) => ipcRenderer.invoke('byoe:secure-vault-set', key, value),
  secureVaultGet: (key: string) => ipcRenderer.invoke('byoe:secure-vault-get', key),
  secureVaultDelete: (key: string) => ipcRenderer.invoke('byoe:secure-vault-delete', key),
  showNotification: (title: string, body: string) => ipcRenderer.send('byoe:notify', { title, body }),
  startMcpOAuthLoopback: (state: string | null) => ipcRenderer.invoke('byoe:start-mcp-oauth-loopback', state),
  updateMcpOAuthState: (state: string) => ipcRenderer.invoke('byoe:update-mcp-oauth-state', state),
  waitForOAuthCode: () => ipcRenderer.invoke('byoe:wait-for-oauth-code'),
  startStdioServer: (options: StdioServerOptions) => ipcRenderer.invoke('byoe:mcp-stdio-start', options),
  writeStdioServer: (sessionId: string, data: string) => ipcRenderer.invoke('byoe:mcp-stdio-write', { sessionId, data }),
  stopStdioServer: (sessionId: string) => ipcRenderer.invoke('byoe:mcp-stdio-stop', sessionId),
  onStdioOutput: (listener: (event: StdioOutputEvent) => void) => {
    const wrapped = (_event: unknown, event: StdioOutputEvent) => listener(event);
    ipcRenderer.on('byoe:mcp-stdio-output', wrapped);
    return () => ipcRenderer.removeListener('byoe:mcp-stdio-output', wrapped);
  },
  onStdioExit: (listener: (event: StdioExitEvent) => void) => {
    const wrapped = (_event: unknown, event: StdioExitEvent) => listener(event);
    ipcRenderer.on('byoe:mcp-stdio-exit', wrapped);
    return () => ipcRenderer.removeListener('byoe:mcp-stdio-exit', wrapped);
  },
  tradeStoreInvoke: (op: string, payload?: unknown) => ipcRenderer.invoke('byoe-trade-store', op, payload),
  getStorageInfo: () => ipcRenderer.invoke('byoe:storage-info'),
  saveTextFile: (options: SaveTextFileOptions) => ipcRenderer.invoke('byoe:save-text-file', options),
  openTextFile: (options: OpenTextFileOptions) => ipcRenderer.invoke('byoe:open-text-file', options),
  getStorageEncryptionInfo: () => ipcRenderer.invoke('byoe:storage-info'),
  openExternal: (url: string) => ipcRenderer.invoke('byoe:open-external', url),
  quitApp: () => ipcRenderer.invoke('byoe:quit-app'),
  setTrayEnabled: (enabled: boolean) => ipcRenderer.invoke('byoe:set-tray-enabled', enabled),
  fetchEtfHoldingsCsv: (url: string) =>
    ipcRenderer.invoke('byoe:fetch-etf-holdings', url),
  isMac: platform === 'darwin',
  isWindows: platform === 'win32',
  isLinux: platform === 'linux',
} as ByoeApi);
