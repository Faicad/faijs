# faijs 架构调整方案（AI 建模脚本语言 · OCCT/smlib 双引擎）

> 状态：方案，未改代码。本文只定架构与实施边界；条目按磁盘当前代码核实（2026-12-18，main）。
>
> 相邻文档：[`docs/language-design.zh.md`](../language-design.zh.md)、[`docs/api-contract.zh.md`](../api-contract.zh.md)、[`docs/ops-api-inventory.zh.md`](../ops-api-inventory.zh.md)。

---

## 0. 用户要求（原话）

> 分析faijs的总体设计和架构。最初，faijs是为../3d_editor项目配套的；现在faijs的定位是辅助ai进行cad建模，给ai一个可以使用的脚本语言。然后，最初faijs支持两个brep引擎OCCT和brepkit，现在faijs支持的是OCCT和smlib。brepkit将退出支持。比如最初的faijs的op的api分层，其实基础层是OCCT和brepkit的公共子集，这明显是不合理的。
> 此外，我还有一个需求，能否在一个faijs脚本执行前，就知道能否在smlib上正常执行？
>
> 请全面扫描和分析目前faijs的架构，然后给我一份架构调整的方案。

### 0.1 用户追加修正（2026-12-18）

> 能不能不要什么能力组，就是对应到具体的api或者op之类的。不要引入间接层次。
>
> 然后，我需要能够调用occt-wasm可用的所有api，目前是如何实现的？
>
> 然后：面向 AI 的定位需要收口公开面。这个说法要调整。最关键的是，不要强调这些api。现在把它写到readme里重点强调，这肯定是错误的。类似deprecated的做法。
>
> 脚本 .fai.js 不能直接访问内核对象，只能调已注册的 op，没有任意 occt API 的脚本入口。这个我希望调整。脚本需要能够访问任意的occt的api。就3类api，occt和smlib都支持的，occt支持的，smlib支持的。然后三个独立的命名空间之类的，不是很方便吗？不需要每个op都申明。只需要处理共同的。其它非共同的部分，应该通过某种批量方法在其独立命名空间可以调用。不要限制faijs脚本层面的能力。
>
> occt和smlib命名空间不应该有公共的方法，必须是自己特殊的api。而且，我希望是静态预处理，不是运行时查找。

本方案按以上修正执行：**不引入能力组/能力 id**；**三个命名空间按 API 支持度严格划分**——`cad` 只放两引擎共同支持的方法，`occt` 只放仅 OCCT 支持的 API，`smlib` 只放仅 smlib 支持的 API，三者互不重叠；**引擎独占 API 通过构建期静态预处理生成具体方法与符号表**（脚本直接 `occt.<api>(...)` / `smlib.<api>(...)`，解析/检查/执行全程不做运行时字符串查找）；**不限制脚本可调用的内核能力**；**README 不强调具体 API**，历史/编辑器专属 API 按 deprecated 弱化。

---

## 1. 结论摘要

1. **现状骨架是 brepkit 时代的遗产。** `BrepEngineApi`（139 个成员）按「当时 OCCT 与 brepkit 的公共子集」定义；smlib 未实现的方法仍以运行时抛错的桩填满接口（139 个成员中 103 个完整实现，26 个含 `unsupported` 桩，10 个在适配器文件中未找到实现）。op 的 `engines` 是可选白名单，未声明就默认「中立=所有引擎」，导致 67 个未声明的 defineOp 中多个实际会踩 smlib 桩。
2. **目标模型：三个互斥的命名空间，按 API 支持度严格划分，静态生成。**
   - `cad`：**两引擎都支持**的 API/op。不写逐 op 的 `engines` 声明——进入 `cad` 的前提就是 OCCT 与 smlib 都真实实现；共同性由构建/对拍测试保证。
   - `occt`：**仅 OCCT 支持的 API**，不含任何两引擎公共方法。构建期从 `occt-wasm` 类型声明静态生成具体方法（如 `occt.thickenWithHistory(...)`）并写入符号表/`.d.ts`/文档；脚本按普通函数直接调用，解析与预检是静态符号解析，**不存在运行时字符串查找**。
   - `smlib`：**仅 smlib 支持的 API**，同样静态生成具体方法（如 `smlib.<原生方法名>(...)`），不含公共方法。
   - 基础接口 `BrepEngineApi` 只保留两引擎共同实现的具体方法、无桩；引擎独占 API 不进基础接口，也不设能力组/能力 id。
3. **occt-wasm 全 API：现在 TS 平台层已可直接调用全部原生方法，脚本层没有入口；调整后全部进入脚本层的静态 `occt` 命名空间。**
   - 现状：`getOcctKernel()` 返回原始 `occt-wasm` 的 `OcctKernel` 实例，其 239 个唯一方法（242 个签名）在 TS 平台 op 中都能直接调用；`BrepEngineApi` 只包装 139 个；脚本 `.fai.js` 无法直接访问。
   - 调整：构建期枚举 `occt-wasm` 全部公开 API，凡不属于「两引擎共同支持」的，逐个生成 `occt` 命名空间的静态方法（参数/返回值按类型声明生成转换代码，faijs `Shape` ↔ 原生句柄）；smlib 同理枚举 `@faicad/smlib-wasm` 的 `SmlibKernel` 全部方法，排除共同部分后生成 `smlib` 命名空间。共同 API 只出现在 `cad`。
4. **执行前判断能否在 smlib 上跑：能力级预检可行，不保证几何运算必定成功。** 预检是纯静态的：`cad.*` 默认两引擎可用（仅少数已知部分支持项检查条件）；`occt.*` 的静态符号在 smlib 目标下必为 `unsupported`；`smlib.*` 静态符号可用（不存在的符号由引用检查直接报错）；动态成员访问记 `unknown`。逐语句给出 `ok / unsupported / conditional / unknown`。
5. **README 与对外表述修正。** 不把「面向 AI 收口公开面」当成架构目标；关键是**不要在 README 中重点介绍/列举 API**。API 细节归生成式 API 文档与契约文档；3d_editor 遗留的 `extra` op 与历史重复入口按 deprecated 处理：功能保留可用，但 README 不宣传，只在 API 文档中标注弃用与替代项。

---

## 2. 现状扫描（已核实的事实）

### 2.1 分层与定位现状

- 主分层（`packages/core/src/index.ts`）：共享面（`env-agnostic` / `lang/*`）→ BREP 与拓扑（`brep`、`topology`）→ 编排执行（`cad-runtime`：`runtime.ts`、`direct-executor.ts`、`interp/*`）→ API 面（`api/*`，含 `generated/*`）→ 宿主（`node-host`、`browser-host`）。
- 执行模型是「源码直通 JS VM / 小程序解释器」的无 IR 执行；`runtime.check()` 只做语法、安全、参数 schema、引用、量纲、草图检查，不涉及引擎能力。
- README（`README.zh.md` / `README.md`）当前在第 12–16 行以「几何之外的建模能力」为标题重点介绍装配约束、运动关节、外观材质等具体 API，在第 30–36 行用整张表介绍 `@faicad/faijs/extra` 编辑器扩展 op。这与「faijs 是给 AI 建模用的脚本语言」的定位不符：README 应讲语言、执行模型与分层，不应把具体 API 清单和遗留扩展当作主要卖点。
- `extra/ops` 中 `fai_drill`、`fai_drill_tapper`、`fai_extrude`、`fai_split` 等为 3d_editor 录制期 op；`api-namespace.ts` 把它们与建模 op 平铺在 `cad` 上；同一语义存在多条入口（`extrude`/`fai_extrude`、`split`/`fai_split` 等）。

### 2.2 BREP 引擎契约现状

- `brep/engine/primitives.ts` 的 `BrepEngineApi` 有 **139** 个成员。按 `smlibKernel.ts` 实际实现统计：103 个有完整实现；26 个方法体内含 `unsupported(...)` 桩或条件桩；10 个成员在适配器文件中没有对应实现。
- 26 个桩成员典型有：`makeEllipsoid`、`makeVertex`、`loftShell`、`sew`、`sewAndSolidify`、`hullFromPoints`、`thicken`、`chamferDistAngle`、`filletVariable`、`curveSplit`、`makeNonPlanarFace`、`defeature`、`draft`、`removeHolesFromFace`、`reverseShape`、`projectEdges`、`unifySameDomain`、`removeDegenerateEdges`，以及条件桩 `getSubShapes`、`shapeType`、`shapeOrientation`、`vertexPosition`、`getBoundingBox`、`getNurbsCurveData`、`projectPointOnFace`、`fromBREP`。
- 能力事实散落四处：适配器方法体的 `unsupported(...)`；`brep/engine/native-history.ts` 的手写常量表；op 文件注释与 `engines`；三份生成物（`engine-method-map.json` 165 条只有 `occt`/`brepkit` 两列无 smlib、`capability-map.json` 34 个 op 无引擎维度、`brepkit-wasm-surface.json` 为 brepkit 专属）。
- `dual-engine/` 层（`registry.ts`、`occt-adapter.ts`、`smlib-adapter.ts`）没有任何 API op 调用方（仅模块自身引出）；其中仍有方法写死为 `unsupported`。
- 业务代码中 10 个源文件按引擎 id 做 if 分支（`api/boolean.ts`、`api/chamfer.ts`、`api/extrude.ts`、`api/sweep.ts`、`brep/brep-ops.ts`、`extra/ops/load.ts` 等）。
- 平台注释：`@platform occt` 42 处，`@platform neutral` 3 处；无 `@platform smlib`。`scripts/check-platform-imports.mjs` 的正则只认 `occt-kernel/`、`brepkit-kernel/` 与 `@platform (occt|brepkit)`，**不认识 `smlib-kernel/` 与 `@platform smlib`**。`scripts/check-lib-layering.mjs` 内联的 `BREP_ENGINE_IDS = ['occt','brepkit','brep_mock']` **漏了 `smlib`**。
- `packages/core/package.json` 仍保留 `@faicad/brepkit2-wasm`、`brepkit-wasm` 开发依赖、brepkit 导出子路径与 `gen:brepkit-surface` 脚本。

### 2.3 op 声明与实际支持脱节

对当前 `cad` 命名空间实测（导入 `api-namespace.ts` 取元数据）：

| 指标 | 数量 |
|---|---:|
| 命名空间可调用成员 | 198 |
| `defineOp` 包装的 op | 112 |
| 声明了 `engines` 的 op | 45 |
| 其中仅 `occt` | 38 |
| 声明 `occt + smlib` | 5 |
| 声明三者（含 `brepkit`） | 1（`sweep`） |
| 声明 `occt + brepkit` | 1（`fromMesh`） |
| **未声明 `engines` 的 defineOp（按「中立=全引擎」放行）** | **67** |

- 明确列出 smlib 的 op 只有 6 个：`sweep`、`edge`、`circleArc`、`ellipseEdge`、`ellipseArc`、`tangentArc`。
- 67 个中立 op 中，至少以下直接或经共享实现踩到 smlib 桩：`ellipsoid` → `makeEllipsoid`；`defeature`、`unifySameDomain`、`sew`、`sewAndSolidify`、`removeHolesFromFace`、`filletVariable`、`draft` → 对应 L1 桩；`loft` 壳体路径 → `loftShell`；`chamfer` 的 `twoDistances` 路径 → `chamferDistAngle`，且 smlib 的 `chamfer` 不逐边（仅放行「请求边集=实体全部边」，否则报 `E_CHAMFER_NO_PER_EDGE`）。
- 条件能力不在声明中：smlib 的 `getBoundingBox` 对合成 wire/vertex 抛错、`getSubShapes(solid)` 对非 solid 抛错、`shapeType` 对 `Shell` 等类型抛错。
- 生成物与手写定义重复且矛盾：`api/generated/operations.ts` 的 `extrude` 声明 `engines:["occt","smlib"]`，而 `api-namespace.ts` 实际导入手写 `api/extrude.ts`（无 `engines`，即中立）；`revolve` 同。`script-face-manifest.ts` 只列 45 条新增 op（其中 16 条带 `engines`，`ellipsoid` 未标），不覆盖整个 `cad` 面。
- 库级声明链 `fn.engines ?? lib.platform ?? 中立`（`cad-runtime/lib-decl.ts`）同样以未声明为「所有引擎」；`runtime.libsUnder(engineId)` 只读这些声明，在 smlib 上把大量会抛错的 op 报为 `callable`。

### 2.4 occt-wasm / smlib-wasm 全 API 当前如何实现

- **初始化与持有（OCCT）**：`occt-kernel/occtKernel.ts` 的 `initOcctWasm()` 初始化 `occt-wasm` 的 `OcctKernel` 单例（挂 `globalThis`，跨模块实例共享）；浏览器宿主可用 `setOcctWasmInitFn()` 注入初始化函数。
- **原生全量入口（OCCT）**：`getOcctKernel()`（同 `getKernel()`）直接返回原始 `OcctKernel` 对象，类型就是 `occt-wasm` 的 `OcctKernel`。按当前安装的 `occt-wasm/dist/index.d.ts` 统计，类上共 **242 个方法签名 / 239 个唯一方法名**，全部可直接调用。
- **统一面（L1）入口**：`occt-kernel/occt-primitives.ts` 的 `createOcctPrimitives()` 用显式对象字面量把其中 139 个方法映射为 `BrepEngineApi`（直接透传或适配方言），供所谓「中立」op 经 `getBrepApi()` 调用。
- **平台 op 的实际用法**：L1 之外的 occt API 由 `@platform occt` 模块直接写 `getOcctKernel().<方法>()`，op 声明 `engines: ['occt']`。实例：`api/brep-operations/sweepFns.ts`（`sweepFull`、`simplePipe`、`sweepPipeShell`、`makeHelixWire`）、`healingFns.ts`（`healFace`、`healWire`、`buildCurves3d`、`fixWireOnFace`、`fixShape` 等）、`api/curve-sketch/index.ts`（`approximatePoints`、`curveDegreeElevate`、`curveKnotInsert` 等）、`api/brep-operations/topologyFns.ts`（`offsetWithHistory`）。句柄直接以 `ShapeHandle` 与 `BrepHandle` 同号传递。
- **smlib**：`@faicad/smlib-wasm` 导出 `SmlibKernel`（`dist/index.d.ts` 中约 75 个公开方法：`makeBox`、`fuse`、`cut`、`common`、`filletEdges`、`chamferEdges`、`shell`、`cutPlane`、`loft`、`linearSweep` 等）及 `smwImports`/`SmlibError` 等；`smlib-kernel/smlibKernel.ts` 把它适配成 `BrepEngineApi` 的 139 个成员（其中 26 个桩）。
- **脚本面现状**：`.fai.js` 不能访问内核对象，只能调用注册进 `cad` 的 op；**没有「任意 occt / smlib API」的脚本入口**。
- **缺口**：
  - `engine-method-map.json` 只映射 165 个方法（occt 138 条），与实际 239 个唯一方法不一致，也没有说明其余方法在哪调用；
  - 按源码文本扫描，约 42 个 occt 方法名从未在 faijs 源码中出现（如 `chamferAsymmetric`、`offsetFaces`、`filletConcave`、`threadGroove`、`fillSurface`、`*Batch` 系列、`castRays`、`surfaceCurvature`、`nurbsSurface`、多个 `*WithHistory`、`buildExtrusionLaw`/`trimLaw`/`sweepWithLaw` 等）；
  - 部分共享文件（`brep/brep-ops.ts`、`brep/face-evolution.ts`）在「中立」模块里直接调用 `getOcctKernel()`，靠 `hasNativeHistory()` 等运行期常量分支兜底；
  - `occt-wasm` 另外导出的 `XCAFDocument`、`renderShapeSVG/PNG` 等 helper 也未与内核类方法一起清点。

### 2.5 静态预检的现有基础

- `runtime.check(code)` 已存在，返回逐检查项结果；`metadata-extractor.ts` 已产出语句摘要、调用点、命名空间绑定与 `hasComputedArgs` 等信息。
- 语言约束对静态分析有利：顶层扁平语句、`if/else` 是唯一分支、无循环/异常/动态 `import`/`eval`；高阶数组方法（`map/filter/flatMap`）回调体可静态遍历。
- 缺的三样：① 命名空间 → 引擎的归属（按新模型天然成立）；② 由两个 wasm 包类型声明静态生成的成员符号表（用于引用检查、预检与代码生成）；③ 轻量值事实传播（字面量参数、形状种类来源），用于判断 `cad` 里少数部分支持 op 的限制条件。

### 2.6 可复用的部分

- `defineOp` 元数据已带 `schema / argNames / paramDims / outputs / naming`；`dsl-schema.ts` 已有参数执行前校验；`cad-runtime/build-registry.ts` 已建调用表与文档块。
- 现有生成脚本（`gen-capability-map.ts` 等）证明「从源码静态提取内核方法依赖」可行；`gen-l3-surface.ts` 已有按 `arg-spec` 生成 op 包装的管线，可直接用于生成引擎命名空间静态绑定。
- 跨引擎对拍测试已存在（`packages/tests/faijs/engine-compare/*`、`smlib-kernel/*`、`sweep-engines.test.ts` 等），可作为共同 op 迁移回归基线。

---

## 3. 问题诊断

1. **基础层 = 共同子集，让最弱引擎决定全部 op 的上限；为凑满接口又引入运行时桩。** 类型上所有引擎都「满足」接口，静态检查无法区分真实现与桩；单引擎能力被迫藏进平台 op 或丢失。
2. **「未声明 engines = 中立 = 所有引擎」是开放世界假设。** smlib 接入后该前提已破；漏声明变成静默错误，67 个中立 op 的真实支持度无从判断。
3. **能力事实散落且漂移。** 桩方法体、`native-history.ts`、op 注释/`engines`、三份 JSON 各自维护；已出现生成 op 与手写 op 矛盾、门禁引擎列表漏 smlib、occt 全量 API 无台账等实例。
4. **平台差异写在 op 实现体内。** `if (engineId === 'smlib')` 式分支把「引擎能不能做」和「怎么算」混在一起，工具无法在执行前查询。
5. **脚本层被 op 白名单限制，无法触达内核全量 API。** occt-wasm 239 个方法里约 42 个在 faijs 源码中从未出现；smlib 的 `SmlibKernel` 原生方法也没有脚本通道。想用任何未包装的 API 只能改 core 源码加 op。
6. **即使补入口，运行时字符串查表也不可取。** `call('方法名', ...)` 式的运行时分发无法被符号表/类型/预检静态识别，方法名写错直到执行才暴露，也失去参数签名静态校验；应改为构建期生成具体成员。
7. **README 把 API 当卖点，偏离定位。** 对 AI 建模脚本语言，README 应说明语言、执行模型、分层与入口；把具体能力 API 和历史编辑器扩展 op 列表放在 README 重点介绍，既误导调用方，也让 deprecated 内容长期暴露在主视野中。

---

## 4. 目标架构：三个互斥命名空间 + 静态预处理生成

### 4.1 总体分层

```
脚本源 (.fai.js)
   ↓ 语言层（语法子集 / 安全 / 语句模型 / 静态符号解析）——不变
三个互斥脚本命名空间（成员表由构建期静态预处理生成，不是运行时查表）：
  cad      两引擎共同支持的方法/op（不含引擎独占项）
  occt     仅 OCCT 支持的 API：occt.<具体方法>(...)（由 occt-wasm 声明静态生成）
  smlib    仅 smlib 支持的 API：smlib.<具体方法>(...)（由 @faicad/smlib-wasm 声明静态生成）
   ↓
执行层 CadRuntime（静态已解析到具体 op / 具体生成绑定；仅做参数校验与引擎归属校验）
   ↓
几何运行时（引擎中立：拓扑、命名、链、导出……）
   ↓
基础引擎接口 BrepEngineApi（仅两引擎真实完整实现的共同具体方法，无桩）
  ├─ occt 适配器
  └─ smlib 适配器
引擎原生对象（由生成的静态绑定直接调用）：
  getOcctKernel(): occt-wasm OcctKernel（239 个唯一方法）
  getSmlibKernel(): @faicad/smlib-wasm SmlibKernel（全部公开方法）
```

要点：

- **不做能力组、能力 id、能力注册表**，也不做「每个 op 声明 engines」的机制。归属由所在命名空间直接决定，且**三个命名空间成员互斥**：两引擎都支持的只在 `cad`，仅 OCCT 的只在 `occt`，仅 smlib 的只在 `smlib`。
- **不做运行时字符串分发**（不设 `occt.call('名', ...)` / `occt.batch` 这类查表入口）。所有命名空间成员都是静态预处理生成的具名函数/op，进入符号表、`.d.ts`、API 文档与预检数据；脚本 `occt.foo(...)` 在解析/引用检查阶段就解析为确定成员。
- **基础接口 `BrepEngineApi`** 只保留两引擎真正完整实现的共同具体方法，接口内禁止 `unsupported` 桩；两适配器编译期必须完整实现其中每个成员。

### 4.2 三类 API 的分类规则（P0 审计产出）

对两个 wasm 包的每个公开 API 方法做分类，结果决定它出现在哪个命名空间：

| 类别 | 归属 | 说明 |
|---|---|---|
| 两引擎都支持（语义可对齐） | `cad` | 必须存在对应的 `cad` op（已有高层 op 保留；缺失的共性底层 API 逐个补齐 `cad` op）。不出现在 `occt` / `smlib`。 |
| 仅 OCCT 支持 | `occt` | 静态生成 `occt.<方法名>`，一一对应 `OcctKernel` 原生方法（或登记 helper）。不出现在 `cad` / `smlib`。 |
| 仅 smlib 支持 | `smlib` | 静态生成 `smlib.<方法名>`，一一对应 `SmlibKernel` 公开方法。不出现在 `cad` / `occt`。 |

- 「都支持」按**实际能力与语义等价**判定（对拍验证），不按方法名是否相同；同一个概念两边有不同的底层调用，也归 `cad` 由对应 op 实现。
- 一个方法的归属只能有一个；若 OCCT 的 A 方法与 smlib 的 B 方法语义相同，它们被同一个 `cad` op 吸收，`occt.A` / `smlib.B` 都不在各自命名空间单独出现（避免公共能力出现在引擎独占命名空间）。
- 目标：两个 wasm 包的每个公开方法都有且仅有一个归宿（`cad` op 背后使用、或引擎命名空间静态成员）；未覆盖的方法必须在台账中显式列出，不允许「只能改 core 源码才能调到」。

### 4.3 `cad` 命名空间：只放共同支持的 op

- 进入 `cad` 的唯一条件：OCCT 与 smlib 都真实支持该 op 的完整语义。不满足者从 `cad` 移出：仅 OCCT 的归 `occt`，仅 smlib 的归 `smlib`。
- 不再逐 op 写 `engines`。共同性由构建/测试保证：`cad` 的每个 op 必须通过 occt↔smlib 对拍基线；其实现只允许调用基础接口 `BrepEngineApi` 的共同方法，若出现引擎原生调用则该 op 不属于 `cad`（检查门禁拦截）。
- 少数「同一 op 两引擎都存在但行为有边界差异」的情况（如 smlib 的 `chamfer` 只能全边集倒角）：保留在 `cad`，把已知限制以**直接挂在 op 上的例外说明/检查字段**声明（不引入能力抽象），运行时入口与静态预检读同一字段；smlib 补齐后删除例外。
- 删除生成物与手写的重复定义（`api/generated/operations.ts` 重复的 `extrude`/`revolve` 等）；`script-face-manifest`、符号表与实际 `cad` 成员对齐。

### 4.4 `occt` / `smlib` 命名空间：静态预处理生成引擎独占 API

**生成方式（构建期，不是运行时）：**

1. 读取 `occt-wasm/dist/index.d.ts`（`OcctKernel` 的 239 个唯一方法，重载按签名分别展开）与 `@faicad/smlib-wasm/dist/index.d.ts`（`SmlibKernel` 全部公开方法）的方法清单与类型签名；读取 P0 分类结果，剔除归入 `cad` 的共同 API。
2. 为每个剩余方法生成一个静态绑定（具名 op）：方法名与原生 API 名一致（如 `occt.thickenWithHistory`、`occt.offsetFaces`、`smlib.stitchSolid`），签名与参数顺序同原生定义；由生成代码完成参数转换与内核调用（替换当前手写 `@platform occt` op 里的裸 `getOcctKernel().x(...)` 样板）。
3. 生成物同时进入：符号表（引用检查）、`.d.ts`、API 文档、预检数据。脚本中 `occt.<name>(...)` 在解析/引用检查阶段就确定到具体成员；不存在的方法名静态报 `E_REFERENCE`，无需运行期查找。
4. 若某些 API 需要多参数形态、回调或内核对象（如 `XCAFDocument`、`getRawModule`），按其类型单独生成绑定或标注为不透明包装值/不暴露项，并在台账记录原因；不影响其他方法。

**运行时转换（由生成绑定的代码静态完成，不按字符串分支）：**

- 入参中的 faijs `Shape` → 当前引擎原生句柄；数组/对象按生成签名递归转换；普通数值/字符串/数组/对象直接传递。
- 返回的原生句柄（单个或数组/对象内）→ 收养为 faijs `Shape`（走既有 `fromBrep`/`solidToShape` 通道），可继续传给 `cad.*` 或同一/另一引擎命名空间的静态成员（仅当运行引擎匹配时）。
- 非句柄返回值（数字、向量、字符串、数组、纯数据对象、`Uint8Array` 等）原样返回；不透明非形状对象用包装值承载。

**引擎归属校验：**

- 当前激活引擎为 `occt` 时，`occt.<name>` 可执行、`smlib.<name>` 在进入实现前报 `E_ENGINE_NAMESPACE_MISMATCH`；反向同理；`cad` 两种引擎均可执行。
- 命名空间成员本身即声明了引擎归属（命名空间级），不需要每个成员再写 `engines`。

**原 `occt`-only / `smlib`-only 高层 op：**

- 从 `cad` 移出后，若保留高层的命名/单位/命名语义（如 `thicken`、`draft`、`defeature`），可作为对应引擎命名空间的便利 op（静态成员，`occt.thicken(...)`）与原生 API 生成成员并存；底层仍是基础接口或原生调用。是否保留便利 op 列入待确认决策。

**全量台账与门禁：**

- 生成 `docs/occt-api-coverage.json` / `docs/smlib-api-coverage.json`，逐方法记录：原生方法名 → 分类（common / occt-only / smlib-only）→ 去向（`cad` op 名 / `occt` 或 `smlib` 静态成员名 / 显式未暴露原因）。
- CI 校验：wasm 包升级新增方法必须重新分类入账；`cad` 实现引用的方法必须在共同集合内；`occt` / `smlib` 成员不得与 `cad` 重复；`BrepEngineApi` 成员必须全部来自共同集合。

### 4.5 brepkit 退出与门禁修正

- 删除：`brepkit-kernel/` 源码与 `_test-kernels` 资产、`brep/engine/adapters/brepkit.ts`、brepkit 导出子路径与依赖（`@faicad/brepkit2-wasm`、`brepkit-wasm`）、`scripts/gen-brepkit-surface.ts`、`brepkit-wasm-surface.json`、`gen:brepkit-surface`、brepkit 测试与文档引用、`lib-decl`/门禁中的 brepkit id；`engine-method-map.json` 的 brepkit 列废弃，其作用由分类台账 + 静态生成清单取代。
- 原 brepkit 覆盖的对拍迁移为 occt ↔ smlib；`fromMesh` 等原声明 `brepkit` 的 op 按实际能力归入 `cad`（若两引擎都支持）或引擎命名空间。
- 引擎 id 单一来源（一个模块/常量导出），`check-lib-layering.mjs` 与 `check-platform-imports.mjs` 从该来源读取并补齐 smlib 识别（`smlib-kernel/*`、`@platform smlib`）；`brep_mock` 仅测试可见。
- 撤销 `dual-engine/` 层：其扩展方法并入 `occt` / `smlib` 的静态生成成员，不再有 `DualEngineApi`。

### 4.6 README 与对外表述（不再强调 API，按 deprecated 处理历史 API）

- **README 只讲定位、语言/执行模型、分层、三个命名空间的概念、入口（包入口与环境要求）、如何跑与文档索引**。删除当前 README 的「几何之外的建模能力」API 介绍列表与 `@faicad/faijs/extra` 编辑器扩展 op 表；API 细节链接到生成文档。
- **历史/编辑器专属 API 按 deprecated 方式处理**：`extra` 路径下的 `fai_*`、`svgExtrude`、`dxfExtrude`、`load`、`text` 等与重复入口（`fai_extrude` vs `extrude` 等）不删除可用性，但在 API 文档/符号表中标 `deprecated`，注明替代项与「仅为 3d_editor 兼容保留」，README 不再列出；是否最终迁出 `cad` 到宿主注入，不作为本轮架构目标，后续单独决策。

---

## 5. 需求回答：执行前判断脚本能否在 smlib 上执行

### 5.1 能判定什么、不能保证什么

按命名空间归属 + 静态成员表直接判定，全部在解析/检查阶段完成：

| 脚本调用 | 目标引擎 smlib 下的判定 |
|---|---|
| `cad.<name>(...)` | `ok`（共同 op 默认两引擎支持）；若该 op 挂了已知 smlib 例外限制，按静态事实判 `ok` / `unsupported` / `conditional` |
| `smlib.<name>(...)` | 静态符号存在 → `ok`；不存在由引用检查直接报 `E_REFERENCE`；若该成员为台账登记的「需特定条件」项再按条件判 |
| `occt.<name>(...)` | `unsupported`（`occt` 命名空间成员仅 occt 引擎可用；即使成员名静态存在也拒绝） |
| 已注册第三方库函数 | 按库声明；无声明且无法静态确认 → `unknown` |
| 动态成员访问（如 `occt[x]`） | `unknown`（脚本语言通常不支持或极少使用；静态无法确定成员） |

四态含义：`ok` 能力兼容；`unsupported` 确定不能执行（含原因与替代：如换 occt 引擎、对应 `smlib.<name>` 或 `cad` 等价 op）；`conditional` 仅剩运行期条件未判；`unknown` 动态访问/无清单。**不能保证**：几何算法数值失败、内核缺陷/退化、wasm 内存上限、宿主初始化失败、输入几何无效。对外措辞是「能力预检通过 / 阻断」，不是「保证执行成功」。

### 5.2 对外接口（调用方视角）

- 运行时：`runtime.check(code, { engine: 'smlib' })` 在现有 `CheckResult` 上增加 `engine` 段：
  ```
  engine: {
    id: 'smlib',
    verdict: 'blocked' | 'ok' | 'conditional' | 'unknown',
    statements: [{ line, callee, namespace, status, reason?, hint?, condition? }]
  }
  ```
- CLI：`faijs check --engine smlib file.fai.js`；`ok` 退出 0，`blocked` 退出非 0，`--json` 输出同结构；`conditional`/`unknown` 默认警告放行，`--strict` 视为阻断。
- 纯函数：`analyzeEngineCompatibility(source, { targetEngine, cadOps, engineNamespaceMembers, libs })`，不依赖 wasm/引擎初始化。
- 执行一致性：`execute` 时的命名空间归属校验与预检共用同一份静态成员表；预检标 `unsupported` 的调用点在进入实现前被 `E_ENGINE_NAMESPACE_MISMATCH` 拒绝。

### 5.3 分析流程

1. 复用现有解析与安全校验，遍历顶层语句、`if/else` 两个分支、脚本内被调用函数体、`map/filter/flatMap` 回调体，收集可达调用点（语言无循环/动态 eval，可达集合有限）。
2. 按 receiver 识别命名空间：`cad` / `occt` / `smlib` / 已注册库绑定；成员名查静态符号表，不存在直接报引用错误。
3. 对 `cad` 调用：`ok`；若该 op 有 smlib 例外限制，则用字面量参数值和形状种类来源做轻量事实传播（`box → solid`、`profile → face` 等）判 `ok`/`unsupported`/`conditional`。
4. 对 `occt` / `smlib` 调用：目标引擎与命名空间不匹配 → `unsupported`；匹配则 `ok`（成员合法性已由符号表静态保证）。
5. 汇总：任一 `unsupported` → `blocked`；否则有 `conditional`/`unknown` → 对应最高风险态；全部 `ok` → `ok`。

### 5.4 示例（示意）

脚本：

```js
const s = cad.box(10, 20, 30)
const thin = occt.thicken(s, 2)
const cham = smlib.chamferEdges(part, 1)
```

```
engine smlib: blocked
  L1 cad.box                    ok          共同 op
  L2 occt.thicken(...)          unsupported 命名空间 occt 仅 occt 引擎可用
  L3 smlib.chamferEdges(...)    ok          静态命名空间成员
```

另：`cad.chamfer(solid, { edges: [e1, e2], type: 'equal' })` 在 smlib 上为 `conditional`（smlib 仅支持全边集倒角，`edges` 是否等于全部边静态不可判）；若 `edges` 可静态确定为全边集则为 `ok`。

---

## 6. 变更内容（按调用方视角）

| 角色 | 现在 | 调整后 |
|---|---|---|
| 脚本作者 / AI 工具 | 只能调 198 个已包装 op；不知道该 op 适用哪个引擎；无法触达未包装内核 API | `cad` 是两引擎通用 op；仅 OCCT 的 API 用 `occt.<原生方法名>`，仅 smlib 的用 `smlib.<原生方法名>`，全部是静态成员、有签名与文档；执行前可 `check --engine smlib` 得到逐行判定 |
| 宿主（3d_editor 等） | 编辑器 op 混在 `cad` 且在 README 被重点介绍 | README 不再介绍这些 API；`extra` op 文档标 deprecated 仍可用；三个命名空间由 runtime 自动装配，无需按 op 维护声明 |
| 库作者 | `fn.engines ?? lib.platform ?? 中立`，未声明即默认所有引擎 | 面向共同 `cad` 的库只依赖基础接口；要用引擎独占 API 时直接调 `occt.<name>` / `smlib.<name>` 并在库声明写明引擎 |
| 引擎适配器作者 | 实现 139 成员大接口，缺的能力放桩 | 只实现基础接口中的共同具体方法（无桩）；引擎独占 API 由构建期从 wasm 类型声明生成静态绑定直接调用原生对象，无需手写包装 |
| CLI / CI | 语法/安全/schema 检查；门禁漏 smlib | `--engine` 预检；门禁补齐 smlib；新增「三命名空间互斥与全量覆盖」「`cad` 只含共同 op（双引擎对拍）」「L1 无桩」「静态生成物与 wasm 包声明同步」检查 |

---

## 7. 具体实施章节

按依赖顺序推进；P0 不改变任何运行行为。

### P0 真实依赖审计与 API 分类基线

- 枚举 `occt-wasm` 全部公开 API（`OcctKernel` 239 个唯一方法，重载按签名展开，另列 XCAF/SVG/PNG helper）与 `@faicad/smlib-wasm` 全部公开方法。
- 清点 `cad` 198 个可调用成员：按「OCCT 与 smlib 都真实支持 / 仅 OCCT / 仅 smlib / 都不是」分类，产出迁移清单；标出留在 `cad` 需要的部分支持例外（如 chamfer 全边集）。
- 对两个 wasm 包的方法做逐项归类：共同（映射到哪个 `cad` op，缺失的共性 API 列出需补的 `cad` op）/ occt-only / smlib-only / 不暴露（写原因）；确保每个公开方法有且仅有一个归宿。
- 用真实运行生成 occt↔smlib 共同 op 支持矩阵基线，核对归类。
- 清点 README 中需要删除/弱化的 API 介绍段落与历史 op 清单（供 P5）。
- 交付物：`docs/analysis/` 分类报告 + API 分类/覆盖台账 JSON；不删代码。

### P1 共同接口直连化与 `cad` 收口

- 重新定义 `BrepEngineApi`：只含两引擎真实完整实现的共同具体方法，无桩无 `unsupported`；重写 smlib/occt 适配器成员表（把 smlib 桩方法从基础接口移出，调用它们的 op 按 P0 分类移入引擎命名空间或改实现）。
- 删除逐 op 的 `engines` 声明机制及「未声明=中立」默认；清理 `operations.ts` 与手写的重复 op 定义；`script-face-manifest`/符号表与 `cad` 成员对齐。
- 撤销 `dual-engine/` 层；清理共享模块里未归位的 `getOcctKernel()` 调用。
- 统一运行期门禁：`cad` 只做基础接口调用；保留必要的部分支持例外检查；更新 `libsUnder`/`describeLib` 口径。
- 退出门槛：基础接口零桩；`cad` 每个 op 在 occt 与 smlib 上都通过同一对拍脚本；非共同 op 全部移出 `cad`；共同 but 尚未有 `cad` op 的底层 API 列出补齐清单。

### P2 静态预处理：生成 `occt` / `smlib` 命名空间

- 新增构建期生成器：读两个 wasm 包类型声明 + P0 分类台账，为所有引擎独占 API 生成静态绑定源码（每个 API 一个具名 op/函数，参数顺序与类型同声明）、符号表条目、`.d.ts`、API 文档段落、预检成员表。
- 生成代码内完成参数转换与返回值收养（`Shape` ↔ 句柄、数组/对象递归、非句柄值透传、不透明对象包装），运行时无字符串方法名分发。
- 注册 `occt`、`smlib` 命名空间；实现命名空间归属校验错误码 `E_ENGINE_NAMESPACE_MISMATCH`；验证 `occt` 生成成员与 `cad` 成员零重叠，`smlib` 同理。
- 能力验证：对所有生成的 occt 成员做路由/转换自测（能调通或按依赖分类标注需特殊初始化/不暴露原因）；smlib 同理；验证 `occt.<name>` 返回的 Shape 能继续传给 `cad.*` 与再调 `occt.<name>`。
- 可选：把原 OCCT/smlib-only 高层 op 作为对应命名空间的便利成员一起生成/注册（保留命名与单位语义）。
- 退出门槛：wasm 包升级触发重新生成且 CI 校验同步；脚本无需修改 core 源码即可调用除「显式不暴露」外的全部公开 API；符号表/预检能静态识别所有成员。

### P3 brepkit 退出与门禁修正

- 按 4.5 删除 brepkit 全部代码/资产/导出/依赖/脚本/测试/文档引用。
- 引擎 id 单一来源；修复 `check-platform-imports.mjs`（识别 `smlib-kernel/*`、`@platform smlib`）与 `check-lib-layering.mjs`（不再漏 smlib）。
- 退出门槛：生产代码/脚本/文档零 brepkit 引用；两门禁覆盖两个真实引擎；测试全绿。

### P4 静态能力预检实现

- 按 5.2/5.3 实现 `analyzeEngineCompatibility`、`runtime.check(code, { engine })` 的 `engine` 段、CLI `--engine`/`--json`/`--strict`。
- 回归：`occt.*` 在 smlib 目标下必报 `unsupported`，`smlib.*` 在 occt 目标下必报 `unsupported`；`cad.*` 默认 `ok`；部分支持例外按条件判 `conditional`；不存在成员报静态引用错误；预检结论与运行时门禁逐条一致。
- 退出门槛：P0 分类中所有「smlib 确定不支持」的调用均可被预检报出；第三方库无声明正确报 `unknown`。

### P5 README 与 API 文档治理（deprecated 处理）

- 重写 `README.md` / `README.zh.md`：只保留定位、语言/执行模型、分层、三个命名空间概念、入口与环境、文档索引；删除「几何之外的建模能力」API 亮点列表与编辑器扩展 op 表；API 细节只给链接。
- 将 `extra` 编辑器 op 与重复入口在 API 文档/符号表标 `deprecated` 并写替代项；不删除功能、不改变本轮命名空间可用性（迁出仅作后续独立议题）。
- 更新 `docs/api-contract.zh.md`（删除「无能力声明、engines 是唯一收窄轴、缺省=中立」旧口径，写入三命名空间互斥与静态生成契约）与库开发指南；`docs/language-design.zh.md` 同步命名空间表述。
- 固化门禁：① 三命名空间成员互斥且覆盖全部公开 API（或显式不暴露）；② `cad` 成员必须两引擎共同支持且通过双引擎对拍；③ 基础接口适配器无桩/无缺成员；④ `cad` 实现不出现未受控的引擎原生调用；⑤ 平台导入门禁识别全部真实引擎；⑥ 引擎 id 单一来源；⑦ 静态生成物与 wasm 包声明一致；⑧ 预检↔运行时一致性。
- 退出门槛：README 无具体 API 功能介绍与 extra op 表；deprecated 标注已生成到 API 文档；所有门禁通过。

---

## 8. 验收标准

- 脚本层面存在三个互斥命名空间：`cad`（两引擎共同 op）、`occt`（仅 OCCT 的静态成员）、`smlib`（仅 smlib 的静态成员）；三者成员无交叉；`cad` 内不再需要逐 op `engines` 声明，且每个 `cad` op 在 occt 与 smlib 上都可执行并通过同一回归。
- `occt` / `smlib` 命名空间成员全部由构建期按 wasm 类型声明静态生成，进入符号表、`.d.ts`、文档与预检数据；脚本中按普通函数调用，不存在运行时字符串查表或动态分发。
- 基础接口 `BrepEngineApi` 无任何 `unsupported` 桩，只含两引擎真实完整实现的具体方法。
- 通过 `occt.<方法名>` 可调用 `occt-wasm` 全部 239 个唯一方法（及登记 helper，除显式不暴露并记录原因者）；通过 `smlib.<方法名>` 可调用 `@faicad/smlib-wasm` 全部公开方法；返回的 Shape 可与 `cad.*` 互操作；不修改 core 即可触达全部原生能力。
- 预检 `faijs check --engine smlib --json` 对 `occt.*` 调用报 `blocked` 及逐行原因，对 `cad.*` 按共同性/例外条件判定，对不存在成员直接静态报引用错误，与运行时结论一致。
- 仓库 brepkit 生产引用为零；引擎 id 只有一处定义；两个门禁均识别 occt/smlib。
- README 不再重点介绍具体 API 与编辑器扩展 op；历史 op 在 API 文档按 deprecated 标注；原文修正要求逐条满足。

---

## 9. 开始实施前需要确认的决策点

1. **静态生成成员的命名**：`occt` / `smlib` 成员名是否直接采用原生方法名（同名不同义时如何处理）；重载方法在脚本面无重载时的命名或分派方式。
2. **非形状返回值/参数的承载**：`XCAFDocument`、raw module 等不透明对象是用包装值暴露，还是列为「显式不暴露」并写原因；`Uint8Array` 透传。
3. **原单引擎高层 op 的保留方式**：从 `cad` 移出后，是否作为对应引擎命名空间的便利成员保留（如 `occt.thicken` 与 `occt.thickenWithHistory` 并存），还是仅保留原生方法名成员。
4. **「两引擎都支持」的判定口径**：以 P0 对拍实测为准还是允许设计上先归 `cad` 后补测试；同一概念两边底层方法不同如何合并映射。
5. **`extra` 编辑器 op 的最终归属**：本轮只做 deprecated 标注与 README 弱化，保持可用；是否未来迁出 `cad` 由宿主注入，另行决策。
6. **smlib 缺失能力补实现**：P0 分类中 smlib 缺的 26 个桩成员，个别低成本项（如 `makeVertex`）是否顺手在适配器补实现，逐项决定。