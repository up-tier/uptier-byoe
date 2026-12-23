/**
 * CLN-3 / SEC-5 (second review): mcpOAuthProvider.ts handles OAuth
 * tokens, client registration and the PKCE verifier, but sat at
 * 55.6% lines / 41.5% branches — its vault error paths and legacy
 * localStorage migrations were untested. These tests drive the
 * provider against a fake desktop bridge (in-memory vault) and a fake
 * localStorage, covering the branches a regression would hide in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OAuthClientInformation, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { McpOAuthProvider, getClientInfo } from '../src/core/security/mcpOAuthProvider.js';

const SERVER = 'https://broker.example.com/mcp';
const TOKENS_KEY = `mcp-tokens:${SERVER}`;
const CLIENT_KEY = `mcp-client:${SERVER}`;
const VERIFIER_KEY = `mcp-verifier:${SERVER}`;
const LEGACY_TOKENS_KEY = `uptier-mcp-tokens:${SERVER}`;
const LEGACY_CLIENT_KEY = `uptier-mcp-client:${SERVER}`;
const LEGACY_VERIFIER_KEY = `uptier-mcp-verifier:${SERVER}`;

const TOKENS: OAuthTokens = {
  access_token: 'access-123',
  token_type: 'Bearer',
  refresh_token: 'refresh-456',
} as OAuthTokens;

const CLIENT_INFO: OAuthClientInformation = {
  client_id: 'client-abc',
  client_name: 'uptier-byoe',
  redirect_uris: ['http://127.0.0.1:4321/callback'],
} as OAuthClientInformation;

interface FakeBridge {
  vault: Map<string, string>;
  failSet: boolean;
  failGet: boolean;
  loopbackPort: number;
  oauthCode: string;
  updatedStates: (string | null)[];
  openedUrls: string[];
  api: Record<string, unknown>;
}

function installBridge(): FakeBridge {
  const vault = new Map<string, string>();
  const bridge: FakeBridge = {
    vault,
    failSet: false,
    failGet: false,
    loopbackPort: 4321,
    oauthCode: 'auth-code-1',
    updatedStates: [],
    openedUrls: [],
    api: {},
  };
  bridge.api = {
    isEncryptionAvailable: true,
    secureVaultSet: async (key: string, value: string) => {
      if (bridge.failSet) throw new Error('keychain locked');
      vault.set(key, value);
    },
    secureVaultGet: async (key: string) => {
      if (bridge.failGet) throw new Error('keychain locked');
      return vault.get(key) ?? null;
    },
    secureVaultDelete: async (key: string) => { vault.delete(key); },
    startMcpOAuthLoopback: async (state: string | null) => {
      bridge.updatedStates.push(state);
      return { port: bridge.loopbackPort };
    },
    updateMcpOAuthState: async (state: string) => { bridge.updatedStates.push(state); },
    waitForOAuthCode: async () => bridge.oauthCode,
    openExternal: async (url: string) => { bridge.openedUrls.push(url); },
  };
  return bridge;
}

function installWindow(bridge?: FakeBridge): Map<string, string> {
  const backing = new Map<string, string>();
  const localStorageFake = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, String(value)); },
    removeItem: (key: string) => { backing.delete(key); },
  };
  vi.stubGlobal('window', {
    ...(bridge ? { byoeApi: bridge.api } : {}),
    localStorage: localStorageFake,
  } as unknown as Window & typeof globalThis);
  return backing;
}

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('McpOAuthProvider construction and metadata', () => {
  it('requires a server URL', () => {
    expect(() => new McpOAuthProvider('')).toThrow(/server URL is required/);
  });

  it('defaults the client name and omits scope unless given', () => {
    const plain = new McpOAuthProvider(SERVER);
    expect(plain.clientMetadata.client_name).toBe('uptier-byoe');
    expect(plain.clientMetadata).not.toHaveProperty('scope');
    const scoped = new McpOAuthProvider(SERVER, { clientName: 'custom', scope: 'trading' });
    expect(scoped.clientMetadata.client_name).toBe('custom');
    expect(scoped.clientMetadata.scope).toBe('trading');
    expect(scoped.clientInformation()).toBeUndefined();
  });
});

describe('prepare()', () => {
  it('throws a clear error without the desktop bridge', async () => {
    installWindow();
    const provider = new McpOAuthProvider(SERVER);
    await expect(provider.prepare()).rejects.toThrow(/only available in the desktop app/);
  });

  it('fixes the redirect URL to the loopback port the bridge reports', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.prepare();
    expect(provider.redirectUrl).toBe('http://127.0.0.1:4321/callback');
    expect(provider.clientMetadata.redirect_uris).toEqual(['http://127.0.0.1:4321/callback']);
  });
});

describe('redirectToAuthorization()', () => {
  it('hands the SDK state to the loopback, opens the URL, and captures the code', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.redirectToAuthorization(
      new URL('https://broker.example.com/authorize?client_id=x&state=state-9'),
    );
    expect(bridge.updatedStates).toEqual(['state-9']);
    expect(bridge.openedUrls).toHaveLength(1);
    expect(provider.pendingAuthorizationCode).toBe('auth-code-1');
  });

  it('skips the state handoff when the URL carries no state', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.redirectToAuthorization(new URL('https://broker.example.com/authorize'));
    expect(bridge.updatedStates).toEqual([]);
    expect(provider.pendingAuthorizationCode).toBe('auth-code-1');
  });

  it('throws when the loopback returns no code', async () => {
    const bridge = installBridge();
    bridge.oauthCode = '';
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await expect(
      provider.redirectToAuthorization(new URL('https://broker.example.com/authorize?state=s')),
    ).rejects.toThrow(/No authorization code was returned/);
    expect(provider.pendingAuthorizationCode).toBeUndefined();
  });
});

describe('token persistence', () => {
  it('saves tokens to the vault and restores them on a fresh provider', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveTokens(TOKENS);
    expect(JSON.parse(bridge.vault.get(TOKENS_KEY)!)).toEqual(TOKENS);
    expect(await provider.tokens()).toEqual(TOKENS);

    const fresh = new McpOAuthProvider(SERVER);
    expect(await fresh.tokens()).toBeUndefined();
    await fresh.restoreTokens();
    expect(await fresh.tokens()).toEqual(TOKENS);
  });

  it('keeps tokens in memory and logs when the vault write fails', async () => {
    const bridge = installBridge();
    bridge.failSet = true;
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveTokens(TOKENS);
    expect(await provider.tokens()).toEqual(TOKENS);
    expect(bridge.vault.has(TOKENS_KEY)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to save OAuth tokens'),
      expect.any(Error),
    );
  });

  it('without a bridge, tokens live in memory only and legacy entries are removed', async () => {
    const local = installWindow();
    local.set(LEGACY_TOKENS_KEY, '{"access_token":"old"}');
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveTokens(TOKENS);
    expect(await provider.tokens()).toEqual(TOKENS);
    expect(local.has(LEGACY_TOKENS_KEY)).toBe(false);
    // restoreTokens without a bridge is a no-op (nothing overwrites memory).
    await provider.restoreTokens();
    expect(await provider.tokens()).toEqual(TOKENS);
  });

  it('restoreTokens ignores empty, corrupt, and non-token vault values', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);

    await provider.restoreTokens(); // nothing stored
    expect(await provider.tokens()).toBeUndefined();

    bridge.vault.set(TOKENS_KEY, 'not json{');
    await provider.restoreTokens();
    expect(await provider.tokens()).toBeUndefined();

    bridge.vault.set(TOKENS_KEY, JSON.stringify(['access-123']));
    await provider.restoreTokens();
    expect(await provider.tokens()).toBeUndefined();

    bridge.vault.set(TOKENS_KEY, JSON.stringify({ access_token: 42 }));
    await provider.restoreTokens();
    expect(await provider.tokens()).toBeUndefined();

    bridge.failGet = true;
    await provider.restoreTokens();
    expect(await provider.tokens()).toBeUndefined();
  });
});

describe('client information persistence', () => {
  it('saves client information to the vault and deletes the legacy plaintext copy', async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    local.set(LEGACY_CLIENT_KEY, '{"client_id":"legacy"}');
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveClientInformation(CLIENT_INFO);
    expect(provider.clientInformation()).toEqual(CLIENT_INFO);
    expect(JSON.parse(bridge.vault.get(CLIENT_KEY)!)).toEqual(CLIENT_INFO);
    expect(local.has(LEGACY_CLIENT_KEY)).toBe(false);
  });

  it('logs and keeps the in-memory copy when the vault write fails', async () => {
    const bridge = installBridge();
    bridge.failSet = true;
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveClientInformation(CLIENT_INFO);
    expect(provider.clientInformation()).toEqual(CLIENT_INFO);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to save OAuth client information'),
      expect.any(Error),
    );
  });
});

describe('PKCE verifier', () => {
  it('saveCodeVerifier stores in the vault; codeVerifier reads it back', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveCodeVerifier('verifier-1');
    expect(bridge.vault.get(VERIFIER_KEY)).toBe('verifier-1');
    await expect(provider.codeVerifier()).resolves.toBe('verifier-1');
  });

  it('saveCodeVerifier refuses to run without the vault', async () => {
    installWindow();
    const provider = new McpOAuthProvider(SERVER);
    await expect(provider.saveCodeVerifier('v')).rejects.toThrow(/only be stored in the desktop app secure vault/);
  });

  it('codeVerifier throws when no verifier is stored anywhere', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = new McpOAuthProvider(SERVER);
    await expect(provider.codeVerifier()).rejects.toThrow(/No PKCE code verifier is stored/);
  });

  it('codeVerifier migrates a legacy plaintext verifier into the vault', async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    local.set(LEGACY_VERIFIER_KEY, 'legacy-verifier');
    const provider = new McpOAuthProvider(SERVER);
    await expect(provider.codeVerifier()).resolves.toBe('legacy-verifier');
    expect(bridge.vault.get(VERIFIER_KEY)).toBe('legacy-verifier');
    expect(local.has(LEGACY_VERIFIER_KEY)).toBe(false);
  });

  it('codeVerifier still returns the legacy verifier when migration fails', async () => {
    const bridge = installBridge();
    bridge.failSet = true;
    const local = installWindow(bridge);
    local.set(LEGACY_VERIFIER_KEY, 'legacy-verifier');
    const provider = new McpOAuthProvider(SERVER);
    await expect(provider.codeVerifier()).resolves.toBe('legacy-verifier');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to migrate the PKCE code verifier'),
      expect.any(Error),
    );
  });
});

describe('invalidateCredentials()', () => {
  async function seededProvider(_bridge: FakeBridge): Promise<McpOAuthProvider> {
    const provider = new McpOAuthProvider(SERVER);
    await provider.saveTokens(TOKENS);
    await provider.saveClientInformation(CLIENT_INFO);
    await provider.saveCodeVerifier('verifier-1');
    provider.pendingAuthorizationCode = 'code';
    return provider;
  }

  it("'tokens' clears only the token copy (memory + vault)", async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = await seededProvider(bridge);
    await provider.invalidateCredentials('tokens');
    expect(await provider.tokens()).toBeUndefined();
    expect(bridge.vault.has(TOKENS_KEY)).toBe(false);
    expect(provider.clientInformation()).toEqual(CLIENT_INFO);
    expect(bridge.vault.get(VERIFIER_KEY)).toBe('verifier-1');
  });

  it("'client' clears only the client information", async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    const provider = await seededProvider(bridge);
    local.set(LEGACY_CLIENT_KEY, '{"client_id":"legacy"}');
    await provider.invalidateCredentials('client');
    expect(provider.clientInformation()).toBeUndefined();
    expect(bridge.vault.has(CLIENT_KEY)).toBe(false);
    expect(local.has(LEGACY_CLIENT_KEY)).toBe(false);
    expect(await provider.tokens()).toEqual(TOKENS);
  });

  it("'verifier' clears the vault verifier, the legacy copy, and the pending code", async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    const provider = await seededProvider(bridge);
    local.set(LEGACY_VERIFIER_KEY, 'legacy');
    await provider.invalidateCredentials('verifier');
    expect(bridge.vault.has(VERIFIER_KEY)).toBe(false);
    expect(local.has(LEGACY_VERIFIER_KEY)).toBe(false);
    expect(provider.pendingAuthorizationCode).toBeUndefined();
    expect(await provider.tokens()).toEqual(TOKENS);
  });

  it("'all' clears everything, in memory and in the vault", async () => {
    const bridge = installBridge();
    installWindow(bridge);
    const provider = await seededProvider(bridge);
    await provider.invalidateCredentials('all');
    expect(await provider.tokens()).toBeUndefined();
    expect(provider.clientInformation()).toBeUndefined();
    expect(provider.pendingAuthorizationCode).toBeUndefined();
    expect(bridge.vault.size).toBe(0);
  });
});

describe('getClientInfo()', () => {
  it('returns the vault copy and deletes the legacy plaintext entry', async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    bridge.vault.set(CLIENT_KEY, JSON.stringify(CLIENT_INFO));
    local.set(LEGACY_CLIENT_KEY, '{"client_id":"legacy"}');
    await expect(getClientInfo(SERVER)).resolves.toEqual(CLIENT_INFO);
    expect(local.has(LEGACY_CLIENT_KEY)).toBe(false);
  });

  it('returns undefined for a non-record vault value and when the vault read fails', async () => {
    const bridge = installBridge();
    installWindow(bridge);
    bridge.vault.set(CLIENT_KEY, JSON.stringify(['nope']));
    await expect(getClientInfo(SERVER)).resolves.toBeUndefined();
    bridge.failGet = true;
    await expect(getClientInfo(SERVER)).resolves.toBeUndefined();
  });

  it('migrates a legacy plaintext client record into the vault on read', async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    local.set(LEGACY_CLIENT_KEY, JSON.stringify(CLIENT_INFO));
    await expect(getClientInfo(SERVER)).resolves.toEqual(CLIENT_INFO);
    expect(bridge.vault.get(CLIENT_KEY)).toBe(JSON.stringify(CLIENT_INFO));
    expect(local.has(LEGACY_CLIENT_KEY)).toBe(false);
  });

  it('returns undefined for corrupt legacy data and when nothing is stored', async () => {
    const bridge = installBridge();
    const local = installWindow(bridge);
    await expect(getClientInfo(SERVER)).resolves.toBeUndefined();
    local.set(LEGACY_CLIENT_KEY, 'not json{');
    await expect(getClientInfo(SERVER)).resolves.toBeUndefined();
    local.set(LEGACY_CLIENT_KEY, JSON.stringify(42));
    await expect(getClientInfo(SERVER)).resolves.toBeUndefined();
  });
});
