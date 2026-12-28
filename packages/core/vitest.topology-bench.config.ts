import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

/**
 * Topology performance benchmark config (OCCT only).
 *
 * Run:
 *   npm run bench:topology -w @faicad/faijs
 *   # or: node node_modules/vitest/vitest.mjs bench --run \
 *   #       --config packages/core/vitest.topology-bench.config.ts --maxWorkers=1
 *
 * Uses bench/setup-topology-bench.ts (registers OCCT as the default BREP engine).
 * Do NOT use bench/setup-perf.ts here — it registers brepkit first and silently
 * makes the topology bench run on the wrong engine.
 */
export default defineConfig({
  resolve: {
    alias: [{ find: '@faicad/faijs', replacement: resolve(import.meta.dirname, 'src') }],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    setupFiles: ['bench/setup-topology-bench.ts'],
    testTimeout: 600000,
    hookTimeout: 600000,
  },
})