import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      // M7：包名解析到活源码（不经 dist）。与 tsconfig paths 一致。
      // 2026-10-13 merge：`@faicad/faijs-extra`（及 `@faicad/faijs-sketch`）已并入
      // core，别名删除——旧别名指向 ../faijs-extra/src，路径已不存在。
      { find: '@faicad/faijs', replacement: resolve(import.meta.dirname, 'src') },
      // 网格包（方案 2026-12-15-api-split-brep-mesh）：core 的测试引用网格实现时
      // 走包名，源指向 ../mesh/src（与 tsconfig paths 一致，不经 dist）。
      { find: /^@faicad\/faijs-mesh$/, replacement: resolve(import.meta.dirname, '../mesh/src/index.ts') },
      { find: /^@faicad\/faijs-mesh\//, replacement: resolve(import.meta.dirname, '../mesh/src') + '/' },
    ],
  },
  test: {
    allowOnly: false,
    environment: 'node',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    // install-smoke is a publish-state test with its own config (`test:install`):
    // it packs the tarball and npm-installs it into a temp dir (slow, needs
    // dist/). Excluded from the default suite; run it via `npm run test:install`.
    // 历史性能探针已迁至 bench/（.bench.ts 后缀），由 `npm run bench` 显式运行。
    exclude: [
      'test/install-smoke.test.ts',
      'test/cad-runtime/native-handle-lifetime-gc.test.ts',
      'test/smlib-kernel/smlib-native-lifetime-gc.test.ts',
      'node_modules/**',
    ],
    // 2026-09-25 core-decouple Phase 2：core 不再注入外部 registry，
    // 全局 setup 自装配（见 test/test-setup.ts）。
    setupFiles: ['test/test-setup.ts'],
    testTimeout: 300000,
    hookTimeout: 300000,
  },
})
