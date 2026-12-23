// ESLint flat config (ESLint 9).
// Lint: `npm run lint` runs the type checker and this config.
// The `any` uses that predate this config (Electron preload-bridge
// shims on `window`, and fakes in tests) are warnings, not errors, so
// adopting the linter does not need a refactor of those call sites.
// New code should avoid `any` and type the value instead.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'dist-demo/**',
      'dist-electron/**',
      'node_modules/**',
      'coverage/**',
      // A separate project with its own tooling; not linted from here.
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      // Electron ships a browser renderer and a Node main process, and
      // the same helpers are imported by both, so both sets of globals
      // are in scope. That keeps the linter from flagging the preload
      // bridge and the Node APIs that cross the boundary.
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
  {
    // Plain JavaScript and ESM test fixtures run under Node.
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    // Renderer source: hooks rules and fast-refresh component exports.
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
);
