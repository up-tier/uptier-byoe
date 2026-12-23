import { getStdioBridge } from '../core/broker/stdioBridge.js';

/**
 * True when the app is running as the packaged desktop app but the
 * Electron preload bridge is absent. The packaged app loads
 * dist/index.html from disk via loadFile, so window.location.protocol
 * is 'file:'; the intentional web preview runs over http(s) instead.
 * A missing bridge in the packaged app means preload.cjs failed to
 * load, so broker connections, stdio servers, and saving secrets
 * cannot work, so the app must fail loudly instead of letting the user
 * enter keys that will never save.
 */
export function isPackagedDesktopBridgeMissing(
  protocol: string | undefined,
  hasBridge: boolean,
): boolean {
  return protocol === 'file:' && !hasBridge;
}

/**
 * No-arg version for the app shell: reads the live window location and
 * bridge. Returns false when there is no window (tests), so it is safe
 * to call anywhere in the renderer.
 */
export function isDesktopBridgeMissing(): boolean {
  if (typeof window === 'undefined') return false;
  return isPackagedDesktopBridgeMissing(window.location.protocol, getStdioBridge() !== null);
}
