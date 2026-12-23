import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformation,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';

/**
 * OAuth provider for MCP servers, wired to the SDK's `auth()` flow.
 *
 * Verified against the live Robinhood authorization-server metadata
 * (2026-11-23): authorization_endpoint https://robinhood.com/oauth,
 * token_endpoint https://api.robinhood.com/oauth2/token/,
 * code_challenge_methods_supported ["S256"], grant_types
 * ["authorization_code", "refresh_token"], token_endpoint_auth_methods
 * ["none"] — a public client, so the SDK does dynamic client
 * registration (RFC 7591) and PKCE (S256) and no client secret is used.
 *
 * Flow: the adapter calls `prepare()` first, which starts the Electron
 * loopback listener (see electron/main.ts `byoe:start-mcp-oauth-loopback`)
 * and fixes `redirectUrl` to http://127.0.0.1:<port>/callback. The SDK
 * then generates the PKCE verifier/state itself; `redirectToAuthorization`
 * extracts that state from the authorization URL and hands it to the
 * loopback listener (via `updateMcpOAuthState`) before opening
 * Robinhood's sign-in page in the user's browser (via shell.openExternal,
 * never as an Electron window), and blocks until the loopback receives
 * the authorization code — verifying the state matches — which the
 * adapter then hands back to `auth()` as `authorizationCode`. Tokens are
 * kept in memory and persisted only in the main-process secure vault
 * (named key `mcp-tokens:<serverUrl>`, Electron safeStorage) — never in
 * plaintext or base64 localStorage. OAuth client information and the
 * PKCE code verifier live in the vault too (`mcp-client:<serverUrl>`,
 * `mcp-verifier:<serverUrl>`): the client-information object can carry
 * a `client_secret` when a server returns one, and the verifier is the
 * secret half of PKCE, so neither belongs in plaintext localStorage.
 * Legacy localStorage entries for both are migrated into the vault on
 * first read and deleted, the same treatment legacy token keys get.
 *
 * Outside the Electron app there is no loopback listener, so `prepare()`
 * throws a clear error instead of pretending sign-in works.
 */
interface ByoeApiBridge {
  isEncryptionAvailable: boolean;
  secureVaultSet: (key: string, value: string) => Promise<void>;
  secureVaultGet: (key: string) => Promise<string | null>;
  secureVaultDelete: (key: string) => Promise<void>;
  startMcpOAuthLoopback: (state: string | null) => Promise<{ port: number }>;
  updateMcpOAuthState: (state: string) => Promise<void>;
  waitForOAuthCode: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;
}

function getByoeApi(): ByoeApiBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { byoeApi?: ByoeApiBridge }).byoeApi;
}

export interface McpOAuthProviderOptions {
  clientName?: string;
  scope?: string;
  /** Open the authorization URL (defaults to the system browser). */
  /**
   * Whether the provider may open the browser for an interactive sign-in.
   * Defaults to true. Auto-reconnect passes false so a launch never opens
   * a sign-in page: without stored tokens the connect simply fails and
   * the server is left for a manual Connect.
   */
  allowInteractiveAuth?: boolean;
  openUrl?: (url: string) => void | Promise<void>;
}

function tokensKey(serverUrl: string): string {
  return `mcp-tokens:${serverUrl}`;
}

function clientVaultKey(serverUrl: string): string {
  return `mcp-client:${serverUrl}`;
}

function verifierVaultKey(serverUrl: string): string {
  return `mcp-verifier:${serverUrl}`;
}

/** Legacy plaintext localStorage keys (pre-vault storage). Read once for migration, then deleted. */
function legacyVerifierKey(serverUrl: string): string {
  return 'uptier-mcp-verifier:' + serverUrl;
}

function legacyClientKey(serverUrl: string): string {
  return `uptier-mcp-client:${serverUrl}`;
}

const LEGACY_TOKENS_PREFIX = 'uptier-mcp-tokens:';

function readLegacyLocalStorage(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Legacy cleanup is best effort.
  }
  return null;
}

function removeLegacyLocalStorage(key: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Legacy cleanup is best effort.
  }
}

function removeLegacyTokenEntry(serverUrl: string): void {
  removeLegacyLocalStorage(`${LEGACY_TOKENS_PREFIX}${serverUrl}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class McpOAuthProvider implements OAuthClientProvider {
  private readonly serverUrl: string;
  private readonly clientName: string;
  private readonly scope: string | undefined;
  private readonly openUrl: (url: string) => void | Promise<void>;
  private readonly allowInteractiveAuth: boolean;

  readonly redirectUrl: string = '';
  readonly clientMetadata: OAuthClientMetadata;

  private clientInfoValue: OAuthClientInformation | undefined;
  private tokensValue: OAuthTokens | undefined;
  /** The authorization code captured by redirectToAuthorization; the adapter reads it after auth() returns REDIRECT and hands it back to auth(). */
  pendingAuthorizationCode?: string;

  constructor(serverUrl: string, options: McpOAuthProviderOptions = {}) {
    if (!serverUrl || typeof serverUrl !== 'string') {
      throw new Error('MCP server URL is required for OAuth.');
    }
    this.serverUrl = serverUrl;
    this.clientName = options.clientName || 'uptier-byoe';
    this.scope = options.scope;
    this.allowInteractiveAuth = options.allowInteractiveAuth ?? true;
    this.openUrl =
      options.openUrl ??
      ((url: string) => {
        const byoeApi = getByoeApi();
        if (byoeApi?.openExternal) {
          return byoeApi.openExternal(url);
        } else if (typeof window !== 'undefined') {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      });
    this.clientMetadata = {
      redirect_uris: [],
      client_name: this.clientName,
      ...(this.scope ? { scope: this.scope } : {}),
    };
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.clientInfoValue;
  }

  async prepare(): Promise<void> {
    const byoeApi = getByoeApi();
    if (!byoeApi) {
      throw new Error(
        'MCP OAuth sign-in is only available in the desktop app: the loopback listener that receives the authorization code is missing. This desktop preview does not support OAuth sign-in.',
      );
    }
    const { port } = await byoeApi.startMcpOAuthLoopback(null);
    const url = `http://127.0.0.1:${port}/callback`;
    (this as { redirectUrl: string }).redirectUrl = url;
    this.clientMetadata.redirect_uris = [url];
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    if (!this.allowInteractiveAuth) {
      throw new Error(
        'Interactive OAuth sign-in is required for this server. Connect it manually from Broker Connections.',
      );
    }
    const byoeApi = getByoeApi();
    // The SDK generates the PKCE state; verify it at the loopback by
    // handing it to the listener before the user is sent to the
    // authorization page. Without this, any redirect to the loopback
    // with a code would be accepted.
    const state = authorizationUrl.searchParams.get('state');
    if (byoeApi?.updateMcpOAuthState && state) {
      await byoeApi.updateMcpOAuthState(state);
    }
    await this.openUrl(authorizationUrl.toString());
    const code = await byoeApi?.waitForOAuthCode();
    if (!code) throw new Error('No authorization code was returned.');
    // The adapter reads this after auth() returns REDIRECT and hands it back to auth().
    this.pendingAuthorizationCode = code;
  }


  async tokens(): Promise<OAuthTokens | undefined> {
    return this.tokensValue;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    this.tokensValue = tokens;
    const byoeApi = getByoeApi();
    removeLegacyTokenEntry(this.serverUrl);
    if (byoeApi) {
      try {
        await byoeApi.secureVaultSet(tokensKey(this.serverUrl), JSON.stringify(tokens));
      } catch (error) {
        // Never silent: the in-memory copy keeps this session working,
        // but the user/developer must be able to learn that the tokens
        // will not survive a restart (previously this failure was
        // swallowed with .catch(() => undefined)).
        console.error(
          '[byoe] Failed to save OAuth tokens to the secure vault; this sign-in will not survive an app restart.',
          error,
        );
      }
    }
  }

  async restoreTokens(): Promise<void> {
    const byoeApi = getByoeApi();
    removeLegacyTokenEntry(this.serverUrl);
    if (!byoeApi) return;
    try {
      const saved = await byoeApi.secureVaultGet(tokensKey(this.serverUrl));
      if (!saved) return;
      const parsed: unknown = JSON.parse(saved);
      if (isRecord(parsed) && typeof parsed.access_token === 'string') {
        this.tokensValue = parsed as OAuthTokens;
      }
    } catch {
      this.tokensValue = undefined;
    }
  }

  async saveClientInformation(clientInformation: OAuthClientInformation): Promise<void> {
    this.clientInfoValue = clientInformation;
    // Stored in the secure vault, not localStorage: the object can
    // carry a client_secret when a server returns one. Any legacy
    // localStorage copy is deleted, never read back from here.
    removeLegacyLocalStorage(legacyClientKey(this.serverUrl));
    const byoeApi = getByoeApi();
    if (byoeApi) {
      try {
        await byoeApi.secureVaultSet(clientVaultKey(this.serverUrl), JSON.stringify(clientInformation));
      } catch (error) {
        console.error(
          '[byoe] Failed to save OAuth client information to the secure vault; the client will be re-registered on the next sign-in.',
          error,
        );
      }
    }
  }

  /** The PKCE verifier for this sign-in attempt. Ephemeral; removed by invalidateCredentials('verifier'). */
  async codeVerifier(): Promise<string> {
    // Legacy migration first: a verifier saved by an older build sits in
    // plaintext localStorage — move it into the vault and delete the
    // plaintext copy, then use it for this exchange.
    const legacy = readLegacyLocalStorage(legacyVerifierKey(this.serverUrl));
    if (legacy) {
      removeLegacyLocalStorage(legacyVerifierKey(this.serverUrl));
      const byoeApi = getByoeApi();
      if (byoeApi) {
        try {
          await byoeApi.secureVaultSet(verifierVaultKey(this.serverUrl), legacy);
        } catch (error) {
          console.error('[byoe] Failed to migrate the PKCE code verifier to the secure vault.', error);
        }
      }
      return legacy;
    }
    const byoeApi = getByoeApi();
    const verifier = byoeApi ? await byoeApi.secureVaultGet(verifierVaultKey(this.serverUrl)) : null;
    if (!verifier) {
      throw new Error('No PKCE code verifier is stored for this sign-in attempt; the token exchange cannot proceed without PKCE.');
    }
    return verifier;
  }

  async saveCodeVerifier(verifier: string): Promise<void> {
    removeLegacyLocalStorage(legacyVerifierKey(this.serverUrl));
    const byoeApi = getByoeApi();
    if (!byoeApi) {
      // Without the vault there is nowhere safe to keep the verifier;
      // fail now instead of proceeding toward an exchange without PKCE.
      throw new Error('The PKCE code verifier can only be stored in the desktop app secure vault.');
    }
    await byoeApi.secureVaultSet(verifierVaultKey(this.serverUrl), verifier);
  }

  async invalidateCredentials(scope: 'all' | 'tokens' | 'client' | 'verifier'): Promise<void> {
  switch (scope) {
      case 'all':
        this.tokensValue = undefined;
        this.clientInfoValue = undefined;
        this.pendingAuthorizationCode = undefined;
        break;
      case 'tokens':
        this.tokensValue = undefined;
        break;
      case 'client':
        this.clientInfoValue = undefined;
        break;
      case 'verifier':
        removeLegacyLocalStorage(legacyVerifierKey(this.serverUrl));
        this.pendingAuthorizationCode = undefined;
        break;
    }
    const byoeApi = getByoeApi();
    if (byoeApi && (scope === 'all' || scope === 'tokens')) {
      await byoeApi.secureVaultDelete(tokensKey(this.serverUrl));
    }
    if (byoeApi && (scope === 'all' || scope === 'verifier')) {
      await byoeApi.secureVaultDelete(verifierVaultKey(this.serverUrl));
    }
    if (scope === 'all' || scope === 'client') {
      removeLegacyLocalStorage(legacyClientKey(this.serverUrl));
      if (byoeApi) {
        await byoeApi.secureVaultDelete(clientVaultKey(this.serverUrl));
      }
    }
  }
}

/**
 * Load the stored OAuth client information for a server, from the
 * secure vault. A legacy plaintext localStorage copy (from an older
 * build) is migrated into the vault on this read and deleted.
 */
export async function getClientInfo(serverUrl: string): Promise<OAuthClientInformation | undefined> {
  const byoeApi = getByoeApi();
  if (byoeApi) {
    try {
      const saved = await byoeApi.secureVaultGet(clientVaultKey(serverUrl));
      if (saved) {
        removeLegacyLocalStorage(legacyClientKey(serverUrl));
        const parsed: unknown = JSON.parse(saved);
        return isRecord(parsed) ? (parsed as OAuthClientInformation) : undefined;
      }
    } catch {
      return undefined;
    }
  }
  const legacy = readLegacyLocalStorage(legacyClientKey(serverUrl));
  if (!legacy) return undefined;
  removeLegacyLocalStorage(legacyClientKey(serverUrl));
  try {
    const parsed: unknown = JSON.parse(legacy);
    if (!isRecord(parsed)) return undefined;
    if (byoeApi) {
      try {
        await byoeApi.secureVaultSet(clientVaultKey(serverUrl), legacy);
      } catch (error) {
        console.error('[byoe] Failed to migrate OAuth client information to the secure vault.', error);
      }
    }
    return parsed as OAuthClientInformation;
  } catch {
    return undefined;
  }
}
