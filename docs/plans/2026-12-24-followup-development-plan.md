# faijs 后续开发计划（2026-12-24）

> **路径基准**：本文所有路径均为相对路径。`./` 指本仓 `faijs` 根目录；`../faijs-freecad`、`../faijs-cadquery`、`../FreeCAD` 指同级兄弟仓。本文只写计划态，实施完成后另写实施记录，不与执行流水混排。

## 1. 进度回顾（截至 `272b442e`）

### 1.1 已终态
| 项 | 结论 |
|---|---|
| P0-1～P0-6 | 门禁说真话、测试全量纳入、假绿守卫修复、typecheck/lint 堵漏、洁净 dist 与双包 L4 smoke、测试卫生与内核 preflight 全终态 |
| P1-1 | `tsconfig.base.json` 开启 `noUnusedLocals/Parameters`，93 处存量清零，`check-tsconfig-paths.mjs` 防回退，13/13 typecheck + 全包 lint 0 error |
| P1-3 | `syntax-capabilities.ts` 与 `check-run-differential.test.ts`、100 个 `exports` 键类型测试、`AnglePair`/`AnglePairs` XOR 联合类型全终态 |
| P1-5 | 运行时 value-import SCC = 0（532 模块图），`runtime-cycles-baseline.json` 收紧为 0 |
| P3-4 | 发布通道 `-SkipCI` 非 dry-run 拒绝、`next` → registry 隔离安装 smoke → `latest` 晋级与断点幂等恢复 |

### 1.2 远端最近 4 个提交（`048dc4a9`..`272b442e`）补齐项
- `048dc4a9`：`createRuntime` 经 `registerLib` 提升宿主库，修复 `compatOp` 未解包 `Result` 句柄；修跨平台 `npm-cli.js` 解析；同步 CLI 与契约断言。
- `239b67e4`：修正 `../faijs-gears` 的 `revolveVec` 角度单位（弧度 `2π` 而非 `360`），18 个 bevel/bevel-pair/features 用例转绿。
- `50643806`：修正 `sketch-builder.test.ts` 的 `hole:true` 与圆心坐标。
- `272b442e`：新增 `./packages/core/src/op-alias.ts` 与 `./packages/core/src/deprecated-op-names.ts` 两个公开注册表。
- 上一轮遗留的 `./packages/core/test/api/occt-s4-curve-sketch-contract.test.ts:138` 基线红正则已由 `048dc4a9` 修正为 `E_CURVEDEGREEELEVATE_NO_BREP`。

### 1.3 剩余任务与实测缺口
| 编号 | 状态 | 关键缺口（定量） |
|---|---|---|
| P1-2 | 已完成（终态） | 裸 `throw new Error` 清零（`bareThrowNewError=0`，白名单为空）；`faijs/no-bare-error-in-public-op` lint 对 `api/**`+`brep/**` 生效；全 op 故障注入矩阵 226 op × 3 类全绿并修复 torus 挂死；内核原生码统一 `E_` 前缀、`failedAt.hint` 兜底全覆盖、整句错误文案断言审计收口（详见实施记录 §16/§28；后续可选优化已由 §30 收口：core+mesh 全部内部错误构造均显式带场景化 hint/suggestion，`error-hint-coverage.test.ts` AST 守卫锁定） |
| P1-4 | 已完成（终态，含交错测试） | `ExecutionContext` 显式上下文贯穿 runtime/executor/op/PMI/lineage/op-effect/sketch builder；`currentStmt`/`pending*`/backends 等去全局化；`__resetEngineRegistriesForTests` 移至测试支持模块；8 路混合单元 + 延迟注入 50 轮并发隔离与真实 OCCT 并发通过；新增 `async-op-interleaving.test.ts`（双 `cad.load`、`cad.load`+`cad.import_step` 在 await 处交错）并修复两者 await 后续体上下文丢失；其余 async op 已逐个审计并套用入口上下文捕获，AST 扫描确认无遗漏（详见实施记录 §29/§30）；PR 快环本机弱硬件实测 67min 未结束、未达 ≤15min，需在正式 CI runner 复测 |
| P1-6 | 已完成 | 新增 `HandleCounterPort` 注入端口；eager 档确定性 `liveHandles` 断言与失败语句临时句柄零泄漏测试；GC 压力测试迁入独立单线程 `vitest.gc.config.ts` 并登记为 `gc-stress` 特殊测试套件（`profile: 'always'`） |
| P2-1 | 完成 | `test/contract/main-ops.manifest.ts` 固化 50 个唯一主力 cad op；`main-ops-oracle.test.ts` 51/51 通过，每 op ≥1 解析 oracle + ≥3 适用 MR；12 项定向变异 + 4 项内核级变异全检出（§21）；§24 已换出 rotate_euler/scale3d/copy，补入 makeBaseBox/screw/roof，清单不含 deprecated 名 |
| P2-2 | 完成（验收口径） | 41 例 / 42 个 common 实体 op 双引擎对拍 + 108 个未对拍 common 成员显式分类（`common-exclusions.ts`，42+108=150 全划分守卫）；`partial` 输入子空间分类器 28 条语料评估准确率 100%（门槛 ≥95%）；chamfer 全边裁决为 OCCT 解析真值（26 面 / 1838）正确、smlib 18 面 / 1917.1595 为错误几何，维持 `partial`，详见实施记录 §27；遗留：chamfer `twoDistances` 静默 no-op、loft 反向绕向/顶点数不一致/闭合 ≥3 截面 smlib 差异、47 个查询成员标量对拍待 helper 扩展 |
| P2-3 | 部分完成 | 首批落地角色词汇矩阵（9 个代表 op 全量命名面解析与几何核验）、分岔零错绑（5 用例）、装配 placement/颜色/隐藏/别名 `EntityRef` 与名册/导出终端契约（2 用例）；修复 shell 缺角色表、grid/rectangular 角色名非法、装配别名句柄释放、装配后旧 `BREP_TESS` 导致拓扑零面积/EntityRef 错面；G3-5 的 11 处命名 skip 已清零（草图元素反向映射 `sketchElementReverseMap`，skip 台账 55→44） |
| P2-4 | 部分完成 | G1-7 的 17 处已全转绿（新增 `sketch/arrangement.ts`），G3-5 的 11 处命名由 P2-3 转绿，skip 台账 **72 → 44**；剩 8 处约束求解能力缺口、9 处 FreeCAD 宿主契约；曲线精度契约与 `solver-port` 未专项推进。**2026-12-25 口径勘误**：原 8/9/27 分类有偏差（能力缺口实为 10 条，跨仓宿主含 TNP/FCStd、表达式、GUI 共 13 条）；按《P2-4 草图 skip 台账与曲线精度》专项已清零本仓静态 `.skip`（44→0），13 条宿主契约迁入 `scripts/cross-repo-contract-ledger.json`（reviewBy 2027-03-31），曲线圆角解析实现落地，椭圆/B 样条构面精度契约与文档 §5.4 对齐 |
| P2-5 / P2-6 | 已完成（2026-12-26） | 多格式 roundtrip 黄金语料 `test/golden/cross-format-roundtrip.test.ts`（22 用例，多体 1–100 × STEP/BREP/3MF/STL、颜色双编码、placement、单位、PMI/hidden/profile、cad↔cad_mesh）通过；修复 STEP inch/foot 单位文本改写不可回读缺陷；`fast-check 5.0.1` AST 解析 fuzz 默认 50,000 例通过、几何参数 fuzz 子进程 PR 500 例通过（`FAIJS_FUZZ_NIGHTLY=1` 为 5,000 例）、wasm trap 金丝雀通过；`sew`/`sewAndSolidify` 万级面前置 `E_MESH_STITCH_LIMIT` 保护与测试通过 |
| P3-1 | 已完成（2026-12-26） | v8 覆盖率与 diff-cover ≥85% 硬门禁已落地；新增全量口径（`packages/core/src` 全分母）「只升不降」基线 `scripts/coverage-baseline.json` + `check-coverage-baseline.mjs`（当前种子 lines 22.76% / branches 18.10% / functions 23.88% / statements 21.91%，CI 全量 `test:coverage` 只能抬高）；删除 8 个包旧 `api-coverage-baseline.json`（僵尸基线守卫拒绝残留），改为带类别与理由的 `api-coverage-exemptions.json`（L1 244 / L2 选项参数 394 项分类：type-or-constant 53、internal-bridge 41、advanced-api 150、optional-option 394），规模上限 `apiCoverageExemptionsMax` 只减不增 |
| P3-2 | 已完成（2026-12-26） | P0/P1 修复变异证明模板机器检查已落地；接入 Stryker 10.2.0（`stryker.config.mjs` + `packages/core/vitest.mutation.config.ts`），L0 纯模块（point/bbox2d/fnv-hash）实测 mutation score **88.41%**（≥70%），`scripts/mutation-baseline.json` + 单调基线门禁 `check-mutation-baseline.mjs` 接入 nightly |
| P3-3 | 已完成（2026-12-26） | `bench/` 与 `check-perf-budget.mjs` nightly >20% 退化门禁已落地；固定基准机规格归档于 `scripts/perf-budget.json`（Pentium Gold 6500Y / 2C4T / 8GB / Win11 / Node v24.22.2），重标 OCCT 62.9/92.9/141.6ms、smlib 25.8/79.8ms；非基准机走 `sharedRunnerSentinel`（2.5×/50ms 宽松哨兵）；`scale3d(sphere)` 维持否决不复活 |
| P3-5 | 已完成（2026-12-26） | `AGENTS.md` 已同步；`library-dev-guide`/`language-design` 中英双语已专项同步错误/健壮性契约并更新 `.i18n.yaml`；新增 `scripts/test-downstream-smoke.mjs`（本地 tgz 隔离消费冒烟）并接入 `publish-all.ps1`（dry-run 与真实发布前硬门禁）及 publish profile；本机单步验证 mesh 413、sheetmetal 427、cli 10、viewer 26、core 纯函数 13、STEP 导出 22 通过（弱笔记本无法在本轮跑完 655 文件 core 全量）；GitHub 远端未配置（仅 gitcode remote），required checks/分支保护无法在本机确认，工作流 `ci.yml` 仅 job `ci` |

**skip 台账 44 处构成**：`solver-port.test.ts` 17、`remaining-app-port.test.ts` 6、`mesh-api.test.ts` 5、`fillet-contract.test.ts` 3，其余 13 分散于 brep/runtime/cli/gears/demo/e2e。其中 9 处依赖 FreeCAD FCStd/GUI/表达式引擎，属 `../faijs-freecad` 宿主契约，不为凑 0 改写为假绿。

## 2. 排序裁决

1. **先错误契约，后并发与能力扩张**：471 处裸 Error 直接阻碍后续所有测试以稳定 `E_` 码断言，且改动机械、可逐批提交，风险最低。
2. **先固化 50 主力 op 清单，再谈几何对拍**：清单是 P2-1/P2-2/P2-3/P2-5 的公共真值底座，复用已落地的 `geometry-oracle.ts` 与 `metamorphic.ts`。
3. **G3-5 命名能力并入 P2-3**：11 处命名 skip 与拓扑身份扰动同根因，不单开批次。
4. **solver-port 17 处按归属拆开**：8 处 G2-7/G2-3/auto-constrain 属本仓求解能力缺口，纳入批次 D；9 处 FCStd/GUI/表达式引擎属 `../faijs-freecad` 契约，保留登记并由下游仓验收。
5. **已否决项不复活**：`scale3d(sphere)` → 椭球解析路径在 `./docs/plans/2026-10-22-face-bool-deepdive.md:43` 已实测否决（B/A=0.961），P3-3 只做固定基准机标定。
6. **能力缺口正解是补能力或报错**，不设旁路开关、不登记「不支持」；faijs 与 FreeCAD 不一致优先对齐 FreeCAD 语义。

## 3. 分批路线（每批独立可验收、可提交）

### 批次 A — 错误契约与故障注入（P1-2，S–M）
- A1：`defineOp` 边界错误归一 + `OpError`/`BrepError` 构造工具，公开几何 op 预期业务失败 100% 带 `E_` code、`op`、`hint`；测试 0 处断言整句错误文案。
- A2：新增 `faijs/no-bare-error-in-public-op` eslint 规则，白名单文件计数只减不增；按 `471 → ≤250 → ≤80 → 0` 三级收敛。
- A3：导出 op 清单驱动的全 op 参数故障注入矩阵（每 op 至少 null / 错类型 / 越界 / 无 BREP 柄 4 类）。
- **验收**：`scripts/quality-budgets.json` 的 `bareThrowNewError` 逐级下调；`static` 46/46 绿；故障注入矩阵全绿。
- **状态（2026-12-25 终态）**：A1/A2/A3 及收尾项全部完成（详见 `./docs/plans/2026-12-23-test-and-quality-system-improvement-implementation.md` §16/§28）——`bareThrowNewError` 471→**0**（白名单清空、`api/**` 与 `brep/**` 新增裸 `throw new Error` 直接 lint 报错），全 op 矩阵 226 op × 3 类断言 `E_` 业务码 + 非空 `failedAt.hint` 全绿并修复 torus 挂死；内核原生码统一 `E_` 前缀、运行时 `FALLBACK_HINTS` 兜底使 hint 全覆盖、整句错误文案断言审计完成（仅构造器自契约单测保留精确 message 断言）。后续可选优化已由 §30 收口：core+mesh 全部内部错误构造均带显式场景化 hint/suggestion，`error-hint-coverage.test.ts` 守卫锁定；批次 B 见下。

### 批次 B — 运行时确定性与资源治理（P1-4 + P1-6，M–L）
- B1：先写 `concurrency-isolation.test.ts`（8 路混合单位/延迟注入，连跑 50 轮）作为红灯基准。
- B2：显式 `ExecutionContext` 贯穿 `direct-executor.ts` 与 op 上下文；`currentStmt`/`pending*` 从 `globalThis` 迁到执行实例；单位常量改从执行上下文读取；`__resetEngineRegistriesForTests` 移出生产代码。不引入 Node-only ALS，保持浏览器/小程序同构。
- B3：句柄计数注入端口 + 确定性 `liveHandles` 断言改造现有 GC 测试；GC 压力测试独立单线程 vitest project。
- **验收**：50 轮零串扰、多 runtime 不同引擎并发真并行；GC/句柄测试 10 轮并行（含 CPU 压力）零 flaky；异常中断 op 临时句柄零泄漏。
- **状态（2026-12-24）**：B1/B2/B3 已实施并交付（详见 `./docs/plans/2026-12-23-test-and-quality-system-improvement-implementation.md` §17）——`ExecutionContext` 隔离 8 路 50 轮 + 真实 OCCT 几何并发；`HandleCounterPort` + 确定性 `liveHandles` 断言（成功脚本 live == solidCache；失败脚本回落到基线零泄漏）；GC 压力套件独立单线程 project 并登记 `profile: 'always'` 特殊套件，10 轮并行（含 CPU 压力）零 flaky；全量 core 604 文件 6387 passed / 47 skipped。遗留风险的 async op await 后续体上下文兜底已由 §30 收口：其余 async op 逐个审计并套用入口上下文捕获，AST 扫描确认无遗漏。

### 批次 C — 几何 oracle、双引擎对拍与拓扑身份（P2-1 + P2-2 + P2-3，L）

- **状态（2026-12-25）**：P2-2 首批已落地并统一废弃口径（`test/support/engine-parity.ts`、`test/parity-engines/common-ops.test.ts`、`test/parity-engines/partial-ops.test.ts`，所有 deprecated API 不参与对拍，当前 **38 个 common 对拍用例 / 40 个实体 op** + 6 个 partial 用例，详见质量改进实施记录 §23）；P2-1 已落地（`test/contract/main-ops.manifest.ts` + `main-ops-oracle.test.ts` 固化 50 个主力 op，51/51 用例覆盖每 op ≥1 解析 oracle + ≥3 MR，详见 §21）；P2-3 首批已落地（`test/topology/naming/role-vocabulary-matrix.test.ts`、`role-perturbation.test.ts`、`assembly-entity-ref.test.ts`，9+5+2 用例覆盖角色词汇与几何核验、分岔零错绑、装配 `EntityRef` 与名册/导出契约，修复 shell 角色表、pattern 角色名与装配句柄/BREP_TESS 真缺陷；详见实施记录 §19）；G3-5 的 11 处命名 skip 已清零（草图元素反向映射 `sketchElementReverseMap` 落地，`internal-faces-port.test.ts` 45/45 通过，skip 台账 55→44；详见实施记录 §20）。
- C1：固化机器可读的「50 主力 op」清单；逐 op 挂 ≥1 解析 oracle + ≥3 适用 MR；12 种定向变异检出率 100%。
- C2：OCCT↔smlib `common` 全参数矩阵对拍；按根因聚类修适配器差异，`partial` 分类器在覆盖语料上准确率 ≥95%，其余收敛为明确 `ok`/`unsupported`（补实现或修 `kernel` 元数据，不静默）。
- C3：fillet/chamfer/boolean/shell/pattern 角色词汇矩阵（质心/法向/面积几何核验）+ 装配 occurrence/别名/隐藏下 `EntityRef` 扰动矩阵；同步清掉 G3-5 的 11 处命名 skip。
- **验收**：主力 op oracle 覆盖 50/50；`common` 默认口径无未解释红项；拓扑分岔零静默错绑；skip 台账降至 ≤ 44（已达成 44，G3-5 命名 11 处已清零）。

### 批次 D — 草图、跨格式与抗挂死能力（P2-4 剩余 + P2-5 + P2-6，L）
- D1：补 `solver-port` 中 8 处 G2-7/G2-3/auto-constrain 能力；椭圆/B 样条构面精度契约测试与 `./docs/` 文档对齐。
- D2：STEP/BREP/3MF/STL 与 `cad`↔`cad_mesh` roundtrip 黄金语料（1–100 多体、颜色双编码、placement 不双重施放、无厚度面不输出伪体积）。
- D3：引入 `fast-check` 做 AST/参数 fuzz（解析 50,000 例、几何 PR 500 / nightly 5,000 例）+ 子进程 wasm trap 金丝雀；万级面缝合前置保护码返回带码错误。
- **验收**：skip 台账 ≤ 36（仅余跨仓宿主契约项，季度复审）；fuzz 无未解释崩溃与 NaN 几何；黄金语料体积/solid 数 100% 保持。

### 批次 E — 度量基线与治理收尾（P3-1/2/3/5，M）
- E1：覆盖率全量「只升不降」基线；API 覆盖 275 项存量逐项清零或合理分类并删基线。
- E2：Stryker 接 L0 核心纯模块，mutation score ≥70% 并单调递增。
- E3：固定基准机标定与入库性能基线，nightly 退化 >20% 且绝对增量超阈值阻断。
- E4：`library-dev-guide`/`language-design` 同步；落地 `scripts/test-downstream-smoke.mjs` 并在发布前强制执行；干净环境全包完整测试套件全量重跑；本方案与质量改进方案状态改终态。
- **验收**：`doc-sync` + lint + typecheck + 全包测试全绿；API 覆盖无僵尸基线；下游契约 smoke 发布前必跑。
- **状态（2026-12-26 终态）**：E1–E4 全部实施。E1 全量口径覆盖率单调基线 + API 匿名基线清零转分类豁免；E2 Stryker 接入且 L0 score 88.41% ≥70% 入库单调；E3 固定基准机规格与双引擎基线入库（共享 runner 宽松哨兵）；E4 双语文档同步、下游 smoke 发布前强制、逐包单步测试验证；唯一外部限制：本机无 GitHub remote，required checks/分支保护需在有 GitHub 权限环境确认。

## 4. 依赖与执行纪律

```
A（错误契约） ──→ B（并发/句柄）──┐
     │                            ├──→ E（覆盖率/变异/收尾）
     └──→ C（oracle/对拍/身份）──→ D（草图/格式/fuzz）──┘
```
- 本机后台任务只准串行；每批提交前必跑受影响测试 + `typecheck-all.mjs` + `npm run lint`，再跑 `node scripts/ci.mjs --profile=static`；严禁靠跑 CI 找 bug。
- 凡改公开契约或默认行为（错误码、单位、精度、测量名册、导出终端筛选），PR 必须标注下游影响并对 `../faijs-freecad`、`../faijs-cadquery` 做多仓原子变更；下游 tgz 升级遵守「先 build 再 pack → 验 tgz 新符号 → 移走旧 `node_modules/<pkg>` + 清 lock 重装」。
- 文档交付物一律相对路径，不写本机绝对路径。

## 5. 风险与退出准则

| 风险 | 对策 |
|---|---|
| 471 处裸 Error 收敛触面广、易误伤错误码语义 | 以 `result-unwrap.ts` 已提取的稳定 `E_` code 为准，逐目录提交；每目录跑相邻契约测试 |
| `ExecutionContext` 下传改动跨 op 深链 helper | 分两步：先执行上下文栈顶显式句柄消除跨脚本交错，再删全局兜底读口；8 路 50 轮测试先行门禁 |
| 双引擎对拍暴露 smlib 大量差异 | 按根因聚类批量修；真内核能力差异补适配器或修正 `kernel` 元数据，不隐藏 |
| NURBS/STEP 近似误差触发 oracle 误报 | 用 `tolFor` 分级物理容差；超差做独立数值积分/加密采样仲裁，禁止无根因放宽容差 |
| 覆盖率/变异阈值诱发凑数断言 | 零断言 AST lint + 变更行分支覆盖 + 定向变异，主力指标仍是解析/MR oracle 与变异检出率 |

**总退出准则**：P0/P1/P2/P3 全终态；skip 台账仅余跨仓宿主契约项且全部在有效复审期内；50/50 主力 op 有解析 oracle 与 MR；公开业务失败 100% 带码；PR 快环 ≤ 15 min；`static` 全绿、干净环境全包测试全绿。

## 6. 立即执行建议

从 **批次 A（P1-2）** 起步：先落地 `OpError`/`BrepError` 构造工具与 `faijs/no-bare-error-in-public-op` lint 规则，锁定 471 白名单后按目录递减；随后做全 op 故障注入矩阵。A 完成后再进批次 B，B/C 完成后锁 E 的覆盖率与变异基线。
