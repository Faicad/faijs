import path from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * P3-1 v8 覆盖率采集专用配置（不改动默认 vitest.config.ts，避免拖慢日常定向测试）。
 * 产物为 istanbul 兼容的 coverage-final.json，供 scripts/diff-coverage.mjs 做 diff-cover 硬门禁。
 * 与 vitest.config.ts 保持同样的 resolve.alias / include / exclude / setupFiles 口径。
 */
export default defineConfig({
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
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    exclude: [
      'test/install-smoke.test.ts',
      'test/cad-runtime/native-handle-lifetime-gc.test.ts',
      'test/smlib-kernel/smlib-native-lifetime-gc.test.ts',
      'node_modules/**',
    ],
    setupFiles: ['test/test-setup.ts'],
    testTimeout: 300000,
    hookTimeout: 300000,
    coverage: {
      provider: 'v8',
      reporter: ['json', 'text-summary'],
      reportsDirectory: path.resolve(import.meta.dirname, '../../out/coverage/core'),
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/*.test-d.ts',
        'src/api/engine-namespaces.generated.ts',
        'src/api/generated/**',
      ],
    },
  },
})
