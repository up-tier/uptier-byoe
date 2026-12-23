import React from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import { canBeStrategyBroker, type BrokerConnectionConfig } from '../../core/types/broker.js';
import type { AccountSnapshot } from '../../core/types/portfolio.js';
import { ROBINHOOD_MCP_SERVER_ID } from '../../core/broker/mcpRegistry.js';

/**
 * One broker offered by the broker selector: a connected broker account
 * (or a snapshot whose account is no longer registered).
 */
export interface BrokerOption {
  /** Broker account id — the value stored in `activeBrokerId`. */
  id: string;
  /** Display name, e.g. "Alpaca" or "Robinhood". */
  name: string;
  /** Trading mode from the broker connection, when the broker declares one. */
  tradingMode?: 'paper' | 'live';
  /** True when a snapshot has been loaded for this broker. */
  hasSnapshot: boolean;
}

/**
 * Every broker the dashboard can show, in connection order: connected
 * broker accounts first (read-only data sources hold no account and are
 * never offered), then any snapshot whose account is no longer registered,
 * so an imported account stays selectable.
 */
export function getBrokerOptions(
  brokerAccounts: BrokerConnectionConfig[],
  snapshots: Record<string, AccountSnapshot>,
): BrokerOption[] {
  const options: BrokerOption[] = [];
  const seen = new Set<string>();
  for (const account of brokerAccounts) {
    if (!canBeStrategyBroker(account)) continue;
    seen.add(account.id);
    options.push({
      id: account.id,
      name: account.name,
      tradingMode: account.tradingMode,
      hasSnapshot: account.id in snapshots,
    });
  }
  for (const [id, snapshot] of Object.entries(snapshots)) {
    if (seen.has(id)) continue;
    options.push({ id, name: snapshot.brokerName || id, hasSnapshot: true });
  }
  return options;
}

/**
 * Unmistakable display label for a broker option, e.g. "Alpaca (Paper)"
 * or "Robinhood (Agentic)". The Robinhood MCP server is the Agentic
 * Trading endpoint, so it is labelled Agentic rather than Paper/Live.
 */
export function formatBrokerLabel(option: Pick<BrokerOption, 'id' | 'name' | 'tradingMode'>): string {
  if (option.tradingMode === 'paper') return `${option.name} (Paper)`;
  if (option.tradingMode === 'live') return `${option.name} (Live)`;
  if (option.id === ROBINHOOD_MCP_SERVER_ID) return `${option.name} (Agentic)`;
  return option.name;
}

/**
 * The broker option for the currently active broker, if it is offered by
 * the selector.
 *
 * The hook subscribes to the store slices this depends on, so views using
 * it re-render when the active broker or its snapshot changes. The values
 * themselves are read from the current store state rather than from the
 * subscribed slices: under static/server rendering zustand serves hook
 * subscriptions from the store's initial state, so the slices would name
 * the initial broker instead of the active one. Reading getState() here
 * keeps the rendered broker correct in both client and static rendering.
 */
export function useActiveBrokerOption(): BrokerOption | undefined {
  useByoeStore((s) => s.brokerAccounts);
  useByoeStore((s) => s.snapshots);
  useByoeStore((s) => s.activeBrokerId);
  const { brokerAccounts, snapshots, activeBrokerId } = useByoeStore.getState();
  return getBrokerOptions(brokerAccounts, snapshots).find((option) => option.id === activeBrokerId);
}

/**
 * Broker selector: a dropdown of every broker with a connected account,
 * showing which is active and switching the store's active broker (and
 * with it the dashboard, analytics, rebalance, orders, reconcile, drift and plan) on change. A broker
 * with no snapshot yet is still listed, and selecting it
 * shows the empty state rather than another broker's numbers.
 *
 * Pass `compact` to render only the dropdown itself, for the top bar,
 * which supplies its own Broker label.
 */
export const BrokerSelector: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  // Subscribe for re-renders (see useActiveBrokerOption) and read the
  // current store state at render time, so static/server rendering shows
  // the active broker instead of the store's initial broker.
  useByoeStore((s) => s.brokerAccounts);
  useByoeStore((s) => s.snapshots);
  useByoeStore((s) => s.activeBrokerId);
  const setActiveBroker = useByoeStore((s) => s.setActiveBroker);
  const { brokerAccounts, snapshots, activeBrokerId } = useByoeStore.getState();
  const options = getBrokerOptions(brokerAccounts, snapshots);
  if (options.length === 0) return null;
  const activeOption = options.find((option) => option.id === activeBrokerId);
  const select = (
    <select
      aria-label="Broker account"
      value={activeOption ? activeBrokerId : ''}
      onChange={(e) => setActiveBroker(e.target.value)}
      className={
        compact
          ? 'rounded-md border border-surface-border bg-surface-input px-2 py-1.5 text-xs font-medium text-text-primary'
          : 'px-2 py-1.5 rounded-lg border border-surface-border bg-surface-input text-sm text-text-primary'
      }
    >
      {!activeOption && <option value="">Select a broker</option>}
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {formatBrokerLabel(option)}
          </option>
      ))}
    </select>
  );
  if (compact) return select;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-sm text-text-muted">
        Broker
        {select}
      </label>
      {activeOption && !activeOption.hasSnapshot && (
        <span className="text-xs text-text-muted">
          No snapshot for {formatBrokerLabel(activeOption)} yet — refresh it from Broker Connections to load it.
        </span>
      )}
    </div>
  );
};
