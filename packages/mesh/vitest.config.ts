import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      // 网格包测试：`@faicad/faijs-mesh` 解析到本包活源码，`@faicad/faijs` 解析到
      // core 活源码（与 tsconfig paths 一致，不经 dist）。顺序：先网格包后 core，
      // 否则 `@faicad/faijs` 前缀会吃掉 `@faicad/faijs-mesh`。
      { find: /^@faicad\/faijs-mesh$/, replacement: resolve(import.meta.dirname, 'src/index.ts') },
      { find: /^@faicad\/faijs-mesh\//, replacement: resolve(import.meta.dirname, 'src') + '/' },
      { find: /^@faicad\/faijs\//, replacement: resolve(import.meta.dirname, '../core/src') + '/' },
      { find: /^@faicad\/faijs$/, replacement: resolve(import.meta.dirname, '../core/src/index.ts') },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    globals: false,
    testTimeout: 300000,
    hookTimeout: 300000,
  },
})
