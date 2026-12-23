import React, { useState } from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { TermsAgreement } from '../components/TermsAgreement.js';
import { SliderField } from '../components/SliderField.js';
import { TERMS_LAST_UPDATED_DISPLAY, TERMS_VERSION, getTermsAcceptedAt } from '../terms.js';
import {
  Settings,
  Bell,
  Clock,
  Moon,
  Sun,
} from 'lucide-react';

export const SettingsView: React.FC = () => {
  const showToast = useByoeStore((s) => s.showToast);
  const driftSchedulerEnabled = useByoeStore((s) => s.driftSchedulerEnabled);
  const driftSchedulerFrequency = useByoeStore((s) => s.driftSchedulerFrequency);
  const marketHoursOnly = useByoeStore((s) => s.marketHoursOnly);
  const trayEnabled = useByoeStore((s) => s.trayEnabled);
  const theme = useByoeStore((s) => s.theme);
  const setTheme = useByoeStore((s) => s.setTheme);
  const updateSettings = useByoeStore((s) => s.updateSettings);
  const getActiveRecipe = useByoeStore((s) => s.getActiveRecipe);
  const driftThresholdPercent = useByoeStore((s) => s.driftThresholdPercent);
  const tickerInsideStatus = useByoeStore((s) => s.tickerInsideStatus);

  const setDefaultDriftThreshold = useByoeStore((s) => s.setDefaultDriftThreshold);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [showTerms, setShowTerms] = useState(false);
  const termsAcceptedAt = getTermsAcceptedAt();
  const termsAcceptedLabel =
    termsAcceptedAt !== null
      ? new Date(termsAcceptedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
      : null;

  const saveSetting = (patch: { driftSchedulerEnabled?: boolean; driftSchedulerFrequency?: 'daily' | 'weekly' | 'hourly'; marketHoursOnly?: boolean; trayEnabled?: boolean }) => {
    updateSettings(patch);
    setSavedAt(Date.now());
  };

  const handleTestNotification = () => {
    const activeRecipe = getActiveRecipe();
    const title = 'Uptier BYOE Drift Alert';
    const body = "Drift alert for " + (activeRecipe?.name ?? "your portfolio") + ": drift exceeded the " + driftThresholdPercent + "% threshold band.";
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body });
    } else if (typeof Notification !== 'undefined' && Notification.permission !== 'denied') {
      void Notification.requestPermission().then((permission) => {
        if (permission === 'granted') {
          new Notification(title, { body });
        } else {
          showToast(title, body);
        }
      });
    } else {
      showToast(title, body);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Title */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-xl bg-surface-elevated text-text-secondary border border-surface-border">
            <Settings className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-text-primary">Settings</h2>
            <p className="text-xs text-text-muted mt-0.5">
              Configure the appearance, drift threshold, background drift scan frequency and OS native toast notifications.
            </p>
            {savedAt !== null && (
              <p className="text-xs text-emerald-700 dark:text-emerald-400 mt-0.5">
                Settings saved at {new Date(savedAt).toLocaleTimeString()}.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Window Settings */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
        <div className="flex items-center space-x-2">
                                  <Settings className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                                  <h3 className="text-sm font-bold text-text-primary">Window</h3>
        </div>
        <div className="flex items-center space-x-2">
          <input
            type="checkbox"
            id="tray"
            checked={trayEnabled}
            onChange={(e) => saveSetting({ trayEnabled: e.target.checked })}
            className="accent-emerald-500 rounded"
          />
          <label htmlFor="tray" className="text-xs text-text-primary">
            Persist in OS System Tray when main window is closed
          </label>
        </div>
        <p className="text-xs text-text-muted">
          When this is off, closing the window quits the app.
        </p>
      </div>

      {/* Appearance (theme). Shown in the demo too; there the choice lives
          only in the browser's theme cache, since demo mode never persists
        app state. */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
        <div className="flex items-center space-x-2">
          {theme === 'dark' ? <Moon className="w-4 h-4 text-emerald-700 dark:text-emerald-400" /> : <Sun className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />}
          <h3 className="text-sm font-bold text-text-primary">Appearance</h3>
        </div>
        <p className="text-xs text-text-muted">
          Dark is the default theme. Every screen follows the theme you pick here (the header sun/moon
          button is the same setting), and the choice is saved with your other settings. In the demo the
          choice is kept only in this browser, since demo mode never saves anything.
        </p>
        <div className="grid grid-cols-2 gap-2 max-w-xs" role="group" aria-label="Colour theme">
          {(['dark', 'light'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setTheme(option)}
              aria-pressed={theme === option}
              className={`py-2 rounded-xl text-xs font-semibold capitalize border transition ${
                theme === option
                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-500/50'
                  : 'bg-surface-input border-surface-border text-text-muted hover:text-text-primary'
              }`}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      {/* Drift threshold */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
      <h3 className="text-sm font-bold text-text-primary">Drift threshold</h3>
      <p className="text-xs text-text-muted">
      The default threshold for every sleeve and recipe. A rebalance is only suggested when drift is over this
      threshold. Per-sleeve overrides still apply where set.
      </p>
      <SliderField
        label="Global drift threshold (pp)"
        value={driftThresholdPercent}
        min={0.5}
        max={100}
        step={0.5}
        unit="pp"
        hint="A rebalance is only suggested when drift is over this threshold. Default 5 pp."
        onChange={(pp) => setDefaultDriftThreshold(pp)}
        />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Drift threshold presets">
      <span className="text-xs text-text-muted">Quick picks:</span>
        {[1, 2, 5, 10].map((pp) => (
      <button
        key={pp}
        type="button"
        onClick={() => setDefaultDriftThreshold(pp)}
        aria-pressed={driftThresholdPercent === pp}
        className="rounded-full border border-surface-border bg-surface-card px-3 py-1 text-xs text-text-secondary hover:bg-surface-hover"
        >
        {pp} pp
      </button>
      ))}
      </div>
      </div                                                                                        >{/* Background Drift Scheduler Settings */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Clock className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <h3 className="text-sm font-bold text-text-primary">Background Drift Scan Scheduler</h3>
          </div>
          {driftSchedulerEnabled ? (
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/40 font-mono font-semibold">
              Background scan on
            </span>
          ) : (
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-surface-elevated text-text-secondary border border-surface-border font-mono font-semibold">
              Background scan off
            </span>
          )}
        </div>

        <p className="text-xs text-text-muted">
    When enabled, drift is checked on the schedule below while the app is open, and a notification fires only when action is needed. In the web preview, run a drift check from Smart Rebalance.
        </p>
        <div className="flex items-center space-x-2">
          <input
            type="checkbox"
            id="driftSchedulerEnabled"
            checked={driftSchedulerEnabled}
            onChange={(e) => saveSetting({ driftSchedulerEnabled: e.target.checked })}
            className="accent-emerald-500 rounded"
          />
          <label htmlFor="driftSchedulerEnabled" className="text-xs text-text-primary">
            Enable background drift scan
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="text-xs text-text-muted block mb-1.5 font-medium">Check Frequency</label>
            <div className="grid grid-cols-3 gap-2">
              {(['daily', 'weekly', 'hourly'] as const).map((freq) => (
                <button
                  key={freq}
                  onClick={() => saveSetting({ driftSchedulerFrequency: freq })}
                  className={`py-2 rounded-xl text-xs font-semibold capitalize border transition ${
                    driftSchedulerFrequency === freq
                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-500/50'
                      : 'bg-surface-input border-surface-border text-text-muted hover:text-text-primary'
                  }`}
                >
                  {freq}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3 pt-4 md:pt-0">
            <div className="flex items-center space-x-2">
              <input
                type="checkbox"
                id="marketHours"
                checked={marketHoursOnly}
                onChange={(e) => saveSetting({ marketHoursOnly: e.target.checked })}
                className="accent-emerald-500 rounded"
              />
              <label htmlFor="marketHours" className="text-xs text-text-primary">
                Scan only on market trading days (Mon–Fri 9:30 AM – 4:00 PM EST)
              </label>
            </div>
          </div>
        </div>

        <div className="pt-2 flex justify-start">
          <button
            onClick={handleTestNotification}
            className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-surface-elevated hover:bg-surface-hover text-text-secondary text-xs font-medium border border-surface-border transition"
          >
            <Bell className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
            <span>Test Native OS Toast Notification</span>
          </button>
        </div>
      </div>

      {/* Data sources: built-in, read-only, connected automatically.
          Separate from Broker Connections — these never trade. */}
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-3">
        <h3 className="text-sm font-bold text-text-primary">Data sources</h3>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-text-primary">
            TickerInside{' '}
            <span className="text-xs text-text-muted">
              ETF holdings data (read-only)
            </span>
          </p>
          <p
            className={
              tickerInsideStatus.state === 'connected'
                ? 'text-xs font-semibold text-emerald-700 dark:text-emerald-400'
                : tickerInsideStatus.state === 'error'
                  ? 'text-xs font-semibold text-amber-700 dark:text-amber-300'
                  : 'text-xs font-semibold text-text-muted'
            }
            role="status"
          >
            {tickerInsideStatus.state === 'connected'
              ? 'Connected'
              : tickerInsideStatus.state === 'connecting'
                ? 'Connecting…'
                : tickerInsideStatus.state === 'error'
                  ? 'Not connected — retrying automatically'
                  : 'Not connected'}
          </p>
        </div>
        <p className="text-xs text-text-muted">
          Connects automatically when BYOE starts — no sign-in and no setup.
          It only supplies ETF holdings (the Copy ETFs fallback); it has no
          account and no trading capability, and it is never used for
          orders or positions. Data is CC BY 4.0, credited to TickerInside
          where it is shown.
          {tickerInsideStatus.state === 'error' && tickerInsideStatus.lastError
            ? ` Last error: ${tickerInsideStatus.lastError}`
            : ''}
        </p>
      </div>

      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-3">
        <h3 className="text-sm font-bold text-text-primary flex items-center space-x-2">
          <span>Terms of Use</span>
        </h3>
        <p className="text-sm text-text-muted">
          You agreed to the uptier BYOE Terms of Use (Version {TERMS_VERSION}, last updated {TERMS_LAST_UPDATED_DISPLAY}) before using the app. In short: BYOE is a local-first tool, not investment advice; you trade at your own risk and are responsible for checking every order.
        </p>
        <p className="text-sm text-text-muted">
          {termsAcceptedLabel !== null ? 'Accepted on ' + termsAcceptedLabel + '.' : 'Acceptance has not been recorded on this device.'}
        </p>
        <button
          type="button"
          onClick={() => setShowTerms(true)}
          className="rounded-lg border border-surface-border px-4 py-2 text-sm font-semibold text-text-secondary transition hover:bg-surface-hover"
        >
          View Terms of Use
        </button>
      </div>
      {showTerms ? <TermsAgreement mode="view" onClose={() => setShowTerms(false)} /> : null}
    </div>
  );
};
