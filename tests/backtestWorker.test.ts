import { describe, expect, it } from 'vitest';
import type { Recipe } from '../src/core/types/recipe.js';
import { parsePriceCsv, runBacktestFromSeries } from '../src/core/backtest/backtester.js';
import type { BacktestWorkerRequest } from '../src/core/backtest/backtestWorker.js';
import { runBacktestInWorker } from '../src/core/backtest/runBacktestInWorker.js';
import { SAMPLE_END, SAMPLE_PRICES_CSV, SAMPLE_START } from '../src/core/backtest/samplePrices.js';

const recipe: Recipe = {
  id: 'r1',
  name: 'Growth 60/40',
  targetWeights: [
    { symbol: 'VOO', weight: 60 },
    { symbol: 'QQQ', weight: 40 },
  ],
  driftBand: { thresholdPercent: 2 },
  cashBuffer: { reservePercent: 1, minFloorDollars: 50 },
  excludedHoldings: [],
  createdAt: '2026-11-23T00:00:00.000Z',
  updatedAt: '2026-11-23T00:00:00.000Z',
};

const options = { start: SAMPLE_START, end: SAMPLE_END, initialCapital: 10000 };
const prices = parsePriceCsv(SAMPLE_PRICES_CSV);

/** A stand-in for a real Worker that runs the computation and posts the result. */
class FakeBacktestWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;

  postMessage(request: BacktestWorkerRequest): void {
    const result = runBacktestFromSeries(request.recipe, request.options, new Map(request.prices));
    this.onmessage?.({ data: { type: 'result', id: request.id, result } } as MessageEvent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** A worker that fails to load: posting a message fires its error handler. */
class FailingWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;

  postMessage(): void {
    this.onerror?.();
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** A worker that never responds, so the run stays in flight until it is aborted. */
class SilentWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;

  postMessage(): void {
    // No response.
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe('runBacktestInWorker', () => {
  it('returns the same result as the main-thread computation through a worker', async () => {
    const worker = new FakeBacktestWorker();
    const result = await runBacktestInWorker(recipe, options, prices, undefined, () => worker as unknown as Worker);
    expect(result).toEqual(runBacktestFromSeries(recipe, options, prices));
    expect(worker.terminated).toBe(true);
  });

  it('falls back to the main thread when a worker cannot be created', async () => {
    const result = await runBacktestInWorker(recipe, options, prices, undefined, () => {
      throw new Error('Workers are not available');
    });
    expect(result).toEqual(runBacktestFromSeries(recipe, options, prices));
  });

  it('falls back to the main thread when the worker fails to load', async () => {
    const worker = new FailingWorker();
    const result = await runBacktestInWorker(recipe, options, prices, undefined, () => worker as unknown as Worker);
    expect(result).toEqual(runBacktestFromSeries(recipe, options, prices));
    expect(worker.terminated).toBe(true);
  });

  it('rejects with AbortError when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let caught: unknown;
    try {
      await runBacktestInWorker(recipe, options, prices, controller.signal, () => {
        throw new Error('the worker must not be created for an aborted run');
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe('AbortError');
    expect((caught as Error).message).toBe('The backtest run was cancelled.');
  });

  it('terminates the worker and rejects with AbortError when the signal aborts mid-run', async () => {
    const controller = new AbortController();
    const worker = new SilentWorker();
    const promise = runBacktestInWorker(recipe, options, prices, controller.signal, () => worker as unknown as Worker);
    controller.abort();
    let caught: unknown;
    try {
      await promise;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe('AbortError');
    expect(worker.terminated).toBe(true);
  });
});
