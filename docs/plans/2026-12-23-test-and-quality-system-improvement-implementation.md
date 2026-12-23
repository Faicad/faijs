# faijs 测试与质量体系改进方案 — 实施记录

- **对应方案**：[`2026-12-23-test-and-quality-system-improvement-plan.md`](./2026-12-23-test-and-quality-system-improvement-plan.md)
- **总体结论**：**部分实施完成**。Phase 0（P0-1～P0-6）与 P3-4（发布安全收口）已全部落地并验证；Phase 1–3 的其余任务完成了基础护栏、类型测试体系、几何 oracle / 变形测试工具箱与运行时同实例串行化，其余深层语义、内核、覆盖率/变异/性能预算项尚未实施，详见 §4。方案总状态因此如实保留为「部分实施完成」，不虚标终态。
- **路径基准**：文内 `./` 或 `packages/...`、`scripts/...`、`docs/...` 均相对本仓根目录；不含本机绝对路径。

## 1. 已终态交付（Phase 0 与 P3-4）

### 1.1 单一事实源与统一 CI runner（P0-1、P0-2、P0-4、P0-6）
- 新增 `scripts/quality-manifest.mjs`（包清单、`BUILD_ORDER`、`LINT_TARGETS`、`STATIC_GUARDS`、`SPECIAL_TEST_SUITES`、预算文件路径唯一事实源）与 `scripts/ci.mjs`（profiles：`static`、`pr-fast`、`merge-queue`、`pack-smoke`；外部进程级 watchdog；静态守卫收集全部失败项后再阻断贵测试；`stderr` 去 ANSI 后零容忍；输出机器可读 `out/quality-metrics.json`）。
- `scripts/ci.ps1`、`scripts/ci.sh` 改为薄壳转发；`.github/workflows/ci.yml` 改为按 manifest profile 执行；`lefthook.yml` pre-commit eslint 覆盖全包、pre-push 走统一 `typecheck`；`scripts/check-quality-manifest-sync.mjs` 锁定 `package.json` scripts / 薄壳 / workflow / lefthook 与 manifest 一致。
- `typecheck` 统一走 `scripts/typecheck-all.mjs`（13 个 tsc 任务，覆盖各包 `src` + `test`、`scripts` 与 `tsconfig.type-tests.json`）；`lint` 走 `scripts/lint-all.mjs` 覆盖 `LINT_TARGETS`（全部相关包 `src`+`test` 与 `packages/tests/faijs`），当前均为 0 error。根 `tsconfig.base.json`、各包 tsconfig 继承与死 alias 清理已落地。
- 根 `vitest.config.ts` `projects` 纳入 manifest 全部带测试包，`check-ci-test-coverage.mjs` 保证每个 `.test.ts` 文件都有 CI 归属（含 `SPECIAL_TEST_SUITES` 与 `legacyExclude` 显式登记）；`packages/core/src/script-globals-entry.test.ts` 迁入 `packages/core/test/script-globals-entry.test.ts`。
- 全部 vitest 配置 `allowOnly: false`；`scripts/check-skips.mjs` 以 `scripts/skipped-tests-baseline.json` 锁定 72 处静态 skip（只减不增）；`scripts/check-kernel-version.mjs` 校验 `occt-wasm` 实装版本 == lockfile == 满足 core peer；`test/perf` 6 个无断言探针迁至 `packages/core/bench/*.bench.ts` 并配 `bench` script；`vitest.engine-compat.config.ts` 归入 `SPECIAL_TEST_SUITES` 的 nightly `legacy-engine-compat`。

### 1.2 守卫去假绿与 API 覆盖强化（P0-3）
- `scripts/api-surface-snapshot.mjs` 默认改为只读 `--check`（`--write` 才写盘），覆盖全部 100 个 `exports` 键（含 `./api/*` 通配展开共 321 个具体子路径）的值与类型签名指纹，`export type` 只导出站点处理已修正；带 `--self-test`。
- `scripts/check-runtime-cycles.mjs`（TS AST 解析运行时 value-import 图）替代只扫到 6 个文件的 madge 调用，锁定 529 模块图中的 2 个存量运行时 SCC 只减不增。
- `scripts/check-api-test-coverage.ts` 强化 L1/L2 判定并扩至 manifest 中 `apiCoverage: true` 的 8 个包（含此前漏检且失败的 `mesh`），清理僵尸基线并为缺口包维护/新增 `api-coverage-baseline.json`（`packages/cam`、`packages/cli` 已补齐基线文件）。
- 新增静态守卫全部纳入 `STATIC_GUARDS` 并附 `--self-test`：`exports-imports`（包内引用必须在 `exports` 声明）、`ci-test-coverage`、`quality-budgets`、`skips-ledger`、`quality-manifest-sync`、`type-tests-sync` 等。

### 1.3 洁净构建、字体资产、伞包与 L4 安装消费 smoke（P0-5）
- 新增 `scripts/build-clean.mjs`（各 tsc 包 build 前删净 `dist`）与 `scripts/copy-package-assets.mjs`（复制 `OpenSans-Regular.ttf` 并做 SHA-256 逐字节一致性校验），并由 `scripts/check-dist-clean.mjs` 校验孤儿代码文件与 `exports` 目标存在性。
- 伞包 `@faicad/faijs-all`：`build.mjs` 先确保子包构建、`export *` 冲突改为显式具名导出消解（运行时导出 934 个，4 个同名冲突显式别名消解），构建时同步根 `LICENSE` 到包目录（生成物已加入 `.gitignore`），并补齐 `manifold-3d`、`opentype.js` 运行依赖声明。
- 新增 `scripts/pack-smoke.mjs` 与 L4 隔离安装测试（`packages/core/smoke/install-smoke-consumer.mjs`、`packages/core/test/install-smoke.test.ts`、`vitest.install.config.ts`）：双包 tgz 在临时目录干净安装后验证全 `exports` 子路径导入、根入口 BREP/STEP 往返、默认字体 text（验证打包资产非源码树假绿）、伞包导出冲突消解名与 CLI `check`。
- `pack-smoke` 同时兼容 npm 12 的两种 `npm pack --json` 返回格式（数组 `[{filename, files}]` 与以包名为键的对象 `{ "<pkg>": {...} }`，`files[].path` 无前缀统一规范化）。

### 1.4 发布通道安全收口（P3-4）
- `scripts/publish-all.ps1`：非 `-DryRun` 场景传 `-SkipCI` 直接报错；包 tarball 校验改为核对 `exports` 目标文件与字体资产；`Assert-Tarball` 兼容 npm 12 `pack --dry-run --json` 名称键对象格式。
- 发布顺序收口为先推 `next` dist-tag → `scripts/publish-registry-verify.mjs` 在临时隔离目录从真实 registry 安装并执行消费 smoke（含 staging `next` 版本一致性核验）→ 全部通过后才晋级 `latest`；任一环节失败不晋级 `latest`，支持 `--version=<ver>` 幂等恢复并在失败输出中打印恢复 runbook。
- 发布脚本支持依赖注入（`verifyAndPromote(opts, deps)`），测试用 mock registry 离线验证：smoke 失败 0 次 `dist-tag` 写操作、`next` 版本不符在 smoke 前拒绝、`noPromote` 不写 tag、部分晋级失败重试后报含 runbook 错误。`publish-registry-verify.mjs` 进 `STATIC_GUARDS` 时固定只跑 `--self-test`，绝不触达真实 npm registry。
- `.github/workflows/publish.yml.disabled` 删除并重建为 `.github/workflows/publish.yml`（复用统一 CI `needs` 与同 SHA 约束）。全程只做过 dry-run 与离线 mock 测试，未执行真实发布。

## 2. 类型契约测试体系（P1-3 已完成部分）

- `tsconfig.type-tests.json` 作为独立 tsc 项目由 `typecheck-all.mjs` 自动发现并作为第 13 个任务运行（`ci.mjs` 的 `static` profile 经 `typecheck-all.mjs` 自动覆盖）。
- `scripts/gen-type-tests.mjs`（默认只读 `--check`，`--write` 生成，`--self-test` 自检）为全部 321 个具体子路径生成精确 `paths` 映射与 `packages/core/test-d/exports-subpaths.test-d.ts` 导入冒烟；9 个纯 `declare global` 非模块文件自动改用副作用 `import '...'`。
- `packages/core/test-d/public-contracts.test-d.ts` 用 `expectTypeOf` + `@ts-expect-error` 覆盖 `createRuntime`/`HostPorts`、角度常量导出与脚本函数差异、`Result` 判别联合（规避 const 初始化窄化陷阱）、`FaijsError`/`BrepError`、公开 `box` 参数契约与 `sdk.defineOp` 只接受 `brep` 实现槽（拒绝 `mesh` 槽）。
- `scripts/api-surface-snapshot.mjs --write` 已因本次 `CadRuntime` **仅私有成员/私有方法签名变化**（新增私有 `execQueueTail`/`execQueueDepth` 字段，公开 ctor 与公开方法签名零变化）刷新快照。

## 3. 几何 oracle、变形测试与运行时/错误契约基础（P2-1、P1-4、P1-2 已完成部分）

- `packages/core/test/support/geometry-oracle.ts`：
  - 解析真值公式（box/cylinder/cone/sphere/ellipsoid/torus、球冠、方台、Pappus 回转体体积与面积），解析真值与数值惯性矩闭环自洽；
  - 尺度感知容差 `tolFor`（analytic/nurbs/mesh 三档，`L`/`L²`/`L³`/`L⁵` 量纲缩放）；
  - 非原点双基准 `DUAL_BASES`（原点 + `[1e4, -2e4, 3e4]`）防全局坐标抵消假绿；
  - 独立闭壳网格散度体积/质心/四面体惯性矩特征值/Euler 示性数分析器 `analyzeClosedMesh`（不做面积过滤剔碎三角形以免撕裂闭壳孔洞，焊接容差按坐标 ULP 缩放；只对拓扑坍缩三角形记退化），开壳/非流形/绕向不一致/负体积统一抛带 `code = 'E_OPEN_SHELL_VOLUME'` 的错误。
- `packages/core/test/support/metamorphic.ts`：MR1 刚体不变性、MR2 均匀缩放幂律、MR3 布尔幂等/交换、MR4 容斥律、MR5 De Morgan 与补集切割、MR6 极限连续性收敛阶、MR7a 镜像对合、MR7b 旋转周期（`2π`）不变性，内部创建的临时句柄在 `finally` 释放（调用方传入句柄不越权释放）。
- `packages/core/test/contract/geometry-oracle.test.ts`（18 项测试全绿）在真实 OCCT 内核上覆盖上述解析体、非原点散度、Pappus↔torus 交叉验证、MR1–MR7b，并用 **12 项数值断言变异 + 4 项内核 Proxy 破坏变异**（仅 union 体积膨胀、旋转角篡改、`fuse` 丢第二操作数、`mirror` 忽略平面参考点）证明全部必检出。
- 运行时并发（`packages/core/src/cad-runtime/runtime.ts`）：同实例外部并发 `execute`/`append`/`update`/`retessellate` 进入本实例 FIFO 队列串行执行（队列排空后才释放全局执行锁，锁连续持有防微任务窗口插入），跨实例并发仍同步抛 `RuntimeConcurrentError`（C1 契约不变）。`packages/core/test/cad-runtime/same-instance-serialization.test.ts` 3 项通过；全 `test/cad-runtime/` 目录 48 文件 644 通过、1 存量 skip。
- 错误码（`packages/core/src/api/internal/result-unwrap.ts`）：`toOpFailure` 从错误 message 提取稳定 `E_[A-Z0-9_]{2,}` code 并去重前缀，`result-unwrap.test.ts` 10 项通过。`asUnknownAsInSrc=445` 与 `bareThrowNewError=471` 预算已由 `scripts/quality-budgets.json` 锁定只减不增。

## 4. 未实施 / 未达标项（诚实清单，均不记为完成）

1. **P1-1**：`noUnusedLocals` / `noUnusedParameters` 对 `src` 仍未开启（保持 `false`）；`as unknown as`（445）与 `@ts-expect-error` 存量未清零，仅锁预算防增长。
2. **P1-2**：471 处裸 `throw new Error` 未收敛；`src/api/**` 的 `no-bare-error-in-public-op` eslint 规则与全 op 参数故障注入矩阵未实施；公开业务失败带齐 `code/op/hint` 与「0 处断言整句错误文案」未达成。
3. **P1-3**：`*Deg`/`*Rad` 的 TS 层 XOR 联合类型未改（当前 TS 签名两者仍皆可选，运行期 `resolveAnglePair` 抛 `E_ANGLE_UNIT_CONFLICT`）；`syntax-capabilities.ts` 语法能力矩阵、`check`/`run` 差分测试矩阵与 `map`/`filter`/`flatMap` 高阶函数契约未实施。
4. **P1-4**：`ExecutionContext` 显式贯穿、`currentStmt`/`pending*` 从 `globalThis` 迁出、单位常量改从执行上下文读取、`__resetEngineRegistriesForTests` 移出生产代码均未实施；8 路混合单位并发 50 轮测试未做（当前多实例并发仍受全局锁拒绝而非真并行隔离）。
5. **P1-5**：2 个运行时 SCC（18 模块环 + `sketch-on-plane`↔`profile` 双模块环）未拆解，SCC 数仍 = 2（只锁不增）；type-only SCC 未治理。
6. **P1-6**：句柄计数注入端口、GC 测试确定性 `liveHandles` 改造与 CPU 压力 10 轮零 flaky 验证未实施。
7. **P2-1 剩余范围**：几何 oracle + MR 目前接入的是代表性主力 op（box/cylinder/cone/sphere/torus/revolve/boolean/fillet/chamfer/mirror/rotate/scale 等），尚未达到「50 个主力 op 全部 ≥1 解析 oracle + ≥3 MR」。
8. **P2-2～P2-6**：OCCT↔smlib `common` 全量对拍与 `partial` ≥95% 收敛、拓扑命名与装配身份扰动矩阵、草图 G1-7 28 个 skip 清零（总 skip 仍为 72）与椭圆/B 样条构面精度契约、多格式 roundtrip 黄金语料库、`fast-check` AST/几何 fuzz 与万级面缝合防挂死前置保护均未实施。
9. **P3-1 / P3-2 / P3-3**：v8 分支/行覆盖率基线与 diff-cover ≥85% 硬门禁未实施（API 覆盖存量基线未清零）；Stryker 未接入（几何变异仅以常驻测试形式固化，未做 PR 变异证明模板机器检查）；`bench/` 尚无基准预算 JSON 与 nightly 性能退化 >20% 门禁。
10. **P3-5 与全量验证边界**：`AGENTS.md` 已同步命令表与测试/发布规范，但 `library-dev-guide`/`language-design` 未专项同步；本机 4 核 8.5GB 环境下未全量重跑所有包的完整测试套件（`packages/tests` 完整 `npm run test` 已实测通过：非 parity 688 通过 / 5 skip，parity 12 通过；其余已验证项见 §5 表注）。`ci.mjs --profile=pack-smoke` 7/7、`doc-sync` 10 门禁，以及本次新增/修改的定向测试与 `test/cad-runtime/` 全目录）。GitHub Actions 远端真实 runner 与分支保护 required checks 配置需推仓后由维护者在托管平台确认。

## 5. 复现验证命令（只读或写临时/gitignore 目录）

| 验证项 | 命令 | 已实测结果 |
|---|---|---|
| 静态门禁总集（经统一 runner） | `node scripts/ci.mjs --profile=static` | 首跑中 lint、8 包 API 覆盖、全部静态守卫与守卫 `--self-test` 均通过；typecheck 抓到 `publish-safety.test.ts` 两处 mock 类型标注错误（已修复）。按 `AGENTS.md`「失败项只跑失败项、不重跑整套 CI」铁律，未重跑整套 `static`，修复后单独复跑 `typecheck-all.mjs` 13/13 绿、`doc-sync` 10/10 绿、`npm run lint` 0 error |
| L4 产物与安装 smoke | `node scripts/ci.mjs --profile=pack-smoke` | 7/7 步骤通过（clean build 10 包、dist 洁净/同步、内核 preflight、双包 tgz 结构、隔离消费 runtime smoke、`install-smoke` 2 项） |
| 全量类型检查（13 任务） | `npm run typecheck` | 13/13 tsc 任务 0 error（含 `type-tests`） |
| 全 `LINT_TARGETS` lint | `npm run lint` | 0 error / 0 warning |
| 文档 10 门禁 | `npm run doc-sync` | 10/10 通过 |
| 几何 oracle 与 MR 契约 | `npx vitest run packages/core/test/contract/geometry-oracle.test.ts`（core vitest 配置） | 18/18 通过，含 16 项定向变异检出 |
| 运行时串行与并发契约 | `test/cad-runtime/` 目录 vitest | 644 通过 / 1 存量 skip |
| 发布安全离线 mock 与质量守卫测试 | `packages/tests` 下 `vitest run faijs/quality-guards` | 2 文件 30 项全通过 |
| `packages/tests` 集成测试全量 | 在 `packages/tests` 下经 `npm-cli.js run test` | 非 parity 78 文件 76 通过 / 2 skip、688 用例通过 / 5 skip；parity 12/12 通过（合计 6m35s） |
