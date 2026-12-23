import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      // M7：包名解析到活源码（不经 dist）。
      { find: '@faicad/faijs', replacement: resolve(import.meta.dirname, '../core/src') },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 300000,
    hookTimeout: 300000,
  },
})
