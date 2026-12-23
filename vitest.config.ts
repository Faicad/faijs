import { defineConfig } from 'vitest/config'

export default defineConfig({
  // 根配置只做 projects 分发，让每个包按自己的 vitest.config.ts（含 alias）跑；
  // projects 列表与 scripts/quality-manifest.mjs 的 TEST_PACKAGES (vitestProject) 对齐，
  // 由 check-ci-test-coverage.mjs 守卫。CI 逐包隔离执行走 `node scripts/ci.mjs`（带外部
  // 进程级看门狗与 stderr 零容忍）；直接 `npx vitest run` 会跨项目并发跑全部 projects。
  test: {
    allowOnly: false,
    projects: [
      'packages/core',
      'packages/mesh',
      'packages/sheetmetal',
      'packages/faijs-gears',
      'packages/faijs-viewer',
      'packages/faijs-fasteners',
      'packages/cam',
      'packages/cli',
      'packages/cq-compat-compare',
      'packages/tests',
      'packages/demo',
    ],
    testTimeout: 300000,
    hookTimeout: 300000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['packages/*/src/**/*.test.ts'],
      reporter: ['text', 'html'],
    },
  },
})
