# 结构复合体（`{kind:'compound', children}`）改名分析：把 `compound` 还给 OCCT

- **日期**：2026-12-16
- **类型**：术语/命名与重构分析（**尚未改代码**）
- **基线**：`faijs` 提交 `824d6c2e`（工作区只有同日两份未跟踪的方案文档）
- **关联**：`docs/plans/2026-12-16-profile-nurbs-and-compound-export-fix-plan.md`（该文里的"结构 compound / 结构复合体 / `CompoundShape`"若按本文改名，将在实施时同步换成新名）
- **问题**：faijs 上层的结构壳 `{ kind: 'compound', children }` 与 OCCT 内核的 `TopoDS_Compound` / `ShapeKind 'compound'` 重名，容易混淆；能否改名、怎么改合适。

---

## §1 结论

1. **能改，而且应该改。** 冲突是真实的结构性冲突：当前 `'compound'` 这个字符串同时承担了"OCCT 拓扑档位"和"faijs 结构壳标记"两种完全不同的语义，且代码里已经出现靠 `children` 字段是否存在来二次消歧的分支（`shape-kind.ts:174-188`、`runtime.ts:2134`），注释也不得不反复写"结构 compound / 内核 compound"。
2. **项目里早有同样的判断**：`docs/plans/2026-09/2026-09-24-script-face-gap-exposure-plan.md:416-426` 已经指出「`'compound'` 这个值已被占用，且占它的类型无载荷……想表达『几何复合体』时无值可用」，并给出了目标态：「结构壳另起 `'group'`，把 `'compound'` 让给几何复合体」。当时因没有真读者而没有立项；现在导出修复要新增消费点，正是清理它的合适时机。
3. **推荐目标名：`container` / `ContainerShape` / `kind: 'container'`**（中文继续叫"结构容器 / 结构壳"）。理由：它覆盖该结构的**全部三类生产者**——`cad.group`、`cad.assembly`、以及多零件 `cad.load` / 3MF 装配层级导入；不绑定其中任何一个 op，也不与 OCCT/CAD 术语撞车。历史方案提的 `group` 是次选（见 §5 对比：assembly 与多零件 load 的 `shape.kind` 也叫 `'group'` 会略别扭）。
4. **只改结构壳这一族，OCCT 的 `'compound'` 全部不动**：`ShapeKind 'compound'`、`kindOfHandle`、`cad.compound({members})`（几何复合体 op）、`cad.isCompound(shape)`（OCCT 谓词）、布尔/拓扑/STEP 内核里的 compound 字符串都保留原义。改名后形成清晰分工：

   | 概念 | 标记 / 入口 | 归属 |
   |---|---|---|
   | OCCT 拓扑档位 compound | `ShapeKind 'compound'`、`kindOfHandle`、内核 `shapeType()` | OCCT 事实 |
   | 几何复合体（TopoDS_Compound 句柄 + 合并 mesh） | `cad.compound({members})` → `Shape`（`kind:'solid'`） | OCCT 几何 op |
   | **结构容器（无几何、无 mesh、无句柄）** | **`ContainerShape`、`kind:'container'`、`cad.group` / `cad.assembly` / 多零件 `load`** | **faijs 上层** |

5. **不能全局替换**：全仓 `'compound'` 里大部分是 OCCT 合法用法（见 §2、§4）。改名要按"符号表 + 双兼容 + 协议分阶段"推进，具体见 §6–§8。

---

## §2 现在到底有几种 "compound"

| # | 概念 | 运行时/源码形态 | 生产者 | 结论 |
|---|---|---|---|---|
| A | **OCCT 拓扑档位 compound** | 句柄的 `shapeType()` 返回 `'compound'`；`ShapeKind` 八档之一（`shape-kind.ts:34-47`）；`fromBrep` 拿到这种句柄时把 Shape 落成 `solid(mesh)`（`shape.ts:161-168`），即 Shape 的 `kind` 字段是 `'solid'`（实测几何 compound 如此） | `makeCompound`、`union` 多实体、导入装配等 | **保留**。这是 OCCT `TopAbs_COMPOUND` 的直译 |
| B | **几何复合体 op `cad.compound({members})`** | `api/compound-geom.ts:83-122`：取成员句柄 → `kernel.makeCompound` → `solidToShape` 三角化 → `fromBrep`；返回普通 `Shape`（`kind:'solid'`，带 `positions/indices` 与 BREP 句柄）。可导出 STL/STEP/3MF、可进后续 op | 脚本/库调用 `cad.compound` | **保留 op 名**。它产出的就是 OCCT compound，名副其实；只需把注释里"不是编辑器 group"写清楚 |
| C | **结构容器（本文主角）** | `{ kind: 'compound', children: Shape[], meta? }`，**无 `positions/indices`、无句柄、不 extends Shape**；`CompoundShape`（`shape.ts:50-56`） | ① `cad.group`（`extra/ops/compound.ts:242-259`）<br>② `cad.assembly`（同文件 `285+`，带 AssemblyBehavior 约束/求解）<br>③ 多零件 `cad.load`（`extra/ops/load.ts:205` 返回 `compound(children)`）<br>④ 3MF 装配层级导入（`packages/mesh/src/mesh/io.ts:272,276,287` 直接写字面量） | **改名为 `container`** |
| D | **由 C 派生的协议/命名词汇** | `ExecutionResult.compounds` / `compoundNames`（`runtime.ts:249-255`）；terminal `VarKind 'compound'`（`lang/types.ts:60`、`runtime.ts:2318`）；`isCompoundLike`、`resolveCompoundMember`、`replaceCompoundMember`、SDK 导出的 `compound`/`isCompound`/`CompoundShape` | runtime / core 对外导出 | **随 C 改**（分阶段、带兼容别名；见 §7） |
| E | **mesh 命名空间的 `cad_mesh.compound`** | `packages/mesh/src/mesh-ns/index.ts:219-224`：合并多个 `MeshShape` 的载荷，产出 `kind:'mesh'` 的普通网格（不是结构容器） | mesh 面 | **不动**（mesh 领域自己的 op；与 OCCT 无冲突）。仅记录为"同词异域"，避免实施时误伤 |

**关键事实**：A/B 的 `'compound'` 是几何/内核语义；C/D 的 `'compound'` 是 faijs 结构语义。用户感到的混淆来自 C/D 借用了 A 的词。本次改 C/D。

---

## §3 结构壳（C）的全量分布盘点

### 3.1 定义、守卫与构造（`packages/core/src/shape.ts`）

| 行 | 现符号/实现 | 性质 |
|---|---|---|
| 50-56 | `interface CompoundShape { kind: 'compound'; children: Shape[]; meta?: ShapeMeta }` | 结构类型（公开导出：sdk、api barrel、`@faicad/faijs/shape`） |
| 95 | `StdShape = SolidShape | FaceShape | WireShape | EdgeShape | CompoundShape` | 公开联合类型 |
| 274-287 | `compound(children)` 构造器：`{ kind:'compound', children }`，`created.add` + `attachMetaMethods` | 结构构造器（sdk 以 `compound` 名导出！与 `cad.compound` 几何 op 同名不同物，是混淆的另一处） |
| 295-297 | `isShape(v)`：`created` WeakSet 严格判定 | 通用 |
| 305-307 | `isCompound(v)`：`isShape && kind==='compound'`（严格） | sdk 导出；与 `cad.isCompound`（OCCT 谓词，`api/shape-type/index.ts:152`）同名不同物——**第二处同名冲突** |
| 316-320 | `isCompoundLike(v)`：鸭子判定 `kind==='compound' && Array.isArray(children)`（不要求登记） | `browser.ts:107` 导出给宿主；引擎内部终端/消费判定全用它 |
| 334-344 | `resolveCompoundMember(input, partIndex, callee)` | `chamfer`/`fillet`/`fai_extrude`/`fai_drill`/`fai_drill_tapper` 的 `partIndex` 选成员入口 |
| 356-362 | `replaceCompoundMember(input, partIndex, replacement)` | 消费 op 改单成员后 `compound(children)` 回写 |

注意：`shape.ts:163` 的 `kind === 'solid' || kind === 'compsolid' || kind === 'compound'` **是 A（内核档位）**，不属于 C，不能跟着改。

### 3.2 判定与分类（`packages/core/src/shape-kind.ts`）

- `ShapeKind` / `SHAPE_KINDS`（34-47）：八档 OCCT 拓扑类型，含 `'compound'`（A）。
- `LEGACY_KIND`（49-53）：`curve→wire`、`shape2d→face`；`resolveSnapshot`（151-157）把快照 `kind` 当拓扑档位读。结构壳没有句柄没有槽，`getShapeKind(结构壳)` 目前就是靠快照 `'compound'` 落回档位 `'compound'`。
- `isVolumetric`（164-190）：`k === 'compound'` 时看 `children` 是否全成员体积型（结构壳）；无 `children` 则探句柄子实体数（内核 compound）。**这就是靠 `children` 消歧的核心分支**。
- `displayChannel`（222-225）：非 1D 一律 `'mesh'`。

### 3.3 生产者

| 位置 | 说明 |
|---|---|
| `extra/ops/compound.ts:242-259` `group()` | `makeCompound(members)`（`shape.ts` 的 `compound as makeCompound`）+ `ensureSlot(c).behavior = {kind:'group', memberNames, …}` |
| `extra/ops/compound.ts:285+` `assembly()` | 同上构造 + `behavior.kind='assembly'` + 约束/joints/solver |
| `extra/ops/load.ts:31,205` | 多零件导入 `return compound(children)`；无 behavior（匿名容器） |
| `packages/mesh/src/mesh/io.ts:272,276,287` | 3MF `<components>` 层级重建：**绕过构造器直接写 `{ kind: 'compound', children }` 字面量**（跨包生产者；注释 253-256 明说 `children` 类型非递归、运行时靠 `isCompoundLike` 消费） |
| `runtime.ts:2318` | terminal 判定：`isCompoundLike(v) ? { ...t, kind:'compound' } : t`（D：VarKind） |

### 3.4 消费者（core 内）

- **runtime / 执行器**：`cad-runtime/runtime.ts`（导入 87；`outputs` 类型 203；`compounds`/`compoundNames` 246-255、1970-1995、2269-2270；`isCompoundLike` 分支 1788、1879、1978-1986、2038-2047、2134-2147、2175、2318、2346、2401、2541-2543；`getCachedOutput` 2793、2823、2837；`buildCompoundBrepTopology` 3184）；`cad-runtime/direct-executor.ts:42,1042-1090,1252-1262`（装配变换/运动学对 `compound.children` 原地烘焙；`isCompoundLike` 收集 shape 变量）。
- **序列化/导出遍历**：`api/internal/export-members.ts:29-30,74-91,126-158`（`exportMembersOf` 平铺、`exportTreeOf` 递归树；`pmiOfShape`）；`api/export-step.ts:32,119,172-204`；`api/export-3mf.ts:37,113-119`；即将新增的 `api/export-stl.ts` 结构壳分支（见关联方案 §3.4）。
- **几何 op 的成员解包/回写**：`api/chamfer.ts:32,439-445`；`api/fillet.ts:26,287-290`；`extra/ops/fai_extrude.ts:11,69-71`；`extra/ops/fai_drill.ts:30,695-707`；`extra/ops/fai_drill_tapper.ts:30,183-192`（使用 `resolveCompoundMember`/`replaceCompoundMember`；其中随 `partIndex` 回写的产物仍是结构容器）。
- **几何 compound op 的入参校验**：`api/compound-geom.ts:20,28-29,44,84,95`（结构壳不是 BREP 链成员，被 `isCompoundLike` 判掉后整体抛 `E_BREP_UNSUPPORTED`）。
- **视图**：`api/view/view-parts.ts:6,18,28-29,59`（`ShapeLike = Shape | CompoundShape`，递归展开、引用去重；注释直接叫"容器"）。
- **其他**：`runtime-state.ts:375,393-462,1095`（装配 transform/kinematics 注册表的 `compound` 形参）；`brep/brep-topology.ts:128-145` `buildCompoundTopologyRuntime(children)`（多零件 load 的合并拓扑）；`extra/ops/compound.ts:19,115,133,175,193`（`AssemblyBehavior.compound`、`GroupCallArgs`）。
- **只在错误文案/注释出现**：`node-host/cli.ts:906-910`（`getShapeKind(shape) === 'compound'` 放行容器）、`define-op.ts:550` 等。

### 3.5 对外契约面（改名的主要风险区）

| 契约 | 现状 | 谁依赖 | 兼容策略 |
|---|---|---|---|
| `@faicad/faijs/sdk` 导出（`sdk.ts:23-41`） | `compound`（结构构造器）、`isCompound`（严格结构守卫）、类型 `CompoundShape` | 第三方库作者（仓内无外部库使用，但这是公开面） | 新增 `container`/`isContainer`/`ContainerShape`；旧名保留 `@deprecated` 别名 |
| `@faicad/faijs/api` 桶（`api/index.ts:108,114-116`） | `compound`（几何 op，来自 compound-geom）、`compound as structCompound`（结构构造器）、`solid,isShape,isCompound`（结构严格守卫）、类型 `CompoundShape` | 库/宿主 TS 消费 | 同上；`structCompound` 改名 `container`/`makeContainer`，旧名别名 |
| `@faicad/faijs/browser`（`browser.ts:106-107`） | `isCompoundLike`（给宿主的结构判定） | 宿主（editor/weapp 等） | 导出 `isContainerLike`；旧名保留别名 |
| `@faicad/faijs/shape` 子路径 | 构造器/守卫/类型全部可见 | `packages/mesh`（`import type { CompoundShape }`）、测试、外部 | 同 sdk，别名保留 |
| **ExecutionResult 协议**（`runtime.ts:203,246-255`；契约文档 `docs/api-contract.md:400-407`） | `outputs: Map<PartName, Shape \| CompoundShape>`；`compounds?: Map<PartName, PartName[]>`；`compoundNames?: Map<PartName,string>` | `3d_editor`、weapp/宿主、`fai_run.mjs` 类脚本、tests | 阶段 2：新增 `containers` / `containerNames`，与旧字段**双发同一 Map**；旧字段标 deprecated，下个大版本移除 |
| **terminal `kind`（VarKind）** | `lang/types.ts:60` `'shape' \| 'compound' \| 'value'`；`runtime.ts:2318` 写 `'compound'`；`api-contract.md:156` 文档化 | 宿主画布/终端渲染（外部仓）、仓内 `after-statement.test.ts:167,192`、`consume-2d-hidden.test.ts:141` 正则 | 阶段 2：值改为 `'container'`，**必须与宿主同步**（单值字段无法双发；可在过渡期宿主两值都认） |
| **3MF 装配导入产物** | `packages/mesh/src/mesh/io.ts:272,276,287` 原始字面量 `kind:'compound'`，`ImportModel.assembly` / `load` 结果直接进 runtime | core runtime、exportModel 测试、mesh 测试 | 阶段 1：产出改为 `kind:'container'`；守卫同时认旧值，跨包版本错配仍可工作 |
| 文档契约 | `docs/api-contract.md:147,156,265,272,400,407,623` 及 `.zh.md` 对应行；`docs/ops-api-inventory*.md:2424-2475`；`packages/core/src/api/api.d.ts:65`（几何 op 注释，点名"NOT the editor group"） | 人/生成脚本 | 阶段 1–2 同步改；`api-contract.zh/en` 成对改 |
| 脚本面 / DSL | `cad.group`、`cad.assembly`、`cad.compound`、`cad.isCompound`（OCCT 谓词）、`cad.load` | 用户脚本 | **均不改名**（只改注释/文档措辞）；`.fai.js` 无结构 `kind` 字面量 |

### 3.6 依赖旧 `kind:'compound'` 的测试（阶段 1 需要同步改的钉子）

- core：`test/shape.test.ts:27-28`（`isCompoundLike` / `isCompound` 字面量）；`test/shape-kind.test.ts:130-134`（结构 compound 体积型）；`test/cad-runtime/after-statement.test.ts:167,192,217`（terminal kind）；`test/brep/export/export-model.test.ts:426,443,450`（3MF 导入根节点 + 手写字面量）；`test/api/load-step-compound-chamfer.brepkit.test.ts:93`、`test/api/load-step-parametric-edit.test.ts:137,198`（多零件 load / 回写仍是结构壳）；`test/extra/ops/fai-drill-tapper.test.ts`、`test/api/view/view-parts.test.ts`、`test/api/compound-geom.test.ts`（import 旧符号）。
- mesh：`test/api/load-file-param.test.ts:185`、`test/api/load-multipart.test.ts:136,235`（`kind === 'compound'` → `'container'`）。
- 其他包：`packages/tests/faijs/consume/consume-2d-hidden.test.ts:141`（若阶段 2 改 VarKind 则正则 `solid|compound` → `solid|container`）。

---

## §4 为什么不能直接全局替换：陷阱清单

1. **同名不同义的 `'compound'` 混在同一文件甚至相邻行**。例如 `shape.ts:163`（内核档位，保留）与 `shape.ts:284/306/318`（结构，改）；`shape-kind.ts:86-87`（内核映射，保留）与 `resolveSnapshot` 需要新增结构映射；`api/compound-geom.ts` 本身是几何 op（保留），它 import 的是结构守卫 `isCompoundLike`（改）。必须按符号改，不能按字符串替换。
2. **`getShapeKind` 兜底陷阱（最容易改出隐性 bug 的点）**。`resolveSnapshot`（`shape-kind.ts:151-157`）把不在 `SHAPE_KINDS` 的 `kind` 字符串一律当 `'solid'`（体积型，`VOLUMETRIC` 含 solid）。结构壳把 `kind` 改 `'container'` 后若不处理，`getShapeKind(空 group)` 会变 `'solid'`，进而：
   - `isVolumetric(空 group)` → `true`（违反"空组算否"的既有口径 `shape-kind.ts:166` 与 `shape-kind.test.ts:133`）；
   - R6/R7 隐藏判定、CLI 2D 过滤、`runtime.ts:2092-2093`（`kind0 !== 'compound' && !isVolumetric(v0)` 早退）全部走错；
   - `define-op.ts:550` / `extrude.ts:415` 的错误文案报成 `solid`。
   **对策**：在 `resolveSnapshot` 里加兼容别名映射 `container → 'compound'`（与 `LEGACY_KIND` 同构；`ShapeKind` 仍是 OCCT 八档，不增档位），并保留 `isVolumetric` 的 `k==='compound'` + `children` 分支；同时 `getShapeKind` 的注释补一句"结构容器在拓扑上归为 compound（多形状容器），其对象自身标记为 container"。
3. **跨包原始字面量生产者**：`packages/mesh/src/mesh/io.ts:272,276,287` 不经 core 构造器、直接写对象字面量。只改 core 不改 mesh，3MF 装配导入会继续产旧值；只改 mesh 而 core 守卫不兼容旧值，版本错配/旧缓存就会识别失败。**两边同步 + 守卫双认**才稳。另注意该处 `children` 类型为非递归 `Shape[]` + 收窄断言（253-256 注释），改名时不要把"顺手改递归类型"和机械改名混在一起（见 §9 D4）。
4. **对外协议面（仓外宿主）无法在本仓验证**：terminal `kind`、`ExecutionResult.compounds`、`browser.ts` 的 `isCompoundLike`、`@faicad/faijs/shape` 的 `kind` 字段都可能被 `3d_editor` / weapp 等直接比较。（`runtime.ts:252`、`shape.ts:278` 注释提到 `WireCompound` 协议在别的仓。）仓内 tests 只能覆盖本仓；**必须在实施前拿到宿主侧引用清单或采用兼容期**（双发字段、旧名导出别名、守卫双认）。
5. **公共导出兼容**：`sdk.ts` / `api/index.ts` / `browser.ts` / `@faicad/faijs/shape` 的旧符号不能直接删；用 `@deprecated` 别名过渡。特别注意 `sdk.isCompound`（结构严格）与 `cad.isCompound`（OCCT 谓词）**现在就是同名不同物**，把结构方改成 `isContainer` 正好拆雷。
6. **`cad.compound` 与 sdk `compound` 目前同名不同物**：脚本面 `cad.compound({members})` 是几何复合体；SDK 的 `compound(children)` 是结构壳构造器；`api/index.ts` 还用 `structCompound` 别名区分。结构构造器改为 `container` 后三处消失歧义。
7. **文档/代码生成物**：`ops-api-inventory` 等可能是由 JSDoc 生成的产物，`extra/ops/compound.ts` 的 JSDoc 改了要跑生成脚本；`api-contract.zh/en` 需成对更新；历史 `docs/plans/2026-08..*` 是历史记录，不改（只改现行契约与本文关联的两份方案）。
8. **`getShapeKind` 缓存**：`kindCache` WeakMap 以对象为键；形状不可变，改名不涉及缓存失效问题（对象构造时就是新 kind，解析一次即稳）。无需处理。

---

## §5 候选命名对比

| 候选（kind / 类型） | 语义贴合度 | 冲突/歧义 | 迁移成本 | 评价 |
|---|---|---|---|---|
| **`container` / `ContainerShape`**（推荐） | 高：`group`/`assembly`/多零件 `load`/3MF 层级都是"装 child 的容器"；与 `view-parts.ts` 现有注释"容器（CompoundShape）"一致 | 与 OCCT/CAD 无撞车；与 `behavior.kind='group'\|'assembly'` 无重叠 | 引号内改动集中在 core + mesh + 测试/别名 | **首选**。中性、覆盖全部生产者、不预设语义 |
| `group` / `GroupShape`（历史方案提议） | 中高：与 `cad.group` 对齐；但 `cad.assembly` 与多零件 `load` 的 `shape.kind` 也叫 `'group'`，而它们 `behavior.kind` 是 `'assembly'`/无，读起来别扭 | 与 `behavior.kind='group'` 同值不同层，易再次混淆；`group()` 构造器名与 `extra/ops/compound.ts` 的 `group` op 需别名避开 | 同左 | 次选；若社区/历史偏好优先可用 |
| `collection` / `CollectionShape` | 中：也中性 | 偏抽象，项目内无先例用词 | 同左 | 可接受但不如 container 直观 |
| `assembly` / `AssemblyShape` | 低：group 不是装配 | 与 3MF/STEP 的 assembly 术语及 `behavior.kind='assembly'` 三重叠加 | 同左 | 否决 |
| `composite` / `CompositeShape`、`cluster`、`bundle`、`node`、`tree` | 低~中 | composite 易与 compsolid/复合曲线混；node/tree 像场景图 | — | 否决 |
| `structuralCompound` / `structCompound` | 低：只是给 compound 加前缀 | 仍含 compound，与 TopoDS_Compound 的混淆未消 | 小 | 否决（只治标） |
| 不改名，仅靠注释/类型别名 | — | 混淆保留；`getShapeKind` 等仍靠 children 消歧 | 零 | 不推荐（`sdk.isCompound` vs `cad.isCompound` 的同名冲突仍在） |

**定名建议**：`kind: 'container'`、`ContainerShape`、`container(children)`、`isContainer`、`isContainerLike`、`resolveContainerMember`、`replaceContainerMember`、`ContainerBehavior` 相关注释统一用"结构容器"。中文文档可写"结构容器（ContainerShape，原 CompoundShape）"。

---

## §6 目标命名映射表

### 6.1 要改的（结构语义）

| 现名 | 新名 | 位置/备注 |
|---|---|---|
| `CompoundShape`（接口） | `ContainerShape` | `shape.ts:50-56`；`StdShape` 联合同步；类型导出加 `@deprecated type CompoundShape = ContainerShape` 别名 |
| `kind: 'compound'`（结构壳对象上的值） | `kind: 'container'` | `shape.ts:52,284`；常量可定义 `export const CONTAINER_KIND = 'container' as const` 供守卫/生产者共用 |
| `compound(children)`（shape.ts 构造器） | `container(children)` | 旧函数名保留 `@deprecated` 别名 `export const compound = container`（注意与几何 op 分属不同模块，不冲突） |
| `isCompound(v)`（结构严格） | `isContainer(v)` | `shape.ts:305-307`；旧名 deprecated 别名；sdk 同步 |
| `isCompoundLike(v)` | `isContainerLike(v)` | `shape.ts:316-320`；鸭子判定接受 `kind==='container'` 或旧 `kind==='compound'`（仅当 `Array.isArray(children)`）；旧名 deprecated 别名；browser.ts 双导出 |
| `resolveCompoundMember` | `resolveContainerMember` | `shape.ts:334-344`；旧名别名 |
| `replaceCompoundMember` | `replaceContainerMember` | `shape.ts:356-362`；旧名别名 |
| `extra/ops/compound.ts`（文件名） | `extra/ops/grouping.ts`（或 `structure.ts`） | 纯内部模块；导出 `group`/`assembly`/`AssemblyBehavior` 等名字不变；更新 `runtime.ts:90` 等 import。若不想动文件名可暂缓（低收益） |
| `AssemblyBehavior.compound` 字段、`runtime-state` 注册表里的 `compound` 形参 | `container` / `owner` | 内部字段，随实现顺手改（`extra/ops/compound.ts:133`、`runtime-state.ts:375-462`） |
| `ExecutionResult.compounds` / `compoundNames` | `containers` / `containerNames`（**双发过渡**） | `runtime.ts:249-255,1970-1995,2269-2270`；旧字段保留同一 Map 引用，标 `@deprecated` |
| `VarKind 'compound'`（terminal.kind） | `'container'`（**需宿主同步**） | `lang/types.ts:60`；`runtime.ts:2318`；API contract 文档 |
| runtime 内部 `direct:compound:<name>` 缓存键、`buildCompoundBrepTopology`、局部变量 `compounds` | `direct:container:`、`buildContainerBrepTopology` 等 | 内部，无外部依赖 |
| mesh io 字面量 `kind:'compound'` | `kind:'container'` | `packages/mesh/src/mesh/io.ts:272,276,287`；类型 import 改 `ContainerShape` |
| `docs/api-contract*.md`、`docs/ops-api-inventory*.md`、`packages/core/src/api/api.d.ts` 注释 | 用新术语 | 同步；历史 plans 不改 |

### 6.2 明确不动的（OCCT / 几何语义）

- `ShapeKind` 八档里的 `'compound'`、`SHAPE_KINDS`、`toShapeKind('compound')`（`shape-kind.ts:42,46,86-87`）。
- `kindOfHandle`、`fromBrep` 的 `kind === ... || kind === 'compound'`（`shape.ts:163`）。
- `cad.compound({members})` / `api/compound-geom.ts` 全部 op 名、内核 `makeCompound`、`solidToShape`、`mergeMeshes`。
- `cad.isCompound(shape)` OCCT 谓词（`api/shape-type/index.ts:142-153`、`api/api-namespace.ts:64,231`）。
- `brep/`、`occt-kernel/`、`brepkit-kernel/`、`smlib-kernel/`、`step/`、`api/internal/boolean-*.ts`、`api/export-step.ts` 内核路径里所有 OCCT compound 字符串。
- `brep/brep-utils.ts` 的 `isCompoundHandle` / `getSolids`（句柄级）。
- `cad.group`、`cad.assembly`、`cad.load` 的 DSL op 名（脚本兼容）。
- `cad_mesh.compound`（`packages/mesh/src/mesh-ns/index.ts:223`，mesh 域独立 op）。
- `getShapeKind(容器)` 的返回值 `'compound'`（拓扑归类），以及 `isVolumetric` 的 `k === 'compound'` 分支（只需确保 `resolveSnapshot` 把 `'container'` 别名到 `'compound'`；`children` 判定自动继续生效）。

### 6.3 兼容别名（阶段 1 同时提供，阶段 3 再评估移除）

```ts
// shape.ts 目标形态（示意）
export const CONTAINER_KIND = 'container' as const
export interface ContainerShape { kind: typeof CONTAINER_KIND; children: Shape[]; meta?: ShapeMeta }

export function container(children: Shape[]): ContainerShape { … }        // 产新标记
export const compound = container                                        // @deprecated 旧名别名
export function isContainer(v: unknown): v is ContainerShape { … }       // 严格：WeakSet + 标记为 container（旧对象同运行期不会出现）
export const isCompound = isContainer                                   // @deprecated
export function isContainerLike(v: unknown): v is ContainerShape {
  if (!v || typeof v !== 'object') return false
  const k = (v as { kind?: string }).kind
  return (k === CONTAINER_KIND || k === 'compound') && Array.isArray((v as { children?: unknown }).children)
}
export const isCompoundLike = isContainerLike                            // @deprecated（browser.ts 同步导出两名字）
export function resolveContainerMember(...) { … }
export const resolveCompoundMember = resolveContainerMember              // @deprecated
export function replaceContainerMember(...) { … }
export const replaceCompoundMember = replaceContainerMember              // @deprecated
```

`shape-kind.ts` 的目标改动（一处即可）：

```ts
const LEGACY_KIND: Readonly<Record<string, ShapeKind>> = {
  curve: 'wire',
  shape2d: 'face',
  container: 'compound',   // 结构容器 = 多形状容器，拓扑档位归 compound（不是新增档位）
}
```

这样 `runtime.ts:2092-2093`、`node-host/cli.ts:910`、`isVolumetric`、`displayChannel` 无需改判定即可继续正确；测试 `shape-kind.test.ts` 增补一条"`getShapeKind(container([...])) === 'compound'`、`isVolumetric` 仍按 children 推导"。

---

## §7 分阶段迁移方案

**原则**：结构语义改干净；OCCT 语义零改动；对外契约先兼容后收紧；每一阶段独立可回滚。

### 阶段 1（核心改名 + 兼容壳，单 PR 可评审）

1. `shape.ts`：按 §6.3 引入 `ContainerShape` / `CONTAINER_KIND` / `container()` / `isContainer` / `isContainerLike` / `resolveContainerMember` / `replaceContainerMember`；旧符号保留 `@deprecated` 别名；`StdShape` 用新类型；注释统一"结构容器"。
2. `shape-kind.ts`：`LEGACY_KIND` 加 `container: 'compound'`；更新 164-166 注释（"结构容器（ContainerShape，children）… 内核 compound（无 children）…"）；`ShapeKind` 八档不动。
3. 生产者：`extra/ops/compound.ts`（group/assembly）与 `extra/ops/load.ts` 改调 `container`；`kind` 断言改 `'container'`，JSDoc 里 `kind='compound'` 改 `kind='container'`；`packages/mesh/src/mesh/io.ts` 三处字面量改 `container` 并更新类型 import（不动递归类型）。
4. 消费者：机械替换为新符号——`cad-runtime/runtime.ts`、`cad-runtime/direct-executor.ts`、`runtime-state.ts`、`api/internal/export-members.ts`、`api/export-step.ts`、`api/export-3mf.ts`（后续 `export-stl.ts` 直接用新名）、`api/chamfer.ts`、`api/fillet.ts`、`extra/ops/fai_extrude.ts`、`fai_drill.ts`、`fai_drill_tapper.ts`、`api/compound-geom.ts`（只改它 import 的结构守卫与注释）、`api/view/view-parts.ts`、`brep/brep-topology.ts` 注释/局部命名（函数 `buildCompoundTopologyRuntime` 建议同步改 `buildContainerTopologyRuntime`）。
5. 导出面：`sdk.ts`、`api/index.ts`、`browser.ts` 新增名字并保留旧别名（`@deprecated`）。`api/index.ts` 建议：`export { container as structContainer } from '../shape'` 与 `structCompound` 并存过渡；`sdk.ts` 同时导出 `container`、`isContainer`、`ContainerShape` 与旧名。
6. 测试：§3.6 列表改断言/改用新构造器；新增守卫测试（新标记严格/鸭子、旧字面量 `{kind:'compound',children:[]}` 仍被 `isContainerLike` 认、内核几何 compound Shape 不被误认、`getShapeKind(容器)='compound'`、空容器非体积型）。
7. 文档：`docs/api-contract.md`/`.zh.md`、`docs/ops-api-inventory*.md`（按生成流程）、`api/api.d.ts` 注释；`docs/plans/2026-12-16-profile-nurbs-and-compound-export-fix-plan.md` 里的术语可留待关联修改或同步注记。

**此阶段后**：仓内结构壳对象全部是 `kind:'container'`；旧名仅作为导出别名和守卫兼容存在；`ExecutionResult` 协议字段尚未动（阶段 2），外部宿主不受影响。

### 阶段 2（协议面，需宿主排期）

1. `runtime.ts`：`compounds` / `compoundNames` 旁新增 `containers` / `containerNames`（同 Map 引用），二者都填；类型注释旧字段 `@deprecated`。`ExecutionResult` 文档契约同步。
2. `VarKind`（`lang/types.ts:60`）：`'shape' | 'container' | 'value'`；`runtime.ts:2318` 写 `'container'`。**前置条件**：确认 `3d_editor` / weapp / 其他宿主对 `terminals[].kind === 'compound'` 的读取并同版本发布（或宿主先改成两值都认）。若宿主排期不可控，可把第 2 点单独延后，不影响阶段 1 的结构改名。
3. `node-host/cli.ts` 报错/注释里"compound (group/assembly)"措辞改"structural container (group/assembly)"（错误码不变；若外部测试锚定文案需同步）。
4. `consume-2d-hidden.test.ts:141` 等测试正则同步。

### 阶段 3（清理，下个大版本或确认无消费者后）

- 删除 `@deprecated` 导出别名（`compound` 构造器、`isCompound` 结构严格名、`isCompoundLike`、`resolveCompoundMember`、`replaceCompoundMember`、`CompoundShape` 类型别名）。
- 删除 `ExecutionResult.compounds` / `compoundNames` 旧字段（宿主已迁 `containers`）。
- `isContainerLike` 是否继续永久接受旧 `kind:'compound'`：建议保留（成本一行，兼容旧存盘/旧第三方数据，且不会与内核几何混淆——几何 compound Shape 的 `kind` 是 `'solid'`）；至少保留一个发布周期。

### 与导出修复方案的顺序建议

**先做本文阶段 1（机械改名 + 兼容壳），再做 `exportStl` 结构容器支持/`exportStep` 嵌套修复/`asciiStl` 分块**：这样新导出代码从一开始就用 `isContainerLike` / `ContainerShape`，不会同一批文件改两遍；两次 diff 分开评审。若希望尽快修导出行为，也可在同一 PR 内先改名后加功能（但不推荐混进协议阶段 2）。

---

## §8 验证清单

1. **单测（阶段 1 新增/改）**：
   - `isContainerLike({kind:'container',children:[]}) === true`；`isContainerLike({kind:'compound',children:[]}) === true`（旧字面量兼容）；`isContainerLike({kind:'solid',children:[]}) === false`；`isContainer(container([...])) === true`，`isContainer({kind:'compound',children:[]}) === false`（严格口径，同旧 `isCompound` 语义）。
   - `getShapeKind(container([solid,face])) === 'compound'`；`isVolumetric(container([solid])) === true`、`container([solid,face]) === false`、`container([]) === false`；`volumetricOfValue(container([])) === false`；`displayChannel(container([])) === 'mesh'`。
   - 内核几何 compound（`fromBrep(...,{solid:{type:'compound',solids:2}})`）仍 `getShapeKind === 'compound'`、`isVolumetric === true`、`kind==='solid'`、不被 `isContainerLike` 认。
   - `kindCache` 场景：同一容器对象多次 `getShapeKind` 一致。
2. **集成回归**：`test/shape.test.ts`、`test/shape-kind.test.ts`、`test/cad-runtime/after-statement.test.ts`、`test/api/load-step-compound-chamfer.brepkit.test.ts`、`test/api/load-step-parametric-edit.test.ts`、`test/extra/ops/fai-drill-tapper.test.ts`、`test/api/view/view-parts.test.ts`、`test/api/compound-geom.test.ts`、`test/brep/export/export-model.test.ts`；`packages/mesh` 的 `load-multipart.test.ts`、`load-file-param.test.ts`；`packages/tests` 相关 consume 测试。
3. **静态核对**：全仓（排除 kernel/STEP/brep 与历史 plans）搜索 `kind\s*===?\s*'compound'|kind:\s*'compound'`，应只剩：`shape.ts` 的兼容别名接受处、`shape-kind.ts` 的 `LEGACY_KIND` 与内核档位、测试里的兼容用例、`packages/mesh` 不应再有产出字面量（阶段 1 后）。
4. **类型与构建**：`npm run typecheck`、`npm run build`（core + mesh）、`doc-sync`/生成脚本（以仓内实际脚本为准），确认 `dist` 只读用于最终冒烟。
5. **宿主面核对（仓外）**：在 `3d_editor` / weapp 等仓 grep `'compound'`、`compounds`、`isCompoundLike`、`CompoundShape`、`WireCompound`，列出实际读取点；阶段 2 前必须完成。

---

## §9 待拍板点

| # | 决策 | 建议 |
|---|---|---|
| D1 | 最终名字：`container`（推荐）还是历史方案提的 `group`？ | `container`；若更看重与 `cad.group` 字面一致则 `group`，但需接受 assembly/多零件 load 的 `shape.kind` 也叫 `group` |
| D2 | `ExecutionResult.compounds` / `compoundNames` 是否改名并双发？ | 是（阶段 2）；保留旧字段同 Map 引用，宿主迁移后再删 |
| D3 | terminal `VarKind 'compound'` → `'container'` 的时机 | 需宿主清单确认后单独提交；不阻塞阶段 1 |
| D4 | `extra/ops/compound.ts` 文件改名、`ContainerShape.children` 递归类型化是否同批？ | 文件改名可同批（机械）；递归类型化另开小项（会牵动多处 `Shape` 收窄，不与改名混） |
| D5 | 旧 `kind:'compound'`（结构）鸭子接受保留多久？ | 建议长期保留在 `isContainerLike`（一行成本，无歧义），别名导出至少留一个大版本 |
| D6 | `cad.compound`（几何 op）是否需要在 DSL 文档里加一句与容器的对照？ | 建议：`api.d.ts` 已有 "NOT the editor group"，再补 "structural container = cad.group/cad.assembly"；op 名不动 |

---

## §10 证据附录

- 基线：`C:\my\Faicad\faijs` 提交 `824d6c2e`；`git status --short` 仅两份未跟踪方案文档（本文 + 同日导出修复方案）。
- 历史判断原文：`docs/plans/2026-09/2026-09-24-script-face-gap-exposure-plan.md:416-426`：
  > 「**`'compound'` 这个值已被占用，且占它的类型无载荷**：`CompoundShape = {kind:'compound', children: Shape[]}`……不 extends `Shape`、没有 `positions`/`indices`……想表达「几何复合体」时无值可用。」「(a) 若将来要做，干净目标态是：**结构壳另起 `'group'`**，把 `'compound'` 让给几何复合体……」
- 历史设计确认结构壳定位：`docs/plans/2026-08/2026-08-25-faijs-vm-execution-implementation-plan.md:277-282`（「compound 是 Shape 的一种……它自身没有独立 mesh——几何由 children 承载；它的意义是结构（层级）而非新几何」）。
- 双类型并存的其他记录：`docs/plans/2026-08/2026-08-30-defineop-library-contract.md:92`（`SolidShape` 与 `CompoundShape` 是两个可区分 TS 类型）；`docs/plans/2026-10-06-step-3mf-multipart-import-plan.md:144`（多零件 STEP/3MF → `CompoundShape`）。
- 代码事实均见 §3 行号（对基线 `824d6c2e`）。未在本次分析中修改任何源码；两份方案文档为新建未跟踪文件。
