# faijs evolution 记录与 edgeOn / wireOn / faceOn 开发计划

> 日期：2026-12-23 ｜ 状态：**已落地（M0–M5、M7；P1 精度 spike 达标，M6 未触发）**
> 方案出处：Kimi-K3.2-Flash + WorkBuddy
> 目标：让 faijs 的 `cad.evolution` 在真实建模 op 上产出可信的面级与边级演化数据，并提供曲面 UV 贴线/贴面原语
> `edgeOn` / `wireOn` / `faceOn`，为下游 `@faicad/faijs-cadquery` 的 `History` 与 `faceOn` 提供通用数据面与原语。

## §1 目标与下游缺口

`@faicad/faijs-cadquery` 有 6 条 A 类 blocked 依赖本计划能力：

| 下游缺口标签 | 数量 | 代表用例 | 需要的 faijs 能力 |
|---|---|---|---|
| `op:history-subshape` | 3 | `test_history_extrude`（含 `__sides`：`generated(f1.outerWire().edges())` 查侧壁面）、`test_history_sweep`、`test_history_loft` | 输入**边 → 派生结果子形状（侧面是 `Face`）**的映射，以及面级 `generated` / `modified` |
| `history:images` | 2 | `test_imprint__b1_imp`、`test_imprint__b3_imp` | 输入面在结果中的图像面集合（`Images` 语义，不等于 `Generated` 派生面） |
| `op:faceOn` | 1 | `test_faceOn__f2`（球面宿主 + 文本轮廓，`faceOn` 是 `cadquery.func` 自由函数） | 把 `(x,y)` 平面 wire/edge 映射为宿主面 `(u,v)` 域上的曲面上边/线框/面 |

设计边界：

- faijs 只提供通用数据面与原语，不实现 CadQuery 的 `History` 类；`History` 类与 `func.faceOn` 封装归下游。
- 不改动 `cad.subtract` / `cad.extrude` / `cad.loft` / `cad.sweep` 等现有公开 op 的参数签名。
- `edgeOn` 是「平面几何 `(x,y)` → 宿主曲面 `(u,v)`」映射，不做 3D 空间正交投影（`BRepProj_Projection` 语义不在本计划内），也不做成通用包覆/贴花特征引擎。

## §2 现状与代码事实核对

以下事实均按当前源码与本机 `occt-wasm@5.28.0` 类型及 C++ 实现核对。

### 2.1 evolution 快照链路现状

- **产物演化数据的真实结构**：
  - `packages/core/src/brep/face-evolution.ts:44` 定义 `export type FaceEvolution = Map<number, number[]>`，注释与实现（`face-evolution.ts:99-141` 的 `decodeEvolution`）表明它映射 **`inFaceOrdinal`（0 起输入面序号）→ `outFaceOrdinals`（输出面序号数组）**。
  - `boolean.ts` 等经 `booleanWithRoleTable` / `cutWithHistoryBrep` 等产出 `{ solid, faceEvolution, roleTable }`；`shape.ts` 的 `fromBrep(mesh, holder)` 将 `holder.faceEvolution` 写入 `ShapeSlot.faceEvolution`。
  - 同文件已有 hash 键演化结构：`HashEvolution`（`modified: ReadonlyMap<number, readonly number[]>`、`deleted: ReadonlySet<number>`，`face-evolution.ts:150`）与 `decodeHashEvolution(evo)`（`face-evolution.ts:173`）。`decodeHashEvolution` 注释与 `phase0-kernel-probes.test.ts` 实测记录：**面级 `evo.generated` 的值是输入面派生的中间形，在结果中 0 存活**，不能用来当结果新面列表；新造结果面应按「结果面 hash 减去输入幸存面 hash 减去 `modified` 值集」的补集计算。
  - 多输入布尔：`booleanWithRoleTable` 与 `cutWithHistoryBrep` 调 `decodeEvolution(kernel, evo, a, evo.result)` 只用基体 A 建序号表，工具 B 的 `modified` 面归属丢失；已有 `splitHashEvolutionByOrigin`（`face-evolution.ts:203`）可按 hash 集合拆 A/B，`*Indexed` 解码则天然自带输入归属（见 §2.2）。
- **快照构建处（`packages/core/src/define-op.ts:683-699`）**：
  - `wrapped` 固定为 `async (...args) => Promise<...>`（`define-op.ts:559`），因此所有 `defineOp` op 外部调用都返回 `Promise`，JSDoc 标注 `@async`。
  - `inputs = (callArgs as unknown[]).filter(isGeometryInput)`（`define-op.ts:571`）：只收集**顶层直接传入的 Shape 实参**，嵌套在数组/对象里的 Shape 不进 `inputs`。
  - 产物识别 `firstOut = typeof out === 'object' && out !== null ? Object.values(out)[0] : out`：当 `out` 本身是 Shape 时首键是 `kind` 字符串，`outShape` 为 `undefined`；其它返回对象（含数组 mesh 数据等）也可能误取非 Shape 值。仓库已有类型守卫 `isShape(v)`（`packages/core/src/shape.ts:321`）和 `wrapBrepOne` 产物包装约定（`define-op.ts:248-270`，支持 `isShape` 直通、`Shape[]` 逐项包装、`{ solid, faceEvolution? }` 转 `fromBrep`）。
  - 当前快照只在 `anchor` 非空时写入 `slot.evolution`；随后 `if (outShape && evolution) runtimeLineage.attachEvolution(asStmtId(anchor!.id), evolution)` 直接断言 `anchor!`，放开 `anchor` 硬门时必须同步给这里加 `anchor` 守卫。
  - `runtimeLineage` 与 `ExecutionResult.evolution`：`runtime.ts` 的 `attachEvolutions` 以语句 LHS 变量名（`PartName`）为键收集 `slot.evolution`；`api-namespace.ts:216-218` 把同一个 `evolution` 函数挂在 `cad.evolution`、`cad.history`、`cad.lineage` 三个名字下，改返回类型会同时影响三者。
- **消费端错位（`packages/core/src/topology/evolution-query.ts`）**：
  - 文件头注释与实现把 `slot.faceEvolution` 当作 `Map<outHash, inHash[]>` 消费：遍历 `for (const [outHash, parents] of faceEvolution)`，拿 key 去 `outIndex.byHash` 查、拿 value 去 `inByHash` 查。这与 `slot.faceEvolution` 真实的「`inOrd` → `outOrd[]` 序号映射」在**键值方向和键类型（序号 vs hash）上双重不符**。
  - 后果：一旦修好 `outShape` 而只断言 `coverage === 'exact'` 且 `records` 非空，`outHash` 实际是小整数序号导致 `byHash` 全部查空，测试仍可能因 fallback 分组非空而通过——即「假 `exact`」。M0 验收必须断言**具体哪张输入面映射到哪张结果面**。
  - 现有公开类型：`EvolutionRecord { relation, from: EvolutionRef[], to: FaceTopoRef[], fromRole? }`，`ShapeEvolution { op, coverage: 'exact'|'roles'|'none', records, unattributed, generated, modified, deleted, unchanged }`（`evolution-query.ts:23-45`）。`docs/api-contract.md` §20.3 当前写的字段（`role/type/fromRoles`）与代码实际字段（`relation/from/to`）不一致，M7 一并修正。
- **role-only 分支**：`evolution-query.ts` 对无 `faceEvolution` 但有 `inputRoleTable(outShape)` 的 Shape 走 role-only 分支并返回 `coverage:'roles'`。`box` 等带 `roleTable` 的基本体若被该分支覆盖会产出无来源的 `unchanged` 记录，M0 需明确其口径。

### 2.2 occt-wasm 原生历史与 `*Indexed` 编码事实

- L1 `BrepEvolutionData`（`packages/core/src/brep/engine/types.ts:174-183`）只有 `result` / `modified` / `generated` / `deleted` 四个面 hash 字段；L1 `BrepEngineApi` 只有布尔三项（`primitives.ts:491-493`）和 `filletWithHistory`（`primitives.ts:178`）返回它。
- occt-wasm `EvolutionData`（`node_modules/occt-wasm/dist/types.d.ts:699` 起）还提供：
  - 边级 hash 分段：`edgeModified` / `edgeGenerated`（分段格式 `[inEdgeHash, count, outHash...]`）与 `edgeDeleted`（扁平数组）；
  - 扫掠/放样端盖：`firstShape` / `lastShape`（结果面 hash 数组）；
  - spine 与截面共同扫出的面：`spineGenerated`，编码 `[spineEdgeHash, profileEdgeHash, count, faceHash, ...]`；
  - 计数信息：`inputShapes`（每个被跟踪输入一项 `[hash, faceCount, edgeCount]`）、`resultCounts`（`[faceCount, edgeCount]`）；
  - **`...Indexed` 全族**（`modifiedIndexed` / `generatedIndexed` / `deletedIndexed` / `edgeModifiedIndexed` / `edgeGeneratedIndexed` / `edgeDeletedIndexed` / `firstShapeIndexed` / `lastShapeIndexed` / `spineGeneratedIndexed`）。
- C++ 实现细节（本机 `occt-wasm` 仓库 `facade/generated/kernel.cpp`）：
  - `appendEvolution`（`kernel.cpp:1134-1221`）：
    - 每个被跟踪输入形状追加一项到 `evo.inputShapes`，其**下标（0 起）就是 `*Indexed` 编码里的 `input` 字段**，`input` 不是面/边序号。
    - 记录编码格式：
      - `modifiedIndexed` / `generatedIndexed` / `edgeModifiedIndexed` / `edgeGeneratedIndexed`：`[input, inPos, count, kind, outPos, (kind, outPos)...]`，循环步长 `3 + 2 * count`。`count` 只统计成功定位到结果位置的项（`kernel.cpp:1158-1164` 先过滤 `at >= 0` 再写 count），所以 `count` 与后面 `(kind, outPos)` 对数严格一致。
      - `inPos`（即 `position`）= 该被跟踪输入形状内 `TopologyIndex.of(face|edge)` 的 **0 基序号**：面列表对应面序号，边列表对应边序号。
      - `kind` = `TopAbs_ShapeEnum`（`4`=face、`6`=edge、`7`=vertex）；`outPos` = `result.positionOf(s)`，其实现是 `of(s.ShapeType()).FindIndex(s) - 1`（`facade/src/kernel.cpp:3376`），即**结果中该 `kind` 类型内部的 0 基序号**。
      - 与 L1 对齐：`subShapeHashes(shape, type, bound)`（`kernel.cpp:3851-3864`）和 `getSubShapes(shape, type)` 都用同一个 `TopologyIndex` 的 `of(kind)` 表，因此 `inPos` 直接对应 `subShapeHashes(trackedShapes[input], kindType, HASH_UPPER_BOUND)[inPos]` 的下标，`outPos` 直接对应 `subShapeHashes(result, targetKindType, HASH_UPPER_BOUND)[outPos]` 的下标。
      - `deletedIndexed`：`[input, inPos]` 对（`kernel.cpp:1174-1176`）。
    - `firstShapeIndexed` / `lastShapeIndexed`（`appendSweepCaps`，`kernel.cpp:1384-1391`）：**扁平的结果面 0 基序号数组**（不是分段编码）。
    - `spineGeneratedIndexed`：`[spineEdgePos, profileEdgePos, count, facePos, ...]`，其中 `spineEdgePos` 是 spine 形状内边序号，`profileEdgePos` 是 profile 形状内边序号，`facePos` 是结果面序号（0 基）。注意 `spineGenerated` 循环本身在 `try/catch` 内 best-effort（`kernel.cpp:1399` 起）。
    - **面级 `tracked` 过滤与边级无过滤**：面记录只处理 `inputFaceHashes` 包含的面（`tracked.count(faceHash) != 0`），**边记录遍历输入形状的全部边、不做 `tracked` 过滤**（`kernel.cpp:1194-1202`）。
    - **边历史是 best-effort**：边循环包在 `try { ... } catch (const Standard_Failure&) { return; }` 中。一旦某条边抛异常，函数提前 `return`，后面尚未 `append` 进 `evo` 的边列表（包括已收集在局部 `edgeLists` 里的部分）**全部丢失**——即边列表要么完整 append、要么整组为空，不会出现「半截数组但字段非空」的状态；但跨边覆盖可能整体为空。因此**边级数据是否存在用 `edges` 字段是否挂载表达，不与面级 `coverage:'exact'` 绑定**。
    - `edgeGenerated` 调 `maker.Generated(edge)`：对拉伸/放样/扫掠的**截面边**，返回的是**侧面（`kind=4`，Face）**而不是结果边。这正是 CQ `History.generated(f1.outerWire().edges())` 需要的「边 → 侧壁面」关系。解码必须按 `kind` 分流目标类型，保留 `kind='face'` 的目标，不能过滤成只要结果边。
  - 各 `*WithHistory` 的**被跟踪输入形状列表 `trackedShapes`**（决定 `input` 字段含义）：
    | 原生方法 | C++ 传给 `buildEvolution` 的形状列表 | `input` 含义 |
    |---|---|---|
    | `extrudeWithHistory` / `revolveWithHistory` | `{shape}`（`kernel.cpp:5716,5737`） | `0` = 传入的拉伸/旋转截面 shape |
    | `pipeWithHistory` / `sweepWithHistory` | `{profile}`（`kernel.cpp:5761,5830`） | `0` = profile 截面；**spine 不在被跟踪列表内**，spine 相关面在 `spineGenerated` / `spineGeneratedIndexed` |
    | `loftWithHistory` | 按首次出现去重后的 `wires`（`seen` 集合，`kernel.cpp:5881-5884`） | 去重后第 `input` 个 wire；`inputShapes` 下标与该去重数组一一对应 |
    | `cutWithHistory` / `fuseWithHistory` / `intersectWithHistory` | `{shapeA, shapeB}`（`kernel.cpp:5972`） | `0` = A，`1` = B（边与面列表都按此归属） |
    | `filletWithHistory` / `chamferWithHistory` / `unifySameDomainWithHistory` | `{solid}` / `{shape}` | `0` = 输入实体/形状 |
  - `loftWithHistory` 对每个 wire 调 `appendEvolution`：wire 没有 face，所以面级 `modified/generated/deleted` 为空；截面边到蒙皮侧面的映射在 `edgeGenerated`（`kind=4`）里，两端 cap 面位置在 `firstShapeIndexed` / `lastShapeIndexed`。`loftWithHistory` 内部还经过 `StraightenedLoft` 处理（`kernel.cpp:5874`）。
- `NATIVE_HISTORY_BY_ENGINE.occt`（`packages/core/src/brep/engine/native-history.ts`）当前只有 12 项（布尔三类、fillet/chamfer、translate/rotate/mirror/scale、shell/offset/thicken）；`hasNativeHistory(kind)` 的参数受 `BrepEvolutionKind`（`brep/engine/types.ts:383` 起的联合类型）约束，扩展时必须同步扩 `BrepEvolutionKind`。
- L1 没有 `extrudeWithHistory` / `loftWithHistory` / `chamferWithHistory` 等方法。平台 op 内既有做法（参照 `face-evolution.ts:963-969`）是直调 `getOcctKernel()`（来自 `packages/core/src/occt-kernel/occtKernel.ts`）拿原生 `EvolutionData`，几何/查询操作用 `getBrepApi()` / `getOcctBrepApi()`（`brep/handle-bridge.ts:78,98`）。**本计划不往 L1 `BrepEngineApi` 新增 `*WithHistory` 方法。**

### 2.3 现有建模 op 的分支现状（决定原生历史能接哪些子集）

- **`cad.extrude`**（`api/extrude.ts:649-760`）分支多：单向定长（`projectedExtrude`）、`upTo`/`backwardUpTo`（拉伸后裁切到目标面）、`both`/`backwardLength`（先 translate 再拉伸）、`through`（拉伸 + `cutFromBase`）、`combine:'cut'`（`cutFromBase`），以及 `combine` 合并到基体。`extrudeWithHistory` 只吃 `(shape, dx, dy, dz)`，且 C++ 结果做了 `normalizeSolidOrientation`（`kernel.cpp:5714`）。直接替换裁切/双向路径会改变几何；combine 合并多步结果还需演化合成。
- **`cad.loft`**（`api/loft.ts:56-125`）：
  - `as === 'solid' && ruled && !closed && endPoint === undefined && sections.length === 2` 时走 `tryPlanarRuledLoft` 快路径，直接生成纯平面侧面，**不调 `kernel.loft`**（避免 OCCT ruled loft 产生 B 样条面）。换成 `loftWithHistory` 会改变公开几何面类型。
  - `as === 'surface'` 与 `closed === true` 走 `kernel.loftShell` + `sew` + `makeSolid`。
  - 普通路径 `kernel.loft(wireViews.map(w => w.wrapped), ruled, endPointVec3)`；`loftBrep` 的公开参数只有 `endPoint`（`startPoint` 属于 `loftAdvanced`），而 `loftWithHistory` 的 `vertices` 参数类型是 `{ start?: ShapeHandle; end?: ShapeHandle }`（顶点句柄，需创建后释放），不是坐标。
- **`cad.sweep`**（`api/sweep.ts`）：occt 的 L1 `kernel.sweep` 映射为 `sweepPipeShell(f, sp, false, false)`（默认圆角 transition）；`pipeWithHistory` 是 `BRepOffsetAPI_MakePipe`；`sweepWithHistory` 是 `sweepFull`，默认 `TransitionMode.Transformed`（`index.d.ts:905` 注释明确提示默认 transition 不同）。三者几何与 transition 不天然等价。

### 2.4 `wireOn` / `edgeOn` / `faceOn` 现有资产与 L1 约束

- **已有公开原语**：
  - `cad.faceOnSurface(hostFace: Shape, wire: Shape)`（`api/surface-face/index.ts:71`）：`engines: ['occt']`，内部 `faceOnSurfaceBrep`（`surface-face/index.ts:42-54`）直接 `getOcctKernel().makeFaceOnSurface(fh, wh)`，用 `fromBrepFace(solidToShape(kernel, handle), { solid: handle })` 包装。文件头带 `@platform occt` 标注供平台分层门禁识别。L1 已有 `makeNonPlanarFace` 与对应 `cad.nonPlanarFace`。**因此不需要为 `makeFaceOnSurface` 补 L1 方法**，新 op 按同一平台模式直调原生即可。
  - `cad.sketchOnSurface`（`api/sketch-on-surface.ts:46-115`）：已走通「构造 wire → `fixWireOnFaceBrep`（来自 `api/brep-operations/healingFns.ts:108`）吸附宿主面 → 建面 → 加孔 `addHolesInFace` → `orientLikeHost` → 包装」流程。包装方式：单 wire `fromBrepCurve`、单面 `fromBrepFace`、多面 `makeCompound` 后 `fromBrep`（`fromBrep` / `fromBrepCurve` / `fromBrepFace` 均在 `shape.ts:187,207,227` 导出）。
  - `resolveFaceHandle`（`api/sketch-on-face.ts:71`）：支持面序号 / 选择器字符串 / `FaceTopoRef`，并对选择器结果强制校验唯一。
  - `addHolesInFace` C++ 内部已执行 `ShapeFix_Face` + `FixOrientation()`（`kernel.cpp:3527-3529`）处理内外环绕向，外层不需要再按面积或法向手工 `reverse` 孔环。
  - `orientLikeHost`（`api/sketch-on-face.ts:129-134`）固定用 `surfaceNormal(..., 0, 0)` 取法向：球面极点处法向退化。新 `faceOn` 使用独立的 UV 中点采样辅助函数，不改动现有 `sketchOnSurface` 的行为。
  - `outerWire`：occt 原生 `getOcctKernel().outerWire(faceH)` 存在（`index.d.ts:723`），L1 `BrepEngineApi` 无此方法；内环可从 `kernel.getSubShapes(faceH, 'wire')` 中按几何/hash 排除外环得到（`outerWire` 返回的新句柄 id 与 `getSubShapes` 的句柄 id 可能不同，需按 hash 或拓扑相等性排除）。
- **`geometry2d/bridge/on-surface.ts`**：
  - 现有 `buildEdgeOnSurface` / `assembleWireOnFace` 接受 `Curve2dObj` 并按 scaleMode 映射到 UV，不做「3D edge 的 `(x,y)` 直接当 UV」。
  - 该层文件头明确约束：**只 import kernel 契约与 `geometry2d`，不 import `api/`**，kernel 通过注入 `Pick<BrepEngineApi, ...>` 传入以便纯函数单测。因此纯 UV/采样数学可放这里，occt 原生调用必须留在 `api/` 平台层。
- **L1 插值与曲线接口约束**：
  - L1 `interpolatePoints(points: BrepVec3[], degree: number)`（`primitives.ts:555`）：occt 适配器（`occt-primitives.ts:761-768`）在 `degree !== 3` 时直接 throw，且调用原生 `k.interpolatePoints(points)` **不传 periodic**。传 boolean 作为第二参会 100% 抛错，且 L1 这层做不了周期插值。
  - occt 原生 `getOcctKernel().interpolatePoints(points, periodic?)` 支持 `periodic`（`index.d.ts:773`）。平台层做周期插值直接调原生。
  - L1 有 `curveParameters(edge)`（返回 `{first,last}` 或元组，按 `types.ts` 的 `BrepCurveParameters` 用）、`curvePointAtParam`、`curveLength`、`curveIsClosed`、`pointOnSurface`、`uvBounds`、`makeLineEdge`、`makeWire`、`reverseShape`；L1 **没有** `curveIsPeriodic` 与准均匀弧长采样接口，原生有 `curveIsPeriodic`（`index.d.ts:771`）。
  - `edgeOnSurfaceFrom3D` 若放 `on-surface.ts` 只能注入 L1 方法集，周期样条这一步需由平台层回调或放到平台层完成。
- **CadQuery 参考语义（2.8 的 `edgeOn` / `wireOn` / `faceOn`，本机安装版 `_get_one` 位于 `occ_impl/shapes.py:4826`）**：
  - `edgeOn(baseFace, edge, tol=1e-6, N=20)`：对 `edge.sample(N)` 得到的 3D 点取 `(x, y)` 作为 `(u, v)`。`sample(N)` 使用 `GCPnts_QuasiUniformAbscissa`（准均匀弧长）而非等参采样，返回采样参数序列并传给 `Geom2dAPI_Interpolate` 作插值参数化。
  - 闭合与周期分开判断：底层曲线 `IsPeriodic() && IsClosed()` 为真 → 周期插值（`periodic=true`，点集**不含重复的首点**）；仅闭合（`IsClosed()` 为真但非周期）→ 点集末尾 `append(pts[0])` 且 `periodic=false`。判据不是「首末点距离 `< tol`」。
  - 精确曲线由 `BRepBuilderAPI_MakeEdge(curve2d, surface)` 生成（边自带宿主面 pcurve），再 `BRepLib::BuildCurves3d` 补 3D 曲线。3D 组合近似得到的样条在采样点之间不严格落在曲面上，且边本身不带 pcurve，后续 `makeFaceOnSurface` 还需反算 pcurve。
  - `wireOn` 对每条 edge 调 `edgeOn` 再组 wire；`faceOn(base, *fcs, tol=1e-6, N=20)` 对每个输入面遍历其 `Faces()`，宿主经 `_get_one` 要求**恰好一个面**否则报错（不支持任意多面实体静默取第一面）；单结果返回 `Face`，多结果返回 `Compound`。
  - occt-wasm 已有的 `edgeOnSurface(face, points3D)` 语义是把 3D 点**投影**到曲面，与「取 `(x,y)` 当 UV」不同，不能混用。
- **精度风险定位**：`test_faceOn__f2` 是球面 + 文本（高曲率、多短边），3D 拟合在采样点之间的偏差很可能达不到目标容差与下游 STEP 比对要求。因此 P1 的 3D 组合近似定位为**精度 spike（先测后决策）**，精确 UV pcurve 原生绑定作为可立即提前的主路径候选。

## §3 设计

### 3.1 evolution：先修快照契约，再以 `*Indexed` 建边级模型，按子集接原生历史

#### A. 内部映射与公开类型契约

1. **内部统一使用 hash 键与 `*Indexed` 位置双视图**，不再让消费端直接按 hash 解释 `slot.faceEvolution`：
   - 面级权威来源：`HashEvolution`（`modified: Map<inHash, outHash[]>`、`deleted: Set<inHash>`）或从 `*Indexed` 解出的等价结构；多输入场景每条 `modified` 记录同时带 `inputIndex`（op `inputs` 下标）。
   - `slot.faceEvolution` 作为既有 op 的输入继续接受，但它只在「`Map<inOrd, outOrd[]>` 序号映射」契约下被读取：在快照内显式用 `inHashes[inOrd]`、`outHashes[outOrd]`（0 基数组下标，越界项丢弃）转成 hash 映射后再进入统一流程。
2. **面级 `EvolutionRecord` 保持兼容扩展**（`evolution-query.ts`）：
   - 现有字段（`relation`、`from`、`to`、`fromRole`）全部保留，`to` 仍为 `FaceTopoRef[]`；
   - 新增可选字段：`inputIndex?: number`（该记录父面所属输入 Shape 在 op `inputs` 中的下标；单输入 op 为 `0`，`generated` 无父面时可省）、`inputOrdinal?: number`（父面在该输入 Shape 内的 0 基面序号）。
   - 让下游能按 `(inputIndex, inputOrdinal)` 把快照记录反查到具体输入面，而不只依赖 `FaceTopoRef`。
3. **边级与跨类型目标使用独立结构**，不塞进 `EvolutionRecord.to: FaceTopoRef[]`：

   ```ts
   export type SubShapeKind = 'face' | 'edge' | 'vertex'

   /** 结果侧子形状引用：序号/类型必有，TopoRef 可构造时附带。 */
   export interface SubShapeTarget {
     kind: SubShapeKind            // 来自 *Indexed 的 TopAbs kind：4→face, 6→edge, 7→vertex
     outputOrdinal: number         // 该 kind 在结果中的 0 基序号（与 subShapeHashes(result, kind, bound) 下标一致）
     hash?: number                 // subShapeHashes 同口径 hash，便于下游零句柄比对
     ref?: FaceTopoRef | EdgeTopoRef | VertexTopoRef
   }

   /** 来源侧输入子形状引用：inputIndex + kind + inputOrdinal 唯一反查输入边/面。 */
   export interface SubShapeSource {
     inputIndex: number            // op inputs 数组下标（0=A, 1=B…）
     kind: 'face' | 'edge'         // 来源子形状类型（edgeGenerated 来源为 'edge'）
     inputOrdinal: number          // 该输入 Shape 内、kind 类型子形状的 0 基序号
     hash?: number
     ref?: FaceTopoRef | EdgeTopoRef | VertexTopoRef
   }

   export interface SubShapeEvolutionItem {
     input: SubShapeSource
     relation: 'modified' | 'generated' | 'deleted' | 'unchanged'
     targets: SubShapeTarget[]     // deleted 时为空数组；generated(edges) 的 targets 含 kind:'face' 的侧面
   }

   /** 输入边的派生/修改/删除/保留视图（CadQuery History.generated(edges) 等直接消费）。 */
   export interface EdgeSubShapeEvolution {
     generated: SubShapeEvolutionItem[]
     modified: SubShapeEvolutionItem[]
     deleted: SubShapeEvolutionItem[]
     unchanged: SubShapeEvolutionItem[]
   }

   /** ShapeEvolution 新增可选字段（无数据时省略，控制 JSON 体积）： */
   // edges?: EdgeSubShapeEvolution
   // caps?: { first: number[]; last: number[] }   // firstShapeIndexed / lastShapeIndexed 结果面序号
   ```

   - `EdgeTopoRef` 的结构是 `{ kind:'edge', faces:[RoleQualifier, RoleQualifier], hint: EdgeHint }`（`topology/naming/types.ts`），不含 `origin`/`role` 字段；构造时通过 L1 `edgeToFaceMap(result)`（或邻面查询）取两个邻面的 `RoleQualifier` 填入 `faces`。若该边无 role 表邻面信息、构造不出合法 `EdgeTopoRef`，则 `ref` 省略，保留 `inputOrdinal`/`outputOrdinal`/`hash`，不影响查询与下游反查。
   - `coverage`（`'exact' | 'roles' | 'none'`）**只描述面级 `records` 映射的可信度**。`edges` 字段只在解码出了非空边历史时挂载；`edges` 不存在或某条边无记录时由查询方按空集处理，绝不反过来把面级 `coverage` 拉成 `'exact'` 冒充边级完备。
   - `caps`（可选）记录首末 cap 面的结果面序号，供 loft/sweep 端盖归属使用。

#### B. M0：修复公共快照链路（消除假 `exact`）

1. **`packages/core/src/define-op.ts` 产物识别与挂载**：
   - 用 `isShape` 判定产物（不再用 `Object.values(out)[0]` 盲取）：
     - `isShape(out)` → 单产物 `[out]`；
     - `Array.isArray(out)` → `out.filter(isShape)`（数组产物）；
     - 普通对象产物（多产物 `outputs`）→ `Object.values(out).filter(isShape)`；非 Shape 的数据字段（如 `report`）自然跳过。
     - 同时对每个 `outShape` 只写它自己的 `slot.evolution`；多 Shape 产物共用同一 op 快照仅在它们是同一几何结果集合的一部分时合理，简单规则：**单 Shape 产物与 Shape 数组产物写快照；多键 `Record` 对象产物取其中 Shape 逐个写（各自对应的输入映射在其各自 `inputs` 上计算，若无法区分来源则只在单产物路径写 `exact`，多产物对象保守降级或不写）**。首批聚焦单 Shape 产物写 `exact`。
   - 放开 `anchor` 硬门：`outShape` 存在且（有可用演化数据或 `inputs.length > 0` 的 role-only 条件满足）即构建并写入 `oslot.evolution`，直接 API 调用（无 runtime 语句上下文）也能用 `cad.evolution(outShape)` 查到。
   - `runtimeLineage.attachEvolution` 改为 `if (outShape && evolution && anchor) runtimeLineage.attachEvolution(asStmtId(anchor.id), evolution)`，杜绝 `anchor!.id` 空指针。
   - 快照构建保持在句柄释放（`nativeLifetime:'eager'` / arena sweep）之前；并只在 `isOuter`（最外层 op 调用）时构建，避免 op 内部嵌套 `defineOp` 为每个中间产物重复执行 `subShapeHashes`。
2. **`packages/core/src/topology/evolution-query.ts` 快照计算重写**：
   - `evolutionOf(shape)` 保持 O(1) 只读 `slot.evolution`。
   - `buildEvolutionSnapshot` 输入扩展为可选接收结构化演化源（`hashEvo?: HashEvolution`、`multiInput?: ...`、`edgeEvolution?: ...`），旧 `faceEvolution?: FaceEvolution` 参数按 `Map<inOrd, outOrd[]>` 序号契约显式转换为 hash 映射（遍历 `[inOrd, outOrds]`，取 `inHashes[inOrd]` 与 `outOrds.map(o => outHashes[o])`），修正注释与文件头说明。
   - 面级四分类按 hash 集合严格计算（结果面 hash 表 `outHashes = subShapeHashes(out, 'face', HASH_BOUND)`）：
     - `modified`：`hashEvo.modified` 的每条 `[inHash, outHashesList]`，过滤出仍在结果面 hash 集合内的 `outHashesList` 项生成记录；每条记录反查 `inHash` 属于哪个输入 `inputs[k]`（建 `Map<hash, {inputIndex, inputOrdinal}>` 反查表）填入 `inputIndex` / `inputOrdinal`，`from` 填该面 `FaceTopoRef`（有 role 表时），`to` 填对应结果 `FaceTopoRef[]`。
     - `deleted`：`hashEvo.deleted` 中、能反查到具体输入面序号的 hash → `relation:'deleted'`，`to: []`，`inputIndex`/`inputOrdinal` 指向其来源。
     - `unchanged`：输入面 hash 既在 `outHashes`（结果面 hash 集）中、又不在 `modified` 键中的输入面 → `from` 与 `to` 指向对应面（若未拆分、hash 未变则 `to` 为对应结果面 ref），`inputIndex`/`inputOrdinal` 指向来源。
     - `generated`：`outHashes` 中**不属于任何 `modified` 输出 hash 集合、且不等于任何幸存输入面 hash** 的结果新面 → `relation:'generated'`，`from: []`（不使用原生 `evo.generated` 中间形列表）。
   - 多输入布尔：`inputs`（`[A, B]`）各自的 `subShapeHashes(input, 'face', HASH_BOUND)` 建立反查表，所有 `modified`/`deleted`/`unchanged` 输入项经反查表归属到真实 `inputIndex`；B 侧未修改而幸存的面自然落入 `unchanged`，不会被误报为 `deleted`。
   - `coverage` 与基本体口径：
     - 有非空 `modified` 映射或显式 `hashEvo` / `*Indexed` 历史来源（含「全部面未修改但确认来自权威历史」的情形）→ `'exact'`。
     - `role-only` 分支仅在 `inputs.length > 0` 且输出携带 `roleTable` 且无原生历史映射时启用（维持 `coverage:'roles'`）；对无输入的基本体（`inputs.length === 0`，如 `cad.box`）不进入 role-only `unchanged` 分支，直接返回 `coverage:'none'`、`records: []`。
3. 构建性能：只有存在演化来源或满足 role-only 条件才调用 `subShapeHashes`；结果按 `WeakMap<Shape, ShapeEvolution>` 语义等价缓存于 `slot.evolution`（一次写入多次读取），不全局开启。

#### C. 边级解码器（基于 `*Indexed`）

1. **类型与适配层透传**：
   - `brep/engine/types.ts` 的 `BrepEvolutionData` 增加**可选**字段（全部可选，不破坏现有 4 个 L1 实现与调用方）：
     `modifiedIndexed?: number[]`、`generatedIndexed?: number[]`、`deletedIndexed?: number[]`、`edgeModifiedIndexed?: number[]`、`edgeGeneratedIndexed?: number[]`、`edgeDeletedIndexed?: number[]`、`firstShape?: number[]`、`lastShape?: number[]`、`firstShapeIndexed?: number[]`、`lastShapeIndexed?: number[]`、`spineGenerated?: number[]`、`spineGeneratedIndexed?: number[]`、`inputShapes?: number[]`、`resultCounts?: number[]`、`edgeModified?: number[]`、`edgeGenerated?: number[]`、`edgeDeleted?: number[]`。
   - `occt-primitives.ts` 里已有的 `filletWithHistory` 与布尔三项 `*WithHistory` 适配器把这些可选字段原样透传（occt-wasm 已返回这些字段）。
   - 其它平台 op（extrude/loft/sweep/revolve/draft）在 `brep/` 或 `api/` 内通过 `getOcctKernel()` 调原生 `*WithHistory` 得到原生 `EvolutionData`（句柄类型经 `as unknown as BrepHandle` 边界转换，同 `face-evolution.ts:963-969` 惯例），其结构满足 `BrepEvolutionData & IndexedFields`，直接交给解码器。
2. **新增解码模块 `packages/core/src/brep/subshape-evolution.ts`**（纯数据解码 + 注入 `BrepEngineApi` 做序号/hash 查询，不 import `api/`，可独立单测）：
   ```ts
   export interface TrackedInputSpec {
     shape: BrepHandle            // 传给原生 *WithHistory 且对应 inputShapes[i] 的句柄
     inputIndex: number           // 该句柄归属的 op inputs 下标
   }
   export interface DecodedSubShapeEvolution {
     faces: HashEvolution
     faceOwners: Map<number, { inputIndex: number; inputOrdinal: number }> // inFaceHash → 输入位置
     edgeItems: EdgeSubShapeEvolution
     firstCap: number[]           // 结果面 0 基序号
     lastCap: number[]
     spineFaces: { spineEdgePos: number; profileEdgePos: number; facePositions: number[] }[]
   }
   export function decodeSubShapeEvolution(
     kernel: Pick<BrepEngineApi, 'subShapeHashes' | 'getSubShapes' | 'edgeToFaceMap'>,
     evo: BrepEvolutionData,      // 含可选 *Indexed 字段
     tracked: readonly TrackedInputSpec[],
     inputShapes: readonly Shape[],   // op 输入 Shape，用于把 tracked 内 ordinal 换算成输入 Shape 全局 ordinal
     result: BrepHandle,
   ): DecodedSubShapeEvolution
   ```
   - 解析规则：
     - 遍历 `modifiedIndexed` / `generatedIndexed`（面）与 `edgeModifiedIndexed` / `edgeGeneratedIndexed`（边）：按 `[input, inPos, count, (kind, outPos) × count]` 步进 `3 + 2*count`。
     - `inputShapes` 中 `input` 对应 `tracked[input]`：查 `inOrdInTracked = inPos` 在该 `tracked[input].shape` 中对应类型的序号。若 `tracked[input].shape` 就是 `inputShapes[inputIndex]` 的句柄（或外环 wire），先用 `subShapeHashes(tracked.shape, 'edge', BOUND)` 建立 `edgeHash → trackedEdgePos` 表，再用 `inputShapes[inputIndex]` 的 `subShapeHashes(inputShape, 'edge', BOUND)` 反查该 `edgeHash` 在**输入 Shape 全局边列表**中的序号作为对外 `inputOrdinal`；查不到（非输入 Shape 子集边）时退回 `inPos`。
     - 输出 `(kind, outPos)`：`kind === 4` → `'face'`，`6` → `'edge'`，`7` → `'vertex'`，其它 `kind`（如 wire/shell）跳过不计入已知三类目标；`outputOrdinal = outPos`。
     - `modified` 目标列表取 `kind` 与来源子形状同类型且存在于结果对应类型 `subShapeHashes` 范围内的项；`generated` **保留全部解码出的目标类型**（特别是边→侧面的 `kind:'face'`）。
     - 边 `unchanged`：输入边 hash 存在于 `subShapeHashes(result, 'edge', BOUND)`、不在 `edgeModifiedIndexed` 的输入边集合、且不在 `edgeDeletedIndexed` 中 → 生成 `relation:'unchanged'`，`targets` 为 `[同 hash 结果边]`。
     - `edgeDeletedIndexed`：每条 `[input, inPos]` 生成 `relation:'deleted'`，`targets: []`。
     - 当 `edgeGeneratedIndexed` / `edgeModifiedIndexed` / `edgeDeletedIndexed` 三者全为空（且输入确有边、原生支持边历史）时，`edges` 字段省略不挂载（避免用空对象冒充已覆盖）。
   - `EdgeTopoRef` / `VertexTopoRef` 的 `ref` 仅在能取得合法邻面角色或 `EdgeHint` 时附加；所有条目的 `inputIndex` / `inputOrdinal` / `kind` / `outputOrdinal` / `hash` 始终完整。
3. **序号查询零句柄优先**：面/边序号与 hash 映射只用 `subShapeHashes(shape, type, HASH_BOUND)`，不调用 `getSubShapes` 分配子句柄；只有需要构造 `EdgeTopoRef` 邻面信息时才用邻接查询。

#### D. `History.images` 数据支持

- `images` 语义 = 输入子形状在结果中的**图像面/边集合**（对应 OCCT `Images` / `Modified` 加上未修改幸存的原形状本身），**不包含** `generated` 派生出的新面/侧面。
- 在 `packages/core/src/api/evolution.ts`（或 `evolution-query.ts` 导出纯函数）新增公开纯函数：
  ```ts
  export function evolutionImages(
    snapshot: ShapeEvolution,
    query: { inputIndex?: number; kind: 'face' | 'edge'; ordinals: readonly number[] },
  ): SubShapeTarget[] | FaceTopoRef[]
  ```
  - 面查询走 `records`（`relation === 'modified' | 'unchanged'` 且 `inputIndex` / `inputOrdinal` 命中）的 `to` 集合去重；边查询走 `edges.modified` / `edges.unchanged` 的 `targets` 集合去重。`generated` 与 `deleted` 明确不计入。
- 下游接入前提：`@faicad/faijs-cadquery/src/workplane.ts:6422` 的 `imprint` 目前直接调 `getCqKernel().fuseAll(handles)` 绕过 faijs `defineOp`，不会自动产生 `slot.evolution`。本计划在 faijs 侧提供带原生历史的布尔/合并入口能力（`cad.fuse` 已有原生 `fuseWithHistory`，补齐其 `*Indexed` 透传与 `images` 查询后即可覆盖 fuse 路径）；若下游要让 `imprint` 的 `History.images()` 工作，下游需把 `imprint` 的合并步骤切到带快照的 faijs 入口（属于下游仓配套改动，本计划提供所需数据面并在契约文档中写明）。

#### E. 原生历史接入建模 op（收窄首批子集，几何一致性优先）

1. **历史白名单扩展**：`BrepEvolutionKind`（`brep/engine/types.ts:383`）与 `NATIVE_HISTORY_BY_ENGINE.occt`（`brep/engine/native-history.ts`）同步新增：
   `'extrudeWithHistory' | 'revolveWithHistory' | 'loftWithHistory' | 'pipeWithHistory' | 'sweepWithHistory' | 'draftWithHistory' | 'chamferDistAngleWithHistory' | 'unifySameDomainWithHistory' | 'offsetFacesWithHistory'`。
   所有新增原生调用经 `getOcctKernel()`，调 `hasNativeHistory('<kind>')` 前确保 `kind` 已加入联合类型。
2. **演化合成 `composeHashEvolution`**（在 `brep/subshape-evolution.ts` 实现并独立单测）：
   - 输入：两段顺序执行的 hash 演化 `e1`（`in → mid`）与 `e2`（`mid → out`），以及中间结果 hash 集 `midHashes` 和最终结果 hash 集 `outHashes`。
   - `e1.modified` 中 `in → midList`：对每个 `m ∈ midList`，若 `m ∈ e2.modified` 则后继追加 `e2.modified[m]` 中属于 `outHashes` 的项；否则若 `m ∈ outHashes` 则追加 `m`（下游未改动它）；否则不产出后继（被下游删除）。
   - `e1.deleted` ∪ `e2.deleted`（限属于原始输入的部分）为合成 `deleted`。返回值类型统一为 `HashEvolution`，不混用序号 Map。
3. **`cad.extrude`**（`api/extrude.ts`）：
   - 首批只接**纯单向定长路径**（不走 `upTo`/`backwardUpTo`/`both`/`backwardLength`/`through`/`combine:'cut'`，且不走未接线的多步裁切分支）：实际传给 `projectedExtrude` / `kernel.extrude` 的截面句柄 `profileHandle` 原样传给 `getOcctKernel().extrudeWithHistory(profileHandle, dx, dy, dz, getFaceHashes(kernel, profileHandle), HASH_UPPER_BOUND)`。
   - 产出用 `defineOp` 支持的 `{ solid, faceEvolution }` 或 `fromBrep` + 显式快照数据挂载，让 M0 的 `buildEvolutionSnapshot` 拿到 `HashEvolution` / `*Indexed` 与 `tracked: [{ shape: profileHandle, inputIndex: 0 }]`。
   - 若带 `combine` 合并基体（fuse 路径）：先评估「extrude 段 + `fuseWithHistory` 段」经 `composeHashEvolution` 合成后的覆盖；合成正确性有测试钉住才开，否则 `combine` 分支保留原路径并按实际映射降级。
   - 用测试核对 `extrudeWithHistory`（含 `normalizeSolidOrientation`）与原路径在体积、面数、包围盒、面类型上完全一致。
4. **`cad.loft`**（`api/loft.ts`）：
   - 只接普通 `kernel.loft(wires, ruled, endPoint)` 路径（`as === 'solid'`、`closed === false`、且 `tryPlanarRuledLoft` 未命中快路径）。
   - 调 `getOcctKernel().loftWithHistory(wireHandles, true, ruled, inputFaceHashes, HASH_UPPER_BOUND, vertices)`：
     - `wireHandles` 直接用 `wireViews.map(w => w.wrapped)`（传给原生与填 `tracked` 的是**同一个数组**，不重新生成 wire 句柄），`tracked` 按 C++ 首次出现去重顺序对应 `inputShapes` 下标，`inputIndex` 映射回 `inputs` 中对应截面所在输入 Shape 下标；
     - `endPoint !== undefined` 时先用 `getOcctKernel().makeVertex(x, y, z)`（`index.d.ts:382`）创建顶点句柄，在 `finally` 中 `release`，`vertices = { end: vertexHandle }`；无 `endPoint` 时省略 `vertices`。
   - `coverage` 与快照：loft 面级 `modified` 为空（跟踪对象是 wire），面级归属主要来自侧面边级 `edgeGenerated` 与 `caps`，因此面级 `coverage` 如实标 `'roles'`（端盖可结合 `firstCap`/`lastCap` 与 role 表给出有限面信息），边级 `edges.generated` 填「截面边 → 蒙皮侧面」，直接支撑下游 `test_history_loft` 的 `sides generated from f.edges()`。`as:'surface'`、`closed:true`、`tryPlanarRuledLoft` 命中时保持原路径。
   - 用测试确认 `StraightenedLoft` 路径与原 `kernel.loft` 路径几何（体积/包围盒/面数）一致；不一致则保留原路径并降级。
5. **`cad.sweep`**（`api/sweep.ts`）：
   - 先用测试比对 `pipeWithHistory` 与 `sweepWithHistory`（含显式 `options` 对齐 `transitionMode` 等参数）与当前 `kernel.sweep`（`sweepPipeShell`）在相同 profile/spine 下的几何差异。
   - 仅在 transition 模式与单环截面几何一致被测试确认的子集（如 `single` / 特定 transition 下 profile 为 Face 或单 Wire 的扫掠）接线，使用与当前 L1 `sweep` 等价的策略；多环逐环 cut、特殊策略保持原路径并降级。
   - `tracked` 为 `[{ shape: profileHandle, inputIndex: 0 }]`（与 C++ `{profile}` 一致）；`spineFaces` 单独用 `spine` 句柄的边序号解释（`spineGeneratedIndexed` 的 `spineEdgePos` 属于 spine 形状，不与 `inputShapes` 混淆）。
6. **`revolve` / `draft` / `chamfer` 扩展**：同一平台模式后续接入。签名核对：`revolveWithHistory(shape, { point, direction }, angleRad, inputFaceHashes, bound)`；`draftWithHistory(shape, faces, angleRad, direction, inputFaceHashes, bound, neutralPlane?)`（`index.d.ts:940`，注意 `angleRad` 在第 3 参数、`direction` 第 4，不同于 L1 `draft(shape, faces, pull, neutralPlane, angleRad)`）；`chamferDistAngleWithHistory(solid, edges, distance, angleDeg, ...)` 角度参数为**度**（`angleDeg`），注意单位换算 `DEGREE` 契约。

### 3.2 `edgeOn` / `wireOn` / `faceOn`

#### A. 精度路线：P1 3D 组合近似作为精度 spike，先测再决定是否切换精确 UV pcurve 原生绑定

- P1 3D 组合近似是候选实现，**不预设其能过球面文本用例**。
- M4 先把带全部几何修正的 P1 组合近似实现出来，直接写进长期可重复执行的 `*.test.ts` 测试集（见 §5）测量精度判据。
- **Spike 测量判据**（圆柱 + 球面宿主，含圆弧/闭合样条/跨 seam 轮廓与球面文本类多短边轮廓）：
  1. **采样点间曲面贴合度**：对生成的边内部密集取参数点（或用密集 UV 参考曲线比较），量测到宿主曲面的距离（`projectPointOnFace` 残差或原生点到面距离），目标最大偏差 `< 1e-5`；
  2. **连接连续性**：`wireOn` 相邻边端点间隙 `< 1e-6`，`fixWireOnFaceBrep` 后 `isValid`；
  3. **跨 seam 表现**：圆柱跨 u seam 边不横穿曲面，`pointOnSurface` 对连续 u 的取值正常，`makeFaceOnSurface` 成功且面法向一致；
  4. **`faceOn` 球面文本拓扑与几何**：面数、孔数、`isValid`、总面积与包围盒误差，并交下游 `test_faceOn__f2` 按 ref 口径验证。
- **决策规则**：上述任一项不达标 → **立即把精确 UV pcurve 原生绑定（§3.2 D）提前执行**，三个 op 统一走精确 UV pcurve 路径，P1 3D 近似不作为平行长期分支保留（避免两套语义并存）。Spike 尽早安排（与 M1 可并行），避免 M5 返工。

#### B. API 形态与平台约束

新增 `packages/core/src/api/wire-on.ts`，全部声明为 `engines: ['occt']` 的平台 op（与 `faceOnSurface` 同模式，不做平面 brepkit 双引擎分支）：

```ts
// defineOp 的 wrapped 统一返回 Promise<Shape>（调用方 await）：
cad.edgeOn(hostFace: Shape, edges: Shape | Shape[], opts?: { tol?: number; samples?: number }): Promise<Shape>
cad.wireOn(hostFace: Shape, wires: Shape | Shape[], opts?: { tol?: number; samples?: number }): Promise<Shape>
cad.faceOn(host: Shape, faces: Shape | Shape[], opts?: { tol?: number; samples?: number }): Promise<Shape>
```

- `hostFace`（及 `faceOn` 的 `host`）唯一面校验：若句柄本身是 Face 直接采用；否则取 `kernel.getSubShapes(h, 'face')`，长度必须恰好为 1，否则抛错（对齐 CQ `_get_one` 语义，**不静默取第一面**）。mesh-only Shape 无 BREP 句柄时按 `surface-face` 的 `handleOf` 模式抛明确错误码。
- `faces` / `edges` / `wires` 参数允许单 Shape 或 Shape 数组：内部展开（`faceOn` 对输入 Face 取自身，对非 Face 输入可遍历其 `Faces()` 但须与 CQ 调用方式对齐——CQ `faceOn` 输入本身就是 Face 列表，`faces: Shape | Shape[]` 的每个元素按 Face 处理，非 Face 报错，避免隐式拆面歧义）。多结果返回 `makeCompound` 包装的 Face/Wire Compound，单结果直接返回对应 Face/Wire Shape。
- `defineOp` 元数据：
  - `brep(hostFace: Shape, edge: Shape, opts?: ...)` 用**位置参数**签名（参照 `faceOnSurface`），`argNames: ['hostFace', 'edge', 'opts']`（分别对应参数名），不配 `slotMap`（或按对象形式约定一致配 `slotMap`）；`opts` 子键声明 `argKeys: ['tol', 'samples']` 与 `schema`；
  - `paramDims`：`tol` 与 `samples` 均标 `'plain'`（`tol` 在 CQ 是 UV 插值容差，圆柱 u 方向为弧度量纲，不标 `'length'`，JSDoc 写明）；`samples` 默认 `20`，`tol` 默认 `1e-6`；
  - `naming`：`{ kind: 'unmodeled', reason: '...' } as Provenance`（与 `faceOnSurface` 一致）；
  - 文件头加 `@platform occt` 注释（因 import `occt-kernel`，供 `scripts/check-platform-imports.mjs` 识别）；
  - `brep` 实现直接返回已包装好的 `Shape`（`fromBrepCurve` / `fromBrepFace` / `fromBrep`），`define-op.ts` 的 `wrapBrepOne` 对 `isShape(v)` 原样返回，保留精确 Shape 类型；JSDoc 按规范写全 `@group` / `@async` / `@name` / `@returns` / `@param` / `@example` 等标签。

#### C. P1 组合近似算法（修正全部 L1 签名与几何陷阱）

1. **纯采样/UV 映射层**（放 `geometry2d/bridge/on-surface.ts`，不 import `api/`，kernel 注入 `Pick<BrepEngineApi, 'curveParameters'|'curvePointAtParam'|'pointOnSurface'>`）：
   ```ts
   export function sampleEdgeAsHostUV(
     kernel: Pick<BrepEngineApi, 'curveParameters' | 'curvePointAtParam' | 'pointOnSurface'>,
     hostFace: BrepHandle,
     edge: BrepHandle,
     samples = 20,
   ): { uvs: [number, number][]; points3d: BrepVec3[]; closedGeom: boolean }
   ```
   - 从 `curveParameters(edge)` 取首末参数 `[t0, t1]`（按 `BrepCurveParameters` 实际字段结构读取），等参采样 `i = 0 .. samples` 共 `samples + 1` 个点（间距 `(t1 - t0) / samples`）。
   - 取 `(p.x, p.y)` 作 `(u, v)`（忽略 `z`，不投影），`pointOnSurface(hostFace, u, v)` 求曲面 3D 点。
   - 注：等参采样是 P1 近似的一部分，与 CQ `sample(N)` 的准均匀弧长采样差异记入 spike 测量项。
2. **闭合/周期分类与插值（平台层 `api/wire-on.ts`，用 `getOcctKernel()`）**：
   - `closed = getOcctKernel().curveIsClosed(edgeH)`、`periodicCurve = getOcctKernel().curveIsPeriodic(edgeH)`；判据**不用**首末点距离近似代替周期属性。
   - 先去重：相邻 3D 点距离 `< 1e-9` 的点剔除；若闭合曲线去重后末点仍与首点重合也剔除末点，得到无重复顶点序列 `pts`。
   - 分支：
     - `periodicCurve && closed`：调 `getOcctKernel().interpolatePoints(pts, true)`（原生周期三次样条，点集不重复首点）；
     - `closed && !periodicCurve`：调 `getOcctKernel().interpolatePoints([...pts, pts[0]], false)`（非周期插值，显式补首点闭合）；
     - 非闭合：若 `pts.length < 2`（含退化到唯一 3D 点的边）→ 抛明确错误码 `E_EDGE_ON_DEGENERATE`，**不造零长度 `makeLineEdge`**；若 `pts.length === 2` → `kernel.makeLineEdge(pts[0], pts[1])`；若 `pts.length >= 3` → `getOcctKernel().interpolatePoints(pts, false)`（或 L1 `interpolatePoints(pts, 3)`，两者都是三次非周期样条，统一走原生 `k.interpolatePoints(pts, false)` 保持与周期分支一致）。
3. **seam / 周期 unwrap（spike 必测项）**：
   - **不用 `uvBounds` 差值当曲面周期**：`uvBounds` 是裁剪后 UV 上下界，不等于曲面周期，也不保证从 0 开始。
   - 对圆柱等 u 周期曲面，周期 `P = 2π` 来自几何属性；seam 位置由曲面参数化决定，不假设 `u=0`。
   - 若需 unwrap，在 UV 采样序列上按相邻 `du` 的跳变（`|du| > P/2`）做 `±P` 连续修正得到连续 `u` 序列，再用连续 `u` 调 `pointOnSurface`。**前提验证**：测试 `pointOnSurface` 对超出 `[uMin, uMax]` 的连续 `u` 是否自动按周期延拓——若不支持越界 `u`，P1 3D 近似跨 seam 精度即判不达标，直接进入精确 UV 路径（§3.2 D），不采用取模折返破坏 3D 点连续性的折中。
4. **`wireOn` 组装**：
   - 对输入 wire 的边按 wire 连接顺序遍历（核对 L1 `getSubShapes(wire, 'edge')` 的枚举顺序是否满足连接序；若不保证则用原生 wire 遍历接口获取有序边，并注意共享顶点方向与 `reverseShape`），逐边调上面的边构造逻辑，用 `kernel.makeWire(edges)` 组 wire。
   - 每个生成 wire 调 `fixWireOnFaceBrep(w, hostHandle)` 吸附到宿主面（对 P1 3D 近似曲线很关键）。
5. **`faceOn` 组装**：
   - 每个输入面取外环 `getOcctKernel().outerWire(fh)`（转 `BrepHandle`）和其余内环 wire（`getSubShapes(fh, 'wire')` 按 hash 排除外环）。
   - `outer = fixWireOnFaceBrep(wireOnHandle(outer), hostHandle)`；`holes = innerWires.map(w => fixWireOnFaceBrep(wireOnHandle(w), hostHandle))`。
   - `f = getOcctKernel().makeFaceOnSurface(hostHandle, outer) as unknown as BrepHandle`（平台原生，不新增 L1 方法）。
   - `if (holes.length > 0) f = kernel.addHolesInFace(f, holes)`（内部已做 `ShapeFix_Face` + `FixOrientation()`，不再手工 reverse 孔环）。
   - **UV 中点法向定向** `orientOnHostCenter(kernel, host, f)`：取 `uvBounds(host)` 中点 `(uc, vc)` 得宿主法向 `surfaceNormal(host, uc, vc)`，取新面 `f` 的 `uvBounds(f)` 中点法向 `surfaceNormal(f, uc2, vc2)`，点积 `< 0` 时 `kernel.reverseShape(f)`。避免 `(0,0)` 球面极点退化，且不改现有 `orientLikeHost` 在 `sketchOnSurface` 上的行为。
   - 包装：单 Face 用 `fromBrepFace(solidToShape(kernel, f), { solid: f })`（同 `faceOnSurfaceBrep`）；多 Face `kernel.makeCompound(faces)` 后用 `fromBrep(solidToShape(kernel, comp), { solid: comp })`；`edgeOn`/`wireOn` 产物用 `fromBrepCurve(solidToShape(kernel, h), { solid: h })`（`surface-face` 与 `sketch-on-surface` 已验证此包装器对 wire/edge 运行期 kind 的正确解析）。
   - 若纯平面宿主且 P1 边已严格共面，`makeFace` 也可建面，但为统一行为 `faceOn` 固定 `engines: ['occt']` 走 `makeFaceOnSurface`。

#### D. 精确 UV pcurve 原生绑定（spike 不达标时立即提前）

1. **occt-wasm 侧新增一体式绑定**（独立仓库 `occt-wasm`，推荐一体式以减少 wasm 往返并保留 CQ 采样参数化）：
   ```cpp
   // 对应 CQ edgeOn 的 Geom2dAPI_Interpolate + MakeEdge(curve2d, surface) + BuildCurves3d
   edgeOnSurfaceCurve(faceId: ShapeHandle, edgeId: ShapeHandle, n: number, tolerance: number): ShapeHandle
   ```
   - C++ 内部：按 `GCPnts_QuasiUniformAbscissa` 对 edge 取 `n` 个准均匀弧长点及其参数序列；取曲线 `IsPeriodic() && IsClosed()` 决定周期标志（非周期闭合补首点、参数序列对应追加首参）；用 `(p.X(), p.Y())` 构造 `gp_Pnt2d` 序列交给 `Geom2dAPI_Interpolate`（显式传 `params` 与 `Tolerance`，周期构造函数对应开启）；`BRepBuilderAPI_MakeEdge(curve2d, BRep_Tool::Surface(TopoDS::Face(face)))` 构造自带 pcurve 的边；`BRepLib::BuildCurves3d_s(edge)`；检查 `IsDone()` 并返回结果边句柄。
   - 若还需直接传 UV 点集的重载（CQ 的 UV 点列表用法），可加 `wireOnSurfaceUV` / 批量接口，首期以 `edgeOnSurfaceCurve` 为主。
2. **faijs 侧接入**：`edgeOn`/`wireOn`/`faceOn` 的边构造统一改调 `getOcctKernel().edgeOnSurfaceCurve(hostFaceHandle, edgeHandle, samples, tol)`；`faceOn` 后续 `makeFaceOnSurface` + `addHolesInFace` + `orientOnHostCenter` 不变（此时边自带精确 pcurve，`makeFaceOnSurface` 更稳定）。不扩 L1 `BrepEngineApi`（平台 op 直调原生）。
3. **依赖发布与升级链路**：occt-wasm C++ 修改 → wasm 构建与仓库测试 → 发布 npm 新版本 → faijs 更新 `occt-wasm` 依赖版本与 `package-lock.json` → 跑 `node scripts/check-lockstep.mjs` 确认 lockstep 通过。排期包含跨仓构建发版时间（约 2~3 天），不与纯 TS 任务混估。

#### E. 新 op 落地必过的装配与门禁

新增 `edgeOn` / `wireOn` / `faceOn` 同步完成以下落点：

1. **装配与导出**：
   - `packages/core/src/api/wire-on.ts` 定义并导出三个 `defineOp` op；
   - `packages/core/src/api/index.ts` 导出；
   - `packages/core/src/api/api-namespace.ts` 的 `ns` 对象字面量中加入 `edgeOn`、`wireOn`、`faceOn`（不加进 `ns` 则 `cad` 上看不到）；
   - 跑生成脚本刷新派生文件：`npm run gen:engine-namespaces`（根 `package.json:54`），并核对 `packages/core/scripts/` 下 `gen-symbol-table.ts`（产出 `lang/symbol-table.generated.ts`）与 `gen-api-dts.ts`（产出 `api/api.d.ts`）的执行入口（npm script 或 `npx tsx`）一并刷新；`api/cad-kernel-map.ts` 的内核标签由生成映射提供，`engines:['occt']` 与其保持一致。
2. **`defineOp` 硬门禁字段**：`naming`（Provenance 必填）、`paramDims` 或 `spec`（`scripts/check-op-dims.mjs` 检查）、`argNames` / `schema` / `argKeys`，以及规范 JSDoc（`npm run doc-sync` 与导出 JSDoc 校验）。
3. **分层守卫**：`geometry2d/bridge/on-surface.ts` 只 import kernel 契约与 `geometry2d`；`api/wire-on.ts` 标 `@platform occt`，通过 `scripts/check-facade.mjs`、`scripts/check-platform-imports.mjs`、`scripts/check-lib-layering.mjs`、`scripts/check-dist-sync.mjs`。
4. **类型公开与下游导入**：`ShapeEvolution` / `SubShapeEvolutionItem` / `evolutionImages` 的类型从 `api/evolution.ts` 与公开子路径导出，确认下游 `@faicad/faijs-cadquery` 的导入路径能拿到类型（若下游走包根或特定子路径，核对 `packages/core/package.json` 的 `exports` 映射）。文档同步修正 `docs/api-contract.md` §20.3（字段改为 `relation/from/to`，补 `inputIndex`/`inputOrdinal`/`edges`/`caps`/`evolutionImages` 说明）、对应 `api-contract.i18n.yaml` 与中文文档、`docs/ops-api-inventory.md`。

## §4 工作包与排期

| 编号 | 工作 | 依赖 | 预计 |
|---|---|---|---|
| M0 | evolution 快照契约修复（`isShape` 产物识别、去 `anchor` 硬门 + `attachEvolution` 补 `anchor` 守卫、`isOuter` 门控、`slot.faceEvolution` 按 `inOrd→outOrd` 序号转换消费、`HashEvolution` 四分类 relation 与多输入 `inputIndex` 归属、基本体返回 `coverage:'none'`）+ 缺陷钉值测试 | 无 | 1~1.5 天 |
| M1 | `BrepEvolutionData` 可选 `*Indexed` 字段与 L1 已有历史适配器透传；`brep/subshape-evolution.ts` 解码器（`edgeGenerated` 按 `kind` 保留侧面目标、`firstShapeIndexed`/`lastShapeIndexed`、`spineGeneratedIndexed`）；`BrepEvolutionKind` 与 `NATIVE_HISTORY_BY_ENGINE` 同步扩展；解码器单测与 occt 实测钉值测试 | M0 | 1.5~2 天 |
| M2 | 边级数据面接入 `ShapeEvolution.edges` / `caps`（`inputIndex`/`inputOrdinal`/`kind`/`targets`）、`evolutionImages` 查询助手、`composeHashEvolution`（hash 串联合成）及单测 | M1 | 1~1.5 天 |
| M3 | 原生历史接线（收窄子集）：`extrude` 纯单向定长分支（及测试通过后的 combine 合成）、`loft` 非 planar-ruled 快路径非 closed 分支（边级侧面归属 + `caps`，面级 `roles`）、`sweep` transition/几何一致子集；未接分支显式降级且几何不变 | M2 | 2~3 天 |
| M4 | `edgeOn`/`wireOn`/`faceOn` 骨架（`engines:['occt']`、唯一宿主面校验、正确包装、UV 中点法向）+ P1 3D 组合近似（修正好 interpolatePoints、周期/闭合、单点退化、`fixWireOnFaceBrep`）+ 精度 spike 测试执行 | 无（可与 M1 并行启动） | 1.5~2 天 |
| M5 | `faceOn` 完整化与精度验收收口：M4 spike 达标则直接完善验收；不达标则先完成 M6 再走 M5 验收 | M4（及按需 M6） | 1~1.5 天 |
| M6 | 精确 UV pcurve 原生绑定 `edgeOnSurfaceCurve`（occt-wasm C++ + wasm 构建发版 + faijs 升级 `occt-wasm` 版本与 lockfile + 三 op 切到精确路径） | occt-wasm 发版链 | 2~3 天（spike 不达标时**提前到 M5 之前**） |
| M7 | 文档与派生代码同步（`api-contract.md` §20.3 修正及双语/i18n、`ops-api-inventory.md`、symbol-table/engine-namespaces/api.d.ts 刷新）、API 参数覆盖门禁、跨包回归 | M0~M5 | 1~1.5 天 |

建议顺序：

- 历史主线：`M0 → M1 → M2 → M3`，随后 M7 文档收尾。
- 曲面原语线：`M4`（spike）尽早与 `M1` 并行启动；**spike 结果一出立即裁决精度路线**——达标走 `M4 → M5`，不达标走 `M4 → M6 → M5`。

## §5 测试与验收（全部落长期 `*.test.ts`，可独立重复执行）

所有验证逻辑直接写入下列长期测试文件，不建 `test/probes/` 目录或 `_probe-*` 一次性脚本；行为确认与精度测量都由可重复跑的测试承载。缺陷修复测试同时钉住「当前错误输出」与「应有正确输出」（如 `it.todo` 或注释标明历史错误值，修复时翻转断言为正确值并保留历史值说明），修复后全量保持正确断言。验收比对一律按精确容差判定，不启用 PASS-NT，也不通过放宽比对口径代替达标。

### 5.1 evolution 测试

1. **`packages/core/test/evolution-query.test.ts`**（不存在则新建，存在则扩展）：
   - M0 回归钉值（先写当前错误行为钉值 + 正确期望注释，修复后断言正确值）：
     - `cad.box` → `cad.subtract` 直接 API（无 runtime 语句，`anchor == null`）：`await cad.evolution(out)` 返回 `op === 'subtract'`、`coverage === 'exact'`，**且断言具体面映射**——例如工具圆柱侧面对应的结果孔面在 `modified` 的 `to` 面序号集合内，基体被切顶面的去向符合预期（用面中心坐标/法向核对映射目标，不只断言 `records.length > 0`）。
     - 无 `anchor` 直接 API 调用不触发 `attachEvolution` 空指针异常。
     - `slot.faceEvolution`（`inOrd → outOrd[]`）转换测试：构造已知序号映射，验证 `buildEvolutionSnapshot` 输出正确的 `from → to` 面映射（防止再次把序号当 hash 或把方向读反）。
     - runtime 路径：`runtime.execute` 后 `ExecutionResult.evolution.get('<LHS变量名>')` 存在，键名为脚本左侧变量名，内容与直接 API 快照一致。
     - 多输入布尔（`fuse` / `subtract`）：工具 B 侧幸存被修改面出现在 `modified` 且 `inputIndex` 指向 B，B 侧未参与运算而幸存的面不落入 `deleted`。
     - `cad.box`（基本体新造，无输入）：`coverage === 'none'`，`records` 为空，不产生无来源 `unchanged` 记录。
     - 无历史引擎/路径：`coverage` 为 `'none'` 或 `'roles'`，不伪造 `exact`。
2. **`packages/core/test/brep/subshape-evolution.test.ts`**（新建）：
   - 纯数据单测：合成 `*Indexed` 数组验证分段步长（`count` 与 `(kind,pos)` 对数对齐）、`input` 归属 `trackedShapes` 与 `inputIndex` 换算、`inPos`/`outPos` 按类型序号映射、`deletedIndexed` 对编码、扁平 `firstShapeIndexed`/`lastShapeIndexed`、`spineGeneratedIndexed` 编码与 spine 局部序号解释、未知 `kind`（非 4/6/7）过滤。
   - occt 实测钉值：
     - `extrude`（1×1 方形截面拉伸）：`edges.generated` 中每条输入截面边的 `targets` 包含 `kind === 'face'` 的**侧面**（用目标面序号反查 `getSubShapes` 面中心/面积确认是四个侧壁面而非结果边），`modified` 给出截面边到对应结果边；cap 面与 `caps.first` / `caps.last` 序号对应。
     - `loft`（两非平行截面避免 planar-ruled 快路径，及三截面）：各截面 wire 的边在 `edgeGenerated` 中指向蒙皮侧面，cap 面序号与 `firstCap`/`lastCap` 一致；面级 `coverage` 为 `'roles'` 而非虚报 `'exact'`。
     - `pipe`/`sweep` 接入子集：`spineFaces` 非空且 `facePositions` 均为结果合法面序号；profile 边→侧面在 `edges.generated` 可查。
     - `subtract`：deleted 边与 modified 边可按 `(inputIndex, inputOrdinal)` 查到，与几何边对应。
     - 边历史空集边界：构造边列表为空的 `EvolutionData` 输入，验证快照省略 `edges` 且面级 `coverage` 不受影响。
   - `composeHashEvolution` 单测：`1→1` 串联、`1→N` 分裂后再修改、`mid` 未修改幸存保留、`mid` 被下游删除、`deleted` 合并五类情况。
   - `evolutionImages` 单测：只返回 `modified` + `unchanged` 对应结果面，明确排除 `generated` 侧面与 `deleted`。

### 5.2 建模 op 接入测试

- `packages/core/test/api/extrude-history.test.ts`（或并入现有 extrude 测试文件）：
  - 纯单向定长 `extrude`：`coverage === 'exact'`，`edgeGenerated` 侧面映射正确；产出的几何（体积、面数、包围盒、面类型统计）与未开历史的 `extrude` 路径一致（专门钉住 `normalizeSolidOrientation` 不引起差异）。
  - 未接入分支（`through`、`both`、`upTo`、`combine:'cut'` 及未经测试放行的 combine）：几何与改动前基线一致，快照不虚报不完整的 `exact`。
- `packages/core/test/api/loft-history.test.ts`：
  - 接入子集：边级侧面映射 + `caps` 断言；`tryPlanarRuledLoft` 快路径用例（两平行多边形、`ruled:true`）断言**未走 `loftWithHistory`**（面仍是平面类型而非 B 样条侧面，几何与既有测试基线完全一致）；`as:'surface'` / `closed:true` 保持原路径且 `endPoint` 相关参数校验不变。
- `packages/core/test/api/sweep-history.test.ts`：
  - 接入子集与未接入子集分别断言 `coverage`/`edges` 预期与几何一致性（体积、面数、transition 过渡面类型）。

### 5.3 `edgeOn` / `wireOn` / `faceOn` 测试（含 M4 精度 spike）

1. **纯数学单测 `packages/core/test/geometry2d/bridge/on-surface.test.ts`**（扩展）：
   - 注入模拟 kernel 验证：UV 取 `(x, y)` 忽略 `z`（不投影）；采样数量与区间边界正确；连续 UV 序列 seam unwrap 修正（合成相邻 `du` 跳变序列，验证修正后相邻 `|du| < P/2`）。
2. **occt BREP 测试 `packages/core/test/api/wire-on.test.ts`**（新建，同时承载 M4 spike 测量）：
   - `edgeOn`：
     - 平面/圆柱/球面宿主上直线段（`samples` 边线）与圆弧：`edgeOn` 产物的采样点 UV 为输入 `(x,y)`；`periodic` 与 `closed` 分支测试（构造闭合非周期边与周期闭合边/圆，验证不抛错且首尾闭合、无重复首点退化异常）；
     - 退化保护：去重后唯一 3D 点 `< 2` 的边抛 `E_EDGE_ON_DEGENERATE`，不产零长度边；恰好 2 个唯一点走直线边且有效；
     - 宿主唯一性：多面实体且非单面作 `hostFace` 时抛错，不静默取第一面。
   - `wireOn`：闭合方框 wire 映射到圆柱/球面，相邻边端点间隙 `< 1e-6`，`fixWireOnFaceBrep` 后 wire 闭合且边在宿主面上，包装 Shape 的 `kind` 为 wire 类（`fromBrepCurve`）；多 wire 输入返回 Compound。
   - `faceOn`：带 1 个内孔的方框面映射到球面/圆柱面——外环 + 孔经 `makeFaceOnSurface` + `addHolesInFace` 后面有效（`isValid`）、面积与孔洞拓扑符合预期；产物法向与宿主在 UV 中点处点积 `> 0`；多个输入 face 返回 Compound 包装；非 Face 输入显式报错。
   - **M4 精度 spike 判据测试**：
     - 球面宿主 + 圆弧/闭合样条 + 文本类多短边轮廓：密集采样点（非插值节点处）到宿主面距离最大值，记录实测数值并断言 `< 1e-5`（若实测不达标，此测试保留实测值与目标值说明，直接触发 M6 并切到精确路径后再跑绿）；
     - 圆柱跨 u seam 轮廓：连续 `u` 经 `pointOnSurface` 取值不跳变，跨缝 wire 不横穿曲面（采样点到面距离 `< 1e-5`），`makeFaceOnSurface` 成功；
     - `pointOnSurface` 越界周期 `u` 延拓行为专项断言（钉住它是否支持超出 `uvBounds` 的周期延拓）。
     - 精确路径落地后，同一测试集切到 `edgeOnSurfaceCurve` 断言更严格判据（如采样点间距离 `< 1e-6` 级或按下游 ref 比对精度），保证测试可独立验证当前主路径。
   - API 覆盖与性能：`tol` 与 `samples` 在测试中显式传非默认值调用，满足 `check-api-test-coverage.ts` L2 参数覆盖；记录 `samples=20` 单条边耗时中位数作为基准参考。

### 5.4 门禁与执行顺序

1. 先跑本次新增/修改的测试文件，以及相邻可能受影响的既有测试：`face-evolution*.test.ts`、`evolution-bindings.test.ts`、`phase0-kernel-probes.test.ts`、`sketch-on-surface` / `surface-face` 相关测试、`box`/`subtract`/`boolean` 测试。
2. 再跑静态与规范门禁：`npm run typecheck`、`npm run lint`、`npm run doc-sync`、`node scripts/check-op-dims.mjs`、`node scripts/check-ghost-deps.mjs`、`node scripts/check-workspaces-order.mjs`、`npx tsx scripts/check-api-test-coverage.ts --package=packages/core`、平台分层守卫脚本与 `node scripts/check-lockstep.mjs`（升级 `occt-wasm` 依赖后必跑）。
3. 上述全部通过后才跑 `pwsh -NoProfile scripts/ci.ps1`；CI 若有个别失败，后续只重跑失败项定位修复。所有新增与修改的测试在运行期间 stderr 无告警输出。

### 5.5 下游验收衔接

- faijs 侧交付后，`@faicad/faijs-cadquery` 具备实现 `History.generated` / `History.modified` / `History.images` 与 `func.faceOn` 的数据面和原语：
  - `History.generated(edges)` 直接消费 `evolution.edges.generated` 中 `input` 匹配目标输入边的条目，把 `targets`（含 `kind:'face'` 侧面）映射回结果拓扑包装；
  - `History.images(face)` 消费 `evolutionImages`；`imprint` 需将 `fuseAll` 裸句柄调用切到带快照的 faijs 合并入口（下游配套改动）；
  - `faceOn` 封装调用 `cad.faceOn` 并处理 CQ `tol`/`N` 参数透传。
- 下游是否把对应 6 条 blocked 翻为 PASS 由下游仓按 ref 比对规则自行验收，本计划不在 faijs 侧代为放宽或标注通过状态。

## §6 风险与对策

1. **假 `exact` 复发**：只检查 `faceEvolution.size` 或 `coverage` 字符串无法保证映射正确。M0 测试必须断言具体面映射到具体结果面；快照内部只信任显式按序号契约转换后的 hash 映射或 `HashEvolution` / `*Indexed`。
2. **`edgeGenerated` 目标类型多样**：`maker.Generated(edge)` 在拉伸/放样/扫掠中主要产出侧面 `Face`，在某些场景也可能产出边。解码器必须按 `kind` 记录目标类型，`targets` 中同时容纳 face 与 edge，消费方按目标类型筛选。
3. **边历史可能整体为空**：C++ 边循环在 `Standard_Failure` 时提前 `return` 且不 append 局部边列表，因此边列表要么完整写入要么为空；`edges` 字段只在非空时挂载，查询方对无记录输入按空集处理，面级 `coverage` 不据此冒充边级完备。
4. **原生 `*WithHistory` 改变公开几何**：
   - `extrudeWithHistory` 的 `normalizeSolidOrientation`；
   - `loftWithHistory` 的 `StraightenedLoft` 与 planar-ruled 快路径的面类型差异；
   - `sweepWithHistory` 默认 `TransitionMode.Transformed` 与当前 `sweepPipeShell` 圆角过渡不同。
   对策：严格限定接线子集、显式传对齐的 transition `options`，并用体积/面数/面类型/包围盒一致性测试钉住；不一致即保留原几何路径并如实降级 `coverage`。
5. **`loft` 面级映射为空**：跟踪对象是 wire 导致 `modified` 为空是原生结构使然，不强求 loft 面级 `coverage:'exact'`；下游 `sides generated from f.edges()` 由边级侧面映射满足，cap 面由 `caps` 提供位置。
6. **UV 周期越界与 seam 位置**：`pointOnSurface` 对超出 `uvBounds` 的连续 `u` 是否自动周期延拓需实测钉住；不支持时 P1 3D 近似跨缝即判不达标，转精确 UV pcurve 路径（`Geom2dAPI_Interpolate` 在 UV 域原生处理周期），不做 u 取模折返导致 3D 点跳 seam 的伪修正。
7. **跨仓发版周期（M6）**：`occt-wasm` 是独立 npm 包，C++ 绑定改动必须经 wasm 编译、发版、faijs 升依赖版本与 lockfile 后才可用。若 M4 spike 判定 P1 不达标，立即把 M6 提为最优先项，M1~M3 历史任务可并行推进不受阻塞。
8. **公共类型连带影响**：`cad.evolution` / `cad.history` / `cad.lineage` 共享同一个 `evolution()`。所有新增字段均为可选、不删改现有字段名与 `records` 的 face 语义，并同步修正 `docs/api-contract.md` §20.3 长期存在的字段漂移。
9. **句柄生命周期**：`buildEvolutionSnapshot` 与 `subShapeHashes` 在 op 内句柄释放前完成；`loftWithHistory` 为 `endPoint` 创建的临时顶点句柄在 `finally` 中 release，且必须在结果快照计算之后再释放。

## §7 非目标

- 不在 faijs 中实现 CadQuery 的 `History` 类或 `cadquery.func` 命名空间函数；只交付数据面与原语。
- 不改 `cad.subtract` / `cad.extrude` / `cad.loft` / `cad.sweep` 等现有公开 op 的参数签名与默认几何行为。
- 不为 `wireOn` / `edgeOn` 提供任意 3D 几何到曲面的正交投影语义。
- 不把 `faceOn` 做成通用包覆/贴花建模引擎，只对齐 CQ `faceOn` 的 UV 映射语义。
- 不改动 `sketchOnSurface` 既有 `orientLikeHost` 行为或 `loft` planar-ruled 快路径的几何策略。
