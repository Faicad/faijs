#!/usr/bin/env node
/**
 * quality-manifest — faijs 质量与 CI 单一事实源（SSOT）
 *
 * 本文件是纯数据模块（无子进程副作用）。CI 执行器（scripts/ci.mjs）、本地
 * ci.ps1/ci.sh 薄壳、GitHub Actions workflow、package.json scripts 对齐检查
 * 全部从这里读取包清单、构建顺序、资产清单、守卫清单与预算。
 *
 * 修改本清单时同步更新：
 *   - 根 package.json 的 build/typecheck/lint/test 脚本（有守卫 check-quality-manifest-sync.mjs 校验）
 *   - packages/core/package.json 的 build 脚本（同上）
 */

import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 根 `npm run build` 的拓扑构建顺序（包含唯一随线发布的双包及其全部 dist 依赖，
 * 以 `@faicad/faijs-all` 收尾）。不得手改 package.json 的 build 而不改这里。
 */
export const BUILD_ORDER = [
  { dir: 'core', name: '@faicad/faijs' },
  { dir: 'mesh', name: '@faicad/faijs-mesh' },
  { dir: 'cq-compat-compare', name: '@faicad/cq-compat-compare' },
  { dir: 'faijs-gears', name: '@faicad/faijs-gears' },
  { dir: 'faijs-viewer', name: '@faicad/faijs-viewer' },
  { dir: 'faijs-fasteners', name: '@faicad/faijs-fasteners' },
  { dir: 'sheetmetal', name: '@faicad/sheetmetal' },
  { dir: 'cam', name: '@faicad/cam' },
  { dir: 'cli', name: '@faicad/faijs-cli' },
  { dir: 'faijs-all', name: '@faicad/faijs-all' },
]

/** 随家族版本线发布到 npm 的包。 */
export const PUBLISHED_PACKAGES = [
  { dir: 'core', name: '@faicad/faijs' },
  { dir: 'faijs-all', name: '@faicad/faijs-all' },
]

/** 需要拷贝到 dist 的非 TS 资产（构建后用 SHA-256 校验逐字节一致）。 */
export const ASSETS = [
  {
    pkgDir: 'packages/core',
    srcDir: 'src/assets/fonts',
    dstDir: 'dist/assets/fonts',
    extensions: ['.ttf'],
    requiredFiles: ['OpenSans-Regular.ttf'],
  },
]

/**
 * 带 vitest 测试的包。
 * - `vitestProject`：根 `vitest.config.ts` projects 是否纳入（demo 单测走自身配置）。
 * - `budgetMs`：外部进程级硬 watchdog 预算（同步 wasm 死锁时强制杀进程树）。
 * - `apiCoverage`：是否进入静态阶段 `check-api-test-coverage` 硬门禁。
 * - `prFiles`：pr-fast 档只跑指定相对文件列表（其余文件仍在 merge-queue 全量跑）；
 *   缺省表示 pr-fast 与 merge-queue 都跑全量测试文件。
 */
export const TEST_PACKAGES = [
  { dir: 'core', name: '@faicad/faijs', vitestProject: true, budgetMs: 1_500_000, apiCoverage: true },
  { dir: 'mesh', name: '@faicad/faijs-mesh', vitestProject: true, budgetMs: 600_000, apiCoverage: true },
  { dir: 'sheetmetal', name: '@faicad/sheetmetal', vitestProject: true, budgetMs: 600_000, apiCoverage: true },
  {
    dir: 'faijs-gears',
    name: '@faicad/faijs-gears',
    vitestProject: true,
    budgetMs: 900_000,
    apiCoverage: true,
    prFiles: ['test/index.test.ts', 'test/profile.test.ts', 'test/new-gear-math.test.ts', 'test/spur-gear-build.test.ts'],
  },
  { dir: 'faijs-viewer', name: '@faicad/faijs-viewer', vitestProject: true, budgetMs: 600_000, apiCoverage: true },
  { dir: 'faijs-fasteners', name: '@faicad/faijs-fasteners', vitestProject: true, budgetMs: 600_000, apiCoverage: true },
  { dir: 'cam', name: '@faicad/cam', vitestProject: true, budgetMs: 600_000, apiCoverage: true },
  { dir: 'cli', name: '@faicad/faijs-cli', vitestProject: true, budgetMs: 600_000, apiCoverage: true },
  // cq-compat-compare 是 parity 比对工具链（非对外库 API），不计 api-coverage 门禁。
  { dir: 'cq-compat-compare', name: '@faicad/cq-compat-compare', vitestProject: true, budgetMs: 900_000, apiCoverage: false },
  {
    dir: 'tests',
    name: '@faicad/faijs-tests',
    vitestProject: true,
    budgetMs: 600_000,
    apiCoverage: false,
    // smlib↔occt legacy 对拍走 SPECIAL_TEST_SUITES 的 nightly 套件（D9），不占 PR 资源。
    legacyExclude: ['faijs/engine-compat/**'],
  },
  { dir: 'demo', name: '@faicad/faijs-demo', vitestProject: true, budgetMs: 300_000, apiCoverage: false },
]

/**
 * 不走默认 `vitest run`、由专用脚本/配置执行的 `.test.ts` 套件（必须显式登记，
 * 保证「每个测试文件都有 CI 归属」零暗账）。
 * `profile`: 'pack-smoke' 表示 PR 必过的产物安装层；'nightly' 表示非阻断 legacy 层。
 */
export const SPECIAL_TEST_SUITES = [
  {
    id: 'gc-stress',
    packageName: '@faicad/faijs',
    pkgDir: 'packages/core',
    script: 'npm run test:gc',
    include: [
      'test/cad-runtime/native-handle-lifetime-gc.test.ts',
      'test/smlib-kernel/smlib-native-lifetime-gc.test.ts',
    ],
    profile: 'always',
  },
  {
    id: 'install-smoke',
    packageName: '@faicad/faijs',
    pkgDir: 'packages/core',
    script: 'npm run test:install',
    include: ['test/install-smoke.test.ts'],
    profile: 'pack-smoke',
  },
  {
    id: 'legacy-engine-compat',
    packageName: '@faicad/faijs-tests',
    pkgDir: 'packages/tests',
    script: 'npm run test:engine-compat',
    include: ['faijs/engine-compat/**/*.test.ts'],
    profile: 'nightly',
  },
]

/** lint 覆盖范围：全部 workspace 包 src + test 与集成测试目录。 */
export const LINT_TARGETS = [
  'packages/core/src',
  'packages/core/test',
  'packages/mesh/src',
  'packages/mesh/test',
  'packages/sheetmetal/src',
  'packages/sheetmetal/test',
  'packages/cam/src',
  'packages/cam/test',
  'packages/cli/src',
  'packages/cli/test',
  'packages/faijs-gears/src',
  'packages/faijs-gears/test',
  'packages/faijs-fasteners/src',
  'packages/faijs-fasteners/test',
  'packages/faijs-viewer/src',
  'packages/faijs-viewer/test',
  'packages/cq-compat-compare/src',
  'packages/cq-compat-compare/test',
  'packages/tests/faijs',
]

/**
 * 静态守卫清单（ci.mjs 全部收集失败项后再决定是否阻断贵测试）。
 * cmd: 'node'（走 process.execPath）或 'tsx'（走 node_modules/tsx/dist/cli.mjs）。
 */
export const STATIC_GUARDS = [
  { id: 'ghost-deps', cmd: 'node', args: ['scripts/check-ghost-deps.mjs'] },
  { id: 'workspaces-order', cmd: 'node', args: ['scripts/check-workspaces-order.mjs'] },
  { id: 'lockstep', cmd: 'node', args: ['scripts/check-lockstep.mjs'], selfTest: ['--self-test'] },
  { id: 'facade', cmd: 'node', args: ['scripts/check-facade.mjs'] },
  { id: 'platform-imports', cmd: 'node', args: ['scripts/check-platform-imports.mjs'] },
  { id: 'lib-layering', cmd: 'node', args: ['scripts/check-lib-layering.mjs'] },
  { id: 'core-no-brepjs', cmd: 'node', args: ['scripts/check-core-no-brepjs.mjs'] },
  { id: 'lib-src-language', cmd: 'node', args: ['scripts/check-lib-src-language.mjs'] },
  { id: 'test-fs-scope', cmd: 'node', args: ['scripts/check-test-fs-scope.mjs'] },
  { id: 'tsconfig-paths', cmd: 'node', args: ['scripts/check-tsconfig-paths.mjs'] },
  { id: 'op-dims', cmd: 'node', args: ['scripts/check-op-dims.mjs'] },
  { id: 'deprecated-op-names', cmd: 'node', args: ['scripts/check-deprecated-op-names.mjs'] },
  {
    id: 'no-three-published',
    cmd: 'node',
    args: ['scripts/check-no-three-published.mjs'],
    selfTest: ['--self-test'],
  },
  { id: 'runtime-cycles', cmd: 'node', args: ['scripts/check-runtime-cycles.mjs'], selfTest: ['--self-test'] },
  { id: 'api-surface', cmd: 'node', args: ['scripts/api-surface-snapshot.mjs', '--check'], selfTest: ['--self-test'] },
  // P3-1 diff-cover 门禁依赖覆盖率产物，仅在 CI 采集后执行；静态阶段恒跑其自测。
  { id: 'diff-coverage-selftest', cmd: 'node', args: ['scripts/diff-coverage.mjs', '--self-test'] },
  { id: 'coverage-baseline-selftest', cmd: 'node', args: ['scripts/check-coverage-baseline.mjs', '--self-test'] },
  // P3-2 P0/P1 修复变异证明模板机器检查（静态阶段恒跑自测，merge-queue 执行 --enforce）。
  { id: 'mutation-proof-selftest', cmd: 'node', args: ['scripts/check-mutation-proof.mjs', '--self-test'] },
  { id: 'mutation-baseline-selftest', cmd: 'node', args: ['scripts/check-mutation-baseline.mjs', '--self-test'] },
  { id: 'skips-ledger', cmd: 'node', args: ['scripts/check-skips.mjs'], selfTest: ['--self-test'] },
  { id: 'no-brepkit', cmd: 'node', args: ['scripts/check-no-brepkit.mjs'], selfTest: ['--self-test'] },
  {
    id: 'exports-imports',
    cmd: 'node',
    args: ['scripts/check-package-exports-imports.mjs'],
    selfTest: ['--self-test'],
  },
  {
    id: 'ci-test-coverage',
    cmd: 'node',
    args: ['scripts/check-ci-test-coverage.mjs'],
    selfTest: ['--self-test'],
  },
  {
    id: 'quality-budgets',
    cmd: 'node',
    args: ['scripts/check-quality-budgets.mjs'],
    selfTest: ['--self-test'],
  },
  { id: 'quality-manifest-sync', cmd: 'node', args: ['scripts/check-quality-manifest-sync.mjs'], selfTest: ['--self-test'] },
  {
    id: 'type-tests-sync',
    cmd: 'node',
    args: ['scripts/gen-type-tests.mjs', '--check'],
    selfTest: ['--self-test'],
  },
  // 安全纪律：不带 --self-test 的 publish-registry-verify 会打真实 npm registry，绝不可写进守卫参数。
  { id: 'publish-registry-verify-selftest', cmd: 'node', args: ['scripts/publish-registry-verify.mjs', '--self-test'] },
  { id: 'downstream-smoke-selftest', cmd: 'node', args: ['scripts/test-downstream-smoke.mjs', '--self-test'] },
]

/** npm run doc-sync 子命令（前置到静态门禁阶段）。 */
export const DOC_SYNC_SCRIPT = 'doc-sync'

/** 质量基线阈值文件位置。 */
export const QUALITY_BUDGETS_FILE = 'scripts/quality-budgets.json'
export const SKIPPED_TESTS_BASELINE_FILE = 'scripts/skipped-tests-baseline.json'
export const RUNTIME_CYCLES_BASELINE_FILE = 'scripts/runtime-cycles-baseline.json'
export const API_SURFACE_SNAPSHOT_FILE = 'scripts/api-surface-snapshot.json'
/** P3-3 产品性能预算基线（nightly 门禁，含引擎能力缺口声明）。 */
export const PERF_BUDGET_FILE = 'scripts/perf-budget.json'
/** P3-1 v8 覆盖率产物（diff-cover 与全量只升不降基线输入）。 */
export const DIFF_COVERAGE_FILE = 'out/coverage/core/coverage-final.json'
export const COVERAGE_BASELINE_FILE = 'scripts/coverage-baseline.json'
/** P3-2 L0 变异评分基线（只升不降，最低 70%）。 */
export const MUTATION_BASELINE_FILE = 'scripts/mutation-baseline.json'

export function buildNpmScript(order = BUILD_ORDER) {
  return order
    .map((p) => (p.dir === 'faijs-all' ? `npm run build -w ${p.name} -- --no-build-deps` : `npm run build -w ${p.name}`))
    .join(' && ')
}

/** tsc 包的标准 clean build 命令（构建前删净 dist，core 构建后复制并校验字体资产）。 */
export function tscBuildScriptFor(dir) {
  const base = 'node ../../scripts/build-clean.mjs . && tsc -p tsconfig.build.json && node ../../scripts/fix-import-extensions.mjs dist'
  return dir === 'core' ? `${base} && node ../../scripts/copy-package-assets.mjs core` : base
}

/** 9 个 tsc 构建的包（faijs-all 走自有 bundler build.mjs）。 */
export const TSC_BUILD_PACKAGES = BUILD_ORDER.filter((p) => p.dir !== 'faijs-all')
