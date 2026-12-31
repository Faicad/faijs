import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import faijsPlugin from './scripts/eslint-plugin-faijs.mjs';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'scripts/**',
      'docs/**',
      'demo/**',
      'packages/demo/**',
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // P1-2: public op error contract — bare `throw new Error` only allowed up to
    // the monotonically decreasing per-file allowance in no-bare-error-allowlist.json.
    files: ['packages/core/src/api/**/*.ts', 'packages/core/src/brep/**/*.ts'],
    plugins: { faijs: faijsPlugin },
    rules: {
      'faijs/no-bare-error-in-public-op': 'error',
    },
  },
);
