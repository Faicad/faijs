# 彻底删除 engines 声明，统一使用 kernel（开发计划）

> 状态：已落地（2026-12-26）
>
> 相邻文档：[`2026-12-18-faijs-architecture-adjustment-plan.md`](2026-12-18-faijs-architecture-adjustment-plan.md)、[`docs/api-contract.md`](../api-contract.md)、[`docs/library-dev-guide.md`](../library-dev-guide.md)、[`docs/analysis/2026-12-18-occt-smlib-api-classification.md`](../analysis/2026-12-18-occt-smlib-api-classification.md)。

## 0. 用户要求（原话）

> engines应该是要删除的呀？你先检查代码，这个engines声明是否还在

> 那么请写一份开发计划文档，彻底删除engines的写法，全部用kernel

本方案的目标：仓库内所有“这个 op / 函数能在哪些 BREP 内核上执行”的声明只保留 `kernel`（`'common' | 'occt' | 'smlib'`，可带 `partial: true`）这一种写法；`engines` 字段、类型、运行时读取、生成物输出、测试断言和文档口径全部删除，不保留废弃别名，也不保留“未声明 engines = 全引擎”的旧语义。

## 1. 目标与非目标

### 1.1 目标

- `DualOpOptions` / `DualOpMeta` / `CompatSpec` / `ArgSpec` / `ScriptFaceOp` / `LibFunctionView` 及公开类型中不再存在 `engines` 字段，只保留 `kernel`（以及 `partial`）。
- 运行时引擎身份门禁只读 `kernel`（含由 `CAD_KERNEL_MAP` 回填的结果），不再存在 `meta.engines` 优先于 `meta.kernel` 的分支。
- 所有手写 op、`arg-spec.ts` 条目、`generated/*.ts` 生成物、普通函数断言、第三方库函数注解全部使用 `kernel`。
- `packages/faijs-fasteners`、`packages/faijs-gears` 等仓库内库的声明和清单同步改为 `kernel`。
- 生成器（`gen-l3-surface.ts`、`scan-occt-op-coverage.ts`、`gen-ops-api-inventory.ts`、`gen-skill-docs.ts`、`api-surface-snapshot.mjs`）和门禁（`check-platform-imports.mjs`）只接受 `kernel`；出现 `engines` 声明即失败或报错。
- 对外文档（中英双语与生成式 API 手册）不再把 `engines` 描述为可用写法；全部改述为 `kernel`。
- 新增静态守卫，防止 `engines` 声明回流。

### 1.2 非目标与边界

- `BREP_ENGINE_IDS`、`brepEngineId`、`engineId`、`BREP_ENGINE_ID_SET`、引擎注册表与适配器中的“引擎 id 列表”不是 op 能力声明，保留不动。
- `scripts/perf-budget.json` 的顶层 `engines` 对象是按引擎 id 分组的性能预算表，不是能力声明，保留不动。
- 库级 `package.json` 的 `faijs.lib.platform` 是库的“语义基准/定位”字段（与函数级内核声明是两个维度），本方案保留；只把函数级 `fn.engines` 改成 `fn.kernel`，并把 `describeLib` 的逐函数视图从 `engines` 对齐为文档已声明的 `kernel`。
- 文档、注释、测试标题里作为普通英文复数出现的 “engines”（如 “multi-engine”“local engines”）不要求改名；判断标准是：凡表达“该 op / 该函数允许在哪些内核上运行”的字段、类型或参数，一律不得叫 `engines`。
- 已归档的 `docs/plans/yyyy-mm/` 文档不改。
- 本方案不包含 occt-wasm 版本升级与 brepkit 物理删除；brepkit 继续按现有兼容策略保留为已废弃引擎 id。

## 2. 现状扫描（已核实，HEAD `eaa99ebd`）

### 2.1 声明面

- `packages/core/src/api` 下存在 56 行独立成行的 `engines: [...]` 值声明（不含注释）：22 个手写 api 文件共 39 处，`api/surface/arg-spec.ts` 17 处；`arg-spec.ts` 中带 `engines` 的条目共 37 条。
- `engine-namespaces.generated.ts` 的 `CadKernelEntry` 已经只使用 `kernel`，但 `api` 手写 op 与 `arg-spec` 仍主要写 `engines`，只有 6 个 op 写了 `kernel: 'occt'`（`curve-sketch/index.ts` 3 处、`fillet-variable.ts`、`nurbs-surface.ts`、`surface.ts`）。
- 现存 `engines` 取值有四种形态：`['occt']`、`['occt', 'smlib']`、`['occt', 'brepkit']`（`api/from-mesh.ts`）、`['occt', 'brepkit', 'smlib']`（`api/sweep.ts`）。
- `arg-spec.ts` 的 `ArgSpec` 以 `engines?: readonly BrepEngineId[]` 描述平台限定；`gen-l3-surface.ts` 把该字段透传为 `generated/operations.ts`、`generated/topology.ts`、`generated/script-face-manifest.ts` 里的 `engines: [...]`；`ScriptFaceOp` 类型也仍带 `engines?: readonly string[]`。

### 2.2 运行时与库 API

- `define-op.ts`：`DualOpOptions` 同时暴露 `engines?: readonly BrepEngineId[]` 和 `kernel?: 'common' | 'occt' | 'smlib'`；`DualOpMeta` 同时保存两者；引擎门禁先取 `meta.engines`，为空才回退到 `meta.kernel`；`assertLibConforms` 仍校验 `meta.engines`；旧 brepkit 例外用“存在显式 engines”作为判断条件。
- `api/internal/compat-op.ts`：`CompatSpec` 继承 `DualOpOptions`，因此带 `engines`；`compatOp` 只把 `engines` 透传给 `defineOp`，没有透传 `kernel` 与 `partial`。
- `api/internal/l3-bridge.ts`：普通函数使用的引擎断言签名为 `assertEngineFor(opName, engines: readonly string[])`；调用点在 `api/measure-query/index.ts`（12 处）、`api/shape-type/index.ts`（2 处）、`api/view-export/index.ts`（4 处）、`api/curve-sketch/index.ts`（1 处）、`api/export-brep.ts`（1 处）。
- `cad-runtime/admit-compat-lib.ts`、`cad-runtime/lib-decl.ts`、`cad-runtime/runtime.ts`：裸函数注解仍叫 `fn.engines`，有效值解析链为 `fn.engines ?? lib.platform ?? 中立`；`LibFunctionView` 暴露 `engines?: readonly BrepEngineId[]`；`describeLib` 的逐函数视图仍返回 `engines`（而 `docs/library-dev-guide.md` 已经写成 `{ kernel, partial, outputs }`，文档与实现不一致）；`libsUnder` 读取 `dualOpMetaOf(value)?.engines` 做静态拒绝判定。

### 2.3 生成器与门禁

- `gen-l3-surface.ts` 生成 `engines` 字面量，并生成 `ScriptFaceOp` 的 `engines?: readonly string[]`。
- `gen-ops-api-inventory.ts` 与 `gen-skill-docs.ts` 读取 `manifest.engines` / `meta.engines` 生成文档与技能说明。
- `scripts/check-platform-imports.mjs` 规则 2 同时接受 `engines: [...]` 与 `kernel: 'occt'`，报错文案也只提 `engines`。
- `packages/core/scripts/scan-occt-op-coverage.ts` 在本次 `eaa99ebd` 修复后同时识别 `engines: ['occt']` 与 `kernel: 'occt'`；`occt-op-coverage.json` 的依据仍是两者并集。
- `scripts/api-surface-snapshot.json` 含 `DualOpOptions`、`DualOpMeta`、`ArgSpec`、`ScriptFaceOp`、`LibFunctionView` 的 `engines` 签名，删除字段后必须重生成。

### 2.4 库、测试与文档

- `packages/faijs-fasteners`：`recess.ts` 1 处、`thread.ts` 5 处使用 `(fn as { engines?: readonly BrepEngineId[] }).engines = ['occt']`；`engine-declaration.test.ts` 断言 `describeLib` 的 `engines` 与函数对象上的 `engines`。
- `packages/faijs-gears/src/index.ts`：清单类型与校验逻辑仍以 `engines` 为字段（`FunctionWithMeta.engines`、`LibFunctionEntry.engines` 等），`LibFunctionView` 变更后需同步。
- `packages/core/test`、`packages/tests` 中约 50 个测试文件引用 `engines`：包括 `arg-spec-capabilities.test.ts`、`compat-op.test.ts`、`curve-arc-engines.test.ts`、`curve-ellipse-engines.test.ts`、`mesh-bridge-contract.test.ts`、`engine-switch*.test.ts`、`engine-verdict-equivalence.test.ts`、`lib-declaration.test.ts`、`p4-l3-e2e.test.ts`、`v53-lib-brep-dispatch.test.ts` 等。
- 常驻文档中仍把 `engines` 作为现行写法的有：`docs/api-contract.md` / `.zh.md`（§7.11、§8.1 与若干 op 说明）、`docs/faq.md` / `.zh.md`、`docs/library-dev-guide.md` / `.zh.md`、`docs/sketch-contract.md` / `.zh.md`、`docs/ops-api-inventory.md` / `.zh.md`（生成式）；另有若干 `api/*.ts` 头注、`api-namespace.ts` 注释与 `docs/analysis/2026-12-18-occt-smlib-api-classification.md` 中的措辞。

## 3. 目标设计

### 3.1 kernel 唯一声明模型

| 概念 | 声明写法 | 语义 |
|---|---|---|
| `cad` 成员 / op | `kernel: 'common' \| 'occt' \| 'smlib'`，可选 `partial: true` | `'common'` = occt 与 smlib 都支持；`'occt'` = 仅 OCCT；`'smlib'` = 仅 smlib；`partial` = smlib 仅部分支持，执行决定 |
| 第三方库函数（裸函数） | `fn.kernel = 'occt'`（或 `'smlib'` / `'common'`） | 函数实现事实；未声明时按 `fn.kernel ?? platform 推导 ?? 'common'` 解析 |
| 普通脚本面函数（assert 型） | `assertKernelFor(name, 'occt')`（仅 `'occt' \| 'smlib'` 需要断言） | `'common'` 无需调用断言；非目标内核在触碰内核前抛 `BrepUnsupportedError` |
| 库级定位 | `faijs.lib.platform`（保留） | 库的语义基准定位；仅用于推导缺省生效 kernel 与 peer 校验，不叫 `engines` |

运行时门禁规则（仅读 `kernel`）：

- `kernel === 'common'`：不设内核门禁，当前任意 BREP 引擎可执行（含已废弃 brepkit）。
- `kernel === 'occt'`：要求当前引擎为 `occt`；`brep_mock` 按 D11-3 豁免；`brepkit` 继续走现有 legacy 兼容例外（不再依赖“无显式 engines”判断），`smlib` 在执行前抛 `BrepUnsupportedError`。
- `kernel === 'smlib'`：要求当前引擎为 `smlib`；`brep_mock` 豁免；`occt` / `brepkit` 在执行前抛 `BrepUnsupportedError`。
- `partial: true` 不在运行时拦截，仅影响预检报告。

### 3.2 旧 engines 值到 kernel 的映射

| 旧写法 | 新写法 | 说明 |
|---|---|---|
| `engines: ['occt']` | `kernel: 'occt'` | 绝大多数平台 op |
| `engines: ['occt', 'smlib']` | `kernel: 'common'` | `curve-sketch` 的 5 个 op 与 arg-spec 中对应条目 |
| `engines: ['occt', 'brepkit']` | `kernel: 'occt'` | 仅 `fromMesh`；`brepkit` 由 legacy 兼容例外继续放行，`smlib` 仍被拒 |
| `engines: ['occt', 'brepkit', 'smlib']` | `kernel: 'common'` | 仅 `sweep`；`common` 不拦截 brepkit，内部 `STRATEGIES_BY_ENGINE` 继续按引擎判断能力 |
| 未声明 `engines`（中立） | `kernel: 'common'`（由 `CAD_KERNEL_MAP` 或显式声明补齐） | 不再存在“未声明 = 全引擎”的独立语义 |

迁移后逐项验证上述边界（尤其 `fromMesh` 在 brepkit 上的 legacy 放行与 `sweep` 在 smlib 上的可用性）必须与迁移前一致。

### 3.3 defineOp / compatOp / 普通函数

- `DualOpOptions` 只保留 `kernel?` 与 `partial?`；`DualOpMeta` 只保留 `kernel?` 与 `partial?`；删除 `engines` 字段、JSDoc 与校验分支。
- `defineOp` 构造期：显式 `kernel` 优先；未显式声明且 `meta.name` 在 `CAD_KERNEL_MAP` 中时按 map 回填；未命中 map 的第三方 op 保持 `'common'` legacy 行为。若调用方在声明对象上仍传入 `engines`，运行时给出明确错误并指明改用 `kernel`（不再读取该字段；TypeScript 类型层直接拒绝）。
- `compatOp`：`CompatSpec` 不再包含 `engines`；`compatOp` 把 `kernel` / `partial` 透传给 `defineOp`（当前遗漏的两项一并补齐）。
- `assertLibConforms`：删除 `engines` 校验，新增 `kernel` 合法值校验（`'common' | 'occt' | 'smlib'`）；检测到 `engines` 属性时报迁移错误。
- `l3-bridge.ts`：用 `assertKernelFor(opName, kernel: 'occt' | 'smlib')` 取代 `assertEngineFor(opName, engines)`，更新 5 个调用文件中的全部调用点为 `assertKernelFor('<op>', 'occt')`；报错文案改为 `requires kernel occt`。

### 3.4 库运行时

- `EngineCarrier` 改为 `{ kernel?: 'common' | 'occt' | 'smlib' }`；`admit-compat-lib.ts` 解析有效内核：`fn.kernel` 优先，否则由 `lib.platform` 推导（`['occt']` → `'occt'`，`['smlib']` → `'smlib'`，同时含两者或空数组 → `'common'`），并写入提升后 op 的 `kernel` 元数据。
- `lib-decl.ts`：`LibFunctionView` 的 `engines?: readonly BrepEngineId[]` 改为 `kernel?: 'common' | 'occt' | 'smlib'`（对齐 `docs/library-dev-guide.md` 已写的 `{ kernel, partial, outputs }`，补 `partial?: boolean`）；`resolveFunctionEngines` 改为 `resolveFunctionKernel`；`describeLib` 逐函数返回 `kernel`；`LibDescription.platform` 保留。
- `runtime.ts`：删除所有 `fn.engines` 读取与错误提示中的 `engines`；`libsUnder` 按有效 `kernel` 与当前 `engineId` 做静态拒绝判定；对仍声明 `fn.engines` 的库在装配期报错并提示 `fn.kernel = ...`；`autoLift: false` 时声明了 `fn.kernel` 或非空 `platform` 的拒绝逻辑保留。
- 库级 `faijs.lib.platform` 不改名；若 `platform` 含 `brepkit` 等 legacy 组合，推导规则统一按“含 occt 且含 smlib → common；仅 occt → occt；仅 smlib → smlib；空/未声明 → common；其余组合报错提示用 `kernel` 显式声明”。

### 3.5 arg-spec、生成物与门禁

- `ArgSpec` 的 `engines?: readonly BrepEngineId[]` 改为 `kernel?: 'common' | 'occt' | 'smlib'`；`arg-spec.ts` 中 37 条带 `engines` 的条目按 §3.2 映射为 `kernel`，并删掉相关注释里的旧口径。
- `gen-l3-surface.ts`：`generated/operations.ts`、`generated/topology.ts` 输出 `kernel: '...'`；`generated/script-face-manifest.ts` 的 `ScriptFaceOp` 改为 `kernel?: 'common' | 'occt' | 'smlib'` 并输出 `kernel`；生成器可对每个生成 op 断言 `kernel` 非空（来自条目或 `CAD_KERNEL_MAP`）。
- `scan-occt-op-coverage.ts`：删除 `engines` 正则、并集合并与兼容分支，只读 `kernel`；C2/L3 判定按 `kernel === 'occt'`；更新文件头注释与报告表格文案（“已声明 kernel” / “未声明 kernel”）；重跑后应保持 `upstreamVersion: 5.29.0`、241 个方法、`L3: []`、C1 132 / C2 41 / C3 7 / C4 33 / C5 7 / C6 21。
- `gen-ops-api-inventory.ts`、`gen-skill-docs.ts`：从 `manifest.kernel` / `meta.kernel` 读取平台限定并生成新文案（“平台限定：仅 `occt` 内核（`kernel: 'occt'`）”），不再输出 `engines: [...]`。
- `check-platform-imports.mjs`：规则 2 只接受 `kernel: 'occt'` / `kernel: 'smlib'`；报错文案改为 `must declare kernel: '<engine>'`；补 `--self-test` 负向用例（包含“只写 engines 必须失败”）。
- 新增（或并入 `check-platform-imports.mjs`）静态守卫：扫描 `packages/*/src`、`packages/core/scripts`、`scripts` 中的声明形态 `engines\s*[:=]`，除 allowlist（`perf-budget.json`、`BREP_ENGINE_IDS` 等非声明项）外一律失败，防止回流。

## 4. 变更清单

### 4.1 核心类型与运行时

| 文件 | 变更 |
|---|---|
| `packages/core/src/define-op.ts` | 删除 `DualOpOptions.engines`、`DualOpMeta.engines`、`meta.engines` 门禁分支与 `assertLibConforms` 的 engines 校验；门禁只用 `meta.kernel`；JSDoc 更新 |
| `packages/core/src/api/internal/compat-op.ts` | 不再解构/透传 `engines`；透传 `kernel`、`partial` |
| `packages/core/src/api/internal/l3-bridge.ts` | `assertEngineFor(opName, engines)` → `assertKernelFor(opName, kernel)`，更新注释与报错文案 |
| `packages/core/src/api/measure-query/index.ts`、`shape-type/index.ts`、`view-export/index.ts`、`curve-sketch/index.ts`、`export-brep.ts` | 调用点全部改为 `assertKernelFor(..., 'occt')` |
| `packages/core/src/cad-runtime/admit-compat-lib.ts`、`lib-decl.ts`、`runtime.ts` | `fn.engines` → `fn.kernel`；`resolveFunctionEngines` → `resolveFunctionKernel`；`LibFunctionView.engines` → `kernel`（补 `partial`）；`describeLib` / `libsUnder` 只读写 kernel；装配期拒绝 `fn.engines` 并给出迁移报错 |
| `packages/core/src/api/cad-kernel-map.ts`、`engine-check.ts` | 核对只使用 kernel；无需改语义，仅确认无 engines 残留 |

### 4.2 平台 op 与 arg-spec

| 文件 | 变更 |
|---|---|
| `packages/core/src/api/surface/arg-spec.ts` | `ArgSpec.engines` → `kernel`；37 条条目按 §3.2 映射；清理注释 |
| 22 个手写 api 文件（`curve-sketch/index.ts`、`surface-face/index.ts`、`wire-on.ts`、`measure-query/index.ts`、`boolean-op/index.ts`、`draft.ts`、`feature-repair.ts`、`from-mesh.ts`、`half-space.ts`、`import-brep.ts`、`loft-advanced.ts`、`offset2d.ts`、`punch-hole.ts`、`screw.ts`、`sketch-on-surface.ts`、`solid-from-faces.ts`、`solid-offset/index.ts`、`split.ts`、`surface.ts`、`sweep.ts`、`sweep-advanced.ts`、`thicken.ts`） | 39 处 `engines: [...]` 改为对应 `kernel: ...`（`from-mesh` 与 `sweep` 按 §3.2 特例）；文件头注、`api-namespace.ts` 注释里的 `engines:['occt']` 措辞改为 `kernel:'occt'` |
| `packages/core/scripts/gen-l3-surface.ts` | 生成 `kernel` 字段；`ScriptFaceOp` 类型改 `kernel`；重新生成 `packages/core/src/api/generated/operations.ts`、`topology.ts`、`script-face-manifest.ts`（以及同源的 `script-face.ts` 如受影响） |
| `packages/core/scripts/gen-engine-namespaces.ts` | 仅注释/文案核对；生成物仍只有 kernel |

### 4.3 工作区库

| 文件 | 变更 |
|---|---|
| `packages/faijs-fasteners/src/recess.ts`、`thread.ts`、`index.ts`、`kernel.ts` | 6 处 `(fn as { engines?: ... }).engines = ['occt']` 改为 `(fn as { kernel?: ... }).kernel = 'occt'`；JSDoc 同步 |
| `packages/faijs-gears/src/index.ts` | 清单类型 `engines?: readonly BrepEngineId[]` 改为 `kernel?: 'common' \| 'occt' \| 'smlib'`；`libManifest` 校验与输出字段同步；保持本库恒缺省（全部函数按 `common` 解析）的语义 |
| 其余库包（`cam`、`sheetmetal`、`faijs-viewer`、`faijs-all`） | 核查无 `engines` 声明；`faijs.lib.platform` 保留不动 |

### 4.4 测试

- 更新所有读取 `meta.engines` / `fn.engines` / `manifest.engines` 的断言为 `kernel`（`packages/core/test/**`、`packages/faijs-fasteners/test/engine-declaration.test.ts`、`packages/tests/faijs/**`），逐文件对照 §2.4 列表，不删除覆盖面。
- 更新 `packages/core/test/api/surface/arg-spec-capabilities.test.ts`：改为断言条目的 `kernel` 取值合法，且非 occt 条目不得声明 `kernel: 'occt'`。
- 更新 `packages/core/test/occt-scan/coverage-baseline.test.ts` 与快照后的合理断言（如果字段/文案与 engines 相关）。
- 新增负向测试：`defineOp({ engines: ['occt'] } as never)` 在运行时/`assertLibConforms` 报清晰迁移错误；`admitCompatLib` 拒绝 `fn.engines`；`check-platform-imports --self-test` 覆盖“仅 engines 声明必须失败”。
- 新增/保留门禁行为测试：`kernel:'occt'` 在 smlib 上执行前抛 `BrepUnsupportedError`、`brepkit` legacy 放行；`kernel:'common'` 在 occt/smlib 均可调；`kernel:'smlib'` 在 occt 上拒绝；`brep_mock` 豁免不变。
- 如公开 TS 类型测试（`packages/core/test-d/**`）引用 `engines`，同步改为 `kernel` 或 `@ts-expect-error` 负向断言。

### 4.5 文档与快照

- 常驻双语文档同步改口径并更新 `docs/i18n/*.i18n.yaml`：`docs/api-contract.md` / `.zh.md`、`docs/faq.md` / `.zh.md`、`docs/library-dev-guide.md` / `.zh.md`、`docs/sketch-contract.md` / `.zh.md`；删除“显式 engines 白名单”与“engines 是唯一收窄轴”表述，改为 kernel 口径，描述 `kernel` 缺省回填与 brepkit legacy 例外。
- 生成文档：重跑 `gen-ops-api-inventory` 更新 `docs/ops-api-inventory.md` / `.zh.md`；重跑 `gen-skill-docs` 更新受影响技能文档。
- 技术分析文档 `docs/analysis/2026-12-18-occt-smlib-api-classification.md` 中把 `engines: ['occt']` 措辞改为 `kernel: 'occt'`（统计数字不变）。
- 重写 `scripts/api-surface-snapshot.json`：`node scripts/api-surface-snapshot.mjs --write`，确认公开类型中 `engines` 全部消失且新增/改名后的 `kernel` 签名入库。

## 5. 实施顺序

1. **阶段 A：核心契约收口** — 删除 `define-op.ts` 的 `engines` 类型/元数据/门禁分支；更新 `compat-op.ts`、`l3-bridge.ts` 与 5 个普通函数调用文件；更新 `cad-runtime` 的 `fn.kernel` / `describeLib` / `libsUnder`。先跑核心单元测试确认门禁语义与旧行为等价。
2. **阶段 B：平台 op 与生成物** — 改写 22 个手写 api 文件与 `arg-spec.ts`；更新 `gen-l3-surface.ts` 与 `ScriptFaceOp` 类型；重跑 `gen:surface`；跑 `engine-namespaces.test.ts`、`arg-spec-capabilities.test.ts`、`define-op.test.ts` 等。
3. **阶段 C：库包与集成测试** — 迁移 `faijs-fasteners`、`faijs-gears`；更新 `packages/tests` 与 `packages/core/test` 所有断言并补负向测试。
4. **阶段 D：门禁、扫描器、文档与快照** — 更新 `check-platform-imports.mjs`、`scan-occt-op-coverage.ts`（删 engines 兼容分支）、`gen-ops-api-inventory.ts`、`gen-skill-docs.ts`；重跑 `scan-occt-op-coverage`、`gen-ops-api-inventory`、`gen-skill-docs`、`api-surface-snapshot.mjs --write`、`doc-sync` 相关生成；更新双语常驻文档与 i18n 记录。
5. **阶段 E：全仓 grep 收尾** — 按 §6.2 的 grep 清单逐条核对，确认只剩非声明用途。

每个阶段可独立提交但最终需同一 PR 合并（公开类型为 breaking change，commit message 使用 `refactor(core)!:` 并写明 BREAKING CHANGE；文档与代码同提交）。本机开发按单步验证执行，不整条运行 CI profile。

## 6. 验证与验收

### 6.1 本机单步验证（不跑整条 CI profile）

- 单测试文件：`npx vitest run packages/core/test/define-op.test.ts packages/core/test/cad-runtime/lib-declaration.test.ts packages/core/test/api/surface/arg-spec-capabilities.test.ts packages/core/test/api/internal/compat-op.test.ts packages/core/test/api/engine-namespaces.test.ts packages/core/test/brep/engine/engine-switch.test.ts packages/core/test/brep/engine/engine-switch-smlib.test.ts packages/core/test/brep/engine/engine-verdict-equivalence.test.ts packages/core/test/occt-scan/coverage-baseline.test.ts packages/core/test/occt-scan/recognize.test.ts packages/faijs-fasteners/test/engine-declaration.test.ts packages/tests/faijs/v53-lib-brep-dispatch/v53-lib-brep-dispatch.test.ts packages/tests/faijs/p4-l3-e2e/p4-l3-e2e.test.ts`。
- 生成器幂等：`npx tsx packages/core/scripts/gen-l3-surface.ts`、`npx tsx packages/core/scripts/scan-occt-op-coverage.ts` 重跑后 `git diff` 应为空；`node scripts/api-surface-snapshot.mjs --check` 通过。
- 静态门禁单步：`node scripts/check-platform-imports.mjs --self-test`、`node scripts/check-platform-imports.mjs`、`node scripts/check-kernel-version.mjs`、`node scripts/check-lockstep.mjs`、`npm run doc-sync`、改动文件 eslint；`npm run typecheck` 作为单步运行（本机曾整轮通过，若超时则逐包 `typecheck -w` 并如实说明）。
- 新增防回流守卫的自测与全仓扫描（无 allowlist 外命中）。

### 6.2 验收标准

- `git grep -nE '\bengines\s*[:=]' -- packages scripts docs ':!docs/plans/2026-12-18*'` 在声明路径（`packages/*/src`、`packages/core/scripts`、生成物、`arg-spec.ts`、`package.json` 的 faijs 字段）零命中；仅剩性能预算表的 `engines` 键、`BREP_ENGINE_IDS` 等非声明项，并逐条列明理由。
- `git grep -n 'engines' -- packages/core/src/define-op.ts packages/core/src/api/internal/compat-op.ts packages/core/src/cad-runtime/lib-decl.ts packages/core/src/cad-runtime/admit-compat-lib.ts packages/core/src/api/surface/arg-spec.ts packages/core/src/api/generated` 零命中（注释同步清理）。
- `DualOpOptions`、`DualOpMeta`、`CompatSpec`、`ArgSpec`、`ScriptFaceOp`、`LibFunctionView` 的公开类型签名中不存在 `engines`；`scripts/api-surface-snapshot.json` 已更新且 `--check` 通过。
- 全部平台 op 全部带 `kernel`，运行时门禁只依据 `kernel`；`fromMesh`、`sweep` 在 occt / smlib / legacy brepkit 上的可执行性矩阵与迁移前一致。
- `occt-op-coverage.json` 重新生成后 `upstreamVersion: 5.29.0`、241 个方法、`L3: []`、六类计数为 132 / 41 / 0 / 7 / 33 / 7 / 21；`coverage-baseline.test.ts` 通过。
- `packages/faijs-fasteners` 6 个 OCCT-only 函数通过 `kernel: 'occt'` 声明；`faijs-gears` 清单与 `describeLib` 返回 `kernel`；相关测试全过。
- 双语文档与 `docs/i18n/*.i18n.yaml` 通过 `doc-sync`；`scripts/check-platform-imports.mjs` 仅认 kernel 且自测通过；新增防回流守卫通过。

## 7. 风险与处理

- **公开 API 破坏性变更**：移除 `engines` 字段会让仍写 `fn.engines = ['occt']` 的第三方库或外部 op 声明失效。处理：TypeScript 类型直接拒绝；运行时装配期/`assertLibConforms` 明确报 `use 'kernel' instead of 'engines'`，不静默忽略；在 commit message 与发布说明中声明 BREAKING CHANGE。
- **brepkit legacy 行为变化**：`defineOp` 旧逻辑以“是否有显式 engines”区分 legacy brepkit 例外，删除后必须保持 `kernel:'occt'` + brepkit 放行、`kernel:'smlib'` 拒绝 brepkit 的既有矩阵；用现有 engine-switch 与新增测试锁定。
- **`fromMesh` / `sweep` 映射错误**：`fromMesh` 不能用 `'common'`（会放开 smlib），必须映射 `'occt'` 并验证 brepkit legacy 仍可走；`sweep` 映射 `'common'` 后需验证 smlib 与 brepkit 既有路径不受影响。
- **生成物漂移**：只改 `arg-spec.ts` 不重跑生成器会导致 `script-face-manifest.ts` 仍输出 `engines`；所有生成器必须支持无 `engines` 的输出并在验收中以“重跑无 diff”作为硬条件。
- **扫描器与基线漂移**：`scan-occt-op-coverage.ts` 必须删除 engines 解析分支并重生成 `occt-op-coverage.json`，否则会继续把旧字段当作能力依据；重跑后核对 241 / L3 0 与六类计数不变。
- **文档不同步**：`docs/ops-api-inventory.*` 为生成文件，禁止手改，必须改生成器后重跑；双语常驻文档改完必须更新 i18n 记录并通过 `doc-sync`。
- **本机验证限制**：8G / 2 核本机不整条跑 CI profile，按 §6.1 单步验证并在汇报中如实说明覆盖范围与未测项。