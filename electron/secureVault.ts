/**
 * Named secure vault for MCP env vars and OAuth tokens (security review
 * 2026-11-27, issues #2 and #4).
 *
 * Secrets live ONLY in the Electron main process. The renderer never
 * sees ciphertext and never asks the main process to encrypt or decrypt
 * an arbitrary string: it can only store / load / delete a value under
 * an allowlisted, named key:
 *   mcp-env:<serverId>     - env vars for one MCP server
 *   mcp-tokens:<serverUrl> - OAuth tokens for one MCP server URL
 *   mcp-client:<serverUrl> - OAuth client information for one MCP server URL
 *   mcp-verifier:<serverUrl> - PKCE code verifier for one in-flight sign-in
 *   state:core-state-key   - the AES key for the encrypted core app state
 *                            (M1, see src/core/storage/stateEncryption.ts);
 *                            the renderer can only fetch this one named
 *                            key, never a generic decrypt of vault data
 *
 * Values are encrypted with Electron safeStorage (DPAPI on Windows,
 * Keychain on macOS, GNOME Keyring / KWallet on Linux) and written to
 * secure-vault.json in the app's userData directory, mode 0600, via a
 * temp file + rename. When safeStorage is unavailable (Linux without a
 * keyring) every operation throws instead of storing a secret in
 * plaintext or reversible base64.
 *
 * Legacy base64 / ciphertext entries that used to sit in localStorage
 * are not migrated: they were stored without real encryption, and the
 * generic decrypt handler that could have read them was removed.
 * Users re-enter env vars and re-authenticate once after this change.
 */
import { safeStorage, app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const SECURE_VAULT_KEY_PATTERN = /^(?:mcp-(?:env|tokens|client|verifier)|state|ai):[A-Za-z0-9._\-/:]+$/;
const MAX_SECURE_VAULT_KEY_LENGTH = 512;
const MAX_SECURE_VAULT_VALUE_LENGTH = 100_000;

function isValidSecureVaultKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= MAX_SECURE_VAULT_KEY_LENGTH &&
    SECURE_VAULT_KEY_PATTERN.test(key)
  );
}

function assertValidSecureVaultKey(key: unknown): asserts key is string {
  if (!isValidSecureVaultKey(key)) {
    throw new Error(
      'Invalid secure vault key: keys must look like mcp-env:<serverId>, mcp-tokens:<serverUrl>, mcp-client:<serverUrl>, mcp-verifier:<serverUrl> or state:core-state-key.',
    );
  }
}

export class SecureVault {
  constructor(
    private readonly filePath: string = path.join(
      app.getPath('userData'),
      'secure-vault.json',
    ),
  ) {}

  isEncryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  /**
   * Read every vault entry. A MISSING file is an empty vault. A file
   * that exists but cannot be parsed, or whose shape is not a string
   * map, is corruption: it throws loudly. (The previous implementation
   * swallowed every error and returned {}, after which the next set()
   * rewrote the vault with only the new entry — one corrupt write
   * silently destroyed every other stored credential.)
   */
  private async readAll(): Promise<Record<string, string>> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        'The secure vault file is corrupt (not valid JSON) and was left untouched. ' +
          'Stored credentials were NOT overwritten; restore or remove the vault file to recover.',
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        'The secure vault file is corrupt (unexpected shape) and was left untouched. ' +
          'Stored credentials were NOT overwritten; restore or remove the vault file to recover.',
      );
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string') {
        throw new Error(
          'The secure vault file is corrupt (a stored value is not a string) and was left untouched. ' +
            'Stored credentials were NOT overwritten; restore or remove the vault file to recover.',
        );
      }
      out[key] = value;
    }
    return out;
  }

  private async writeAll(entries: Record<string, string>): Promise<void> {
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(entries), { mode: 0o600 });
    await fs.rename(tmpPath, this.filePath);
    try {
      await fs.chmod(this.filePath, 0o600);
    } catch {
      // The file was already created with mode 0600; a chmod failure
      // on an unusual filesystem must not lose the write.
    }
  }

  async set(key: string, plaintext: string): Promise<void> {
    assertValidSecureVaultKey(key);
    if (typeof plaintext !== 'string' || plaintext.length > MAX_SECURE_VAULT_VALUE_LENGTH) {
      throw new Error('Secure vault value is too large.');
    }
    if (!this.isEncryptionAvailable()) {
      throw new Error(
        'Encryption is unavailable: the OS keychain is not available, so secrets cannot be saved. ' +
          'Run the desktop app on a system with a keychain (Windows DPAPI, macOS Keychain, or Linux GNOME Keyring / KWallet).',
      );
    }
    const entries = await this.readAll();
    entries[key] = safeStorage.encryptString(plaintext).toString('base64');
    await this.writeAll(entries);
  }

  async get(key: string): Promise<string | null> {
    assertValidSecureVaultKey(key);
    const entries = await this.readAll();
    const ciphertext = entries[key];
    if (typeof ciphertext !== 'string') return null;
    if (!this.isEncryptionAvailable()) {
      throw new Error(
        'Encryption is unavailable: the OS keychain is not available, so a stored secret cannot be decrypted.',
      );
    }
    return safeStorage.decryptString(Buffer.from(ciphertext, 'base64'));
  }

  async delete(key: string): Promise<void> {
    assertValidSecureVaultKey(key);
    const entries = await this.readAll();
    if (!(key in entries)) return;
    delete entries[key];
    await this.writeAll(entries);
  }
}

export const secureVault = new SecureVault();
