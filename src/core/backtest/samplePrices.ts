import { MapPriceProvider, parsePriceCsv, type PriceProvider } from './backtester.js';

/**
 * SAMPLE price data — synthetic, NOT real market prices.
 *
 * These month-end closes were invented for demonstration and tests only.
 * They are not market prices for any of these symbols, and backtests
 * run on them are not real performance.
 *
 * Real prices come from priceHistory.ts (Yahoo Finance, keyless,
 * adjusted closes, cached locally). The Backtest view uses real prices
 * first and only falls back to this sample data per ticker, clearly
 * labelled "Sample data", when no real price history can be fetched.
 */

const MONTHS = [
  '2024-01-31',
  '2024-02-29',
  '2024-03-31',
  '2024-04-30',
  '2024-05-31',
  '2024-06-30',
  '2024-07-31',
  '2024-08-31',
  '2024-09-30',
  '2024-10-31',
  '2024-11-30',
  '2024-12-31',
];

const SAMPLE_CLOSES: Record<string, number[]> = {
  SPY: [475, 482, 490, 478, 495, 505, 512, 500, 518, 530, 542, 555],
  QQQ: [408, 420, 432, 415, 438, 452, 465, 448, 470, 485, 498, 515],
  VOO: [437, 444, 451, 440, 456, 465, 472, 461, 477, 488, 499, 510],
  VTI: [248, 252, 256, 250, 258, 263, 267, 261, 269, 275, 281, 288],
  // The seeded default recipe (Tech & Dividend Barbell) holds these symbols,
  // so the sample set covers them too; the default backtest run works out of the box.
  AAPL: [185, 190, 196, 188, 198, 205, 212, 204, 215, 222, 230, 238],
  MSFT: [390, 398, 405, 392, 410, 420, 428, 415, 432, 445, 455, 468],
  NVDA: [620, 680, 720, 690, 760, 820, 880, 830, 900, 960, 1020, 1080],
  SCHD: [78, 79, 80, 79, 81, 82, 83, 82, 84, 85, 86, 88],
  AVGO: [1080, 1120, 1160, 1100, 1180, 1240, 1300, 1240, 1320, 1380, 1440, 1500],
  // The demo recipe (Demo Balanced 60/40) holds these three, so the
  // Analytics comparison can run on sample data alone when no live prices
  // can be fetched on the public demo.
  VXUS: [62, 64, 65, 63, 66, 68, 69, 67, 70, 72, 73, 75],
  BND: [72, 73, 73, 72, 74, 75, 75, 74, 76, 76, 77, 78],
  BNDX: [48, 49, 49, 48, 50, 50, 51, 50, 51, 52, 52, 53],
};

export const SAMPLE_PRICES_CSV: string = ['date,symbol,close']
  .concat(
    MONTHS.flatMap((date, i) =>
      Object.keys(SAMPLE_CLOSES).map((symbol) => date + ',' + symbol + ',' + SAMPLE_CLOSES[symbol][i]),
    ),
  )
  .join(String.fromCharCode(10));

export function samplePriceProvider(): PriceProvider {
  return new MapPriceProvider(parsePriceCsv(SAMPLE_PRICES_CSV));
}

export const SAMPLE_START = MONTHS[0];
export const SAMPLE_END = MONTHS[MONTHS.length - 1];
