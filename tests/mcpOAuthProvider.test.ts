import { describe, expect, it, vi } from 'vitest';
import { McpOAuthProvider } from '../src/core/security/mcpOAuthProvider.js';

describe('McpOAuthProvider allowInteractiveAuth', () => {
  it('refuses to open a browser sign-in when interactive auth is disallowed', async () => {
    const openUrl = vi.fn();
    const provider = new McpOAuthProvider('https://agent.robinhood.com/mcp/trading', {
      allowInteractiveAuth: false,
      openUrl,
    });
    await expect(
      provider.redirectToAuthorization(
        new URL('https://agent.robinhood.com/oauth/authorize?client_id=uptier-byoe'),
      ),
    ).rejects.toThrow(/Interactive OAuth sign-in is required/);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('still opens the authorization URL when interactive auth is allowed', async () => {
    // With interactive auth allowed, the provider proceeds past the guard
    // and opens the authorization URL. There is no loopback listener in
    // this environment, so no code comes back and the redirect fails after
    // the browser step - the openUrl call is the behaviour under test.
    const openUrl = vi.fn();
    const provider = new McpOAuthProvider('https://agent.robinhood.com/mcp/trading', {
      openUrl,
    });
    await expect(
      provider.redirectToAuthorization(
        new URL('https://agent.robinhood.com/oauth/authorize?client_id=uptier-byoe'),
      ),
    ).rejects.toThrow(/No authorization code was returned/);
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl.mock.calls[0]?.[0]).toContain('https://agent.robinhood.com/oauth/authorize');
  });
});
