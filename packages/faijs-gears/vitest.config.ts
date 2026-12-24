import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      // 与 packages/sheetmetal 同款：包名解析到活源码，不经 dist
      { find: '@faicad/faijs', replacement: resolve(import.meta.dirname, '../core/src') },
      { find: '@faicad/cq-compat-compare', replacement: resolve(import.meta.dirname, '../cq-compat-compare/src') },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // 宿主装配（initOcctWasm + 注册 occt 引擎 + 注入 Backends）：库代码不装配内核，
    // 由测试扮演宿主。见 test/setup.ts 头注。
    setupFiles: ['test/setup.ts'],
    testTimeout: 600000,
    hookTimeout: 600000,
    // OCCT wasm is a singleton; parallel test files deadlock on concurrent
    // wasm access. Use forks pool with singleFork to run each file in its own
    // process sequentially — isolation prevents wasm state leakage between files.
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
        isolate: true,
      },
    },
  },
})
