/**
 * P3-2 Stryker mutation testing for L0 core pure modules.
 *
 * Run:  node scripts/run-mutation-baseline.mjs
 * (or: npx stryker run --configFile stryker.config.mjs)
 *
 * Scope: side-effect-free L0 modules only (2D point/bbox helpers and the FNV
 * hash). Geometry/kernel code stays out of the mutation suite and is covered
 * by the oracle/MR and fuzz suites instead.
 */
export default {
  $schema: './node_modules/@stryker-mutator/core/schema/stryker-schema.json',
  mutate: [
    'packages/core/src/geometry2d/point.ts',
    'packages/core/src/geometry2d/bbox2d.ts',
    'packages/core/src/lang/fnv-hash.ts',
  ],
  testRunner: 'vitest',
  vitest: {
    configFile: 'packages/core/vitest.mutation.config.ts',
    related: false,
    pool: 'forks',
  },
  reporters: ['clear-text', 'json'],
  jsonReporter: { fileName: 'out/mutation/stryker-report.json' },
  coverageAnalysis: 'perTest',
  concurrency: 1,
  timeoutMS: 30000,
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
  thresholds: { high: 80, low: 70, break: 70 },
}