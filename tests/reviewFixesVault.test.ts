import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * S1: SecureVault.readAll must distinguish a missing vault file (empty
 * vault) from a corrupt one (throw loudly). The old implementation
 * swallowed every error and returned {}, after which the next set()
 * rewrote the vault with only the new entry, destroying every other
 * stored credential.
 *
 * Electron is mocked: safeStorage is a reversible fake, app.getPath
 * points at a temp dir. The vault class itself is the real one.
 */
const userDataDir = await mkdtemp(join(tmpdir(), 'byoe-vault-test-'));

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from('enc:' + plaintext, 'utf-8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf-8').replace(/^enc:/, ''),
  },
  app: {
    getPath: () => userDataDir,
  },
}));

const { SecureVault } = await import('../electron/secureVault.js');

const vaultPath = join(userDataDir, 'secure-vault.json');
let vault: InstanceType<typeof SecureVault>;

beforeEach(() => {
  vault = new SecureVault(vaultPath);
});

afterEach(async () => {
  await rm(vaultPath, { force: true });
});

describe('S1: SecureVault corruption handling', () => {
  it('treats a missing vault file as an empty vault', async () => {
    await expect(vault.get('mcp-env:server-1')).resolves.toBeNull();
    await vault.set('mcp-env:server-1', 'secret-value');
    await expect(vault.get('mcp-env:server-1')).resolves.toBe('secret-value');
  });

  it('throws on a corrupt vault file instead of returning an empty vault', async () => {
    await writeFile(vaultPath, '{ this is not json', 'utf-8');
    await expect(vault.get('mcp-env:server-1')).rejects.toThrow(/corrupt/);
  });

  it('a set() on a corrupt vault refuses and leaves the file untouched', async () => {
    const corrupt = '{ this is not json';
    await writeFile(vaultPath, corrupt, 'utf-8');
    await expect(vault.set('mcp-env:server-2', 'new-value')).rejects.toThrow(/corrupt/);
    // The other credentials the file may hold were NOT wiped.
    await expect(readFile(vaultPath, 'utf-8')).resolves.toBe(corrupt);
  });

  it('throws on a vault file with a non-string value', async () => {
    await writeFile(vaultPath, JSON.stringify({ 'mcp-env:server-1': 42 }), 'utf-8');
    await expect(vault.get('mcp-env:server-1')).rejects.toThrow(/corrupt/);
  });

  it('accepts the state: key family for the core-state key (M1)', async () => {
    await vault.set('state:core-state-key', 'a2V5LWJ5dGVz');
    await expect(vault.get('state:core-state-key')).resolves.toBe('a2V5LWJ5dGVz');
  });

  it('accepts the new mcp-client: and mcp-verifier: key families (M3)', async () => {
    await vault.set('mcp-client:https://broker.example/mcp', '{"client_id":"x"}');
    await vault.set('mcp-verifier:https://broker.example/mcp', 'verifier-1');
    await expect(vault.get('mcp-client:https://broker.example/mcp')).resolves.toBe('{"client_id":"x"}');
    await expect(vault.get('mcp-verifier:https://broker.example/mcp')).resolves.toBe('verifier-1');
  });
});
