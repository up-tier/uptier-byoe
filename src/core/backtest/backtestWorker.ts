import { runBacktestFromSeries, type BacktestOptions, type BacktestResult, type PricePoint } from './backtester.js';
import type { Recipe } from '../types/recipe.js';

/**
 * Backtest Web Worker: runs the synchronous monthly backtest computation
 * off the UI thread, so a long backtest does not freeze the app. The
 * renderer fetches the prices and hands them over; this worker only
 * computes. Prices travel as plain entries. Loaded by runBacktestInWorker
 * with `new Worker(new URL(...))`, so Vite bundles this file as a
 * separate chunk. It is never imported directly.
 */
export interface BacktestWorkerRequest {
  id: number;
  recipe: Recipe;
  options: BacktestOptions;
  prices: Array<[string, PricePoint[]]>;
}

export type BacktestWorkerResponse =
  | { type: 'result'; id: number; result: BacktestResult }
  | { type: 'error'; id: number; message: string };

/** The worker global scope. `self` is a DedicatedWorkerGlobalScope here,
 * but this project has no WebWorker lib, so the two members this worker
 * uses are declared here instead of the DOM Window type of `self`. */
interface BacktestWorkerScope {
  onmessage: ((event: MessageEvent<BacktestWorkerRequest>) => void) | null;
  postMessage: (message: BacktestWorkerResponse) => void;
}

const workerScope = globalThis as unknown as BacktestWorkerScope;

workerScope.onmessage = (event) => {
  const { id, recipe, options, prices } = event.data;
  try {
    const result = runBacktestFromSeries(recipe, options, new Map(prices));
    workerScope.postMessage({ type: 'result', id, result });
  } catch (error) {
    workerScope.postMessage({
      type: 'error',
      id,
      message: error instanceof Error ? error.message : 'The backtest could not run.',
    });
  }
};
