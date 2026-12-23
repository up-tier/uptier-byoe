import { describe, expect, it } from 'vitest';
import mainSource from '../electron/main.ts?raw';
import oauthProviderSource from '../src/core/security/mcpOAuthProvider.ts?raw';

// Regression test for the Robinhood OAuth flow: the preload exposes
// openExternal via ipcRenderer.invoke('byoe:open-external'), but main
// had no handler for it, so the invoke rejected with "No handler
// registered" and the provider, which voided the promise and never
// awaited the open, went on to wait forever for an authorization code
// that could never arrive. Main must handle the channel, and the
// provider must return and await the open so a failure throws.
describe('OAuth system-browser open (byoe:open-external)', () => {
  it('registers a byoe:open-external handler in main that opens http(s) URLs only', () => {
    expect(mainSource).toContain("ipcMain.handle('byoe:open-external'");
    expect(mainSource).toContain('await shell.openExternal(url);');
    expect(mainSource).toContain("url.startsWith('http://')");
    expect(mainSource).toContain("url.startsWith('https://')");
  });

  it('awaits the browser open in the OAuth provider instead of voiding it', () => {
    expect(oauthProviderSource).toContain('await this.openUrl(authorizationUrl.toString());');
    expect(oauthProviderSource).toContain('return byoeApi.openExternal(url);');
    expect(oauthProviderSource).not.toContain('void byoeApi.openExternal(url);');
    expect(oauthProviderSource).toContain('openUrl?: (url: string) => void | Promise<void>;');
    expect(oauthProviderSource).toContain('private readonly openUrl: (url: string) => void | Promise<void>;');
  });
});
