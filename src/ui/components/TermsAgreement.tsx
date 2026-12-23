import React, { useState } from 'react';
import {
  TERMS_AGREEMENT,
  TERMS_INTRO,
  TERMS_LAST_UPDATED_DISPLAY,
  TERMS_SECTIONS,
  TERMS_VERSION,
  getTermsAcceptedAt,
} from '../terms.js';

interface TermsAgreementProps {
  mode: 'first-run' | 'view';
  onAccept?: () => void;
  onClose?: () => void;
}

/**
 * Terms of Use agreement screen.
 *
 * First run: a full-screen gate shown before the app can be used. The
 * "I agree and continue" button stays disabled until the checkbox is ticked.
 * View mode: the same text, reachable later from Settings, showing when the
 * terms were accepted.
 */
export const TermsAgreement: React.FC<TermsAgreementProps> = ({ mode, onAccept, onClose }) => {
  const [agreed, setAgreed] = useState(false);
  const acceptedAt = mode === 'view' ? getTermsAcceptedAt() : null;
  const acceptedLabel =
    acceptedAt !== null
      ? new Date(acceptedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
      : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-surface-border bg-surface-card shadow-xl">
        <div className="border-b border-surface-border px-6 py-4">
          <h2 className="text-lg font-bold text-white">Terms of Use</h2>
          <p className="mt-1 text-xs text-text-muted">
            uptier BYOE - Version {TERMS_VERSION} - Last updated {TERMS_LAST_UPDATED_DISPLAY}
          </p>
        </div>
        <div className="space-y-4 overflow-y-auto px-6 py-4">
          <p className="text-sm text-text-secondary">{TERMS_INTRO}</p>
          {TERMS_SECTIONS.map((section) => (
            <section key={section.heading}>
              <h3 className="text-sm font-semibold text-white">{section.heading}</h3>
              <p className="mt-1 text-sm text-text-secondary">{section.body}</p>
            </section>
          ))}
          <p className="text-sm font-medium text-text-secondary">{TERMS_AGREEMENT}</p>
        </div>
        <div className="border-t border-surface-border px-6 py-4">
          {mode === 'first-run' ? (
            <>
              <label className="flex cursor-pointer items-start gap-2 text-sm text-text-secondary">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => setAgreed(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-blue-500"
                />
                <span>I have read and agree to the Terms of Use.</span>
              </label>
              <button
                type="button"
                disabled={!agreed}
                onClick={onAccept}
                className="mt-4 w-full rounded-lg border border-blue-500/30 bg-blue-500/20 px-4 py-2 text-sm font-semibold text-blue-700 dark:text-blue-300 transition hover:bg-blue-500/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                I agree and continue
              </button>
            </>
          ) : (
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-text-muted">
                {acceptedLabel !== null ? 'Accepted on ' + acceptedLabel + '.' : 'These terms were accepted on this device.'}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="shrink-0 rounded-lg border border-surface-border px-4 py-2 text-sm font-semibold text-text-secondary transition hover:bg-surface-hover"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};