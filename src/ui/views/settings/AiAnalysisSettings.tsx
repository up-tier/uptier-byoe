import React, { useEffect, useState } from 'react';
import { useByoeStore } from '../../store/useByoeStore.js';
import {
  AI_PROVIDER_DEFAULT_MODELS,
  AI_PROVIDER_LABELS,
  type AiProviderId,
} from '../../../core/analysis/types.js';
import {
  deleteAiApiKey,
  hasAiApiKey,
  isAiKeyStorageAvailable,
  saveAiApiKey,
} from '../../../core/analysis/aiKeyStore.js';
import { isDemoMode } from '../../../core/demo.js';
import { DEFAULT_ANALYSIS_PROMPT } from '../../../core/analysis/aiProvider.js';
import { KeyRound, Sparkles } from 'lucide-react';

const PROVIDERS: AiProviderId[] = ['anthropic', 'openai', 'muse', 'ollama'];

/**
 * Settings > AI Analysis: bring-your-own-token configuration.
 * The API key is stored only in the OS secure vault; provider and
 * model choices persist in app settings. Nothing is sent anywhere
 * until the user runs an analysis, and then only to their provider.
 */
export const AiAnalysisSettings: React.FC = () => {
  const settings = useByoeStore((s) => s.aiAnalysisSettings);
  const setSettings = useByoeStore((s) => s.setAiAnalysisSettings);
  const [keyInput, setKeyInput] = useState('');
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  const effectivePrompt = promptDraft ?? settings.customPrompt ?? DEFAULT_ANALYSIS_PROMPT;
  const promptIsCustom = Boolean(settings.customPrompt?.trim());
  const promptDirty = promptDraft !== null && promptDraft !== (settings.customPrompt ?? DEFAULT_ANALYSIS_PROMPT);
  const [keySaved, setKeySaved] = useState<boolean | null>(null);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const demo = isDemoMode();
  const needsKey = settings.provider !== 'ollama';

  useEffect(() => {
    let cancelled = false;
    if (!needsKey) {
      setKeySaved(null);
      return;
    }
    hasAiApiKey(settings.provider)
      .then((saved) => {
        if (!cancelled) setKeySaved(saved);
      })
      .catch(() => {
        if (!cancelled) setKeySaved(false);
      });
    return () => {
      cancelled = true;
    };
  }, [settings.provider, needsKey]);

  const handleSaveKey = async () => {
    setMessage(null);
    try {
      await saveAiApiKey(settings.provider, keyInput);
      setKeyInput('');
      setKeySaved(true);
      setMessage({ kind: 'success', text: 'API key saved to the secure vault.' });
    } catch (err) {
      setMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not save the API key.',
      });
    }
  };

  const handleDeleteKey = async () => {
    await deleteAiApiKey(settings.provider);
    setKeySaved(false);
    setMessage({ kind: 'success', text: 'API key removed from the secure vault.' });
  };

  return (
    <div className="space-y-6">
      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-xl bg-purple-500/20 text-purple-600 dark:text-purple-400 border border-purple-500/30">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-text-primary">AI Analysis</h2>
            <p className="text-xs text-text-muted mt-0.5">
              Stock Analysis uses your own AI provider token. BYOE fetches filed financials from
              SEC EDGAR and sends them — plus your position in that stock, if you hold it — to the
              provider you choose, using your key. UpTier never sees your key or your reports.
            </p>
          </div>
        </div>
      </div>

      <div className="p-6 rounded-2xl bg-surface-card border border-surface-border space-y-4">
        <div>
          <label htmlFor="ai-provider" className="block text-sm font-medium text-text-secondary">
            Provider
          </label>
          <select
            id="ai-provider"
            value={settings.provider}
            disabled={demo}
            onChange={(e) => {
              const provider = e.target.value as AiProviderId;
              setSettings({ ...settings, provider, model: AI_PROVIDER_DEFAULT_MODELS[provider] });
            }}
            className="mt-1 w-full max-w-sm rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
          >
            {PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {AI_PROVIDER_LABELS[provider]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="ai-model" className="block text-sm font-medium text-text-secondary">
            Model
          </label>
          <input
            id="ai-model"
            value={settings.model}
            disabled={demo}
            onChange={(e) => setSettings({ ...settings, model: e.target.value })}
            className="mt-1 w-full max-w-sm rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
          />
          <p className="mt-1 text-[11px] text-text-muted">
            A deep report typically uses a few thousand tokens. You pay your provider directly —
            roughly a few cents to a few dimes per report on hosted models, free with Ollama.
          </p>
        </div>

        {settings.provider === 'ollama' ? (
          <div>
            <label htmlFor="ai-ollama-url" className="block text-sm font-medium text-text-secondary">
              Ollama server URL
            </label>
            <input
              id="ai-ollama-url"
              value={settings.ollamaUrl ?? 'http://localhost:11434'}
              disabled={demo}
              onChange={(e) => setSettings({ ...settings, ollamaUrl: e.target.value })}
              className="mt-1 w-full max-w-sm rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
            />
            <p className="mt-1 text-[11px] text-text-muted">
              Runs entirely on your machine — no key, nothing leaves the device. Pull the model
              first, e.g. <span className="font-mono">ollama pull {settings.model}</span>.
            </p>
          </div>
        ) : (
          <div>
            <label htmlFor="ai-api-key" className="text-sm font-medium text-text-secondary flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5" />
              {AI_PROVIDER_LABELS[settings.provider]} API key
            </label>
            {keySaved ? (
              <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
                A key is saved in the secure vault.
              </p>
            ) : null}
            <div className="mt-1 flex flex-wrap gap-2">
              <input
                id="ai-api-key"
                type="password"
                value={keyInput}
                disabled={demo}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder={keySaved ? 'Enter a new key to replace it' : 'Paste your API key'}
                className="w-full max-w-sm rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
              />
              <button
                type="button"
                disabled={demo || keyInput.trim() === ''}
                onClick={() => void handleSaveKey()}
                className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-emerald-700 disabled:opacity-50"
              >
                Save key
              </button>
              {keySaved ? (
                <button
                  type="button"
                  disabled={demo}
                  onClick={() => void handleDeleteKey()}
                  className="rounded border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50"
                >
                  Remove key
                </button>
              ) : null}
            </div>
            <p className="mt-1 text-[11px] text-text-muted">
              Stored only in your OS keychain vault — never in app state, backups, or logs.
              {!isAiKeyStorageAvailable() && !demo
                ? ' Secure storage is unavailable in this environment, so saving will refuse rather than store the key in the clear.'
                : ''}
            </p>
          </div>
        )}

        <div>
          <label htmlFor="ai-prompt" className="block text-sm font-medium text-text-secondary">
            Analysis prompt {promptIsCustom ? '(custom — saved)' : '(built-in default)'}
          </label>
          <textarea
            id="ai-prompt"
            value={effectivePrompt}
            disabled={demo}
            rows={8}
            onChange={(e) => setPromptDraft(e.target.value)}
            className="mt-1 w-full rounded border border-surface-border bg-surface-input px-2 py-1.5 text-sm text-text-primary"
          />
          <p className="mt-1 text-[11px] text-text-muted">
            This instruction is sent to your AI provider with every analysis. BYOE always appends
            the data block after it — filed financials, recent quarters, market summary, and your
            position context — so the model still works from filed numbers. Edit it to change the
            sections, depth, or style; the saved prompt is used for all future analyses.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={demo || !promptDirty}
              onClick={() => {
                const trimmed = effectivePrompt.trim();
                setSettings({
                  ...settings,
                  customPrompt:
                    trimmed === '' || trimmed === DEFAULT_ANALYSIS_PROMPT ? undefined : trimmed,
                });
                setPromptDraft(null);
                setMessage({ kind: 'success', text: 'Prompt saved. Future analyses will use it.' });
              }}
              className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-emerald-700 disabled:opacity-50"
            >
              Save prompt
            </button>
            {promptIsCustom || promptDirty ? (
              <button
                type="button"
                disabled={demo}
                onClick={() => {
                  setSettings({ ...settings, customPrompt: undefined });
                  setPromptDraft(null);
                  setMessage({ kind: 'success', text: 'Prompt reset to the built-in default.' });
                }}
                className="rounded border border-surface-border px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50"
              >
                Reset to default
              </button>
            ) : null}
          </div>
        </div>

        {demo ? (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Demo mode: AI settings are read-only here. Install BYOE and add your own token to run
            real analyses.
          </p>
        ) : null}
        {message ? (
          <p
            role={message.kind === 'error' ? 'alert' : 'status'}
            className={
              message.kind === 'error'
                ? 'text-xs font-medium text-red-700 dark:text-red-400'
                : 'text-xs text-emerald-600 dark:text-emerald-400'
            }
          >
            {message.text}
          </p>
        ) : null}
      </div>
    </div>
  );
};
