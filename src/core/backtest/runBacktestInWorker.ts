import { runBacktestFromSeries, type BacktestOptions, type BacktestResult, type PricePoint } from './backtester.js';
import type { BacktestWorkerRequest, BacktestWorkerResponse } from './backtestWorker.js';
import type { Recipe } from '../types/recipe.js';

/**
 * Run the backtest computation in a Web Worker (see backtestWorker.ts),
 * so a long backtest does not freeze the UI. The caller fetches the
 * prices first and hands the in-memory series over; the worker only
 * runs runBacktestFromSeries and posts the result back.
 *
 * The worker is created per run and terminated when the run settles.
 * If a worker cannot be created (or fails to load), the same
 * computation runs on the main thread instead, so the run still
 * completes. Aborting the signal terminates the worker and rejects
 * with an AbortError, which callers treat as a cancellation.
 * `createWorker` exists so tests can inject a fake worker; callers
 * use the default, which loads backtestWorker.ts through Vite.
 */
export type BacktestWorkerFactory = () => Worker;

let nextRequestId = 1;

function abortError(): Error {
  const error = new Error('The backtest run was cancelled.');
  error.name = 'AbortError';
  return error;
}

function createDefaultWorker(): Worker {
  return new Worker(new URL('./backtestWorker.ts', import.meta.url), { type: 'module' });
}

export async function runBacktestInWorker(
  recipe: Recipe,
  options: BacktestOptions,
  prices: Map<string, PricePoint[]>,
  signal?: AbortSignal,
  createWorker: BacktestWorkerFactory = createDefaultWorker,
): Promise<BacktestResult> {
  if (signal?.aborted) throw abortError();
  let worker: Worker;
  try {
    worker = createWorker();
  } catch {
    return runBacktestFromSeries(recipe, options, prices);
  }
  const id = nextRequestId;
  nextRequestId += 1;
  return new Promise<BacktestResult>((resolve, reject) => {
    let settled = false;
    function cleanup(): void {
      worker.onmessage = null;
      worker.onerror = null;
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    }
    function onAbort(): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError());
    }
    function runOnMainThread(): void {
      try {
        resolve(runBacktestFromSeries(recipe, options, prices));
      } catch (error) {
        reject(error instanceof Error ? error : new Error('The backtest could not run.'));
      }
    }
    worker.onmessage = (event: MessageEvent): void => {
      const data = event.data as BacktestWorkerResponse;
      if (!data || data.id !== id) return;
      if (settled) return;
      settled = true;
      cleanup();
      if (data.type === 'result') resolve(data.result);
      else reject(new Error(data.message));
    };
    worker.onerror = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      runOnMainThread();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const request: BacktestWorkerRequest = {
        id,
        recipe,
        options,
        prices: [...prices.entries()],
      };
      worker.postMessage(request);
    } catch {
      if (settled) return;
      settled = true;
      cleanup();
      runOnMainThread();
    }
  });
}
