import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      // 与 tsconfig paths 同序：长前缀先，避免 `@faicad/faijs` 吃掉 `@faicad/faijs-*`。
      { find: /^@faicad\/faijs-cli$/, replacement: resolve(import.meta.dirname, 'src/index.ts') },
      { find: /^@faicad\/faijs-cli\//, replacement: resolve(import.meta.dirname, 'src') + '/' },
      { find: /^@faicad\/faijs-mesh$/, replacement: resolve(import.meta.dirname, '../mesh/src/index.ts') },
      { find: /^@faicad\/faijs-mesh\//, replacement: resolve(import.meta.dirname, '../mesh/src') + '/' },
      { find: /^@faicad\/faijs-gears$/, replacement: resolve(import.meta.dirname, '../faijs-gears/src/index.ts') },
      { find: /^@faicad\/sheetmetal$/, replacement: resolve(import.meta.dirname, '../sheetmetal/src/index.ts') },
      { find: /^@faicad\/faijs-fasteners$/, replacement: resolve(import.meta.dirname, '../faijs-fasteners/src/index.ts') },
      { find: /^@faicad\/faijs\//, replacement: resolve(import.meta.dirname, '../core/src') + '/' },
      { find: /^@faicad\/faijs$/, replacement: resolve(import.meta.dirname, '../core/src/index.ts') },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    globals: false,
    testTimeout: 300000,
    hookTimeout: 300000,
  },
})
