# faijs 测试与质量体系改进方案 — 实施记录

## 0. 用户原话（逐字，最重要，方案以此为纲）

> 查看最后一次提交，然后继续Remaining P1/P2/P3 items的任务
>
> 提交和推送了了吗？
> 然后你选择合适的继续推进
>
> 你必须先提交和推送呀
>
> 给我全局记住，所有项目，开发完成代码，并通过测试后，必须立刻推送（默认gitcode），立刻解决冲突。必须频繁同步，这是最高要求。
>
> 好的。继续
>
> 请继续完成未完成的任务。

本轮以此原话为纲核查最后一次提交（`0c797ba5`）并推进 §4 剩余项；已终态项记入 §6、§9、§10，未达标项继续如实保留在 §4。

- **对应方案**：[`2026-12-23-test-and-quality-system-improvement-plan.md`](./2026-12-23-test-and-quality-system-improvement-plan.md)
- **总体结论**：**部分实施完成**。Phase 0（P0-1～P0-6）、P1-3（语言 `check`/`run` 一致性与类型契约）、P1-5（运行时循环依赖清零）与 P3-4（发布安全收口）已全部落地并验证；Phase 1–3 的其余任务完成了基础护栏、几何 oracle / 变形测试工具箱、运行时同实例串行化与性能基准预算/nightly 门禁，其余深层语义、内核、覆盖率/变异与固定基准机标定项尚未实施，详见 §4。方案总状态因此如实保留为「部分实施完成」，不虚标终态。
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
2. **P1-2（终态完成，见 §16、§16.2、§28）**：裸 `throw new Error` 471→0、`no-bare-error-in-public-op` lint 门禁、全 op 参数故障注入矩阵、内核原生码统一 `E_` 前缀、`failedAt.hint` 运行时全覆盖与整句文案断言审计均已收口；`hint` 多数由运行时兜底表生成而非逐处手写（如实保留）。
3. **P1-4（终态，见 §17、§29）**：`ExecutionContext` 显式贯穿、`currentStmt`/`pending*` 去全局、混合单位并发与真实异步 op 交错测试（`cad.load` 与 `cad.import_step` 在 await 处交错）均已落地；裸 async op 内部 await 后续体的通用 ALS 绑定仍未引入（本轮用「入口捕获上下文 + `withExecutionContext` 包住 await 后续体」修复 load/import_step，其余 async op 若在 await 后读上下文仍依赖最近上下文兜底，属已知边界）。
4. **P1-6**：句柄计数注入端口、GC 测试确定性 `liveHandles` 改造与 CPU 压力 10 轮零 flaky 验证未实施。
5. **P2-1 剩余范围**：几何 oracle + MR 已接入代表性主力 op（box/cylinder/cone/sphere/torus/ellipsoid/rect-extrude/部分角 revolveVec/boolean/fillet/chamfer/mirror/rotate/scale 等，见 §8），尚未达到「50 个主力 op 全部 ≥1 解析 oracle + ≥3 MR」。
6. **P2-2～P2-6**：OCCT↔smlib `common` 全量对拍与 `partial` ≥95% 收敛、拓扑命名与装配身份扰动矩阵、草图 G1-7 28 个 skip 清零（总 skip 仍为 72）与椭圆/B 样条构面精度契约、多格式 roundtrip 黄金语料库、`fast-check` AST/几何 fuzz 与万级面缝合防挂死前置保护均未实施。
7. **P3-1 / P3-2 / P3-3 剩余范围**：v8 覆盖率采集与 diff-cover ≥85% / 纯逻辑行 ≥90% 硬门禁已落地（见 §11），但覆盖率全量「只升不降」基线标定与 API 覆盖存量基线清零未实施；P0/P1 修复 PR 变异证明模板机器检查已落地（见 §12），但 Stryker 接入与 L0 抽样 mutation score ≥70% 门禁未实施；本轮已落地基准预算 JSON 与 nightly >20% 退化门禁（见 §6.4），但固定基准机标定与 `scale3d(sphere)` 产品化仍未实施。
8. **P3-5 与全量验证边界**：`AGENTS.md` 已同步命令表与测试/发布规范，但 `library-dev-guide`/`language-design` 未专项同步；本机 4 核 8.5GB 环境下未全量重跑所有包的完整测试套件（`packages/tests` 完整 `npm run test` 已实测通过：非 parity 688 通过 / 5 skip，parity 12 通过；其余已验证项见 §5 表注）。`ci.mjs --profile=pack-smoke` 7/7、`doc-sync` 10 门禁，以及本次新增/修改的定向测试与 `test/cad-runtime/` 全目录）。GitHub Actions 远端真实 runner 与分支保护 required checks 配置需推仓后由维护者在托管平台确认。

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

## 6. 本轮续作（P1-5 终态与守卫路径无关化）

### 6.1 P1-5：运行时循环依赖清零（终态）

- **拆解策略**：用图论模拟找出最小反馈边集，沿用 `api/modeling-attach.ts` 已验证的「叶模块 + 注册槽」模式，不改变任何公开导出或运行时语义（API surface `--check` 100/100 绿）：
  - `api/sketch-on-plane.ts` 的 `PlaneSpec`/`planeSpecName`/`resolvePlane`/`reportSketchFrame` 下沉到叶模块 `api/internal/sketch-plane-spec.ts`，`sketch-on-plane.ts` 原样重导出；`api/profile.ts`、`api/plane-frame.ts` 改从叶模块导入，切断 `profile ↔ sketch-on-plane` 双模块环。
  - `sketch/builder.ts` 的 `builders` WeakSet 与 `isSketchBuilder` 下沉到零依赖叶模块 `sketch/builder-registry.ts`，`op-trace.ts` 改从该叶模块导入，并以 `getRuntimeState().created.has(v)` 内联 `isShape` 判定，使 `op-trace.ts` 成为叶子（不再回链 `shape.ts` 与 `sketch/builder.ts`）。
  - `shape.ts` 对 `api/selection.ts` 的运行时导入改为叶模块 `api/internal/selector-attach.ts`：承载 `SelectorMeshUnsupportedError`（`api/selection.ts` 重导出，保持 `instanceof` 同一类）与 `selectionFromOwner` 注册槽（`api/selection.ts` 模块求值时自注册，异常用 `FaijsError` 携带 `E_SELECTOR_NOT_INITIALIZED`），切断 18 模块大环的 `shape → selection` 反馈边。
- **结果**：`scripts/check-runtime-cycles.mjs` 扫描 532 模块，运行时 value-import SCC = **0**；`scripts/runtime-cycles-baseline.json` 收紧为 `sccs: []`（只减不增门禁现已强制 0 环）。新增 `packages/core/test/contract/runtime-cycle-break.test.ts` 钉死三处叶模块/重导出身份等价性。

### 6.2 守卫自身缺陷修复（保证跨机器可复现）

- `scripts/check-runtime-cycles.mjs`：`compareSccsToBaseline` 过去对入库相对路径再次 `path.relative`，从非仓库根 cwd 调用时全部 SCC 假红；改为以 `rootDir` 为锚统一归一，并补 `--self-test` 覆盖「绝对 current + 相对 baseline」。
- `scripts/api-surface-snapshot.mjs`：`checker.typeToString` 输出含 `import("C:/.../packages/...")` 与 `node_modules` 绝对路径，入库快照在 `d:/Faicad/faijs` 生成，换 checkout 根目录产生 712 项假 `E_API_SIGNATURE_CHANGED`；在 `describeSymbol` 出口统一走 `normalizeSignaturePaths` 归一为 `import("<ROOT>/packages|node_modules/...")`，刷新快照（0 处绝对路径残留）并通过 `--self-test` 路径不变性变异。
- `scripts/gen-type-tests.mjs`：`--self-test` 硬编码 `exact=99, concrete=321`，新增通配模块后误红；改为与 `enumerateSubpaths` 实时计数及生成头注释计数交叉校验，并 `--write` 刷新生成文件（323 具体子路径）。

### 6.3 本轮验证结果（本机定向，未跑 CI 与全量回归）

- 守卫：`STATIC_GUARDS` 全部 30 项（含全部 `--self-test`）0 失败；`npm run lint` 0 error；`npm run doc-sync` 10 门禁全过。
- 类型：`node scripts/typecheck-all.mjs --concurrency=2` 13/13 tsc 任务 0 error（含 `type-tests`）。
- 定向测试：与拆环相关的 12 个文件 134 用例全通过（shape / op-trace / define-op / sketch-builder / selectors / dual-kernel-selector-acceptance / profile-plane-frame / sketch-on-plane-e2e / selectors-to-refs / inline-input-selectors / compat-op），新增 `runtime-cycle-break.test.ts` 3/3 通过。

### 6.4 P3-3 产品性能基准与 nightly 退化门禁（部分完成）

- 新增 `packages/core/bench/product-budget.ts`：显式 `--engine=occt|smlib`，5 轮取中位数，覆盖布尔链、网格离散、STEP 往返三个关键场景；每个场景先做解析真值断言（`E_PERF_BUDGET_CORRECTNESS`），避免几何错误的「加速」被当收益。smlib 的 `importStep` 已知无法重建 OCCT 导出的 STEP 实体，结果中显式记录 `skipped.stepRoundtrip = E_SMLIB_STEP_IMPORT_UNSUPPORTED`，并由预算的 `expectedSkipped` 锁定，杜绝静默跳过。
- 新增 `scripts/perf-budget.json`（本机标定基线，`calibrationNote` 声明固定基准机启用前需重标定）、`scripts/check-perf-budget.mjs`（`ms > baselineMs * 1.2` **且** 绝对增量 > 10ms 才判退化，缺场景/多场景/跳过集合漂移一律判红，附 `--self-test`）、`scripts/run-perf-budget.mjs`；`quality-manifest.mjs` 新增 `PERF_BUDGET_FILE`，`ci.mjs` `nightly` profile 接入 `perf-budget:occt` 与 `perf-budget:smlib` 两步。
- 验证：`check-perf-budget --self-test` OK；`run-perf-budget --engine=occt` 与 `--engine=smlib` 均 OK；负向变异（把 `stepRoundtrip.baselineMs` 临时改为 10）检出 `E_PERF_REGRESSION` 并非零退出；`check-quality-manifest-sync` OK。

## 7. P1-3 语法能力矩阵与 check/run 差分门禁（部分完成）

- 新增 `packages/core/src/lang/syntax-capabilities.ts` 零依赖叶模块：单一事实源声明 19 类 JS 子集构造的 `{ staticCheck, exec, errorCode, cases }`，覆盖 `const`/`let` 重赋值、别名赋值、解构、对象/数组展开、三元、`if/else`、函数声明、箭头回调、数组字面量、`map`/`filter`/`flatMap`、可选链、模板字符串、模块 import、循环族与三类用例（正例 16 / 负例 8 / 边界 4，共 28 条），附 `assertSyntaxCapabilityMatrix()` 自检。
- 消除真实「静态承诺 ≠ 执行事实」不一致：
  - `map`/`filter`/`flatMap` 等 9 个数组高阶方法的回调内调用已装配命名空间（`cad.*`）过去 `check` 放行、执行期报 `E_CONTROL_FLOW`；现由 `metadata-extractor.ts` 全 AST 咽喉点 `assertNoBannedControlFlow` 静态同码拒绝，`direct-executor.ts` 与预扫描器共用 `HOF_WITH_CALLBACK` 常量（单一事实源）。
  - `LOOP_REWRITE_HINT` 过去示例 `specs.map((s) => [cad.cylinder(...)])` 本身会被执行拒绝，现改为可执行平铺写法，并由差分测试解析断言 hint 片段可 check + execute。
  - `parseObjectValue` 的对象展开 `E_VALUE` 过去用 `lineOf` 未扣封装头偏移，报出不存在的第 3 行；现 `ValueParseCtx` 携带 `lineOffset`，改用 `userLineOf` 归一到用户行号。
- 同步契约文档：`docs/api-contract.zh.md`、`docs/language-design.zh.md`、`docs/language-design.md` 明确 comprehension 回调的安全子集与 `E_CONTROL_FLOW` 拒绝口径。
- 新增 `packages/core/test/lang/check-run-differential.test.ts`（37/37 通过）：矩阵自动生成正/负/边界用例，逐条断言 `check` 首错码与精确行号、执行期同码失败；另含 6 条变异语料与一处如实记录的静态放行边界（未知 op 由执行报 `E_UNKNOWN_MEMBER`）。
- 规则 B2（表达式层裸量纲混算）：`metadata-extractor.ts` 的常开 `checkOperatorDimSemantics` 补 `+`/`-` 两侧具体量纲冲突判据（复用 `findDimConflict` 输出左右表达式与量纲，保留 0 例外与 R5 不可判放行），`const a = 10 * MM + 5 * DEGREE` 由 `check` 与 `execute` 双端同报 `E_DIM_MISMATCH`；`operator-dim-semantics.test.ts` 新增 2 项用例。
- `*Deg`/`*Rad` TS XOR 联合类型已落地，见 §9。

## 8. P2-1 扩展解析 oracle 与 MR（增量推进）

- `test/support/geometry-oracle.ts` 新增 `partialAnnularRevolveTruth(innerR, outerR, height, axisX, angleRad)`：由柱坐标积分给出部分角（0, 2π] 空心圆柱环的 V/A/质心闭式真值，含 `θ < 2π` 径向切面面积项与 2π 整圈时的切面消失边界；纯数学、无内核依赖。
- `test/contract/geometry-oracle.test.ts` 新增 3 项扩展测试（21/21 通过）：
  - `makeEllipsoid`：双坐标基准解析 V/质心/网格体积 + MR1 刚体不变性与 MR2 等比缩放幂律；如实记录 OCCT 极点三角化存在 2 个零面积退化三角形，不放宽严格闭壳流形守卫。
  - `revolveVec` 部分角回转：π/2、π、2π 三档解析 V/A/质心全吻合，并钉住角度可加变形关系 `V(π/2)+V(π/2)=V(π)`、`V(π)+V(π)=V(2π)`。
  - `makeRectangle + extrude`：矩形棱柱解析 V/A/质心 + MR2 等比缩放幂律。

## 9. P1-3 `*Deg`/`*Rad` TS XOR 联合类型与 API 快照确定性（增量推进）

- 新增 `packages/core/src/units.ts` 导出的通用类型 `AnglePair<Base, Extra>`：`<Base>Deg`（度）与 `<Base>Rad`（弧度）至多提供一个，编译期落实 `resolveAnglePair` 的 `E_ANGLE_UNIT_CONFLICT` 互斥语义（显式 `undefined` 视为未提供，与运行期一致）；经 `packages/core/src/index.ts` 公开发布。
- 应用到公开契约：`WedgeParams`、`RotateTransform`（`packages/core/src/shape/types.ts` 由 `interface` 改为基于 `AnglePair<'angle', ...>` 的类型别名）、`CadAPI.wedge`（`packages/core/src/api/api.d.ts` 由 `packages/core/scripts/gen-api-dts.ts` 重新生成）。
- `packages/core/test-d/public-contracts.test-d.ts` 新增第 6 节正反契约断言：仅 Deg / 仅 Rad / 显式 undefined 通过；双填、非 number、以及 `CadAPI.wedge` 双填均由 `@ts-expect-error` 锁定。
- `scripts/api-surface-snapshot.mjs` 修复两类跨进程非确定性假红：TS 私有 unique-symbol 数字 ID 从仅 `__@dispose@\d+` 泛化为 `__@<TAG>@<ID>`；纯字符串字面量联合按字典序归一（`"length" | "angle"` 与 `"angle" | "length"` 等价）。`--self-test` 增补字面量联合断言，快照刷新后连续两次 `--check` 稳定通过。
- 验证：13 job `typecheck-all` 全通过；`api-surface-snapshot --self-test` / `--check` 通过；角度单位与 api-dts 同步定向测试 7 文件 64 用例全通过。

## 10. P1-3 终态：其余双后缀接口全部并入 AnglePairs XOR

- `packages/core/src/units.ts` 新增 `AnglePairs<Bases extends readonly string[], Extra>`：对多个 `<Base>` 各自施加 `AnglePair` 互斥，各组独立（`minDeg` + `maxRad` 合法，`minDeg` + `minRad` 编译期报错）；经 `packages/core/src/index.ts` 公开发布。
- 改造为 XOR 契约的双后缀接口：`JointSpec` / `JointDofSpec`（`api/assembly/joints.ts`）、`JointOptions`（`api/assembly/solvers/joints-kinematics.ts`）、`AngleConstraint`（`api/assembly/types.ts`）、`DovetailSplitParams.groove`（`shape/types.ts`）、`DovetailGrooveParams`（`cad-runtime/csg-port-types.ts`）、`GrooveParams`（`api/brep-operations/joinery-brep.ts`）及消费侧 `packages/mesh/src/extra/mesh/fai_split.ts` 的 `groove` 参数。`buildJoint` 直接透传 `JointSpec` 作为 `JointOptions`（结构子类型），保留 resolver 对旧裸名的显式失败语义。
- `packages/core/test-d/public-contracts.test-d.ts` 新增第 7 节正反契约断言（跨组混用 Deg/Rad 通过、同组双填 `@ts-expect-error` 锁定），覆盖 `AnglePairs`、`JointSpec`、`JointDofSpec`、`AngleConstraint`、`DovetailGrooveParams`、`DovetailSplitParams`；`test/api/assembly/joints.test.ts` 的 `revolute()` 辅助约束为仅 Deg 覆盖项，避免拆散 XOR。
- 刷新 `scripts/api-surface-snapshot.json`（100 exports 键 / 324 具体子路径），连续两次 `--check` 稳定通过；13 job `typecheck-all`、运动副与角度单位定向测试 6 文件 55 用例、静态守卫与 `lint-all` 全绿。至此 **P1-3 终态**。

## 11. P3-1 v8 覆盖率采集与 diff-cover 硬门禁（增量推进）

- 新增 `packages/core/vitest.coverage.config.ts` 与 `packages/core/package.json` 的 `test:coverage` 脚本：仅采集时启用 v8 provider，输出 istanbul 兼容 `coverage-final.json` 至 `out/coverage/core/`，不拖慢默认 `vitest run`。
- 新增 `scripts/diff-coverage.mjs`：解析 `git diff --unified=0` 的新增行并与 coverage 的 `statementMap`/`branchMap` 对齐；PR 变更行分支覆盖率 ≥85%、纯逻辑目录（`packages/core/src/lang/`、`units.ts`、`geometry2d/`）变更可执行行 ≥90%；无可执行的变更行（文档/注释/类型声明）放行，覆盖率文件缺失 `E_COVERAGE_MISSING` 判红。附 `--self-test` 覆盖 6 类正/负场景（含「行覆盖 100% 但分支 50% 仍判红」）。
- `scripts/quality-manifest.mjs` 纳入 `diff-coverage-selftest` 静态守卫与 `DIFF_COVERAGE_FILE`；`scripts/ci.mjs` 在 `pr-fast` / `merge-queue` 的测试阶段后追加 `coverage:collect`（看门狗包裹）与 `coverage:diff-cover`（`--base=${CI_DIFF_BASE || origin/main}`）两步。
- `packages/tests/faijs/quality-guards/quality-guards.test.ts` 新增 4 项 diff-cover 单测与 profile 接线断言；顺手把 `publish-safety.test.ts` 中硬编码的 `expectedCount=99 / concreteCount=321 / 99+222` 改为与 `packages/core/package.json` exports 实时交叉校验（修复此前新增子路径导致的假红），质量守卫 2 文件 34/34 通过。
- 端到端验证：真实 `coverage-final.json` + 合成 diff，已覆盖行 `status=ok`（branch 4/4、line 100%），未覆盖行 `E_DIFF_BRANCH_COVERAGE` + `E_DIFF_LINE_COVERAGE` 非零退出；本机未跑全量覆盖率采集（遵守本机禁全量回归），全量「只升不降」基线标定留待 CI 固定机器。

## 12. P3-2 P0/P1 修复变异证明模板机器检查（增量推进）

- 新增 `scripts/mutation-proof.template.json`（`target` / `mutation` / `baseline` / `detected` / `test` / `command`）与 `.github/PULL_REQUEST_TEMPLATE.md` 中的必填字段说明。
- 新增 `scripts/check-mutation-proof.mjs`：仅当提交标题或 PR 正文显式标注 `[P0]` / `[P1]`（或 `P0/P1 bug|fix|defect|regression`）时触发，避免把 `P1-3` 之类任务编号误判；校验 `detected === true`、字段完整性、测试文件真实存在于仓库、`command` 可复跑对应测试，附 `--self-test` 覆盖 6 类正/负场景。
- `scripts/quality-manifest.mjs` 纳入 `mutation-proof-selftest` 静态守卫；`scripts/ci.mjs` 在 `merge-queue` 追加 `mutation-proof:enforce`（支持 `CI_PR_BODY` / `CI_COMMIT_MESSAGE` 与 `FAIJS_MUTATION_PROOF` 环境变量）。
- `packages/tests/faijs/quality-guards/quality-guards.test.ts` 新增 3 项测试（模板字段一致、标记分类、完整/缺失/未检出证明判定），质量守卫 2 文件 37/37 通过。

## 13. P2-4 增量：草图 G1-7 交叠切分能力补齐与 skip 72→57

- 新增 `packages/core/src/sketch/arrangement.ts`（纯 2D 数据、零内核依赖）：按 FreeCAD Sketcher `makeInternals` 语义计算草图边的平面排列最小有界面。要素：
  - 解析交点（line×line / line×arc / arc×arc）及自交；非 line/arc 曲线按既有精度契约折线化（64 弦 / 每跨 6 点）；**相切（`disc`/`h²` 退化）不算交点**，避免破坏既有嵌套孔组织。
  - 原子边按交点参数切分、顶点按 `JOIN_TOL` 合并、无向边身份含曲线签名（两圆交叠时同一对交点间存在 4 条不同圆弧）。
  - DCEL 半边遍历用**出/入切线角**而非弦方向排序（同端点双弧的弦方向退化），顺时针最近规则枚举左侧最小面；有符号面积用 Green 定理精确积分（含圆弧贡献，弦 shoelace 对双弧月牙退化为 0）。
  - 仅当存在严格内部横穿交点或最小面数与端点链结果不同时启用；无交叠草图保持 `extractContours` + `organiseBlueprints` 的精确孔、曲线与命名语义。
- `packages/core/src/sketch/faces.ts` 的 `shapeFromGeoms` 接入 `extractArrangementContours(freeGeoms) ?? extractContours(freeGeoms)`。
- `packages/core/test/sketch/internal-faces-port.test.ts`：15 个 `BLOCKED:G1-7` 用例转绿（两圆交叠 3 面 89.46/224.70/224.70、两矩形 75/25/75、对角线 50/50、十字 5 面、三方/四方交叠等），并按解析真值校正 3 个嵌套用例的移植期望（GOTCHA：OCCT 带孔轮廓是 1 个 face + inner wire，面积为外轮廓减孔面积，非 2 个 face / 未扣孔面积）。`scripts/skipped-tests-baseline.json` 的 `maxSkipCount` 从 72 收紧到 **57**（17 G1-7 中 15 个转绿；余 2 个 fig8 用例与 11 个 G3-5 空体命名用例保留，fig8 根因更正见 §14）。
- **未解决（如实保留）**：G3-5 的 11 项元素命名仍待拓扑命名能力补齐，不得移出 skip 台账；2 个 fig8 用例当时归因于 DCEL 切线角重合，后经上游源码核对推翻（见 §14）。
- 验证：`test/sketch/` 全目录 48 文件 638 通过 / 41 skip；`packages/tests/faijs` 草图相关 4 文件 53 通过 / 1 skip；`typecheck-all` 13/13 绿；`npm run lint` 0 error；`check-skips` 57/57 绿。

## 14. P2-4 增量：fig8 B 样条移植 fixture 修正与 skip 57→55

- **根因更正（推翻 §13 的 DCEL 切线角诊断）**：上游 `../FreeCAD/src/Mod/Sketcher/SketcherTests/TestSketchInternalFaces.py:59-76` 的 `add_figure8_bspline` 调用 `Part.BSplineCurve().interpolate(pts)`，9 个点是**插值拟合点**而非极点；移植测试误把它们当作显式 poles/knots 构造 clamped B 样条，得到的是单瓣非自交闭合曲线（36 段、1 面），与 DCEL 旋转无关。
- `packages/core/test/sketch/internal-faces-port.test.ts` 改用 `interpolateBSpline(fig8FitPoints, 3)` 复现真实 8 字曲线（经过原点 3 次，两瓣各 18 段）；两处 `it.skip` 转绿并补精确面积断言（每瓣 71.2865，总 142.5731，均满足上游 `Area > 1.0`），文件头加 `GOTCHA (G1-7 B-spline fixture)`。`scripts/skipped-tests-baseline.json` 的 `maxSkipCount` 从 57 收紧到 **55**（仅余 11 个 G3-5 命名 + 其余 44 处既有 skip）。
- 验证：`internal-faces-port.test.ts` 45 用例 34 通过 / 11 skip；`check-skips` 55/55 绿。

## 15. P1-1 增量：`noUnusedLocals/Parameters` 全局开启与存量清零

- `tsconfig.base.json:7-8` 开启 `noUnusedLocals: true` 与 `noUnusedParameters: true`（仅文档示例 `tsconfig.host.json` 与 `scripts/doc-typecheck.ts` 显式豁免，避免文档代码块误报）。
- 清零 93 处唯一 TS6133/TS6138/TS6196 存量（core `src` 21、core `test` 48、其他包 `test`/`scripts` 24），涉及 69 个源码/测试/脚本文件。处理口径：
  - 内部函数参数改 `_` 前缀；**导出函数参数不改参数名**（API 签名快照含参数名），改用 `void <param>` 消费以零签名变更。
  - 编译期完整性守卫 `type _Assert*Api` / `type _OcctSatisfies` 等在类型别名后加 `void (undefined as <name> | undefined)` 消费，保留编译期断言能力、不扩张公开 API 且不增加 `asUnknownAsInSrc` 预算（保持 445）。
  - 删除无副作用的死函数/死常量/未用导入，并清理其连锁未用依赖；`ModuleRegistry.securityPolicy` 构造参数属性以 `void this.securityPolicy` 消费，保持构造签名不变。
  - 删除 `CadRuntime.updateDirectText`（私有无调用）与 `accumulatedIds`（私有无读）及其 `StmtId` 导入。
- 防回退：`scripts/check-tsconfig-paths.mjs` 增加断言，`tsconfig.base.json` 的 `noUnusedLocals/Parameters` 任一为 `false` 则静态门禁红。
- `scripts/api-surface-snapshot.json` 刷新（`--write`）：5 个子路径的 `CadRuntime` 签名差异经成员集合 diff 核对，仅删除 `accumulatedIds` 与 `updateDirectText` 两个私有死成员，公开签名零变化。
- 验证：`typecheck-all` 13/13、全量 `lint` 0 error、`doc-sync` 10/10、`check-skips` 55/55、`check-tsconfig-paths` 与 `check-quality-budgets`（`bareThrowNewError=471`、`asUnknownAsInSrc=445`）绿；本轮 47 个 test 目录改动文件定向回归 46 通过（`core` 38 文件 363 通过 / 1 基线红 + 其他包 9 文件 103 通过）。
- **未解决（如实保留，与本轮无关）**：`packages/core/test/api/occt-s4-curve-sketch-contract.test.ts:138` 断言的正则 `/E_OP_FAILED|E_BREP_UNSUPPORTED|E_EXPORT_BREP_NO_BREP/` 与 `curveDegreeElevate` 实际抛出的 `E_CURVEDEGREEELEVATE_NO_BREP` 不符（HEAD 基线已红；该文件本轮仅改 `_mode` 参数名，不影响该断言）。`npm run test:workspaces:watchdog` 单跑 300s 预算被 core 测试量触发看门狗超时（非测试失败），CI 按 manifest 逐包执行。
- **后续更正**：上述基线红已由远端 `048dc4a9` 修正为 `/E_CURVEDEGREEELEVATE_NO_BREP/`，本仓同步至 `272b442e` 后归零。

## 16. 批次 A（P1-2）：错误契约、lint 门禁与全 op 故障注入矩阵

- **A1 错误构造与边界归一**：`FaijsError` / `faijsError` 增加可选结构化 `op` 字段并进 `toJSON()`；`api/assert.ts` 全部参数守卫改为 `faijsError` 带稳定 `E_ARG_*` 码与 `hint`，新增 `assertString`/`assertArray`/`assertObject`；`defineOp` 的 `E_SKETCH_BUILDER_UNBUILT` 改为带 `op`/`hint` 的 `OpError`；`cad-runtime/runtime.ts` 的 `directFailedAtOrThrow` 补 message 内 `E_` 码提取与 `hint` 透传（优先级：enriched code > `.code` > message 码），使裸 Error（如 query 辅助函数）也在 statement 边界暴露 `failedAt.code`。
- **A2 lint 门禁与存量收敛**：新增 `scripts/eslint-plugin-faijs.mjs` 自定义规则 `faijs/no-bare-error-in-public-op`（仅对 `packages/core/src/{api,brep}` 生效，按 `scripts/no-bare-error-allowlist.json` 逐文件允许计数）+ `scripts/gen-bare-error-allowlist.mjs` 同步/校验；规则经负向变异证明（削减白名单 1 项 → eslint 红、恢复 → 绿）。AST codemod 将 252 处 `throw new Error('E_XXX: ...')` 转为 `faijsError('E_XXX', ...)`（message 逐字兼容），并补齐 5 处无码/TypeError 泄漏点；裸 `throw new Error` 预算 **471 → 208**（第一阶段目标 ≤250 达成，白名单同步 74 文件 208 处）。
- **A3 全 op 故障注入矩阵**：新增 `packages/core/test/api/op-fault-injection-matrix.test.ts`，以 `lang/symbol-table.generated.ts`（224 个 cad 脚本面 op）为单一事实源，每 op 注入 null/错类型/越界负值 3 类（672 例），另在 L1 直连层对 18 个代表性几何 op 注入 mesh-only 无 BREP 柄形状（第 4 类）。断言：失败必须带稳定机器码（`E_` 业务码或 `INVALID_SHAPE_ID` 等内核大写下划线码）、不得泄漏 TypeError 文案、不得静默成功（17 个语义上接受任意/空输入的结构与元数据 op 显式列入宽容白名单并断言不含几何 op）。
- **矩阵暴露并修复的真缺陷**：`torus(-1, -999, 0)` 曾因 `primitiveFns.ts` 缺参数守卫直接进 OCCT 病态几何挂死，已补 `torusBrep`/`ellipsoidBrep`/`makeBaseBoxBrep` 正值守卫；同时补 `helix`/`loft`/`shell`/`sweepRaw`/`convexHull`/`thread`/`locate`/`generalNoteLines`/`viewCamera`/`joints` 三函数/`explainSelector`/`explainSelection`/`faceNormal`/`asset` 的参数守卫与带码拒绝。
- `scripts/api-surface-snapshot.json` 刷新：`FaijsError`/`faijsError` 的 `options` 新增可选 `op?: string`（向后兼容扩展），并补入远端新增的 `./op-alias`、`./deprecated-op-names` 两个子路径。
- **未解决（如实保留）**：裸 `throw new Error` 仍余 208 处（后续按 ≤80 → 0 收敛）；部分业务失败返回内核原生码（如 `INVALID_SHAPE_ID`）而非 `E_` 前缀，且 `hint` 未对全部存量逐条补齐；「测试 0 处断言整句错误文案」未全量审计。

### 16.1 批次 A 续作：裸 Error 第二阶段收敛（208 → 70，达成 ≤80）

- 将 `packages/core/src/brep/**`（11 文件 51 处）与 `api/assembly/**`（11 文件 28 处）整目录收敛，另收敛 `align` / `appearance` / `curve-sketch` / `extrude` / `screw` / `transform` / `boolean-op` / `feature-repair` / `solid-offset` / `surface-face` / `surface` / `wire-on` / `measure-query` / `half-space` 共 14 文件 59 处，合计 **36 文件 138 处** 改为 `new FaijsError(code, ...)`；**message 逐字保留**（不改变既有文案断言），结构化 `.code` 补齐（含动态码如 `` `E_${op.toUpperCase()}_NO_BREP` ``）。
- 新增稳定错误码覆盖 BREP 内核/导出/文本/SVG/DXF/引擎注册、装配约束与求解、对齐/外观/曲线草图/挤出/螺钉/变换/曲面/线面构造等各族。
- 白名单 74 文件 208 处 → **38 文件 70 处**；`scripts/quality-budgets.json` 的 `bareThrowNewError` 收紧为 **70**。
- 验证：`gen-bare-error-allowlist` 与 `check-quality-budgets` 绿；`typecheck-all` 13/13；改动文件 eslint 0 error；受影响定向回归 35 文件共 485 通过 / 2 skip（含全 op 故障注入矩阵 224 op × 3 类、curve-sketch 契约、screw、extrude、assembly/joints、brep-ops、export/step、svg/text、dxf、place/mirror/measure 等）。
- **未解决（如实保留）**：裸 `throw new Error` 当时余 70 处（已在 §16.2 全部收敛至 0）；`hint` 尚未逐条补齐；内核原生码统一 `E_` 前缀与整句文案断言审计仍待后续。

### 16.2 批次 A 收尾：裸 Error 清零（70 → 0）

- 将剩余 38 文件 70 处全部改为 `new FaijsError(code, ...)`（message 逐字保留），覆盖 `brep-operations`（brepHelpers/straightSkeleton/threadFns）、`cadquery-selectors/face`、`chamfer`、`engine-namespaces`、`fai`、`geom-types`、`import-step`、`internal`（dual-form-args/l3-bridge/planar-ruled-loft/svg-asset-resolver）、`loft(-advanced)`、`measurement`、`nurbs-surface`、`pattern(-object)`、`place`、`pmi`、`primitives`、`punch-hole`、`replicate`、`revolve`、`shell`、`sketch-builder`、`sketch-on-face/surface`、`split`、`sweep`、`thicken`、`validate-solid`、`view-parts/view-projection`。
- `scripts/no-bare-error-allowlist.json` 收敛为空 `{}`（0 文件 0 处），`scripts/quality-budgets.json` 的 `bareThrowNewError` 收紧为 **0**；自定义 lint 规则自此对 `api/**` 与 `brep/**` 任何新增裸 `throw new Error` 直接报错。
- 验证：`gen-bare-error-allowlist` 与 `check-quality-budgets` 绿（`bareThrowNewError=0`）；`typecheck-all` 13/13；改动文件 eslint 0 error；定向回归 21 文件 210 通过（args-positional/dual-form、threadFns、straightSkeleton、punch-hole、revolve、shell、sketch-builder、split-by-plane、sweep-guard、validate-solid、loft-diagnostics、chamfer、assembly preview/validate、view-export、全 op 故障注入矩阵）。
- **未解决（已由 §28 收口）**：本阶段遗留的「内核原生码 `E_` 前缀、`hint` 全量与整句文案断言审计」已在 §28 完成并验证。

## 17. 批次 B（P1-4 + P1-6）：执行上下文隔离与句柄生命周期确定性

- **B2 显式 `ExecutionContext`**：`runtime-state.ts` 新增 `ExecutionContext`（`id` + 独立 `FaijsRuntimeState`）及 `createExecutionContext` / `getGlobalExecutionContext` / `withExecutionContext` / `getActiveExecutionContext` / `getLastExecutionContext` / `bindNamespacesToExecutionContext`；`getRuntimeState()` 按「活动上下文 → 最近一次运行时执行上下文（宿主侧执行后读取 / 直接 API 调用续体）→ 进程级 globalThis 兜底」解析，`CadRuntime.dispose()` 清理最近上下文指针。`direct-executor.ts` 持有 `execCtx`，语句锚点、keep、pending 元数据收编、输出身份登记与句柄作用域全部在 `withCtx` 中执行；`runtime.ts` 改为按实例 FIFO 串行（跨实例并发获准，不再抛 `E_RUNTIME_CONCURRENT`），构造期把单位/角度全局表写入自身 `execCtx.state.scriptGlobals`，`claimBackends()` 同时写入本实例 `execCtx` 与 `configureGlobalBackends()` 进程兜底（直调 `DirectExecutor` / 宿主 API 兼容）；`defineOp` 保留同步/异步实现形态并在 wrapped 入口捕获执行上下文包裹上抛错误映射与 trace settle；`pmi/registry.ts`、`op-effect.ts`、`sketch/builder.ts`、`interp/env.ts`、`lineage.ts` 的模块级可变状态收进执行上下文；Shape 建模/外观/PMI 方法、草图 builder 方法与拓扑解析按所属上下文绑定。`lineage.ts` 的 globalThis 共享条目改为 `{ version, graph: runtimeLineage, raw }`：对外 `graph` 保持工厂恒等契约，内部各 runtime 使用各自 `LineageGraph`；无活动上下文时优先最近运行时图。此前尝试过的 thenable 包装 `awaitInExecutionContext` 经实测无法跨原生 `await` 保持活动上下文，已整体移除；异步 op 的 await 后续体暂由最近上下文兜底承载。
- **B3 句柄计数与确定性**：`ports.ts` 增加 `HandleCounterPort`（`onAllocate` / `onRelease(handle, 'explicit' | 'collected')`）与 `HostPorts.handleCounter`；`runtime-state.ts` 增加 `beginHandleScope` / `recordHandleAllocation` / `endHandleScope(discard)`，失败语句回滚临时句柄；`shape.ts` 在 `attachBrep` 时登记分配、释放按显式/GC 两类回调计数；`runtime.ts` 在失败语句与 dispose 路径接入释放计数。新增 `test/support/handle-counter.ts` 与 `native-handle-lifecycle-deterministic.test.ts`（成功脚本 live == solidCache、失败 op 临时句柄零泄漏、dispose 归零不再产生释放事件）。
- **GC 压力套件独立 project**：新增 `packages/core/vitest.gc.config.ts`（`pool: threads`、单 worker、`fileParallelism: false`，仅含 2 个 GC 测试文件）；`vitest.config.ts` / `vitest.coverage.config.ts` 排除 GC 文件并新增 `test:gc`；`scripts/quality-manifest.mjs` 增加 `gc-stress` 特殊套件（`profile: 'always'`）并登记两个 GC 文件，`scripts/ci.mjs` 支持 `isAlways`；`__resetEngineRegistriesForTests` 移入 `test/support/engine-registry-reset.ts`，生产 `registry.ts` 不再导出 reset。
- **验证补强与暴露缺陷**：`concurrency-isolation.test.ts` 扩为 2 用例：8 runtime × 50 轮混合单位/异步延迟注入 + 4 个真实 OCCT runtime 并发执行 `box/union` 3 轮（按 pad 注释校验语句锚点 `s<line>` 与 outputs）；新增 `native-handle-lifecycle-deterministic.test.ts` 4 用例。首轮全量 core 回归（当时为 `98 failed | 6289 passed`，失败集中在 4 个文件：`direct-executor` 60、`exec-backend-diff` 21、`script-globals` 16、`update-incremental` 1）暴露真缺陷：`claimBackends()` 末尾的进程兜底调用 `configureBackends()` 在新增的最近上下文兜底下写到了上一次 runtime 的隔离状态，导致直调 `DirectExecutor` 读不到全局 backends；改为显式 `configureGlobalBackends()` 写入进程级 globalThis 状态后 4 文件 197 用例全通过。其余定向修复：`handle-bridge.ts` 的 `api/faijs-error` 叶子依赖纳入 l1 架构白名单；草图 builder 链式终端与 Shape 建模方法脱离上下文 → 绑定所属 `ExecutionContext`；`op-trace.ts` 的 `traceQuery` 异步结果回调补捕获上下文；`lineage.ts` 共享条目修复 `entry.graph === runtimeLineage` 恒等与 last-context 挂接。
- **定向验证**：原失败 13 文件 80 用例（含 step-heal/import-multi-solid 诊断、op-trace、建模方法、STEP compound 等）全通过；`concurrency-isolation`（50 轮 + 真实 OCCT 并发）、`native-handle-lifecycle-deterministic` 共 15 文件 86 用例通过；GC 套件单次 2 文件 15 通过（27.7s，单线程），另做 **10 轮并行压力（5 并发 × 2 批，每批伴随 2 个 CPU burner）每轮均 2 文件 15 用例通过、零 flaky**；`typecheck-all` 13/13 通过；`lint-all` + `check-lib-layering` 通过；**全量 core 套件 604 文件 6387 passed / 47 skipped / 0 failed（1157.32s）**。
- **未解决（边界收窄，见 §29）**：真实异步 op 在原生 `await` 之后的内部续体仍无 ALS 级上下文绑定；本轮已补「两个真实异步内核 op 在 await 处交错」测试并修复 `cad.load`/`cad.import_step` 的 await 后续体上下文丢失（否则命名血统 origin 变 `null`），其余未显式捕获上下文的 async op 仍依赖最近运行时上下文兜底；`getRuntimeState()` 的最近上下文兜底也会让运行时外的 `configureBackends()` 写入最近 runtime 状态而非进程全局，这是兼容直调 API 测试的有意取舍，后续若要求严格全局语义需提供独立显式入口。

## 18. 批次 C 启动（P2-2 首批）：OCCT↔smlib 双引擎对拍与 `partial` 分类验证

- **对拍基础设施**：新增 `packages/core/test/support/engine-parity.ts`：`runScriptOnEngine(engine, script, part='part')` 每次重置引擎注册表、注册指定内核并创建独立 `CadRuntime` 执行脚本，返回统一 `EngineMetrics`（volume/area/centroid/tight bbox/dims/nSolids/nFaces/nEdges/isValid/shapeType）；失败返回带 `callee/code/message` 的结构化结果；`finally` 释放 runtime 并重置注册表。`parityTolerance(occt)` 给出跨引擎容差：体积相对 2e-4、面积相对 1e-3、质心绝对 `max(5e-3, 2e-4 × bbox 对角线)`、bbox 绝对 1e-3；`getBoundingBox(shape, false)` 与 OCCT 逐位一致（`true` 存在 padding 差异）。
- **common op 对拍矩阵**：新增 `packages/core/test/parity-engines/common-ops.test.ts`（27 组非对称参数脚本 + 1 个覆盖台账，共 28 用例），覆盖 `box/cylinder/cone/sphere/torus/wedge/union/subtract/intersect/fillet/shell/linearPattern/circularPattern/gridPattern/mirror/mirrorJoin/translate/rotate/scale/scale3d/drill/pocket/extrude/revolve/loft/sweep/splitByPlane`，每个脚本同时比对体积、面积、质心、bbox min/max、dims、nSolids/nFaces/nEdges、isValid。覆盖台账以 `CAD_KERNEL_MAP`（226 个 cad op：common 150 / occt-only 76）为单一事实源，校验所有触达 op 的 `kernel === 'common'` 且覆盖 op 数 ≥ 28。已逐项登记引擎表示差异（`allowed` 含 OCCT 值、smlib 值、原因）：`union` nFaces 22 vs 14、nEdges 44 vs 36（OCCT 未 unify 共面分割片，smlib 合并，几何度量一致）；`subtract` nSolids 2 vs 1、`linearPattern` nSolids 3 vs 1、`circularPattern` nSolids 4 vs 1、`mirrorJoin` nSolids 2 vs 1（多体容器表示差异，几何度量一致）；`sphere` nEdges 3 vs 1（OCCT 球面带接缝/极点退化边，smlib 解析球仅 1 边）。
- **`partial` 分类器与已知语义差异**：新增 `packages/core/test/parity-engines/partial-ops.test.ts`（6 用例）。断言 `CAD_PARTIAL_MEMBERS` 仅 `['chamfer','loft']`，`analyzeEngineCompatibility` 在 smlib 上 verdict=partial（chamfer/loft partial、box ok），在 occt 上 verdict=ok；CLI `check --engine smlib --strict --json` 对含 chamfer 的脚本返回非零、`ok:false`、`engine.verdict='partial'`、chamfer 语句 `status='partial'` 且 `errors` 含 `stage='engine'`。运行期：`chamfer` 局部选边（`edges:'>Z', type:'equal', width:1.5`，20×10×10 box）OCCT 成功（volume≈1937、10 面、20 边、valid），smlib 以 `E_CHAMFER_NO_PER_EDGE` 拒绝（message 含「请求 4 条边…共 12 条」）；`chamfer` 全边集合双方均成功但存在已知几何差异（OCCT 26 面 / volume≈1838 vs smlib 18 面 / volume≈1917.159，相对差 >2%，均 valid），测试显式断言不将其当作 parity；`loft` 两开口 wire 截面双引擎一致；`loft closed` 双引擎均以 `E_LOFT_CLOSED_SECTIONS` 失败。
- **真缺陷修复**：`packages/core/src/smlib-kernel/smlibKernel.ts` 的 `isValid(shape)` 原直接 `primitives.isSolid(shape)`，会把 compound 判为 false；改为 `compoundKidsOf(shape)` 存在时递归 `kids.every(isValid)`，对齐 OCCT BRepCheck 语义，修复 `gridPattern` 等 compound 结果 `isValid=false`，从而纳入对拍的 `gridPattern` 能通过有效性比对。
- **远端基线对齐（拉取 `b98be497`/`331153df` 后的必要清理）**：`b98be497` 新增的 2 处 `as unknown as`（`api/compound-geom.ts` 的 bare members 兜底、`lang/metadata-extractor.ts` 的 AST 字段读取）改为直接类型收窄与 `Reflect.get`，`asUnknownAsInSrc` 保持 445；新增 `packages/core/test/runtime-state/execution-context-exports.test.ts`（7 用例）直接覆盖批次 B 引入的 15 个 runtime-state 公开导出（`withExecutionContext`/`getActiveExecutionContext`/`getGlobalExecutionContext`/`getLastExecutionContext`/`clearLastExecutionContext`/`getGlobalRuntimeState`/`configureGlobalBackends`/`beginHandleScope`/`recordHandleAllocation`/`endHandleScope`/`bindNamespacesToExecutionContext`/`bindShapeExecutionContext`/`getShapeExecutionContext`/`runWithShapeExecutionContext` 与 `RuntimeConcurrentError`），重生成 `packages/core/api-coverage-baseline.json` 后 L1 由 192 回落至 **177**（回到 cap 内）、L2 params 335→334，并同步收紧 `scripts/quality-budgets.json` 的 core L2 cap 至 334；按当前源码刷新 `scripts/api-surface-snapshot.json`，消除拉取提交遗留的 API 快照漂移。
- **验证与回归**：`test/parity-engines/common-ops.test.ts` + `test/parity-engines/partial-ops.test.ts` 共 2 文件 34 用例通过；`test/runtime-state/execution-context-exports.test.ts` 7 用例通过；`metadata/compound` 相关 8 文件 87 用例通过（覆盖 `compound-geom.ts` 与 `metadata-extractor.ts` 改动）；smlib 有效性修复后定向回归 `test/api/dual-kernel-pattern-acceptance.test.ts`、`test/smlib-kernel/chamfer-per-edge-unsupported.test.ts`、`test/api/dual-kernel-selector-acceptance.test.ts` 共 3 文件 13 用例通过。静态门禁单步全绿：`typecheck-all` 13/13、`lint-all`、`check-lib-layering`、`check-quality-budgets`（`bareThrowNewError=0`、`asUnknownAsInSrc=445`、core L1=177 / L2=334）、`api-surface-snapshot --check` 102/102、`verify-export-jsdoc`、`check-quality-manifest-sync`、`check-skips`（55）、`quality-guards.test.ts` 28 用例。
- **未解决（如实保留，P2-2 仍为部分完成）**：当前覆盖 28 个 common op（含查询/IO/元信息外的主力几何 op），相对 150 个 common 成员仍非全量；`chamfer` 全边集合存在真实几何不一致（面数/体积差异），`chamfer`/`loft` 仍保留 `partial` 标记；尚未按 FreeCAD/OCCT 语义修复 smlib 的 chamfer 角部面生成；`partial` 预检分类器在更大语料上的 ≤95% 准确率目标未评估。

## 19. 批次 C 续作（P2-3）：拓扑命名角色词汇矩阵、分岔零错绑与装配 EntityRef 扰动

- **角色词汇矩阵与几何核验**：新增 `packages/core/test/topology/naming/role-vocabulary-matrix.test.ts`（9 用例，OCCT 真实建模），覆盖 `fillet`（竖向边 `|Z`）、`chamfer`（顶边 `>Z`）、`union`、`shell`（开口 `>Z` 抽壳）、`linearPattern`、`circularPattern`、`gridPattern`、`rectangularPattern`、`mirrorJoin`。逐面断言：`origin`/`role` 非空、`parseRoleName` 可解析且 `formatRoleName` 字面往返一致、`faceRef(ordinal)` 的 origin/role 与 runtime naming 行一致、`resolveFaceTopo` 精确解析回同一 ordinal、hint 的质心/法向与拓扑 FaceRow 一致且 FaceRow 面积 > 0。修复前探针发现 3 类真缺陷并已修复：
  - **shell 缺角色表**：原 `shell` 输出面 `origin=null/role=null`。在 `packages/core/src/brep/face-evolution.ts` 新增 `shellWithRoleTable`（基于 `shellWithHashEvolution` 传播输入 roleTable，新造内壁记 `gen:shell:<i>`，改型面刷新 geomKeys）；`packages/core/src/api/shell.ts` 的 OCCT 路径改用 `shellWithRoleTable`，非 history 回退路径用 `reconcileRoleTableByGeom` 投影并记 `gen:shell`。`openFaces: '>Z'`、thickness=1、30×20×15 box 现得到完整角色面（保留 left/right/front/back/bottom，内壁 `gen:shell:*`）；`openFaces: []` closed shell 外表面角色被新生成内壁替掉属已知边界。
  - **grid/rectangular 角色名违反 role-name 语法**：原 `gridPattern`/`rectangularPattern` 产出 `replica[0_0]/top`，`parseRoleName` 返回 null。`packages/core/src/api/replicate.ts` 两处 label 改为嵌套合法形式 `replica[${ix}]/replica[${iy}]`，输出 `replica[ix]/replica[iy]/<inner>`；同步注释与既有期望（`test/api/dual-kernel-pattern-acceptance.test.ts`、`test/api/consume-input.test.ts`）。
- **分岔/参数扰动零静默错绑**：新增 `packages/core/test/topology/naming/role-perturbation.test.ts`（5 用例）。fillet 半径 1→5：top 引用精确解析到新顶面（+Z、z=20，质心/法向随新几何更新）；圆柱孔半径 5→16 跨盒壁：stale `top` 引用（原 origin 失效走几何打分）返回带码失败，不得落到底面/侧面；linearPattern 间距 15→5 副本合并：stale `replica[0]/top` 返回 `reason='ambiguous'`（而非静默挑一片）；盒体截短右侧面移位：旧 `right` 引用只能解析到 +X 新右面（x=28）或带码失败；失败结果均断言携带非空 reason 且不夹带 handle/ordinal。
- **装配 EntityRef 在 placement/颜色/隐藏/别名后的解析**：新增 `packages/core/test/topology/naming/assembly-entity-ref.test.ts`（2 用例）。装配脚本含 `a`、`b`、`let alias = b`、`hid.keepHidden()`、`memberColors`、`cad.faceBySelector` 采集 `topA`/`botB` 后 `mate` 求解。修复前发现并修复两层真缺陷：
  - **装配别名共享句柄被提前释放**：`runtime.ts` 的 `setSolidAndTess`/`releasePartCaches` 补 `!isSolidHandleReferenced(...)` 共享守卫；`direct-executor.ts#applyPendingAssemblyTransforms` 不再手动释放旧句柄，改为遍历 `this.ctx` 中所有 `=== member` 的别名键同步 `setSolidHook/setFaceEvolutionHook/setRoleTableHook`，并以 `identityHashEvolution` 传播 roleTable、`runtimeLineage.attachShapeTable(member, newTable)` 刷新对象键。
  - **装配位姿后 topology/EntityRef 读到零几何或错面**：刚体变换保留旧 `BREP_TESS` 槽会让 `buildBrepTopology` 用「新 solid + 旧 mesh」错配出 area=0/center=[0,0,0] 的零面积面表并写回 `slot.faceHints`，导致 `resolveFaceGeometryOfRef` 返回错误质心/法向。现变换后 `Reflect.deleteProperty(member, BREP_TESS)` 丢弃旧槽并按新句柄重采 `slot.faceHints`，使拓扑行、naming hint 与 EntityRef 解析同源更新。修复后 `a` bbox `[0,0,0]-[20,20,10]`、`b`/`alias` `[5,5,10]-[15,15,15]`、`hid` 保持 `[200,0,0]-[205,5,5]`；`faceBySelector(alias,'<Z')` 与 EntityRef 解析到贴合面 center `[10,10,10]`、normal `[0,0,-1]`，`b` 顶面 `[10,10,15]`/+Z，`a` 顶面 `[10,10,10]`/+Z。
- **名册与导出终端契约一致性**：同文件第 2 用例覆盖隐藏终端不导出、别名零件名册不丢、2D 游离 `cad.profile` 不混入实体导出：`keepHidden()` 的 `hid` 不出现在 `measureTerminals` 名册与 `selectExportableTerminals` 结果（hiddenCount≥1）；`alias` 同时出现在名册与导出候选；`isExportableSolid` 拦截 2D `sq`、保留 `solid`/`alias`，导出实体集与名册可见 3D 集一致。
- **配套调整与静态门禁**：`scripts/api-surface-snapshot.json` 因新增公开导出 `shellWithRoleTable` 刷新（102 export keys）；`api-surface-snapshot --check`、`verify-export-jsdoc`、`lint-all`、`check-lib-layering`、`check-quality-budgets`（`bareThrowNewError=0`、`asUnknownAsInSrc=445`）均通过；`check-skips` 55、`check-quality-manifest-sync`、`quality-guards.test.ts` 28 用例通过。
- **验证与回归**：新增 3 文件 16 用例（role-vocabulary-matrix 9 + role-perturbation 5 + assembly-entity-ref 2）通过。定向回归 `test/topology/naming/**`、`test/api/consume-input.test.ts`、`test/api/dual-kernel-pattern-acceptance.test.ts`、`test/brep/face-evolution*.test.ts`、`test/api/shell-sew-gotcha.test.ts`、`test/api/assembly/**`、`test/runtime-state/execution-context-exports.test.ts` 首轮 50 文件 445 用例仅 `rectangularPattern` label 漏改 1 失败；修复该 label 后 `consume-input` 与 `role-vocabulary-matrix` 22 用例通过。
- **未解决（如实保留，P2-3 仍为部分完成）**：G3-5 的 11 处命名 skip 尚未收敛/归因；角色词汇矩阵覆盖 9 个代表性 op 而非全部建模 op（边/顶点角色词汇未纳入本轮矩阵）；`openFaces: []` 的 closed shell 外表面角色被内壁替代属已知边界；装配变换修复目前只在 direct executor 路径验证（模块执行路径无对应实现）；`resolveFaceGeometry` 的圆柱轴快照在装配位姿后未专门建测试。

## 20. 批次 C 续作（P2-3 收尾 / G3-5）：草图内部面元素映射名与 11 处命名 skip 清零

- **实现**：新增 `packages/core/src/sketch/element-naming.ts`（`attachSketchElementNames`），在 `shapeFromGeoms` 成面后把元素反向映射写入 `ShapeSlot.elementNames`（字段加在 `runtime-state.ts` 的 `ShapeSlot`，类型快照同步刷新）。映射规则确定性、无计数器状态：
  - 源几何基名取 canonical `tag`（无 tag 回退 `g<1-based index>`，与 FreeCAD GeoId 对齐）；同一源的边片段按中点/起点坐标排序，首片 `<base>;SKT`，后续 `<base>;SKT.<k>`；
  - 按投影几何把 BREP 边与提取/排列后的轮廓段匹配（line/arc/circle 解析判定，ellipse/hyperbola/parabola/bspline 采样式判定；非 XY 平面通过 `Plane` 帧投影回 2D）；
  - 面名由边界边来源基名去重排序生成 `<base1>+<base2>;FAC:<faceIndex>`（如 `g1;SKT;FAC:1`、`g1;SKT+g2;SKT;FAC:3`），每个 `FaceN` 通过面序号保证唯一。
  - 新增公开读取口 `sketchElementReverseMap(shape): Record<string, string>`（`sketch/faces.ts` 导出，`sketch/index.ts` 重导出），返回 `EdgeN`/`FaceN` → 映射名的浅拷贝；非草图产物或 wire 返回 `{}`。
- **测试移植**：`packages/core/test/sketch/internal-faces-port.test.ts` 第 11 节 11 个占位 `it.skip('...: BLOCKED:G3-5', () => {})` 全部替换为真实断言（文件 45 用例全绿）：两圆交叠的拆边映射名非 `Edge*` 且含 `;SKT`（3 面且面名含 `;SKT`/`;FAC` 不引用索引名）；figure-8 BSpline + 悬空线的拆边与 2 个面映射名同规则；两场景重建后 reverse map 逐项稳定；矩形 4 边映射名为 `g1;SKT`…`g4;SKT`、1 面含 `;FAC:1`；多面键唯一且 3 个面映射名唯一。
- **skip 台账**：`scripts/skipped-tests-baseline.json` 删除 11 条 `internal-faces-port.test.ts` 的 `BLOCKED:G3-5` 记录，`maxSkipCount` 由 55 收紧到 **44**；`check-skips.mjs` 输出 `44 registered skip(s), 0 focused tests, budget=44`（批次 C 验收「skip ≤44」达成）。同步更新 `docs/analysis/freecad-sketch-test-port-matrix.md`：TestSketchInternalFaces 45/45 PORTED（45 PORTED / 0 BLOCKED），总表 70 PORTED / 8 BLOCKED。
- **静态门禁与验证**：`tsc --noEmit -p packages/core/tsconfig.json`、`lint-all`、`check-quality-budgets`（`bareThrowNewError=0`、`asUnknownAsInSrc=445`）、`verify-export-jsdoc` 全绿；`api-surface-snapshot --write` 刷新（`ShapeSlot` 增字段 + 新增 `sketchElementReverseMap`，102 export keys）；`quality-guards.test.ts` 28 用例通过；草图定向回归 10 文件 145 用例通过（`internal-faces-port` 45、`conic-sketch` 17、`engine-parity` 25、`arrangement-cusp` 2、`contour-*` 9、`ellipse-sketch-e2e` 6、`faces-plane` 4、`create-sketch-alias` 9 等）。
- **未解决（如实保留）**：P2-3 角色词汇矩阵仍为 9 个代表 op 而非全部建模 op；closed shell `openFaces: []` 边界、模块执行路径装配变换未覆盖不变；P2-4 仍余 8 处约束求解能力缺口与 9 处 FreeCAD 宿主契约 skip（台账 44）。

## 21. 批次 C 续作（P2-1 / C1）：50 主力 op 机器可读清单与逐 op 解析 oracle + MR 挂接

- **机器可读清单**：新增 `packages/core/test/contract/main-ops.manifest.ts`，固化恰好 50 个唯一 cad op（7 基础体：box/cylinder/cone/sphere/torus/ellipsoid/wedge；6 布尔：union/subtract/intersect/cut/fuse/boolean；15 特征：extrude/revolve/loft/sweep/twistExtrude/complexExtrude/draftPrism/fillet/chamfer/shell/thicken/drill/pocket/boss/offset；5 阵列：linearPattern/circularPattern/gridPattern/rectangularPattern/pattern；12 变换：mirror/mirrorJoin/translate/rotate/rotate_euler/scale/scale3d/place/alignTo/applyMatrix/clone/copy；5 维护：splitByPlane/unifySameDomain/simplify/heal/fixShape）。每项含 `op`、`script`（真实 cad 脚本）、`oracle`（闭式公式说明）、`truth`（体积/面积/质心）、`characteristicSize`、`surfaceKind`、`mr`（≥3 适用 MR），并校验全部登记于 `CAD_KERNEL_MAP`。
- **覆盖测试**：新增 `packages/core/test/contract/main-ops-oracle.test.ts`（1 清单完整性 + 50 op 各 1 用例，共 **51/51 通过**，36.2s）。逐 op 真实执行脚本，用 `assertAnalyticSolid` 核验闭式真值（含曲面 `area` 无初等闭式的 ellipsoid、wedge、twistExtrude 只核体积/质心），再对产物句柄执行清单声明的 MR：
  - 多面体/平面/组合 op：MR1 刚体不变性、MR2 等比缩放幂律、MR7 镜像对合，另加 MR3 布尔幂等（清单 `ALL_MR` 4 项）；
  - 7 个含二次曲线的 op（cylinder/cone/sphere/torus/ellipsoid/revolve/drill）：用 MR1 + MR2 + MR3 布尔幂等（3 项）。原因：MR7 两度镜像后 OCCT 外包围盒比原盒更紧（如 cylinder 原 bbox `-4.00031`、两次镜像后 `-4.0000000001`，几何体积/质心不变），与原 bbox 严格相等断言冲突；不为此放宽 MR7 容差，改用不依赖外包围盒的 MR3。
- **几何定向变异检出**：沿用并通过既有 `geometry-oracle.test.ts` 两用例——12 种数值/几何定向变异（体积多乘 1.05、mm→cm 1000 倍、表面积漏算两面、质心半格偏移、交换轴、漏 π、漏 4/3、面积按 s³、NaN、Infinity、负体积等）与 4 种内核级变异（并集体积虚增 15%、旋转角放大 2.1×、fuse 吞掉第二操作数、mirror 漏平移）均 100% 检出；本轮未改动 oracle/变异器阈值。
- **验证**：`main-ops-oracle.test.ts` 51/51 通过（含清单 50 个唯一 op、`CAD_KERNEL_MAP` 全登记、MR 类型白名单、每项 ≥3 MR）；`tsc --noEmit -p packages/core/tsconfig.json` 通过；`lint-all` 通过。未改动 `src` 公开 API，无需刷新 API 快照。
- **未解决（如实保留）**：清单 50 项为当前约定的主力 op 集合，新增建模 op 需同步维护名单；曲面的面积闭式（ellipsoid/wedge/twistExtrude）留空仅做体积/质心 oracle；`chamfer`/`loft` 的跨引擎 `partial` 与 smlib chamfer 几何差异仍属 P2-2 未解决项；P2-2 的 common 对拍仍为 28/150。

## 22. 批次 C 续作（P2-2 / C2 第一轮）：common 双引擎对拍由 28 例扩到 42 例（46 个 common op）

- **扩展范围**：在 `packages/core/test/parity-engines/common-ops.test.ts` 新增 14 个真实双引擎脚本用例（42 例、46 个 `CAD_KERNEL_MAP=common` op）：`alignTo`、`applyMatrix`、`boss`、`clone`、`copy`、`cut`、`fuse`、`makeBaseBox`、`pattern`（linear 3×12）、`rectangularPattern`（2×2）、`rotate_euler`、`place`、`compound`、`fai_drill`（简单盲孔）。覆盖台账下限由 28 收紧到 **46**。
- **对拍结果**：42/42 通过（5.1s），逐例比对 OCCT ↔ smlib 的 volume/area/centroid/tight bbox/dims/nSolids/nFaces/nEdges/isValid；未声明差异会直接变红。新增的 `fuse` 相邻盒共面合并（OCCT 10 面/20 边 vs smlib 6 面/12 边）、`pattern`（nSolids 3 vs 1）、`rectangularPattern`（nSolids 4 vs 1）按既有原则在 `allowed` 中逐项写明原因；其余 11 例完全一致。
- **探测但未纳入**：
  - `chamfer` 局部选边：smlib 明确拒绝 `E_CHAMFER_NO_PER_EDGE`；全边集合双方成功但几何差异仍大（体积差 >2%、18 面 vs 26 面），保持 `partial` 标记不当作通过；
  - `sectionByPlane` 等非实体输出无法进入 `runScriptOnEngine`（仅读 `brepSolids`）；`text` 因未注册字体加载器在双引擎均抛 `E_FONT_LOADER_NOT_SET`；`fai_extrude` 在 smlib 抛 `E_EXTRUDE_BREP_NO_SECTION`；均未写入本批几何对拍矩阵。
- **验证**：`common-ops.test.ts` 42/42 通过；`partial-ops.test.ts` 6/6 通过；核心 `tsc --noEmit`、`lint-all` 通过；未改动 `src`，无需 API 快照。
- **未解决（如实保留）**：50 个主几何矩阵中的 46 个 common 实体 op 已有对拍；`CAD_KERNEL_MAP` 全部 150 个 common 成员中仍余约 104 个（查询/测量、profile/草图/曲线 2D、PMI/装配/运动学、导入导出/投影/文本等非实体或标量输出）未纳入双引擎对拍，需要扩展 `runScriptOnEngine` 支持非实体与标量输出后继续；`chamfer` 全边几何/面数差异、`loft` `partial` 标记仍未收敛。
- **2026-12-25 修正**：本批新增的 `copy` / `rotate_euler` / `fai_drill` 随后因 deprecated 被全部移出对拍；`fai_extrude` 在 smlib 的失败也不再作为待收敛项——废弃 API 一律不参与对拍。当前矩阵口径见 §23。

## 23. 废弃 API 统一口径与对拍剔除（2026-12-25）

- **决策**：所有 deprecated API 一律不进入双引擎/跨引擎对拍矩阵；文档、JSDoc、`defineOp.deprecated` 与 `DEPRECATED_OP_NAMES` 统一为「已废弃（禁止新代码，待迁移/删除）」。
- **当前 deprecated 清单（15）**：
  - 平台旧名别名（3）：`surface` → `interpolateSurface`、`approximatePoints` → `approximateCurve`、`interpolateWithTangents` → `interpolateCurve`。
  - 编辑器兼容 op（7）：`fai_extrude` → `extrude`、`fai_drill` → `drill`、`fai_split` → `split`、`copy` → `clone`、`text` / `svgExtrude` / `dxfExtrude` → `profile` + `extrude`。
  - 旧编辑器 transform（4）：`translate` → `place({ position })` / `applyMatrix`、`rotate_euler` → `rotate` 分轴 / `applyMatrix`、`scale` / `scale3d` → `applyMatrix` 缩放矩阵（已补 `defineOp.deprecated` 与统一 JSDoc）。
  - OCCT-only（1）：`filletVariable`（smlib 不支持，改用 `fillet` 等半径或 `occt` 命名空间）。
- **保留（不废弃）**：`fai_drill_tapper`（明确保留，双串攻丝孔）、`group`（画布分组/时间线结构；纯几何复合体用 `compound`）、`assembly`（成员 + 约束/关节求解与装配行为）、`load`（资产库文件名导入 + 多零件 `importModels`；平台几何导入用 `import_step` / `import_brep`）。这 4 个原先的 `@deprecated` JSDoc 与“不是废弃项”矛盾措辞已统一改为保留说明。
- **替代等价性**：`translate`/`rotate_euler` 的平台替代 `place` 同步补齐 `pmiRemap`（PMI 裸世界坐标补偿）与 `planeNormal` 提示的四元数共变传播，新增 `test/api/pmi/pmi-transform.test.ts` place 用例与 `test/api/profile-plane-normal.test.ts` 提示旋转用例；`scale`/`scale3d` 的替代 `applyMatrix` 在双引擎对拍用例中验证等比/三轴缩放几何等价（注：`applyMatrix` 的 PMI 登记当时尚未补，见 `api/pmi/affine.ts` 注释；2026-12-25 §26 已补齐）。
- **对拍变更**：
  - `common-ops.test.ts`：移除 `translate` / `rotate_euler` / `scale` / `scale3d` / `copy` / `fai_drill` 用例，补充 `place` 四元数旋转与 `applyMatrix` 等比/三轴缩放用例；当前 **38 例 / 40 个 common op**，并新增守卫断言：`defineOp.deprecated` 或 `DEPRECATED_OP_NAMES` 命中的 op 不得出现在对拍矩阵。
  - `multi-engine-op-parity.test.ts`：移除 `rotate_euler` / `scale3d` / `dxfExtrude` / `filletVariable`，同步清理 `multi-engine-results.json` 的对应记录。
- **文档统一**：`docs/ops-api-inventory.md` / `.zh.md` 的 🚫 说明与速查行改为统一废弃口径；`docs/api-contract.md` / `.zh.md` §10.6 改为「已废弃 / 保留」两表；`api.d.ts` 与 `gen-api-dts.ts` 同步为真实废弃说明；清除全部“不是废弃项”矛盾措辞。
- **验证**：`common-ops.test.ts` 40/40（38 个对拍用例 + 2 个覆盖/废弃守卫）；`profile-plane-normal.test.ts` 9/9、`pmi-transform.test.ts` 22/22；核心 `tsc --noEmit -p packages/core/tsconfig.json`、`scripts/lint-all.mjs`、`gen-ops-api-inventory.ts --check`、`verify-translation-pairing.ts`、`verify-script-face-jsdoc.ts`、`verify-md-wrap.ts`、`verify-export-jsdoc.ts` 均通过。`multi-engine-op-parity.test.ts` 为 brepkit legacy 套件（不在 PR 必过链），本轮只同步移除 deprecated 用例并清理结果 JSON，未在弱本机全量执行。
- **后续待办（如实保留）**：C1 的 `main-ops.manifest.ts` 是单引擎解析 oracle/MR（非双引擎对拍），仍含 `translate`/`rotate_euler`/`scale`/`scale3d`/`copy` 5 个现已 deprecated 的名字；需在后续把 5 个名额替换为非废弃平台 op（并补对应 oracle/MR），本轮未改动 50 项口径。

> 后续修正（2026-12-25，§24）：`translate` / `scale` 已恢复为正式 API，`scale3d` 保留为 deprecated 兼容别名；本节的 deprecated 清单与对拍口径以 §24 为准。

## 24. 统一变换 API：translate / rotate / scale / place / applyMatrix（2026-12-25）

- **决策**：对照主流 CAD 命名后确定五类职责——`translate` 纯平移、`rotate` 纯旋转、`scale` 纯缩放（标量或 vec3）、`place` 刚体 `T∘R` 放置（不含缩放）、`applyMatrix` 全仿射兜底；`rotate_euler` 与 `scale3d` 继续 deprecated。`translate` / `scale` 取消 deprecated 并恢复进双引擎对拍。
- **核心实现**（`packages/core/src/api/transform.ts`）：
  - `translate`：移除 `deprecated`，JSDoc 改为正式纯平移说明；D11 向量简写、三分量位置形态与 `{ offset }` 对象形态全部保留；
  - `scale`：`factor` 支持正标量与正 vec3，`[s,s,s]` 精确相等归一为等比路径；`schema.factor` 改为 `number | [number, number, number]`；`slotMap.vec3Keys` 提升为通用向量槽；`paramDims` 增加 `center: 'length'`；
  - 新增 `assertPositiveVec3` / `normalizeScaleFactor` / `scalePmiRemap`；`assertScaleParams` 与 `assertScale3dParams` 对非正因子抛稳定 `E_ARG_NOT_POSITIVE`；
  - `transformBrep` 统一接收 `scale` 与 `scale3d`，等比走 `scaleWithHistory` / `scaleBrep` 双轨，三轴走 `scaleBrep + identity` 面演化；
  - `scale3d` 保持只收 vec3（`scale3d(p, 2)` 仍抛 `E_SCALE3D_ARGS_FORM`），内部委托统一 `transformBrep('scale', ...)`，PMI 复用 `scalePmiRemap`。
- **测试**：
  - 新增 `packages/core/test/api/scale.test.ts`（12 用例）：标量/三轴/center/球体/`scale3d` 等价、非法参数稳定错误码、deprecated 元数据；
  - 更新 `assert.test.ts`、`dual-form-contract.test.ts`（新增 `scale(p, [2,1,0.5])` 位置/对象形态一致）、`pmi-transform.test.ts`（新增 `scale(vec3, {center})` PMI case，23 用例）、`profile-plane-normal.test.ts`（新增等比/三轴 `S⁻ᵀ` 提示共变，10 用例）；
  - `common-ops.test.ts` 恢复 `translate` 与 `scale` 对拍：当前 **41 例 / 42 个 common op**（43 test 含 2 守卫），deprecated 守卫继续拦截 `scale3d` / `rotate_euler`；
  - `main-ops.manifest.ts` 换出 `rotate_euler` / `scale3d` / `copy`，补入 `makeBaseBox`、`screw`（无螺纹无头光杆）、`roof`（方形 45° 直骨架屋顶），仍为 50 唯一 op / 51 用例。
- **生成物与文档**：
  - `gen-api-dts.ts` 更新变换分节（新增 `rotate` / `applyMatrix` 条目，`translate` / `scale` 改为正式签名），已重写 `api.d.ts`；
  - 重跑 `gen-ops-api-inventory.ts` 重写 `ops-api-inventory.md/.zh.md/.i18n.yaml`；`api-surface-snapshot.mjs --write` 刷新快照；
  - `api-contract.md/.zh.md` 变换类目录与 §10.6 废弃表、`op-index.md/.zh.md` 变换速查表已统一；
  - 方案文档更新为 `docs/plans/2026-12-25-unified-scale-api-plan.md`（标题扩展为统一变换 API，状态改为已实施）；计划总表 P2-1/P2-2 与后续计划同步新计数。
- **验证（单步运行，未跑整条 CI）**：定向 vitest 7 文件 165/165 通过（`scale` 12、`assert` 12、`dual-form-contract` 14、`pmi-transform` 23、`profile-plane-normal` 10、`common-ops` 43、`main-ops-oracle` 51）；`op-fault-injection-matrix.test.ts` 3/3 通过（顺带把远端新增的纯数据 op `segLine` 加入宽容语义清单，226 op × 3 注入无违规）；核心 `tsc --noEmit`、`lint-all.mjs`、inventory `--check`、translation pairing（22 对）、md wrap/link、script-face JSDoc、export JSDoc、doc-typecheck、api-surface snapshot `--check` 均通过。

## 25. 批次 C 续作（P2-3 收口，2026-12-25）：闭口抽壳修复、角色矩阵扩到主力 op（含边/顶点角色）、模块执行路径装配验证

- **闭口抽壳（`openFaces: []`）几何 + 角色修复**：
  - 根因复核：occt-wasm 裸 `shell(solid, [], t)` 退化为 inward offset——返回内腔实心体（30×20×15 厚 1 时 6 面、体积 6552、bbox `[1,1,1]-[29,19,14]`），既不是薄壁实体，外表面语义角色也无面可挂（全被内壁 `gen:shell:*` 取代）。
  - 修法（按 `docs/analysis/2026-10-28-smlib-shell-defect-analysis.md` 复核更正一）：`packages/core/src/brep/face-evolution.ts` 新增 `closedShellWithRoleTable`——`inner = offset(solid, −thickness)` → `cutWithHistory(solid, inner)`；外表面 hash 原样幸存并沿演化传播输入 roleTable（`top/bottom/left/right/front/back` 保留），内腔新面登记 `gen:shell:<i>`（与开口抽壳同一词汇表，索引避让已占名）。`packages/core/src/api/shell.ts` 在 OCCT 历史路径且解析出 0 个移除面时分流到该函数；非历史引擎（smlib）路径不变。
  - 结果：30×20×15 厚 1 闭口抽壳 = 12 面、体积 2448、bbox `[0,0,0]-[30,20,15]`，外面 6 语义角色各自解析回外表面（hint 质心/法向/面积核验），内壁 6 面 `gen:shell:*`。
  - 对拍更新：`packages/tests/faijs/shell/open-face-selector-parity.test.ts` 闭口用例由「两引擎不同（occt 4096）」改为「两引擎一致 3904 / 3936 / 12 面」，朝向用例面数门禁由排除改为计入（smlib 内腔壳 6 面反向法向仍属 SMLib 已知限制）。
- **角色矩阵扩到主力建模 op + 边/顶点角色**（`packages/core/test/topology/naming/role-vocabulary-matrix.test.ts`，9 → 23 用例）：
  - 新增 box / cylinder / cone / extrude / revolve / loft / sweep / boolean subtract / boolean intersect / rotate / scale / place / shell 闭口抽壳 等 14 个主力 op 用例（原 9 个保留）；曲面接缝/退化边按 `allowNullEdges` 显式定额（cylinder/cone/revolve 各 1），平面体必须 0。
  - **边角色**：每条 `edgeNaming` 行的两邻面 `RoleQualifier` 必须 origin 非空、`parseRoleName` 可解析且往返一致、且指向真实命名面；`EdgeTopoRef` 经 `resolveEdgeTopo` 精确解析回原边 ordinal；hint 的 length/midpoint 与 `EdgeRow` 一致。
  - **顶点角色**：由内核 `getSubShapes(solid,'vertex')` + `vertexPosition` + face→vertex 邻接组成 `ResolutionContext`，对每个 ≥3 邻面的角用邻面 RoleQualifier + 位置 hint 组 `VertexTopoRef`，`resolveVertexTopo` 必须解析回原顶点 ordinal。
  - **矩阵暴露并修复的命中断层**：`rotate` / `mirror` 此前输出面无角色（`NULL`）。`packages/core/src/api/brep-operations/topologyFns.ts` 的 `rotateBrep` / `mirrorBrep` 在原生 WithHistory 路径新增 roleTable 传播（`propagateAllOrigins(inputRoleTable(shape), r.evolution)`，经 `BrepResult` 旁挂 `roleTable`）；`rotate` 用例现全角色通过（原文产出 `NULL` 的 `mirror` 同路径修复）。
  - **仍未覆盖（如实保留，后续待办）**：50 主力清单中另有 20 个 op 仍产 `role=null` 面（`torus`/`ellipsoid`/`wedge`/`makeBaseBox`/`screw`/`boolean`/`roof`/`twistExtrude`/`complexExtrude`/`draftPrism`/`thicken`/`drill`/`pocket`/`boss`/`offset`/`mirror`（本次已修传播但未入矩阵）/`alignTo`/`applyMatrix`/`clone`/`splitByPlane`/`unifySameDomain`），需逐个补齐角色表旁挂与生成面词汇后再入矩阵；`boolean union` 的共面细分缝边存在「两邻面同一 qualifier」的边界形态（矩阵不断言两面不同）。
- **模块执行路径装配变换验证**：新增 `packages/core/test/topology/naming/assembly-module-path.test.ts`——`parts.faijs` 导出 `a`/`b`，主模块 `import` 后建装配、用 `faceBySelector` 采集贴合面并 `mate` 求解：`a` 不动、`b`/`alias` 同一实例落在 `[5,5,10]-[15,15,15]`；`EntityRef` 解析到贴合面 center `[10,10,10]` / normal `[0,0,-1]`；跨模块成员 `a`/`b`/`alias` 的命名面 origin/role 均非空。
- **验证（单步运行，未跑整条 CI）**：`role-vocabulary-matrix.test.ts` 23/23、`assembly-module-path.test.ts` 1/1、`packages/tests/faijs/shell/open-face-selector-parity.test.ts` 8/8 通过；core `tsc --noEmit`、`lint-all.mjs`、api-surface snapshot 通过。

## 26. 小尾巴：`applyMatrix` 补 PMI 裸坐标补偿；`rotate_euler` / `scale3d` 删除仍被下游阻塞（2026-12-25）

- **`applyMatrix` 补 `pmiRemap`**：
  - `packages/core/src/api/pmi/affine.ts` 新增 `applyMatrixPmiRemap(params, callArgs?)`：收 4×4 行主序数组与结构形态 `{ linear, translation }` 两种矩阵输入，与 `parseMatrixInput` 同约定（底行必须 `[0,0,0,1]`、全有限数；非法返回 `undefined` 由 `finalizePmi` 不补偿）。
  - `finalizePmi`（`packages/core/src/define-op.ts`）的 `pmiRemap` 调用新增第二参 `callArgs`（签名向后兼容）：`applyMatrix(shape, matrix4x4)` 的末位实参是数组，`lastParamsOf` 会跳过它，改由 `callArgs` 末位取矩阵。
  - 生成器 `packages/core/scripts/gen-l3-surface.ts` 支持 arg-spec 条目声明 `pmiRemap` helper 名并自动从 `../pmi/affine` 引入；`arg-spec.ts` 的 `applyMatrix` 条目加 `pmiRemap: 'applyMatrixPmiRemap'` 后重新生成 `api/generated/topology.ts`（生成文件未手改）。`api/pmi/affine.ts` 头注释同步为「`applyMatrix` 已登记」。
  - 测试：`test/api/pmi/pmi-transform.test.ts` 新增 2 用例（4×4 平移矩阵、结构形态旋转 90°+平移），均同时核标注坐标与真实几何包围盒中心；25/25 通过。新增 `test/api/generated/surface-mechanism.test.ts` 4/4 通过；core `tsc --noEmit`、`lint-all.mjs`、api-surface snapshot `--write` 刷新通过。
- **`rotate_euler` / `scale3d` 删除前置条件未满足（不清零不删）**：仓内仍有大量测试、demo、conformance case、`api-namespace` / `index.ts` 兼容导出、`plane-normal-hint` 等引用；下游仓库也仍有真实调用——`faijs-cadquery/src/workplane.ts`（`cad.rotate_euler` 产线路径）、`faijs-freecad/src/codegen.ts` 与 `to-fcstd/plan.ts`（`rotate_euler` / `scale3d` 生成与回写）、`3d_editor` / `app_faicad` 的 `docs/examples/cat.fai.js`、`faijs-fusion` / `faijs-openscad` / `faijs-step` 的 fixture 与能力清单、`drawing` / `drawing-base` 的工具描述。本轮**保持 deprecated 兼容别名原样**，待上述调用方全部迁移后再删除。

## 27. 批次 C 收口（P2-2，2026-12-25）：chamfer 全边差异裁决、partial 输入子空间分类器（准确率 100%）、common 成员显式分类排除

- **chamfer 全边差异裁决（保持 `partial`，OCCT 为权威真值）**：
  - 解析真值（20×10×10 盒，12 条棱全倒角，`equal`，`width=1.5`）：体积 \(V = abc - 2w^2(a+b+c) + \frac{16}{3}w^3 = 2000 - 180 + 18 = 1838\)，面数 \(6\)（八边形大面）\(+ 12\)（倒角矩形面）\(+ 8\)（顶角三角面）\(= 26\)。已用 40×30×20 / width=2 交叉验证：\(24000 - 720 + \frac{128}{3} = 23322.6667\)，OCCT 实测逐位吻合。
  - smlib 实测 18 面、体积 1917.1595、`isValid=true`——缺 8 个顶角三角面，体积偏离解析真值 4.3%，判定为 **smlib 侧错误几何**；不修改 OCCT 去迁就，`chamfer` 维持 `partial`、不作为双引擎对拍通过项。`partial-ops.test.ts` 的全边用例改为断言解析真值和裁决结论（不再只断言「两边不同」）。
  - 同轮探测到的相关边界（已写入分类器语料）：子集选边在宽度可行时 OCCT 成功 / smlib `E_CHAMFER_NO_PER_EDGE`；`width > minDim/2` 时 OCCT 拒绝、smlib 仍返回几何（`width=5.1` 时 smlib 照常出 18 面几何）；`width > minDim` 双引擎都拒绝；`distanceAngle` 双引擎都失败（smlib 无 `kernel.chamferDistAngle`）；**`twoDistances` 双引擎都静默返回原几何（体积 2000 / 6 面不变）——已知缺陷，本轮未修，记录待办**。
- **partial 输入子空间分类器（`test/support/partial-input-classifier.ts` + `test/parity-engines/partial-classifier.test.ts`）**：
  - 分类器只读输入特征（chamfer：边集合形态 `all|subset|invalid` × 类型 × 宽度档位 `safe|above-half|above-min`；loft：截面数 / `closed` / 顶点数一致 / 平行不同平面 / 反向绕向），预测双引擎结果类别：`parity` / `known-diff` / `noop` / `smlib-reject` / `occt-reject` / `both-reject` / `empty-shape`。
  - 覆盖语料 **28 条**（≥20），全部 7 个结果类别均有实例；逐条双引擎实跑与预测对照：**分类器准确率 100%（28/28，门槛 ≥95%）**。
  - 语料同时钉死的新事实：闭合 loft 3 截面 OCCT 成功 / smlib `E_LOFT_FAILED`（smlib 仅支持 2 截面开放或拒绝）；loft 顶点数不一致时 OCCT `E_LOFT_PLANAR_RULED_UNSUPPORTED` / smlib 仍出几何（smlib 缺校验）；**loft 相邻截面反向绕向时双引擎都成功但体积 565.33 vs 117.33（smlib 几何错误，known-diff，本轮未修，记录待办）**；单截面 loft OCCT 返回无几何空壳、smlib `E_LOFT_FAILED`；共面/重复截面双引擎都拒绝。
- **common 成员显式分类排除（不再挂「约 104 未覆盖」）**：
  - 新增 `test/parity-engines/common-exclusions.ts`：以 `CAD_KERNEL_MAP` 为单一事实源，把 150 个 `common` 成员显式划分为 **42 个实体几何对拍 op**（41 例 / 42 op，`common-ops.test.ts`）+ **108 个分类排除**：`deprecated` 9、`partial-ops` 1（chamfer）、`query-measurement` 47（标量/坐标/拓扑查询，需另扩展 helper 支持标量/2D 输出）、`sketch-2d` 19、`pmi-annotation` 9、`assembly-kinematics` 5、`io-conversion` 12、`host-structure` 6。
  - `common-ops.test.ts` 新增两条机器守卫：① 全集 = 对拍覆盖 ∪ 分类排除（不重、不漏、类别非空、无过期名、不得同时在两侧）；② 无成员既未对拍也未分类。
- **验证（单步运行，未跑整条 CI）**：`partial-classifier.test.ts` 2/2（含 28 条语料评估）、`partial-ops.test.ts` 6/6、`common-ops.test.ts` 45/45 通过；`common-exclusions.ts` 分类计数经脚本核对 42+108=150。
- **未解决（如实保留，三项均已在 §31 收口）**：① `chamfer.twoDistances` 双引擎静默 no-op（真实缺陷）；② loft 反向绕向截面在 smlib 体积错误、顶点数不一致 smlib 缺校验、闭合 ≥3 截面 smlib 不支持（均登记在分类器语料，待后续修适配器或内核）；③ 47 个 query/measurement 成员仍未做标量级双引擎对拍（已在验收口径中显式分类排除，后续扩展 `runScriptOnEngine` 后可移入对拍）。

## 28. 批次 A 终态（P1-2，2026-12-25）：内核原生码统一 `E_`、`hint` 全覆盖兜底与整句文案断言审计

- **内核原生码统一 `E_`（不变量：脚本面业务失败码一律 `/^E_[A-Z0-9_]+$/`）**：
  - `api/internal/result-unwrap.ts` 新增内部 `normalizeErrorCode(code)`（不新增公共导出，避免 API surface 漂移）：已带 `E_`/`W_`/`I_` 前缀原样返回，其余大写下划线原生码（`INVALID_SHAPE_ID` / `CONSTRUCTION_FAILED` / `OUT_OF_MEMORY` 等 11 个 OCCT 原生码）统一加 `E_`，空码归 `E_OP_FAILED`；新增内部 `renameCodeInMessage` 同步改写 message 里的 `OLD_CODE:` 前缀，保持 `failedAt.code` 与文案一致。`unwrapResult` / `toOpFailure` / `toOpError` 三条错误归一出口全部接入。
  - `cad-runtime/runtime.ts` 的 `directFailedAtOrThrow` 在语句边界对 `rawFinal` 做同一归一，并把消息中 `: OLD_CODE:` 同步替换为 `: E_OLD_CODE:`；`toOpFailure` / `unwrapResult` 的 hint 取值同时兼容 `hint` 与 `suggestion`（`BrepError.suggestion` 即 hint）。
- **`hint` 全覆盖（边界保证，不是逐处手写 650 条）**：
  - `topologyFns.ts` 15 个原生码统一为 `E_*` 并补第 5 参 `suggestion`（`E_VALIDATION_FAILED`、`E_APPLY_MATRIX_FAILED`、`E_CLONE_FAILED`、`E_LOCATE_FAILED`、`E_MIRROR_FAILED`、`E_INVALID_AXIS`、`E_ROTATE_FAILED`、`E_INVALID_THICKNESS`、`E_NO_FACES`、`E_SHELL_FAILED`、`E_OFFSET_FAILED`、`E_INVALID_OFFSET_OPTION`、`E_INVALID_DISTANCE`、`E_INVALID_TOLERANCE`、`E_ZERO_OFFSET`）；`threadFns.ts` 6 处 `FaijsError` 补 `{ hint }`。
  - `runtime.ts` 新增模块级 `FALLBACK_HINTS`（约 30 个常见 `E_*` 码的中文可执行提示）与 `fallbackHintForCode(code, callee)`：未命中表时按「`cad.<callee>` 失败（code）：检查参数类型/取值范围与输入形状是否有效」公式兜底。任何无显式 hint 的失败在 `failedAt.hint` 上都有非空字符串。
  - 存量 756 处错误构造中约 106 处显式带 hint/suggestion（本轮后新增约 21 处），其余约 650 处由运行时兜底保证非空——这是有意的边界收口：测试锁的是脚本面 `failedAt.hint` 非空，而非强制每个内部构造点重复写文案。
- **整句错误文案断言审计**：临时审计脚本命中 20 处精确/整句文案断言，逐处复核分类——仅 `faijs-error` / `result-unwrap` 自契约单测保留精确 message 断言（验证构造器拼接格式本身），其余已改为 `code` + 非空 `hint`/关键片段/正则结构化断言（涉及 `threadFns`、`brep-operations-g1/g3`、`native-handle-lifetime-gc`、`step-export`、`identity`、`parse-step-text-limit` 等）；`boolean-options` 的 notice 文案非错误契约未动。
- **验证（单步运行，未跑整条 CI）**：`result-unwrap.test.ts` 10/10、`threadFns.test.ts` 12/12、`op-fault-injection-matrix.test.ts` 3/3（226 个 op × 3 类故障全部断言 `failedAt.code` 匹配 `/^E_[A-Z0-9_]+$/` 且 `failedAt.hint` 非空）；受影响定向回归与 core `tsc --noEmit` 通过。
- **未解决（如实保留）**：约 650 处内部错误构造仍依赖运行时兜底 hint，未逐条改写为场景化文案；后续可按 op 高频失败路径逐步补显式 hint，但不再阻塞 P1-2 契约。

## 29. 批次 B 旧账收口（P1-4，2026-12-25）：真实异步内核 op 在 await 处交错测试、load/import_step 上下文捕获、PR 快环实测

- **交错测试（`packages/core/test/cad-runtime/async-op-interleaving.test.ts`，2/2 通过）**：
  - 用例 1：两个 runtime 各自执行 `cad.load`，自定义资产端口用两个手动 gate 卡住 `resolveByKey`；两 op 都挂起后先放行 runtime 2 并等其跑完，再放行 runtime 1。断言两边体积各自正确（1000/2000）、await 后探针看到各自的语句锚点（s3/s5）与三角化参数（0.31/0.77）、`res.naming` 的面血统 origin 各自为本 runtime 的 load 语句（s2/s4）且 role 为 `imported:*`。
  - 用例 2：`cad.load`（卡 `resolveByKey`）与 `cad.import_step`（卡 `resolveFile`）两个不同的真实异步内核 op 交错，反向放行；断言体积（120/160）与命名 origin（s2/s4）互不串线。
- **测试先红后绿暴露的真缺陷**：修复前 runtime 1 在 await 后续体落到「最近一次进入的 runtime 2」上下文，`getCurrentStmt()` 取到 runtime 2 已清空的当前语句 → `buildBrepPart` 的 roleTable 以空 stmtId 登记、`naming.faceNaming.origin` 全变 `null`（命名血统丢失）。
  - 修复：`extra/ops/load.ts` 在函数入口捕获 `getActiveExecutionContext()`，用 `withExecutionContext(entryCtx, ...)` 包住 await 后的 `finishLoad`（handle 模式与 byte 模式两条路径）；`api/import-step.ts` 同样在入口捕获上下文，`importStepImpl` 把 await 后的主体闭包经 `withExecutionContext` 执行，`importStepAssembly` 的 await 后成员构建同理。
  - 定向回归：新增交错测试 2/2、`load-step-parametric-edit`/`import-step`/`import-step-normalize`/`concurrency-isolation` 共 22/22 通过，core `tsc --noEmit` 通过。
- **PR 快环 `pr-fast` 实测（本机 4 CPU / 8.5GB RAM，node v26.14.0）**：
  - 结论：**本机不满足 ≤15 min**，且本轮未跑绿。`node scripts/ci.mjs --profile=pr-fast` 从 21:03 跑到 22:10 共 **67.3 min 仍未结束**（在 diff-cover 的 `test:coverage` 阶段手动终止）；各阶段实测：typecheck 222.8s、`test:core` 触达 1500s watchdog 被杀、`test:faijs-fasteners` 297.3s、`test:tests` 448.7s、`pack-smoke:L4` 438s、`install-smoke` 265.2s。
  - 首次运行发现并顺手修正的失配：① lint 1 处（`partial-classifier.test.ts` 未用 catch 变量，已改无绑定 catch）；② `api-coverage:core` 因 P2-3 新导出 `closedShellWithRoleTable`/`shellWithRoleTable` 无测试引用，已在角色矩阵测试补引用，复跑 API coverage 绿；③ `boolean-vc8` 仍期待旧码 `E_OP_FAILED`（现契约为 `E_BOOLEAN_FAILED`）、`p23-cad-face` 的 `fixSelfIntersection` 仍期待旧原生码 `FIX_SELF_INTERSECTION_FAILED`（P1-2 已统一为 `E_`）与 box 参数错为同步抛错、`p4-l3-e2e` box schema 未含 `from`/`to`，均已更新并单跑通过。
  - 仍未解决/未确认：① `deferred-tessellation.test.ts` 的 eager 计数期望 5、实测 6（本机基线失配，怀疑与 `scale3d` 统一变换路径多一次 `meshShape` 有关，未在 P1-4 改动范围内根因定位）；② `pack-smoke:L4` 在临时目录 `npm install` 失败（环境/网络类，非构建产物结构检查失败）；③ 15 min 目标需在正式 CI runner 上复测确认，本机弱硬件实测值不能作为达标依据；④ 其他未显式捕获上下文的 async op 在 await 后仍依赖最近上下文兜底（已由 §30 收口）。

## 30. P1-2 / P1-4 可选收尾：其余 async op 入口上下文捕获审计 + 全量显式场景化 hint（2026-12-26）

- **P1-4 其余 async op 审计与收口**：
  - 逐个审计 `packages/core/src` 内所有「函数体含 `await` 且调用 `runtime-state` 上下文敏感 API（`getCurrentStmt`/`getBackends`/`getRuntimeState`/`fromBrep` 等）」的异步实现，套用 `load`/`import_step` 的入口捕获模式（入口 `getActiveExecutionContext()` + await 后续体经 `withExecutionContext(entryCtx, ...)` 回放）：`api/extrude.ts`、`api/fai.ts`、`api/import-brep.ts`、`api/import-step.ts`、`api/symmetry-check.ts`、`api/internal/compat-op.ts`、`brep/export/export-model.ts`、`extra/ops/load.ts`、`extra/ops/text.ts`、`extra/ops/svg-extrude.ts`、`extra/ops/dxf-extrude.ts`、`sketch/faces.ts`、`sketch/builder.ts`。
  - AST 全量扫描确认再无「await 后直接读取当前上下文」的遗漏点；`api/asset.ts`（await 前已完成 `getBackends()`）与 `api/replicate.ts`（await 前已完成 `keep()`）在 await 后续体无上下文调用，无需捕获。
  - 验证（单步运行）：`async-op-interleaving.test.ts` 2/2、`concurrency-isolation.test.ts` 2/2 通过。
- **P1-2 全量显式场景化 hint 收口**：
  - 补齐 `packages/core/src` 内剩余 297 处内部错误构造的显式 `hint`/`suggestion`：`FaijsError` 222/222、`faijsError` 407/407、`OpError` 79/79、`kernelError` 49/49、`validationError` 72/72、`ioError` 2/2、`FaiProfileError` 30/30（`FaiProfileError` 新增可选第 3 参 `{ hint?: string }` 并暴露 `readonly hint`）。
  - 同步补齐其余可落到 `failedAt.hint` 的错误构造：`BrepUnsupportedError` 11 处（新增第 3 参 `hint`）、`HostUnsupportedError` 1 处（新增第 3 参 `hint`）、`RuntimeConcurrentError` 携带固定场景 hint、`unsupportedError`/`computationError` 各 1 处，以及 `packages/mesh` 的 `cad_mesh` `OpError` 9 处；core + mesh 源码内已无「无显式 hint/suggestion」的内部错误构造。
  - 新增守卫测试 `packages/core/test/cad-runtime/error-hint-coverage.test.ts`（2/2 通过）：用 TS AST 扫描 `core/src` 与 `mesh/src` 的全部错误构造，断言每处均自带显式 hint/suggestion；并含合成负例验证扫描器本身有效（防「空跑通过」）。
  - 验证（单步运行）：`error-hint-coverage.test.ts` 2/2、`runtime-error-diagnostics.test.ts` / `faijs-error.test.ts` / `error-message-shape.test.ts` / `pattern-object.test.ts` / `sweep-guard.test.ts` / `pattern-mode-alias.test.ts` 合计 67/67 通过；修改文件 core/mesh `tsc --noEmit` 无报错、eslint 0 error。
- **状态**：P1-2 与 P1-4 的原「非阻塞、可选」遗留项全部收口，无剩余项。

## 31. P2-2 遗留缺陷收口（2026-12-26）：chamfer.twoDistances、smlib loft 适配器、47 个 query/measurement 成员标量级双引擎对拍

§27「未解决」三项逐项收口：

- **① `chamfer.twoDistances` 双引擎静默 no-op（已修，`packages/core/src/api/chamfer.ts`）**：
  - 根因：`edges` 走 selector 字符串 / `cad.edges(a)` Selection 路径时 `directMode` 下 `edgeRefs=[]`，`chamferTwoDistances` 遍历空数组直接返回原几何（静默 no-op）；`distanceAngle` 的 selector 路径同因把空数组传给内核（OCCT 报 "no suitable edges"，smlib 报 `kernel.chamferDistAngle is not a function`）。
  - 修复：smlib 下 `distanceAngle`/`twoDistances` 显式抛 `E_CHAMFER_NO_PER_EDGE`（消息含 type 名，不再静默）；`chamferTwoDistances` 统一支持 handle / ref 混合 items——在原实体上算 plan（`twoDistParamsForHandle`/`twoDistParams`），按 (distance, angleRad) 分组，同 θ 一批调 `chamferDistAngle`，多组时对后续组重新定位边（handle 走 `matchEdgeHandle`，ref 走 `buildEdgeContextFromSolid`+`resolveEdge`）；删除旧 `chamferTwoDistancesShapeAware`。`matchEdgeHandle` 增加几何兜底 `matchEdgeByGeometry`（同 curveType + 内点采样落边 + 切向平行，用于前一批倒角裁短相邻边端点后重定位）。`directMode` 不再强制要求 role table ctx。
  - 结果（20×10×10 盒）：OCCT `twoDistances` 选 `>Z` 子集 4 边 → 体积 1918 / 10 面 / 20 边；全边 `cad.edges(a)` 12 边 → 体积 1788 / 26 面 / 48 边；`distanceAngle` 选 `>Z`（width=1.5、45°）→ 体积 1937 / 10 面（与等距 1.5 等价）；单边 edgeRef 仍 1985 不变。smlib 三类均 `E_CHAMFER_NO_PER_EDGE`（显式拒绝）。
- **② smlib loft 适配器缺陷（已修，`packages/core/src/smlib-kernel/smlibKernel.ts`）**：
  - 修复内容：`SmlibPrimitives` 增补 `loftShell`/`sew`；新增 `loopNormal`（Newell 法向）、`reverseLoftCurve`（直线重建 / 圆弧 `threePointArc` 反向 / 其他反向采样 `curveInterpPoints`）、`ringStartPoints`、`rotateRingToPrev`（循环移位最小顶点距离平方和，对齐 OCCT alignRingPair）、`loftSkin(sections, ruled, cap)`——要求各截面曲线数一致（否则抛含 `section curve counts differ` 的错误）、相邻截面法向反向时反向重建并对齐起点、degree = ruled ? 1 : min(3, sections.length-1)；`loft` → `loftSkin(cap=true)`、`loftShell` → `loftSkin(cap=false)`、`sew` 单壳直通 / 多形状显式拒绝。
  - 结果：反向绕向 smlib 体积 565.333 = OCCT 565.333（6 面 / 12 边）；闭合 3 截面 smlib 512 = OCCT 512（12 面 / 24 边）；顶点数不一致 smlib 报 `E_LOFT_FAILED` 且消息含 `section curve counts differ`（OCCT 报 `E_LOFT_PLANAR_RULED_UNSUPPORTED`）。`api/loft.ts` 的 `closed` JSDoc 同步为「occt / smlib 支持（brepkit 无 loftShell 显式失败）」。
  - 分类器同步：`test/support/partial-input-classifier.ts` 的 twoDistances/distanceAngle → safe 时 `smlib-reject` 否则 `both-reject`；loft：sectionCount<2 `empty-shape`、!vertexCountsMatch `both-reject`、closed<3 `both-reject`、≥3 `parity`、非平行 `both-reject`、否则 `parity`。`partial-classifier.test.ts` 语料 27 条 100% 命中（去掉「noop 必现」断言，改为断言 `confusion.noop ?? 0 === 0`）；`partial-ops.test.ts` 新增 6 个回归用例（twoDistances 子集 / 全边、distanceAngle 子集、loft 反向绕向 / 顶点数不一致 / 闭合三截面），12/12 通过。
- **③ 47 个 query/measurement common 成员标量级双引擎对拍（已实施）**：
  - `test/support/engine-parity.ts`：`EngineRunResult<HasMetrics>` 重载 `runScriptOnEngine(engine, script, part: null)` —— 不要求几何输出，把脚本叶子值（`result.activeValues`）收进 `values`，`metrics` 取显式 `part` 或首个 `brepSolid`（无则 null），供标量/坐标/JSON/Selection 输出对拍。
  - 新增 `test/parity-engines/query-parity.test.ts`（42 例，覆盖 47 个成员，42/42 通过）与台账 `test/parity-engines/query-covered-ops.ts`（47 个成员，单一事实源）。逐例显式声明三类结论：
    - **对拍一致（容差 abs/rel 1e-9）**：area、length、volume、centerOfMass、volumeCenterOfMass、bounds3D、bboxCenter/Min/Max、faceCount/edgeCount/vertexCount、isSolid/isValid/shapeType/isSameShape、shapeInfo、inspectMassProps（manifest 曾标 occt-only，实测 smlib 可用）、evolution/history/lineage、planeFrame、faceFrame、faceBySelector、faceNormal（锚点）、checkProfile（closed/edgeCount/gap）、checkSymmetry（残差 4000 ±1e-6）、explainSelection / explainSelector（剥离 hash、selected 排序后一致）。
    - **表示差异（归一化后比，同时钉固定断言）**：faceDetails（occt 多 params/location、面序不同；多重集 {surfaceType, area, normal} 一致）、edgeDetails（occt 多 curve、p1↔p2 走向/边序不同；多重集 {curveKind, length, ends} 一致）、checkProfile.nearVertices（配对编号随边序不同，数量与距离多重集一致）、faceNormal ordinal 形式（occt `[-1,0,0]` = -X 面；smlib `[0,0,-1]` = -Z 面）、edgeRef(a,1)（occt 竖边 (0,0,5)；smlib 竖边 (20,5,10)；hint 长度均 10）、faceRef(a,1)（occt role left / -X；smlib role bottom / -Z）、validateSolid/checkShape（smlib `tolerances.max_vertex/max_edge=null`；`open_edges`/`free_edges` 为 24 vs 0——smlib face→edge 哈希按面内序号 ordinalHash(face,i)，同一实体边在不同面上哈希不同，12 边 ×2 = 24；真实闭合性以 mesh 口径 `watertight=true`/`boundary_edges=0` 为准，两边一致）、booleanDiagnose（同体自减：occt 残差 0 → `OK`；smlib 残差 0.01 mm³（attempts=8）→ `SLIVER_SUSPECT`，`withinTolerance=false`）。
    - **引擎能力差异（显式拒绝 / smlib 适配器缺口）**：isInside（`containsPoint` 引擎门禁 `E_BREP_UNSUPPORTED ... requires engine occt`；occt 内外点 true/false）、childShapes（门禁 `requires engine occt`；occt 顶层 1 个子件）、edgeOn / faceOn（均 occt 门禁 op：occt 正例 edgeOn 长度 10、faceOn 面积 16，宿主由 `faceFromWire` 构造；smlib 侧在 `faceFromWire` 即以 `E_OP_FAILED ... smw_surface_type failed: not a live face id` 失败；`cad.faceOn(a, a)`/`cad.edgeOn(a, e)` 上门禁先于宿主校验返回 `E_BREP_UNSUPPORTED`）、sections（occt 层 `compared` area=200 ringCount=1；smlib 层 `error`——`collectSectionEdges` 对交线 Curve 句柄调 `getSubShapes(edge)` 报 `not implemented in P1`）、sectionsToJson（JSON 契约/字段/层位一致；smlib 层随 sections 缺口 area=0 status=error）、compareSections（自对比 `EQUAL`/pass 一致；smlib 层 areaA=0）、sectionByPlane（occt 交线总长 60；smlib 1D 曲线终端建拓扑时 `getSubShapes(edge|face)` 未实现而失败）。
  - 覆盖台账更新：`common-exclusions.ts` 删除 `query-measurement` 类别（47 名全部移入 `QUERY_COVERED_OPS`）；`common-ops.test.ts` 守卫改为 `COVERED_OPS(42) ∪ QUERY_COVERED_OPS(47) ∪ EXCLUSIONS(59) = CAD_KERNEL_MAP common 全集(148)`，并断言两份对拍覆盖集互不相交。台账 4/4 通过。
- **未解决（如实保留，均为 smlib 适配器/内核既有能力缺口，已在 query-parity 用例里钉死现状）**：smlib 对 1D 曲线/边句柄的 `getSubShapes(edge|face)` 与 `wireframe(curve)` 未覆盖，导致 `sections` / `sectionsToJson` / `compareSections` / `sectionByPlane` / `faceFromWire` 在 smlib 上不可用；smlib `containsPoint` / `childShapes` / `edgeOn` / `faceOn` 仍为 occt 门禁；smlib `validateSolid.open_edges` 受面内序号哈希影响报 24；smlib 同体自减布尔残差 0.01 mm³ 触发 `SLIVER_SUSPECT`。另：`engine-namespaces.generated.ts` / `script-face-manifest.ts` 中 `inspectMassProps` 仍标 occt-only 与实际不符，待重新生成时校正。

## 32. P2-3 终态收口（2026-12-26）：最后 19 个 `role=null` 主力 op 的角色表补齐（全 50 主力 op 角色血统清零）

接 §25「仍未覆盖」清单，本轮把 50 主力 op 里最后的 19 个 `role=null` op（探针实测）补成可解析角色血统，并收入 `role-vocabulary-matrix.test.ts` 矩阵。

- **探针基线（修复前实测 50 主力 op）**：31 个已正常（`nullRole=0` + 有 roleTable），19 个 `role=null`：`torus`(1面)/`ellipsoid`(1面)/`wedge`(5面)/`makeBaseBox`(6)/`screw`(3)/`boolean`(6)/`roof`(5)/`twistExtrude`(6)/`complexExtrude`(6)/`draftPrism`(6)/`thicken`(6)/`drill`(7)/`pocket`(11)/`boss`(11)/`offset`(26)/`alignTo`(6)/`applyMatrix`(6)/`clone`(6)/`splitByPlane`(6)。
- **根因**：生成器投影的 brep-op 经 `defineOp.wrapBrepOne` → `fromHandle` 包成 Shape 时不带 roleTable（手写 op 的 `fromBrep(..., { solid })` 也未挂表）；`loft`/`sweep` 先例是 impl 自己挂 `gen:<op>:<i>` 表。`naming` 行只按面 hash 反查 role，`reconcileRoleTableByGeom` 丢 hash 故不能直接复用。
- **新增基础设施**：
  - `packages/core/src/brep/face-evolution.ts`：`constructRoleTable(kernel, resultSolid, outOrigin, rolePrefix)`（全新构造面逐面 `gen:<prefix>:<i>`，带 hash + 几何键）；`stampRoleTableByGeom(kernel, inputSolids[], inputTable, resultSolid, outOrigin, rolePrefix)`（多输入版几何对账：①几何键逐字相同 ②`nearestReshapedInput` 改型幸存 一对一认领保留旧 role 并写结果面 hash + 几何键；未认领面 `gen:<op>:<i>`）。
  - `packages/core/src/api/result-roles.ts`（新文件）：`withResultRoles(op, impl, mode)` 兜底包装（仅结果 Shape 无表时补；支持 `'identity'|'reconcile'|'construct'`；处理 Shape / 裸 number 句柄 / `{solid, faceEvolution}` 兼容层值；同步 + thenable）；`roleTableForConstruct(kernel, solid, op, origin)`（`assignRoles` 语义名优先 + 剩余面 gen）；`stampResultRolesFromShapes(op, shapes, resultSolid, origin)`（布尔/剖分用多输入合并表对账）。
  - `packages/core/scripts/gen-l3-surface.ts`：`roleWrapMode(entry)` 按 arg-spec `naming.kind` 决定包装（identity→identity / kernel→reconcile / construct→construct），`renderBrepOp` 自动生成 `brep: withResultRoles('<op>', __own_xxx, '<mode>')` 并补 import；重生成 `api/generated/{topology,operations,sketching}.ts` 与 `api/api.d.ts`（`gen-api-dts.ts`）。
- **逐 op 语义**：
  - 语义命名器（`topology/naming/roles.ts`）：新增 `wedgeRoleFromNormal`（法向→bottom/top/left/right/front/back；实测 5 平面：`[0,0,-1]`→bottom、`[0,±.707,.707]`→front/back 斜面、`±X`→left/right）；`ROLE_ASSIGNERS` 增 `torus`/`ellipsoid`（`surface`）、`makeBaseBox`（`boxRoleFromNormal`）、`screw`（`cylinderRole` → lateral/top/bottom）；arg-spec 中 torus/ellipsoid/makeBaseBox、`primitives.ts` wedge、`screw.ts` 的 naming 同步为 construct 语义词表。
  - `screw` / `thicken` / `draftPrism`（`solid-offset`）手写 fromBrep 处挂 `roleTableForConstruct`。
  - `alignTo`（`api/align/index.ts`）：与 `translate` 同口径静态双轨（occt `translateWithHistory` / 其余引擎裸平移 + `identityHashEvolution`），沿演化 `propagateAllOrigins` 输入表 → 语义 role 1:1 保留。
  - `boolean`（`api/boolean-op/index.ts`）与 `splitByPlane`（`api/split-by-plane.ts` 两半各自）：挂 `stampResultRolesFromShapes`（幸存面继承原语义 role，新面 `gen:boolean:<i>` / `gen:splitByPlane:<i>`）。
  - `direct-executor.ts` `nameAndSyncSlot`：part 键查不到时回落 `runtimeLineage.tableOfShape(value)`——多产物成员（`r.positive` → 赋给 `part`/`out`）此前 never 登记 part 键，naming 仍是 role=null。
  - `clone` 契约更新：生成器 identity 包装使 clone 继承源 roleTable（前身 §25 记录的「裸 handle 无名降级」作废）；`brepkit-clone-fix.test.ts` 用例 (c) 由「报 nameless shape」改写为「clone 继承源角色：`edgeRef(clone,1)` → fillet 成功且面命名继承 box 语义角色」（occt × brepkit 三版本四引擎）。
- **矩阵扩充**：`role-vocabulary-matrix.test.ts` 23 → **44 用例**（新增 19 op 用例 + `constructRoleTable`/`stampRoleTableByGeom` 公开导出血统用例）。新增用例的 `requireRole` 以实测角色族为准（torus/ellipsoid `surface`；wedge/makeBaseBox `六向语义`；screw `lateral/top/bottom`；boolean/roof/twistExtrude/complexExtrude/draftPrism/thicken/drill/pocket/boss/offset/splitByPlane `gen:<op>:\d+`；alignTo/applyMatrix/clone `六向语义`）；`allowNullEdges` 按曲面接缝定额（torus 2 / ellipsoid 3 / screw 1 / drill 1）。
- **验证（单步运行，未跑整条 CI）**：修复后全 50 op 探针 **`nullRole=0`、roleTable 全部存在**（offset 26 面 `gen:offset:0..25`）；`role-vocabulary-matrix.test.ts` 44/44、`test/topology` 全目录 + `runtime-topology` + `split-by-plane-naming` + 4 个 face-evolution 测试合计 317/317、`test/topology/naming` 259/259 通过；受生成器包装波及的 `brep-operations-g3` / `shell-offset-options` / `wire-chain-and-heal-tol` / `child` / `brepkit-batchA-fix` / `brepkit-batchB-fix` 6 文件 53/53、`contract/main-ops-oracle.test.ts` 51/51 通过；`brepkit-clone-fix.test.ts` 2/2；core `tsc --noEmit` 0 错、改动文件 eslint 0 error、`check-api-test-coverage --package=core` 通过（L1 1152 exports / L2 202）。
- **状态**：P2-3 终态。计划文档 §6 P2-3 行与 §7 跳过用例 KPI、P1-3/P2-2/P2-4 过期状态标签同步改为终态。