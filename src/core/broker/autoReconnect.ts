import type { BrokerConnectionConfig } from '../types/broker.js';

/**
 * How long one server's reconnect may take before it is abandoned and the
 * next server is tried. Reconnecting never blocks startup or other servers.
 */
export const AUTO_RECONNECT_TIMEOUT_MS = 30_000;

/**
 * Whether this server should reconnect automatically when the app starts.
 *
 * - An explicit `reconnectOnLaunch: false` opts out: a deliberate
 *   Disconnect sets it, and so does the "Reconnect on launch" checkbox on
 *   the server's card. It stays off until the user turns it back on, even
 *   across manual Connects.
 * - An explicit `true` opts in, even before the server's first connect.
 * - Unset defaults to on for servers that have connected before
 *   (lastConnected is set) - the servers that were connected when the app
 *   last ran - and off for servers that never connected.
 */
export function shouldAutoReconnect(server: BrokerConnectionConfig): boolean {
  if (server.reconnectOnLaunch !== undefined) return server.reconnectOnLaunch;
  return server.lastConnected !== undefined;
}

/**
 * Race a promise against a timeout. The underlying promise is not
 * cancelled - if it later resolves, its result is simply ignored - so
 * callers must tolerate a late completion (connecting a server twice is
 * harmless: the adapter reports the existing connection).
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
