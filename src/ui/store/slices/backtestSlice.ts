/** Backtest slice: the latest backtest run (runtime-only) and live target quotes for unheld recipe targets. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import { isDemoMode } from '../../../core/demo.js';
import { buildTargetQuoteError, fetchTargetQuotes, orderQuoteServers } from '../../../core/broker/targetQuotes.js';
import type { ByoeStoreState } from '../types.js';

export type BacktestSlice = Pick<ByoeStoreState, 'backtestResult' | 'backtestSourceLines' | 'backtestFetchNote' | 'targetPriceLookup' | 'targetQuotesLoading' | 'targetQuoteError' | 'targetQuoteSource' | 'setBacktestResult' | 'setBacktestSourceLines' | 'setBacktestFetchNote' | 'refreshTargetQuotes'>;

export const createBacktestSlice: StateCreator<ByoeStoreState, [], [], BacktestSlice> = (set, get) => ({
    backtestResult: null,

    backtestSourceLines: [],

    backtestFetchNote: null,

    targetPriceLookup: {},

    targetQuotesLoading: false,

    targetQuoteError: null,

    targetQuoteSource: {},

    setBacktestResult: (result) => {
      set({ backtestResult: result });
    },

    setBacktestSourceLines: (backtestLines) => {
      set({ backtestSourceLines: backtestLines });
    },

    setBacktestFetchNote: (note) => {
      set({ backtestFetchNote: note });
    },

    // ---- Target quotes ----

    refreshTargetQuotes: async (serverId) => { if (isDemoMode()) return; // Demo mode never fetches live prices.
      const state = get();
      const server = state.brokerAccounts.find((b) => b.id === (serverId ?? state.activeBrokerId));
      if (!server || server.type !== 'mcp') return;
      const quoteServers = orderQuoteServers(state.brokerAccounts, server);
      const recipe = state.getActiveRecipe();
      const snapshot = state.getActiveBrokerSnapshot();
      if (!recipe || !snapshot) return;
      const held = new Set(snapshot.positions.map((position) => position.symbol.toUpperCase()));
      const targets = recipe.targetWeights
        .filter((target) => target.weight > 0 && !held.has(target.symbol.toUpperCase()))
        .map((target) => target.symbol);
      if (targets.length === 0) return;
      set({ targetQuotesLoading: true });
      try {
        const result = await fetchTargetQuotes(quoteServers, targets, get().targetPriceLookup, get().targetQuoteSource);
            set({ targetPriceLookup: result.prices, targetQuoteSource: result.sources, targetQuoteError: buildTargetQuoteError(result, targets) });
      } finally {
        set({ targetQuotesLoading: false });
      }
    },
});
