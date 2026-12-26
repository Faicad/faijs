import path from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * P3-2 Stryker mutation-test config for L0 pure modules.
 * Keeps the run isolated from the full core suite so mutation testing stays
 * fast and never loads the OCCT/SMLib wasm kernels.
 */
export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    alias: [
      { find: '@faicad/faijs', replacement: path.resolve(import.meta.dirname, 'src') },
      { find: /^@faicad\/faijs-mesh$/, replacement: path.resolve(import.meta.dirname, '../mesh/src/index.ts') },
      { find: /^@faicad\/faijs-mesh\//, replacement: path.resolve(import.meta.dirname, '../mesh/src') + '/' },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: ['test/geometry2d/pure-helpers.test.ts'],
    exclude: ['node_modules/**'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
})