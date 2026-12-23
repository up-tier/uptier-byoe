// Blocking full-screen warning for the packaged desktop app when its
// preload bridge (window.byoeApi) failed to load. In that state broker
// connections, stdio MCP servers, and saving secrets cannot work, so
// the app refuses to render the normal UI at all — the user must not
// enter API keys that could never be saved. The intentional web preview
// (http/https) never reaches this screen; see desktopBridge.ts.
export function DesktopBridgeMissing() {
  const handleQuit = () => {
    // The bridge is missing by definition here, so quitApp is normally
    // unavailable; try it first anyway, then fall back to closing the
    // window (which main may hide to the tray instead of quitting —
    // see the note below).
    const byoeApi = (
      window as unknown as { byoeApi?: { quitApp?: () => void | Promise<void> } }
    ).byoeApi;
    if (byoeApi?.quitApp) {
      void byoeApi.quitApp();
    } else {
      window.close();
    }
  };

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-surface-dark p-6 text-text-primary">
      <div role="alert" className="w-full max-w-lg rounded-lg bg-surface-card p-6 shadow-xl dark:bg-surface-dark">
        <h1 className="text-lg font-semibold">Desktop bridge failed to load</h1>
        <p className="mt-3 text-sm text-text-secondary">
          Uptier BYOE is running as the installed desktop app, but its desktop bridge (preload.cjs) did not load,
          so window.byoeApi is missing. Broker connections, stdio MCP servers, and saving secrets will not work.
          Do not enter any API keys — they cannot be saved.
        </p>
        <p className="mt-3 text-sm text-text-secondary">
          Quit the app and start it again, or retry loading the bridge. If the app does not close, right-click
          the Uptier BYOE tray icon and choose Exit.
        </p>
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={handleQuit}
            className="rounded bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
          >
            Quit app
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded border border-surface-border px-4 py-2 text-sm"
          >
            Retry
          </button>
        </div>
      </div>
    </div>
  );
}
