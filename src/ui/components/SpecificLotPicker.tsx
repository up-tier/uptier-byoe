import React from 'react';
import { useByoeStore } from '../store/useByoeStore.js';
import type { TaxLot } from '../../core/types/rebalance.js';
import { getLotId } from '../../core/rebalancing/taxLots.js';
import { formatMoney, formatShares } from './format.js';

interface SpecificLotPickerProps {
  symbol: string;
  /** Lots for this symbol from the active snapshot (see getPositionLots). */
  lots: TaxLot[];
  /** Estimated sell price per share for this trade. */
  sellPrice: number;
  /** The plan's realised gain/loss for this sell, if the engine annotated one. */
  realizedGainLoss?: number;
}

/**
 * Per-trade specific-lot picker (competitive review #4). Rendered under a
 * SELL row only while the lot method is 'specific'. Picks are ordered —
 * the first-picked lot is consumed first — and live in the store as
 * specificLotIds, so the plan recomputes (and the realised gain/loss
 * below updates) as soon as a pick changes. A symbol with one lot, or
 * no lot detail at all, gets a note instead of a picker.
 */
export const SpecificLotPicker: React.FC<SpecificLotPickerProps> = ({ symbol, lots, sellPrice, realizedGainLoss }) => {
  // Subscribe so the picker re-renders when the method or the picks
  // change; read from getState(): selector reads are stale in static
  // markup (the same pattern RebalanceView uses for targetQuotesLoading).
  useByoeStore((s) => s.lotSelectionMethod);
  useByoeStore((s) => s.specificLotIds);
  const lotSelectionMethod = useByoeStore.getState().lotSelectionMethod;
  const specificLotIds = useByoeStore.getState().specificLotIds;
  const setSpecificLotIdsForSymbol = useByoeStore.getState().setSpecificLotIdsForSymbol;

  if (lotSelectionMethod !== 'specific') return null;
  if (lots.length === 0) {
    return <p className="text-[11px] text-text-muted">No lot detail for this holding — sale uses the average cost.</p>;
  }
  if (lots.length === 1) {
    return <p className="text-[11px] text-text-muted">One lot — nothing to pick.</p>;
  }

  // Display in FIFO order (undated lots first, then oldest first), the
  // same order the engine falls back to for any shares the picks do not cover.
  const orderedLots = [...lots].sort((a, b) => {
    if (!a.purchaseDate && !b.purchaseDate) return 0;
    if (!a.purchaseDate) return -1;
    if (!b.purchaseDate) return 1;
    return a.purchaseDate.localeCompare(b.purchaseDate);
  });
  const pickedForSymbol = specificLotIds.filter((id) => orderedLots.some((lot) => getLotId(lot) === id));

  const toggleLot = (lotId: string) => {
    const next = pickedForSymbol.includes(lotId)
      ? pickedForSymbol.filter((id) => id !== lotId)
      : [...pickedForSymbol, lotId];
    setSpecificLotIdsForSymbol(symbol, next);
  };

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold text-text-secondary">
        Pick lots for this sale, in order — first picked is sold first. Gain/loss is per lot in full, at the estimated sell price; shares the picks do not cover use FIFO.
      </p>
      <ul className="space-y-1">
        {orderedLots.map((lot) => {
          const id = getLotId(lot);
          const pickIndex = pickedForSymbol.indexOf(id);
          const isPicked = pickIndex >= 0;
          const gainLoss = (sellPrice - lot.costBasisPerShare) * lot.quantity;
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={isPicked}
                  onChange={() => toggleLot(id)}
                  aria-label={`Pick ${formatShares(lot.quantity)} shares of ${symbol} bought at ${formatMoney(lot.costBasisPerShare)} per share`}
                  className="accent-amber-500 rounded cursor-pointer"
                />
                <span className="font-mono font-semibold text-text-primary">{formatShares(lot.quantity)} shares</span>
                {isPicked && (
                  <span
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white"
                    title={`Pick order ${pickIndex + 1}`}
                  >
                    {pickIndex + 1}
                  </span>
                )}
              </label>
              <span className="font-mono text-text-muted">cost {formatMoney(lot.costBasisPerShare)}/share</span>
              <span className="text-text-muted">{lot.purchaseDate ? `bought ${lot.purchaseDate}` : 'date unknown'}</span>
              <span className={`font-mono font-semibold ${gainLoss >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                {gainLoss >= 0 ? '+' : ''}{formatMoney(gainLoss)}
              </span>
            </li>
          );
        })}
      </ul>
      {realizedGainLoss !== undefined && (
        <p className="text-[11px] text-text-secondary">
          Realised gain/loss for this sale:{' '}
          <span className={`font-mono font-bold ${realizedGainLoss >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
            {realizedGainLoss >= 0 ? '+' : ''}{formatMoney(realizedGainLoss)}
          </span>
        </p>
      )}
    </div>
  );
};
