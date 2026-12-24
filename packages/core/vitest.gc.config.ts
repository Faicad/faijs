/**
 * GC stress project — 独立单线程 vitest project（P1-6）。
 *
 * GC finalizer 测试依赖 V8 回收时序；与其他测试并行跑 worker 时老生代压力被抢，
 * 会出现假红/假绿。此配置只跑 GC 压力套件，并强制单 worker 顺序执行。
 */
import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      { find: '@faicad/faijs', replacement: resolve(import.meta.dirname, 'src') },
      { find: /^@faicad\/faijs-mesh$/, replacement: resolve(import.meta.dirname, '../mesh/src/index.ts') },
      { find: /^@faicad\/faijs-mesh\//, replacement: resolve(import.meta.dirname, '../mesh/src') + '/' },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: [
      'test/cad-runtime/native-handle-lifetime-gc.test.ts',
      'test/smlib-kernel/smlib-native-lifetime-gc.test.ts',
    ],
    setupFiles: ['test/test-setup.ts'],
    testTimeout: 300000,
    hookTimeout: 300000,
    pool: 'threads',
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
})