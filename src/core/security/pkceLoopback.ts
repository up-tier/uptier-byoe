import http from 'http';

/**
 * Escapes HTML special characters to prevent reflected XSS in loopback responses.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Spawns a local loopback HTTP server at 127.0.0.1 to securely intercept OAuth redirects.
 *
 * State verification is fail-closed: a callback is accepted only when
 * its state exactly matches the expected state. The listener may be
 * STARTED with a null expected state (the MCP SDK generates its state
 * after the listener starts, and hands it over via setExpectedState
 * before the authorization page opens) — but while the expected state
 * is still null, EVERY callback is rejected as a mismatch. A null state
 * never disables the check.
 */
export function startPkceLoopbackListener(expectedState: string | null): Promise<{
  port: number;
  waitForCode: () => Promise<string>;
  setExpectedState: (state: string) => void;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    let authCodePromiseResolve: (code: string) => void;
    let authCodePromiseReject: (err: Error) => void;

    const waitForCode = () =>
      new Promise<string>((res, rej) => {
        authCodePromiseResolve = res;
        authCodePromiseReject = rej;
      });

    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://${req.headers.host}`);
        if (reqUrl.pathname === '/callback' || reqUrl.pathname === '/') {
          const code = reqUrl.searchParams.get('code');
          const state = reqUrl.searchParams.get('state');
          const error = reqUrl.searchParams.get('error');

          if (error) {
            res.writeHead(400, { 'Content-Type': 'text/html' });
            res.end(`<h1>Authentication Failed</h1><p>${escapeHtml(error)}</p>`);
            authCodePromiseReject?.(new Error(`OAuth error: ${error}`));
            return;
          }

          if (state !== expectedState) {
            res.writeHead(400, { 'Content-Type': 'text/html' });
            res.end(`<h1>Authentication Error</h1><p>CSRF State mismatch</p>`);
            authCodePromiseReject?.(new Error('State mismatch'));
            return;
          }

          if (code) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(`
              <!DOCTYPE html>
              <html>
                <head>
                  <title>Uptier BYOE - Connected</title>
                  <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
                    .card { background: #1e293b; padding: 2.5rem; border-radius: 1rem; border: 1px solid #334155; text-align: center; max-width: 420px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5); }
                    .icon { color: #22c55e; font-size: 3rem; margin-bottom: 1rem; }
                    h2 { margin: 0 0 0.5rem 0; color: #f8fafc; font-size: 1.5rem; }
                    p { color: #94a3b8; font-size: 0.95rem; line-height: 1.5; margin: 0; }
                  </style>
                </head>
                <body>
                  <div class="card">
                    <div class="icon">✓</div>
                    <h2>Broker Connected Securely</h2>
                    <p>Authorization complete. Your tokens are encrypted with hardware-grade keys locally. You may close this tab.</p>
                  </div>
                </body>
              </html>
            `);
            authCodePromiseResolve?.(code);
            return;
          }
        }

        res.writeHead(404);
        res.end();
      } catch (err: any) {
        authCodePromiseReject?.(err);
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as any;
      resolve({
        port: address.port, setExpectedState: (state: string) => {
          if (typeof state !== 'string' || state.length === 0) {
            throw new Error('OAuth state must be a non-empty string.');
          }
          expectedState = state;
        },
        waitForCode,
        close: () => server.close(),
      });
    });

    server.on('error', (err) => {
      reject(err);
    });
  });
}
