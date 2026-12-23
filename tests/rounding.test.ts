/**
 * CLN-3 (second review): rounding.ts sizes every order the planner
 * emits, but sat at 38.9% line coverage — its fractional and
 * whole-share SELL paths (the ones that cap a sale at the owned
 * quantity) were untested. These tests pin the sizing contract for
 * both broker capability modes.
 */
import { describe, it, expect } from 'vitest';
import { calculateOrderSize } from '../src/core/rebalancing/rounding.js';

describe('calculateOrderSize', () => {
  it('returns no order and the full amount as remainder when the price is unusable', () => {
    expect(calculateOrderSize(1000, 0, 'BUY', true)).toEqual({
      shares: 0,
      dollarAmount: 0,
      remainderCash: 1000,
    });
    expect(calculateOrderSize(1000, -25, 'SELL', false, 10)).toEqual({
      shares: 0,
      dollarAmount: 0,
      remainderCash: 1000,
    });
  });

  describe('fractional brokers', () => {
    it('sizes a BUY to 4-decimal shares and 2-decimal dollars', () => {
      // 1000 / 300 = 3.3333… shares -> 3.3333 shares = $999.99, $0.01 left over.
      expect(calculateOrderSize(1000, 300, 'BUY', true)).toEqual({
        shares: 3.3333,
        dollarAmount: 999.99,
        remainderCash: 0.01,
      });
      expect(calculateOrderSize(1050, 200, 'BUY', true)).toEqual({
        shares: 5.25,
        dollarAmount: 1050,
        remainderCash: 0,
      });
    });

    it('sizes a SELL under the owned quantity without a cap', () => {
      expect(calculateOrderSize(1000, 200, 'SELL', true, 10)).toEqual({
        shares: 5,
        dollarAmount: 1000,
        remainderCash: 0,
      });
    });

    it('caps a fractional SELL at the owned quantity', () => {
      // Raw size is 25 shares; only 10 are owned.
      expect(calculateOrderSize(5000, 200, 'SELL', true, 10)).toEqual({
        shares: 10,
        dollarAmount: 2000,
        remainderCash: 3000,
      });
    });

    it('caps a fractional SELL to zero when nothing is owned (default)', () => {
      expect(calculateOrderSize(5000, 200, 'SELL', true)).toEqual({
        shares: 0,
        dollarAmount: 0,
        remainderCash: 5000,
      });
    });
  });

  describe('whole-share brokers', () => {
    it('floors a BUY so it can never overdraft', () => {
      expect(calculateOrderSize(1050, 200, 'BUY', false)).toEqual({
        shares: 5,
        dollarAmount: 1000,
        remainderCash: 50,
      });
    });

    it('buys nothing when the target cannot afford one share', () => {
      expect(calculateOrderSize(150, 200, 'BUY', false)).toEqual({
        shares: 0,
        dollarAmount: 0,
        remainderCash: 150,
      });
    });

    it('rounds a SELL to the nearest whole share', () => {
      expect(calculateOrderSize(1050, 200, 'SELL', false, 100)).toEqual({
        shares: 5,
        dollarAmount: 1000,
        remainderCash: 50,
      });
      // 5.75 rounds up to 6 shares: the sale overshoots the dollar
      // target, so the remainder goes negative (pinned behaviour).
      expect(calculateOrderSize(1150, 200, 'SELL', false, 100)).toEqual({
        shares: 6,
        dollarAmount: 1200,
        remainderCash: -50,
      });
    });

    it('caps a whole-share SELL at the floored owned quantity', () => {
      expect(calculateOrderSize(5000, 200, 'SELL', false, 10)).toEqual({
        shares: 10,
        dollarAmount: 2000,
        remainderCash: 3000,
      });
      // Fractional ownership still floors: 10.9 owned -> at most 10 sold.
      expect(calculateOrderSize(5000, 200, 'SELL', false, 10.9)).toEqual({
        shares: 10,
        dollarAmount: 2000,
        remainderCash: 3000,
      });
    });

    it('uses the absolute dollar delta (sign comes from the side)', () => {
      expect(calculateOrderSize(-1050, 200, 'BUY', false)).toEqual({
        shares: 5,
        dollarAmount: 1000,
        remainderCash: 50,
      });
    });
  });
});
