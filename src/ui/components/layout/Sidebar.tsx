import React, { useEffect, useState } from 'react';
import { useByoeStore } from '../../store/useByoeStore.js';
import { isWorkingOrder } from '../../../core/orders/orderLifecycle.js';
import {
  LayoutDashboard,
  Sliders,
PieChart,
  ReceiptText,
  Database,
  Link2,
  Scale,
  GitCompareArrows,
  Settings,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListOrdered,
  TrendingDown,
  Sparkles,
} from 'lucide-react';

interface NavItem {
  id: 'dashboard' | 'recipes' | 'brokers' | 'rebalance' | 'orders' | 'reconcile'  | 'analytics' | 'stock-analysis' | 'tax' | 'tax-harvest' | 'settings' | 'data-exports' | 'ai-settings';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  badgeColor?: string;
}

export const Sidebar: React.FC = () => {
  const activeTab = useByoeStore((s) => s.activeTab);
  const setActiveTab = useByoeStore((s) => s.setActiveTab);
  const getCalculatedPlan = useByoeStore((s) => s.getCalculatedPlan);
  const orders = useByoeStore((s) => s.orders);
  const plan = getCalculatedPlan();
  const workingOrderCount = orders.filter((order) => isWorkingOrder(order)).length;
  const tlhProposals = useByoeStore((s) => s.tlhProposals);
  const [collapsed, setCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(activeTab === 'settings' || activeTab === 'brokers' || activeTab === 'data-exports' || activeTab === 'ai-settings');

  useEffect(() => {
    if (activeTab === 'settings' || activeTab === 'brokers' || activeTab === 'data-exports' || activeTab === 'ai-settings') {
      setSettingsOpen(true);
    }
  }, [activeTab]);

  const navItems: NavItem[] = [
    { id: 'dashboard', label: 'Portfolio Dashboard', icon: LayoutDashboard },
    { id: 'recipes', label: 'Recipe Studio', icon: Sliders },
    {
      id: 'rebalance',
      label: 'Smart Rebalance',
      icon: Scale,
      badge: plan && plan.trades.length > 0 ? `${plan.trades.length}` : undefined,
      badgeColor: plan && !plan.isBalanced ? 'bg-amber-500 text-slate-950 font-bold' : 'bg-surface-card text-text-secondary',
    },
    {
      id: 'orders',
      label: 'Orders',
      icon: ListOrdered,
      badge: workingOrderCount > 0 ? `${workingOrderCount}` : undefined,
      badgeColor: 'bg-sky-500/20 text-sky-300',
    },
    {
      id: 'reconcile',
      label: 'Reconcile',
      icon: GitCompareArrows,
    },
    { id: 'analytics', label: 'Analytics', icon: PieChart },
    { id: 'stock-analysis', label: 'Stock Analysis', icon: Sparkles },
    { id: 'tax', label: 'Tax Report', icon: ReceiptText },
    {
      id: 'tax-harvest',
      label: 'Tax-Loss Harvest',
      icon: TrendingDown,
      badge: tlhProposals.length > 0 ? `${tlhProposals.length}` : undefined,
      badgeColor: 'bg-amber-500 text-slate-950 font-bold',
    },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <aside className={`${collapsed ? "w-16" : "w-64"} border-r border-surface-border bg-surface-dark/95 flex flex-col justify-between p-4 select-none shrink-0`}>
      <div className="space-y-6">
        <button type="button" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} className="mb-2 flex w-full items-center justify-center rounded-lg border border-surface-border p-2 text-text-secondary hover:bg-surface-hover">{collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}</button>
        {/* Navigation list */}
        <nav className="space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === 'settings' ? activeTab === 'settings' || activeTab === 'brokers' || activeTab === 'data-exports' || activeTab === 'ai-settings' : activeTab === item.id;

            const navButton = (
              <button
                key={item.id}
                aria-current={activeTab === item.id ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`${item.id === 'settings' ? 'flex-1 min-w-0' : 'w-full'} flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium transition-all ${
                  isActive
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 shadow-sm'
                    : 'text-text-muted hover:text-text-primary hover:bg-surface-hover border border-transparent'
                }`}
              >
                <div className="flex items-center space-x-3">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-text-muted'}`} />
                  {!collapsed && <span>{item.label}</span>}
                </div>

                {!collapsed && item.badge ? (
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full ${item.badgeColor} font-mono`}
                  >
                    {item.badge}
                  </span>
                ) : (
                  isActive && item.id !== 'settings' && <ChevronRight className="w-3.5 h-3.5 text-emerald-400/60" />
                )}
              </button>
            );

            if (item.id !== 'settings') {
              return navButton;
            }

            return (
              <div key={item.id}>
                <div className="flex items-center gap-1">
                  {navButton}
                  {!collapsed && (
                    <button
                      type="button"
                      onClick={() => setSettingsOpen((open) => !open)}
                      aria-label={settingsOpen ? 'Collapse Settings submenu' : 'Expand Settings submenu'}
                      aria-expanded={settingsOpen}
                      className="shrink-0 rounded-lg p-2 text-text-muted hover:bg-surface-hover hover:text-text-primary"
                    >
                      {settingsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
                {settingsOpen && !collapsed && (
                  <div className="ml-4 mt-1 border-l border-surface-border pl-3">
                    <button
                      type="button"
                      aria-current={activeTab === 'brokers' ? 'page' : undefined}
                      onClick={() => setActiveTab('brokers')}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                        activeTab === 'brokers'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                          : 'text-text-muted hover:text-text-primary hover:bg-surface-hover border border-transparent'
                      }`}
                    >
                      <Link2 className={`w-3.5 h-3.5 ${activeTab === 'brokers' ? 'text-emerald-600 dark:text-emerald-400' : 'text-text-muted'}`} />
                      <span>Broker Connections</span>
                    </button>
                    <button
                      type="button"
                      aria-current={activeTab === 'data-exports' ? 'page' : undefined}
                      onClick={() => setActiveTab('data-exports')}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                        activeTab === 'data-exports'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                          : 'text-text-muted hover:text-text-primary hover:bg-surface-hover border border-transparent'
                      }`}
                    >
                      <Database className={`w-3.5 h-3.5 ${activeTab === 'data-exports' ? 'text-emerald-600 dark:text-emerald-400' : 'text-text-muted'}`} />
                      <span>Data &amp; exports</span>
                    </button>
                    <button
                      type="button"
                      aria-current={activeTab === 'ai-settings' ? 'page' : undefined}
                      onClick={() => setActiveTab('ai-settings')}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                        activeTab === 'ai-settings'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                          : 'text-text-muted hover:text-text-primary hover:bg-surface-hover border border-transparent'
                      }`}
                    >
                      <Sparkles className={`w-3.5 h-3.5 ${activeTab === 'ai-settings' ? 'text-emerald-600 dark:text-emerald-400' : 'text-text-muted'}`} />
                      <span>AI Analysis</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Local-first status footer */}
      <div className={collapsed ? "hidden" : "p-3 rounded-xl bg-surface-card/60 border border-surface-border text-left"}>
        <div className="flex items-center space-x-2 text-[11px] font-semibold text-text-secondary mb-1">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
          <span>100% Local-First</span>
        </div>
        <p className="text-[10px] text-text-muted leading-relaxed">
        Your data stays on your device. Broker tokens are encrypted in hardware storage.
      </p>
      </div>
    </aside>
  );
};
