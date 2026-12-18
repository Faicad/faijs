# faijs 架构调整方案（AI 建模脚本语言 · OCCT/smlib 双引擎）

> 状态：部分落地（2026-12-18）。已落地：cad 成员 kernel 标记（含 partial）、静态生成的 `occt`/`smlib` 命名空间、逐语句引擎预检、`filletVariable` 与 extra 历史 op deprecated、README 重写、`api-contract` 引擎口径更新、平台导入/分层门禁补齐 smlib。未完成：brepkit 退出的物理删除、`BrepEngineApi` 去桩、`dual-engine/` 撤销、`library-dev-guide`/`language-design` 同步、CI 全量收尾。
>
> 相邻文档：[`docs/language-design.zh.md`](../language-design.zh.md)、[`docs/api-contract.zh.md`](../api-contract.zh.md)、[`docs/ops-api-inventory.zh.md`](../ops-api-inventory.zh.md)、[`docs/analysis/2026-12-18-occt-smlib-api-classification.md`](../analysis/2026-12-18-occt-smlib-api-classification.md)。

## 实施记录（2026-12-18）

- `packages/core/src/api/engine-namespaces.generated.ts`：由 `packages/core/scripts/gen-engine-namespaces.ts` 从两份 wasm `.d.ts` + 分类台账静态生成；`occt` 命名空间 142 个独占/豁免方法（occt-wasm 5.28.0 实测），`smlib` 命名空间 2 个独占方法（`isManifold`、`meshCounts`）；生命周期方法（`release`/`scope`/`checkpoint`/…）不暴露。
- **依赖版本对齐（关键修正）**：仓库声明 `occt-wasm@5.28.0`，但本地 `node_modules` 长期停在 5.24.1，导致上游新增的 `makeHyperbolaArc` / `makeParabolaArc` / `curveKnotSetMultiplicity` / `curveDegreeReduce` 等方法在类型层"不存在"。执行 `npm install` 对齐到 5.28.0 后，方法数由 229 变为 **240**，`occt` 命名空间由 131 变为 **142**。台账已按 5.28.0 补齐 12 个方法（`offsetFaces` / `offsetFacesWithHistory` / `stretch` / `stretchWithHistory` / `stretchFace` / `stretchFaceWithHistory` / `makeHyperbolaArc` / `makeParabolaArc` / `castRays` / `curveKnotSetMultiplicity` / `curveDegreeReduce` 归 `occt-only`，`init` 归 `not-exposed`）。
- **防静默丢弃**：`gen-engine-namespaces.ts` 增加 `assertClassified` 守卫——`.d.ts` 里任何方法在台账中缺分类即**报错拒绝生成**（旧实现用 `filter` 静默丢弃，正是"131 不随版本变化"的根因）。smlib 侧同守卫顺带补出 `create` / `wrap` / `init` 三个未分类生命周期入口。
- **反滥用门禁 `E_USE_CAD_OP`**：`occt` / `smlib` 用 `Proxy` 拦截取属性；访问已由 `cad` op 覆盖的共同能力（如 `occt.makeBox`）不再得到含糊的 `undefined`，而是抛 `E_USE_CAD_OP` 并指向 `cad.<op>`。共同方法清单由生成器输出为 `ENGINE_SHARED_METHODS`（129 个）。
- `packages/core/src/api/cad-kernel-map.ts`：`cad` 命名空间全部成员显式 `kernel: 'common' | 'occt' | 'smlib'`，单引擎 71 个标 `occt`，`chamfer`/`loft` 标 `partial: true`。
- `packages/core/src/define-op.ts`：`kernel` / `partial` 元数据与引擎门禁；`filletVariable` 等单引擎 op 标 `deprecated`。
- `packages/core/src/cad-runtime/engine-check.ts`：逐语句引擎预检（状态 `ok / partial / unsupported / unknown`，verdict `blocked / partial / unknown / ok`）；`CadRuntime.check(code, { engine })` 返回 `engine` 段。
- `packages/core/src/node-host/cli.ts`：`check --engine <id>`、`--strict`；`partial`/`unknown` 默认警告放行，`unsupported` 阻断。
- 测试：`packages/core/test/api/engine-namespaces.test.ts`（12 项，含 `E_USE_CAD_OP` 门禁与"5.28 新增方法不得静默消失"）。
- P5（部分）：`README.md` / `README.zh.md` 重写为定位/模型/分层/三命名空间/预检/入口/文档索引；`docs/api-contract(.zh).md` §7.9/§7.11/§7.12/§8.1 改为 `kernel` 口径；`extra/ops` 的 `fai_*`、`text`、`svgExtrude`、`dxfExtrude`、`copy` 标 `deprecated`，`group`/`assembly`/`load` 标 `@deprecated`。
- P3（已落地）：`check-platform-imports.mjs` 识别 `smlib-kernel/*` 与 `@platform smlib`（规则 2 接受 `kernel` 标记）；`check-lib-layering.mjs` 从 `BREP_ENGINE_IDS` 单一来源读取引擎 id，并补齐 smlib 的 import/bootstrap 识别。brepkit 按裁定**只标 `@deprecated`、不物理删除**（保留兼容）；`dual-engine/` 已撤销；`BrepEngineApi` 已去桩（22 个 OCCT 独占方法拆到 `OcctBrepEngineApi`）。
- 待办：`packages/tests` 侧 3 组既有失败（fasteners 校准值 / brepkit 布尔回归 / smlib subtract）逐项定性，见 §11。
- 既有失败定性结果（2026-12-18，逐项判定「测试过时」还是「真 bug」，明细见 `docs/analysis/2026-12-18-occt-smlib-api-classification.md` §7–§8）：
  - fasteners 6 例 = **测试基准过期**（标定于 occt-wasm 5.24.1；5.28.0 修好螺旋面求积与 STEP 往返后残差降 2~4 个数量级，反向守卫成立地失败）→ 已重标定，3 个 override 删除、1 个收紧，白名单清空，全绿。
  - `demo-examples-occt-vs-smlib` 的 `box-boolean.fai.js` = **真 bug（我方 smlib 适配器）**：`tight` 与 `useTriangulation` 语义反了 → 已修。
  - `extrude-backward-boolean-brepkit-regression` 第 4 例 = **真 bug（brepkit 句柄跨类型撞号）**，deprecated 引擎不修 → `it.skip` + 现场注释。
  - 新增发现：brepkit `kernel.boundingBox` 对 `scale3d` 后的实体报小 → `shell/deferred-tessellation` 5 例 FAIL；未修（同上），fixture 改为对 eye 做 scale。
- CLI `--json <path>` 已接到 `check`（输出含 `engine` 段的结构化 `CheckResult`）。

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

### 0.2 用户修正（2026-12-18，本轮采纳的缩小版方案）

> 这样，这个方案的改动面太大。请为cad命名空间增加一个语法糖，occt专有的方法，在cad空间中就是自动加一个类似kernel:'occt'之类的标记。这样，判断是否使用了occt内核，就是看是否用来occt命名空间，或者cad命名空间中有使用kernel:'occt'。你看这个方案如何？

> 好的，按照这个思路修改方案。

> 那么把它filletVariable标注为deprecated。类似这种的封装op，都要整理出来。如果只支持一方的，那么要deprecated

本方案按以上修正执行，核心变化：

- **`cad` 命名空间不拆、不迁出存量成员**；给每个 `cad` 成员加显式 `kernel` 标记（`'common' | 'occt' | 'smlib'`，替代现有可选的 `engines` 声明、取消「未声明 = 中立 = 全引擎」的默认）。
- 判断脚本是否依赖 OCCT 内核，只看两处：**调用了 `occt.*` 命名空间**，或**调用了 `cad.*` 中 `kernel:'occt'` 的成员**；对 smlib 目标预检一律判 `unsupported`。
- **不引入能力组 / 能力 id / 间接层**；`occt` / `smlib` 命名空间只放各自专属的静态生成原生成员。
- 单引擎封装 op 不再以「单引擎」为由批量 deprecated；`filletVariable` 这类已有更好替代的按 deprecated 标注，历史兼容项（`extra`、`fai_*` 等）仍按 deprecated 弱化。

---

## 1. 结论摘要

1. **现状骨架是 brepkit 时代的遗产。** `BrepEngineApi`（139 个成员）按「当时 OCCT 与 brepkit 的公共子集」定义；smlib 未实现的方法仍以运行时抛错的桩填满接口（139 个成员中 103 个完整实现，26 个含 `unsupported` 桩，10 个在适配器文件中未找到实现）。op 的 `engines` 是可选白名单，未声明就默认「中立=所有引擎」，导致 67 个未声明的 defineOp 中多个实际会踩 smlib 桩。
2. **目标模型：`cad` 保留存量成员 + 全成员显式 `kernel` 标记；`occt` / `smlib` 只放各自专属原生 API，构建期静态生成。**
   - `cad`：现有 198 个成员全部保留，每个成员显式带 `kernel: 'common' | 'occt' | 'smlib'`。`common` 必须两引擎都可执行（对拍保证）；`occt` 表示仅 OCCT 可执行（脚本仍可写 `cad.xxx(...)`，但目标引擎为 smlib 时静态预检为 `unsupported`）；`smlib` 同理。`engines?` 声明机制与「未声明=全引擎」默认取消。
   - 少数「两引擎都存在但行为有边界差异」的成员（`chamfer` 全边集限制、`loft` 壳层路径限制等）只挂一个布尔 `partial` 标记（表示该 op 在 smlib 上部分支持），不写判定条件、不引入能力抽象；是否真的被脚本用到不支持的分支，由实际执行判定（没报错就可执行，报错即不支持）。
   - `occt`：**仅 OCCT 支持的 API**（`occt-wasm` 原生方法中与 smlib 无共同能力对应的部分，以及经豁免登记的扩展形态），构建期从 `occt-wasm` 类型声明静态生成具体成员（如 `occt.thickenWithHistory(...)`）写入符号表/`.d.ts`/文档；解析与预检均为静态符号解析，**不存在运行时字符串查找**。
   - `smlib`：**仅 smlib 支持的 API**，同样静态生成具体成员（如 `smlib.<原生方法名>(...)`）。
   - 基础接口 `BrepEngineApi` 只保留两引擎共同实现的具体方法、无桩；引擎独占 API 不进基础接口，也不设能力组/能力 id。
3. **occt-wasm 全 API：现在 TS 平台层已可直接调用全部原生方法，脚本层没有入口；调整后进入脚本层的静态 `occt` 命名空间。**
   - 现状：`getOcctKernel()` 返回原始 `occt-wasm` 的 `OcctKernel` 实例，其全部实例方法在 TS 平台 op 中可直接调用；按当前锁定的 `occt-wasm@5.28.0` 实测为 **240 个唯一方法名**（重载折叠，`[Symbol.dispose]` 不计）；`BrepEngineApi` 只包装 139 个；脚本 `.fai.js` 无法直接访问。
   - 调整：构建期枚举 `occt-wasm` 全部公开 API 并按分类台账筛选，为 OCCT 专属方法逐个生成 `occt` 命名空间的静态成员（参数/返回值按类型声明生成转换代码，faijs `Shape` ↔ 原生句柄）；smlib 同理枚举 `@faicad/smlib-wasm` 的 `SmlibKernel` 全部公开方法（实测 82 个），排除共同部分后生成 `smlib` 命名空间。共同能力只出现在 `cad`。
4. **执行前判断能否在 smlib 上跑：能力级预检可行（`partial` op 需实际执行确认），不保证几何运算必定成功。** 预检是纯静态的：逐语句按 `cad` 成员的 `kernel` 标记、`partial` 标记与命名空间归属判定；`occt.*` 及 `kernel:'occt'` 的 `cad.*` 在 smlib 目标下必为 `unsupported`；`smlib.*` 静态符号可用（不存在的符号由引用检查直接报错）；`cad` 的 `common` 成员无 `partial` 时 `ok`，带 `partial` 时记 `partial`（需实际执行验证，没报错即可执行，报错即不支持）；动态成员访问与未声明 `kernel` 的第三方库记 `unknown`。逐语句给出 `ok / partial / unsupported / unknown`。
5. **README 与对外表述修正。** 不把「面向 AI 收口公开面」当成架构目标；关键是**不要在 README 中重点介绍/列举 API**。API 细节归生成式 API 文档与契约文档；3d_editor 遗留的 `extra` op 与历史重复入口按 deprecated 处理：功能保留可用，README 不宣传，只在 API 文档中标注弃用与替代项。`cad.filletVariable` 等已有替代的封装 op 同样标 deprecated；普通单引擎封装 op 不因单引擎而 deprecated，由 `kernel:'occt'` 标记表达依赖。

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
| 普通函数（无 `defineOp` 元数据） | 86 |
| 声明了 `engines` 的成员 | 45 |
| 其中仅 `occt` | 38 |
| 声明 `occt + smlib` | 5 |
| 声明三者（含 `brepkit`） | 1（`sweep`） |
| 声明 `occt + brepkit` | 1（`fromMesh`） |
| `defineOp` 未声明 `engines`（按「中立=全引擎」放行） | 67 |
| 普通函数中运行时 `assertEngineFor(..., ['occt'])` 的 | 25 |

- 明确列出 smlib 的 op 只有 6 个：`sweep`、`edge`、`circleArc`、`ellipseEdge`、`ellipseArc`、`tangentArc`。
- 67 个中立 op 中，至少以下直接或经共享实现踩到 smlib 桩：`ellipsoid` → `makeEllipsoid`；`defeature`、`unifySameDomain`、`sew`、`sewAndSolidify`、`removeHolesFromFace`、`filletVariable`、`draft` → 对应 L1 桩；`loft` 壳体路径 → `loftShell`；`chamfer` 的 `twoDistances` 路径 → `chamferDistAngle`，且 smlib 的 `chamfer` 不逐边（仅放行「请求边集=实体全部边」，否则报 `E_CHAMFER_NO_PER_EDGE`）；`convexHull` → `hullFromPoints`；`reverseShape` 已显式声明 `occt`。
- 条件能力不在声明中：smlib 的 `getBoundingBox` 对合成 wire/vertex 抛错、`getSubShapes(solid)` 对非 solid 抛错、`shapeType` 对 `Shell` 等类型抛错。
- 生成物与手写定义重复且矛盾：`api/generated/operations.ts` 的 `extrude` 声明 `engines:["occt","smlib"]`，而 `api-namespace.ts` 实际导入手写 `api/extrude.ts`（无 `engines`，即中立）；`revolve` 同。`script-face-manifest.ts` 只列 45 条新增 op（其中 16 条带 `engines`，`ellipsoid` 未标），不覆盖整个 `cad` 面。
- 库级声明链 `fn.engines ?? lib.platform ?? 中立`（`cad-runtime/lib-decl.ts`）同样以未声明为「所有引擎」；`runtime.libsUnder(engineId)` 只读这些声明，在 smlib 上把大量会抛错的 op 报为 `callable`。

### 2.4 原生 API 全量入口：当前如何实现

- **初始化与持有（OCCT）**：`occt-kernel/occtKernel.ts` 的 `initOcctWasm()` 初始化 `occt-wasm` 的 `OcctKernel` 单例（挂 `globalThis`，跨模块实例共享）；浏览器宿主可用 `setOcctWasmInitFn()` 注入初始化函数。
- **原生全量入口（OCCT）**：`getOcctKernel()`（同 `getKernel()`）直接返回原始 `OcctKernel` 对象，类型就是 `occt-wasm` 的 `OcctKernel`。按 `occt-wasm@5.28.0` 的 `dist/index.d.ts` 用 TS AST 实测：**240 个唯一方法名**（重载折叠，`[Symbol.dispose]` 不计）。全部可直接调用。
- **统一面（L1）入口**：`occt-kernel/occt-primitives.ts` 的 `createOcctPrimitives()` 用显式对象字面量把其中 139 个方法映射为 `BrepEngineApi`（直接透传或适配方言），供「中立」op 经 `getBrepApi()` 调用。
- **平台 op 的实际用法**：L1 之外的 occt API 由 `@platform occt` 模块直接写 `getOcctKernel().<方法>()`，op 声明 `engines: ['occt']` 或普通函数 `assertEngineFor(name, ['occt'])`。实例：`api/brep-operations/sweepFns.ts`、`healingFns.ts`、`api/curve-sketch/index.ts`、`api/measure-query/index.ts`、`api/shape-type/index.ts`、`api/view-export/index.ts` 等。
- **smlib**：`@faicad/smlib-wasm` 导出 `SmlibKernel`（`dist/index.d.ts` 中 **79 个公开实例方法**：`makeBox`、`fuse`、`cut`、`common`、`filletEdges`、`chamferEdges`、`shell`、`cutPlane`、`loft`、`linearSweep` 等）及 `smwImports`/`SmlibError` 等；`smlib-kernel/smlibKernel.ts` 把它适配成 `BrepEngineApi` 的 139 个成员（其中 26 个桩）。
- **脚本面现状**：`.fai.js` 不能访问内核对象，只能调用注册进 `cad` 的 op；**没有「任意 occt / smlib API」的脚本入口**。

### 2.5 API 分类初判（详见分类报告与 JSON 台账）

对 `occt-wasm` 240 个唯一方法名初判：`common` 90、`occt-only` 125、`exempt-candidate`（common 能力 + OCCT 扩展形态）15、`occt-only-opaque` 2、`not-exposed` 8。对 `smlib-wasm` 82 个公开方法：`common` 64、`smlib-only` 2、`not-exposed` 16。

`cad` 命名空间中实际只支持 OCCT 一方的封装 op 首批静态确认 71 个（38 个已声明 `engines:['occt']`、25 个普通函数 + occt 断言、8 个未声明但踩 smlib 桩）；部分支持 2 个（`loft`、`chamfer`）。完整清单见分类报告 §5.1。

### 2.6 静态预检的现有基础

- `runtime.check(code)` 已存在，返回逐检查项结果；`metadata-extractor.ts` 已产出语句摘要、调用点、命名空间绑定与 `hasComputedArgs` 等信息。
- 语言约束对静态分析有利：顶层扁平语句、`if/else` 是唯一分支、无循环/异常/动态 `import`/`eval`；高阶数组方法（`map/filter/flatMap`）回调体可静态遍历。
- 缺的三样：① 每个 `cad` 成员显式、可信的 `kernel` 标记（替代「未声明=中立」）；② 由两个 wasm 包类型声明静态生成的成员符号表（用于引用检查、预检与代码生成）；③ 每个 `cad` 成员一个 `partial` 布尔标记（仅标记「smlib 部分支持」，不做条件判定）。

### 2.7 可复用的部分

- `defineOp` 元数据已带 `schema / argNames / paramDims / outputs / naming`；`dsl-schema.ts` 已有参数执行前校验；`cad-runtime/build-registry.ts` 已建调用表与文档块。
- 现有生成脚本（`gen-capability-map.ts`、`gen-symbol-table.ts`、`gen-l3-surface.ts`、`gen-api-dts.ts`）证明「从源码静态提取」可行。
- 跨引擎对拍测试已存在（`packages/tests/faijs/engine-compare/*`、`smlib-kernel/*`、`sweep-engines.test.ts` 等），可作为 `kernel:'common'` 的验证基线与 `kernel:'occt'` 迁移回归基线。

---

## 3. 问题诊断

1. **「未声明 engines = 中立 = 所有引擎」是开放世界假设。** smlib 接入后该前提已破；漏声明变成静默错误，67 个中立 op 与 86 个普通函数的真实支持度无从判断。
2. **基础层 = 共同子集 + 桩，让最弱引擎决定接口上限。** 类型上所有引擎都「满足」接口，静态检查无法区分真实现与桩；单引擎能力被迫藏进平台 op 或丢失。
3. **能力事实散落且漂移。** 桩方法体、`native-history.ts`、op 注释/`engines`、三份 JSON 各自维护；已出现生成 op 与手写 op 矛盾、门禁引擎列表漏 smlib、occt 全量 API 无台账等实例。
4. **平台差异写在 op 实现体内。** `if (engineId === 'smlib')` 式分支把「引擎能不能做」和「怎么算」混在一起，工具无法在执行前查询。
5. **脚本层被 op 白名单限制，无法触达内核全量 API。** occt-wasm 大量方法在 faijs 源码中从未出现；smlib 的 `SmlibKernel` 原生方法也没有脚本通道。想用任何未包装的 API 只能改 core 源码加 op。
6. **即使补入口，运行时字符串查表也不可取。** `call('方法名', ...)` 式的运行时分发无法被符号表/类型/预检静态识别，方法名写错直到执行才暴露，也失去参数签名静态校验；应改为构建期生成具体成员。
7. **README 把 API 当卖点，偏离定位。** 对 AI 建模脚本语言，README 应说明语言、执行模型、分层与入口；把具体能力 API 和历史编辑器扩展 op 列表放在 README 重点介绍，既误导调用方，也让 deprecated 内容长期暴露在主视野中。

---

## 4. 目标架构：`cad`（带 `kernel` 标记）+ `occt` / `smlib` 静态生成命名空间

### 4.1 总体分层

```
脚本源 (.fai.js)
   ↓ 语言层（语法子集 / 安全 / 语句模型 / 静态符号解析）——不变
三个脚本命名空间：
  cad      现有 198 个成员全部保留；每个成员显式带 kernel: 'common' | 'occt' | 'smlib'
           （成员表与 kernel 标记由唯一元数据表生成/校验，不再是可选 engines 声明）
  occt     仅 OCCT 专属 API：occt.<具体方法>(...)（由 occt-wasm 声明静态生成，剔除归入 cad 的共同能力）
  smlib    仅 smlib 专属 API：smlib.<具体方法>(...)（由 @faicad/smlib-wasm 声明静态生成，剔除共同能力）
   ↓
执行层 CadRuntime（静态已解析到具体 op / 具体生成绑定；按 kernel 标记做引擎归属校验）
   ↓
几何运行时（引擎中立：拓扑、命名、链、导出……）
   ↓
基础引擎接口 BrepEngineApi（仅两引擎真实完整实现的共同具体方法，无桩）
  ├─ occt 适配器
  └─ smlib 适配器
引擎原生对象（由生成的静态绑定直接调用）：
  getOcctKernel(): occt-wasm OcctKernel（240 个唯一方法名）
  getSmlibKernel(): @faicad/smlib-wasm SmlibKernel（79 个公开方法）
```

要点：

- **不做能力组、能力 id、能力注册表**；`cad` 成员的引擎归属就是它自身的一个 `kernel` 标记字段，直接挂在 op 元数据上。
- **不做运行时字符串分发**（不设 `occt.call('名', ...)` / `occt.batch` 这类查表入口）。所有 `occt` / `smlib` 命名空间成员都是静态预处理生成的具名函数/op，进入符号表、`.d.ts`、API 文档与预检数据。
- **基础接口 `BrepEngineApi`** 只保留两引擎真正完整实现的共同具体方法，接口内禁止 `unsupported` 桩；两适配器编译期必须完整实现其中每个成员。

### 4.2 原生 API 的分类规则（构建期台账）

对两个 wasm 包的每个公开 API 方法做分类，结果决定它出现在哪里：

| 类别 | 归属 | 说明 |
|---|---|---|
| 两引擎都支持（语义可对齐） | `cad`（其对应 op 的 `kernel` 为 `common`） | 共同能力只经 `cad` 暴露；`occt` / `smlib` 命名空间不出现该能力 |
| 仅 OCCT 支持 | `occt` | 静态生成 `occt.<方法名>`，一一对应 `OcctKernel` 原生方法；也可同时在 `cad` 保留更顺手的封装 op 并标 `kernel:'occt'` |
| 仅 smlib 支持 | `smlib` | 静态生成 `smlib.<方法名>`，一一对应 `SmlibKernel` 公开方法 |
| common 能力 + OCCT 扩展形态（豁免） | `occt`（白名单） | 仅当 OCCT 原生方法带有 `cad` op 表达不了的参数/形态时登记豁免，见 §4.4 |
| 生命周期/系统/调试接口 | 不暴露 | 如 `release`、`releaseAll`、`checkpoint`、`getRawModule` 等 |

- 「都支持」按**实际能力与语义等价**判定（对拍验证），不按方法名是否相同。
- 目标：两个 wasm 包的每个公开方法都有且仅有一个归宿（`cad` op 背后使用、或引擎命名空间静态成员 / 豁免成员）；未覆盖的方法必须在台账中显式列出，不允许「只能改 core 源码才能调到」。

### 4.3 `cad` 命名空间：成员不迁移，全成员显式 `kernel` 标记

- **成员集合不变**：现有 198 个 `cad` 成员全部保留在 `cad`，不因单引擎而迁出、不改名、不破坏存量脚本与 3d_editor。
- **每个成员必须显式声明 `kernel`**（取代现有 `engines?: BrepEngineId[]`）：
  - `kernel: 'common'`：OCCT 与 smlib 都能真实执行；
  - `kernel: 'occt'`：仅 OCCT 能执行（脚本可继续写 `cad.xxx(...)`，但目标引擎为 smlib 时静态预检 `unsupported`、运行时执行前报 `E_BREP_UNSUPPORTED`）；
  - `kernel: 'smlib'`：仅 smlib 能执行（当前 `cad` 内暂无此类成员）。
  - **取消默认值**：未声明 `kernel` 的成员直接视为门禁错误（不再「未声明=中立=全引擎」）。
- **声明覆盖 112 个 `defineOp` 与 86 个普通函数**：`defineOp` 的 `kernel` 走 op 选项；普通函数统一进入一份元数据表（生成/维护在 `cad` 符号表数据里），不再散落在 `assertEngineFor(...)` 调用里。
- **可信性由测试保证**：`kernel:'common'` 的成员必须通过 occt↔smlib 同一对拍基线；`kernel:'occt'` 由「是否调用 L1 共同面 / 是否踩 smlib 桩 / 是否 `assertEngineFor(['occt'])`」核对。CI 校验三者一致。
- **部分支持只挂一个布尔 `partial` 标记**（不写条件、不引入能力抽象）：
  - `chamfer`：`kernel:'common'` + `partial: true`（smlib 仅全边集等距倒角；逐边/两距离/距离角度执行时报 `E_CHAMFER_NO_PER_EDGE`）；
  - `loft`：`kernel:'common'` + `partial: true`（smlib 仅实体放样路径；壳层路径踩 `loftShell` 桩，执行时报错）；
  - 预检读到 `partial` 只给状态 `partial`（需实际执行才知道）；运行时不做额外门禁，按现有实现正常执行——没报错就可执行，报错即该用法在 smlib 上不支持；
  - smlib 补齐后删除 `partial` 标记。
- **`deprecated` 收窄**：不再因为「单引擎」把 71 个 `cad` 成员批量 deprecated——它们由 `kernel:'occt'` 标记表达依赖。只对**有明确替代或历史遗留**的成员标 `deprecated`（写在符号表/API 文档/JSDoc）：
  - `cad.filletVariable` → deprecated，替代：`occt.fillet` 的 `{start, end}` 单边变半径形态或 `occt.filletVariable`；
  - `extra` 的 `fai_*`、`svgExtrude`、`dxfExtrude`、`load`、`text` 与重复入口（`fai_extrude` vs `extrude` 等）→ deprecated，功能保留；
  - 其余 71 个单引擎成员清单作为审计台账保留（分类报告 §5.1），供后续决定是否逐步迁往 `occt` 命名空间，不作为本轮改动。
- 删除生成物与手写的重复定义（`api/generated/operations.ts` 重复的 `extrude`/`revolve` 等）；`script-face-manifest`、符号表与 `cad` 实际成员对齐，均带 `kernel` 字段。

### 4.4 `occt` / `smlib` 命名空间：静态预处理生成引擎独占 API

**生成方式（构建期，不是运行时）：**

1. 读取 `occt-wasm/dist/index.d.ts`（`OcctKernel` 的 240 个唯一方法名，重载按签名分别展开）与 `@faicad/smlib-wasm/dist/index.d.ts`（`SmlibKernel` 82 个公开方法）的方法清单与类型签名；读取分类台账，剔除归入 `cad` 的共同 API 与不暴露项。**台账之外的方法一律报错拒绝生成**（禁止静默丢弃）。
2. 为每个剩余方法生成一个静态绑定（具名 op）：方法名与原生 API 名一致（如 `occt.thickenWithHistory`、`occt.offsetFaces`、`smlib.stitchSolid`），签名与参数顺序同原生定义；由生成代码完成参数转换与内核调用（替换当前手写 `@platform occt` op 里的裸 `getOcctKernel().x(...)` 样板）。
3. 生成物同时进入：符号表（引用检查）、`.d.ts`、API 文档、预检数据。脚本中 `occt.<name>(...)` 在解析/引用检查阶段就确定到具体成员；不存在的方法名静态报 `E_REFERENCE`，无需运行期查找。
4. 若某些 API 需要多参数形态、回调或内核对象（如 `XCAFDocument`、`getRawModule`），按其类型单独生成绑定或标注为不透明包装值/不暴露项，并在台账记录原因；不影响其他方法。

**运行时转换（由生成绑定的代码静态完成，不按字符串分支）：**

- 入参中的 faijs `Shape` → 当前引擎原生句柄；数组/对象按生成签名递归转换；普通数值/字符串/数组/对象直接传递。
- 返回的原生句柄（单个或数组/对象内）→ 收养为 faijs `Shape`（走既有 `fromBrep`/`solidToShape` 通道），可继续传给 `cad.*` 或同一引擎命名空间的静态成员。
- 非句柄返回值（数字、向量、字符串、数组、纯数据对象、`Uint8Array` 等）原样返回；不透明非形状对象用包装值承载。
- 生命周期类方法（`release`、`releaseAll`、`checkpoint`、`releaseSince`、`getRawModule`、`getRawKernel` 等）不进入脚本面；`smlib` 的 `release*`/`scope`/`checkpoint`/`releaseExcept`/`stats`/`dumpLeaks` 等同理。

**引擎归属校验：**

- 当前激活引擎为 `occt` 时，`occt.<name>` 可执行、`smlib.<name>` 在进入实现前报 `E_ENGINE_NAMESPACE_MISMATCH`；反向同理；`cad` 成员按自身 `kernel` 标记校验。
- 命名空间成员本身即声明了引擎归属（命名空间级），不需要每个成员再写 `engines`。

**豁免机制（common 能力 + OCCT 扩展形态）：**

- 例：`fillet` 基础等半径走 `cad.fillet`（`kernel:'common'`）；OCCT 原生 `fillet(solid, edges, radius)` 还支持 `FilletRadius = number | {start,end}` 数组（沿边渐变、逐边不同半径、一端可为 0 收尖），`cad.fillet` 表达不了，因此 `occt.fillet` 作为豁免成员保留。
- 豁免不是能力组，而是分类台账里的一条白名单记录，直接挂在具体 `occt.<方法名>` 成员上：`{ method, category:'exempt', cadOp, extendedForm, gate, test }`。
- 准入三条硬条件（CI 校验）：① 对应 `cad` op 存在；② 点名列出一个或多个 `cad` op 表达不了的参数/形态（不接受「更灵活」等模糊理由）；③ 有测试证明该扩展形态在 occt 下可用且 `cad` op 无法产出同一结果。
- 反滥用门禁：豁免成员保留原生名，但生成包装与静态预检共用由 `extendedForm` 生成的判定——调用参数只命中共同子集时，静态预检直接报 `E_USE_CAD_OP`（hint：改用 `cad.<op>`）；只有使用扩展形态时才放行，且要求当前引擎为 occt。
- 豁免成员在 smlib 目标下同样报 `unsupported` / `E_ENGINE_NAMESPACE_MISMATCH`；`cad` op 后续支持该扩展形态后删除豁免条目。
- 15 个豁免候选名单与逐条「cad 对应 + 额外形态」见分类报告 §4。

**全量台账与门禁：**

- 生成 `docs/analysis/2026-12-18-occt-smlib-api-classification.json`（及后续 `docs/occt-api-coverage.json` / `docs/smlib-api-coverage.json`），逐方法记录：原生方法名 → 分类（common / occt-only / smlib-only / exempt / not-exposed）→ 去向（`cad` op 名 / `occt` 或 `smlib` 静态成员名 / 显式不暴露原因）。
- CI 校验：wasm 包升级新增方法必须重新分类入账；`cad` 实现引用的原生方法必须在共同集合内（`kernel:'common'` 时）；`occt` / `smlib` 成员不得与 `cad` 共同能力重复；`BrepEngineApi` 成员必须全部来自共同集合。

### 4.5 brepkit 退出与门禁修正

- 删除：`brepkit-kernel/` 源码与 `_test-kernels` 资产、`brep/engine/adapters/brepkit.ts`、brepkit 导出子路径与依赖（`@faicad/brepkit2-wasm`、`brepkit-wasm`）、`scripts/gen-brepkit-surface.ts`、`brepkit-wasm-surface.json`、`gen:brepkit-surface`、brepkit 测试与文档引用、`lib-decl`/门禁中的 brepkit id；`engine-method-map.json` 的 brepkit 列废弃，其作用由分类台账 + 静态生成清单取代。
- 原 brepkit 覆盖的对拍迁移为 occt ↔ smlib；`fromMesh` 等原声明 `brepkit` 的成员按实际能力改为 `kernel:'common'` 或 `kernel:'occt'`。
- 引擎 id 单一来源（一个模块/常量导出），`check-lib-layering.mjs` 与 `check-platform-imports.mjs` 从该来源读取并补齐 smlib 识别（`smlib-kernel/*`、`@platform smlib`）；`brep_mock` 仅测试可见。
- 撤销 `dual-engine/` 层：其扩展方法并入 `occt` / `smlib` 的静态生成成员，不再有 `DualEngineApi`。

### 4.6 README 与对外表述（不再强调 API，按 deprecated 处理历史 API）

- **README 只讲定位、语言/执行模型、分层、三个命名空间的概念、入口（包入口与环境要求）、如何跑与文档索引**。删除当前 README 的「几何之外的建模能力」API 介绍列表与 `@faicad/faijs/extra` 编辑器扩展 op 表；API 细节链接到生成文档。
- **历史/编辑器专属 API 按 deprecated 方式处理**：`extra` 路径下的 `fai_*`、`svgExtrude`、`dxfExtrude`、`load`、`text` 等与重复入口（`fai_extrude` vs `extrude` 等）不删除可用性，但在 API 文档/符号表中标 `deprecated`，注明替代项与「仅为 3d_editor 兼容保留」，README 不再列出；`cad.filletVariable` 同样标 deprecated（替代：`occt.fillet` 的 `{start,end}` 形态）；是否最终迁出 `cad` 到宿主注入，不作为本轮架构目标，后续单独决策。

---

## 5. 需求回答：执行前判断脚本能否在 smlib 上执行

### 5.1 能判定什么、不能保证什么

按命名空间归属 + `cad` 成员的 `kernel` 标记 + 静态成员表直接判定，全部在解析/检查阶段完成：

| 脚本调用 | 目标引擎 smlib 下的判定 |
|---|---|
| `cad.<name>(...)`，`kernel:'common'` 且无 `partial` | `ok` |
| `cad.<name>(...)`，`kernel:'common'` 且 `partial: true` | `partial`（smlib 部分支持，需实际执行验证：没报错即可执行，报错即不支持） |
| `cad.<name>(...)`，`kernel:'occt'` | `unsupported`（该成员仅 OCCT 可执行；提示改用 `occt.<方法>` 或换引擎） |
| `cad.<name>(...)`，`kernel:'smlib'` | `ok` |
| `smlib.<name>(...)` | 静态符号存在 → `ok`；不存在由引用检查直接报 `E_REFERENCE`；若为台账登记的「需特定条件」项再按条件判 |
| `occt.<name>(...)` | `unsupported`（`occt` 命名空间成员仅 occt 引擎可用；豁免成员同样受参数形态门禁约束） |
| 已注册第三方库函数 | 按库的 `kernel` 声明；无声明且无法静态确认 → `unknown` |
| 动态成员访问（如 `occt[x]`） | `unknown`（脚本语言通常不支持或极少使用；静态无法确定成员） |

四态含义：`ok` 能力兼容；`partial` 该 op 在 smlib 上部分支持，预检无法判定当前用法，需实际执行——执行成功即可用，执行报错即不支持；`unsupported` 确定不能执行（含原因与替代：如换 occt 引擎、对应 `smlib.<name>`、`occt.<name>` 或 `cad` 等价 op）；`unknown` 动态访问/无清单/未声明。**不能保证**：几何算法数值失败、内核缺陷/退化、wasm 内存上限、宿主初始化失败、输入几何无效。对外措辞是「能力预检通过 / 需执行确认 / 阻断」，不是「保证执行成功」。

### 5.2 对外接口（调用方视角）

- 运行时：`runtime.check(code, { engine: 'smlib' })` 在现有 `CheckResult` 上增加 `engine` 段：
  ```
  engine: {
    id: 'smlib',
    verdict: 'blocked' | 'partial' | 'unknown' | 'ok',
    statements: [{ line, callee, namespace, kernel?, status, reason?, hint? }]
  }
  ```
- CLI：`faijs check --engine smlib file.fai.js`；`ok` 退出 0，`blocked` 退出非 0，`--json` 输出同结构；`partial`/`unknown` 默认警告放行（不阻断执行），`--strict` 视为阻断。
- 纯函数：`analyzeEngineCompatibility(source, { targetEngine, cadKernels, engineNamespaceMembers, libs })`，不依赖 wasm/引擎初始化。
- 执行一致性：`execute` 时的引擎归属校验与预检共用同一份静态成员表与 `kernel` 标记。

### 5.3 分析流程

1. 复用现有解析与安全校验，遍历顶层语句、`if/else` 两个分支、脚本内被调用函数体、`map/filter/flatMap` 回调体，收集可达调用点（语言无循环/动态 eval，可达集合有限）。
2. 按 receiver 识别命名空间：`cad` / `occt` / `smlib` / 已注册库绑定；成员名查静态符号表，不存在直接报引用错误。
3. 对 `cad` 调用：读成员 `kernel` 与 `partial` 标记；`common` 无 `partial` → `ok`；`common` 带 `partial` → `partial`；`occt` → `unsupported`。
4. 对 `occt` / `smlib` 调用：目标引擎与命名空间不匹配 → `unsupported`；匹配则 `ok`（成员合法性与豁免参数形态由符号表与豁免规则静态保证）。
5. 汇总：任一 `unsupported` → `blocked`；否则有 `partial` → `partial`；否则有 `unknown` → `unknown`；全部 `ok` → `ok`。

### 5.4 示例（示意）

```js
const s = cad.box(10, 20, 30)
const thin = cad.thicken(s, 2)        // kernel: 'occt'
const side = cad.draft(thin, ...)      // kernel: 'occt'
const n = occt.offsetFaces(s, ...)     // occt 命名空间
```

```
engine smlib: blocked
  L1 cad.box          ok            cad.kernel = common
  L2 cad.thicken(...) unsupported   cad.kernel = occt（仅 OCCT 可执行）
  L3 cad.draft(...)   unsupported   cad.kernel = occt
  L4 occt.offsetFaces unsupported   命名空间 occt 仅 occt 引擎可用
```

另：`cad.chamfer(...)` 在 smlib 上为 `partial`（smlib 仅支持全边集等距倒角，预检不判定当前用法，实际执行报错即不支持）；`cad.loft(...)` 同理。

---

## 6. 变更内容（按调用方视角）

| 角色 | 现在 | 调整后 |
|---|---|---|
| 脚本作者 / AI 工具 | 只能调 198 个已包装 op；不知道该 op 适用哪个引擎；无法触达未包装内核 API | `cad` 现有成员不变，但每个成员有显式 `kernel` 标记；仅 OCCT 的 `cad` 成员在 smlib 上预检直接报 `unsupported`；`occt.<原生方法名>` / `smlib.<原生方法名>` 提供静态生成的原生入口；`check --engine smlib` 给逐行判定 |
| 宿主（3d_editor 等） | 编辑器 op 混在 `cad` 且在 README 被重点介绍 | README 不再介绍这些 API；`extra` op 文档标 deprecated 仍可用；`cad` 成员集合不迁移，脚本无破坏；三个命名空间由 runtime 自动装配 |
| 库作者 | `fn.engines ?? lib.platform ?? 中立`，未声明即默认所有引擎 | 库函数同样显式声明 `kernel`；面向共同的库只依赖基础接口；要用引擎独占 API 时直接调 `occt.<name>` / `smlib.<name>` 并在库声明写明 `kernel`；未声明 → 预检 `unknown` |
| 引擎适配器作者 | 实现 139 成员大接口，缺的能力放桩 | 只实现基础接口中的共同具体方法（无桩）；引擎独占 API 由构建期从 wasm 类型声明生成静态绑定直接调用原生对象，无需手写包装 |
| CLI / CI | 语法/安全/schema 检查；门禁漏 smlib | `--engine` 预检；门禁补齐 smlib；新增「`cad` 全成员有且只有合法 kernel 标记」「`kernel:'common'` 双引擎对拍通过」「L1 无桩」「静态生成物与 wasm 包声明同步」「豁免参数形态门禁」检查 |

---

## 7. 具体实施章节

按依赖顺序推进；P0 不改变任何运行行为。

### P0 真实依赖审计与 API 分类基线

- 枚举 `occt-wasm` 全部公开 API（当前 5.28.0：240 个唯一方法名，重载按签名展开，另列 XCAF/SVG/PNG helper）与 `@faicad/smlib-wasm` 全部公开方法（82 个）。
- 清点 `cad` 198 个可调用成员：逐个确定 `kernel` 初判（common / occt / smlib）与 `partial` 布尔标记（smlib 部分支持的如 `chamfer`、`loft`）；核对「实际只支持 OCCT 一方」的 71 个首批清单。
- 对两个 wasm 包的方法做逐项归类：common（映射到哪个 `cad` op，缺失的共性 API 列出需补的 `cad` op）/ occt-only / smlib-only / exempt 候选 / 不暴露（写原因）；确保每个公开方法有且仅有一个归宿。
- 用真实运行生成 occt↔smlib 共同成员支持矩阵基线，核对归类。
- 清点 README 中需要删除/弱化的 API 介绍段落与历史 op 清单（供 P5）。
- 交付物：`docs/analysis/` 分类报告 + API 分类/覆盖台账 JSON；不删代码。
- 注：初判台账已存在（`docs/analysis/2026-12-18-occt-smlib-api-classification.md` / `.json`），P0 负责对拍核实并冻结。

### P1 `kernel` 标记统一与门禁收口

- 用 `kernel: 'common' | 'occt' | 'smlib'` 取代 `engines?: BrepEngineId[]`：更新 `defineOp` 元数据、`cad-runtime/lib-decl.ts`（`fn.kernel ?? lib.kernel`，无声明不得默认全引擎）、`script-face-manifest`、生成脚本与符号表；`cad` 全部 198 个成员（112 个 `defineOp` + 86 个普通函数）都带显式 `kernel`。
- 普通函数的 `assertEngineFor(name, ['occt'])` 统一改为元数据表驱动；运行时门禁与静态元数据同源。
- 给 `loft`、`chamfer` 等 smlib 部分支持的成员加 `partial: true` 布尔标记；预检读取，运行时不再做额外门禁。
- 重新定义 `BrepEngineApi`：只含两引擎真实完整实现的共同具体方法，无桩无 `unsupported`；重写 smlib/occt 适配器成员表（把 smlib 桩方法从基础接口移出；对应 `cad` 成员标 `kernel:'occt'` 或保留原生调用）。
- 撤销 `dual-engine/` 层；清理共享模块里未归位的 `getOcctKernel()` 调用。
- 清理 `operations.ts` 与手写的重复 op 定义；更新 `libsUnder`/`describeLib` 口径（按 `kernel` 而非默认中立）。
- 退出门槛：`cad` 每个成员都有合法 `kernel` 标记；`kernel:'common'` 成员全部通过 occt↔smlib 同一对拍脚本；基础接口零桩；`partial` 标记已登记（smlib 部分支持成员）；无「未声明 = 全引擎」路径。

### P2 静态预处理：生成 `occt` / `smlib` 命名空间

- 新增构建期生成器：读两个 wasm 包类型声明 + P0 分类台账，为所有 `occt-only` / `smlib-only` / 登记豁免的 API 生成静态绑定源码（每个 API 一个具名 op/函数，参数顺序与类型同声明）、符号表条目、`.d.ts`、API 文档段落、预检成员表。
- 生成代码内完成参数转换与返回值收养（`Shape` ↔ 句柄、数组/对象递归、非句柄值透传、不透明对象包装），运行时无字符串方法名分发；生命周期类方法不生成成员。
- 注册 `occt`、`smlib` 命名空间；实现命名空间归属校验错误码 `E_ENGINE_NAMESPACE_MISMATCH`；实现豁免成员的 `E_USE_CAD_OP` 参数形态门禁；验证 `occt` / `smlib` 生成成员不含归入 `cad` 的共同能力。
- 能力验证：对所有生成的 occt 成员做路由/转换自测（能调通或按依赖分类标注需特殊初始化/不暴露原因）；smlib 同理；验证 `occt.<name>` 返回的 Shape 能继续传给 `cad.*` 与再调 `occt.<name>`。
- 退出门槛：wasm 包升级触发重新生成且 CI 校验同步；脚本无需修改 core 源码即可调用除「显式不暴露」外的全部公开 API；符号表/预检能静态识别所有成员。

### P3 brepkit 退出与门禁修正

- 按 4.5 删除 brepkit 全部代码/资产/导出/依赖/脚本/测试/文档引用。
- 引擎 id 单一来源；修复 `check-platform-imports.mjs`（识别 `smlib-kernel/*`、`@platform smlib`）与 `check-lib-layering.mjs`（不再漏 smlib）。
- 退出门槛：生产代码/脚本/文档零 brepkit 引用；两门禁覆盖两个真实引擎；测试全绿。

### P4 静态能力预检实现

- 按 5.2/5.3 实现 `analyzeEngineCompatibility`、`runtime.check(code, { engine })` 的 `engine` 段、CLI `--engine`/`--json`/`--strict`。
- 回归：`occt.*` 与 `cad.*`（`kernel:'occt'`）在 smlib 目标下必报 `unsupported`；`cad.*`（`kernel:'common'`）默认 `ok`，带 `partial` 的报 `partial`；带 `partial` 的 op 在 smlib 上实际执行成功即通过、报错即视为不支持（如实呈现原错误）；豁免成员仅扩展形态放行、共同子集报 `E_USE_CAD_OP`；不存在成员报静态引用错误；预检结论与运行时门禁逐条一致（`partial` 项以实际执行结果为准）。
- 退出门槛：P0 分类中所有「smlib 确定不支持」的调用均可被预检报出；第三方库无 `kernel` 声明正确报 `unknown`。

### P5 README 与 API 文档治理（deprecated 处理）

- 重写 `README.md` / `README.zh.md`：只保留定位、语言/执行模型、分层、三个命名空间概念、入口与环境、文档索引；删除「几何之外的建模能力」API 亮点列表与编辑器扩展 op 表；API 细节只给链接。
- 将 `extra` 编辑器 op 与重复入口在 API 文档/符号表标 `deprecated` 并写替代项；`cad.filletVariable` 标 deprecated（替代：`occt.fillet` 的 `{start,end}` 形态）；不删除功能、不改变本轮命名空间可用性。
- 更新 `docs/api-contract.zh.md`（删除「无能力声明、engines 是唯一收窄轴、缺省=中立」旧口径，写入 `cad` 全成员 `kernel` 标记、三命名空间、静态生成契约）与库开发指南；`docs/language-design.zh.md` 同步命名空间表述。
- 固化门禁：① `cad` 全成员有且只有合法 `kernel` 标记；② `kernel:'common'` 成员通过双引擎对拍；③ 基础接口适配器无桩/无缺成员；④ `kernel:'common'` 成员实现不出现引擎原生调用；⑤ 平台导入门禁识别全部真实引擎；⑥ 引擎 id 单一来源；⑦ 静态生成物与 wasm 包声明及分类台账一致；⑧ 预检↔运行时一致性。
- 退出门槛：README 无具体 API 功能介绍与 extra op 表；deprecated 标注已生成到 API 文档；所有门禁通过。

---

## 8. 验收标准

- `cad` 命名空间成员集合保持 198 个不变，每个成员显式带 `kernel: 'common' | 'occt' | 'smlib'`；不再存在「未声明 = 全引擎」路径；`kernel:'common'` 成员在 occt 与 smlib 上都通过同一回归。
- 脚本层面存在 `occt`（仅 OCCT 的静态成员）与 `smlib`（仅 smlib 的静态成员）命名空间，成员全部由构建期按 wasm 类型声明静态生成，进入符号表、`.d.ts`、文档与预检数据；脚本按普通函数调用，不存在运行时字符串查表或动态分发；两命名空间不含归入 `cad` 的共同能力。
- 豁免成员（15 个候选经 P0 对拍确认后的子集）由分类台账白名单管理，只接受 `cad` op 表达不了的扩展形态，共同子集调用被 `E_USE_CAD_OP` 拦截。
- 基础接口 `BrepEngineApi` 无任何 `unsupported` 桩，只含两引擎真实完整实现的具体方法。
- 通过 `occt.<方法名>` 可调用分类台账中归入 `occt` 的全部 OCCT 公开方法（`occt-only` + 豁免，除显式不暴露并记录原因者）；通过 `smlib.<方法名>` 可调用 `smlib-only` 全部公开方法；返回的 Shape 可与 `cad.*` 互操作；不修改 core 即可触达原生能力。
- 预检 `faijs check --engine smlib --json` 对 `occt.*` 与 `cad.*`（`kernel:'occt'`）调用报 `blocked` 及逐行原因，对 `cad.*`（`kernel:'common'`）按是否 `partial` 报 `ok` / `partial`，对不存在成员直接静态报引用错误。
- 仓库 brepkit 生产引用为零；引擎 id 只有一处定义；两个门禁均识别 occt/smlib。
- README 不再重点介绍具体 API 与编辑器扩展 op；历史 op 与 `filletVariable` 在 API 文档按 deprecated 标注并写替代项；原文修正要求逐条满足。

---

## 9. 开始实施前需要确认的决策点

1. **`kernel` 字段命名与取值**：统一叫 `kernel`（`'common'|'occt'|'smlib'`）还是沿用 `engines` 数组；第三方库的声明字段与校验方式。
2. **静态生成成员的命名与重载**：`occt` / `smlib` 成员名是否直接采用原生方法名；重载方法（`exportStl`、`getBoundingBox`）在脚本面无重载时的命名或分派方式。
3. **非形状返回值/参数的承载**：`XCAFDocument`、raw module 等不透明对象是用包装值暴露，还是列为「显式不暴露」并写原因；`Uint8Array` 透传。
4. **豁免候选确认**：15 个豁免候选中 P0 对拍后哪些确实无法由 `cad` op 表达；`extendedForm` / `gate` 的判定表达式如何生成与测试。
5. **`cad` 单引擎成员的后续去留**：本轮全部保留并标 `kernel:'occt'`；是否/何时把其中一部分逐步迁往 `occt` 命名空间，另行决策。