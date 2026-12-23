import { defineConfig } from 'vitest/config';

// Perf #20: measure, don't just count. A 1s slow-test threshold surfaces
// slow tests; coverage thresholds below apply when coverage is run
// (npm run test -- --coverage), via @vitest/coverage-v8 (installed as a
// devDependency). Coverage stays opt-in: a plain `npm run test` does not
// collect it. (Vitest 5 has no 'basic' reporter builtin, so no
// reporter is set here; the default reporter is used.)
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    slowTestThreshold: 1000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: [
        'src/core/rebalancing/**/*.ts',
        'src/core/orders/**/*.ts',
        'src/core/storage/**/*.ts',
        // CLN-3 (second review): the instrument now also points at the
        // riskiest code — the broker/MCP layer and the security layer —
        // with their own ratcheting thresholds below (set a few points
        // under the coverage achieved when they were added, so the
        // numbers can only move up).
        'src/core/broker/**/*.ts',
        'src/core/security/**/*.ts',
      ],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 60,
        statements: 70,
        // Achieved when added (2026-12-06): broker 91.7 lines /
        // 79.0 branches, security 90.5 lines / 85.6 branches —
        // thresholds sit a few points under, so they ratchet only up.
        'src/core/broker/**': {
          lines: 88,
          functions: 93,
          branches: 75,
          statements: 86,
        },
        'src/core/security/**': {
          lines: 87,
          functions: 90,
          branches: 82,
          statements: 87,
        },
      },
    },
  },
});
