import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, Notification, Tray, Menu, nativeImage } from 'electron';
import path from 'path';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'url';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { startPkceLoopbackListener } from '../src/core/security/pkceLoopback.js';
import { StdioMcpSession, validateStdioCommand } from './stdioMcp.js'; import { secureVault } from './secureVault.js';
import { fetchEtfHoldingsCsv, isAllowedEtfHoldingsUrl } from './etfHoldingsFetch.js';
import {
  SqliteTradeStore,
  createEncryptedFilePersistence,
  createFilePersistence,
} from '../src/core/storage/sqliteStore.js';
import { DATABASE_KEY_LENGTH_BYTES, generateDatabaseKey } from '../src/core/storage/dbEncryption.js';
import type {
  OpenTextFileOptions,
  OpenTextFileResult,
  SaveTextFileOptions,
  SaveTextFileResult,
  StorageInfo,
  TradeStoreOp,
} from '../src/core/storage/tradeStore.js';
import type { BackupTables } from '../src/core/storage/backup.js';
import type { OrderFill, PlacedOrder } from '../src/core/types/orders.js';
import type { RebalancePlan } from '../src/core/types/rebalance.js';
import type { AccountSnapshot } from '../src/core/types/portfolio.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Microsoft Store (AppX/MSIX) packaging: true only when running from the
// Store package (electron-builder "appx" target), false for the NSIS .exe
// install and in development. Nothing in the app may assume NSIS install
// paths; all app data goes through app.getPath('userData'), which resolves
// correctly in both packages. Known Store-container considerations,
// accepted as-is (no .exe <-> Store migration code):
// - App data lives in the package's app-data folder, redirected by Windows
//   away from the plain %APPDATA% location the NSIS install uses.
// - Uninstalling the Store package deletes that package data folder.
// - The .exe and Store installs therefore have separate data; switching
//   between them does not carry the database/settings across.
const isWindowsStore = process.windowsStore === true;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
// Set by the renderer (byoe:set-tray-enabled): when false, closing the
// window quits the app instead of hiding it to the tray.
let trayEnabled = false;
let activeLoopbackServer: { port: number; waitForCode: () => Promise<string>; setExpectedState: (state: string) => void; close: () => void } | null = null;

// SQLite trade/order log: one database file in the Electron user-data folder.
let tradeStore: SqliteTradeStore | null = null;

// Database encryption (feature #1): the SQLite file is encrypted at rest
// with a random 32-byte key held in the OS keychain via safeStorage. The key
// itself is stored keychain-encrypted in `uptier-byoe.key` next to the
// database, so a copied database file is unreadable without this machine's
// keychain. If the keychain is unavailable on a machine, the database is
// stored unencrypted and the UI says so instead of failing silently.
const DATABASE_KEY_FILE_NAME = 'uptier-byoe.key';
let storageEncryption: { encrypted: boolean; keychainAvailable: boolean } = {
  encrypted: false,
  keychainAvailable: false,
};

/**
 * Load the database key, or create and keychain-encrypt one on first run.
 * Returns null when the OS keychain is unavailable. Throws (instead of
 * silently generating a new key) when a key file exists but cannot be
 * decrypted: generating a fresh key would orphan the encrypted database.
 */
async function getOrCreateDatabaseKey(userDataPath: string): Promise<Uint8Array | null> {
  if (!safeStorage.isEncryptionAvailable()) {
    console.warn(
      '[byoe] OS keychain encryption is not available on this machine; the trade/order log will be stored unencrypted.',
    );
    return null;
  }
  const keyPath = path.join(userDataPath, DATABASE_KEY_FILE_NAME);
  try {
    const encrypted = await readFile(keyPath);
    const base64 = safeStorage.decryptString(encrypted);
    const key = Buffer.from(base64, 'base64');
    if (key.length !== DATABASE_KEY_LENGTH_BYTES) {
      throw new Error(`Stored database key has the wrong length (${key.length} bytes).`);
    }
    return new Uint8Array(key);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error(
        '[byoe] Could not decrypt the stored database key; the trade/order log will not be opened.',
        error,
      );
      throw error;
    }
  }
  const key = await generateDatabaseKey();
  const encrypted = safeStorage.encryptString(Buffer.from(key).toString('base64'));
  await writeFile(keyPath, encrypted, { mode: 0o600 });
  return key;
}

async function initTradeStore(): Promise<void> {
  const userDataPath = app.getPath('userData');
  const dbPath = path.join(userDataPath, 'uptier-byoe.sqlite');
  storageEncryption = { encrypted: false, keychainAvailable: safeStorage.isEncryptionAvailable() };
  try {
    const key = await getOrCreateDatabaseKey(userDataPath);
    const persistence = key
      ? createEncryptedFilePersistence(createFilePersistence(dbPath), key, () => {
          console.warn(
            '[byoe] The trade/order log was stored unencrypted (legacy plaintext database). It will be re-saved encrypted on the next write.',
          );
        })
      : createFilePersistence(dbPath);
    const store = new SqliteTradeStore(persistence);
    await store.open();
    tradeStore = store;
    storageEncryption = { encrypted: key !== null, keychainAvailable: storageEncryption.keychainAvailable };
    console.info(
      `[byoe] Trade/order log opened at ${dbPath} (${storageEncryption.encrypted ? 'encrypted at rest' : 'NOT encrypted at rest'})`,
    );
  } catch (error) {
    tradeStore = null;
    console.error(
      '[byoe] Could not open the SQLite trade/order log; trade recording is unavailable in this session. Orders, fills and cost basis will not be saved.',
      error,
    );
  }
}

let tradeStoreInit: Promise<void> | null = null;

/** Start opening the trade/order log in the background (once). */
function startTradeStoreInit(): Promise<void> {
  if (!tradeStoreInit) tradeStoreInit = initTradeStore();
  return tradeStoreInit;
}

function requireTradeStore(): SqliteTradeStore {
  if (!tradeStore) throw new Error('The SQLite trade/order log is not available in this Electron session.');
  return tradeStore;
}

// Stdio MCP servers: one spawned process per connected stdio server.
// The renderer never spawns processes; it talks to these sessions over IPC.
const stdioMcpSessions = new Map<string, StdioMcpSession>();

function stopStdioMcpSession(sessionId: string): void {
  const session = stdioMcpSessions.get(sessionId);
  if (!session) return;
  stdioMcpSessions.delete(sessionId);
  session.kill();
}

function stopAllStdioMcpSessions(): void {
  for (const sessionId of [...stdioMcpSessions.keys()]) {
    stopStdioMcpSession(sessionId);
  }
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1024,
    minHeight: 700,
    title: 'Uptier BYOE - Bring Your Own ETF',
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => { callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': ["default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' https: http://127.0.0.1:* http://localhost:* ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"] } }); });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://') || url.startsWith('http://')) { shell.openExternal(url).catch(() => {}); } return { action: 'deny' }; });
  // Navigation guard: the window may only ever display the app's own
  // page (or the dev server while unpackaged). Anything else — a stray
  // link, an injected navigation — is refused; external links open in
  // the system browser via the window-open handler above.
  mainWindow.webContents.on('will-navigate', (navEvent, url) => {
    if (!isTrustedAppUrl(url)) navEvent.preventDefault();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !app.isPackaged) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('close', (event) => {
    // Hide to the tray only when tray persistence is on; otherwise the window closes and the app quits.
    if (!isQuitting && trayEnabled) {
      event.preventDefault();
      mainWindow?.hide();
      if (Notification.isSupported()) {
        new Notification({
          title: 'Uptier BYOE',
          body: 'BYOE keeps running in the system tray. Right-click the tray icon and choose Exit to quit.',
        }).show();
      }
    }
  });
}

// System tray: minimize-to-tray, restore, and quit. It shows no drift status:
// the main process does not track drift, and a hardcoded status would be wrong.
// Resolve the tray icon: prefer the real app icon (packaged app:
// build/icon.png via extraResources; dev: build/icon.png) and fall
// back to an empty image only when no icon file is found.
function resolveTrayIcon() {
  const candidates = [
    path.join(process.resourcesPath, 'build', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.png'),
  ];
  for (const candidate of candidates) {
    const image = nativeImage.createFromPath(candidate);
    if (!image.isEmpty()) return image;
  }
  return nativeImage.createEmpty();
}
function createTray() {
  if (tray) return;
  const icon = resolveTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip('Uptier BYOE (Bring Your Own ETF)');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Uptier BYOE',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: 'Exit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

// Remove the tray icon (when tray persistence is turned off).
function destroyTray() {
  tray?.destroy();
  tray = null;
}

// IPC sender validation: every ipcMain handler must only answer the
// app's own main frame. A handler that skips this check would trust any
// frame that ever gets loaded into the window (a stray navigation, a
// compromised subframe) with vault reads and process spawning. The
// expected sender URL is the app's own index page (file:// in the
// packaged app) or, only while unpackaged, the Vite dev-server origin.
const APP_INDEX_URL = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;

function isTrustedAppUrl(url: string): boolean {
  if (!url) return false;
  if (url === APP_INDEX_URL || url.startsWith(APP_INDEX_URL + '#') || url.startsWith(APP_INDEX_URL + '?')) {
    return true;
  }
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (!app.isPackaged && devUrl) {
    try {
      return new URL(url).origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  }
  return false;
}

function isTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  try {
    const { sender, senderFrame } = event;
    if (!sender || !senderFrame) return false;
    if (sender.mainFrame !== senderFrame) return false;
    return isTrustedAppUrl(senderFrame.url ?? '');
  } catch {
    return false;
  }
}

function assertTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (!isTrustedSender(event)) {
    throw new Error('IPC request refused: the sender is not the app window.');
  }
}

// IPC Handlers
ipcMain.on('byoe:is-encryption-available', (event) => { event.returnValue = isTrustedSender(event) ? safeStorage.isEncryptionAvailable() : false; }); ipcMain.on('byoe:platform', (event) => { event.returnValue = isTrustedSender(event) ? process.platform : 'unknown'; }); ipcMain.handle('byoe:secure-vault-set', async (event, key: string, value: string) => { assertTrustedSender(event); await secureVault.set(key, value); }); ipcMain.handle('byoe:secure-vault-get', async (event, key: string) => { assertTrustedSender(event); return secureVault.get(key); }); ipcMain.handle('byoe:secure-vault-delete', async (event, key: string) => { assertTrustedSender(event); await secureVault.delete(key); });

ipcMain.on('byoe:notify', (event, payload: unknown) => {
  if (!isTrustedSender(event)) return;
  // Payload validation: a notification carries two short strings, and
  // anything else (non-strings, oversized text, a non-object payload)
  // is ignored rather than shown.
  if (!payload || typeof payload !== 'object') return;
  const { title, body } = payload as { title?: unknown; body?: unknown };
  if (typeof title !== 'string' || typeof body !== 'string') return;
  if (title.length === 0 || title.length > 200 || body.length > 1000) return;
  if (Notification.isSupported()) {
    new Notification({
      title,
      body,
      silent: false,
    }).show();
  }
});

// MCP OAuth: the MCP SDK generates the PKCE state itself, so the
// listener cannot know it in advance, so it starts with a null state;
// redirectToAuthorization then sets the SDK-generated state on the
// listener before the auth page opens, so the callback state is verified.
ipcMain.handle('byoe:start-mcp-oauth-loopback', async (event, state: string | null) => { assertTrustedSender(event); if (state !== null && (typeof state !== 'string' || !/^[A-Za-z0-9\-_]{16,128}$/.test(state))) throw new Error('Invalid OAuth state.');
  if (activeLoopbackServer) {
    activeLoopbackServer.close();
  }
  activeLoopbackServer = await startPkceLoopbackListener(state);
  return { port: activeLoopbackServer.port };
});
ipcMain.handle('byoe:update-mcp-oauth-state', async (event, state: string) => { assertTrustedSender(event); if (typeof state !== 'string' || !/^[A-Za-z0-9\-_]{16,128}$/.test(state)) throw new Error('Invalid OAuth state.'); if (!activeLoopbackServer) throw new Error('No OAuth loopback server is running.'); activeLoopbackServer.setExpectedState(state); });

ipcMain.handle('byoe:wait-for-oauth-code', async (event) => { assertTrustedSender(event);
  if (!activeLoopbackServer) {
    throw new Error('No active PKCE loopback listener');
  }
  const code = await activeLoopbackServer.waitForCode();
  activeLoopbackServer.close();
  activeLoopbackServer = null;
  return code;
});

function isStdioMcpStartOptions(
  value: unknown,
): value is { command: string; args?: string[]; env?: Record<string, string> } {
  if (!value || typeof value !== 'object') return false;
  const { command, args, env } = value as {
    command?: unknown;
    args?: unknown;
    env?: unknown;
  };
  if (typeof command !== 'string' || command.trim().length === 0) return false;
  if (args !== undefined && (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string'))) {
    return false;
  }
  if (
    env !== undefined &&
    (typeof env !== 'object' ||
      env === null ||
      !Object.values(env as Record<string, unknown>).every((entry) => typeof entry === 'string'))
  ) {
    return false;
  }
  try {
    validateStdioCommand(command, args ?? []);
  } catch {
    return false;
  }
  return true;
}

// Stdio MCP servers. The renderer asks main to spawn the process and then
// streams JSON-RPC messages to its stdin / from its stdout over IPC.
// Environment values travel only inside this invoke call and into the
// spawned process environment; they are never logged, and stderr is
// scrubbed of them (see electron/stdioMcp.ts) before it reaches the
// renderer. Only the command name appears in spawn errors.
ipcMain.handle('byoe:mcp-stdio-start', async (event, options: unknown) => {
  assertTrustedSender(event);
  if (!isStdioMcpStartOptions(options)) {
    throw new Error('Invalid stdio MCP server options: a command string is required.');
  }
  const sessionId = `stdio-${Date.now().toString(36)}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  const sender = event.sender;
  const session = new StdioMcpSession(options, {
    onStdout: (chunk) => {
      if (!sender.isDestroyed()) {
        sender.send('byoe:mcp-stdio-output', { sessionId, data: chunk.toString('base64') });
      }
    },
    onExit: (info) => {
      // A failed start already rejected the invoke below and removed the
      // session; only report exits for sessions the renderer still owns.
      if (!stdioMcpSessions.has(sessionId)) return;
      stdioMcpSessions.delete(sessionId);
      if (!sender.isDestroyed()) {
        sender.send('byoe:mcp-stdio-exit', {
          sessionId,
          code: info.code,
          signal: info.signal,
          stderr: info.stderr,
        });
      }
    },
    onError: (error) => {
      if (!stdioMcpSessions.has(sessionId)) return;
      stdioMcpSessions.delete(sessionId);
      if (!sender.isDestroyed()) {
        sender.send('byoe:mcp-stdio-exit', {
          sessionId,
          code: null,
          signal: null,
          stderr: '',
          error: error.message,
        });
      }
    },
  });
  stdioMcpSessions.set(sessionId, session);
  // If the renderer's window is destroyed, the server has nobody to talk
  // to: stop it instead of leaving it running.
  sender.once('destroyed', () => stopStdioMcpSession(sessionId));
  try {
    await session.start();
  } catch (error) {
    stdioMcpSessions.delete(sessionId);
    throw error;
  }
  return { sessionId };
});

// Open a URL in the system browser. Only http(s) URLs are allowed: the
// Robinhood OAuth flow opens the sign-in page in the user's browser and
// the loopback listener captures the redirect back to BYOE.
ipcMain.handle('byoe:open-external', async (event, url: unknown) => { assertTrustedSender(event);
  if (typeof url !== 'string' || !(url.startsWith('http://') || url.startsWith('https://'))) {
    throw new Error('Only http(s) URLs can be opened in the browser.');
  }
  await shell.openExternal(url);
});

// Quit the app from the renderer (the desktop bridge-missing guard's
// Quit button). Setting isQuitting first lets the window close handler
// close the window instead of hiding it to the tray.
ipcMain.handle('byoe:quit-app', (event) => {
  assertTrustedSender(event);
  isQuitting = true;
  app.quit();
});

// Enable or disable tray persistence from the renderer (Settings).
// Enabling creates the tray if needed; disabling destroys it so the
// app can quit cleanly when the window is closed.
ipcMain.handle('byoe:set-tray-enabled', (event, enabled: unknown) => {
  assertTrustedSender(event);
  if (typeof enabled !== 'boolean') {
    throw new Error('Invalid tray setting: a boolean is required.');
  }
  trayEnabled = enabled;
  if (trayEnabled) {
    createTray();
  } else {
    destroyTray();
  }
});

ipcMain.handle('byoe:mcp-stdio-write', async (event, payload: unknown) => { assertTrustedSender(event);
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid stdio MCP write: a session id and base64 data are required.');
  }
  const { sessionId, data } = payload as { sessionId?: unknown; data?: unknown };
  if (typeof sessionId !== 'string' || typeof data !== 'string') {
    throw new Error('Invalid stdio MCP write: a session id and base64 data are required.');
  }
  const session = stdioMcpSessions.get(sessionId);
  if (!session) throw new Error('Unknown stdio MCP session.');
  session.write(Buffer.from(data, 'base64'));
});

ipcMain.handle('byoe:mcp-stdio-stop', async (event, sessionId: unknown) => { assertTrustedSender(event);
  if (typeof sessionId !== 'string') {
    throw new Error('Invalid stdio MCP session id.');
  }
  stopStdioMcpSession(sessionId);
});
// ETF holdings download: the renderer cannot send a browser `User-Agent`
// (forbidden in a page fetch), so main fetches the iShares holdings CSV
// with one. Only an iShares holdings-file URL is ever fetched; anything
// else is refused (see electron/etfHoldingsFetch.ts).
ipcMain.handle('byoe:fetch-etf-holdings', async (event, url: unknown) => { assertTrustedSender(event);
  if (typeof url !== 'string' || !isAllowedEtfHoldingsUrl(url)) {
    return { ok: false, status: 0, text: '', error: 'That holdings URL is not allowed.' };
  }
  return fetchEtfHoldingsCsv(url);
});

// SQLite trade/order log (see src/core/storage/sqliteStore.ts). The renderer
// talks to it only through this channel; it never touches sql.js itself.
ipcMain.handle('byoe:storage-info', async (event): Promise<StorageInfo> => { assertTrustedSender(event);
  // Wait for the background open so the state is not reported as the
  // localStorage fallback just because the store is still opening.
  await startTradeStoreInit();
  if (tradeStore) {
    return {
      mode: storageEncryption.encrypted ? 'encrypted-sqlite' : 'plaintext-sqlite',
      encrypted: storageEncryption.encrypted,
      keychainAvailable: storageEncryption.keychainAvailable,
    };
  }
  return {
    mode: 'localstorage-fallback',
    encrypted: false,
    keychainAvailable: storageEncryption.keychainAvailable,
  };
});

/** Largest text file the dialogs will save/open. Backups hold the whole trade history, so they get a larger ceiling than other text files (100 MB, matching MAX_BACKUP_BYTES in backup.ts). */
const MAX_TEXT_FILE_BYTES = 10_000_000;
const MAX_BACKUP_FILE_BYTES = 100_000_000;

function maxTextFileBytes(filePath: string, requestedMaxBytes?: number): number {
  const byExtension = filePath.toLowerCase().endsWith('.byoe') ? MAX_BACKUP_FILE_BYTES : MAX_TEXT_FILE_BYTES;
  // Backups are exported as .json, so the .byoe extension alone never
  // grants the larger cap: the backup flows pass their cap explicitly
  // (MAX_BACKUP_BYTES). A requested cap can only raise the default up
  // to the hard ceiling, never beyond it.
  const requested =
    typeof requestedMaxBytes === 'number' && Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0
      ? Math.floor(requestedMaxBytes)
      : 0;
  return Math.min(Math.max(byExtension, requested), MAX_BACKUP_FILE_BYTES);
}

// Native file dialogs for backup export/restore (feature #2) and CSV export
// (feature #4). The renderer never gets raw filesystem access: main shows
// the dialog and reads/writes the chosen file.
ipcMain.handle(
  'byoe:save-text-file',
  async (event, options: SaveTextFileOptions): Promise<SaveTextFileResult> => {
    assertTrustedSender(event);
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
    if (canceled || !filePath) return { saved: false };
    const maxBytes = maxTextFileBytes(filePath, options.maxBytes);
    if (typeof options.contents !== 'string' || options.contents.length > maxBytes) {
      throw new Error(`Text file is too large (max ${maxBytes / 1_000_000} MB).`);
    }
    await writeFile(filePath, options.contents, 'utf8');
    return { saved: true, filePath };
  },
);

ipcMain.handle(
  'byoe:open-text-file',
  async (event, options: OpenTextFileOptions): Promise<OpenTextFileResult> => {
    assertTrustedSender(event);
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: options.filters,
    });
    if (canceled || filePaths.length === 0) return { canceled: true };
    const filePath = filePaths[0];
    const maxBytes = maxTextFileBytes(filePath, options.maxBytes);
    const stats = await stat(filePath);
    if (stats.size > maxBytes) {
      throw new Error(`Text file is too large (max ${maxBytes / 1_000_000} MB).`);
    }
    const contents = await readFile(filePath, 'utf8');
    return { canceled: false, filePath, contents };
  },
);

ipcMain.handle('byoe-trade-store', async (event, op: TradeStoreOp, payload: unknown) => { assertTrustedSender(event);
  // The window opens before the trade/order log finishes opening (see
  // app.whenReady below); wait for it here so early calls do not fail.
  await startTradeStoreInit();
  const store = requireTradeStore();
  switch (op) {
    case 'listOrders': {
      const { limit } = (payload ?? {}) as { limit?: number };
      return store.listOrders(limit);
    }
    case 'saveOrder':
      await store.saveOrder(payload as PlacedOrder);
      return null;
    case 'updateOrder':
      await store.updateOrder(payload as PlacedOrder);
      return null;
    case 'saveOrders':
      await store.saveOrders(payload as PlacedOrder[]);
      return null;
    case 'recordFill':
      await store.recordFill(payload as OrderFill);
      return null;
    case 'listFills': {
      const { orderId } = (payload ?? {}) as { orderId?: string };
      return store.listFills(orderId);
    }
    case 'savePlan':
      await store.savePlan(payload as RebalancePlan);
      return null;
    case 'listPlans': {
      const { limit } = (payload ?? {}) as { limit?: number };
      return store.listPlans(limit);
    }
    case 'saveSnapshot': {
      const { brokerServerId, snapshot } = payload as { brokerServerId: string; snapshot: AccountSnapshot };
      await store.saveSnapshot(brokerServerId, snapshot);
      return null;
    }
    case 'saveSnapshotWithCostBasis': {
      const { brokerServerId, snapshot, costBasis } = payload as {
        brokerServerId: string;
        snapshot: AccountSnapshot;
        costBasis: Record<string, number>;
      };
      await store.saveSnapshotWithCostBasis(brokerServerId, snapshot, costBasis);
      return null;
    }
    case 'listSnapshots': {
      const { brokerServerId, limit } = payload as { brokerServerId: string; limit?: number };
      return store.listSnapshots(brokerServerId, limit);
    }
    case 'getCostBasis': {
      const { symbol } = payload as { symbol: string };
      return store.getCostBasis(symbol);
    }
    case 'setCostBasis': {
      const { symbol, costBasisPerShare } = payload as { symbol: string; costBasisPerShare: number };
      await store.setCostBasis(symbol, costBasisPerShare);
      return null;
    }
    case 'listCostBasis':
      return store.listCostBasis();
    case 'exportBackup':
      return store.exportBackup();
    case 'restoreBackup':
      await store.restoreBackup(payload as BackupTables);
      return null;
    default:
      throw new Error(`Unknown trade-store operation: ${String(op)}`);
  }
});

app.whenReady().then(async () => {
  if (isWindowsStore) {
    console.log(
      `[byoe] packaging: ${isWindowsStore ? 'Microsoft Store (AppX)' : 'direct install'}`,
    );
  }
  createWindow();
  // The trade/order log (sql.js WASM + full DB decrypt + parse) opens in the
  // background so the window is not blocked on it. Trade-store IPC calls
  // made before it finishes wait for it (see the 'byoe-trade-store' handler).
  void startTradeStoreInit();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      mainWindow?.show();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Kill every stdio MCP server when the app quits.
app.on('before-quit', () => {
  stopAllStdioMcpSessions();
  void tradeStore?.close();
});
