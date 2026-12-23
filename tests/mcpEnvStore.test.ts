import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE,
  deleteMcpEnv,
  hasMcpEnv,
  isSecureEnvStorageAvailable,
  loadMcpEnv,
  saveMcpEnv,
} from '../src/core/security/mcpEnvStore.js';

function installFakeWindow(options: { encryptionAvailable?: boolean } = {}) {
  const vault = new Map<string, string>();
  const localStorage = {
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  const byoeApi = {
    isEncryptionAvailable: options.encryptionAvailable ?? true,
    secureVaultSet: vi.fn(async (key: string, value: string) => {
      vault.set(key, value);
    }),
    secureVaultGet: vi.fn(async (key: string) => vault.get(key) ?? null),
    secureVaultDelete: vi.fn(async (key: string) => {
      vault.delete(key);
    }),
  };
  vi.stubGlobal('window', { byoeApi, localStorage });
  return { vault, localStorage, byoeApi };
}

describe('mcpEnvStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips environment variables through the secure vault', async () => {
    const { vault } = installFakeWindow();
    await saveMcpEnv('srv-1', { API_KEY: 's3cr3t-value', OTHER: 'x' });
    expect(vault.get('mcp-env:srv-1')).toBe(
      JSON.stringify({ API_KEY: 's3cr3t-value', OTHER: 'x' }),
    );
    await expect(loadMcpEnv('srv-1')).resolves.toEqual({ API_KEY: 's3cr3t-value', OTHER: 'x' });
  });

  it('never writes secrets to localStorage', async () => {
    const { localStorage } = installFakeWindow();
    await saveMcpEnv('srv-1', { API_KEY: 's3cr3t-value' });
    expect(localStorage.setItem).not.toHaveBeenCalled();
    await expect(loadMcpEnv('srv-1')).resolves.toEqual({ API_KEY: 's3cr3t-value' });
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it('removes a legacy plaintext localStorage entry on access', async () => {
    const { localStorage } = installFakeWindow();
    await saveMcpEnv('srv-1', { API_KEY: 'v' });
    expect(localStorage.removeItem).toHaveBeenCalledWith('uptier-mcp-env:srv-1');
  });

  it('returns null for an unknown server and after delete', async () => {
    installFakeWindow();
    await expect(loadMcpEnv('nope')).resolves.toBeNull();
    await saveMcpEnv('srv-1', { API_KEY: 'v' });
    await expect(hasMcpEnv('srv-1')).resolves.toBe(true);
    await deleteMcpEnv('srv-1');
    await expect(loadMcpEnv('srv-1')).resolves.toBeNull();
    await expect(hasMcpEnv('srv-1')).resolves.toBe(false);
  });

  it('returns null when the desktop bridge is missing', async () => {
    vi.stubGlobal('window', {});
    await expect(loadMcpEnv('srv-1')).resolves.toBeNull();
    await expect(hasMcpEnv('srv-1')).resolves.toBe(false);
  });

  it('refuses to save when encryption is unavailable', async () => {
    installFakeWindow({ encryptionAvailable: false });
    await expect(saveMcpEnv('srv-1', { API_KEY: 'v' })).rejects.toThrow(
      MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE,
    );
    await expect(loadMcpEnv('srv-1')).resolves.toBeNull();
  });

  it('refuses to save when the desktop bridge is missing', async () => {
    vi.stubGlobal('window', {});
    await expect(saveMcpEnv('srv-1', { API_KEY: 'v' })).rejects.toThrow(
      MCP_ENV_ENCRYPTION_UNAVAILABLE_MESSAGE,
    );
  });

  it('stores an empty object when saving an empty env', async () => {
    const { vault } = installFakeWindow();
    await saveMcpEnv('srv-1', { API_KEY: 'v' });
    await saveMcpEnv('srv-1', {});
    expect(vault.get('mcp-env:srv-1')).toBe('{}');
    await expect(loadMcpEnv('srv-1')).resolves.toEqual({});
    await expect(hasMcpEnv('srv-1')).resolves.toBe(false);
  });

  it('reports whether secure env storage is available', () => {
    installFakeWindow({ encryptionAvailable: true });
    expect(isSecureEnvStorageAvailable()).toBe(true);
    vi.stubGlobal('window', { byoeApi: { isEncryptionAvailable: false } });
    expect(isSecureEnvStorageAvailable()).toBe(false);
  });

  it('rejects an invalid server id', async () => {
    installFakeWindow();
    await expect(saveMcpEnv('srv 1!', { A: 'b' })).rejects.toThrow('Invalid MCP server id.');
    await expect(loadMcpEnv('srv 1!')).rejects.toThrow('Invalid MCP server id.');
  });
});
