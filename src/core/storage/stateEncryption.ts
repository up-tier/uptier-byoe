/**
 * Encryption-at-rest for the core app state (M1).
 *
 * The core state (recipes, broker registrations, account snapshots,
 * settings — `AppStateData`, see localStore.ts) used to be plaintext JSON
 * in localStorage under `uptier_byoe_state_v1`. It is now stored under
 * `uptier_byoe_state_v2` as a whole-blob AES-256-GCM envelope, reusing the
 * exact format and crypto of the trade database (dbEncryption.ts) under
 * its own magic header (`UPSTATE1`):
 *
 *   stored string = "UPSTATE1:" + base64( magic + IV + ciphertext )
 *
 * The 32-byte state key is random per machine. It is generated once in
 * the renderer and stored ONLY in the Electron main-process secure vault
 * (electron/secureVault.ts) under the key `state:core-state-key`, where
 * safeStorage (DPAPI / Keychain / Secret Service) wraps it. The renderer
 * holds the unwrapped key in memory for the session; it is never written
 * to localStorage — a copied state blob is unreadable without the vault.
 *
 * When the vault bridge is absent (web preview) or the OS keychain is
 * unavailable, encryption is NOT used: localStore.ts falls back to
 * plaintext JSON under the same v2 key and reports the mode as
 * `plaintext-fallback`, mirroring the trade database's disclosed
 * plaintext mode. Encryption never locks the user out of their own data.
 *
 * There is deliberately no decryption-oracle bridge: the renderer asks
 * the vault only for this one named key, exactly as MCP secrets are
 * stored under their named keys.
 */
import {
  DATABASE_KEY_LENGTH_BYTES,
  decryptBytesWithMagic,
  encryptBytesWithMagic,
  generateDatabaseKey,
  isEncryptedBytesWithMagic,
} from './dbEncryption.js';

const ENCRYPTED_STATE_MAGIC = 'UPSTATE1';
const ENCRYPTED_STATE_MAGIC_BYTES = new TextEncoder().encode(ENCRYPTED_STATE_MAGIC);
/** Prefix of every encrypted state blob in localStorage. */
const ENCRYPTED_STATE_BLOB_PREFIX = `${ENCRYPTED_STATE_MAGIC}:`;
/** The one vault key the core-state key is stored under. */
const CORE_STATE_VAULT_KEY = 'state:core-state-key';

interface StateVaultBridge {
  isEncryptionAvailable: boolean;
  secureVaultSet: (key: string, value: string) => Promise<void>;
  secureVaultGet: (key: string) => Promise<string | null>;
  secureVaultDelete: (key: string) => Promise<void>;
}

/** The preload vault bridge, or null outside Electron (web preview/tests). */
function getStateVaultBridge(): StateVaultBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { byoeApi?: Partial<StateVaultBridge> }).byoeApi;
  if (
    api &&
    typeof api.secureVaultSet === 'function' &&
    typeof api.secureVaultGet === 'function' &&
    typeof api.secureVaultDelete === 'function'
  ) {
    return api as StateVaultBridge;
  }
  return null;
}

/**
 * True only when real encryption can be used right now: the Electron
 * vault bridge exists AND the OS keychain is available. Synchronous —
 * the preload reports keychain availability as a plain property — so
 * callers can decide the storage mode before any async work.
 */
export function isStateEncryptionAvailable(): boolean {
  const bridge = getStateVaultBridge();
  return bridge !== null && bridge.isEncryptionAvailable === true;
}

/** base64 encode/decode without Node's Buffer (renderer-safe). */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** True when a stored v2 value is an encrypted state envelope. */
export function isEncryptedStateBlob(stored: string): boolean {
  return stored.startsWith(ENCRYPTED_STATE_BLOB_PREFIX);
}

/**
 * Encrypt a serialized state JSON string. Returns the storable string
 * (`UPSTATE1:` + base64 envelope). Fresh IV per call (dbEncryption).
 */
export async function encryptStateJson(json: string, key: Uint8Array): Promise<string> {
  const envelope = await encryptBytesWithMagic(
    new TextEncoder().encode(json),
    key,
    ENCRYPTED_STATE_MAGIC_BYTES,
  );
  return ENCRYPTED_STATE_BLOB_PREFIX + bytesToBase64(envelope);
}

/**
 * Decrypt a stored state blob back to its JSON string. Throws when the
 * blob is not an encrypted envelope, the key is wrong, or the blob was
 * tampered with (AES-GCM authentication fails). Callers must treat a
 * throw as corruption and preserve the blob (see localStore.ts).
 */
export async function decryptStateJson(stored: string, key: Uint8Array): Promise<string> {
  if (!isEncryptedStateBlob(stored)) {
    throw new Error('State blob is not encrypted (missing UPSTATE1 header).');
  }
  const envelope = base64ToBytes(stored.slice(ENCRYPTED_STATE_BLOB_PREFIX.length));
  if (!isEncryptedBytesWithMagic(envelope, ENCRYPTED_STATE_MAGIC_BYTES)) {
    throw new Error('State blob is not encrypted (missing UPSTATE1 magic).');
  }
  const plaintext = await decryptBytesWithMagic(envelope, key, ENCRYPTED_STATE_MAGIC_BYTES);
  return new TextDecoder().decode(plaintext);
}

let cachedStateKey: Uint8Array | null = null;

/**
 * Load the core-state key from the vault, generating and storing a fresh
 * one on first use. The unwrapped key is cached in memory only. Throws
 * when the vault is unavailable or the stored key is malformed — a
 * malformed stored key means the vault entry is corrupt, and silently
 * generating a replacement would orphan every existing state blob.
 */
export async function getOrCreateStateKey(): Promise<Uint8Array> {
  if (cachedStateKey) return cachedStateKey;
  const bridge = getStateVaultBridge();
  if (!bridge || bridge.isEncryptionAvailable !== true) {
    throw new Error('The secure vault is unavailable, so the core-state key cannot be loaded.');
  }
  const stored = await bridge.secureVaultGet(CORE_STATE_VAULT_KEY);
  if (stored !== null) {
    let key: Uint8Array;
    try {
      key = base64ToBytes(stored);
    } catch {
      throw new Error('The stored core-state key is corrupt (not valid base64).');
    }
    if (key.length !== DATABASE_KEY_LENGTH_BYTES) {
      throw new Error(
        `The stored core-state key is corrupt (must be ${DATABASE_KEY_LENGTH_BYTES} bytes, got ${key.length}).`,
      );
    }
    cachedStateKey = key;
    return key;
  }
  const key = await generateDatabaseKey();
  await bridge.secureVaultSet(CORE_STATE_VAULT_KEY, bytesToBase64(key));
  cachedStateKey = key;
  return key;
}
