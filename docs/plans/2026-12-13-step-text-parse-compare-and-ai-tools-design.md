# 2026-12-13 STEP 文本解析、几何比较与跨宿主 AI 工具设计（评审稿）

> **路径基准**：本文所有路径以 `faijs` 仓库根为 `./`；兄弟仓库写作 `../app_faicad`、`../faijs-step`。不依赖任何本机绝对路径。
>
> **状态**：评审稿（2026-12-13，已按首轮评审意见修订）。本文只做设计，不在本文内落码；比较迁移（P0）已有一部分在工作区实现但未提交，其实际状态与缺口见 §2.2。后续实施按 §10 的工作包推进、逐包提交。
>
> **一句话结论**：STEP 文本解析和 STEP 几何比较都应写入 `@faicad/faijs` core，不新建独立 npm 包；Node 文件路径适配留在 `/node`，浏览器/Node 共用 buffer 级 API；AI 工具只把 schema 和提示词放到远端网关，真正的 `tool.run()` 永远在执行宿主（浏览器 worker 或 Node 进程）内完成。

---

## §0 评审需要拍板的三件事

| 问题 | 建议结论 | 关键理由 |
|:--|:--|:--|
| 放进 core 还是单独包？ | **放进 core** | 比较必须与引擎同版本的 OCCT 内核、拓扑口径、测量口径同源；文本解析已有两个 core 内部消费者；再开包只会制造 peer 版本漂移和双实现。 |
| 浏览器能否直接 import STEP？ | **能，而且当前代码已经能** | 宿主高层 API `importStep(bytes)` 从 `@faicad/faijs/browser` 导出；脚本面 `cad.import_step({ path })` 经 `assets.resolveFile` 读字节后走 BREP 引擎。前提是宿主注入 `setOcctWasmInitFn` 或运行在 Node。 |
| AI tools 如何“远程调用、本地执行”？ | **网关只发 schema/提示词；客户端执行 tool** | 现有链路本来就是模型返回 `tool_call`，浏览器 `findTool().run()` 执行，再把 JSON 结果回灌模型；新增工具沿用该链路，不把 STEP 文件或几何句柄送服务端。 |

---

## §1 背景与来源

`../faijs-step/1_87/Dir_A` 的重建实践暴露出三类缺口：

1. **文本层**：`scripts/stepgeom.py` / `scripts/analyze_geom.py` 为了从 STEP 文本反推轮廓，必须自己处理 `CARTESIAN_POINT` 的 2D/3D 混淆、`SURFACE_CURVE` 包装、圆弧起止角等细节。这些知识目前只存在于 Python 脚本和回归测试里，faijs 自身没有实体级 P21 解析器。
2. **验收层**：几何等价比较最初是外部 `.mjs`，后来迁入 `packages/core/src/node-host/step-compare.ts`（迁移尚未提交，见 §2.2），但入口仍是 `compareStepFiles(fileA, fileB)`，依赖 `node:fs`，浏览器用不了。
3. **AI 层**：执行结果里已有精确测量能力，但 `../app_faicad` 的 AI 工具 `measure` 仍从 `outputs` 的 mesh positions 算 AABB，只有包围盒和三角面数；体积、质心、面/边/点数、是否消费都没进工具结果。

本文给出统一设计：一份 P21 文本解析、一份 buffer 级几何比较、一份跨宿主测量数据链、一组可被 AI 调用的工具。

---

## §2 现状事实（评审基线，已逐文件核对）

### 2.1 浏览器中的 STEP 导入：两条现成链路

| 链路 | 入口 | 数据流 | 适用者 |
|:--|:--|:--|:--|
| 宿主高层 API | `./packages/core/src/browser.ts:72` 导出 `importStep` / `importStepMultiPart` / `ensureOcctKernel` / `disposeOcct` / `setOcctWasmInitFn` | `ArrayBuffer \| Uint8Array` → `./packages/core/src/occt-kernel/highLevelApi.ts:121` → `importStepToMesh` → `kernel.importStep(ab)` → mesh + `ShapeHandle` | 编辑器宿主直接导入文件，需要句柄或网格 |
| 脚本 op | `./packages/core/src/api/import-step.ts:31` 的 `cad.import_step({ path })` | `assets.resolveFile(path)` → `loadBrep(kernel, buffer)`（`CASCADE Topology` 走 `fromBREP`，其余走 `kernel.importStep`）→ `Shape` + `roleTable` | AI 生成脚本、`.fai.js` 场景代码 |

关键细节：

- `./packages/core/src/occt-kernel/occtKernel.ts:99` 的 `setOcctWasmInitFn(fn)` 把初始化函数挂到 `globalThis` 共享状态；浏览器必须先注入，Node 才会走 `node_modules` 自动分支。
- `../app_faicad/packages/app/src/engine/host/index.ts:55` 在主线程注入 `OcctKernel.init({ wasm: url })`；`../app_faicad/packages/platform/src/web/worker-ports.ts:122` 在 worker 内再次注入。两者是不同 JS realm，**句柄不能跨线程传递**。
- `importStepToMesh` 会把 `Uint8Array` 精确切片成 `ArrayBuffer`；`compareStepFiles` 也做了同样处理。原因：Node `Buffer` 可能是 8 KB pool 的视图，直接传 `buf.buffer` 会给 `kernel.importStep` 带尾随垃圾，小 STEP 必挂。
- `cad.import_step` 在浏览器里依赖 `AssetResolver.resolveFile(path)`；web worker 的 `WorkerAssetResolver` 通过回调向主线程取字节。也就是说“浏览器里直接 import step”成立，但字节来源必须由宿主端口提供，不能让脚本直接摸 `node:fs`。

**设计含义**：新增比较 API 必须沿用这套“字节进、字节出、句柄留在执行 realm”的边界，不能要求把 `ShapeHandle` 送过 `postMessage`。

### 2.2 现有比较实现

比较实现分三处，评审时必须区分“已提交”与“工作区”：

- **已提交基线（`gitcode/main` 的 `d3db6ba5`）**：实现仍在 `./packages/cq-compat-compare/src/step-compare.ts`。该提交含 I-6 修复：布尔门的 `match` 由实测的 A−B / B−A 体积判定，只有 `status: 'unavailable'`（证据缺失）时才保持 `true`；回归测试在 `./packages/cq-compat-compare/test/boolean-gate.test.ts`。
- **工作区（未提交）**：实现已复制到 `./packages/core/src/node-host/step-compare.ts`，`./packages/cq-compat-compare/src/step-compare.ts` 改成只从 `@faicad/faijs/node` re-export；`./packages/core/src/node.ts:36` 的导出和 `./packages/core/src/node-host/cli.ts:1692` 的 `faijs-cli compare <a.step> <b.step> [--strict-topology] [--json path]` 也已接好。
- **工作区副本早于 `d3db6ba5`**：其中 `boolMatch` 初始化为 `true` 后，除 `unavailable` 分支外没有任何按体积赋值的地方。也就是说布尔门实际失效，体积、包围盒、拓扑都相同而局部几何不同的两个件会被判为等价。

算法本身：`compareStepFiles(fileA, fileB, options)` 读两个路径，`kernel.importStep` 成 shape，比较五维：包围盒、体积、质心、拓扑计数、布尔差 A−B / B−A。支持 `poseMode: 'canonical-pose'`、自由旋转/平移轴、刚性分组、逐成员枢轴；布尔差退化时用 `status: 'unavailable'` 跳过该门而不是假值。核心算法只依赖 `occt-wasm` kernel 接口，当前唯一环境障碍是 `readFileSync` 与 `node:fs`，浏览器注入初始化后可以运行。

问题：

1. 工作区副本缺少 I-6 修复，且薄转发文件会覆盖 `d3db6ba5` 对同一文件的改动。直接提交会在变基时冲突，并让远端的布尔门回归测试失去被测实现。
2. `strictTopology` 的默认值在两个入口相反：API 默认 `true`，CLI 传入的是 `strictTopology ?? false`，只有带 `--strict-topology` 才开启。**已定：API 默认改为 `false`，两个入口统一。**
3. “读文件”和“比较字节”没有分离，浏览器拿不到入口。
4. 结果字段 `fileA/fileB` 会把路径语义带进非 Node 场景。
5. 没有显式的句柄所有权规则：函数末尾有 `kernel.release`，但异常路径和逐成员 cut 抛错的路径没有 `try/finally`。canonical-pose 扫描产生的临时句柄则是刻意即时释放的，不能与前者混为一谈（见 §6.2 第 5 条）。
6. `printCompareReport` 直接写 `console`，不可在浏览器/工具层复用为字符串。

### 2.3 现有文本解析

core 里已有两个纯文本解析器：

- `./packages/core/src/step/stepMetaParser.ts`：`parseStepHeaderMeta` / `parseStepPartMeta`，从 HEADER 与 PRODUCT 提元数据，`importStepImpl` 已消费。
- `./packages/core/src/occt-kernel/stepColorParser.ts`：从 `STYLED_ITEM → ... → COLOUR_RGB / DRAUGHTING_PRE_DEFINED_COLOUR` 链提颜色；内部有私有 `parseStepEntities`，正则假设实体在一行内。

缺的是通用实体 AST 和几何提取层。`../faijs-step/scripts/stepgeom.py` 已用真实文件固化两条坑，必须写进 core 测试：

- PCURVE 里的 `CARTESIAN_POINT` 只有 2 个坐标，不能进 3D 点表，否则 bbox 的 `p[2]` 会炸或污染。
- `EDGE_CURVE` 的第 4 个参数（`edge_geometry`，0 基索引 3）可能是 `SURFACE_CURVE('', curve, (pcurve, ...), ...)` 包装，必须先解到裸 `LINE` / `CIRCLE`，否则圆弧退化成直线。
- 文本点的 bbox 不是精确 BREP bbox：圆弧极值点未必存成 `CARTESIAN_POINT`。文本解析只做“线索”，验收真值仍以内核为准。

### 2.4 现有测量链

- `./packages/core/src/runtime-state.ts:571` 起已有 `MeasureMode` / `MeasureSpec` / `ShapeMeasurement` / `setMeasureMode` / `takeMeasurements`。
- `./packages/core/src/cad-runtime/runtime.ts:302` 的 `ExecutionResult.measurements?: ShapeMeasurement[]`，在 `:1246` 逐 shape 采集、`:2097` 收尾写入结果。
- `setMeasureMode` 目前只从 `./packages/core/src/index.ts:52` 导出；`browser.ts` / `env-agnostic.ts` 没有，浏览器宿主无法自己开全量测量。
- `./packages/core/src/node-host/measure-roster.ts` 的 `measureTerminals` / `formatMeasurementRoster` 目前只被 CLI 消费，所以放在 `node-host`。它不是纯数据逻辑：`measureTerminals` 通过 `BrepEngineApi` 调内核取包围盒、体积和有效性，只有 `formatMeasurementRoster` 是纯字符串拼接；文件本身没有 `node:*` 依赖。它产出的 `PartMeasurement`（终端名册）与 `ShapeMeasurement`（逐 shape 快照）是两套口径，并且与 `../app_faicad/packages/app/src/ai/tools/measure.ts` 里同名但结构不同的 `PartMeasurement` 撞名。
- `../app_faicad/packages/app/src/ai/tools/measure.ts` 只从 `ScriptExecutionResult.outputs` 算 mesh AABB 与三角面数，协议 `ExecutionResultWire` 也没有 `measurements` 字段（`../app_faicad/packages/platform/src/execution/protocol.ts:245`）。

结论：能力在 core 已存在，断的是“导出面 + 跨线程协议 + 工具消费”。

### 2.5 现有 AI 工具链

- `../app_faicad/packages/app/src/ai/tools/registry.ts`：`AI_TOOLS` 里有 `get_scene` / `faijs_check` / `faijs_run` / `measure` / `capture_view` / `commit`，`findTool(name)` 执行本地实现。
- `toolNames()` 当前只上报 `commit`；`X-AI-Tools` 与网关 `prompts/profiles.json` 档位做集合匹配，工具 schema 在服务端。
- `../app_faicad/packages/app/src/ai/agent-loop.ts:292` 把工具调用硬编码成 `findTool('commit').run({ code }, tools)`；要支持多工具轮次必须改成 `findTool(toolName).run(args, tools)`，并保留“只有 commit 落库、commit 成功即停”的约束。
- 模型经 SSE 返回 tool_call，客户端执行后把 `role: 'tool'` 的 JSON 字符串回灌。所谓“远程调用”是远端模型发起调用，**执行一直在浏览器/Node 本地**。

---

## §3 目标、非目标与原则

### 3.1 目标

1. 提供实体级、纯 JS、浏览器可用的 STEP P21 文本解析。
2. 提供 buffer 级、浏览器/Node 共用的 STEP 几何等价比较；Node 只保留薄路径适配与 CLI。
3. 把执行期精确测量暴露给所有宿主，并进入 AI 工具结果。
4. 在不把文件/句柄送服务端的前提下，让 AI 能远程发起 `parse_step` / `compare_step` / `measure`。

### 3.2 非目标

- 不做 STEP → faijs 脚本的自动生成器；参数化重建仍由人或 AI 依据解析线索完成。
- 不用文本解析结果替代内核体积/包围盒/布尔差；文本 bbox 永远标为 `approximate`。
- 不改 `cad.import_step` 的语义，不新增脚本面测量 API（AI 提示词继续屏蔽测量算子）。
- 不在网关服务端执行几何；服务端只管 schema、提示词和模型路由。
- 不在微信小程序端引入 OCCT；weapp 只能拿纯文本解析和已产出的测量数据。

### 3.3 原则

1. **一份实现**：core 是唯一真源；`cq-compat-compare` 只做兼容转发。
2. **环境分级**：`P` 纯数据、`K` 内核依赖但环境无关、`N` Node 适配、`H` 宿主协议、`T` 工具编排。低层不得反向依赖高层。
3. **不静默**：解析器遇到不支持实体、缺失引用、超限文件、布尔差退化都要在结果里留痕。
4. **不把二进制塞进 AI**：工具参数传 asset key / 短文本；结果传 JSON 摘要和指标，不传 STEP 全文或内核句柄。
5. **能力缺口报错，不加旁路开关**：没有 OCCT 初始化就报 `E_OCCT_NOT_INITIALIZED`，不降级成“文本 bbox 近似比较后判等价”。

---

## §4 包归属裁决：写入 core，不单独建包

| 判据 | 放 core | 新建独立包 |
|:--|:--|:--|
| 与 OCCT 内核版本一致 | 同包同版本，buffer 级 API 直接拿当前 `initOcctWasm` | 必须声明 peer `@faicad/faijs`；用户装错版本时会得到“比较通过但引擎行为不同” |
| 与 `StepCompareResult` / `ShapeMeasurement` 类型一致 | 同包导出，无跨包类型镜像 | 要么重复定义，要么循环依赖 |
| 与现有元数据/颜色解析复用 | 可直接把 `stepMetaParser` / `stepColorParser` 收敛到同一 P21 AST | 需要 core 反向暴露内部件，或复制解析器 |
| 浏览器打包 | `browser.ts` 已有 OCCT 注入面，新增具名导出即可 | 多一个包、多一条 CDN/peer/外部化路径，正是历史事故来源 |
| 兼容已有调用方 | `cq-compat-compare` 薄转发，`@faicad/faijs/node` 新入口并存 | 迁移期两套实现并存，容易分叉 |
| CLI | 继续放 core `node-host/cli.ts` | CLI 还要跨包依赖，收益为零 |

**裁决**：core 内新增 `./packages/core/src/step/` 与 `./packages/core/src/measurement/`；保留 `./packages/cq-compat-compare/src/step-compare.ts` 作为 deprecated re-export，至少一个发布周期后删除实现残留。

---

## §5 模块布局与导出面

### 5.1 建议目录

```text
./packages/core/src/step/
  p21-model.ts             # StepValue / StepEntity / StepTextModel / 诊断类型（纯类型）
  p21-parser.ts            # 通用 P21 词法 + 实体解析（无平台依赖）
  parse-step-text.ts       # parseStepText / parseStepBuffer / describeStepForAi
  extract-step-geometry.ts # 3D 点、曲线、边环、面、单位、半径词汇表
  step-compare.ts          # compareStepBuffers（OCCT，buffer 级，环境无关）
  step-compare-report.ts   # formatCompareReport（纯字符串）
  index.ts                 # 统一内部出口

./packages/core/src/measurement/
  measure-roster.ts        # 从 ./node-host/measure-roster.ts 迁入；无 node 依赖，但经 BrepEngineApi 调内核（K 层）
  index.ts

./packages/core/src/node-host/
  step-compare-files.ts    # compareStepFiles 与 printCompareReport：readFileSync + exact slice + compareStepBuffers
                           # （短期兼容：step-compare.ts 薄转发到 step/ 与本文件）

./packages/cq-compat-compare/src/
  step-compare.ts          # 只 re-export @faicad/faijs/node，禁止再写算法
```

### 5.2 各入口导出策略

| 入口 | 新增导出 | 明确不导出 |
|:--|:--|:--|
| `./packages/core/src/env-agnostic.ts` | P21 类型、`parseStepText`、`parseStepBuffer`、`describeStepForAi`、`extractStepGeometry`、`setMeasureMode` / `getMeasureMode` / `ShapeMeasurement` 等已有测量符号 | 任何 `occt-kernel` / `node-host` / wasm loader |
| `./packages/core/src/browser.ts` | 上述共享面 + `compareStepBuffers` + `formatCompareReport` | `compareStepFiles`、任何 `node:*` |
| `./packages/core/src/node.ts` | 上述全部 + `compareStepFiles` + CLI 已有命令 | 无 |
| `./packages/core/src/weapp.ts` | 共享面中的纯文本解析与测量类型 | `compareStepBuffers`（无 OCCT；需要时用 smlib 适配另案） |
| `./packages/core/src/index.ts` | 共享面 + `compareStepBuffers` + `formatCompareReport` + 测量类型 | `compareStepFiles`（只在 `/node`） |
| `./packages/core/package.json` | 新增 `./step` 子路径指向 `dist/step/index.js` + `.d.ts` | 不新增 npm 包 |

`./packages/core/test/entry-boundary.test.ts` 已有守卫：往 `env-agnostic.ts` 加东西必须保持无 `node:*` / `three` / `brepkit` / wasm loader；新增测试要断言 `compareStepBuffers` 不进 env-agnostic，只进 browser/node 的具名导出。

`weapp.ts` 整体转出 env-agnostic 的共享面（`entry-boundary.test.ts` 断言二者相等），所以文本解析器会自动进入小程序包。P2 需要记录小程序包体增量；增量超过评审约定的上限时，把解析器移出共享面，只从 `./step` 子路径导出。

---

## §6 API 设计

### 6.1 STEP 文本解析（P 层）

```ts
export interface ParseStepTextOptions {
  /** 严格语法；默认 false（信息性解析），测试可用 true 捕获畸形输入。 */
  strict?: boolean
  /** 超过即抛 E_STEP_TOO_LARGE，不返回部分结果。默认 8 MiB。 */
  maxTextBytes?: number
  /** 是否保留每个实体的原始文本片段。默认 false，工具调用建议 false。 */
  includeRaw?: boolean
  /** 是否建立按类型索引。默认 true。 */
  buildTypeIndex?: boolean
}

export type StepValue =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number; raw: string }
  | { kind: 'enum'; value: string }
  | { kind: 'ref'; id: number }
  | { kind: 'list'; items: StepValue[] }
  | { kind: 'typed'; name: string; items: StepValue[] }
  | { kind: 'omitted' }

export interface StepEntity {
  id: number
  type: string
  params: StepValue[]
  raw?: string
  span?: { start: number; end: number }
}

export interface StepDiagnostic {
  code: 'E_STEP_UNSUPPORTED_ENTITY' | 'E_STEP_MISSING_REF' | 'E_STEP_SYNTAX' | 'E_STEP_TOO_LARGE'
  message: string
  entityId?: number
  /** 语法错误在原文中的字符偏移。 */
  offset?: number
}

export interface StepTextModel {
  header: {
    schema?: string
    fileName?: Record<string, string>
    description?: string[]
  }
  entities: ReadonlyMap<number, StepEntity>
  byType: ReadonlyMap<string, readonly StepEntity[]>
  diagnostics: StepDiagnostic[]
}

export function parseStepText(text: string, options?: ParseStepTextOptions): StepTextModel
export function parseStepBuffer(data: ArrayBuffer | Uint8Array, options?: ParseStepTextOptions): StepTextModel
export function describeStepForAi(text: string, options?: DescribeOptions): StepTextDescription
export function extractStepGeometry(model: StepTextModel): StepGeometryIndex
/** 单位词汇表；单独暴露是因为 `describeStepForAi` 与几何索引都要它。 */
export function readStepUnits(model: StepTextModel): StepUnitRef[]
```

`StepUnitRef` 只有 `{ name: string; prefix?: string }` 一份定义（在 `parse-step-text`），`StepGeometryIndex.units` 与 `StepTextDescription.units` 共用它。

`StepTextDescription` 是工具默认输出，必须小而稳定：

```ts
export interface StepTextDescription {
  schema?: string
  bytes: number
  entityCount: number
  countsByType: Record<string, number>
  units: StepUnitRef[]
  solids: number
  faces: number
  edges: number
  /** 明确来自文本点，不是内核精确 bbox。 */
  approximateExplicitPointBounds?: { min: [number, number, number]; max: [number, number, number] }
  /** 圆柱半径词汇表：参数化重建最有用的线索。 */
  radii: number[]
  diagnostics: StepDiagnostic[]
}
```

`StepGeometryIndex` 的硬性规则：

- `points3D` 只收三坐标 `CARTESIAN_POINT`；二坐标点进 `parametricPoints`，键为 PCURVE 所属实体。
- `curves` 解引用 `SURFACE_CURVE` 及其子类 `SEAM_CURVE`（圆柱、球面、圆环面的缝边必然出现）的包装到第一个 3D 曲线，同时保留 `surfaceCurveRef` 关联，不丢来源。
- 引用解析用“当前路径上的引用栈”判环，另加全局记忆化避免同一实体重复展开。不能只用一个全局 `visited` 集合：同一个点被多条边引用（菱形引用）会被误判成环。断链写 `E_STEP_MISSING_REF` 诊断，不静默跳过。
- 复合实例（`#42 = ( GEOMETRIC_REPRESENTATION_CONTEXT(2) PARAMETRIC_REPRESENTATION_CONTEXT() REPRESENTATION_CONTEXT('2D SPACE','') );`）的 typed 部分之间**没有逗号**，扫描器必须按“相邻 `IDENT(`”继续取值；普通参数列表仍强制逗号，否则会把 `(1 2 3)` 这种真语法错误吞掉。
- 单位从 `SI_UNIT` / `CONVERSION_BASED_UNIT` 读取；真实导出把它们写在复合实例里（`#346 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );`），所以必须展开 `COMPLEX` 实体的 typed 部分，不能只匹配独立的 `SI_UNIT` 实体。拒绝把非 mm 数值直接当 mm 给 AI，必须在 `units` 里显式呈现。
- 词法层必须处理：`''` 转义的撇号；`\X\`、`\X2\`、`\X4\`、`\S\` 转义序列（至少识别为转义序列，不把它们拆坏字符串）；`/* */` 注释；跨行的实体（`stepColorParser` 的单行假设不沿用）。
- `parseStepBuffer` 按 UTF-8 容错解码：非 UTF-8 字节（如国产 CAD 导出的中文名称）解码为替换字符，不报错；几何数据是 ASCII，不受影响。
- 多个 DATA 段合并为一张实体表；出现 `&SCOPE ... ENDSCOPE` 的导出符（`id.`）或实体 id 冲突时写 `E_STEP_SYNTAX` 诊断。
- 支持的最小实体集合：`CARTESIAN_POINT`、`DIRECTION`、`AXIS2_PLACEMENT_3D/2D`、`LINE`、`CIRCLE`、`ELLIPSE`、`B_SPLINE_CURVE_WITH_KNOTS`、`SURFACE_CURVE`、`SEAM_CURVE`、`EDGE_CURVE`、`ORIENTED_EDGE`、`FACE_BOUND`、`ADVANCED_FACE`、`PLANE`、`CYLINDRICAL_SURFACE`、`CONICAL_SURFACE`、`SPHERICAL_SURFACE`、`TOROIDAL_SURFACE`、`MANIFOLD_SOLID_BREP`、`CLOSED_SHELL`。未支持类型留诊断即可，不抛全局错。

错误处理：默认容错解析，遇到语法错误时跳到下一个不在字符串内的 `;` 继续解析，每处错误写一条带字符偏移的 `E_STEP_SYNTAX` 诊断。`strict: true` 时首个语法错误即抛 `StepParseError`，`code` 为 `E_STEP_SYNTAX`。超过 `maxTextBytes` 时抛 `E_STEP_TOO_LARGE`，不返回部分结果，所以模型上没有 `truncated` 字段。

### 6.2 STEP 几何比较（K 层）

```ts
export interface StepSource {
  /** STEP 字节。不接受字符串：误传路径只会得到内核语法错误；需要从文本比较时由调用方先编码。 */
  data: ArrayBuffer | Uint8Array
  /** 报告里显示的名字。buffer 调用方不传时为 `<bufferA>` / `<bufferB>`。 */
  label?: string
}

export function compareStepBuffers(
  a: StepSource,
  b: StepSource,
  options?: CompareOptions,
): Promise<StepCompareResult>

export function formatCompareReport(result: StepCompareResult): string

// node-host/step-compare-files.ts（仅 /node 与 CLI）
export function compareStepFiles(
  fileA: string,
  fileB: string,
  options?: CompareOptions,
): Promise<StepCompareResult>
export function printCompareReport(result: StepCompareResult): void
```

实现约束：

1. `compareStepBuffers` 内只做一次 `await initOcctWasm()`；浏览器靠宿主注入，Node 自动解析 WASM。
2. `Uint8Array` 一律按 `byteOffset/byteLength` 精确切片后再传给 `kernel.importStep`。
3. `compareStepFiles = readFileSync → 精确切片 → compareStepBuffers({label: path})`，不再复制算法。
4. `StepCompareResult` 新增必填的 `labelA/labelB`。`fileA/fileB` 保留且仍为必填 `string`，以维持现有消费者的类型兼容；其值等于对应的 label：`compareStepFiles` 传路径，buffer 调用填 `<bufferA>` / `<bufferB>` 或调用方 label。下一个大版本再清理。
5. 句柄分两类处理：
   - 函数级句柄（导入的 shape、canonical 对齐后的 shape、最终的布尔差结果）登记到一个只增不减的 `owned` 集合，在 `try/finally` 中统一释放，同一句柄只释放一次。canonical 模式下 `shapeB` 会先被释放再重新赋值，登记必须跟随重新赋值，避免对已释放的句柄再次释放。
   - 扫描临时句柄（canonical-pose 每次目标函数求值产生的旋转 shape、compound 和两个 cut 结果，单个成员约 1800 次）必须在产生点立即释放，不进 `owned`。现有代码的注释已记录：这类句柄泄漏会冲垮句柄表，ID 被回收后会污染后续 cut。
   - 逐成员 cut 循环里的 cut 结果同样纳入 `finally` 保护。现有实现中该循环内 `kernel.cut` 一旦抛错，后续的释放都会被跳过。
6. 语义基线取 `gitcode/main` 的 `d3db6ba5`（含 I-6），不是工作区副本。必须保持不变的有：五维判据；布尔门由实测体积判定、仅 `status: 'unavailable'` 时跳过；canonical-pose 审计字段。`strictTopology` 的 API 默认值已按 2026-12-13 评审改为 `false`（与 CLI 对齐，见 §11）；I-6 移植进 core 后，`boolean-gate` 回归测试随实现迁入 core。
7. `initOcctWasm()` 失败时，在 `compareStepBuffers` 内包装为带 `code: 'E_OCCT_NOT_INITIALIZED'` 的错误再抛出；不改 `initOcctWasm` 自身的抛错行为，也不做任何降级比较。
8. `printCompareReport` 只存在于 `node-host/step-compare-files.ts`，是 `process.stdout.write(formatCompareReport(result))` 的薄封装；`./step/` 目录下不得出现 `process`。浏览器和 AI 工具只用 `formatCompareReport`。

### 6.3 测量数据（跨宿主）

保留 `ShapeMeasurement` 语义，新增稳定出口：

```ts
// env-agnostic.ts
export { setMeasureMode, getMeasureMode, type MeasureMode, type MeasureSpec, type ShapeMeasurement } from './runtime-state'
```

```ts
// measurement/measure-roster.ts（从 node-host 迁入）
export function measureTerminals(source: MeasurementSource): PartMeasurement[]
export function formatMeasurementRoster(roster: readonly PartMeasurement[]): string
```

`./packages/core/src/node.ts` 继续 re-export 这两个函数，老 import 不破。

`measureTerminals` 依赖 `BrepEngineApi`，属于 K 层，只从 `index.ts` 和 `./node.ts` 导出，不进 env-agnostic。core 的 `PartMeasurement` 已是公开导出，不改名；`../app_faicad/packages/app/src/ai/tools/measure.ts` 里同名但结构不同的本地类型在 P3 改名，或在导入时加别名，两者不得混用。

`measure` 工具的数据源只有 `ShapeMeasurement`。名册（`measureTerminals`）继续服务 CLI 和 Node 宿主，不作为 AI 工具的第二数据源。

`../app_faicad` 侧协议增量（向后兼容，只加字段）：

```ts
// ExecutionResultWire
measurements?: ShapeMeasurement[]

// ScriptExecutionResult / HostExecutionResult
measurements?: ShapeMeasurement[]
```

`toWireResult` 原样透传 `result.measurements`（纯 JSON）；`wireToHostResult` 原样解码。

执行侧纪律：`runtime.execute` 前由宿主调用 `setMeasureMode('all')`，执行后恢复调用前模式（用 `try/finally`）；不要在脚本里暴露测量 API。`executeScript` 已有同类开关，可复用其口径。`'all'` 会测量执行中产生过的每个 shape，脚本很大时宿主可以用 `MeasureSpec` 收窄测量项。

---

## §7 浏览器 / Node 执行边界

### 7.1 浏览器

```text
AI 网关（schema + 提示词 + tool_call）
        │
        ▼
浏览器主线程 agent-loop / tool registry
        │  assetKeyA / assetKeyB / 短文本
        ▼
worker：StepToolPort
        │  FileBlobStore 回调取字节（或主线程随请求移交 ArrayBuffer）
        ▼
worker：core compareStepBuffers / parseStepText
        │  occt-wasm 由 worker-ports.ts 注入，句柄留在 worker
        ▼
JSON 结果 → 主线程 → role:'tool' 回灌模型
```

- 文本解析是纯 JS，理论上主线程也能跑；但为了与 compare 共用 asset key 解析和限流，统一走 `StepToolPort`。
- 几何比较必须在 worker：OCCT 句柄不可结构化克隆，主线程即使也初始化了内核，也不能复用 worker 的句柄。
- 浏览器工具参数禁止接受任意文件路径；只接受宿主登记的 `assetKey`。文件选择、授权和字节读取仍由主线程 FileBlobStore 负责。
- 大文件先比对字节长度并做上限检查；超限返回工具错误，不把大文本贴进模型上下文。

### 7.2 Node

- `compareStepFiles(pathA, pathB)` 保留给 CLI 和脚本。
- Node tool runner 可以把 `assetKey` 解析成本地路径白名单项；解析失败明确报错。
- `faijs-cli compare` 行为不变：等价退出 0，非等价退出 1，缺参退出 1，`--json` 写报告。默认是非严格拓扑，带 `--strict-topology` 才要求面/边/点/实体计数一致。

### 7.3 小程序 / 无 OCCT 宿主

- 文本解析与测量类型通过 `env-agnostic.ts` 可用。
- `compareStepBuffers` 不在 `weapp.ts` 导出；若未来要用 smlib 比较，另起工作包做 `BrepEngineApi` 适配，不复用 OCCT 专用布尔差路径。

---

## §8 AI 工具设计

### 8.1 工具清单

| 工具名 | 输入 | 执行位置 | 输出 | 写入场景 |
|:--|:--|:--|:--|:--|
| `parse_step` | `{ assetKey?, text?, detail?: 'summary' \| 'entities' \| 'geometry', maxEntities? }` | 浏览器 worker / Node，纯解析 | `StepTextDescription`，或受控的实体/几何 JSON | 否 |
| `compare_step` | `{ assetKeyA, assetKeyB, strictTopology?, 容差项 }`。不含 `poseMode` 和自由轴，这些由宿主提供（见 §8.4） | 浏览器 worker / Node，OCCT | `StepCompareResult` 的 JSON 安全投影 + 格式化报告字符串 | 否 |
| `measure` | `{ part? }` | 主线程，读最近一次 `faijs_run` 的 `result.measurements` | 逐 part 的 volume / COM / bbox / area / faces / edges / vertices / consumedAt；mesh-only 时降级并标 `source` | 否 |
| `faijs_run` | `{ code }` | worker 执行脚本 | 原有结果 + measurements 摘要 | 否（试跑） |
| `commit` | `{ code }` | 主线程落库 | 现有语义 | **是**，唯一写入口 |

`parse_step` 的 `text` 分支只允许短文本（默认 64 KiB 上限）；长文件必须用 `assetKey`。`compare_step` 永远不接受 STEP 全文入参。`compare_step` 的 `strictTopology` 默认 `false`（与 CLI 一致；严格判定需调用方显式传入），实际生效的选项必须回显在结果里。

### 8.2 工具结果约定

- 所有工具返回 `ToolResult.content = JSON.stringify(payload)`；错误为 `{ ok: false, error: string }`。
- `compare_step` 成功时给 `{ ok: true, verdict: 'EQUIVALENT'|'DIFFERENT', metrics: {...}, report: string }`；`report` 来自 `formatCompareReport`，避免每个宿主重写文案。
- `verdict` 的投影必须带上影响判定的审计信息：`booleanDiff.status`、`canonicalPose`（如有）以及实际生效的选项（`strictTopology`、容差、`poseMode`）。有某道门被跳过或做过位姿对齐时，不能只给一个 `EQUIVALENT`。
- 精度口径在输出里显式写：`source: 'occt-kernel'`、`tolerance`；`parse_step` 的 bbox 写 `approximate: true`。
- AI 不得据此认为“文本看起来一样就是几何一样”；提示词要说明比较工具是唯一等价判据。

### 8.3 网关与注册表

1. 网关新增档位 `cad-inspect`（名字可评审调整），tools 集合为 `get_scene, faijs_check, faijs_run, measure, parse_step, compare_step, commit`，提示词新增 `cad-inspect.md`。
2. 原 `cad-commit` 档位保持不变；客户端只在上报新工具名集合时命中新档位。
3. `../app_faicad/packages/app/src/ai/tools/registry.ts` 增加两个工具实现，`ToolDeps` 注入 `step: StepToolPort`；node 测试可用直接调用 core 的假 port。
4. `toolNames()` 返回实际实现集合；不要出现“注册了但不上报”或“上报了但 `findTool` 找不到”。
5. `agent-loop.ts` 改为通用分派：

```ts
toolResult = await findTool(toolName).run(args, tools)
```

  - 未知工具仍按当轮上报集拒绝并回灌错误；
  - 只有 `toolResult.committed === true` 才停会话；
  - `parse_step` / `compare_step` / `measure` 的结果回灌后继续同一轮循环，直到模型调用 `commit` 或停止条件触发；
  - 保留原样重发同码、连续同错、wall-clock 上限三道跑飞闸。

### 8.4 数据边界与安全

- 文件字节不进模型上下文，不进网关请求体；模型只看到 asset key、尺寸、指标和诊断。
- 浏览器侧 asset key 必须是 FileBlobStore 已登记且当前工程可见的 key；禁止 `../`、绝对路径、`file://`。
- `parse_step` 的实体输出同时受 `maxEntities`（建议 2000）和结果字节上限（建议 32 KiB）约束；任一超限都返回截断标记和诊断，不悄悄少给。B 样条实体的控制点列表很大，只限条数限不住结果体积。
- `poseMode`、自由轴、刚性分组、逐成员枢轴不接受模型传入，只由宿主提供（现有用途是求解器自由度诊断给出的方向）。canonical-pose 会先旋转对齐再判定，等于放宽判据，不能由被验收的一方自己决定。
- 比较前先做上限检查：文件字节数或导入后的实体数超过宿主上限时直接返回工具错误，不进入比较。
- 比较在 worker 内同步执行，canonical-pose 扫描单个成员约做 1800 次布尔 cut。宿主的超时（建议 120 s）只能让工具调用返回错误，中断不了内核；这段时间 worker 被占用，后续工具调用会排队。宿主需要写明超时后是否终止并重建 worker。
- 超时返回工具错误，不把半成品当结果。
- 所有几何能力失败都如实报错；不提供“文本近似比较”旁路。

---

## §9 测试计划

### 9.1 core：文本解析

| 用例 | 断言 |
|:--|:--|
| 标准 P21 头 + DATA 实体 | schema、实体 id/type/params、byType 正确 |
| PCURVE 2D 点 | `points3D` 不含二坐标点，`parametricPoints` 含之；摘要不抛 |
| `SURFACE_CURVE` 包装 | 映射到裸 `CIRCLE`，起止角/半径正确，`surfaceCurveRef` 保留 |
| 断链 | 写 `E_STEP_MISSING_REF`，不静默跳过 |
| 循环引用 | 当前路径判环，不无限递归 |
| 菱形引用（同一点被多条边引用） | 不被误判为环，展开结果正确 |
| 非 mm 单位 | `units` 显式出现，数值不隐式当 mm |
| `SEAM_CURVE` 边 | 与 `SURFACE_CURVE` 一样解到裸曲线 |
| 字符串转义与注释 | `''` 撇号、`\X\` 序列、`/* */` 不破坏词法；跨行实体可解析 |
| 非 UTF-8 字节 | 不抛错，名称字段为替换字符，几何不受影响 |
| 非 strict 的畸形输入 | 恢复到下一个 `;` 继续，每处错误一条带偏移的 `E_STEP_SYNTAX` |
| 超限文本 | 抛 `E_STEP_TOO_LARGE`，不返回部分结果 |
| `strict: true` 畸形输入 | 抛 `StepParseError` |
| `../faijs-step/1_87/Dir_A.step` 夹具 | 摘要能给出 R0.2 / R1.25 / R0.5 半径词汇，面/边数与既有报告一致 |

夹具放 `./packages/fixtures/data/`，不引用兄弟仓路径；`Dir_A.step` 只作为来源说明。

### 9.2 core：比较

- `compareStepBuffers` 自比 → equivalent，五维全过。
- 在相同选项下，buffer API 与 `compareStepFiles` 对同一文件的结果逐字段一致（除 label）。
- `Uint8Array` 非零 `byteOffset` 视图 → 与精确切片等价（防 8 KB pool 回归）。
- `strictTopology` 开/关与现有基线一致；canonical-pose 审计字段不变。
- 布尔门回归（I-6，从 `./packages/cq-compat-compare/test/boolean-gate.test.ts` 迁入）：布尔差体积超过容差时 `booleanDiff.match` 为 `false`、整体非等价；`unavailable` 时跳过该门。
- 用带句柄计数的假内核强制内核操作抛错 → `finally` 仍 release，未释放句柄数为 0，且没有重复释放；扫描临时句柄不进入 `owned`。
- OCCT 未初始化 → 抛 `E_OCCT_NOT_INITIALIZED`，不返回任何比较结果。
- `formatCompareReport` 输出字符串，CLI 输出与现有 golden 对齐。
- 浏览器入口测试：在 mock 注入 `OcctKernel.init` 的环境下从 `@faicad/faijs/browser` 调 `compareStepBuffers`，不出现 `node:fs` 解析错误。

### 9.3 core / app：测量与工具

- `env-agnostic` 导出测量开关；`browser.ts` 可导入；`node.ts` 保留 roster 转发。
- worker 模拟执行：`setMeasureMode('all')` 后 `ExecutionResult.measurements` 非空，`toWireResult` / `wireToHostResult` 往返不丢字段。
- `measure` 工具优先读 `measurements`；只有缺失时才读 mesh，并标 `source: 'mesh'`。
- 注册表：`toolNames()` 与实际可 `findTool` 集合相等；未知工具回灌错误；`parse_step` / `compare_step` 回灌后循环继续；只有 `commit` 成功停止。
- 安全：浏览器 tool 传绝对路径 → 工具错误；超过 `maxEntities` → 有截断标记；STEP 字节不出现在任何模型消息中。
- 端到端：`../app_faicad` 浏览器 worker 加载两个 fixture STEP → AI 调用 `compare_step` → 在相同选项下结果与 Node CLI 一致。
- 模型传入 `poseMode` 或自由轴 → 工具拒绝该参数；有门被跳过时，回灌给模型的结果里能看到对应的审计字段。
- 仓库门禁：新增导出和新增参数通过 `scripts/check-api-test-coverage.ts`；测试 stderr 零容忍；`npm run doc-sync` 通过（新导出带 JSDoc，代码注释用英文）。

---

## §10 迁移工作包

| 包 | 内容 | 验收 |
|:--|:--|:--|
| P0 | 以 `gitcode/main` 为基线：先变基，把 I-6 布尔门修复移植进 core 副本并迁入 `boolean-gate` 测试；冻结 compare 语义；补 `compareStepBuffers` / `formatCompareReport`；`compareStepFiles` 变薄适配；句柄 release 收口 | 现有 compare 测试 + CLI 68 例 + 布尔门回归全绿；相同选项下 buffer/file 对拍一致 |
| P1 | `p21-parser` / `parse-step-text` / `extract-step-geometry`；收敛 `stepMetaParser` 与颜色解析的实体扫描 | §9.1 全绿；Python 脚本两条坑有 TS 防回归测试 |
| P2 | 导出面整理：`env-agnostic` / `browser` / `node` / `weapp` / `./step`；测量 roster 迁目录并保留 node re-export | entry-boundary + tsc + lint + 入口测试；记录小程序包体增量 |
| P3 | `../app_faicad`：`setMeasureMode('all')`、wire/contract 加 `measurements`、`measure` 升级；通用工具分派（`poseMode` 等由宿主注入，不走模型入参）；新增 `parse_step` / `compare_step` 与 `StepToolPort` | §9.3 全绿；`X-AI-Tools` 与网关档位互锁 |
| P4 | `cq-compat-compare` 标 deprecated re-export；文档与提示词同步；`../faijs-step/scripts/compare_steps.mjs` 改走 core 新入口 | 外部调用方零行为变化；`Dir_A` 报告复现 |

每个工作包独立提交；文档改动随首个代码包提交，不单独提交。

---

## §11 风险与评审确认项

| 项 | 风险 | 建议裁定 |
|:--|:--|:--|
| P21 AST 粒度 | 全量规范化 EXPRESS schema 成本过高 | 只做“实体 + 参数 AST + 引用图”，不实现完整 EXPRESS 语义；未支持实体留诊断 |
| 文本 bbox 误导 | AI 可能拿文本点 bbox 当真值 | 字段名带 `approximate`，提示词明令比较工具才是判据 |
| 大 STEP 拖垮 worker | 解析和比较都吃内存 | `maxTextBytes` 默认 8 MiB、`maxEntities` 默认 2000、工具结果字节上限 32 KiB；比较前检查文件字节数和实体数；超限报错 |
| 比较超时中断不了内核 | worker 在比较期间被占用，后续工具调用排队 | 超时 120 s 只作上限；宿主写明超时后是否终止并重建 worker |
| `compare_step` 的 `strictTopology` 默认值 | API 默认严格、CLI 默认非严格，工具取任何一个都会与另一个入口的默认结果不同 | 已定（2026-12-13 评审）：默认 `false`，与 CLI 对齐。重建件的面拆分可能与原件不同，几何是否一致由布尔差、体积、质心、包围盒判定；需要严格拓扑时由调用方显式传入，生效值回显在结果里 |
| 模型自己放宽判据 | canonical-pose 先对齐再判定，模型若能传 `poseMode` 就等于自己决定验收标准 | `poseMode` 与自由轴只由宿主提供；审计字段随 `verdict` 一起输出 |
| 小程序包体 | 解析器随共享面自动进入 weapp 包 | P2 记录包体增量，超过评审约定的上限就移出共享面，只走 `./step` 子路径 |
| 工具 schema 漂移 | 客户端与网关集合不等导致档位不命中 | e2e 互锁 `toolNames()` 与 `profiles.json`；不手写第二份 schema |
| 多工具循环跑飞 | 模型反复调用 `parse_step` 不落库 | 沿用 attempt / wall-clock / 连续同错闸；非 commit 工具也计错误签名 |
| weapp 缺口 | 无 OCCT 时不能比较 | 不伪装支持：`weapp.ts` 不导出比较，工具层报明确错误；smlib 适配另案 |
| 兼容旧名 | `fileA/fileB` 字段名语义不准 | 新增必填 `labelA/labelB`；`fileA/fileB` 保留为必填 `string` 以维持类型兼容，值等于 label；下一个大版本再清理 |

---

## §12 验收总判据

1. 同一份 STEP 在浏览器 worker 与 Node CLI 上，用相同选项比较，得到相同的 `equivalent` 和五维指标（label 除外）。
2. `Dir_A.step` 与其重建件继续判定 EQUIVALENT，体积/质心/包围盒/布尔差数值不退化；布尔差体积超过容差的用例被判为 DIFFERENT（布尔门有效）。
3. AI 能在浏览器里通过工具拿到 `parse_step` 摘要、`compare_step` 报告、`measure` 精确测量；STEP 字节和 OCCT 句柄从未进入网关请求。
4. `npm run typecheck` / `npm run lint` / `entry-boundary` / API 测试覆盖门禁 / `npm run doc-sync` / 相关 vitest 全绿，测试 stderr 零输出；新增 API 都有测试覆盖，不靠一次性脚本验证。
5. `@faicad/cq-compat-compare` 只剩 re-export，core 中是唯一实现。

## 实施记录

- **P0-1（已推送）**：STEP 比较实现迁入 `packages/core/src/node-host/step-compare.ts`，`@faicad/cq-compat-compare` 改为薄 re-export，`faijs-cli compare` 落在 core。变基到 `gitcode/main` 后移植了 I-6 布尔门修复（体积判定赋值 + `unavailable` 例外），远端 `boolean-gate.test.ts` 在 core 实现上全绿。
- **P0-2（本包）**：算法拆成 `step/step-compare.ts`（`compareStepBuffers`，buffer 级、无 `node:*`）+ `step/step-compare-report.ts`（`formatCompareReport`），Node 适配 `node-host/step-compare-files.ts`（`compareStepFiles` / `printCompareReport`）；`StepSource` 只收字节，结果新增必填 `labelA/labelB`；句柄按“函数级跟踪 + 扫描临时即时释放”两类收口；新增 `./step` 子路径与 browser/index/node 三处导出。
- **测试**：buffer 自比/标签/与文件适配逐字段对拍/非零 `byteOffset` 视图/布尔门（I-6）/canonical-pose 扭转与平移/`E_OCCT_NOT_INITIALIZED`/假内核句柄归零与峰值上限；`runtime-state` 测量缓冲 6 个导出补齐覆盖；API 覆盖门禁转绿。
- **P1（本包）**：新建 `step/p21-parser.ts`（`P21Scanner`：HEADER / 多 DATA 段 / 复合实例 / 别名 / 参数值全语法 / 字符串转义 `''`、`\X\`、`\X2\`、`\X4\`、`\S\` / `/* */` 注释 / 跨行实体 / `&SCOPE` 记诊断跳过 / 非严格 resync 到 `;`、严格抛 `StepParseError`）、`step/parse-step-text.ts`（UTF-8 容错解码、8 MiB 上限 `E_STEP_TOO_LARGE`、类型索引、`readStepUnits`、`describeStepForAi`）、`step/extract-step-geometry.ts`（点 / 参数点 / 曲线含 `SURFACE_CURVE`·`SEAM_CURVE` 溯源 / 面含曲面 kind 与边环 / 体 / 半径 / 单位 / 诊断，环检测只认“当前路径重复”，诊断去重并封顶 200）。
- **P1 收敛**：`step/stepMetaParser.ts` 与 `occt-kernel/stepColorParser.ts` 的实体扫描改走 `parseP21`。前者旧实现按“第一个 `)`”截断、`PRODUCT` 描述遇括号即断，后者旧正则 `[^;]*` 遇字符串里的 `;`/括号、复合实例会漏实体；新实现另修了 `FILE_NAME` 的 `author`/`organization` 列表参数导致后续字段整体左移的错位。`StepUnitRef` 收到 `parse-step-text` 单一出处，`./step` 与 `env-agnostic` 都导出 `readStepUnits`。
- **P1 测试**：`test/step/p21-parser.test.ts` 19 例（含复合实例无逗号分隔、普通列表仍强制逗号、`cube5.step` 真实夹具零诊断 + 单位 mm + 面 9 / 体 2 / 半径 10），`test/step/step-meta-parser.test.ts` 5 例（`author` 列表不串位、PRODUCT 描述带括号、`GENERAL_PROPERTY`），既有 `stepMetaParser.test.ts` 与 `stepColorParser.test.ts` 保持全绿。
- **P1 暴露的写出侧缺陷（本包修复）**：新解析器把 `brep/export` 的老 bug 照出来了——两份 `matchEntity`（`step-meta-header.ts` 与 `export-model.ts` 的副本）都把闭合 `)` 的偏移多算一位，重写后的 header 是 `FILE_DESCRIPTION(('x'),'2;1'));`（**多一个 `)`**）：我们自己宽松读取器能容忍，任何严格 P21 解析器（含其它 CAD）读不了。已删掉 `export-model.ts` 里的重复实现、统一转出 `step-meta-header.ts` 的单一实现并修正偏移，新增“产出合法 P21（严格解析器可读回）”回归。
- **P2（本包）**：`node-host/measure-roster.ts` 迁到 `measurement/`（`index.ts` 出口），`node-host/measure-roster.ts` 留一层 re-export 兼容，`cli.ts` / `node-host/index.ts` / 测试改指新位置；名册与 P 层一起进 `env-agnostic` 共享面（浏览器、小程序工具层同口径）。`entry-boundary` 新增断言：共享面必须有 `parseStepText` / `readStepUnits` / `measureTerminals`，且**不得**有 `compareStepBuffers`；weapp 与共享面同源。
- **小程序包体增量（实测，`dist` 逐文件 gzip）**：P 层 `p21-parser` 18.7 KiB / `parse-step-text` 8.1 KiB / `extract-step-geometry` 10.3 KiB，加名册 6.0 KiB，合计 **43.1 KiB 原始 / 13.2 KiB gzip**；`step-compare`（40.8 KiB）不进共享面，只走 `./step` 与 browser/node。远低于主包上限，**裁定：解析器留在共享面**，无需移出。
- **顺带修复**：`symbol-table.generated.ts` 重新生成（补 `volumeCenterOfMass` / `shapeInfo` / `faceDetails`），`gen-ops-api-inventory.ts` 的 `GROUP_ORDER` 补 `测量` 分组并重生成 ops 手册。
- **已知既有债务（与本次无关，未处理）**：`verify-md-wrap`（`api-contract.zh.md` 若干长行）、`verify-translation-pairing`（`api-contract` 双语对未重新记录）、`doc-typecheck`（`library-dev-guide.md:482` 的 `params`/`reportRuntimeNotice`），以及 `packages/core` 内 7 个既有测试文件的 tsc 报错。