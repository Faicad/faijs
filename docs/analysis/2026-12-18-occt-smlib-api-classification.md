# occt-wasm / smlib-wasm API 分类初判 与 occt 命名空间豁免机制

> 2026-12-18，基于磁盘安装版本实测。详细逐方法台账见同目录 `2026-12-18-occt-smlib-api-classification.json`。
> 本报告为初判（P0 对拍前），`common` / `exempt-candidate` 的最终归属以双引擎对拍结果为准。

## 1. 基线（实测）

- **occt-wasm 5.28.0**（`node_modules/occt-wasm/dist/index.d.ts`，与根 `package.json` 声明一致）：`OcctKernel` **唯一方法名 240 个**（重载折叠，`[Symbol.dispose]` 不计）。
  - 5.24.1 时实测 229 个；5.28.0 新增 12 个：`offsetFaces`、`offsetFacesWithHistory`、`stretch`、`stretchWithHistory`、`stretchFace`、`stretchFaceWithHistory`、`makeHyperbolaArc`、`makeParabolaArc`、`castRays`、`curveKnotSetMultiplicity`、`curveDegreeReduce`、`init`。
  - 基线一律以生成器实测为准，不手写；`.d.ts` 里出现未分类方法时 `gen-engine-namespaces.ts` 直接**报错拒绝生成**（防静默丢弃）。
- **@faicad/smlib-wasm 0.1.0**（`dist/index.d.ts`）：`SmlibKernel` 公开实例方法 **82 个**（含 `create` / `wrap` / `init` 三个生命周期入口）。

## 2. 分类规则

| 类别 | 含义 | 归属 |
|---|---|---|
| `common` | OCCT 与 smlib 都有等价能力（语义可对齐） | 只进 `cad`（已有 op，或补齐 `cad` op）；不进 `occt` |
| `occt-only` | 仅 OCCT 有该能力 | `occt.<原生方法名>` |
| `exempt-candidate` | 能力属于 common，但 OCCT 原生方法带有 `cad` op 表达不了的参数/形态/语义 | 经豁免登记后保留 `occt.<原生方法名>`（受反滥用门禁约束） |
| `not-exposed` | 生命周期 / 系统 / 调试接口 | 不进脚本面 |
| `occt-only-opaque` | 返回非 Shape 对象（XCAF 文档） | 不透明包装或显式不暴露，按单独决策 |

**明确不构成豁免的情形**（能力已可由 `cad` 表达，只是写法/性能不同）：

- 可由多个 `cad` op 组合得到（如 `makeBoxFromCorners` = `cad.box` + `cad.translate`）；
- 纯性能批量接口（`*Batch`，如 `translateBatch`、`queryBatch`、`filletBatch` 等 8 个）；
- 纯数学工具（如 `composeTransform`）。

## 3. 统计

### OCCT（240 个唯一方法名，occt-wasm 5.28.0）

| 类别 | 数量 | 占比 |
|---|---:|---:|
| `common`（应只走 `cad`） | 90 | 37.5% |
| `occt-only`（仅 OCCT 能力） | 125 | 52.1% |
| `exempt-candidate`（扩展形态豁免候选） | 15 | 6.3% |
| `occt-only-opaque`（XCAF） | 2 | 0.8% |
| `not-exposed`（生命周期/系统） | 8 | 3.3% |
| **合计** | **240** | **100%** |

`occt` 命名空间实际暴露 **142 个**（`occt-only` 125 + `exempt-candidate` 15 + `occt-only-opaque` 2）。

`occt-only` 125 个里包括：24 个 `*WithHistory`（血缘/演化数据机制，smlib 无）、8 个 `*Batch`、4 个视图渲染（`toSVG` / `toMultiviewSVG` / `toPNG` / `toMultiviewPNG`）、BREP 序列化 4 个、多种建模特征与修复/查询工具，以及 5.28 新增的 `offsetFaces*` / `stretch*` / `makeHyperbolaArc` / `makeParabolaArc` / `castRays` / `curveKnotSetMultiplicity` / `curveDegreeReduce`（`cad` 无对应 op，故不属 `common`）。

`not-exposed` 8 个：`release`、`releaseAll`、`checkpoint`、`releaseSince`、`describe`、`[Symbol.dispose]`、`getRawModule`、`getRawKernel`，以及 5.28 的 `init`（wasm 初始化入口，faijs 自己做装载）。

> 当前 `cad` 命名空间里有 30 个左右成员实际只在 occt 上实现（`ellipsoid`、`thicken`、`draft`、`defeature`、`filletVariable`、`sew`、`sewAndSolidify`、`unifySameDomain`、`removeHolesFromFace`、`reverseShape`、`nonPlanarFace`、`faceOnSurface`、`liftCurve2d`、`curveDegreeElevate/Insert/Remove`、`toSVG` 族、`exportBrep`/`import_brep`、`projectView`/`projectSheet`、`linearPattern`/`circularPattern`、`fixShape`、`simplify` 等），按新规则应迁出 `cad`。

### smlib（82 个公开方法）

| 类别 | 数量 |
|---|---:|
| `common`（应只走 `cad`） | 64 |
| `smlib-only`（`isManifold`、`meshCounts`） | 2 |
| `not-exposed`（`release*`/`scope`/`checkpoint`/`stats`/`kindOf`/`probeEh`/`meshRelease`/`create`/`wrap`/`init` 等） | 16 |
| **合计** | **82** |

## 4. 豁免候选清单（15 个，均为初判）

| OCCT 原生方法 | 对应 cad op | OCCT 额外形态/参数（cad 当前表达不了的点） |
|---|---|---|
| `fillet` | `cad.fillet` | `FilletRadius` 对象形态 / 逐边半径数组（单一半径已在 cad 覆盖） |
| `chamfer` | `cad.chamfer` | `ChamferDistance` 对象/数组形态（`equal` 之外的逐边距离类型） |
| `shell` | `cad.shell` | `tolerance`、`joinType (Arc|Intersection)` |
| `loft` | `cad.loft` / `cad.loftAdvanced` | `ruled` / `isSolid` 组合形态（需对拍确认 cad 是否已覆盖） |
| `makeHelixWireHanded` | `cad.helix` | `leftHanded` 旋向参数 |
| `pipe` | `cad.sweep` | 任意 spine 边的扫掠形态 |
| `simplePipe` | `cad.sweep` | 任意 spine 边的扫掠形态 |
| `sweep` | `cad.sweep` | `transitionMode` 过渡模式 |
| `sweepPipeShell` | `cad.sweep` | `freenet` / `smooth` 选项 |
| `sweepOriented` | `cad.sweep` | `mode` / `up` / `auxSpine` / `SweepOrientedOptions` |
| `sweepAdvanced` | `cad.sweep` | `SweepAdvancedOptions` 全量控制面 |
| `sweepFull` | `cad.sweep` | `SweepFullOptions` 全量控制面 |
| `generalTransform` | `cad.applyMatrix` | 非均匀缩放/剪切的 GTransform 语义 |
| `getBoundingBox` | `cad.bounds3D` | `options`（`useTriangulation` 等精确/三角化模式） |
| `bsplineSurface` | `cad.surface` | 控制点网格输入形态（与 smlib `surfaceFromPoints` 同概念） |

P0 对拍后的处置：若 `cad` op 已能表达该形态 → 降为 `common`，`occt` 不保留该成员；若确认无法表达 → 进入下面的豁免机制。

## 5. 豁免机制方案（独立豁免，不引入能力组/间接层）

豁免不是能力组、不是能力 id、不是运行时查找，而是**构建期分类台账里的一条显式白名单记录**，直接挂在具体 `occt.<原生方法名>` 成员上。

1. **单一真源**：分类台账（人工维护分类结论 + 生成器校验 wasm 声明同步）是唯一事实来源；每个方法一条记录：`{ method, category, cadOp?, extendedForm?, gate?, test? }`。生成器据此产出符号表、`.d.ts`、预检数据与 `occt` 成员注册表。
2. **默认无豁免**：未登记为 `exempt` 的方法，要么是 `occt-only`，要么不进 `occt` 命名空间。`occt` 成员集合 = `occt-only` ∪ `exempt`，其余共同能力只经 `cad`。
3. **准入三条硬条件**（缺一不可，CI 校验）：
   - 对应的 `cad` op 存在；
   - 必须点名列出一个或多个**参数名/形态**是 `cad` op 无法表达的（不接受「更灵活」「更强大」这类模糊理由）；
   - 有测试证明该扩展形态在 occt 引擎下可用，且 `cad` op 无法产出同一结果。
4. **反滥用门禁（核心）**：豁免成员保留原生方法名，但生成包装与静态预检共用一个由 `extendedForm` 生成的判断：
   - 调用参数**只命中共同子集**时 → 静态预检直接报 `E_USE_CAD_OP`（hint：改用 `cad.<op>`），不放行到 occt；
   - 只有使用扩展参数/形态时才允许执行，并且要求当前引擎为 occt；
   - 例：`occt.fillet(s, edges, 2)` → 报错指向 `cad.fillet`；`occt.shell(s, faces, 2, 0.01, 'arc')` 才放行。脚本语言无循环/动态成员，参数形态静态可判，预检与运行时共用同一判定表，结论一致。
5. **引擎归属**：豁免成员同 `occt-only` 一样，目标引擎为 smlib 时预检 `unsupported`、运行时 `E_ENGINE_NAMESPACE_MISMATCH`。
6. **技术债回收**：当 `cad` op 后续支持该扩展形态时，删除对应豁免条目，`occt` 成员随之消失；豁免条目不允许无记录地长期存在。
7. **命名冲突**：豁免成员与 `cad` 成员同名但位于不同命名空间（`occt.fillet` / `cad.fillet`），由第 4 条门禁防止误用；如后续确认冲突风险高，可改为带后缀的显式名（如 `occt.filletVariableRadii`），名称在台账中固定。

## 5.1 `cad` 单引擎封装 op 清单（一律标 deprecated）

判定规则：`cad` 命名空间中，实际只支持 OCCT 一方的 op 一律标 `deprecated`（给出替代：`occt.<方法名>` 或 `cad` 中两引擎共同的等价 op；`filletVariable` 即首例——smlib 适配器是 `unsupported('filletVariable')` 桩）。

当前静态可确认的共 **71 个**（`cad` 198 个可调用成员）：

### A. defineOp 已声明 `engines: ['occt']`（38 个）

`screw`、`sketchOnSurface`、`punchHole`、`draft`、`thicken`、`reverseShape`、`sweepRaw`、`loftAdvanced`、`surface`、`offset2d`、`solidFromFaces`、`halfSpace`、`approximatePoints`、`interpolateWithTangents`、`curveDegreeElevate`、`curveKnotInsert`、`curveKnotRemove`、`faceOnSurface`、`nonPlanarFace`、`makeSolid`、`reverseSurfaceU`、`outerWire`、`draftPrism`、`liftCurve2d`、`commonCells`、`boolean`、`import_brep`、`complexExtrude`、`twistExtrude`、`roof`、`thread`、`locate`、`split`、`offset`、`heal`、`simplify`、`autoHeal`、`fixSelfIntersection`

### B. 普通函数 + `assertEngineFor(..., ['occt'])` 或直调 OCCT 内核（25 个）

| 文件 | op |
|---|---|
| `api/shape-type/index.ts` | `isEdge`、`isFace`、`isShell`、`isVertex`、`isWire`、`isCompound`、`isCompSolid`、`isEqual` |
| `api/view-export/index.ts` | `toSVG`、`toMultiviewSVG`、`toPNG`、`toMultiviewPNG` |
| `api/measure-query/index.ts` | `containsPoint`、`distanceBetween`、`inertia`、`linearCenterOfMass`、`projectPointOnEdge`、`projectPointOnFace`、`classifyPointOnFace`、`uvFromPoint`、`vertexPosition`、`subShapeCount`、`iterShapes` |
| `api/curve-sketch/index.ts` | `curveIsPeriodic` |
| `api/export-brep.ts` | `exportBrep` |

### C. 未声明 `engines` 但实际踩 smlib 桩（8 个）

| op | 原因（smlib 适配器桩 / 未实现） |
|---|---|
| `filletVariable` | `unsupported('filletVariable')` |
| `ellipsoid` | `unsupported('makeEllipsoid')` |
| `defeature` | `unsupported('defeature')` |
| `unifySameDomain` | `unsupported('unifySameDomain')` |
| `sew` | `unsupported('sew')` |
| `sewAndSolidify` | `unsupported('sewAndSolidify')` |
| `removeHolesFromFace` | `unsupported('removeHolesFromFace')` |
| `convexHull` | L1 `hullFromPoints` → `unsupported('hullFromPoints')` |

### D. 部分支持（不算单方，保留 `cad` + 例外说明，不标 deprecated）

| op | smlib 现状 |
|---|---|
| `loft` | 实体放样可用；壳层路径踩 `loftShell` 桩 |
| `chamfer` | 仅全边集等距；逐边/两距离/距离角度路径在 smlib 报 `E_CHAMFER_NO_PER_EDGE` |

> 说明：以上为按当前代码静态扫描（`engines` 声明、`assertEngineFor`、适配器 `unsupported` 桩）的首批清单；P0 对拍后补全遗漏项并删除已补齐 smlib 的条目。

## 6. 对架构方案文字的修订点

1. 删除验收标准中的「通过 `occt.<方法名>` 可调用 occt-wasm 全部唯一方法」，改为：**`occt` 命名空间 = `occt-only` 方法 + 已登记的豁免方法（occt-wasm 5.28.0 下为 142 个）；共同能力只在 `cad`；台账外方法不允许存在 —— 生成器遇到未分类方法即报错。**
2. §4.2 的分类表增加第四类「豁免（common 能力 + OCCT 扩展形态）」，并写明上面第 2、3、4 条准入与反滥用规则。
3. 基线数字以生成器实测为准（当前 occt-wasm 5.28.0：240 个唯一方法名、`occt` 命名空间 142 个），不手写、不跨版本复用。