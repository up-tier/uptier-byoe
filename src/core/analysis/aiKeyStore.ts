/**
 * Storage for the user's AI provider API key.
 *
 * Same rules as MCP env vars (see security/mcpEnvStore.ts): the key
 * lives ONLY in the Electron main-process secure vault under
 * `ai:api-key:<provider>`, encrypted with the OS keychain. Never in
 * localStorage, never in app state, never in backups. When real
 * encryption is unavailable, saving refuses instead of storing the
 * key in the clear.
 */
import type { AiProviderId } from './types.js';

const AI_KEY_ENCRYPTION_UNAVAILABLE_MESSAGE =
  'Encryption is unavailable: the OS keychain is not available, so the API key cannot be saved. ' +
  'Run the desktop app on a system with a keychain (Windows DPAPI, macOS Keychain, or Linux GNOME Keyring / KWallet).';

function vaultKey(provider: AiProviderId): string {
  return `ai:api-key:${provider}`;
}

export function isAiKeyStorageAvailable(): boolean {
  return typeof window !== 'undefined' && window.byoeApi?.isEncryptionAvailable === true;
}

export async function saveAiApiKey(provider: AiProviderId, apiKey: string): Promise<void> {
  const api = typeof window !== 'undefined' ? window.byoeApi : undefined;
  if (!api || api.isEncryptionAvailable !== true) {
    throw new Error(AI_KEY_ENCRYPTION_UNAVAILABLE_MESSAGE);
  }
  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error('Enter an API key first.');
  await api.secureVaultSet(vaultKey(provider), trimmed);
}

export async function loadAiApiKey(provider: AiProviderId): Promise<string | null> {
  const api = typeof window !== 'undefined' ? window.byoeApi : undefined;
  if (!api) return null;
  return api.secureVaultGet(vaultKey(provider));
}

export async function hasAiApiKey(provider: AiProviderId): Promise<boolean> {
  const key = await loadAiApiKey(provider);
  return key !== null && key.length > 0;
}

export async function deleteAiApiKey(provider: AiProviderId): Promise<void> {
  const api = typeof window !== 'undefined' ? window.byoeApi : undefined;
  if (api) await api.secureVaultDelete(vaultKey(provider));
}
