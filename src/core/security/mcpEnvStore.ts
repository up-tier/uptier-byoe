/**
 * Secure storage for MCP server environment variables (stdio servers).
 *
 * Security review 2026-11-27 (#2, #4): env vars are stored ONLY in the
 * Electron main-process secure vault, under the named key
 * `mcp-env:<serverId>`, encrypted with Electron safeStorage (OS
 * keychain / DPAPI). Nothing is ever written to localStorage - not even
 * ciphertext - and there is no base64 fallback. When real encryption is
 * unavailable (web preview, or Linux without a keyring) saving refuses
 * with an error instead of silently storing a secret in the clear.
 * Legacy `uptier-mcp-env:<serverId>` localStorage entries are ignored
 * and removed on first access: they were stored without real encryption.
 * Plaintext values live only in memory and are passed to the stdio
 * transport at connect time. Never commit env values.
 */
declare global {
  interface Window {
    byoeApi?: {
      isEncryptionAvailable: boolean;
      secureVaultSet: (key: string, value: string) => Promise<void>;
      secureVaultGet: (key: string) => Promise<string | null>;
      secureVaultDelete: (key: string) => Promise<void>;
    };
  }
}

const LEGACY_STORAGE_PREFIX = 'uptier-mcp-env:';
const MAX_ENV_JSON_LENGTH = 100_000;

export const MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE =
  'Encryption is unavailable: the OS keychain is not available, so MCP env vars cannot be saved. ' +
  'Run the desktop app on a system with a keychain (Windows DPAPI, macOS Keychain, or Linux GNOME Keyring / KWallet).';

function vaultKey(serverId: string): string {
  if (typeof serverId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(serverId)) {
    throw new Error('Invalid MCP server id.');
  }
  return `mcp-env:${serverId}`;
}

function removeLegacyLocalStorageEntry(serverId: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(`${LEGACY_STORAGE_PREFIX}${serverId}`);
    }
  } catch {
    // Legacy cleanup is best effort; it must not block saving.
  }
}

function requireVault(): NonNullable<Window['byoeApi']> {
  const api = typeof window !== 'undefined' ? window.byoeApi : undefined;
  if (!api) throw new Error(MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE);
  return api;
}

/** True only when real OS encryption is available (Electron + keychain). */
export function isSecureEnvStorageAvailable(): boolean {
  return (
    typeof window !== 'undefined' && window.byoeApi?.isEncryptionAvailable === true
  );
}

/** True when real OS encryption is in use (Electron), never in a web preview. */
export function isOsEncryptionAvailable(): boolean {
  return isSecureEnvStorageAvailable();
}

function validateEnv(env: Record<string, string>): void {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    throw new Error('Env must be an object of string values.');
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 256) {
      throw new Error('Env keys must be non-empty strings.');
    }
    if (typeof value !== 'string' || value.length > 65_536) {
      throw new Error('Env values must be strings.');
    }
  }
}

function parseStoredEnv(raw: string | null): Record<string, string> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key !== 'string' || typeof value !== 'string') return null;
      out[key] = value;
    }
    return out;
  } catch {
    return null;
  }
}

export async function saveMcpEnv(serverId: string, env: Record<string, string>): Promise<void> {
  validateEnv(env);
  const key = vaultKey(serverId);
  const json = JSON.stringify(env);
  if (json.length > MAX_ENV_JSON_LENGTH) {
    throw new Error('MCP env vars are too large to store.');
  }
  const api = requireVault();
  if (api.isEncryptionAvailable !== true) {
    throw new Error(MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE);
  }
  removeLegacyLocalStorageEntry(serverId);
  await api.secureVaultSet(key, json);
}

export async function loadMcpEnv(serverId: string): Promise<Record<string, string> | null> {
  const api = typeof window !== 'undefined' ? window.byoeApi : undefined;
  if (!api) return null;
  removeLegacyLocalStorageEntry(serverId);
  const raw = await api.secureVaultGet(vaultKey(serverId));
  const parsed = parseStoredEnv(raw);
  if (raw !== null && parsed === null) {
    await api.secureVaultDelete(vaultKey(serverId));
    return null;
  }
  return parsed;
}

export async function hasMcpEnv(serverId: string): Promise<boolean> {
  const env = await loadMcpEnv(serverId);
  return env !== null && Object.keys(env).length > 0;
}

async function clearMcpEnv(serverId: string): Promise<void> {
  const api = typeof window !== 'undefined' ? window.byoeApi : undefined;
  removeLegacyLocalStorageEntry(serverId);
  if (api) await api.secureVaultDelete(vaultKey(serverId));
}

export async function deleteMcpEnv(serverId: string): Promise<void> {
  await clearMcpEnv(serverId);
}
