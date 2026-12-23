import React from 'react';
import { useByoeStore } from '../../store/useByoeStore.js';
import type { RebalanceMode } from '../../../core/types/rebalance.js';
import { BrokerSelector } from '../BrokerSelector.js';

import { ThemeToggle } from '../ThemeToggle.js';
import { APP_VERSION } from '../../version.js';
import { ShieldCheck, AlertTriangle, CheckCircle2, CircleDashed } from 'lucide-react';

/* The desktop renderer loads dist/index.html via file://, so its logo path must stay relative; the /demo/ web build needs the Vite base prefix, or the path resolves to the site root. */ export function headerLogoSrc(baseUrl: string): string { return baseUrl === '/' ? 'uptier-logo-gradient.png' : `${baseUrl}uptier-logo-gradient.png`; } export const Header: React.FC = () => {
  const getActiveBrokerSnapshot = useByoeStore((s) => s.getActiveBrokerSnapshot);
  const getCalculatedPlan = useByoeStore((s) => s.getCalculatedPlan);
  const recipes = useByoeStore((s) => s.recipes);
  const activeRecipeId = useByoeStore((s) => s.activeRecipeId);
  const setActiveRecipe = useByoeStore((s) => s.setActiveRecipe);
  const rebalanceMode = useByoeStore((s) => s.rebalanceMode);
  const setRebalanceMode = useByoeStore((s) => s.setRebalanceMode);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);

  const snapshot = getActiveBrokerSnapshot();
  const plan = getCalculatedPlan();

  return (
    <header className="h-16 border-b border-surface-border bg-surface-card/60 backdrop-blur px-6 flex items-center justify-between z-10">
      {/* Brand & Recipe Title */}
      <div className="flex items-center space-x-4">
        <div className="flex items-center space-x-2.5">
          <img src={headerLogoSrc(import.meta.env.BASE_URL)} alt="Uptier logo" className="h-11 w-auto shrink-0" />
          <div className="leading-none">
            <div className="font-bold text-white tracking-tight text-[20px] leading-none">PTIER BYOE</div>
            <div className="mt-1 font-semibold text-white/90 text-[15px] leading-none">
              Bring Your Own ETF - Local-First v{APP_VERSION}
            </div>
          </div>
        </div>
      </div>
      {/* Middle Status Indicators */}
      <div className="flex items-center space-x-3">
        {/* Recipe dropdown: the single place to pick the active recipe */}
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          <span>Recipe</span>
          <select
            aria-label="Recipe"
            value={activeRecipeId}
            onChange={(e) => setActiveRecipe(e.target.value)}
            className="rounded-md border border-surface-border bg-surface-input px-2 py-1.5 text-xs font-medium text-text-primary"
          >
            {recipes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        {/* Drift Status Pill */}
        <button
          type="button"
          aria-label="Drift status - open Smart Rebalance"
          onClick={() => setActiveTab(plan ? 'rebalance' : 'brokers')}
          className={`flex items-center space-x-2 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition border ${
            !plan
              ? 'bg-surface-card/60 text-text-secondary border-surface-border hover:bg-surface-hover/60'
              : plan.isBalanced
                ? 'bg-emerald-100 text-emerald-800 border-emerald-300 hover:bg-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60 dark:hover:bg-emerald-900/40'
                : 'bg-amber-100 text-amber-800 border-amber-300 hover:bg-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60 dark:hover:bg-amber-900/40'
          }`}
        >
          {!plan ? (
            <>
              <CircleDashed className="w-3.5 h-3.5 text-text-muted" />
              <span>No account connected</span>
            </>
          ) : (
            <>
              {plan.isBalanced ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 animate-pulse" />
              )}
              <span>{plan.isBalanced ? 'Balanced' : 'Drift found'}</span>
            </>
          )}
        </button>
        {/* Rebalance strategy dropdown: the single place to pick the mode */}
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          <span>Strategy</span>
          <select
            aria-label="Rebalance strategy"
            value={rebalanceMode}
            onChange={(e) => setRebalanceMode(e.target.value as RebalanceMode)}
            className="rounded-md border border-surface-border bg-surface-input px-2 py-1.5 text-xs font-medium text-text-primary"
          >
            <option value="tax-smart">Tax-Smart (Inflow)</option>
            <option value="full">Full Rebalance</option>
            <option value="cash-flow-first">Cash-Flow-First</option>
          </select>
        </label>
        {/* Broker dropdown: the single place to pick the active broker */}
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          <span>Broker</span>
          <BrokerSelector compact />
        </label>
        </div>
      {/* Right Account & Security Status */}
      <div className="flex items-center space-x-4">
        <div className="text-right">
          <div className="text-xs font-semibold text-text-secondary">
            ${snapshot?.totalAccountValue?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        {/* Security Vault Indicator */}
        <div
          title="Local Hardware Keyring Active (Windows DPAPI / Keychain)"
          className="p-2 rounded-lg bg-surface-card/80 text-emerald-600 dark:text-emerald-400 border border-surface-border flex items-center justify-center cursor-default"
        >
          <ShieldCheck className="w-4 h-4" />
        </div>
        <ThemeToggle />
      </div>
    </header>
  );
};
