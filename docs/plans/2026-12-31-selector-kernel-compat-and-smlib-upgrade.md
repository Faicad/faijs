# 拓扑选择器双内核兼容、调用方内核声明与 smlib-wasm 门面升级方案

日期：2026-12-31
状态：已落地
> 方案出处：Kimi-K3.2-Flash + WorkBuddy

## 1. 用户要求（原话）

> 现在，你需要检查目前的拓扑选择功能，哪些是occt和smlib兼容的，哪些是不兼容的。至于拓扑历史功能，据说是smlib不支持的，你去检查原因
>
> 首先所有拓扑选择器，那么两个内核兼容，哪些不兼容，必须保留为回归测试。
> 然后所有smlib不兼容的选择器，必须明确传递内核，比如kernel:'occt'，如何传递，你先想一个方案。
>
> 过于复杂，必须是一个简单的方案，而且必须是静态的方案，绝对不能是运算时的检查。而且你需要去../usd-brep目录，看smlib到底如何支持这些拓扑选择器语法。能支持的尽量支持，不能支持的静态拒绝。
>
> 好的，请按照你的分析写一份开发实施计划。完成smlib和faijs的更新。
> 此外，faceN/edgeN/vertexN，外加%BEZIER， 必须申明occt。我的意思是，必须是调用方申明occt。没申明必须报错。
> 我的要求是，要么代码在两个内核都运行一致，要么只能在一个occt上运行。绝对不可以在两个内核上都运行，结果却不一致。

后续补充要求（原话）：

> 此外，cadquery风格的选择器，是否可可以按序号选择面、边、顶点，是否一样存在跨内核的不一致问题？
>
> 这样，把下面这三个api移入occt命名空间：
> cad.faceN
> cad.edgeN
> cad.vertexN
> 这样就无需申明 { kernel: 'occt' }
>
> Selection.nth(k)/first()？ 那么这个也必须是kernel occt呀
>
> 补充：两点（[k] 簇边界数值差异测试，这个也加入文档里。
>
> 好的。现在开始实施

## 2. 现状核查（源码与实测事实）

### 2.1 拓扑历史在 SMLib 上的支持边界

- `usd-brep` 中的 `SmTrackTopologyChanges` 只用于 heal 内部增删追踪；`source/SM_API/inc` 的公开接口与 `smlib-wasm` 的 facade / `facade/generated/exports.json` 均没有建模 history / provenance 导出，布尔、圆角、倒角、变换只返回新 brep 句柄。
- faijs 的 `packages/core/src/smlib-kernel/smlibKernel.ts` 在 `*WithHistory` 中只对布尔做 hash 集合差近似（`modified: []`、`generated: []`，仅 face 有 `deleted` 差集），无法提供 `modified` / `generated` / `edgeModified` 等演化映射。
- 该能力边界在共享层已有静态声明：`packages/core/src/topology/evolution/capability.ts` 的 `EVOLUTION_CAPABILITY` 把 `smlib` 下全部 op 标为 `false`（`occt` 下 face/edge 为 `true`，vertex 为 `false`）。
- 因此 SMLib 的既有查询行为是确定的：`cad.evolution(shape)` 在无 lineage 时返回 `op: null, incoming: [], generated: null` 形态的空演化记录，`cad.created(...)` 在 `generated` 不可用时抛 `E_EVOLUTION_UNAVAILABLE`（与 `docs/topology.md` / `docs/topology.zh.md` 的能力表一致）。
- 当前态选择器（`cadquery-selectors` 与 `topology/selection`）只读取当前 Shape 的子形状枚举与几何谓词，不消费 lineage；拓扑历史接口维持既有 `EVOLUTION_CAPABILITY` 门禁，不纳入选择器双内核一致性范围，也不在选择器中引入任何历史回退。

### 2.2 选择器与 `Selection` 的真实执行语义

- 枚举与顺序：`evaluateSelectorOrdinals`（`packages/core/src/topology/selection/index.ts:73-128`）最终返回 **owner 0 基 ordinal 升序去重** 的 ordinal 列表；`Selection`（`src/api/selection.ts`）内部把 `_ordinals` 去重并按数值升序排序，`items()` 返回 `EntityRef[]`，`first()` 等价于 `nth(0)`，三者都按 owner ordinal 顺序暴露位置。`unique()` 要求唯一命中（0 条抛 `E_SELECTION_EMPTY`，多于 1 条抛 `E_SELECTION_NOT_UNIQUE`），`count` 只是数量。
- `[k]` 语法范围：实测 `parseSelector` 对 `>Z[0]`、`>Z[-1]`、`<Z[-1]`、`>>Z`、`>>Z[0]`、`<<Z[0]` 均解析成功；对 `+Z[0]`、`-Z[0]`、`|Z[0]`、`#Z[0]` 均抛 `SyntaxError: [cadquery-selectors] trailing input at position 2`。`[k]` 只能接在 `minmax`（`>` / `<`）与 `centerNth`（`>>` / `<<`）原子上。
- AST 结构（`src/api/cadquery-selectors/types.ts`）：叶子为 `{ op: 'atom', desc: AtomDesc }`，其中类型原子是 `{ kind: 'type', name: string }`（`grammar.ts` 词法层已把 `%bezier` 统一成大写 `'BEZIER'`）；复合节点为 `{ op: 'and' | 'or' | 'exc', terms: SelectorExpr[] }` 与 `{ op: 'not', term: SelectorExpr }`。`parseSelector` 遇到空串或纯空白会抛 `SyntaxError`，空选择器必须先短路、不能交给 `parseSelector`。
- 各类原子的预过滤差异（`api/cadquery-selectors/resolve.ts`、`predicates.ts`）：`minmax`（`>A`/`<A`）与 `namedView`（`top` 等）直接对候选取投影聚类簇，**不调用 `isDirectionCandidate`**；`minmaxNth`（`>A[k]` 等）、`dir`（`A`）、`signed`（`+A`/`-A`）、`parallel`（`|A`）、`perpendicular`（`#A`）都走 `filterByTest` → `isDirectionCandidate`，后者只对 `PLANE` 面和 `LINE` 边为真，对 vertex 恒为 false。因此 `vertices(a, '>Z[0]')` 在两个内核上都是 0 命中（同时 `>Z[1]` 这类越界簇索引会按求值抛错并归一为 `E_SELECTOR_BAD_INPUT`），顶点方向非空选择只能用 `>Z`/`<Z`/`top`/`bottom` 等极值或命名视图。
- `type` 原子只做 `geomType() === name` 字符串相等比较，不校验目标 kind；`%OFFSET` 同时是曲线和曲面的类型名，在 AST 中是同一个 `type:OFFSET` 原子。`geomType()` 把内核 `surfaceType` / `curveType` 小写化后查 `NAMED_GEOM`（`api/cadquery-selectors/entity.ts`），未识别字符串回落为 `'OTHER'`。
- 投影数值来源：面 `center()` 取 `surfaceCenterOfMass`，边 `center()` 取 `curvePointAtParam(edge, midParams())`（参数中点而非线质心），顶点 `center()` 取精确点坐标。`NTH_TOLERANCE` 在 `predicates.ts` 中固定为 `0.0001`。
- 当前几何枚举早于语法解析：`evaluateSelectorOrdinals` 在第 79–81 行校验 BREP owner、`kind`、`selector` 类型后，第 85 行立即调用 `getSubShapes(ownerHandle, validKind)`；空选择器在第 105–110 行直接返回候选集，非空选择器直到第 114 行 `evaluateHandlesTrace` 内部才执行 `parseSelector`。要把 occt-only 静态门禁放在几何枚举之前，必须在这里先解析非空选择器并做 AST 门禁，再把已解析 AST 传给 `evaluateHandlesTrace`（为 `evaluateHandlesTrace` 增加可选 AST 入参，避免重复 parse）。
- `evaluateSelectorOrdinals` 的全部调用点共 7 处：`api/selection.ts`（`selectionFromOwner`、`selectFromSelection` 两处）、`api/explain-selector.ts`、`api/internal/resolve-entity-inputs.ts`、`api/assembly/entities.ts`、`api/pmi/query.ts`、`api/view/pmi-layer.ts`。后 4 个非脚本查询入口与 op 槽位字符串不接受 `kernel` 声明，传入 `options = undefined`。

### 2.3 usd-brep 类继承与 smlib-wasm 门面事实

- 已核实的头文件继承链（`usd-brep/source/SMLib/inc/` 各类头文件声明）：面侧 `SmCylinder : public SmCone`，`SmCone : public SmSurfOfRevolution`，`SmSurfOfRevolution : public SmBSplineSurface`，`SmSphere : public SmSurfOfRevolution`，`SmTorus : public SmSurfOfRevolution`，`SmSurfOfExtrusion : public SmBSplineSurface`，`SmOffsetSurface : public SmSurface`（直接继承 `SmSurface`，不是 `SmBSplineSurface` 子类）；曲线侧 `SmCircle : public SmEllipse`，`SmEllipse : public SmBSplineCurve`，`SmHyperbola : public SmBSplineCurve`，`SmParabola : public SmBSplineCurve`，`SmOffsetCurve : public SmCurve`。因此分类 `dynamic_cast` 必须先判具体子类、后判基类：`SmCylinder`/`SmCone`、`SmSphere`/`SmTorus` 都必须排在 `SmSurfOfRevolution` 之前，`SmSurfOfRevolution`/`SmSurfOfExtrusion` 排在 `SmBSplineSurface` 之前，`SmCircle` 排在 `SmEllipse` 之前，`SmEllipse`/`SmHyperbola`/`SmParabola` 排在 `SmBSplineCurve` 之前；`SmOffsetSurface` 单独用 `dynamic_cast<SmOffsetSurface*>` 分支判定（置于 `SmBSplineSurface` 之前，顺序互不冲突）。
- `SmCone::IsCylinder()`（`usd-brep/source/SMLib/inc/SmCone.h:528`）的精确实现为 `smos_Fabs(m_dSemiAngleDeg) < SM_EFF_ZERO`，其中 `SM_EFF_ZERO = 1.0e-12`（`SmMath.h`）。SMLib 的普通圆柱侧面与 fillet 生成的圆柱面实测是半角 0 的 `SmCone`：当前 `smlib-wasm/facade/src/geometry.cpp` 的 `smw_surface_type` 只判了 `dynamic_cast<SmCylinder*>`，随后落进 `SmCone` 分支返回 `2`，导致圆柱面在 SMLib 被当成 `%CONE`。
- 当前编码：`smw_curve_type` 为 `0=line 1=circle 2=ellipse 3=bspline 6=other`，`smw_surface_type` 为 `0=plane 1=cylinder 2=cone 3=sphere 4=torus 5=bspline 6=other`。门面扩展只填充空号（4、5）或追加新号（7、8、9），**旧编码 0–6 的含义全部保持不变**，避免旧 TS 包装层把新码误读成其它旧类型。
- OCCT 侧 `surfaceType` / `curveType` 返回的小写字符串已与扩展目标对齐：`bezier`、`revolution`、`extrusion`、`offset`、`hyperbola`、`parabola`（见 `occt-wasm` 的 `xtask/src/codegen/emitter.rs` 与 `ts/src/types.ts` 的 `SurfaceKind` / `CurveKind`），`entity.ts` 的 `NAMED_GEOM` 已能把它们映射到 `BEZIER`、`REVOLUTION`、`EXTRUSION`、`OFFSET`、`HYPERBOLA`、`PARABOLA`。
- SMLib 没有 Bezier 曲线或曲面实体类：`SmCubicBezierSurface` 只是内部固定 16 点的计算结构，不是 `SmSurface`；头文件中不存在 `SmBezierCurve` / `SmBezierSurface`。因此 `%BEZIER` 在 SMLib 上不可能与 OCCT 一致，只能归入 occt-only。OCCT 侧 `OcctKernel` 有 `makeBezierEdge(controlPoints)`（返回 `'shape'`，已在 `OCCT_NAMESPACE_METHODS` 中），可作 `%BEZIER` 边的非空正例夹具；没有 `makeBezierSurface` 原生方法，曲面 `%BEZIER` 正例不依赖虚构的构造接口。
- `smlib-wasm` 导出面：本次所有门面改动只改既有 `smw_curve_type` / `smw_surface_type` 的返回值编码，不新增 wasm 导出函数、不改 `exports.json`、不改 arena 句柄所有权模型。顶点句柄稳定性完全在 faijs JS 适配层用既有 `edgeVertices` 解决，不在 wasm 层新增原生 vertex id 导出。
- 构建链路事实：`smlib-wasm/scripts/link.mjs` 在链接时自行编译 `facade/src/*.cpp`，`compile-smlib.mjs` 只编译 SMLib/SM_API 源对象（本次未改 SMLib 源码）。因此改完 `geometry.cpp` 后执行 `npm run build:wasm`、`npm run build:wasm:js`、`npm run build:ts` 即可同时刷新 native EH 与 JS EH 两套 wasm 及 TS 产物（跑 `npm run build` 亦可，其 SMLib 增量对象列表为空）。`package.json` 的 `npm test` 只跑 `test/p0-smoke.mjs` 和 `test/p1-ownership.mjs`，**不包含** `test/ts-smoke.mjs`，后者必须显式执行 `node test/ts-smoke.mjs`；JS EH 冒烟对应 `npm run test:js-eh`（`test/js-eh-smoke.mjs`）。
- 版本与构建产物事实：`@faicad/smlib-wasm@0.1.2` 已发布到 npm（提交 `d488eae`），包含圆柱侧面「1 个 `surfaceType === 1` + 2 个平面」断言、圆锥侧面 `2`、fillet 圆柱面 `1` 与 NURBS 圆曲线码 `3` 的 GOTCHA 测试。`smlib-wasm` 的 `compile-smlib.mjs` 增量判断只比 `.cpp` 与 `.o` 时间戳、不比头文件；当 `usd-brep` 头文件有更新或残留旧 `.o` 时，必须执行 `compile-smlib.mjs --eh-model wasm --force`（及 `--eh-model js --force`）全量重编对象后再链接，避免旧 vtable/符号混链导致 undefined symbol。
- faijs 侧依赖位置：`@faicad/smlib-wasm` 声明在 `packages/core/package.json` 的 **`devDependencies`**（当前 `^0.1.0`，lockfile 与 `node_modules` 实际安装为 `0.1.0`）；运行期内核由 `smlib-kernel/smlibWasm.ts` 在 `initSmlibWasm()` 中动态解析装载，`check-lib-layering` 禁止 `src/` 静态或字面量动态 import 它。faijs 仓库自己的 `set-version.mjs` 与 `lockstep-lib.mjs` 都有 `family.has(dep)` 过滤，不会改写或误报这个非 family 的 `^0.1.2` range。宿主项目若自行依赖并注入 `@faicad/smlib-wasm`，宿主侧的依赖版本也要同步升级到 `0.1.2`。

### 2.4 双内核兼容性归类总表

| 能力 | 现状与根因 | 目标归类与处理 |
|---|---|---|
| `>A` / `<A`（`minmax`）、`>A[k]` / `<A[k]` / `>>A[k]` / `<<A[k]`（含负 `k`）、`A` / `+A` / `-A` / `|A` / `#A`、`>>A` / `<<A`、`and` / `or` / `exc` / `not`、6 个命名视图（含 rotate 后当前态） | 求值算法全部在共享 TS 层 `cadquery-selectors` 执行；平面/直线候选的方向谓词与聚类规则两核一致 | 归 `common`；只对簇间距充足的 fixture 断言跨核结果一致（数值边界见 §2.5） |
| 面类型 `%PLANE` / `%CYLINDER` / `%CONE` / `%SPHERE` / `%TORUS` | 0.1.2 修复 `SmCone::IsCylinder()` 后，box/cylinder/cone/sphere/torus/filletBox 全部面 `%TYPE` 计数两核实测零分歧，圆柱侧面与 fillet 圆柱面均正确归 `cylinder` | **归 `common`**，入双引擎非空正例矩阵 |
| 边类型 `%LINE` | box 12 边、cylinder 母线/边等直线候选两核 `curveType` 均为 `line` | **归 `common`**，入双引擎非空正例矩阵 |
| 边/面类型 `%CIRCLE` / `%ELLIPSE` / `%BSPLINE` | SMLib 对 `circleArc`/`circle` 走 `SmApiCreateCircle`/`SmApiCreateArc` 产有理 NURBS（`bspline`），对 `ellipseEdge`/`ellipseArc` 用精确有理二次 NURBS（`curveType='bspline'`，`curve-ellipse-engines.test.ts` 已钉死）；OCCT 同脚本 op 报 `circle`/`ellipse`。SMLib 单独曲线 `circleArc` 返回 arena Curve 句柄（`shape.kind='wire'`）而 OCCT 返回拓扑边（`shape.kind='edge'`）。故 `%CIRCLE`/`%ELLIPSE` 在两核同跑结果不同；`%BSPLINE` 在 `circleArc` 上更是 OCCT 0 命中、SMLib 1 命中的反向分歧 | **归 occt-only**（`type:CIRCLE`、`type:ELLIPSE`、`type:BSPLINE`） |
| 类型 `%OTHER` | 实测同一 `sphere` 边 OCCT 报 `OTHER` 2 条、SMLib 0 条；同一 `filletBox` 边 OCCT 报 `OTHER` 8 条、SMLib 0 条 | **归 occt-only**（`type:OTHER`） |
| 曲线类型 `%HYPERBOLA` / `%PARABOLA` | SMLib 原生 `sectionPlane` 截面曲线一律产 NURBS（码 3，`bspline`），STEP 导入器 `buildCurve` 不支持 `HYPERBOLA`/`PARABOLA`；OCCT `makeHyperbolaArc`/`makeParabolaArc` 报 `hyperbola`/`parabola`。门面仍补齐 `4`/`5` 编码并在适配器映射以忠实反映原生 `SmHyperbola`/`SmParabola` 对象，但脚本层两核同一语义几何分类不一致 | **归 occt-only**（`type:HYPERBOLA`、`type:PARABOLA`） |
| 面类型 `%REVOLUTION` / `%EXTRUSION` | OCCT 曲线 `extrude`/`revolveVec` 产 `'extrusion'`/`'revolution'` 面；SMLib 裸曲线 `extrude`/`revolveVec` 直接抛 `faceOf: not a face/solid (kind=5)`，`linearSweep`/`rotationalSweep` 侧面也落 NURBS（码 5，`bspline`）；STEP 导入器不支持 `SURFACE_OF_LINEAR_EXTRUSION`/`SURFACE_OF_REVOLUTION`。门面仍补齐 `7`/`8` 编码与适配器映射，但脚本层无法在两核得到一致分类 | **归 occt-only**（`type:REVOLUTION`、`type:EXTRUSION`） |
| 类型 `%OFFSET`（曲线侧与曲面侧同一 `type:OFFSET` AST 原子） | SMLib `SmOffsetCurve`/`SmOffsetSurface` 无脚本可达的双核一致构造与导入路径，OCCT 原生支持 `'offset'` 曲线/曲面；门面补齐曲线码 `7` 与面码 `9` 并在适配器如实映射 | **归 occt-only**（`type:OFFSET`） |
| `%BEZIER`（face / edge 类型） | SMLib 无 Bezier 实体类，OCCT 原生支持 `'bezier'` | **归 occt-only**（`type:BEZIER`） |
| 顶点选择 `cad.vertices` / `cad.vertex`、链式 `.vertices()`、`cad.select({kind:'vertex', ...})` | SMLib 每次 `getSubShapes(..., 'vertex')` 都分配新合成句柄，两次枚举间 `hashCode`/`isSame` 对不上，非空选择器实测抛 `E_ENTITY_STALE`（OCCT 同例返回 4 个 ordinal `[0,2,4,6]`） | 适配器改 epoch 级稳定句柄缓存后归 `common` |
| face Shape 作为 owner 的方向/命名视图选择器与 `explainSelector` / `explainSelection`（触发 `filterByTest` 的 `top`、`+Z`、`Z`、`|Z`、`#Z`、`>Z[0]` 等；`>Z`/`minmax` 本身不调 `containsPoint`） | `orientedFaceNormal` 对非实体 owner 调 `containsPoint`：OCCT 实测返回 `false`（`getSubShapes(face,'solid'/'shell')` 也为 `[]`），SMLib 抛 `'only solid handles are classifiable'` | 适配器对非 solid 与合成句柄返回 `false`、非实体 `getSubShapes` 对齐后归 `common` |
| `%BEZIER`（face / edge 类型） | SMLib 无 Bezier 实体类 | **归 occt-only（`type:BEZIER`）**：未声明 `{kernel:'occt'}` 在两核都报 `E_SELECTOR_KERNEL_REQUIRED`；声明后仅 occt 可运行 |
| `faceN` / `edgeN` / `vertexN`（FreeCAD 1 起始枚举序号） | 取 `getSubShapes(handle, kind)[n-1]`，序号取决于各内核 `TopExp` 枚举序，跨核取到的实体不同 | **从脚本 `cad` 移除，移入脚本 `occt` 命名空间**；非 occt 引擎报 `E_ENGINE_MISMATCH`；TS 具名导出保留在 `@faicad/faijs/api` |
| `Selection.nth(k)` / `first()` / `items()` | 按 owner ordinal 升序暴露位置（实测同一 `>Z` 顶点集 OCCT 为 `[0,2,4,6]`、SMLib 为 `[0,4,5,8]`） | **调用方必须传 `{ kernel: 'occt' }`**；未声明报 `E_SELECTOR_KERNEL_REQUIRED`，声明后非 occt 引擎报 `E_BREP_UNSUPPORTED`；`unique()` 与 `count` 不限内核 |
| `sharedEdge` / `sharedEdges`、op 槽位字符串选择器、`E_TOPO_MESH_UNSUPPORTED` | 只读当前态拓扑邻接/谓词，或走 `evaluateSelectorOrdinals` | 归 `common`（内部改用无门禁 ordinal 访问器），op 槽位字符串遇 `%BEZIER` 在两核都报 `E_SELECTOR_KERNEL_REQUIRED` |

类型原子归类铁律（由上述实测矩阵直接得出）：

- 16 个 `TYPE_NAMES` 中**恰好 6 个归 `common`**：`PLANE`、`CYLINDER`、`CONE`、`SPHERE`、`TORUS`、`LINE`。它们都有 SMLib 原生解析实体类（`SmPlane`、半角 0 的 `SmCone` 圆柱、`SmCone` 圆锥、`SmSphere`、`SmTorus`、`SmLine`），且在图元与 fillet 夹具上两核选择结果实测一致。
- **其余 10 个类型原子全部归 occt-only**，键名必须严格为 `type:CIRCLE`、`type:ELLIPSE`、`type:BSPLINE`、`type:OTHER`、`type:HYPERBOLA`、`type:PARABOLA`、`type:REVOLUTION`、`type:EXTRUSION`、`type:OFFSET`、`type:BEZIER`（`%OFFSET` 是曲线与曲面共享的同一原子，只列一次）。
- 门面与适配器仍如实实现 4/5/7 曲线码与 7/8/9 面码的编码与映射，保证底层原生类型识别不丢失；但这只影响 TS 库面的 `curveType`/`surfaceType` 返回值，**不会**把上述 10 个两核分类不一致的类型误放进 `common` 选择器。
- OCCT 侧非空正例覆盖：声明 `{ kernel: 'occt' }` 后，`%CIRCLE`（cylinder 圆边或 `circleArc`）、`%ELLIPSE`（`ellipseEdge`）、`%BSPLINE`（OCCT NURBS 夹具）、`%BEZIER`（`occt.makeBezierEdge`）等可在 OCCT 矩阵测试中断言非空命中；在 SMLib 上未声明一律报 `E_SELECTOR_KERNEL_REQUIRED`，声明后一律报 `E_BREP_UNSUPPORTED`。

### 2.5 数值包线契约（torus 质心与聚类边界）

- 实测同一完整圆环 `cad.torus(20, 5)` / `makeTorus(20, 5)`（两核均为 1 张面）：OCCT `surfaceCenterOfMass` 约为 `(7.1e-15, -8.4e-17, -4.3e-16)`（精确零），SMLib（`smlib-wasm@0.1.2`）实测为 `(-2.324e-4, 9.867e-5, 1.228e-4)`，质心位置偏差模长约 **`2.81e-4` mm**（z 投影分量偏差约 `1.23e-4` mm），与 `NTH_TOLERANCE = 1e-4` 同一量级；跨核使用上界仍按保守的 **`3e-3` mm** 包线契约执行。
- 该误差无法靠调高精度参数消除：`smlibKernel.ts` 的 `surfaceCenterOfMass` 调 `k.faceCentroid(face, 1e-4)`，而 `smw_face_centroid` 注释明确内核把相对积分精度钳制在 `[1e-4, 1e-1]`；OCCT 侧也是数值积分而非解析公式。边的中参数点投影还额外受曲线参数化影响。
- 由于用户要求门禁必须是**纯静态、不做运行时检查**，静态 AST 门禁无法按「某个 torus 面的质心积分精度」分类（投影原子 `>Z`、`[k]` 同时服务平面与曲面）。因此投影类算子的跨核契约明确写成两层：
  1. **求值规则一致**：所有投影排序、`NTH_TOLERANCE` 聚类、`[k]` 簇选择代码都在两核共享的 `cadquery-selectors/resolve.ts` 中运行，输入投影键相同时结果必然相同。
  2. **输入数值包线显式钉死**：曲面质心投影键在 SMLib 上的跨核使用数值包线上界为 **`3e-3` mm**（当前实测包线约 `2.81e-4` mm，包线随内核精度改善收紧，不作无限期放任）。凡相邻簇投影间距明显大于该包线的选择器（含单簇极值场景如单面 torus 的 `>>Z[0]` / `<<Z[0]`），两核选中几何集合一致并纳入强一致矩阵测试；间距落在该包线以内的近并列簇属于数值敏感区，不作为跨核确定簇承诺（未来若要消除该包线，需在共享层改用统一的纯 TS 采样积分投影键，属于独立方案）。
- 矩阵测试中的「几何集合一致」比对，面与边的位置代表点使用 `getBoundingBox` 中心（避免积分 `surfaceCenterOfMass` 包线与整圆参数中点的接缝参数角差异），顶点使用 `vertexPosition`；球面顶点等非退化句柄按各自几何点比对。簇边界数值差异通过专门的包线测试与敏感边界如实断言覆盖，不写必然随机失败的「torus 近间距簇永不分叉」断言。

### 2.6 「双内核一致」的输入拓扑前提

- 一致契约的精确含义是：**在给定相同的拓扑候选几何集时，选择器的谓词、排序、聚类与返回语义一致**。
- `packages/core/test/api/dual-kernel-selector-acceptance.test.ts` 已记录既有事实：SMLib 布尔 `cut` 后不合并共面域（22 面 / 48 边 vs OCCT 18 面 / 40 边），同一选择器字符串在布尔产物上因输入拓扑划分不同而选出不同面集。选择器静态门禁不处理上游布尔的面划分差异；矩阵测试 fixture 使用拓扑候选可对应的图元、圆角及刚体变换形状，不把 `cut` 后未合并面片当作选择器一致性的反例混入矩阵，也不为此引入运行时回退。
- 同理，球面边候选集存在原生拓扑差异：OCCT `TopExp` 枚举包含 2 条零长极点退化边（共 3 条边），SMLib 只枚举 1 条经线接缝边。因此无方向预过滤的中心簇选择器 `>>Z[0]` / `<<Z[0]` 作用在球面边上会分别命中极点退化边与接缝边，属于输入候选拓扑不一致而非求值规则分歧；矩阵测试显式钉住两边各自的极值结果与边数（3 vs 1），只对候选拓扑一致的组合（含球面的面与顶点 `[k]`、圆柱/圆锥/圆环/方盒/圆角盒的面边顶点）强断言两核几何集合一致。face owner 矩阵同样按几何 bbox 中心匹配对应面，绝不按两核不同的枚举序号 `[0]` 取面。

## 3. 方案设计

### 3.1 设计原则

1. **纯静态声明**：内核限制只来自两处静态信息——选择器 AST 的类型原子表（`type:BEZIER` 等显式列出项）与接口本身的 occt-only 属性（`occt` 命名空间成员、`Selection` 位置访问方法）。门禁不读取几何、不统计面类型、不在求值中探测能力。
2. **要么一致，要么只许 occt**：凡是两核同跑会出现结果分歧的语法与接口，要么在适配器/门面层修到一致，要么静态归入 occt-only（未声明报错、声明后非 occt 报错）。
3. **一个事实一个家**：选择器语法的 occt-only 清单集中在新建的 `selector-kernel.ts` 静态表；`Selection` 位置访问的 occt 要求集中在同一个文件导出的 `assertPositionalKernelOptions`；`faceN/edgeN/vertexN` 的内核归属由 `occt` 命名空间承担，不重复塞进选择器字符串表，也不加进 `CAD_OCCT_ONLY`。
4. **内部路径不绕公开脚本门禁**：框架内部需要读取 `Selection` 的 ordinal 列表时调用模块内/内部导出的无门禁访问器，保证 op 槽位解析、链式选择、PMI、装配与 `explain` 在 SMLib 上照常工作。

### 3.2 静态内核声明模块与错误码

新建 `packages/core/src/topology/selection/selector-kernel.ts`（位于 `topology/` 而非 `api/`，不从 `topology/selection/index.ts` 额外再导出，避免新增公开导出符号）：该模块只做纯语法 AST 遍历，不调用内核、不做几何检查。

```ts
export interface SelectorKernelOptions {
  readonly kernel?: 'occt'
}

export const SELECTOR_KERNEL_OVERRIDES = {
  'type:BEZIER': { kernel: 'occt' },
  'type:BSPLINE': { kernel: 'occt' },
  'type:REVOLUTION': { kernel: 'occt' },
  'type:EXTRUSION': { kernel: 'occt' },
  'type:OFFSET': { kernel: 'occt' },
  'type:OTHER': { kernel: 'occt' },
  'type:CIRCLE': { kernel: 'occt' },
  'type:ELLIPSE': { kernel: 'occt' },
  'type:HYPERBOLA': { kernel: 'occt' },
  'type:PARABOLA': { kernel: 'occt' },
} as const

export type SelectorAst = import('../../api/cadquery-selectors/types').SelectorExpr

// 解析非空选择器；SyntaxError 由调用方统一映射为 E_SELECTOR_BAD_INPUT，或直接在此映射
export function parseSelectorForKernelCheck(selector: string): SelectorAst
// 递归遍历 atom / and / or / exc（terms）/ not（term）收集全部 type 原子名
export function requiredKernelForAst(ast: SelectorAst): 'occt' | undefined
// 校验 options 本身：非对象、数组、或 kernel !== undefined && kernel !== 'occt' → E_SELECTOR_BAD_INPUT
export function assertSelectorKernelOptions(options: unknown): SelectorKernelOptions
// 字符串选择器入口：空串/纯空白直接放行；否则 parse + AST 查表 + 声明/当前引擎门禁
export function assertSelectorKernelAllowed(selector: string, options: unknown): void
// 已解析 AST 入口（供 evaluateSelectorOrdinals 复用 parse 结果，避免重复解析）
export function assertSelectorAstKernelAllowed(ast: SelectorAst, options: unknown): void
// Selection.nth / first / items 专用门禁（位置顺序依赖 owner 枚举序，与选择器 AST 无关）
export function assertPositionalKernelOptions(options: unknown): void
```

判定规则：

- `requiredKernelForAst` 只查 AST 节点 `desc.kind === 'type'` 的 `desc.name`，按 `type:${name}` 查 `SELECTOR_KERNEL_OVERRIDES`；复合节点递归遍历 `terms` / `term`，因此 `not %BEZIER`、`%PLANE or %BEZIER`、`%BEZIER and >Z` 都会命中 `occt` 要求。
- 未命中 `SELECTOR_KERNEL_OVERRIDES`（`requiredKernelForAst` 返回 `undefined`）的选择器为 common：
  - 未传 options 或 `options` 中 `kernel === undefined`：放行。
  - 显式声明 `{ kernel: 'occt' }`：视为调用方主动限定在 occt 上运行——在 occt 引擎放行；当前引擎非 occt 时报 `E_BREP_UNSUPPORTED`。
- 命中 `SELECTOR_KERNEL_OVERRIDES`（返回 `'occt'`）：
  - `options?.kernel !== 'occt'` → 抛 `E_SELECTOR_KERNEL_REQUIRED`（在 occt 与 smlib 上都报）。
  - `options.kernel === 'occt'` 但当前引擎不允许 → 抛 `E_BREP_UNSUPPORTED`。
  - `options.kernel === 'occt'` 且当前引擎允许 → 放行。
- `assertPositionalKernelOptions` 用于 `Selection.nth/first/items`：只接受 `options.kernel === 'occt'`；未声明抛 `E_SELECTOR_KERNEL_REQUIRED`，非法声明值（如 `'smlib'`）抛 `E_SELECTOR_BAD_INPUT`，声明后当前引擎非 occt 抛 `E_BREP_UNSUPPORTED`。这三个方法**不接收非 occt 的其它合法值**，所以 TS 类型上写成 `SelectorKernelOptions`（字面量只允许 `'occt'`），运行期对传进来的 `'smlib'` 等越界字符串仍按 `E_SELECTOR_BAD_INPUT` 拒绝。
- 当前引擎判定统一用 `getActiveBrepEngineId()`（与 `engine-namespaces.ts` 的 `requireEngine` 同源）：允许值为 `'occt'`、`'brep_mock'`（测试替身豁免）与 `null`（未装配引擎的纯预检场景）；`'smlib'`、`'brepkit'` 等其它引擎一律抛 `E_BREP_UNSUPPORTED`（选择器不做 legacy `brepkit` 豁免，避免第三内核跑出未验证结果）。
- 错误类型与错误码：
  - 在 `packages/core/src/topology/entity/errors.ts` 的 `TopoErrorCode` 联合中加入 `'E_SELECTOR_KERNEL_REQUIRED'`，抛 `topoError('E_SELECTOR_KERNEL_REQUIRED', detail, hint)`（`FaijsError` 的 `.code` 在脚本边界原样进入 `ExecutionResult.failedAt.code`）。
  - 非法声明值抛 `E_SELECTOR_BAD_INPUT`（`topoError`），引擎不符抛 `E_BREP_UNSUPPORTED`（用 `faijsError('E_BREP_UNSUPPORTED', detail, { hint })`，与既有 `.code` 约定一致）。
  - `packages/core/src/cad-runtime/runtime.ts` 的 hint 兜底表补 `E_SELECTOR_KERNEL_REQUIRED` 与 `E_BREP_UNSUPPORTED`（若表中尚无）的恢复提示；同时修改现有 `E_SELECTION_NOT_UNIQUE` 的提示文案（当前文案引导「先调用 `.items()` 再显式访问第 n 项」），改为「用更具体的选择器缩小范围后用 `.unique()`，或在 occt 内核下显式传 `{ kernel: 'occt' }` 做位置访问」。

### 3.3 API 签名、校验顺序与参数透传

新增末尾可选 `options?: SelectorKernelOptions` 的入口（全部为普通函数对象，参数按值透传，`options` 不加进几何输入，不放入 `@inputs` 计数）：

| 入口 | 新签名要点 | 说明 |
|---|---|---|
| `cad.faces` / `cad.edges` / `cad.vertices`（`src/api/selection-shape.ts`） | `(target: Shape \| Selection, selector?: string, options?: SelectorKernelOptions)` | `target` 为 `Selection` 链式调用时同样透传 `options` |
| `cad.face` / `cad.vertex`（`src/api/entity.ts`） | `(shape: Shape, selector?: string, options?: SelectorKernelOptions): EntityRef` | 内部 `selectionFromOwner(..., options).unique()` |
| `cad.edge`（`src/api/entity.ts` 的 `edgeEntityOrCurve`） | `(a: unknown, b?: unknown, options?: SelectorKernelOptions): unknown` | 仅当 `(isShape(a) && (b === undefined \|\| typeof b === 'string'))` 走当前态单选 `edge(a, b, options)`；若两参是曲线/顶点几何构造形态（`curveEdge` 分支）且 `options !== undefined`，抛 `E_SELECTOR_BAD_INPUT`（几何边构造不接受选择器 kernel 选项） |
| `cad.select`（`src/api/entity.ts` 的 `select`） | `(shape: Shape, spec: SelectorSpec, options?: SelectorKernelOptions): Selection` | **`SelectorSpec` 接口（`src/topology/entity/types.ts`）保持 `{ kind, selector }` 不变**，`kernel` 只走第三参 `options`，因此装配、PMI、op 槽位里的持久化 `SelectorSpec` 与 `isSelectorSpec` 逻辑完全不用改 |
| `cad.explainSelector`（`src/api/explain-selector.ts`） | `(of: Shape, kind: EntityKind, selector: string, options?: SelectorKernelOptions)` | 透传到 `evaluateSelectorOrdinals` |
| `cad.explainSelection`（`src/api/selection-shape.ts`） | **不加 options** | `Selection` 在构造阶段已完成选择器 kernel 门禁，`explain` 只汇总已有选择与 trace |
| `Selection.faces` / `edges` / `vertices`（`src/api/selection.ts`） | `(selector?: string, options?: SelectorKernelOptions): Selection` | 透传至 `selectFromSelection` → `evaluateSelectorOrdinals` |
| `Selection.nth` / `first` / `items`（`src/api/selection.ts`） | `nth(index: number, options?: SelectorKernelOptions)`、`first(options?: SelectorKernelOptions)`、`items(options?: SelectorKernelOptions)` | 公共方法开头先调 `assertPositionalKernelOptions(options)` 再执行原有取值逻辑；`unique()`、`count`、`.explain()` 签名不变、不加门禁 |
| `Shape.faces` / `edges` / `vertices`（`src/shape.ts` 的 `ShapeSelectorMethods` 与 `attachSelectorMethods`、`src/api/internal/selector-attach.ts`） | `(selector?: string, options?: SelectorKernelOptions)` | 同步更新 `ShapeSelectorMethods` 接口、`attachSelectorMethods` 箭头函数（透传 `options` 给 `applySelectionFromOwner`）与 `SelectionFromOwner` 类型别名；mesh 检查 `E_TOPO_MESH_UNSUPPORTED` 保留在最外层 |

内部求值链透传：

- `evaluateSelectorOrdinals(shape, kind, selector, candidateOrdinals?, options?: SelectorKernelOptions)`（第 5 参 `options`）在 `topology/selection/index.ts` 中的顺序改为：
  1. `requireBrepOwner`（`E_TOPO_MESH_UNSUPPORTED`）→ `requireEntityKind`（`E_SELECTOR_BAD_KIND`）→ `requireSelectorString`（`E_SELECTOR_BAD_INPUT`）；
  2. 若 `sel.trim() !== ''`：`parseSelector` 并捕获 `SyntaxError` 转为 `E_SELECTOR_BAD_INPUT`，随后调用 `assertSelectorAstKernelAllowed(ast, options)`（`options` 值非法 `E_SELECTOR_BAD_INPUT` → 未声明 `E_SELECTOR_KERNEL_REQUIRED` → 当前引擎非 occt `E_BREP_UNSUPPORTED`）；
  3. 再执行现有 `getSubShapes` 枚举、`candidateOrdinals` 范围校验、空选择器短路返回，非空分支把已解析的 `ast` 传给 `evaluateHandlesTrace(ownerHandle, validKind, candHandles, sel, ast)`（新增第 5 个可选参数 `expr?: SelectorExpr`，省略时内部仍自行 `parseSelector`，不影响其它调用方）；求值中的 `SyntaxError` / `RangeError` / `EmptyNthError` 仍按现状映射为 `E_SELECTOR_BAD_INPUT`。
  4. 在文件头注释中把新的判定顺序同步写清（BREP → kind → selector 类型/语法与 kernel 声明 → 几何枚举与求值）。
- `selectionFromOwner`（`api/selection.ts`）与 `selectFromSelection` 增加末尾 `options?: SelectorKernelOptions` 并传给 `evaluateSelectorOrdinals`；`selection-shape.ts` 的内部 `select` 辅助函数同步透传。非脚本调用方（`assembly/entities.ts`、`pmi/query.ts`、`view/pmi-layer.ts`、`resolve-entity-inputs.ts` 的字符串分支）不传第 5 参，因此 op 槽位字符串、`SelectorSpec.selector` 中含 `%BEZIER` 时一律在 `getSubShapes` 之前抛 `E_SELECTOR_KERNEL_REQUIRED`（两核同报）；而调用方先用 `cad.faces(shape, '%BEZIER', { kernel: 'occt' })` 在 occt 上得到 `Selection` 再传给 op 槽位时，走的是 `resolve-entity-inputs.ts` 的 `Selection` 分支（只读已解析 ordinal，不重跑字符串选择器），在 occt 上正常可用。

内部无门禁 ordinal 访问器（避免给 `items()`/`first()` 加门禁后打断内部链路）：

- 在 `src/api/selection.ts` 中新增一个导出内部函数 `selectionRefsOf(sel: Selection): readonly EntityRef[]`（JSDoc 标注 `@internal` 与「内部 ordinal 顺序访问，不经脚本面 kernel 门禁」），直接由 `_ordinals` 生成冻结 `EntityRef[]`。类内私有方法或模块内取值函数供 `items` / `first` / `nth` 在通过 `assertPositionalKernelOptions` 后复用，避免递归调用已加门禁的公共方法。
- 下列全部内部调用点统一改为调用 `selectionRefsOf(...)`（不经过公共 `items()`/`first()`）：
  - `src/api/selection.ts` 内 3 处：`selectionHandles`、`selectFromSelection`、`explainSelectionObject`（`selectionFromOwner` 等构造阶段不依赖 `items()`）。
  - `src/api/entity.ts` 1 处：`expandFaceArg` 的 `return [...v.items()]` 改为 `return [...selectionRefsOf(v)]`（保证 `sharedEdge` / `sharedEdges` 在 SMLib 上传入 `Selection` 仍可用）。
  - `src/api/internal/resolve-entity-inputs.ts` 1 处：`value.items()` 改为 `selectionRefsOf(value)`（保证 op 槽位传入普通 common `Selection` 在 SMLib 正常解析）。
  - `src/api/pmi/query.ts` 1 处与 `src/api/view/pmi-layer.ts` 2 处：`t.items()` / `target.items()` 改为 `selectionRefsOf(...)`。
  - `src/api/assembly/entities.ts` 的 `return target.first()`：该分支上方已保证 `target.count !== 0`，改为 `return selectionRefsOf(target)[0]!`，消除 SMLib 上装配实体解析误抛 `E_SELECTOR_KERNEL_REQUIRED`。
- 全仓检索 `\.items\(\)` 与 `\.first\(\)` 确认没有遗漏其它 `Selection` 接收者；`Selection` 不新增 `[Symbol.iterator]` 或其它未受门禁的位置迭代接口。实施后断言 `Selection` 原型上的位置读取方法只有 `nth`、`first`、`items`（受门禁），而 `unique`、`count`、`explain` 无门禁。

### 3.4 `faceN` / `edgeN` / `vertexN` 移入 `occt` 命名空间

脚本面变化：

- 从 `src/api/api-namespace.ts` 删除 `import { edgeN, faceN, vertexN } from './subshape'` 及返回对象字面量中的 `edgeN,`、`faceN,`、`vertexN,` 三行。`faceN` 等三者不在 `arg-spec.ts` 与 `script-face-manifest.ts` 中，只来自这个字面量，因此依次运行 `npm run gen:surface` 与 `npx tsx packages/core/scripts/gen-symbol-table.ts`（`gen:surface` 不含 `gen-symbol-table.ts`，后者单独生成）后，`src/lang/symbol-table.generated.ts` 会同步移除三者；随后重跑 `npm run gen-ops-api-inventory` 同步手册章节。
- `src/api/engine-namespaces.generated.ts` 与 `packages/core/scripts/gen-engine-namespaces.ts` **不改**：三者从来不是 `OcctKernel` 原生方法，不在 occt-wasm 分类台账 JSON 与 `OCCT_NAMESPACE_METHODS`（143 个原生方法）里；`CAD_OCCT_ONLY` 里也从来没有 `faceN`。
- 在 `src/api/engine-namespaces.ts` 中实现本地分发：
  - 定义本地常量 `OCCT_SHAPE_QUERY_METHOD_NAMES = ['edgeN', 'faceN', 'vertexN'] as const` 与对应包装函数表（直接 `import { edgeN, faceN, vertexN } from './subshape'`；`subshape.ts` 不反向依赖 `engine-namespaces.ts`，无循环 import）。
  - `buildNamespace` 增加可选参数 `localMethods?: Record<string, (...args: unknown[]) => unknown>`，在构建 `ns` 对象时把这些本地方法合并进 target（包 `Proxy` 之前），`createOcctNamespace()` 传入包装好的 `faceN` / `edgeN` / `vertexN`。
  - 每个包装函数的执行顺序固定为：先 `requireEngine('occt', 'occt', name)`（非 occt 且非 `brep_mock`/`null` 抛 `FaijsError('E_ENGINE_MISMATCH')`，脚本边界实测落在 `result.failedAt.code === 'E_ENGINE_MISMATCH'`），再直接调用 `faceN(rawArgs[0] as Shape, rawArgs[1] as number)`（**不经过 `toNative` / `fromHandle`**，因为 `subshape.ts` 的入参是 faijs `Shape`、返回值本身已是 `fromBrep` / `fromBrepCurve` 包装好的子 `Shape`）。
  - 错误优先级因此为：`occt.faceN` 的门禁先于参数检查——在 smlib 上即使传 `n = 0` 也报 `E_ENGINE_MISMATCH`；在 occt 上再按 `subshape.ts` 的既有顺序报 `E_SUBSHAPE_BAD_ORDINAL`（非整数或 `<1`）→ `E_SUBSHAPE_NO_BREP` → `E_SUBSHAPE_OUT_OF_RANGE`。测试按此顺序断言。
  - `OCCT_NAMESPACE_METHOD_NAMES` 改为 `Object.freeze([...OCCT_NAMESPACE_METHODS.map((m) => m.name), ...OCCT_SHAPE_QUERY_METHOD_NAMES])`（长度由 143 变为 146）。`src/cad-runtime/engine-check.ts` 的 `OCCT_METHODS` 读的就是 `OCCT_NAMESPACE_METHOD_NAMES`，因此 `rt.check(code, { engine })` / `analyzeEngineCompatibility` 无需改代码即可自动把 `occt.faceN` 在 occt 判为 `ok`、在 smlib 判为 `unsupported`（`verdict: 'blocked'`）。同步更新 `engine-namespaces.ts` 文件头说明（`occt` 命名空间除 occt-wasm 独有原生方法外，还暴露 3 个 OCCT-only 的 FreeCAD 序号查询函数，输入输出为 faijs `Shape` 而非裸句柄）。
  - 原 `cad.faceN` 移除后的脚本错误（`createRuntime` 下实测）：执行 `cad.faceN(b, 1)` 返回 `result.failedAt.code === 'E_UNKNOWN_MEMBER'`，消息为 `E_UNKNOWN_MEMBER: cad has no "faceN" ...`；`analyzeEngineCompatibility` 对 `cad.faceN` 因 `cadKernelOf('faceN')` 为 `undefined` 返回 `status: 'unknown'`（`verdict` 为 `'unknown'`），同时 `runtime.check` 的符号检查依据 `symbol-table.generated.ts` 给出函数不存在诊断。
- 返回值与用途边界：`occt.faceN` / `edgeN` / `vertexN` 返回**独立几何子 `Shape`**（空 mesh 载荷 + 子句柄，FreeCAD 1 起始序号），不是 `EntityRef` 或 `Selection`。它可用于接收几何 `Shape` 的形参（如 `wireFromEdges`、`fillSurface` 的 `supportFace`），**不能直接填进 `fillet` / `chamfer` / `shell` / `draft` 的拓扑实体槽**（这些槽拒绝独立子 Shape，拓扑槽应使用选择器字符串、`cad.edge`/`cad.face` 返回的 `EntityRef` 或 `Selection`）。
- TS 库面保持兼容：`src/api/subshape.ts` 的 `edgeN` / `faceN` / `vertexN` 函数实现不动，继续从 `src/api/index.ts`（`@faicad/faijs/api` 子路径）具名导出，签名不变（`api-surface-snapshot` 对 `./api` 的这三个 valueExport 类型签名不变，不产生破坏性 diff）。
- `src/api/subshape.ts` 的 JSDoc 必须清理与更新：
  - 删掉三个函数 JSDoc 上的 `@group`（以及脚本 op 专用的 `@name` / `@inputs` / `@async` / `@qual` 标签），保留标准库函数 JSDoc 所需的描述、`@param`、`@returns`、`@example`。原因：`scripts/gen-ops-api-inventory.ts` 的 `collectOps` 只收集含 `@group` 的注释块，且第 569 行会断言「有章节但不在符号表」为 ghost 并抛错；去掉 `@group` 后手册不再为它们生成章节，也不会报 ghost。`verify-script-face-jsdoc` 按符号表脚本面检查，它们移出符号表后不再按脚本 op 检查。
  - 重写头部说明与 `@returns`/`@example`：规范脚本调用形态写成 `occt.faceN(shape, n)`（遵循 `docs/AGENTS.md` 的「JSDoc 只写一个 canonical form」规则，不在正文示例里留 `cad.faceN`）；删掉当前文件头第 6 行与 `@returns` 第 62 行引导用户使用 `cad.faces/edges/vertices(shape).nth(n-1)` 做拓扑槽替代的说法，改为引导拓扑槽使用选择器字符串或 `EntityRef`/`Selection`。
- 其它引用了 `.nth(0)` 作为推荐示例的 JSDoc 一并改为 canonical 写法：`src/api/fillet-variable.ts` 的 `@param edge`（当前示例 `cad.edges(shape).nth(0)` 改为选择器字符串或 `cad.edges(shape, sel).unique()`）。

### 3.5 smlib-wasm 0.1.2 门面升级

仓库 `C:\my\Faicad\smlib-wasm`，修改 `facade/src/geometry.cpp` 与 TS 类型注释/测试，`package.json` 版本升为 `0.1.2`：

- `smw_curve_type`（保持 0–3、6 旧含义，补 4、5、7）：
  - 编码：`0=line 1=circle 2=ellipse 3=bspline 4=hyperbola 5=parabola 6=other 7=offset`。
  - `dynamic_cast` 判定顺序：`SmLine` → `SmCircle` → `SmEllipse` → `SmHyperbola` → `SmParabola` → `SmOffsetCurve` → `SmBSplineCurve` → `6`（other）。`SmCircle` 在 `SmEllipse` 之前判，`SmEllipse` / `SmHyperbola` / `SmParabola` 在 `SmBSplineCurve` 之前判。
  - 同步更新 C++ 顶部编码注释与 `ts/src/index.ts` 中对应的编码注释/类型映射（若 TS 层有数字到字符串的转换，确保新增编码落到正确小写名，未识别仍落 `other`）。
- `smw_surface_type`（保持 0–5、6 旧含义，补 7、8、9）：
  - 编码：`0=plane 1=cylinder 2=cone 3=sphere 4=torus 5=bspline 6=other 7=revolution 8=extrusion 9=offset`。
  - `dynamic_cast` 判定顺序：`SmPlane` → `SmCylinder` 或（`SmCone` 且 `IsCylinder()`）→ `SmCone` → `SmSphere` → `SmTorus` → `SmSurfOfRevolution` → `SmSurfOfExtrusion` → `SmOffsetSurface` → `SmBSplineSurface` → `6`（other）。
  - 圆柱修复点就在 `SmCone` 分支前合并判定 `IsCylinder()`：圆柱面（半角 0 的 `SmCone`）返回 `1`，真正半角非 0 的圆锥返回 `2`。`SmSphere` / `SmTorus` 先于 `SmSurfOfRevolution`，`SmSurfOfRevolution` / `SmSurfOfExtrusion` 先于 `SmBSplineSurface`。
- 构建与测试（按实际脚本名执行，不新增 wasm 导出）：
  1. `npm run build:wasm` → `npm run build:wasm:js` → `npm run build:ts`（刷新 native EH 与 JS EH 两套 wasm 和 TS 产物）。
  2. `npm test`（p0 + p1 冒烟）、`node test/ts-smoke.mjs`（已改好的圆柱侧面断言 + 顶底面断言，并补圆锥侧面仍为 `2`、`SmHyperbola`/`SmParabola`/`SmSurfOfRevolution`/`SmSurfOfExtrusion`/`SmOffsetSurface` 正例编码断言；若某个类型在 JS 包装层构造不便，则在 `test/p0-smoke.mjs` 或 `test/p1-ownership.mjs` 用原生构造接口补齐正例编码测试）、`npm run test:js-eh`、`npm run gate:imports`。
- 提交并发布：
  - 英文 conventional commit（包含工作区已有的 `test/ts-smoke.mjs` 圆柱断言改动），按仓库 remote 推送到 `gitcode` 与 `origin`。
  - 使用真实用户 npm 配置执行 `npm publish` 发布 `@faicad/smlib-wasm@0.1.2`，随后 `npm view @faicad/smlib-wasm version` 确认 registry 上已是 `0.1.2`。

### 3.6 faijs 的 smlib 适配器修复与依赖升级

在 `packages/core/src/smlib-kernel/smlibKernel.ts` 内做四处修改：

1. **epoch 级稳定顶点句柄**
   - 新增成员表 `vertexByKey: Map<string, BrepHandle>`，与既有 `vertexHandles: Map<number, BrepVec3>` 配套使用；`nextVertexId` 保持单调递增、清空时**不回退**，防止旧引用句柄数值与新分配句柄撞号。
   - `getSubShapes(shape, 'vertex')`（当前第 1450–1467 行）对真实 SMLib owner（Solid / Face / Edge）保持现有「按 `edge` 顺序遍历、`edgeVertices` 端点顺序、`toFixed(6)` 坐标字符串去重」逻辑，但把 `seen` 改为查询成员级 `vertexByKey`：key 已存在则复用缓存 handle，不存在才分配 `VERTEX_TAG + nextVertexId++` 并写入 `vertexByKey` 与 `vertexHandles`。
   - 效果：同一 owner 多次枚举返回同一批 handle 且顺序固定；同一几何点在不同 owner（如 face 与 solid）枚举下也拿到同一 handle，`hashCode`（未写 `subShapeOrdinal` 的顶点走 `ordinalHash(h, 0)`，epoch 内稳定）与 `isSame`（`a === b`）在 `handlesToOwnerOrdinals`（`topology/entity/ref.ts`）里能匹配上，`E_ENTITY_STALE` 消除。
   - 在 `releaseAllExcept` / `dispose`（及现有清理 `vertexHandles` 的位置）同步清空 `vertexByKey`；清空后旧合成 handle 不在两张表中，`vertexPosition` 仍按现状报不可用。
2. **`containsPoint` 非 Solid 返回 `false`**（当前第 1648–1668 行）
   - 保留开头 `compoundKidsOf(shape)` 递归分支。
   - 取 `n` 后**先判合成句柄**：`if (isSynthetic(n)) return false`（合成 vertex、合成 wire 都不是 SMLib 实体 id，绝不能继续往下调 `k.kindOf(n)`，否则 `smw` 层对未知 id 会报错）。
   - 再判原生句柄：`if (k.kindOf(n) !== SmwKind.Solid) return false`（替换现在的 `throw new Error(...)`）。
   - 这与 OCCT 实测 `containsPoint(faceHandle, ...) === false` 一致；对开放面法向，`orientedFaceNormal` 在 `containsPoint` 返回 false 时两核走同一条回退路径。
3. **`getSubShapes` 非实体与合成 vertex/Edge 自包含对齐 OCCT 实测矩阵**
   - OCCT 实测矩阵为：`solid→solid=[自身]`，`face→face=[自身]`、`face→edge/vertex` 非空、`face→solid/shell=[]`，`edge→edge=[自身]`、`edge→vertex` 非空、`edge→solid/shell/face=[]`，`vertex→vertex=[自身]`、`vertex→其它=[]`，且 `type === 'solid'` 在非实体上返回 `[]`。
   - 修改点：
     - `isSynthetic(n)` 分支中识别合成 vertex（`vertexHandles.has(n)`）：`type === 'vertex'` 返回 `[shape]`（自包含），其余类型（含 `edge`、`face`、`solid`、`shell`）返回 `[]`（现有第 1416–1421 行对 vertex 返回 `[]` 的分支一并修正；`type === 'edge'` 对 vertex 最终也返回 `[]`，与 OCCT 一致）。
     - 原生句柄第 1425 行：`type === 'solid'` 改为 `kind === SmwKind.Solid ? [shape] : []`。
     - 原生句柄第 1426 行：`type === 'shell'` 对非 Solid（Face、Edge 等）返回 `[]` 替代 `unsupported(...)`；**Solid 上的 `type === 'shell'` 维持现状不动**（SMLib arena 无独立 Shell 句柄类型，返回 `[solid]` 是既有 L1 非选择器行为；选择器链只查 `face | edge | vertex` 三类，永远不触碰 `'shell'`/`'solid'`，不在本次顺带伪造 shell kind）。
     - 补原生 Edge owner 自包含与面查询：`type === 'edge' && kind === SmwKind.Edge` 返回 `[shape]`，`type === 'face' && kind === SmwKind.Edge` 返回 `[]`（修复前落到末尾 `unsupported` 抛错，连 Edge owner 的 `vertex` 枚举也因内部取 `edge` 失败而抛 `E_ENTITY_STALE`）。
4. **类型编码映射**
   - `curveType` 适配映射补 `4 → 'hyperbola'`、`5 → 'parabola'`、`7 → 'offset'`（`6` 及未知码仍映射为 `'other'`）。
   - `surfaceType` 适配映射补 `7 → 'revolution'`、`8 → 'extrusion'`、`9 → 'offset'`（`6` 及未知码仍映射为 `'other'`）。

依赖升级（faijs 仓）：

- 把 `packages/core/package.json` 的 `devDependencies["@faicad/smlib-wasm"]` 从 `^0.1.0` 改为 `^0.1.2`；在仓根执行 `npm install` 刷新根 `package-lock.json`，并确认 `node_modules/@faicad/smlib-wasm/package.json` 的 `version` 实际为 `0.1.2`（仅改 package.json 不刷新 lockfile 会让 `npm ci` 与本地测试继续用 0.1.0 旧 wasm）。注意 `set-version.mjs` 的 family 限制，不调用它去改这个外部 wasm 包。
- 若下游宿主工程（如 `app_faicad` 或自建 loader）直接安装并注入自己的 `@faicad/smlib-wasm`，在集成说明中提醒宿主同步升级到 `0.1.2`；本次 faijs 代码改造不以 `app_faicad` 的改动为前置，也不擅自修改非 faijs 仓的业务代码。

## 4. 回归测试

### 4.1 测试运行器设计（必须避开 `new CadRuntime` 裸构造陷阱）

实测确认：直接 `new CadRuntime(ports, { cad: createApiNamespaceWithEditorOps() })` **没有注册 `occt` 库绑定**，脚本里写 `occt.faceN(...)` 会在 metadata 提取阶段抛出未走 `result.failedAt` 的异常：`ParseError: unknown identifier "occt" (not declared, not a known namespace)`，其 `code === 'E_SECURITY'`、`ruleId === 'SEC_FREE_IDENT'`。因此脚本端到端测试一律用 `createRuntime`（`src/cad-runtime/runtime.ts`）构造，它内部已注册 `cad`、`occt`、`smlib` 保留绑定（`occt` 为 `autoLift: false`）。

新建矩阵测试 `packages/core/test/topology/selection/selector-kernel-compat-matrix.test.ts`，采用两层执行方式，兼顾真实脚本链路与可精确断言的返回值：

1. 引擎隔离 helper：每个用例（或每个引擎分组 `beforeEach`）先 `__resetEngineRegistriesForTests()`，按目标引擎执行 `initOcctWasm()` + `registerOcctBrepEngine()`（occt）或 `registerSmlibBrepEngine()`（smlib），再 `await getActiveBrepEngine()`。所有涉及 `createRuntime` 的用例按引擎串行切换，不在并发测试间共享全局引擎注册表（`describe` 默认串行，文件内不开启并发 `it.concurrent`）。
2. 端到端脚本 helper `runScriptOnEngine(eng, scriptLines: string[])`：
   - 用 `createRuntime({ events: { emit: () => undefined } } as HostPorts)` 创建运行时；脚本以 `\n` 拼接（**严格一行一条语句**，禁止分号多语句与裸表达式语句——后者实测报 `E_STATEMENT: bare expression statements not allowed`）。
   - 用 `try { const r = await rt.execute(code); return { result: r, thrown: undefined } } catch (e) { return { result: undefined, thrown: e } }` 捕获；断言失败类用例时同时检查「没有意外 reject 到外层」且 `result.failedAt?.code` 等于期望码（或外部异常 `.code` 兜底断言并标注应走 `failedAt`）。
   - 需要读选择器结果的脚本用例：脚本内用 `cad.explainSelector` 不可直接读普通返回值时，改用 `shape.keep()` 把建模产物写进 `brepSolids`，TS 侧从 `result.brepSolids` 拿到 owner `Shape`，再调用脚本命名空间同源函数断言。
3. 命名空间函数直调层（用于大量表驱动一致性比对）：从 `createRuntime` 实例取脚本实际挂接的 `cad` 与 `occt` 命名空间函数引用（或直接调用 `createApiNamespace()` / `createOcctNamespace()` 中同一批函数对象），在当前引擎上下文（engine 已按步骤 1 注册并激活）直接调用 `cadNs.faces(shape, sel, options)`、`occtNs.faceN(shape, n)`、`sel.items(options)` 等。这样可以直接读取返回的 `Selection`、`EntityRef`、`Shape`、`SelectorExplanation`，比对数量、几何集合与 explain 字段，不必通过 `.faijs` 变量语法间接取值；同时关键门禁路径保留第 2 类端到端脚本测试覆盖 parser / metadata / `runtime.check`。

脚本执行注意：`occt` 命名空间内建门禁 `requireEngine` 用的是 `getActiveBrepEngineId()`，而矩阵测试通过注册表切换了活动引擎，`createRuntime` 不会重置已注册的活动引擎（`ensureOcctDefaultEngine` 在无引擎时才注册 occt）——测试里每个引擎分组在构造 runtime 前已完成目标引擎注册并断言 `getActiveBrepEngineId() === eng`，防止环境默认 occt 串台到 smlib 用例。

### 4.2 双引擎矩阵用例（`support: 'both'`）

表项结构：`{ name, makeShape(eng), kind, selector, support, expect?: ... }`。对 `both` 用例在两核分别求值，断言两边都成功，且**归一化几何集合一致**（面比 `geomType()` + bbox 中心坐标 + 数量，边比 `geomType()` + 端点/中点坐标 + 长度容差，顶点比精确点坐标 + 数量；坐标比对容差 `1e-3` mm，角度/方向容差 `1e-4`），同时每条用例断言**至少一边非空还是按预期命中数**（明确标 `expectCount` 或 `expectNonEmpty` / `expectEmpty`，不允许「两边都返回 0 就默默算通过正例」）。

覆盖清单：

- 面/边方向与组合（fixture：box 及 rotate 后的 box）：`>X` / `<X` / `>Y` / `<Y` / `>Z` / `<Z`、`>Z[0]` / `>Z[-1]` / `<Z[0]`、`>>Z` / `<<Z` / `>>Z[0]` / `<<Z[0]`、`+Z` / `-Z`、`|Z` / `#Z`、`top` / `bottom` / `front` / `back` / `left` / `right`、`%PLANE and >Z`、`>Z or <Z`、`>Z exc >X`、`not |Z`。期望值在两核一致的前提下按 OCCT 先标定并核对几何合理性。
- 面类型正例：`%PLANE`（box 6 面）、`%CYLINDER`（cylinder 侧面 1 面、`fillet` 后 box 的圆柱角面全部命中）、`%CONE`（cone 侧面）、`%SPHERE`（sphere）、`%TORUS`（torus，两侧均为 1 面）。重点断言 SMLib 修复后 `%CYLINDER` 不再混入圆锥、`%CONE` 不再混入圆柱侧面与 fillet 圆柱面。
- 边类型正例（`common`）：`%LINE`（box 12 边非空、两核集合一致）。`%CIRCLE` / `%ELLIPSE` 归入 occt-only 后移到 §4.3 测试：在 OCCT 声明 `{ kernel: 'occt' }` 用 cylinder 圆边 / `ellipseEdge` 夹具断言非空正例，在 SMLib 验证未声明 `E_SELECTOR_KERNEL_REQUIRED`、声明后 `E_BREP_UNSUPPORTED`。
- 其余 occt-only 类型原子（`BEZIER`、`BSPLINE`、`REVOLUTION`、`EXTRUSION`、`OFFSET`、`OTHER`、`HYPERBOLA`、`PARABOLA` 连同 `CIRCLE`、`ELLIPSE`）：测试期望从 `SELECTOR_KERNEL_OVERRIDES` 读取类型集合生成参数化用例，**与静态表严格同步，绝不硬编码分裂的两份期望**；在 box/cylinder/cone/sphere/torus/filletBox 上分别断言「未声明两核 `E_SELECTOR_KERNEL_REQUIRED`」「声明后 OCCT 成功（或按具体夹具非空正例断言）且 SMLib 报 `E_BREP_UNSUPPORTED`」。
- 顶点选择（本次适配器修复后全部非空）：
  - `cad.vertices(b)`、`cad.vertices(b, '>Z')`（期望非空且两核几何集合一致，OCCT 实测基准为 4 个顶点；`'>Z'` 走 `minmax` 不走 `isDirectionCandidate`，所以顶点可用）、`cad.vertices(b, '<Z')`、`cad.vertices(b, 'top')`、`cad.select(b, { kind: 'vertex', selector: '<Z' })`。
  - 链式与邻接：`cad.faces(b, '>Z').vertices()`、`cad.faces(b, '>Z').edges()`、`cad.edges(b, '|Z').vertices()`（边 `|Z` 是 `parallel`，`LINE` 边满足 `isDirectionCandidate`；`edges` 取完再链式 `.vertices()` 验证 face→edge→vertex 多跳句柄稳定）。
  - 显式负向/边界语义：`cad.vertices(b, '>Z[0]')` 两核均为 **0 命中**（`isDirectionCandidate` 对 vertex 为 false）；`cad.vertex(b, 'top')` 在 box 上两核均报 `E_SELECTION_NOT_UNIQUE`（4 个顶面顶点）；`vertex` 单选正例改用先确认只有 1 个候选的形状或选择器组合（标定后写死 `expectCount: 1`）。
  - `cad.explainSelector(b, 'vertex', '<Z')` 与 `cad.explainSelection(cad.vertices(b, '<Z'))`：两核 `selectedCount` 与非空 `trace` 结构可用，`explain` 在 SMLib 上不触发 `items()` 门禁。
- face Shape 作为 owner：
  - 先用 TS 导出 `faceN(b, 1)`（或脚本 `occt.faceN` 在 occt 上产出后仅用于本地 owner 夹具，保证两核测试输入各自为合法 Face `Shape`）取一张平面 Face Shape `fShape`，对 `fShape` 调用 `cad.faces(fShape, '>Z')`、`cad.faces(fShape, '>Z[0]')`、`cad.faces(fShape, 'top')`、`cad.faces(fShape, '+Z')`、`cad.faces(fShape, '|Z')`、`cad.explainSelector(fShape, 'face', 'top')`。
  - 两核均不抛异常且选中结果一致（SMLib 的非 solid `containsPoint` 返回 false 后与 OCCT 的 `orientedFaceNormal` 回退一致）。
- `Selection` 非位置成员：`cad.faces(b, '>Z').count`（两核一致）、`cad.face(b, '>Z')` / `cad.edge(b, '>Z and >Y')`（单选 `.unique()` 路径）成功返回 `EntityRef`；`sharedEdge` / `sharedEdges` 传入两个 `Selection` 在 SMLib 上不抛 `E_SELECTOR_KERNEL_REQUIRED` 且两核公共边几何集合一致。
- op 槽位与非 BREP：
  - 常见选择器字符串槽位（如 `fillet` 的边选择器、`shell` 面选择器——注意 `chamfer` / `loft` 是 `partial` 成员，矩阵优先选用全参数路径已双核一致的 `fillet` / `draft` 等已验证 op）两核成功；传入 common `Selection`（如 `cad.faces(b, '>Z')`）到面槽位在 SMLib 不因内部 `items()` 报错。
  - mesh-only Shape（无 BREP 句柄）调 `cad.faces` / `shape.faces` / `evaluateSelectorOrdinals` 两核均抛 `E_TOPO_MESH_UNSUPPORTED`（且发生在选择器 kernel 门禁之前的 BREP 检查处，错误顺序测试单独钉住）。

`[k]` 簇边界与投影数值专项测试（对应用户补充要求）：

- 合法语法矩阵：只使用 `>A[k]`、`<A[k]`、`>>A[k]`、`<<A[k]`（含 `k = 0` 与负整数 `k = -1`）。**不把 `+A[k]` / `-A[k]` / `|A[k]` / `#A[k]` 放进成功用例**（它们不是合法语法）；单独写语法负向断言：`parseSelector('+Z[0]')` 抛 `SyntaxError`，`cad.faces(box, '+Z[0]')` 在两核均报 `E_SELECTOR_BAD_INPUT`。
- 双核一致簇选择矩阵：选投影簇间距大于数值包线的 fixture 组合，覆盖 box、cylinder、cone、sphere、torus（单面 torus 的 `>Z[0]` / `>Z[-1]` 为单簇极值）及带多面体的 fillet 后 box（对 `fillet` 夹具先核对两核候选面划分一致，若某 fillet 组合面数不一致则换用已验证面划分一致的 fillet 夹具并在注释写明），面/边/顶点分别跑 `>A[0]`、`<A[0]`、`>A[-1]`、`>>A[0]`、`<<A[0]`，断言两核选中的簇几何集合一致且簇内各实体的投影键彼此相差 `<= NTH_TOLERANCE`。
- torus 质心数值包线标定测试（固化探针结论为长期测试）：
  - 对 `cad.torus(20, 5)` 的 `surfaceCenterOfMass` 分别在两核取值，钉住当前实测包线：OCCT 质心距原点 `< 1e-9`，SMLib 质心偏离原点模长在 `(1e-4, 3e-3)` mm 区间内且接近当前实测 `2.81e-4` mm（±`0.5e-4` mm 邻域，并注明这是 SMLib `SmApiFaceComputeCentroid` 精度钳制导致的已知包线；若未来门面提高了积分精度使该偏差缩小，此标定测试需同步收紧——测试注释写明「数值包线随内核精度改善而收紧，不作无限期放任」）。
  - 另构造一组投影键间距落在包线附近的对照夹具（若可稳定构造）记录 `explainSelector` 的两核簇 key，验证 `trace` 报告的 `clusters` key 差与质心包线量级一致；对必然随机的近并列簇不做「两核选中集合恒等」假断言，而是在测试与 `docs/topology.md` 中写明 `3e-3` mm 投影间距的跨核使用边界。

### 4.3 occt-only 与拒绝路径测试（全部用 `createRuntime` 与命名空间直调双覆盖）

1. occt-only 类型原子（全部 10 个 `SELECTOR_KERNEL_OVERRIDES` 键对应的类型，重点覆盖 `%BEZIER` 与大小写 `%bezier`、`%CIRCLE`、`%ELLIPSE`、`%BSPLINE`、`%OTHER`）：
   - 未声明 `{ kernel: 'occt' }`（含完全不传 options 与传 `{}`）：在 occt 与 smlib 两核上调用 `cad.faces` / `cad.edges` / `cad.face` / `cad.edge` / `cad.select(shape, {kind, selector})` / `cad.explainSelector` / `shape.faces` / `sel.faces` 都失败，`failedAt.code`（或直调 `.code`）严格等于 `'E_SELECTOR_KERNEL_REQUIRED'`。
   - 复合表达式 `not %BEZIER`、`%PLANE or %BEZIER`、`%PLANE and not %BEZIER`、`%CIRCLE and >Z` 等同样未声明即报 `E_SELECTOR_KERNEL_REQUIRED`（验证 AST 递归遍历，不是只查顶层节点）。
   - 声明 `{ kernel: 'occt' }`：occt 上成功；smlib 上失败且 `.code === 'E_BREP_UNSUPPORTED'`。
   - OCCT 非空正例：`occt.makeBezierEdge` 构造的边句柄经 `evaluateSelectorOrdinals`（带 `{ kernel: 'occt' }`）断言至少 1 条 `BEZIER` 边命中；cylinder 圆边 `%CIRCLE`（OCCT 1 条/多条圆边）、`ellipseEdge` 在 OCCT 的 `%ELLIPSE` 也断言非空命中。
2. op 槽位与 `SelectorSpec` 不带 options 的边界：
   - `fillet` 等拓扑槽直接传字符串 `'%BEZIER'` 在两核均报 `E_SELECTOR_KERNEL_REQUIRED`。
   - 持久化 `SelectorSpec`（如装配实体或 PMI 查询中的 `{ kind: 'face', selector: '%BEZIER' }`，其 TS 类型上不含 `kernel` 键）在两核走 `evaluateSelectorOrdinals` 时也报 `E_SELECTOR_KERNEL_REQUIRED`；`@ts-expect-error` type test 钉住 `SelectorSpec` 不接受 `kernel` 属性（防止有人把 `kernel` 泄进持久化 spec）。
   - 在 occt 上先 `cad.faces(box, '%BEZIER', { kernel: 'occt' })` 得 `Selection` 再传给允许接收 `Selection` 的 op 槽位解析路径，不因选择器声明问题报错（空选择集报 op 自身的空槽错误或按该 op 空集语义处理，断言不抛 `E_SELECTOR_KERNEL_REQUIRED` / `E_BREP_UNSUPPORTED`）。
3. `faceN` / `edgeN` / `vertexN` 命名空间归属：
   - 存在性：`createApiNamespace()` 不含 `faceN` / `edgeN` / `vertexN`；`SYMBOL_TABLE`（`symbol-table.generated.ts`）不含这三个键；`CAD_KERNEL_MAP` / `cadKernelOf` 对它们返回 `undefined`；`createOcctNamespace()` 含这三个函数。
   - 脚本执行 `cad.faceN(b, 1)`（`createRuntime`）：两核 `result.failedAt?.code === 'E_UNKNOWN_MEMBER'`。`rt.check(codeWithCadFaceN, { engine: 'occt' })` 与 `analyzeEngineCompatibility` 对该调用报非 `ok`（`cad` 内核表条目 `status: 'unknown'`，符号检查报不存在）。
   - `occt.faceN(b, 1)` / `occt.edgeN(b, 1)` / `occt.vertexN(b, 1)`：在 occt 引擎成功返回带 BREP 句柄的子 `Shape`，且 `occt.faceN(b,1)` 的结果与 TS `faceN(b,1)` 同句柄；`n = 0`、`n = 1.5` 在 occt 报 `E_SUBSHAPE_BAD_ORDINAL`，超出数量报 `E_SUBSHAPE_OUT_OF_RANGE`，纯 mesh Shape 报 `E_SUBSHAPE_NO_BREP`。
   - 在 smlib 引擎：`occt.faceN(b, 1)` / `occt.edgeN(b, 1)` / `occt.vertexN(b, 1)` 均失败且 `failedAt.code === 'E_ENGINE_MISMATCH'`；`occt.faceN(b, 0)` 在 smlib 也报 `E_ENGINE_MISMATCH`（钉住 `requireEngine` 优先于 ordinal 参数校验）。
   - `rt.check` 预检（`analyzeEngineCompatibility` / `runtime.check(code, { engine })`）：`occt.faceN` 在 `{ engine: 'occt' }` 下 `status === 'ok'`，在 `{ engine: 'smlib' }` 下 `status === 'unsupported'` 且 `verdict === 'blocked'`。更新 `engine-namespaces.test.ts` 的 `OCCT_NAMESPACE_METHOD_NAMES.length` 从 `143` 改为 `146`，断言注释更新为「143 个 occt-wasm 原生独有方法 + 3 个 faijs Shape 级序号查询」。
   - 拓扑槽拒绝独立子 Shape 的既有测试（`entity-slot-inputs.test.ts`）改用直接 import 的 TS `faceN`/`edgeN` 或 `occt.faceN`（在 occt runtime）构造输入，继续断言拓扑槽拒绝独立子 Shape。
4. `Selection.nth(k)` / `first()` / `items()`：
   - 未声明（无 options 或 `{}`）：在 occt 与 smlib 上 `nth(0)`、`first()`、`items()` 全部抛 `E_SELECTOR_KERNEL_REQUIRED`。
   - 声明值非法（`{ kernel: 'smlib' }`、`{ kernel: 1 }`、`'occt'` 非对象直传）：在两核均抛 `E_SELECTOR_BAD_INPUT`（TS 调用点用 `@ts-expect-error` 或 `as unknown as SelectorKernelOptions` 模拟运行时非法值）。
   - 声明 `{ kernel: 'occt' }`：occt 上成功且 `first()` 等于 `nth(0)`、`items()` 为 `EntityRef[]`；smlib 上失败且报 `E_BREP_UNSUPPORTED`。
   - 门禁先于范围检查（钉死确定性错误顺序）：空选择器上 `nth(0, { kernel: 'smlib' })` 报 `E_SELECTOR_BAD_INPUT`；空选择器上 `nth(0)` 报 `E_SELECTOR_KERNEL_REQUIRED`；smlib 上空选择器 `nth(0, { kernel: 'occt' })` 报 `E_BREP_UNSUPPORTED`；occt 上声明正确但越界/空集时 `nth(99, { kernel: 'occt' })` 报 `E_SELECTION_OUT_OF_RANGE`、`first({ kernel: 'occt' })` 报 `E_SELECTION_EMPTY`。
   - 无门禁成员：`unique()`、`count`、`explain()` 在 common 选择器上两核照常工作（包括 `.explain()` 内部读取 refs 不触发 `E_SELECTOR_KERNEL_REQUIRED`）。
5. `options` 参数本身与优先级：
   - 对 `cad.faces` / `cad.select` 等传 `{ kernel: 'smlib' }` 报 `E_SELECTOR_BAD_INPUT`；common 选择器声明 `{ kernel: 'occt' }` 在 occt 可用、在 smlib 报 `E_BREP_UNSUPPORTED`。
   - 校验顺序测试：mesh Shape + `%BEZIER` 未声明 → 先报 `E_TOPO_MESH_UNSUPPORTED`（BREP owner 在前的约定）；非法 `kind` + `%BEZIER` 未声明 → 报 `E_SELECTOR_BAD_KIND`；非法语法（如 `+Z[0]` 或空括号）+ 声明合法 `options` → 报 `E_SELECTOR_BAD_INPUT`；合法 occt-only 语法 + 未声明 options + 当前引擎为 smlib → 报 `E_SELECTOR_KERNEL_REQUIRED`（而不是 `E_BREP_UNSUPPORTED`，因为先看调用方有没有声明）。
6. 静态覆盖守卫（防止后续新增类型漏归类）：
   - 遍历 `grammar.ts` 导出的 `TYPE_NAMES`（当前 16 项），对每个 `t` 构造 `'%' + t` 并用 `parseSelector` 解析成 AST，断言 `requiredKernelForAst` 的归类明确（`'occt'` 或 `undefined`），且 `'%' + t` 在 `t` 位于 `SELECTOR_KERNEL_OVERRIDES` 对应类型集合时返回 `'occt'`，其余返回 `undefined`。
   - 断言 `SELECTOR_KERNEL_OVERRIDES` 的每个键都形如 `'type:' + TYPE_NAMES 中的项`，防止静态表拼错一个不存在的类型名（导致真正的 `%TYPE` 漏进门禁）。这一条能自动抓住键名写错。

### 4.4 既有测试与文档同步修改

- `packages/core/test/api/subshape.test.ts`：
  - 当前第 53–61 行的 `runCode` 用 `new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })`（无 `occt` 绑定），第 76–99 行断言 `SYMBOL_TABLE` 含 `edgeN/faceN/vertexN` 并在脚本中调 `cad.edgeN` / `cad.vertexN` / `cad.faces(b).nth(0)`。
  - 改为：`runCode` 改用 `createRuntime(defaultPorts())`；`SYMBOL_TABLE` 断言反转为不含 `edgeN/faceN/vertexN` 但含 `face`/`edge`/`vertex`/`select`；脚本中的 `cad.edgeN`/`cad.faceN`/`cad.vertexN` 改为 `occt.edgeN`/`occt.faceN`/`occt.vertexN`，脚本中 `.nth(0)` 改为 `.nth(0, { kernel: 'occt' })` 或改用选择器；TS 直调 `faceN`/`edgeN`/`vertexN` 的部分保持可用（验证 TS 导出保留），并补 smlib 引擎下 `occt.faceN` 报 `E_ENGINE_MISMATCH` 与脚本 `cad.faceN` 报 `E_UNKNOWN_MEMBER` 的断言。
- `packages/core/test/topology-entity/entity-slot-inputs.test.ts`：脚本里出现的 `cad.edgeN(b, 1)` 改为 `occt.edgeN(b, 1)` 且 runtime 改用 `createRuntime`（或在 occt 上用 `createRuntime` 执行；该测试要验证的是「独立几何子 Shape 不能塞进拓扑槽」，必须在 occt 引擎下跑才能走到槽位校验，不能在 smlib 下提前撞 `E_ENGINE_MISMATCH`）；TS 直调部分保留从 `src/api/subshape` import。
- 全仓测试检索 `.nth(` / `.first()` / `.items()`：区分 `Selection` 实例与非 `Selection` 对象（如普通数组、`Map` 等），只对 `Selection` 上的脚本/无 options 直调按测试意图分别处理——跨内核一致性测试改用 `.unique()` 或选择器字符串，确需位置语义的测试补 `{ kernel: 'occt' }` 并确保该测试运行在 occt 引擎上（例如 `current-state-selection.test.ts`、`query-parity.test.ts`、`evolution-resolve.test.ts`、`subshape.test.ts` 等）。内部源码若新增 `Selection` 调用一律走 `selectionRefsOf`，源码 `.first()` 调用点（`assembly/entities.ts`）同步改完。
- `smlib-wasm`：`test/ts-smoke.mjs` 沿用并扩展（见 §3.5），新增类型正例编码测试，跑全套指定测试命令。
- 生成物与快照（命令均来自 `package.json` 实际脚本）：
  1. `npm run gen:surface`（重生成 `symbol-table.generated.ts` 与 `script-face-manifest.ts`；改完 `api-namespace.ts` 后必跑）。
  2. 若涉及 `arg-spec` 派生文件之外的变动：`npm run gen:engine-namespaces` 预期**无 diff**（三者不加入它的生成源；若跑出来有 diff，说明误改了 `gen-engine-namespaces.ts` 或分类 JSON，需回查而不是提交漂移）。
  3. `npm run gen-ops-api-inventory`（生成器一次写出 `docs/ops-api-inventory.md`、`.zh.md`、`.i18n.yaml`；随后 `npm run check-ops-api-inventory` 应通过）。
  4. `node scripts/api-surface-snapshot.mjs` 查看 diff（预期包含：`TopoErrorCode` 联合新增 `'E_SELECTOR_KERNEL_REQUIRED'` 的类型签名变化，以及 `./api/selection` 新增 `selectionRefsOf` valueExport；确认无意外子路径或导出被删后执行 `node scripts/api-surface-snapshot.mjs --write` 更新入库快照）。
  5. `packages/core/scripts/gen-api-dts.ts` **不需要改**：已核实 `src/api/api.d.ts` 是由该脚本内的硬编码 `API_ENTRIES` 子集生成，其中根本不含 `faceN`/`edgeN`/`vertexN`/`faces`/`select`/`explainSelector` 等条目，本次签名变化不影响 `api.d.ts`。
  6. 公开 TS 类型签名测试（AGENTS 测试卫生第 5 条）：在 `packages/core/test-d/` 增补（或更新现有选择器相关文件）`expectTypeOf` 正例与 `@ts-expect-error` 负例：`faces(shape, sel, { kernel: 'occt' })` 合法、`{ kernel: 'smlib' }` 报错；`Selection.nth(i, { kernel: 'occt' })` 合法、`Selection.nth(i, { kernel: 'smlib' })` 报错；`SelectorSpec` 不接受 `kernel` 字段；`faceN` 仍可从 `@faicad/faijs/api` 导入。若新增了文件或改动了 `exports` 映射才运行 `node scripts/gen-type-tests.mjs --write` 并保证 `--check` 通过（本方案不新增 `src/api/` 文件，正常只需保证类型测试编译通过）。
- standing docs（双语三件套，不进 `docs/plans` 规则但属于 `npm run doc-sync` 检查范围）：
  - `docs/topology.md`、`docs/topology.zh.md`：已检索到它们包含 `Selection` 成员表、`nth(index)` / `first()` / `items()` 说明、错误码列表，以及第 324 行附近 `cad.edges(part0, '|X').first()` 这类代码示例。必须同步：
    - 更新 `Selection` 成员签名表与说明（`nth`/`first`/`items` 需要 `{ kernel: 'occt' }`，说明 owner ordinal 顺序原因；`unique()`/`count` 通用）。
    - 文中示例改为跨核 canonical 写法（如 `.unique()` 或更精确的选择器字符串；专门演示位置访问的示例显式写 `.first({ kernel: 'occt' })` 并注明仅 occt）。
    - 补充 `cad.faces` / `edges` / `vertices` / `face` / `edge` / `vertex` / `select` / `explainSelector` 的 `options` 参数说明与 `SelectorKernelOptions` 类型（英文/中文一致），写明 `occt.faceN`/`edgeN`/`vertexN` 的脚本入口与 TS 库导入入口的区别、`%BEZIER` 需声明、错误码 `E_SELECTOR_KERNEL_REQUIRED` / `E_BREP_UNSUPPORTED` / `E_UNKNOWN_MEMBER` / `E_ENGINE_MISMATCH`。
    - 在投影选择器段落补充 §2.5 的数值包线说明（曲面质心 SMLib 约 `3e-3` mm 数值误差包线，近并列簇不作为跨核确定簇承诺）。
    - 同步改完两语后执行 `npm run verify-translation-pairing -- --write docs/topology.md` 更新 `docs/topology.i18n.yaml` 哈希，并通过 `npm run doc-typecheck` 与 `npm run verify-type-equiv`（`doc-typecheck` 会编译文档里的 ts 片段，遗漏 options 会直接红）。
  - `docs/error-cookbook.md` 若存在错误码索引（由 `npm run doc-sync` 的链接/引用门禁核对），按 `verify-doc-refs` 结果补齐新错误码条目；其它代码注释里出现 `cad.faceN` 或旧 `.nth` 提示的地方一并清理。

## 5. 实施顺序

按依赖先后分步执行，每步通过对应测试再进下一步，不用全量 CI 试错：

1. **smlib-wasm 门面与测试**（仓 `C:\my\Faicad\smlib-wasm`）：
   - 改 `facade/src/geometry.cpp` 编码与分类顺序、TS 类型/编码注释；沿用并扩展工作区已有的 `test/ts-smoke.mjs` 改动并补正例分类断言。
   - 跑 `npm run build:wasm`、`npm run build:wasm:js`、`npm run build:ts`。
   - 跑 `npm test`、`node test/ts-smoke.mjs`、`npm run test:js-eh`、`npm run gate:imports`，全绿后升 `package.json` 版本到 `0.1.2`，提交并推送到 `gitcode` 和 `origin`，再用真实用户 npm 配置 `npm publish` 发布并用 `npm view @faicad/smlib-wasm version` 核实。
2. **faijs 升级 smlib-wasm 依赖与适配器**：
   - 改 `packages/core/package.json` 的 `devDependencies["@faicad/smlib-wasm"]` 为 `^0.1.2`，仓根 `npm install` 刷新 `package-lock.json` 并核实 `node_modules/@faicad/smlib-wasm` 为 `0.1.2`。
   - 改 `smlibKernel.ts` 的稳定顶点句柄、非 solid `containsPoint`、非实体/合成 vertex `getSubShapes`、类型编码映射。
   - 先跑 SMLib 侧现有测试验证适配器无回归（如 `test/smlib-kernel/`、`test/topology/naming/smlib-selector-geom-identity.test.ts` 与顶点/邻接相关测试），把本方案实测暴露的「非空顶点选择器在 SMLib 抛 `E_ENTITY_STALE`」「face owner 方向选择器抛 `containsPoint`」复现测试固化为测试（先确认修复前红、修复后绿，或对新代码直接断言正确值）。
3. **faijs 选择器 kernel 门禁、`occt.faceN` 与 `Selection` 签名**：
   - 新增 `src/topology/selection/selector-kernel.ts`；`topology/entity/errors.ts` 加 `E_SELECTOR_KERNEL_REQUIRED`；`runtime.ts` 更新 hint 表（含改 `E_SELECTION_NOT_UNIQUE` 提示）。
   - 改 `topology/selection/index.ts` 校验顺序与 AST 透传，给 `api/cadquery-selectors/resolve.ts` 的 `evaluateHandlesTrace` 加可选 AST 参数。
   - 改 `api/selection.ts`（`options` 透传、`nth/first/items` 门禁、`selectionRefsOf` 内部访问器）与全部内部 `.items()`/`.first()` 调用点（`entity.ts`、`resolve-entity-inputs.ts`、`pmi/query.ts`、`view/pmi-layer.ts`、`assembly/entities.ts`）。
   - 改 `api/selection-shape.ts`、`api/entity.ts`、`api/explain-selector.ts`、`api/internal/selector-attach.ts`、`shape.ts` 的签名与 JSDoc（`options` 参数补 `@param` 描述以通过 `verify-script-face-jsdoc` 与 `verify-export-jsdoc`；`SelectorSpec` 保持不动）。
   - 改 `api/engine-namespaces.ts` 加入 `occt` 的三个 Shape 查询方法并扩展 `OCCT_NAMESPACE_METHOD_NAMES`；改 `api/api-namespace.ts` 移除三者；清理 `api/subshape.ts` 的 `@group` 等脚本 op 标签并改写 canonical JSDoc；改 `api/fillet-variable.ts` 的 `.nth(0)` 示例。
   - 运行 `npm run gen:surface` 与 `npm run gen-ops-api-inventory`。
4. **测试、类型测试与 standing docs 落地**：
   - 新增 `selector-kernel-compat-matrix.test.ts`（含 `[k]` 簇矩阵、torus 数值包线测试、静态覆盖守卫），更新 `subshape.test.ts`、`entity-slot-inputs.test.ts`、`engine-namespaces.test.ts`（`146` 与 `occt.faceN` 预检）及其它受影响的 `Selection` 位置调用测试；补 `test-d` 类型断言。
   - 更新 `docs/topology.md` + `docs/topology.zh.md` + `.i18n.yaml`（见 §4.4），处理 `api-surface-snapshot --write`。
5. **分层验证（顺序执行，失败只修当前层）**：
   - 先跑新增与改动的测试文件（`npx vitest run` 指定文件路径），再跑关联回归：selector / subshape / `current-state-selection` / `dual-kernel-selector-acceptance` / `engine-namespaces` / `entity-slot-inputs` / `smlib-kernel` / `topology-evolution` / `query-parity` / `pmi` / `assembly`。
   - 静态与文档门禁：`npm run typecheck`、`npm run lint`、`npm run check-api-coverage`、`npm run doc-sync`、`node scripts/api-surface-snapshot.mjs --check`、`node scripts/check-lockstep.mjs`。
   - `npm run build -w @faicad/faijs` 后跑 `node scripts/check-dist-sync.mjs`（构建后 dist 内 `symbol-table.generated.js` 与源同步）。
   - 上述全部通过后，如需跑 CI 只走 `node scripts/ci.mjs --profile=static`（失败项记录后只重跑失败项，不重复全量刷 CI）。
6. **提交与推送**：
   - faijs 按功能点拆分为英文 conventional commits（例如：① chore(deps) + smlib 适配器双内核修复；② feat(selection) 选择器 kernel 声明门禁与 `Selection` 位置访问门禁；③ refactor(api) `faceN/edgeN/vertexN` 移入 `occt` 命名空间与文档生成物同步——若一次提交更内聚也可合为一个完整功能提交，但必须自洽可编译测试通过），按用户全局规则先 `git pull` 再推送到 `gitcode` 与 `origin`（有冲突解决到测试通过再推），推送后检查 GitHub CI 状态并修复失败。
   - 本计划文档本身在频繁评审修改期间不单独抢先提交代码，随实现或用户确认后再按约定提交；不触碰 `docs/plans/yyyy-mm/` 归档目录。

## 6. 验收标准

- 拓扑历史结论已在文档与测试中体现：SMLib 无 SM_API/wasm 建模 history 导出，`EVOLUTION_CAPABILITY` 中 `smlib` 全为 `false`；选择器不依赖 lineage，历史接口既有门禁行为不变（`cad.evolution` 空记录 / `cad.created` 抛 `E_EVOLUTION_UNAVAILABLE`）。
- 双引擎矩阵全部通过：所有标记 `common` 的选择器与位置无关接口在给定拓扑候选一致的 fixture 上，两核归一化几何集合一致；静态覆盖守卫确认 `TYPE_NAMES` 中每个类型都明确归类，`SELECTOR_KERNEL_OVERRIDES` 无拼错键。
- 10 个 occt-only 类型原子（`BEZIER`/`BSPLINE`/`REVOLUTION`/`EXTRUSION`/`OFFSET`/`OTHER`/`CIRCLE`/`ELLIPSE`/`HYPERBOLA`/`PARABOLA`）严格 occt-only：未声明时两核均报 `E_SELECTOR_KERNEL_REQUIRED`（含复合 AST 与 op 槽位字符串）；声明 `{kernel:'occt'}` 后 occt 可用（含 `occt.makeBezierEdge` 非空 `%BEZIER` 边正例），smlib 报 `E_BREP_UNSUPPORTED`；6 个 common 类型（`PLANE`/`CYLINDER`/`CONE`/`SPHERE`/`TORUS`/`LINE`）在两核非空且几何集合一致。
- `occt.faceN` / `occt.edgeN` / `occt.vertexN` 唯一脚本入口：occt 成功返回子 `Shape`，smlib 报 `E_ENGINE_MISMATCH`；`cad.faceN` 等不存在（脚本 `failedAt.code === 'E_UNKNOWN_MEMBER'`，符号表与 `CAD_KERNEL_MAP` 均不含）；TS 具名导入仍可用；`rt.check` 预检正确标 `ok` / `unsupported`。
- `Selection.nth` / `first` / `items` 强制 `{kernel:'occt'}`：未声明两核报 `E_SELECTOR_KERNEL_REQUIRED`，非法声明报 `E_SELECTOR_BAD_INPUT`，声明后 smlib 报 `E_BREP_UNSUPPORTED`；`unique()`、`count`、`explain()` 及全部内部 `.items()`/`.first()` 消费路径（链式选择、op 槽位解析、`sharedEdges`、PMI、装配）在 SMLib 无门禁误伤。
- `smlib-wasm@0.1.2` 已发布且 faijs `node_modules` 与 lockfile 实际使用 `0.1.2`：`cylinder` 与 `fillet` 圆柱面在 SMLib 上识别为 `%CYLINDER` 而非 `%CONE`；非空顶点选择器在 SMLib 上不再抛 `E_ENTITY_STALE`，顶点 `>Z`/`top` 等选择两核一致。
- 数值契约诚实可测：`[k]` 只在簇间距大于数值包线的夹具上强断言一致，torus 质心包线有专门测试钉住当前值与上限，文档明确记录 `3e-3` mm 量级的投影间距使用边界，没有靠跳过或放宽断言掩盖已知数值差异。
- faijs `typecheck`、`lint`、相关测试、`doc-sync`、`api-surface-snapshot --check`、`check-lockstep`、`check-dist-sync` 全部通过；两仓改动按要求提交并推送两个远端，GitHub CI 状态通过。
