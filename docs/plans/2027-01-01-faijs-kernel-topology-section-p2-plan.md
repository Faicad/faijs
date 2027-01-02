# 2027-01-01 faijs 内核拓扑/极值/剖面查询与 P2 能力开发方案

> 状态：方案（部分已被上游采用）
> 日期：2027-01-01（2027-01-02 按 `occt-wasm 5.33.0` 最终 API 修订）
> 方案出处：Kimi-K3.2-Flash + WorkBuddy
> 修订说明：上游整合 PR #726 已把本方案 14 个方法中的 **5 个**（`curveOnSurfaceData`、`interpolateUVCurveOnSurface`、`wireEdgesOnFace`、`shapeTolerance`、`isDegenerate`）合入 `occt-wasm` 并随 npm `5.33.0` / crate `8.12.0` 发布；其余 **9 个**方法（`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 会话 4 方法、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`）**尚未交付上游**，仍为后续跨仓请求。上游未采用原提案的新结构体 `Curve2DData`：`curveOnSurfaceData` 返回既有 `CurveData`（2D `z=0` 编码），`interpolateUVCurveOnSurface` 输入点为 `{u,v}`、默认 `tolerance=1e-9`（相邻点最小间距），`wireEdgesOnFace` 对不完整链抛错，`degeneratedShape` 最终命名 `isDegenerate`；`occt-wasm 5.33.0` 还另行包含 `closestPoints`（不属于本方案范围）。本文涉及这 5 个方法的设计已按 5.33.0 最终 API 修正；其余 9 方法保留为后续请求设计。
> 代码基线：`faijs` `@faicad/faijs` `0.59.0`（依赖 `occt-wasm ^5.33.0`，已升级）；上游 `occt-wasm` 已发布 `5.33.0`（PR #726）；`faijs-native` 本地 `HEAD = cbeda28c4111ea25beeff695e623620aaae5e234`（尚待同步 5.33.0 facade）；OCCT 本地源码树 `C:\my\Faicad\OCCT\src`
> 实施范围：本仓（`faijs`）的公开类型、API 装配、TS 契约与算法、测试与生成物；跨仓前置（`occt-wasm` 薄封装原语、`faijs-native` 原生 facade/桥接同步与打包、`faijs-step` 消费侧切换）以接口契约与外部交付物形式列出

## 0. 用户原话

本次会话用户请求原话：

> 阅读文档：
> - `C:\my\Faicad\faijs-step\docs\plans\2026-12-31-step2faijs-faijs-kernel-interface-requests.md`
> - `C:\my\Faicad\faijs-step\docs\plans\2026-12-31-step2faijs-kernel-boundary-and-section-levels-plan.md`  和 docs/2027-01-01-faijs-p2-cross-repo-improvement-plan.md
> 分析设计是否合理？请在理解了需求后，直接从0开始写新的文档，先写一份faijs的开发方案文档。

2027-01-02 按上游最终 API 修订时的用户请求原话：

> docs/plans/2027-01-01还有一篇文档啊，修改了吗？
>
> 必须也修改了，不准提交

逆向工程需求讨论中的用户原始诉求原话：

> 我的目的不是导出svg。我的目的是拿到精确的剖面曲线，方便参数化重建。你去看../faijs-step项目，它在逆向的过程中，是自己逐层扫描step文件拿到边界数据的，这个能否通过occt内置算法实现？

> 我记得之前faijs-step/scripts目录还有逐层扫描step文件的，当时拿到的是精确的解析曲线吗？也能够用OCCT内置api实现吗？还有，之前逐层扫描碰到的难点是不知道应该扫描哪些层，其实主要是关注几何轮廓突变的层，代表有新的实体，这个能用OCCT解决吗？

UV 映射与精确 pcurve 路线整合的用户请求原话：

> 这里还有一份方案docs/plans/2027-01-01-exact-pcurve-surface-edge-mapping-plan.md， 其设计是否合理？请把它的需求和api变更（可能需要调整）整合进我们写的这份文档。

UV 映射与精确 pcurve 路线相关用户原话：

> 那么，根据之前的两份方案，还有当前的代码现在，请写一份新的整合的方案，把occt-wasm和faijs需要的改动和api实现细节都写出来。

> faijs的api里，faceOnSurface ，faceOn区别是什么？

> faceOn为什么是采样呢？能否不是采样呢？

> 精确 pcurve 路径（计划中的 M6），到底写在哪里？

occt-wasm 第三方边界与薄封装设计审查的用户请求原话：

> 请重新审视你的occt-wasm的api的设计，occt-wasm是第三方的项目，必须和faijs隔离。occt-wasm 只封装 OCCT 已有原语/API，尽量 1:1 透传。不要把它当成业务逻辑层。
>
> 这是另外一个agent的意见：
> 按 **occt-wasm 自身的 API 设计理念**衡量，有 4 个高层设计问题、若干签名 / 类型问题和 4 处与该仓现状不符的事实性描述，建议在 Phase 0 冻结前修订：
> 1. **把自定义二进制 TLV（含魔数 `FITJ`）直接暴露成 occt-wasm 公共 TS 返回值，并由 faijs 负责解码**—— 这与 occt-wasm “公共 API 只返回结构化值” 的原则正面冲突（高）。
> 2. **`topologyGraphBatch` 的 flags bitmask + 17 节超级方法**偏离该库 “显式布尔 / 独立方法” 风格，并与其他新方法大量重复（高）。
> 3. **`segmentPeriodicSurface` 与库内已有的 NURBS 约定（`nurbsSurface` 输入 / `NurbsSurfaceData` 结构）背道而驰，且 wasm 参数宽度超限**（高）。
> 4. **`stepEntityMaps_` 生命周期与 arena 语义不一致，`clearStepEntityMaps` 漏在 “8 个方法” 之外**（高）。
> 5. 私有成员被自由函数访问、`sectionPlaneBatch` 句柄混进数值数组且未用 `BatchScope` 等实现层一致性问题（中）。
> 6. 4 处文档事实错误（头文件是否生成、`wasi_exports.cpp` 是否提交、TS 返回类型先例、`getCenterOfMass/uvBounds` 风格）（低）。

## 1. 需求拆解、目标与非目标

### 1.1 需求项与 faijs 交付面映射

本方案把跨仓接口请求（编号 K-01～K-03）、跨仓内核改进工作包（编号 WP1～WP6）以及 `edgeOn`/`wireOn`/`faceOn` 精确 pcurve 路线整合成单一设计，共用底层原语与生成物链，避免同一能力在不同模块重复实现。

| 编号 | 需求项 | faijs 公开交付面 | 类型/装配形态 | 依赖 |
|---|---|---|---|---|
| K-01 | 跨层 B-Rep 引用链拓扑图、原生 UV 域、`stepId` 映射、开壳/混合 compound 面集合 | `cad.topologyGraph(shape, opts?)`、TS 导出 `topologyGraph`；`cad.stepEntityIds(shape, kind)`、TS 导出 `stepEntityIds` | 返回纯数据的普通函数（非 `defineOp`） | 既有 `getSubShapes`/`ancestorsIndexed`/`outerWire`/`shapeOrientation`/`curveIsClosed`/`curveData`/`surfaceData`/`uvBounds`/`isSame` + 新薄原语 `wireEdgesOnFace`、`shapePositionIn`、`seamOnFace`、`isDegenerate` + STEP 会话薄封装 `openStepReader`/`stepReaderShape`/`stepEntityIds`/`closeStepReader` |
| K-02 | 任意方向 `dir` 的子形状紧极值与去重顶点 | `cad.subShapeExtents(shape, opts)`、`cad.subShapeVertices(shape)` 及同名 TS 导出 | 返回纯数据的普通函数 | 新薄原语 `optimalBoundingBox`（`BRepBndLib::AddOptimal` → `BBoxData`）、`shapeTolerance`（`BRep_Tool::Tolerance`）+ 既有 `getSubShapes`/`vertexPosition`/`located` |
| K-03 | 任意平面精确剖面曲线/带孔面域、源面归属、共面退化诊断 | `cad.sectionProfile(shape, opts)`、TS 导出 `sectionProfile` | 返回纯数据的普通函数 | **无新 facade 方法**：复用既有 `sectionPlane`/`getSubShapes`/`curveData`/`curvePointAtParam`/`uvFromPoint`/`pointOnSurface`/`classifyPointOnFace`/`surfaceData`/`ancestorsIndexed`/`shapeTolerance`（§4 新薄标量方法）+ faijs 现有 `section-face.ts` 环链路与 `segments.ts` `loopSegments` |
| WP1 | 原生 `BRep_Tool::CurveOnSurface` p-curve；`cad.pcurves` 区分来源；circle/ellipse/line/bspline 转 2D NURBS | `pcurves(shape, opts?)` 新增可选 `opts`；`EdgePcurve`/`PcurveData` 增量可选字段；`nativeToBspline(p)` 纯函数 | `pcurves` 仍是普通函数；`nativeToBspline` 为纯 TS 普通函数 | 新薄原语 `curveOnSurfaceData`（5.33.0 已交付，返回既有 `CurveData` 2D `z=0` 编码，非 `Curve2DData`）+ 既有 `getSubShapes`/`shapeOrientation`/`shapeTolerance` |
| WP2 | `edgeOn`/`wireOn`/`faceOn` 切到原生 UV pcurve 建边；`edgeOn` 支持 UV 点列输入与 `periodic`；`faceOn` 支持 face compound 展开；`edgeOn`/`wireOn`/`faceOn` 自适应 UV pcurve（`adaptive`/`maxSamples`）；`faceOnSurface` 自适应投影 pcurve（`adaptivePcurve`） | `EdgeOnOptions` 扩 `periodic`/`adaptive`/`maxSamples`；导出类型 `UvPoint`；`EdgeOnPrecision` 增 `unmeasuredCount`；`FaceOnSurfaceOptions.adaptivePcurve?: boolean` | 既有 `defineOp` 原地扩展 `argKeys`/`schema`/JSDoc 与内部实现；`UvPoint` 经 `api/index.ts` 导出 | 仅 1 个新 pcurve 建边原语 `interpolateUVCurveOnSurface` + 既有 `curveParameters`/`curveIsClosed`/`curveIsPeriodic`/`curvePointAtParam`（采样、去重、闭合/周期规则全在 faijs TS）；`faceOnSurface.adaptivePcurve` 与 `unmeasuredCount` 修复不依赖新 facade |
| WP3 | `segmentBSplineSurface` 支持周期、高阶、有理 NURBS | 既有 `segmentBSplineSurface`（签名不变，解除周期报错） | 既有 `defineOp` 返回 `Shape` | 新薄原语 `bsplineSurfaceNotPeriodic` 与 `bsplineSurfaceSegment`（返回 `ShapeId` 面）+ 既有 `surfaceData`（读取 `SurfaceData.bspline` 的 `NurbsSurfaceData`） |
| WP4 | `compareStepFiles`/`compareStepBuffers` 的 bbox 精度选择与拓扑结构形状匹配 | `CompareOptions.bboxPrecision?: 'precise'\|'loose'`、`CompareOptions.topologyShapeMatch?: 'off'\|'report'\|'gate'`；`StepCompareResult.topologyShape?`；CLI `compare` 新 flag | 既有接口增量可选字段；CLI 参数解析扩展 | 无新 facade 方法（`OcctKernel.getBoundingBox` 已支持选项对象） |
| WP5 | `exportStep`/`exportStepInfo` 允许导出纯 wire/edge/非实体拓扑 | `ExportStepOptions.allowNonSolid?: boolean`（默认 `false`）；库面 `ExportOptions.allowNonSolid?: boolean` | 既有普通函数/`defineOp` 选项扩展 | 无新 facade 方法；`brep/export/step.ts` 展平层级补 `wire` |
| WP6 | native 与 Node(wasm) 同接口同 schema、对拍与运行时/打包同步 | `getOcctKernel()` 新增 `OcctKernel` 方法在双运行时同一 TS 实现上运行 | 外部仓同步原生库与 bundle，本仓只跑注入式对拍测试 | `occt-wasm` codegen、`faijs-native` facade 同步与构建 |

### 1.2 目标

1. 逆向取证所需的 B-Rep 引用链（`solid → shell → face → wire → 有序带方向 edgeUse → edge`）与 `stepId` 直接从 OCCT 拓扑和 STEP Transfer 映射给出，替代文本引用链解析、中心距/半径打分配对与采样首尾猜测的 UV 域。
2. 精确剖面交线、闭合带孔面域、段级源面归属、任意方向极值、原生 p-curve 作为内核精确查询原语暴露给宿主，解析曲线保持解析参数与类型，非解析交线如实给出曲线类别、NURBS 控制数据和公差，不做回吸拟合。
3. WP1、WP4、WP5 保持默认调用行为不变；WP3 把原先抛错的周期输入变为可执行且非周期成功输入结果不变；WP2 中 `faceOnSurface` 保持默认行为不变，`edgeOn`/`wireOn`/`faceOn` 的 Shape 输入建边统一升级为带宿主面精确 pcurve 的原生路径（公开选项 `tol`/`samples`/`strictTolerance`、错误码、诊断码与返回 Shape 包装保持不变，3D 贴合残差收紧）。
4. Node(wasm) 与 native 共享同一份 faijs TS 业务逻辑与 occt-wasm 薄封装 C++ 原语，不维护两套拓扑遍历、剖面组装或 p-curve 读取代码。
5. `occt-wasm` 保持独立的第三方 OCCT 绑定层定位：新增方法只封装 OCCT 已有原语类/函数与显式句柄会话，公共 TS 返回值只使用结构化对象（既有 `BBoxData`/`SurfaceData`/`CurveData`，上游 5.33.0 未新增结构体；原提案 `Curve2DData` 未被采用）、`ShapeHandle`/`ShapeHandle[]`、布尔/整数/浮点标量或与输入等长的平行数组；业务聚合、多选项组合遍历与 faijs 领域契约全部留在 faijs TS。

### 1.3 非目标（边界划分）

- 不做工程图/剖视图渲染语义：不接入 HLR/SVG，不生成剖面线 hatch、尺寸标注、半剖/旋转剖图元，不走 `HLRBRep` 的 `OtherCurve` 折线退化路径。
- 不为 `cad` 面引入网格/三角化兜底：`cad` 是单一 BREP 链；上述查询无 BREP 句柄时直接报参数/句柄错误，不退化为显示 mesh 拾取拓扑或网格求交。
- 不把“扫描哪些层”的最终业务判定放进 faijs core：faijs core 提供 `subShapeExtents`、`subShapeVertices`、`sectionProfile` 精确原语；临界层候选合并（`levelMergeTol`）、band 中点采样、结构签名比较、跨层参数连续性去噪、新实体层判定属于 `faijs-step` 的领域逻辑，在 `faijs-step` 侧实现。
- 不在 faijs core 内用正则扫描 STEP 文本来补 `stepId`：映射统一来自 OCCT `STEPControl_Reader` 的 `TransferReader` 与 `StepModel`。文本解析保留在 `faijs-step` 的独立 oracle。
- 本轮不改 `STEPCAFControl_Reader` 的 NAUO 装配结构解析；`stepEntityIds` 的首期数据源限定为 `STEPControl_Reader` 非装配导入通道（详见 §3.6）。
- 不修改 BTPP v1 二进制格式，`session.topology()` 既有扁平摘要通道保持原样。
- `wireOn`/`edgeOn`/`faceOn` 切换原生 pcurve 路径不改 `sketchOnSurface` 及其 `geometry2d/bridge/on-surface.ts` 的 `sampleEdgeAsHostUV`/`unwrapPeriodicU` 导出与单测（`wire-on.ts` 不再 import `sampleEdgeAsHostUV`）；不改 `faceOnSurface` 的非自适应默认建边路径、`nonPlanarFace`、`fillSurface`、`makeFaceOnSurface`。
- `wireOn`/`edgeOn`/`faceOn` 本轮不做解析曲线 `(X,Y)` 零采样直译为解析 2D 曲线（`Geom_Line`→`gp_Lin2d` 等）的可选增强路径：不新增 `edgeOnSurfaceExact` facade 方法、不在公开选项中暴露该模式。
- `occt-wasm` 侧不承担 faijs 业务编排：拓扑图节点/邻接/归属关系组装、方向极值 `dir` 旋转与区间聚合、剖面段 2D 投影与源面归属、UV 点采样去重与闭合/周期参数收尾、STEP 多实体归属合并策略均在 faijs TS 实现；`occt-wasm` 只提供薄原语和显式句柄会话。

### 1.4 仓库职责分工

| 仓库/包 | 本方案中承担的职责 | 明确不承担 |
|---|---|---|
| `occt-wasm`（外部前置，第三方薄封装） | 已交付 5 个独立薄原语（`curveOnSurfaceData`、`interpolateUVCurveOnSurface`、`wireEdgesOnFace`、`shapeTolerance`、`isDegenerate`，见 `5.33.0` PR #726）；其余 9 个（`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 会话 4 方法、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`）为尚未交付的后续跨仓请求；5.33.0 未新增结构体，`curveOnSurfaceData` 返回既有 `CurveData`（2D `z=0` 编码），`interpolateUVCurveOnSurface` 输入 `{u,v}`；`occt_kernel.h` 手写声明、`stepReaders_` 会话注册表字段（后续）；`xtask` `MethodSpec`（内联 `CustomBody` 成员方法体，不改 `facade/src/kernel.cpp`）；TS `OcctKernel` 薄包装；本仓测试与 release-please 版本发布 | 不实现 faijs `TopologyGraph`/`SectionProfile`/`EdgeOn` 领域组装，不写拓扑图 TLV 打包、剖面 2D 投影、边 UV 采样去重、方向极值 `dir` 旋转编排、临界层合并或 STEP 导入隐式副作用缓存，不引用 faijs 类型 |
| `faijs` / `packages/core`（本仓主体） | 公开 TS 类型与契约；在 TS 编排 `occt-wasm` 薄原语完成：B-Rep 引用图组装与邻接/归属推导、句柄→`TopologyIndex` 序号映射、`ancestorsIndexed` 转置/切片、`nativeUvBounds`/`bsplineUvDomain` 组装、STEP 会话归属 LRU 缓存与 `stepId` 映射、方向四元数矩阵与旋转后 `optimalBoundingBox` 高度区间聚合、剖面边 3D→平面 2D `(u,v)` 投影与解析参数/椭圆/弧构造、`uvFromPoint`+`pointOnSurface` 曲面距离与 `classifyPointOnFace` 面内判定的源面归属及 `surfaceData` 共面检测、2D NURBS→`SectionSpline2D` 映射、环/面组装与面积精确口径；`nativeToBspline` 纯函数；WP2 边采样/UV 去重/闭合周期规则/自适应、`faceOn` compound 展开与 `unmeasuredCount` 修复、`faceOnSurface` 自适应；WP3 `NurbsSurfaceData`→`NurbsSurfaceOptions` 转换；WP4/WP5；分类台账与生成物、测试与文档 | 不修改 `occt-wasm` 第三方库的通用返回约定；不在 faijs 里模拟 OCCT BOP、`Geom2dAPI_Interpolate` 或 `SetNotPeriodic` 内部算法 |
| `faijs-native`（外部前置） | 同步 vendored `occt-wasm-facade`（含 `SOURCE-VERSION.txt`，升到 `5.33.0`）；5.33.0 未新增返回结构体，`CurveData` 字段表已存在，无需新增 `Curve2DData` 条目；重新运行 C ABI / transport / raw-shim / koffi codegen；确认 5.33.0 新方法不进 `src/facade-gaps.cpp` 未实现桩；重编原生库、`occt-native-host`、`faijs-runtime.js` 与 runner 包；跑 native 对拍 | 不另写 native 专用拓扑/剖面/UV 插值算法分支，不要求 BTPP v2 才能用新 API |
| `faijs-step`（消费方，外部） | 用 `topologyGraph` 替换 `buildBrepGraph` 内部数据源；用 `subShapeExtents`/`subShapeVertices` + `sectionProfile` 实现临界层扫描、band 签名与连续性去噪；保留 Python 与文本 P 层 oracle | 不在 `faijs-step` 侧维护第二份内核拓扑/剖面实现 |

## 2. 架构设计与跨运行时契约

### 2.1 代码基线事实锚点（本设计的依据）

以下均为本方案实施起点处已核实的源码事实（行号对应基线 commit）：

| 事实 | 位置 |
|---|---|
| 返回纯数据（非 `Shape`）的 `cad` 接口写成普通函数并在 `api-namespace.ts` 字面量中显式列出（不用 spread），`QUERY_TRACE_NAMES` 是单独的集合 | `packages/core/src/api/api-namespace.ts:35-50`、`:338-378`、`:387-412` |
| 现有 `pcurves` 是普通函数，`assertKernelFor('pcurves','occt')`，`brepOf(shape)` 取句柄，返回 `FacePcurves[]`，逐面临时句柄 `api.release` 回收 | `packages/core/src/api/measure-query/index.ts:1197-1230` |
| `PcurveData` 是扁平结构（`kind`/`point`/`direction`/`center`/`radius`/`degree`/`knots`/`multiplicities`/`poles`/`weights`/`first`/`last`/`fitError`），`EdgePcurve extends PcurveData` 增加 `edgeIndex`/`edgeFirst`/`edgeLast`，JSDoc 明确是宿主 UV 求值重建而非 `CurveOnSurface` | `packages/core/src/api/measure-query/index.ts:573-623`、`:1180-1183` |
| `cad` 命名空间已存在普通函数 `vertices`（链式选择器函数），新顶点查询函数不能占用 `vertices` 名字 | `packages/core/src/api/api-namespace.ts:358-362` |
| `EntityRef.ordinal` 是 `getSubShapes(brepOf(shape), kind)` 的 0 基下标；occt-wasm `getSubShapes` 使用 `TopologyIndex`（`NCollection_IndexedMap` + `TopTools_ShapeMapHasher`，忽略方向去重） | `packages/core/src/topology/entity/types.ts`；`occt-wasm/facade/generated/kernel.cpp:3875-3887`；`occt-wasm/facade/include/occt_kernel.h:415-440`、`:1064-1069` |
| 显示拾取拓扑（`SelectorRuntime`、`faceIds`、hash）与显示 mesh 三角形绑定，是独立于 B-Rep 引用链 ordinal 的命名域 | `packages/core/src/brep/brep-topology.ts:56-125`；`AGENTS.md:172` |
| occt-wasm 已有 `checkpoint()`、`releaseSince(mark)`、`getShapeCount()`、`releaseAll()`；`BatchScope` 是批量返回 `VectorShapeIds` 的既有 RAII 工具 | `occt-wasm/facade/include/occt_kernel.h:565-570`、`:1047-1060` |
| 既有 `sectionPlane` 在 C++ 内用 `BRepAlgoAPI_Section` 并检查 `IsDone()/HasErrors()`；`section-face.ts` 已导出 `chainLoopsDetailed`、`buildSectionFace`、`collectSectionEdges` 供环与带孔面域组装 | `packages/core/src/api/section-face.ts:76-95`、`:188`、`:299`、`:333`；`occt-wasm/facade/generated/kernel.cpp` `OcctKernel::sectionPlane` |
| `SectionSegment` 已有 `line`/`arc`/`other` 三段类型：`arc` 用 `startDeg/endDeg/ccw/startRad/endRad/sweepDeg/sweepRad` 并由 `makeArcSegment` 构造；`other.curve` 支持 `ellipse/hyperbola/parabola/bspline/bezier/offset/other` 及可选 `spline: SectionSpline2D` | `packages/core/src/api/sections/contract.ts:50-156` |
| `bandProfiles` 的 `ringGreenArea` 对 `other` 段只算弦线面积 `0.5*(x1*y2-x2*y1)`，`buildIslands` 硬编码 `areaExact:true`；`measureSectionArea` 用 `buildSectionFace`+`getSurfaceArea` 算真实面积但只用于告警/校验 | `packages/core/src/api/band-profiles/band-profiles.ts:367-372`、`:780-817`、`:890`、`:990-1006` |
| `bandProfiles` 的 axis y 基为 `u=+X, v=+Z`，`u×v=-Y` 与其声明法向 `+Y` 相反；`sections.ts` 有平面点远离几何导致截面静默为空的已知数值坑 | `packages/core/src/api/band-profiles/types.ts:8-10`；`packages/core/src/api/sections/sections.ts:154-157` |
| `occt-wasm` 的 `importStep` 在方法栈内创建局部 `STEPControl_Reader`，`TransferRoots` 后 `store(reader.OneShape())` 返回即销毁 reader | `occt-wasm/facade/generated/kernel.cpp:5575-5594`；模板在 `xtask/src/codegen/config.rs:5669-5683` |
| `XSControl_Reader`（`STEPControl_Reader` 基类）提供 `WS()` 与 `Model(): Handle(Interface_InterfaceModel)`，`STEPControl_Reader::StepModel()` 返回 `Handle(StepData_StepModel)`；`Interface_InterfaceModel` 提供 `NbEntities()`、`Number(ent)`、`Value(num)`（按序号取实体的方法是 `Value(num)`，不是 `Entity(num)`）；`XSControl_TransferReader` 提供单实体 `ShapeResult(ent): TopoDS_Shape`（**无 `ShapeResultList(ent)` 重载**，`ShapeResultList` 只有 `(const bool theRec)` 一个签名）；`EntityFromShapeResult(res, mode)` 在默认 `mode=0` 只线性扫根实体、`mode=1` 线性扫全部 mapped 实体（逐个 `TransferBRep::ShapeResult`），不适合在 C++ 里逐子形状反复线性扫描 | `OCCT/src/DataExchange/TKXSBase/XSControl/XSControl_Reader.hxx`；`OCCT/src/DataExchange/TKDESTEP/STEPControl/STEPControl_Reader.hxx`；`OCCT/src/DataExchange/TKXSBase/Interface/Interface_InterfaceModel.hxx`；`OCCT/src/DataExchange/TKXSBase/XSControl/XSControl_TransferReader.hxx:332`；`OCCT/src/DataExchange/TKXSBase/XSControl/XSControl_TransferReader.cxx:591-690` |
| `BRepAlgoAPI_Section::HasAncestorFaceOn1` 的真实签名是 `bool HasAncestorFaceOn1(const TopoDS_Shape& E, TopoDS_Shape& F) const`：`F` 是**输出引用**（不能传候选源面当判定参数），且实现只返回第一个命中的 FF 干涉面之一，不是多源面归属查询接口 | `OCCT/src/ModelingAlgorithms/TKBO/BRepAlgoAPI/BRepAlgoAPI_Section.hxx:179`；`OCCT/src/ModelingAlgorithms/TKBO/BRepAlgoAPI/BRepAlgoAPI_Section.cxx:224-322` |
| `occt-wasm` 代码生成产物边界：`facade/include/occt_kernel.h` 是**手写且 git 跟踪**的文件（无 AUTO-GENERATED 头注释，内含手写 `struct BBoxData`/`CurveData`/`SurfaceData`/`NurbsSurfaceData` 定义、`TopologyIndex` 声明、`OcctKernel` 公开与 private 成员声明）；`facade/src/kernel.cpp` 手写；`cargo xtask codegen` 生成 4 个文件，其中 **3 个强制提交跟踪**（`facade/generated/kernel.cpp`、`facade/generated/bindings.cpp`、`crate/src/kernel_generated.rs`），`facade/generated/wasi_exports.cpp` **不入库**（不跟踪）；`wasm.br` 必须取 CI 构建产物经 `scripts/reembed-wasmbr.sh` 重嵌，不能提交本地构建字节 | `occt-wasm/CLAUDE.md`「Codegen」「Two build targets」；`occt-wasm/facade/include/occt_kernel.h:1-6`；`occt-wasm` `git ls-files` 跟踪清单 |
| `WASMTIME_MAX_PARAMS = 16`，按**扁平化 wasm 标量槽位**计数（`VectorShapeIds`/`VectorDouble`/`VectorInt`/`String`/`Bytes` 各占 2 槽，标量/句柄 ID 各占 1 槽）；超过 16 槽的方法 `has_wasi_binding()` 为 false，**仍会进 Embind npm 包，但被静默排除在 WASI C-ABI 导出与 Rust crate 之外**。`config::validate` 对 `category` 只强制小写字母（现有类别含 `query`/`topology`/`curve`/`construction`/`io`/`modeling`） | `occt-wasm/xtask/src/codegen/types.rs:40-41,86-102,222-237`；`occt-wasm/xtask/src/codegen/config.rs:8235-8242` |
| occt-wasm 公共返回值惯例：结构化记录用 Embind 值结构体（`BBoxData`、`CurveData`、`SurfaceData`、`NurbsCurveData`、`NurbsSurfaceData` 等，在 `occt_kernel.h` 定义、`emitter.rs` 写 `class_<...>` `.property(...)` 绑定、`ts/src/types.ts` + `ts/src/raw-types.ts` 定义类型、`ts/src/index.ts` 中包装类用 `try { ... } finally { raw.delete() }` 把 `#drainVector` 读成 `number[]` 后释放）；小而固定的坐标元组返回 `VectorDouble`（`getCenterOfMass` 返回 `[x,y,z]` 3 个值，`uvBounds` 返回 `[u0,u1,v0,v1]` 4 个值）；多句柄枚举返回 `VectorShapeIds` 并配 `BatchScope` RAII（析构自动 erase 未 `take()` 的句柄）；库内无自定义魔数/TLV 多记录返回格式。既有 `uvBounds` 用 `BRepAdaptor_Surface` 的 `First/LastU(V)Parameter()`（不是 `BRepTools::UVBounds`），faijs `faceDetails.nativeUvBounds` 正是调用该接口 | `occt-wasm/xtask/src/codegen/config.rs:2504-2527,3154-3168,3499-3528,3576-3587,3934-3943,4136-4200`；`occt-wasm/xtask/src/codegen/emitter.rs:528-555,2224-2255`；`occt-wasm/facade/include/occt_kernel.h:344-346,468-533,1042-1063`；`occt-wasm/facade/src/kernel.cpp:3438-3466`；`occt-wasm/ts/src/index.ts:2551-2588`；`faijs/packages/core/src/api/measure-query/index.ts:983-988` |
| `WASI`/native 桥接类型支持：`FacadeParam` 支持 `ShapeId`/`Uint32`/`Int`/`Bool`/`Double`/`String`/`VectorShapeIds`/`VectorDouble`/`VectorInt` 等，14 个请求方法只用这些既有参数类型；native `parse-facade.mjs` 把任意 `*Data` 结尾的返回结构体分类为 `struct:<Name>`，`gen-transport.mjs` 生成 `readStruct(...)` 分支（`dispatch-runner.ts:101` 按 `STRUCT_SPECS` 构造带 `delete()` 的 Embind 形态对象），`raw-shim.generated.ts` 用 `vec(...)`/`bindStruct(...)` 包装返回值；native 侧为结构体维护两张手写字段表：`gen-cabi.mjs` 的 `STRUCT_FIELDS`（支持 `'bspline.degree'` 点路径嵌套字段，类型串如 `'int32_t'`/`'uint32_t'`）与 `packages/occt-native-host/src/struct-fields.ts` 的 `STRUCT_SPECS`（类型串如 `'int32'`/`'uint32'`），两张表类型字符串写法不同，新增结构体时需各自按本表格式填写（`5.33.0` 未新增结构体，原 `Curve2DData` 未采用；若未来新增其它返回结构体再按此登记）；`full-kernel.ts` 用含 `NativeVector` 与 `HEAPU32` 的 module 对象构造真正的 `occt-wasm` `OcctKernel`，因此只使用 `OcctKernel` 既有私有辅助（`#drainVector`、`#vecToHandles`、`#withF64`、`#withU32`、`wrap`、`handle`，注意 `#withF64`/`#withU32` 形参类型为可变的 `number[]`/`ShapeHandle[]`）与 `#raw` 调用的包装在 wasm 与 native 上完全一致 | `occt-wasm/xtask/src/codegen/types.rs:47-116,117-185`；`faijs-native/packages/occt-native/codegen/parse-facade.mjs:100-115`；`faijs-native/packages/occt-native/codegen/gen-cabi.mjs:64-126`；`faijs-native/packages/occt-native/codegen/gen-transport.mjs:65-85`；`faijs-native/packages/occt-native-host/src/dispatch-runner.ts:95-145,242-251`；`faijs-native/packages/occt-native-host/src/struct-fields.ts:1-70`；`faijs-native/packages/occt-native-host/src/full-kernel.ts:56-82`；`occt-wasm/ts/src/index.ts:3486-3535` |
| `releaseAll()` 的实现只有 `arena_.clear(); nextId_ = 1;`，**不会**清理 `xcafDocs_` 或任何自定义成员映射；`~OcctKernel()` 调用 `releaseAll()`（随后 C++ 成员对象的析构函数自动释放 map 等成员字段） | `occt-wasm/xtask/src/codegen/config.rs:7322-7334`；`occt-wasm/facade/src/kernel.cpp:3428-3430` |
| occt-wasm 既有可复用薄方法（签名与行为已核实，本方案 K-01/K-02/K-03 直接复用）：`sectionPlane(shapeId, ox,oy,oz, nx,ny,nz): ShapeId`（`BRepAlgoAPI_Section` `Approximation=false`，`IsDone/HasErrors` 检查后返回交线 compound，保留解析圆）；`getSubShapes(id, shapeType): VectorShapeIds`（`TopologyIndex` map 序，配 `BatchScope`）；`ancestorsIndexed(shape, subType, ancestorType): { offsets, values }`（要求 `ancestorType` 在 `TopAbs` 中严格高于 `subType`，可用于 `edge→face`、`face→shell`、`face→solid`、`shell→solid`，`values` 升序且每 holder 去重）；`located(id, matrix12): ShapeId`（`TopLoc_Location(trsf)` + `Moved`，只移位不改几何）；`outerWire(faceId): ShapeId`（`ShapeAnalysis::OuterWire`，无则抛错）；`shapeOrientation(id): string`（`'forward'/'reversed'/'internal'/'external'`）；`isSame(a,b): Bool`；`curveIsClosed(id): Bool`（wire 用 `BRep_Tool::IsClosed`，edge 用 `BRepAdaptor_Curve::IsClosed`）；`curveParameters(edgeId)`（TS 返回 `{ first, last }` 对象，C++ 底层 `BRepAdaptor_Curve` 返回二元向量）；`curvePointAtParam(edgeId, t): {x,y,z}`（TS `Vec3` 对象，C++ `BRepAdaptor_Curve::Value` 向量）；`curveData(edgeId): CurveData`（TS 已整理成带 `point/direction/center/axis/xDirection/radius/majorDirection/majorRadius/minorRadius/vertex/focal/bspline` 的判别联合类型，注意 `ellipse`/`hyperbola` 字段名是 `majorDirection` 而非 `xDirection`；`bspline.poles` 为扁平 `[x,y,z,...]` 数组，`weights` 始终存在）；`surfaceData(faceId): SurfaceData`（`kind==='bspline'` 时 `bspline: NurbsSurfaceData` 的 TS `poles` 为 `Vec3[][]` 二维数组（`poles[i][j]` 是 `{x,y,z}` 对象，由 C++ 扁平 `i*nbPolesV+j` 重排而成），`weights` 仅在有理面时存在（`number[][]`），`plane` 分支含 `normal` 与 `location`）；`uvBounds(faceId): [u0,u1,v0,v1]`；`getBoundingBox(shape, options?): { xmin, ymin, zmin, xmax, ymax, zmax }`（默认 `precise:true, useTriangulation:false`）；`projectPointOnFace`（C++ 返回 6 元向量 `[最近点x,最近点y,最近点z,u,v,distance]`，但 **TS 包装 `#vec3FromEmbind` 只保留前 3 个最近点坐标并丢弃 u/v/distance**，且投影目标是不带裁剪边界的 `Geom_Surface`）；`uvFromPoint(faceId, {x,y,z}): {u,v}`（底层 `ShapeAnalysis_Surface::ValueOfUV`）+ `pointOnSurface(faceId, u, v): {x,y,z}` + `classifyPointOnFace(faceId, u, v): 'in'|'on'|'out'`（底层 `BRepClass_FaceClassifier`，可用于 K-03 带裁剪面域的精确源面归属）；`projectPointOnEdge(edgeId, {x,y,z})` TS 返回 `{ point: Vec3, tangent: Vec3, parameter: number }`（最近距离需由 TS 计算 `hypot`） | `occt-wasm/xtask/src/codegen/config.rs:251-288,1546-1562,3148-3173,3275-3290,3375-3405,3719-3728,3732-3740,3745-3830,3878-3892,3934-3943,4004-4071,4136-4200,4230-4248,4282-4312`；`occt-wasm/facade/include/occt_kernel.h:468-486,500-520`；`occt-wasm/ts/src/index.ts:2122-2133,2253-2290,2300-2371,2520-2588,3624-3630,3704-3726`；`occt-wasm/ts/src/types.ts:35-43,870-920` |
| `BRep_Tool::CurveOnSurface(e, f, first, last, &isStored)` 最终语义（`occt-wasm 5.33.0`）：保持输入 edge/face orientation，不强制 FORWARD；seam edge 由 face 上 orientation 选一条 pcurve；反向边参数方向 `last -> first`；普通边 orientation 不改变结果；有存储 pcurve 时边无需属于 face 边界（`interpolateUVCurveOnSurface` 生成、尚未加入 face 的边可直接查）；无存储 pcurve 时仅在边属于该 face 边界（`TopExp_Explorer own(f, TopAbs_EDGE)` + `IsSame`）时接受 OCCT 平面投影，否则抛 `Standard_ConstructionError("edge has no stored native pcurve on face")`；`Geom_Curve::Reverse()` 保持 `[FirstParameter,LastParameter]` 不变并反向参数化 | OCCT `BRep/BRep_Tool.cxx:335-402`；`TKG3d/Geom/Geom_Curve.hxx:85-91`；`occt-wasm 5.33.0` `xtask/src/codegen/config.rs`、`C:\my\Faicad\faijs\node_modules\occt-wasm\dist\index.d.ts` |
| `BRepBndLib::AddOptimal(S,B,useTriangulation,useShapeTolerance)` 内部用 `B.Update` 合并 `aLocBox`（`useShapeTolerance=false` 且非三角化分支时 Tol=0）；`Bnd_Box::SetGap(0)` 清零附加间隙，`Get()` 含 gap；occt-wasm `getBoundingBox`（默认 `precise:true`）经 `addFaceBounds` 对 B-spline 面 `faceBox.Enlarge(Precision::Confusion())`（1e-7） | OCCT `BRepBndLib/BRepBndLib.cxx:251-340`；`Bnd/Bnd_Box.hxx:146-179`；`occt-wasm/facade/src/kernel.cpp:2940-3001`；`occt-wasm/ts/src/index.ts:2122-2132`；`occt-wasm/ts/src/types.ts:45-56` |
| `OcctKernel.getBoundingBox(shape, options?: BoundingBoxOptions \| boolean)` 已支持 `{ precise, useTriangulation }`（`precise:true` → `getBoundingBox`，`precise:false` → `getBoundingBoxLoose`）；`step-compare.ts` 内部 `kernel` 类型就是 `occt-wasm` 的 `OcctKernel` | `packages/core/src/step/step-compare.ts:27`、`:474`、`:1603`；`occt-wasm/ts/src/index.ts:2122-2132` |
| `step-compare.ts` 主判定在 `:2638`（`equivalent` 公式），`:2626-2637` 有 `bboxBypassedByBoolean`，`:2644-2649` 组装 `failedChecks`；`CompareOptions.strictTopology` 已存在（默认 false）；CLI 参数解析在 `node-host/cli.ts`（`--strict-topology` 在 `:1877`、帮助在 `:2005`）；文本报告在 `step-compare-report.ts:21-33` | `packages/core/src/step/step-compare.ts:37-82`、`:332-337`、`:2620-2696`；`packages/core/src/node-host/cli.ts`；`packages/core/src/step/step-compare-report.ts` |
| `wireOn`/`edgeOn`/`faceOn`（`wire-on.ts`）把输入曲线点 `(x,y)` 解释为宿主 `(u,v)`（忽略 `z`），现走 `sampleEdgeAsHostUV` + `dedupeAdjacent` + `raw.interpolatePoints` 3D 插值建边后接 `makeWire`/`fixWireOnFaceBrep`/`makeFaceOnSurface`/`addHolesInFace`/`orientOnHostCenter`；`measureBuiltEdgeOnPrecision` 在 `projectPointOnEdge` 抛错时 `continue` 跳过采样点；`edgeOn` 当前仅收 Shape 输入（非边抛 `E_EDGEON_INPUT_NOT_EDGE`）、`faceOn` 当前仅收 face（非 face 含 box 抛 `E_FACEON_INPUT_NOT_FACE`）；三处 `argKeys`/`schema` 写死 `['tol','samples','strictTolerance']`，`EdgeOnPrecision` 无 `unmeasuredCount`；`api/index.ts` 只导出 `EdgeOnOptions` | `packages/core/src/api/wire-on.ts:20-55`、`:124-199`、`:201-248`、`:252-266`、`:297-364`、`:385-467`；`packages/core/src/api/index.ts:71` |
| `occt-wasm` 已有 `edgeOnSurface(faceId, flatPoints, tolerance, closed)`（3D `GeomAPI_PointsToBSpline` 拟合 + `GeomProjLib::Curve2d` 投影 pcurve，非 UV 域插值建边，faijs 未调用）与 `liftCurve2dToPlane`（`MakeEdge(curve2d, surface)` 先例）；`BRepBuilderAPI_MakeEdge` 的 2D 曲线重载只收 `(Geom2d_Curve, Geom_Surface, ...)`（无 `(Geom2d_Curve, TopoDS_Face)` 重载）；`OcctKernel` 的 TS 包装经 `#withF64`（内部 `finally` 调 `vec.delete()`）传 `VectorDouble` | `occt-wasm/xtask/src/codegen/config.rs:2678-2739`、`:4506-4557`；`OCCT/src/ModelingAlgorithms/TKTopAlgo/BRepBuilderAPI/BRepBuilderAPI_MakeEdge.hxx:158-178`；`occt-wasm/ts/src/index.ts:597-600`、`:1385-1391`、`:3557-3564` |
| `Geom2dAPI_Interpolate` 周期模式要求 `params` 长度 `== 点数 + 1`，非周期要求 `params` 长度 `== 点数`；`CheckPoints` 要求相邻 UV 点距离 `>= tolerance`；周期切向构造要求不同点数 `>= 3`；`curveIsClosed` 对边调用 `BRepAdaptor_Curve::IsClosed()`（不同于 `Geom_Curve::IsClosed()`） | `OCCT/src/ModelingAlgorithms/TKGeomAlgo/Geom2dAPI/Geom2dAPI_Interpolate.cxx:33-44`、`:125-128`、`:329-332`；`occt-wasm/xtask/src/codegen/config.rs:4300-4312` |
| `defineOp` 在任何实现之前执行 `findNonFinite`（NaN/Infinity 统一抛 `E_ARGS_NOT_FINITE`）；`OcctKernel.iterShapes` 用 `TopoDS_Iterator` 只返回 compound 的直接子句柄；`gen-engine-namespaces` 遇到引擎 `.d.ts` 中无分类台账条目的方法直接报错；根 `package.json` 用 `overrides.occt-wasm` 锁 `occt-wasm` 版本 | `packages/core/src/define-op.ts:648-660`；`occt-wasm/facade/generated/kernel.cpp:3977-3987`；`packages/core/scripts/gen-engine-namespaces.ts:129-138`；`package.json:105`、`packages/core/package.json:436` |
| `faceOnSurface` 的 `pcurveMode:'project'` 实际走 `projectWireOnHost`：固定 64 等分采样 3D 点 → `uvFromPoint` → `pointOnSurface` 重投影回 3D 点列 → `raw.interpolatePoints` 3D 插值边 → `fixWireOnFace`；`normalizeFaceOnSurfaceOptions` 白名单写死 4 个键；`faceOnSurface` `defineOp` 用 `argKeys` 无 `schema`；`fitTol = Math.max(opts.tol, 1e-4)` | `packages/core/src/api/surface-face/index.ts:115-142`、`:156-174`、`:253-280`、`:420-429` |
| `segmentBSplineSurface` 是 `defineOp`，当前 `normalizeSurfaceData` 对 `periodicU/V` 抛 `E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC`，非周期走 JS Böhm `segmentSurfaceData` 后经 `nurbsSurfaceBrep` 建面 | `packages/core/src/api/nurbs-surface.ts:288-292`、`:355-400`、`:501-541` |
| `exportStep` 守卫：`entries.length===0` 抛 `E_EXPORT_STEP_EMPTY`；`solid+shell+face===0` 且无 mesh 条目时抛 `E_EXPORT_STEP_NO_SOLID`；`exportStep`/`exportStepInfo` 仅进脚本面字面量与库导出、有 `hostGate('exportStep',['node'])`；库面 `exportStepFromSolids` 展平 `levels` 为 `['solid','shell','face','edge']`（无 `'wire'`），`stepFastPath` 为显式 opt-in | `packages/core/src/api/export-step.ts:60-64`、`:165-228`、`:260-301`；`packages/core/src/brep/export/step.ts:293-328`、`:366-421`；`packages/core/src/brep/export/export-model.ts:446`、`:501-512` |
| `faijs-native` 通过 `setOcctWasmInitFn` 注入真正的 `occt-wasm` `OcctKernel` 实例（替换底层 transport）；原生库编译 vendored `third_party/occt-wasm-facade`（含 `include/src/generated/js` 与 `SOURCE-VERSION.txt`），codegen 从 facade 头文件/结构生成 C ABI、koffi、transport、raw shim | `faijs-native/packages/occt-native-host/src/full-kernel.ts`；`faijs-native/packages/occt-native/scripts/native-config.mjs:49`；`faijs-native/packages/occt-native/scripts/build-native-all.mjs`；`packages/occt-native/codegen/*.mjs` |

### 2.2 为什么采用「occt-wasm 薄原语透传 + faijs 单一 TS 组装」而不是扩展 BTPP v2

BTPP v1 是 `session.topology()` 扁平摘要的预编码快路径。若把 K-01/K-02/K-03/WP1 做成 BTPP v2 解码器，则 native 侧要在 BTPP 编码器里写一套拓扑/环/参数遍历，faijs core 又要为 Node(wasm) 写另一套遍历，两套代码在面顺序、缝边出现次数、B-spline 节点域、公差语义上极易漂移，且违背 `AGENTS.md` 的单一事实源原则。

现有 native 桥接机制决定了更短的路径：`faijs-native` 向 faijs 注入的本身就是 `occt-wasm` 的 `OcctKernel` 实例（仅底层 transport 走 koffi 到原生动态库），而原生动态库编译的就是 `third_party/occt-wasm-facade` 里的 `kernel.cpp`。因此只要把底层能力做成 occt-wasm facade 方法：

1. C++ 在 occt-wasm `xtask` 中登记 `MethodSpec` 并实现 `OcctKernel` 方法体，`cargo xtask codegen` 生成 `facade/generated/kernel.cpp`、Embind 绑定等。
2. TS 在 `occt-wasm/ts/src/index.ts` 的 `OcctKernel` 类上补充公开包装方法（参数/返回类型转换与 `wrap(...)` 错误包装），重新构建 `occt-wasm` dist。
3. `faijs-native` 同步 vendored facade（含 `generated/kernel.cpp`、`generated/bindings.cpp` 等），重新执行 `build-native-all.mjs`（内部驱动 `gen-cabi.mjs`/`gen-koffi-bindings.mjs`/`gen-transport.mjs`/`gen-raw-shim.mjs` 等 codegen 与原生库构建），重编 `occt-native-host` 与 `faijs-runtime.js` / runner。
4. faijs core 只在 `getOcctKernel()` 上调用这些新 `OcctKernel` 方法。Node(wasm) 走 Embind，native 走 koffi/transport 到同一 C++ 函数，返回的数据布局与数值来源完全相同。

BTPP v1 原封不动继续服务 `session.topology()` 快路径；新接口不依赖 BTPP 升级。

### 2.3 `occt-wasm` 薄封装边界与返回类型规范

`occt-wasm` 是独立的第三方 OCCT 绑定库，必须与 faijs 隔离：它只封装 OCCT 已有原语类/函数与少量显式句柄会话，公共 API 不携带 faijs 的数据模型、字段命名、业务开关或二进制序列化格式。本方案在 `occt-wasm` 新增的薄方法共 **14 个**（完整清单见 §11.1），遵循以下硬约束：

1. **只封装 OCCT 原语，业务逻辑在 faijs TS**：每个 `setup_code` 只做「类型检查/参数范围检查 → 调用 OCCT 原语（如 `BRepBndLib::AddOptimal`、`BRep_Tool::CurveOnSurface`、`BRep_Tool::IsClosed`、`BRep_Tool::Degenerated`、`BRep_Tool::Tolerance`、`BRepTools_WireExplorer`、`Geom2dAPI_Interpolate`、`BRepBuilderAPI_MakeEdge`、`BRepLib::BuildCurves3d`、`Geom_BSplineSurface::SetNotPeriodic`/`Segment`、`STEPControl_Reader`/`TransferReader`）→ 转成薄返回」。允许的组合复合方式与库内既有 `edgeOnSurface`（3D 拟合+投影+`MakeEdge`+`BuildCurves3d`）和 `liftCurve2dToPlane`（`Geom2dAPI_Interpolate`+`MakeEdge`）同级，不加入 faijs 的采样点数策略、UV 去重策略、极值方向集合或面域岛屿组装规则。唯一的非 OCCT 类调用是 `shapePositionIn` 调库内已有 `TopologyIndex::positionOf`（与既有 `subShapesIndexed`/`ancestorsIndexed` 同属 `TopologyIndex` 位置查询家族）。
2. **公开 TS 返回值只用库内既有形态或标准结构体**：
   - 既有结构体：`optimalBoundingBox` 返回既有 `BBoxData`（`emitter.rs:2155` 用 `value_object<BBoxData>` 绑定，TS `raw-types.ts` 与公开方法返回纯 JS `BoundingBox` 对象 `{xmin,ymin,zmin,xmax,ymax,zmax}`，**无需 `.delete()`**，与 `getBoundingBox` 一致）；`surfaceData` 等既有方法直接提供 `SurfaceData`/`CurveData`/`NurbsSurfaceData`。
   - `curveOnSurfaceData`（5.33.0 最终交付）：**不新增结构体**，返回既有 `CurveData` 的 2D `z=0` 编码——点/方向/轴 `z=0`（`axis.z=±1` 表达手性）、`bspline.poles` 按 `[u,v,0]` 三元组、`bezier`/`offset`/`other` 可转换时带 `bspline`；TS 复用 `curveData` 共享解码器 `#decodeCurveData`。原提案新增 `Curve2DData` 未采用，已从当前设计移除。
   - 标量与句柄：`ShapeId`（TS `ShapeHandle`）、`VectorShapeIds`（TS `ShapeHandle[]`）、`Bool`、`Int`、`Uint32`、`Double`、`Void`。
   - `VectorInt`：仅用于 `stepEntityIds(stepReaderId, shapeIds)` 的**与输入数组等长平行编号数组**（第 `i` 个元素对应 `shapeIds[i]` 的主 `#id`，未命中为 `-1`），TS 用 `#drainVector` 读成 `number[]`。
   - 复合返回值一律使用结构化对象、判别联合类型或与输入等长的平行数组，公共 TS 返回值不使用自定义二进制编码或魔法头字段。
3. **显式参数与独立小方法**：布尔选项用独立 `Bool` 形参（如 `useTriangulation`、`useShapeTolerance`、`periodic`）或直接拆成两个独立方法（如 `bsplineSurfaceNotPeriodic` 与 `bsplineSurfaceSegment`），不使用 `flags`/`periodicMask`/`kindsMask` 位掩码。每个方法职责单一、命名与库内既有 `getSubShapes`/`curveIsClosed`/`curveData`/`edgeOnSurface` 风格一致。
4. **WASI/Rust crate 参数宽度全部合规**：14 个方法全部使用既有 `FacadeParam`，扁平 `wasm_arity` 最大值为 `7`（`interpolateUVCurveOnSurface`：1+2+2+1+1），其余均 ≤ 5，全部远低于 `WASMTIME_MAX_PARAMS = 16`（§2.1）。因此 14 个方法全部进入 Embind npm 包、WASI C-ABI 导出与 Rust crate `kernel_generated.rs`，没有任何方法被 `has_wasi_binding()` 静默排除，也不使用 `MethodKind::Skip`。
5. **C++ 代码放置方式**：所有薄方法的 C++ 逻辑直接写为 `config.rs` 中 `MethodKind::CustomBody` 的内联 `setup_code`（作为 `OcctKernel` 成员函数体执行，可直接调用成员 `get`/`store`/`keptTopology`/`topologyFor` 与内部类 `BatchScope`），**不新建访问 `OcctKernel` 私有成员的外部自由函数、不需要 friend 声明，也不改动 `facade/src/kernel.cpp`**（`occt-wasm` 非生成 C++ 主文件保持原样）。`curveOnSurfaceData` 最终复用既有 `CurveData` 填充路径，无新增结构体；后续若接收剩余 9 个请求，再按各自章节的 `setup_code` 加入。

### 2.4 句柄、会话与临时对象生命周期

1. **不写入 arena 的只读方法**：`optimalBoundingBox`（栈上 `Bnd_Box`）、`shapeTolerance`、`shapePositionIn`（`keptTopology` 只缓存到已存在根句柄的 `ArenaEntry` 内，不新增 arena 条目）、`seamOnFace`、`isDegenerate`、`curveOnSurfaceData`（栈上 `Geom2dAdaptor_Curve` 与数值 vector）、`stepEntityIds`（查会话哈希表，输出 `std::vector<int>`）在 C++ 内**不调用 `store()`**。TS 侧对这些调用断言 `kernel.getShapeCount()` 调用前后不变。
2. **多句柄返回 `wireEdgesOnFace`**：返回 `VectorShapeIds`；5.33.0 最终实现先统计 wire 直接子边中 `FORWARD`/`REVERSED` 数量 `boundaryUses`，构造 `BatchScope result(*this, boundaryUses)`，用 `BRepTools_WireExplorer` 计数 `walked`；`walked != boundaryUses`（边不构成 face 上单链）抛 `Standard_DomainError("the edges of the wire do not form one chain on the face")`，异常时 `BatchScope` 回滚，绝不返回部分链；跳过 `INTERNAL`/`EXTERNAL`；`Current()` 方向只反映输入 wire 的 orientation（面方向只影响分支遍历，不乘进 `Current().Orientation()`）；seam 出现两次。TS 侧拿到句柄数组后映射为拓扑序号，再用 `try/finally` 对不再需要的临时句柄调 `raw.release`（或在外层以 `mark = raw.checkpoint()` 包住且确保根形状句柄在 `mark` 之前创建，由 `finally { raw.releaseSince(mark) }` 统一回收本次所有临时句柄）。
3. **单句柄构造方法与既有方法返回的临时句柄**：新构造方法 `interpolateUVCurveOnSurface`、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment` 均只返回单个 `ShapeId`，C++ 在最后一步 `return store(edgeOrFace);`（此前所有中间产物都在栈上，抛异常时不遗留未记录句柄）。既有 `sectionPlane`、`located`、`outerWire`、`getSubShapes` 同理。faijs TS 对仅用于读取数据/建面中间步骤的临时句柄（截面 compound、截面边、外层/子环临时句柄、`optimalBoundingBox` 前的 `located` 旋转形状、WP3 的 `SetNotPeriodic`/`Segment` 中间面），统一在 `const mark = raw.checkpoint()`（**必须在取得输入宿主句柄之后、创建临时句柄之前记录**，并单独跟踪输入根句柄确保其早于 `mark`）后配合 `try { ... } finally { raw.releaseSince(mark) }` 回收，使净句柄数恢复初值。
4. **STEP 读取会话显式句柄注册表（不绑定 arena 生命周期）**：`occt-wasm` 用与 XCAF 文档注册表（`xcafDocs_`/`xcafNewDocument`/`xcafClose`）同构的显式会话表 `stepReaders_`（`std::unordered_map<uint32_t, std::unique_ptr<StepReaderRecord>>`，`stepReaderId` 用 `uint32_t` 标量 ID）管理 `STEPControl_Reader`：
   - `openStepReader(data)` 创建并 `ReadStream`+`TransferRoots` 成功后插入 `stepReaders_`，返回正整数 `stepReaderId`（会话内同步建好 O(1) 的 `Shape`→`#id` 哈希索引 `primaryIdByShape`）；`closeStepReader(stepReaderId)` 显式销毁该会话（从 map erase，`unique_ptr` 释放 reader 与哈希表）；`~OcctKernel` 结束时 `stepReaders_` 作为类成员自动析构释放全部未关闭会话。
   - `releaseAll()` 只清 arena（库内现状即不清 `xcafDocs_`），**不影响 `stepReaders_`**；会话哈希表持有的是 OCCT 引用计数的 `TopoDS_Shape` 键与整数 `#id`，不持有 arena id，因此用户 `release` 某个中间面句柄不影响会话索引本身，而 `stepEntityIds` 查询时只接收当前仍有效的 `shapeIds` 句柄（输入句柄若已失效由 `get` 抛正常句柄错误）。
   - faijs TS 在 `packages/core/src/api/topology-graph/step-session-cache.ts` 维护有界 LRU（容量上限 16 个会话），每个条目只保存 `{ stepReaderId, lastUsed }`（LRU 按 `lastUsed` 排序逐出最旧条目并调用 `raw.closeStepReader(stepReaderId)`，不需要常驻 root 句柄——因为 `primaryIdByShape` 的键是 C++ 会话持有的 `TopoDS_Shape` 拷贝，`stepEntityIds` 直接接受调用方当前有效的子形状句柄，无需经根形状中转）。`stepReaderShape` 返回的 arena 句柄归调用方所有，也可由调用方直接用于导入/校验，用完后由调用方 `release`。
5. **pcurve 建边与 WP3 产物句柄归产物所有**：`interpolateUVCurveOnSurface` 在 faijs `edgeOn`/`wireOn`/`faceOn` 中新建的边句柄，一旦被组装进返回 `Shape`（`makeWire`/`makeFaceOnSurface`/`makeCompound`），所有权归产物，**绝不放进回收临时句柄的 `releaseSince` 范围**。自适应被淘汰的旧候选边、未采纳候选边、后验超差 `strictTolerance` 抛错前的结果边句柄，均用 `raw.release(handle)` 精确释放；`buildWireOnFace` 第 `k` 条边抛错时对前 `k-1` 条未入 wire 的边句柄逐个 `raw.release` 后再抛出。WP3 中 `bsplineSurfaceNotPeriodic`/`bsplineSurfaceSegment` 产出的中间面句柄只用于读取 `surfaceData(...).bspline`（纯 JS `NurbsSurfaceData` 拷贝），读取完毕立即 `raw.release` 并在 `finally` 兜底释放，随后再用既有 `nurbsSurfaceBrep` 从纯数据构建最终返回 `Shape`，不存在把返回句柄放进 `releaseSince` 的时序。

### 2.5 拓扑下标、wire 边使用次数与显示拾取拓扑的边界

1. **唯一 ordinal 口径**：`topologyGraph` 与 `stepEntityIds`/`subShapeExtents`/`subShapeVertices` 返回的 `solidIndex`、`shellIndex`、`faceIndex`、`edgeIndex`、`vertexIndex` 一律等于对应类别 `getSubShapes(brepOf(shape), kind)`（`'solid'/'shell'/'face'/'edge'/'vertex'`）返回数组中的 0 基下标，也等于 `EntityRef.ordinal`。
   - TS 侧通过既有 `raw.getSubShapes(rootHandle, kind)` 取得各类子形状句柄数组作为唯一集合与下标顺序（其底层就是 `TopologyIndex` 的 `NCollection_IndexedMap`，第 `i` 个返回句柄即 `ordinal = i`，与 `EntityRef.ordinal` 一致）；各 wire 内的 `BRepTools_WireExplorer` 有序边使用句柄（`wireEdgesOnFace` 返回）或 `outerWire` 临时句柄，经新薄原语 `shapePositionIn(rootHandle, subHandle)`（`keptTopology(rootId).positionOf(...)`，1 次 C++ `O(1)` 哈希查询）映射回该全局类别下标；禁止用裸 `TopExp_Explorer` 出现次数当下标（会重复计数缝边/共享边）。
   - `shells` 与 `wires` 的特殊口径：`shellIndex` 为全局 `TopAbs_SHELL` 在 `TopologyIndex` 中的 ordinal（与 `getSubShapes(shape,'shell')` 一致）；`wires` 是**面内边界环出现项**（同一 `TShape` wire 若被两张面共享，在 `wires[]` 中有各自的面内条目，通过 `wireIndex` 区分），因此 `wires[].wireIndex` 定义为 `wires[]` 数组下标（从 0 连续编号），`faces[].wireIndices` 引用该数组；`edgeUses` 的 `wireIndex` 同样引用 `wires[]` 下标。`edgeUses[].edgeIndex` 是全局去重边在 `edges[]`（即 `TopologyIndex` `TopAbs_EDGE` 序）中的下标。
2. **与显示拾取拓扑分层**：`brep/brep-topology.ts` 的 `SelectorRuntime`/`faceIds` 是面向显示 mesh 拾取的哈希/分组标识，与 tessellation 绑定。本方案的 `faceIndex`/`edgeIndex` 是精确 B-Rep 几何拓扑下标。`faces[].faceKey` 字符串为 `F${faceIndex}`、`edges[].edgeKey` 为 `E${edgeIndex}`，仅用于 B-Rep 图内部引用与旧消费方 `F<k>`/`E<k>` 键格式兼容，文档和 JSDoc 明确写出它不等于显示拾取 `F<hash>`，也不等于 STEP 文件实体顺序。
3. **face → wires → 有序 edgeUses**：
   - 面的外环用 OCCT `BRepTools::OuterWire(face)`（优先于“周长最大”启发式）确定，其余边界环为内环；若 `OuterWire` 对异常无环面返回空，则 `outerWireIndex = null` 并记 `diagnostics`。
   - 面的 wire 列表由遍历 face 的子 wire 获得；每条 wire 的边使用序列用 **`BRepTools_WireExplorer(wireOrientedInFace, face)`** 遍历 `Current()`。5.33.0 最终 `wireEdgesOnFace` 明确：`Current()` 的 `Orientation()` **只反映输入 wire 的 orientation**，不把面方向乘进去（面方向仅影响分支遍历）；不完整链抛 `Standard_DomainError("the edges of the wire do not form one chain on the face")` 并回滚 `BatchScope`，调用方应将抛错视为该 face/wire 建模不合法（可记诊断而非静默截断）。每条 use 记录 `orderInWire`（从 0 递增，同一条缝边在环中走两次则出现两条不同 `orderInWire` 的记录）、`edgeIndex`（映射回 `TopologyIndex` 边下标）、`orientation`（`1` 表示 `TopAbs_FORWARD`，`-1` 表示 `TopAbs_REVERSED`/`INTERNAL` 按非 FORWARD 归入 `-1` 并附原始枚举码字段 `orientationCode` 避免信息丢失）、`isSeam`（`BRep_Tool::IsClosed(edge, face)`）、`degenerated`（`BRep_Tool::Degenerated(edge)`）。
   - wire 的闭合标志 `closed` 取 `BRep_Tool::IsClosed(wire)` 或 `ShapeAnalysis_Wire` 闭合状态（实现固定用 `BRep_Tool::IsClosed` 并以测试锁定）。

### 2.6 平台与错误契约总原则

- K-01、K-02、K-03、WP1 原生 pcurve 均依赖 OCCT 专用 facade 方法：普通函数开头调用 `assertKernelFor('<apiName>', 'occt')`（与 `pcurves` 在 `measure-query/index.ts:1198` 的做法一致），并检查 `brepOf(shape)` 非空，否则抛既有错误码 `E_SHAPE_TYPE_NO_BREP`。这符合 `cad` 单一 BREP 链定位，且不改变 `defineOp` 只收 `brep` 槽的约定。
- 参数错误（非有限数、零方向向量、未知枚举值、非法区间）在 TS 边界同步抛出带 `.hint` 的 `FaijsError`（沿用 `faijsError(...)` 助手）；内核算法执行失败（BOP 失败、周期展开失败）抛出对应 `E_*` 错误码并附内核错误文本摘要，绝不返回伪造的空精确结果冒充成功。空几何或平面与几何不相交属于合法数学结果，返回空 `faces`/`edges`/`islands` 数组而不报错。

## 3. K-01：topologyGraph 与 STEP 实体号映射

### 3.1 文件落点与公开 TypeScript 契约

- 新建 `packages/core/src/api/topology-graph/index.ts`（公开函数与契约、拓扑图 TS 组装）；STEP 映射封装辅助函数放同目录 `step-entity-ids.ts`，STEP 读取会话的有界 LRU 归属缓存放同目录 `step-session-cache.ts`。曲线/曲面类型字符串直接复用 occt-wasm 既有 `curveType`/`curveData.kind`/`surfaceType`/`surfaceData.kind` 返回值，不需要 faijs 端数值枚举码表。
- 从 `packages/core/src/index.ts`（库面）导出 `topologyGraph`、`stepEntityIds` 及类型（与 `faceDetails`、`pcurves` 同级）；在 `api/api-namespace.ts` 的返回字面量中显式列出 `topologyGraph`、`stepEntityIds`（不用 spread），加入 `QUERY_TRACE_NAMES` 集合（`api-namespace.ts:387-396`），使脚本面 `cad.topologyGraph(...)`、`cad.stepEntityIds(...)` 可用并进入 query trace。

```ts
export type Vec3Tuple = [number, number, number]

export interface TopologyGraphOptions {
  /** 输出 faces[].nativeUvBounds（raw.uvBounds，与 api.uvBounds / faceDetails.nativeUvBounds 同源）。默认 true。 */
  withUvBounds?: boolean
  /** 输出 adjacency（边→相邻面 ordinal 列表）。默认 true。 */
  withAdjacency?: boolean
  /** 原生 BRep_Tool::CurveOnSurface p-curve（非重建）。默认 false；见 §5。 */
  withPcurves?: boolean
  /** 提供方向单位向量（不必预归一化，非零有限向量）时计算每个 face/edge 沿该方向的高度区间。默认不计算。 */
  extents?: { dir: Vec3Tuple; tolerance?: number }
  /** 输出 edges[].curve（与 edgeDetails/curveData 同源）与 faces[].surface（与 faceDetails/surfaceData 同源）。默认 false，按需开启以控制体积与跨桥耗时。 */
  withCurveParams?: boolean
  withSurfaceParams?: boolean
  /** 输出去重 vertices 数组。默认 true。 */
  withVertices?: boolean
  /** 填充 stepId（来源 STEPControl_Reader 显式会话哈希索引；不可得为 null）。默认 false。 */
  withStepIds?: boolean
  /** 可选：显式传入用于查 stepId 的 STEP 文本（不填时从 faijs 的导入归属 LRU 缓存查找 shape 对应的会话）。 */
  stepText?: string
}

export type ExtentAccuracy = 'optimal-numeric'

export interface DirectionalRange {
  min: number
  max: number
  /** 数值极值求解的容差预算（mm），非数学零误差承诺。 */
  tolerance: number
  accuracy: ExtentAccuracy
}

export interface TopologyGraphFace {
  faceIndex: number
  faceKey: string                  // `F${faceIndex}`，B-Rep 图内键名
  shellIndices: number[]           // 所属 shell 的全局 shellIndex；游离于 shell 之外（直接属于 compound）时为空
  solidIndices: number[]           // 所属 solid 的全局 solidIndex；游离 face 为空
  outerWireIndex: number | null    // 指向全局 wires[] 下标
  wireIndices: number[]            // 指向全局 wires[] 下标，顺序与 wire 遍历一致（外环排在首个或单独由 outerWireIndex 指定，固定为遍历序）
  surfaceType: string
  /** 原始 TopoDS_Orientation：'forward' | 'reversed' | 'internal' | 'external'。 */
  orientation: string
  /** TopoDS 面方向翻转符号：FORWARD 为 +1，REVERSED 为 -1（与 BRepAdaptor_Surface 的曲面参数法向相乘得到有向法向，见 §3.3）。 */
  orientationSign: 1 | -1
  nativeUvBounds?: { uMin: number; uMax: number; vMin: number; vMax: number }
  bsplineUvDomain?: { uMin: number; uMax: number; vMin: number; vMax: number }
  stepId?: number | null
  surface?: SurfaceData            // occt-wasm SurfaceData 类型（与 faceDetails 的 surface 数据源同源）
  extents?: DirectionalRange
}

export interface TopologyGraphShell {
  shellIndex: number               // 全局 TopologyIndex 的 TopAbs_SHELL ordinal
  kind: 'closed' | 'open'
  solidIndices: number[]
  faceIndices: number[]            // 该 shell 直接包含的面 faceIndex（去重，TopologyIndex 面序）
  stepId?: number | null
}

export interface TopologyGraphSolid {
  solidIndex: number
  shellIndices: number[]
  stepId?: number | null
}

export interface TopologyGraphWire {
  wireIndex: number                // wires[] 数组下标
  faceIndex: number
  isOuter: boolean
  closed: boolean
  edgeUseIndices: number[]         // 指向 edgeUses[] 的连续或显式下标列表
}

export interface TopologyGraphEdgeUse {
  edgeUseIndex: number             // edgeUses[] 数组下标
  wireIndex: number
  orderInWire: number              // wire 内 0 基次序（含缝边第二次出现）
  edgeIndex: number                // 全局 edges[] / TopologyIndex 边 ordinal
  orientation: 1 | -1              // 在所在 face 参数域中沿边界行走的方向：1=正向，-1=反向
  orientationCode: number          // OCCT TopAbs_Orientation 原始整数值（0=FORWARD,1=REVERSED,2=INTERNAL,3=EXTERNAL）
  isSeam: boolean
  degenerated: boolean
}

export interface TopologyGraphEdge {
  edgeIndex: number
  edgeKey: string                  // `E${edgeIndex}`
  curveKind: string                // 曲线类型字符串（如 'line'|'circle'|'ellipse'|'bspline'），与 curveData.kind 命名一致
  first: number                    // BRep_Tool::Range / BRepAdaptor_Curve FirstParameter
  last: number
  closed: boolean                  // BRep_Tool::IsClosed(edge)
  degenerated: boolean
  p1: Vec3Tuple
  p2: Vec3Tuple
  stepId?: number | null
  curve?: CurveData                // occt-wasm CurveData（与 edgeDetails 的 curve 同源）
  extents?: DirectionalRange
}

export interface TopologyGraphVertex {
  vertexIndex: number              // TopologyIndex 顶点 ordinal（getSubShapes 'vertex' 下标）
  point: Vec3Tuple
  tolerance: number
  stepId?: number | null
}

export interface TopologyGraph {
  schemaVersion: 1
  units: 'mm'
  source: 'occt-kernel'
  stepIdSource: 'step-import-map' | 'no-step-map' | 'partial-step-map'
  solids: TopologyGraphSolid[]
  shells: TopologyGraphShell[]
  faces: TopologyGraphFace[]
  wires: TopologyGraphWire[]
  edgeUses: TopologyGraphEdgeUse[]
  edges: TopologyGraphEdge[]
  adjacency?: Array<{ edgeIndex: number; faceIndices: number[] }>
  vertices?: TopologyGraphVertex[]
  /** withPcurves=true 时输出：按全局 faceIndex 组织的原生 p-curve；edgeIndex 为 face 内下标，globalEdgeIndex 为 edges[] 下标。 */
  facePcurves?: Array<{ faceIndex: number; items: Array<EdgePcurve & { globalEdgeIndex: number }> }>
  diagnostics: {
    unmappedFaceCount: number
    unmappedEdgeCount: number
    unmappedVertexCount: number
    codes: string[]                // 稳定机器可读诊断码，如 'STEPID_SOURCE_UNAVAILABLE'、'STEPID_PARTIAL_MAP'
    notes: string[]                // 人类可读补充说明
  }
}

export type StepIdSubShapeKind = 'face' | 'edge' | 'vertex' | 'solid' | 'shell'

export function topologyGraph(shape: Shape, options?: TopologyGraphOptions): TopologyGraph
export function stepEntityIds(
  shape: Shape,
  kind: StepIdSubShapeKind,
  options?: { stepText?: string },
): Array<number | null>
```

- `stepEntityIds(shape, kind, options?)` 返回数组长度等于 `getSubShapes(brepOf(shape), kind).length`，第 `i` 项是第 `i` 个子形状的 STEP 实体号（`ADVANCED_FACE`/`EDGE_CURVE`/`VERTEX_POINT`/`MANIFOLD_SOLID_BREP`/`CLOSED_SHELL|OPEN_SHELL` 对应的主 `#id`），未命中为 `null`；若同一 `Shape` 在会话索引中关联多个 `#id`，索引只保留最小 `#id`（确定性）。可选第三参 `options?: { stepText?: string }` 显式给出 STEP 文本来源；它是返回纯数据的普通函数，不进 `defineOp`。
- 与消费方旧 `BRepGraph` 的字段映射关系写入 JSDoc：`solidKey` 由调用方用 `` `S${solidIndex}` `` 或 `stepId` 派生，`faceKey`/`edgeKey` 本接口已给；`pairingWarnings` 在内核通道恒为空数组、`pairingMode` 为 `'kernel'` 由 `faijs-step` 适配层填充，faijs 不返回文本配对概念字段。

### 3.2 面集合口径（覆盖开壳、混合 compound、无实体回退）

面的全集直接取根形状的 `raw.getSubShapes(rootHandle, 'face')`（即 `TopologyIndex` 的 `TopAbs_FACE` 有序 map）。这一口径在数学和拓扑上天然覆盖三种情况，无需任何文本分支：

1. 正常实体模型：每个 `MANIFOLD_SOLID_BREP` 的壳面都在其中。
2. 混合 `compound`（含 `CLOSED_SHELL` 实体 + 直接挂在 `OPEN_SHELL` 下的面）：`OPEN_SHELL` 下的面同样是根形状的 `TopAbs_FACE` 子形状，自动进入 `faces[]`；其所在 shell 的 `kind='open'`、`solidIndices=[]`（不被误判为属于某个实体），这些面的 `shellIndices` 指向该 open shell、`solidIndices` 为空数组。
3. 纯壳/纯面/多壳无实体 compound：所有面同样都在 `TopAbs_FACE` 集合内（等价于文本路径的“无实体回退全部 `ADVANCED_FACE`”），`solidIndices` 全为空、`solids` 为空数组，不报错。

注意 `faces[].solidIndices` 与 `shellIndices` 的计算：全部在 faijs TS 通过既有 `raw.ancestorsIndexed(rootHandle, 'face', 'shell')` 与 `raw.ancestorsIndexed(rootHandle, 'face', 'solid')` 得到（返回 `{ offsets, values }`，第 `i` 个面的归属序号为 `values[offsets[i] .. offsets[i+1])` 的升序切片）。`ancestorsIndexed` 底层用 `TopExp_Explorer` 按 holder 遍历去重（`kernel.cpp` 中 `TopologyIndex::ancestors`），只记录真实祖先，直接挂在 compound 下而不在任何 shell 中的游离 face 查不到对应 shell，`shellIndices` 为空数组，符合真实引用关系。同理 `shellIndices` 的 `kind` 与 `solidIndices` 用 `ancestorsIndexed(rootHandle, 'shell', 'solid')` 与 `raw.shapeOrientation`/`getSubShapes` 组合在 TS 计算。

### 3.3 曲面方向、`nativeUvBounds`、`bsplineUvDomain` 与解析参数同源

- `nativeUvBounds`：TS 直接调用既有 `raw.uvBounds(faceHandle)`（返回 `[u0, u1, v0, v1]`，底层 `BRepAdaptor_Surface` 参数边界），组装 `{uMin, uMax, vMin, vMax}`——与 `faceDetails` 调 `api.uvBounds(f)` 的来源完全一致，保证同名同义。若调用方需要纯 pcurve 边界的 `BRepTools::UVBounds`，本轮不新增该方法（现有 `faceDetails` 也使用 `BRepAdaptor_Surface` 边界）。
- `bsplineUvDomain`：TS 先取 `sd = raw.surfaceData(faceHandle)`，`sd.kind === 'bspline' && sd.bspline` 时复用 `faceDetails` 共用的 `bsplineDomainOf(sd.bspline)`（把 `measure-query/index.ts` 中该私有计算抽成同文件导出内部函数供 `topology-graph` 调用，不改变 `faceDetails` 既有行为）。非 B-spline 面省略该可选字段。
- `orientationSign`：按 TopoDS 折叠规则定义——面在宿主壳中的有效几何法向 = `face.Orientation()` 翻转作用于 `BRepAdaptor_Surface(face)` 参数法向（`D1` 的 `Su × Sv`）。定义 `orientationSign` 为 `face.Orientation() == TopAbs_REVERSED ? -1 : 1`（`INTERNAL/EXTERNAL` 在诊断中单独标记，常规面只出现 `+1/-1`），并注明它与 `BRep_Tool::Surface(face)` 自身 `gp_Ax3` 的 direct 性组合后构成外法向：`BRepAdaptor_Surface` 已经包含了底层曲面 `Position` 的方向修正（其 `Normal(u,v)` 即包含曲面手性），因此 `orientationSign` 只表示 TopoDS 方向翻转，调用方计算有向法向用 `normal = faceNormalAt(u,v) * orientationSign`。这样语义清晰、无双重翻转，测试用双孔板/圆柱外侧面/反向面锁定。
- `curve` 与 `surface` 参数（`withCurveParams`/`withSurfaceParams` 开启时）：不在 `topologyGraph` 里手写第二套 poles/knots 序列化。TS 侧用 `brepOf(shape)` 经 `getOcctKernel().getSubShapes` 拿到对应句柄后调用现有 `raw.curveData(h)` / `raw.surfaceData(h)`（或 `faceDetails`/`edgeDetails` 共用的参数构建函数），再用 `kernel.release` 释放临时取得的子句柄。`CurveData`/`SurfaceData` 结构由 occt-wasm 单一类型定义保证一致。为避免大模型逐条跨 wasm 调用过慢，非 B-spline 解析面/边的参数数组较短，`withCurveParams`/`withSurfaceParams` 默认 `false` 按需开启；开启时只对需要的 face/edge 调用，并复用调用内 `Map` 缓存重复句柄结果。

### 3.4 `topologyGraph` 的薄原语支撑与 faijs TS 组装流程

`topologyGraph` 的数据组装完全在 faijs TS 完成。`occt-wasm` 侧只为拓扑图补齐 4 个现有 API 没有的 1:1 拓扑原子查询（`curveOnSurfaceData` 与 `optimalBoundingBox`/`shapeTolerance` 分别见 §5、§4，它们同时服务 WP1 与 K-02，不在拓扑图里另做一套重复采集）：

| 新薄方法（`MethodKind::CustomBody`） | 参数（`FacadeParam`） | `return_type` / TS 返回 | `category` | 封装的 OCCT 调用（1:1） |
|---|---|---|---|---|
| `wireEdgesOnFace`（5.33.0 已交付） | `wireId: ShapeId, faceId: ShapeId` | `VectorShapeIds` → `ShapeHandle[]` | `topology` | 校验两个句柄类型分别为 `TopAbs_WIRE`/`TopAbs_FACE`；先统计 wire 直接子边中 `FORWARD`/`REVERSED` 数量 `boundaryUses`，`BatchScope result(*this, boundaryUses);`；用 `BRepTools_WireExplorer explorer(TopoDS::Wire(get(wireId)), TopoDS::Face(get(faceId)))` 遍历并 `result.add(explorer.Current())`、计数 `walked`；`walked != boundaryUses` 抛 `Standard_DomainError("the edges of the wire do not form one chain on the face")`（异常时 `BatchScope` 回滚，不返回部分链）；跳过 `INTERNAL`/`EXTERNAL`；`Current()` 方向只反映输入 wire 的 orientation；保留环内顺序与缝边两次出现 |
| `shapePositionIn`（尚未交付） | `rootId: ShapeId, subId: ShapeId` | `Int` → `number` | `topology` | `keptTopology(rootId).positionOf(get(subId))`（`positionOf` 按 `sub` 自身 `ShapeType()` 选择对应 map，不存在返回 `-1`） |
| `seamOnFace`（尚未交付） | `edgeId: ShapeId, faceId: ShapeId` | `Bool` → `boolean` | `topology` | `BRep_Tool::IsClosed(TopoDS::Edge(get(edgeId)), TopoDS::Face(get(faceId)))` |
| `isDegenerate`（5.33.0 已交付，原提案名 `degeneratedShape`） | `id: ShapeId` | `Bool` → `boolean` | `query` | 仅接受 `TopAbs_EDGE`，其他类型抛 `Standard_DomainError("expected edge")`；读取 `BRep_Tool::Degenerated(TopoDS::Edge(get(id)))`（OCCT 仅提供 `const TopoDS_Edge&` 重载，不能直接传 `TopoDS_Shape`） |

这四个方法体均为短代码，直接内联在 `config.rs`，不做外部自由函数，不需要私有 helper（5.33.0 已交付 `wireEdgesOnFace` 与 `isDegenerate`；`shapePositionIn`/`seamOnFace` 待后续上游接收）。TS 在 `ts/src/index.ts` 的包装同样各 3～6 行：`wireEdgesOnFace` 用 `this.#vecToHandles(this.#raw.wireEdgesOnFace(wireId, faceId))` 配合 `wrap`（`#vecToHandles` 内部 `finally { vec.delete(); }`），其余直接 `wrap('<name>', () => this.#raw.<name>(...))`（`Bool`/`Int` 返回值无需额外转换；`isDegenerate` 与 `wireEdgesOnFace` 已有 5.33.0 dist 可调）。

faijs `packages/core/src/api/topology-graph/index.ts` 的组装步骤（全程 `raw = getOcctKernel()`，`root = brepOf(shape)`，进入时先取 `const mark = raw.checkpoint()`，所有 `getSubShapes`/`wireEdgesOnFace`/`outerWire`/`located` 产生的临时句柄均晚于 `mark`，在 `finally { raw.releaseSince(mark) }` 中统一回收；输入 `root` 早于 `mark` 不受影响）：

1. **基础集合与序号**：一次性调用 `raw.getSubShapes(root, kind)` 取得 `solids`（`'solid'`）、`shells`（`'shell'`）、`faceHandles`（`'face'`）、`edgeHandles`（`'edge'`），以及 `withVertices` 时的 `vertexHandles`（`'vertex'`）。数组下标 `i` 即全局 `solidIndex`/`shellIndex`/`faceIndex`/`edgeIndex`/`vertexIndex`，与 `EntityRef.ordinal` 严格一致。
2. **`edges[]`**（按 `edgeIndex` 遍历 `edgeHandles`）：
   - `const cd = raw.curveData(eh)` 一次拿到 `cd.kind`、`cd.first`、`cd.last`（`curveData` 的判别联合类型）与可选 `curve` 数据（`withCurveParams !== true` 时不把 `curve` 字段写进返回对象）。`curveKind = cd.kind`、`first = cd.first`、`last = cd.last`。
   - `closed = raw.curveIsClosed(eh)`、`degenerated = raw.isDegenerate(eh)`。
   - `p1`、`p2`：`raw.curvePointAtParam(eh, first)` 与 `raw.curvePointAtParam(eh, last)` 返回的 `Vec3` 转成 `[x, y, z]`。
   - `edgeDegenerated[edgeIndex] = degenerated` 缓存在 TS 数组里，后面 `edgeUses` 直接读该布尔值，不重复跨桥。
3. **归属邻接索引（纯 TS 从既有 `ancestorsIndexed` 构造）**：
   - `edgeToFace = raw.ancestorsIndexed(root, 'edge', 'face')`、`faceToShell = raw.ancestorsIndexed(root, 'face', 'shell')`、`faceToSolid = raw.ancestorsIndexed(root, 'face', 'solid')`、`shellToSolid = raw.ancestorsIndexed(root, 'shell', 'solid')`（4 次跨桥调用覆盖全部祖先关系）。第 `i` 项的下标列表用工具函数 `sliceAt(arr, i)` 取 `Array.from(arr.values.subarray(arr.offsets[i], arr.offsets[i + 1]))`（原生已升序且去重）。
   - `faces[i].shellIndices` 取 `faceToShell` 切片，`faces[i].solidIndices` 取 `faceToSolid` 切片；`shells[j].faceIndices` 由 `faceToShell` 反转写入各 `shellIndex` 桶（遍历 face 下标从 0 到 `F-1` 依次 push，天然升序）；`solids[k].shellIndices` 取 `shellToSolid` 反转桶，同时 `shells[j].solidIndices` 取 `shellToSolid` 切片（只有直接属于某 solid 的 shell 才有值）。`shells[j].kind` 在第 4 步 `edgeUses` 组装完成后用纯 TS 计算：对属于该 shell 的每个面（由 `faceToShell` 反转得到该 shell 的 `faceIndices`），收集这些面的全部 `edgeUses` 中非退化边（`degenerated === false`）的 `edgeIndex` 出现次数（缝边在同一 wire 内出现两次因此自然计入 2 次）；当该 shell 面数 `> 0` 且其每条非退化边在壳内总出现次数恰好为 `2` 时 `kind = 'closed'`，否则 `kind = 'open'`（不与其它 shell 的共享边混算：只统计属于本 shell 的面所产生的 `edgeUses`）。注意不能对 shell 调 `curveIsClosed`（`curveIsClosed` 仅对 wire 走 `BRep_Tool::IsClosed`，非 wire 会按 `TopAbs_EDGE` 转换抛错），也不要用 `ancestorsIndexed` 的去重值替代出现次数（它会把缝边去重成 1）。用圆柱闭壳（侧面缝边出现 2 次判 `closed`）、单侧开口圆柱壳（母线边只出现 1 次判 `open`）与混合 compound 测试钉死。
4. **`wires[]` 与 `edgeUses[]`**（按 `faceIndex` 遍历 `faceHandles` 的每个面 `fh`）：
   - `faceWireHandles = raw.getSubShapes(fh, 'wire')`；若 `faceWireHandles.length > 0`，调 `raw.outerWire(fh)` 尝试取外环句柄 `ow`（`try/catch` 捕获 `ShapeAnalysis::OuterWire` 为空的抛错），对每条 `wh` 用 `raw.isSame(wh, ow)` 判 `isOuter`（比完在循环末 `raw.release` 掉 `ow` 句柄，不依赖外层 `mark` 也可以）。`outerWireIndex` 为该面 `isOuter` 对应条目的全局 `wires[]` 下标（无 wire 或 `outerWire` 抛错时为 `null` 并在 `diagnostics.notes` 记一条说明）。
   - 每条 face wire 推入全局 `wires[]`：`wireIndex = wires.length`（面内边界环出现项下标，§2.5），`faceIndex` 填外层遍历的 `faceIndex`，`isOuter` 为上面 `isSame` 结果，`closed = raw.curveIsClosed(wh)`，`edgeUseIndices` 由连续区间填充（同一 wire 的 `edgeUses` 连续 push，因此记录 `start` 和 `count` 即可生成 `[start, start+count)` 的下标数组）。
   - `useHandles = raw.wireEdgesOnFace(wh, fh)`：对每个 `orderInWire`（0 起）取 `uh = useHandles[orderInWire]`，`edgeUseIndex = edgeUses.length`（连续 push 前的当前长度）、`wireIndex` 填本条 wire 的 `wireIndex`，`edgeIndex = raw.shapePositionIn(root, uh)`（若返回 `-1` 属于内核异常拓扑，抛 `E_TOPOLOGY_GRAPH_INTERNAL` 而不静默错位），`oStr = raw.shapeOrientation(uh)` 映射到 `orientationCode`（`'forward'→0, 'reversed'→1, 'internal'→2, 'external'→3`）与 `orientation = oStr === 'reversed' ? -1 : 1`（`reversed` 为 `-1`，`forward`/`internal`/`external` 均为 `1`），`isSeam = raw.seamOnFace(uh, fh)`，`degenerated = edgeDegenerated[edgeIndex]`。同一缝边在环里出现两次时自然生成两个不同 `orderInWire` 的 `TopologyGraphEdgeUse`。
5. **`faces[]` 其余字段**：`orientation = raw.shapeOrientation(fh)`、`orientationSign = orientation === 'reversed' ? -1 : 1`；`surfaceType` 用 `raw.surfaceType(fh)`（`withSurfaceParams` 时顺便读 `sd = raw.surfaceData(fh)` 填 `surface` 并用 `sd.kind`）；`withUvBounds !== false` 时 `const b = raw.uvBounds(fh)` 填 `nativeUvBounds: { uMin: b[0], uMax: b[1], vMin: b[2], vMax: b[3] }`；`bsplineUvDomain` 与 `faceDetails` 同源（§3.3）；`wireIndices` 为该面各 wire 的全局 `wireIndex` 列表（外环保留在遍历序原位，调用方可通过 `outerWireIndex` 识别，JSDoc 已写明）。
6. **`adjacency`**（`withAdjacency !== false`）：`edgeToFace` 的每条升序切片 `faceIndices` 直接生成 `{ edgeIndex: i, faceIndices }`，与 `edgeUses` 的边→面成员关系对称一致。
7. **`vertices`**（`withVertices !== false`）：对 `vertexHandles` 第 `i` 项，`p = raw.vertexPosition(vh)` 得 `[p[0],p[1],p[2]]`，`tolerance = raw.shapeTolerance(vh)`，`vertexIndex = i`；`stepId` 由第 9 步填充。
8. **`extents`**（`options.extents` 存在时）：调用 faijs 内部共享函数 `computeExtentsOnHandles(raw, faceHandles, edgeHandles, dir, tolerance)`（与 K-02 `subShapeExtents` 共用同一个 TS 实现，见 §4.4），分别写入 `faces[i].extents` 与 `edges[i].extents`（其内部对每个 `located` 临时句柄自行在 `try/finally` 中 `raw.release`）。不在 C++ 再写一套 `extents` 打包代码。
9. **`stepId` 与 `facePcurves`**：
   - `withStepIds === true` 时按 §3.5 的 `collectStepIdsByGroup(raw, faceHandles/edgeHandles/vertexHandles/solidHandles/shellHandles)` 分组调用 `raw.stepEntityIds(sessionId, handles)`，把主 `#id` 写回各元素 `stepId`（未命中为 `null`）。按 `solid/shell/face/edge/vertex` 汇总非 null 比例计算 `stepIdSource`（全命中 `'step-import-map'`，部分命中 `'partial-step-map'` 并加诊断码 `'STEPID_PARTIAL_MAP'`，全未命中或拿不到会话 `'no-step-map'` 并加 `'STEPID_SOURCE_UNAVAILABLE'`）。
   - `withPcurves === true` 时调用与 WP1 `pcurves(shape, { source: 'native' })` **同一个 TS 函数** `collectNativePCurves(raw, faceHandles)`（§5.3），再对每项的 face 内边句柄用 `raw.shapePositionIn(root, edgeHandle)` 填上 `globalEdgeIndex`（或由 `collectNativePCurves` 内部直接返回 `faceLocalEdgeHandles` 供调用方映射后释放）组装 `facePcurves`。C++ 侧只有一份 `curveOnSurfaceData`，`topologyGraph` 与 `pcurves` 不各自维护 pcurve 序列化代码。
10. **顶层固定字段与诊断汇总**：`schemaVersion: 1`、`units: 'mm'`、`source: 'occt-kernel'`；`adjacency` 仅在 `withAdjacency !== false` 时写入（为 `undefined` 时省略该键），`vertices` 仅在 `withVertices !== false` 时写入，`facePcurves` 仅在 `withPcurves === true` 时写入。`diagnostics.codes` 汇集各步骤诊断码并去重，`diagnostics.notes` 为字符串数组；`unmappedFaceCount`/`unmappedEdgeCount`/`unmappedVertexCount` 在 `withStepIds === true` 时分别统计 `faces`/`edges`/`vertices` 中 `stepId === null` 的元素个数，未开启 `withStepIds` 时均为 `0`。

### 3.5 STEP 会话薄封装与 faijs `stepId` 归属缓存

`occt-wasm` 不修改既有 `importStep` 的行为，也不往 `OcctKernel` 里挂无显式所有者的全局/导入副作用缓存。改为增加 4 个独立的 `STEPControl_Reader` 会话薄方法（显式句柄生命周期，模式对齐既有 XCAF `xcafNewDocument`/`xcafClose`）：

| 新薄方法 | 参数（`FacadeParam`） | `return_type` / TS 返回 | `category` | 语义（纯 `STEPControl_Reader`/`TransferReader` 封装） |
|---|---|---|---|---|
| `openStepReader` | `data: String` | `Uint32` → `number`（`stepReaderId`） | `io` | 构造 `std::unique_ptr<STEPControl_Reader>`，`ReadStream("import.step", iss)`（`IFSelect_RetDone` 检查）与 `TransferRoots()`（同既有 `importStep` 的调用序列），建立本会话 `primaryIdByShape` 哈希表后存入 `stepReaders_[id]`，返回新会话 id `id`（`uint32_t` 自增计数 `nextStepReaderId_`，跳开 0 且不重用已存活 id） |
| `stepReaderShape` | `stepReaderId: Uint32` | `ShapeId` → `ShapeHandle` | `io` | 校验 `stepReaders_` 中存在该会话，返回 `store(session.reader->OneShape())`（该句柄来自本会话 reader，归调用方所有） |
| `stepEntityIds` | `stepReaderId: Uint32, shapeIds: VectorShapeIds` | `VectorInt` → `number[]` | `io` | 对每个 `shapeIds[k]` 在会话 `primaryIdByShape` 中用 `get(shapeIds[k])` 做 `IsBound` 查找，命中填最小 `#id`，未命中填 `-1`；返回长度**严格等于** `shapeIds.size()` 的 `std::vector<int>` |
| `closeStepReader` | `stepReaderId: Uint32` | `Void` → `void` | `io` | `stepReaders_.erase(stepReaderId)`（不存在该 id 时抛 `std::runtime_error("closeStepReader: invalid step reader ID")`，与 `xcafClose` 对未知 id 的处理一致） |

- `StepReaderRecord` 与 `stepReaders_` 声明位置（手写于 `facade/include/occt_kernel.h` 的 `OcctKernel` private 区，`#include <STEPControl_Reader.hxx>`、`#include <NCollection_DataMap.hxx>`、`#include <TopTools_ShapeMapHasher.hxx>`）：

```cpp
struct StepReaderRecord {
    std::unique_ptr<STEPControl_Reader> reader;
    NCollection_DataMap<TopoDS_Shape, int, TopTools_ShapeMapHasher> primaryIdByShape;
};
std::unordered_map<uint32_t, std::unique_ptr<StepReaderRecord>> stepReaders_;
uint32_t nextStepReaderId_ = 1;
```

- `openStepReader` 的哈希索引构建规则（全部用已核实的 OCCT API）：
  - `Handle(StepData_StepModel) stepModel = rec->reader->StepModel();`（`STEPControl_Reader.hxx:84` 直接提供 `StepModel()`，返回类型即 `Handle(StepData_StepModel)`，为空则抛 `std::runtime_error("openStepReader: missing StepData_StepModel")`）与 `Handle(XSControl_TransferReader) tr = rec->reader->WS()->TransferReader();`，对 `i = 1..stepModel->NbEntities()` 取 `const Handle(Standard_Transient)& ent = stepModel->Value(i);`（`Value(num)` 按 1..`NbEntities()` 序号取实体）。
  - 实体类别筛选：`ent` 非空且满足以下 `IsKind` 之一——`STANDARD_TYPE(StepShape_AdvancedFace)`、`STANDARD_TYPE(StepShape_EdgeCurve)`、`STANDARD_TYPE(StepShape_VertexPoint)`、`STANDARD_TYPE(StepShape_ManifoldSolidBrep)`、`STANDARD_TYPE(StepShape_BrepWithVoids)`、`STANDARD_TYPE(StepShape_ClosedShell)`、`STANDARD_TYPE(StepShape_OpenShell)`（对应 `STEP` 的 face/edge/vertex/solid/shell 拓扑实体类型；只按实体自身的 STEP 类型收录，`PLANE`/`CYLINDRICAL_SURFACE` 等几何实体不会混进 face 桶）。相应头文件 `StepShape_*.hxx` 与 `"StepData_StepModel.hxx"`、`"Interface_InterfaceModel.hxx"`、`"XSControl_WorkSession.hxx"`、`"XSControl_TransferReader.hxx"`、`"Standard_Type.hxx"` 全部加入该 `MethodSpec.includes`。
  - 取 STEP 实体真实 `#id`：直接用上面取得的 `stepModel` 调 `const int sid = stepModel->IdentLabel(ent);` 读取 `#id`，`sid <= 0` 跳过。**GOTCHA**：不能用 `model->Number(ent)` 当 `#id`——已核实 `Interface_InterfaceModel::Number` 实现（`Interface_InterfaceModel.cxx:181-188`）返回的是 `theentities.FindIndex(ent)`（内部实体列表 1 起始连续序号），STEP 文件存在非连续编号（删除过实体）或非 `#id` 升序排列时与 `#id` 不一致；而 `StepData_StepModel::IdentLabel` 读取的 `theidnums` 由 `StepData_StepReaderTool.cxx:262` 在读取时通过 `SetIdentLabel(BoundEntity(i), RecordIdent(i))` 写入，正是 STEP 语法 `#<ident>` 的原始编号（`step.yacc` 的 `#id` 规则调用 `RecordIdent`）。
  - 对通过筛选的实体取 `TopoDS_Shape s = tr->ShapeResult(ent);`（已核实 `XSControl_TransferReader.hxx:192` 签名为 `TopoDS_Shape ShapeResult(const occ::handle<Standard_Transient>&) const`，内部取 `FinalResult(ent)->MainResult()` 的 `BinderShape`；返回空 `s.IsNull()` 则跳过），写入 `primaryIdByShape`：未绑定则 `Bind(s, sid)`；已绑定且 `sid < 已有值` 则更新为较小者。`TopTools_ShapeMapHasher` 相等判定是 `IsSame`（同 `TShape`+`Location`、忽略 `Orientation`），因此 `ADVANCED_FACE` `same_sense` 或面方向翻转不影响命中；每个 `ADVANCED_FACE`/`EDGE_CURVE`/`VERTEX_POINT` 实体自身的 `ShapeResult(ent)` 各自入表，因此面的子边/顶点也能独立按自己的实体类型命中。
  - 返回 arena id 的 `store` 只在 `stepReaderShape` 中被调用；`openStepReader` 建表在栈上局部 `rec` 完成后再放进 `stepReaders_`（`emplace` 前 `rec` 由 `unique_ptr` 持有），中途抛 `Standard_Failure` 或读取失败时局部 `unique_ptr` 自动析构，不留半初始化会话。
- `stepEntityIds` 的 `setup_code`（成员函数体内直接访问 `stepReaders_` 与 `get`）：
  - 查 `stepReaders_.find(stepReaderId)`，未找到抛带前缀 `std::runtime_error`；
  - `out.reserve(shapeIds.size());` 遍历 `shapeIds`：`const TopoDS_Shape& s = get(sid);`（若调用方传了已释放句柄，`get` 自身会抛正常句柄错误），查 `primaryIdByShape` 命中 `push_back(值)`，未命中 `push_back(-1)`，返回 `out`。返回类型 `ReturnType::VectorInt`（`std::vector<int>`）。
- TS 包装（写在 `occt-wasm/ts/src/index.ts`，紧邻 `importStep` 所在的 io 分组）：

```ts
    openStepReader(data: string): number {
        return wrap("openStepReader", () => this.#raw.openStepReader(data));
    }

    stepReaderShape(stepReaderId: number): ShapeHandle {
        return wrap("stepReaderShape", () => handle(this.#raw.stepReaderShape(stepReaderId)));
    }

    stepEntityIds(stepReaderId: number, shapeIds: ShapeHandle[]): number[] {
        return wrap("stepEntityIds", () =>
            this.#withU32(shapeIds, (vec) =>
                this.#drainVector(this.#raw.stepEntityIds(stepReaderId, vec), Int32Array),
            ),
        );
    }

    closeStepReader(stepReaderId: number): void {
        return wrap("closeStepReader", () => this.#raw.closeStepReader(stepReaderId));
    }
```

  `raw-types.ts` 对应声明为 `openStepReader(data: string): number`、`stepReaderShape(stepReaderId: number): number`、`stepEntityIds(stepReaderId: number, shapeIds: EmbindVectorU32): EmbindVectorI32`、`closeStepReader(stepReaderId: number): void`（与 `raw-types.ts:83-85` 中 `subShapesIndexed`/`ancestorsIndexed` 的 `EmbindVectorI32` 标注一致；公开包装参数用 `ShapeHandle[]` 以匹配 `#withU32(ids: ShapeHandle[] | number[], ...)` 的形参类型，`getSubShapes` 的返回值可直接传入）。`#withU32` 与 `#drainVector` 都是 `OcctKernel` 现有私有方法（`#drainVector` 返回 `number[]` 并在 `finally` 中 `vec.delete()`），native 注入实例下同样走 `NativeVector`/`raw-shim` 向量包装。

faijs 侧的会话归属与缓存（`packages/core/src/api/topology-graph/step-session-cache.ts`）：

- **导入来源登记（纯 TS，不触发额外读取）**：在 `brep/brep-ops.ts` 的 `loadBrep` STEP 分支调用 `kernel.importStep`（非 BREP 文件头）之后，以及 `api/import-step.ts` 非装配 STEP 导入路径拿到根/子实体句柄之后，调 `registerStepProvenance(handles, stepText)` 把 `{ stepText, rootGroupId }` 记入 WeakRef/有界 Map 归属表（上限 64 个根导入批次，超出按 LRU 丢弃旧 provenance 条目）。该表只存字符串引用与句柄号，不持有 C++ 资源；释放句柄后即使句柄号复用，也仅在下一笔查询恰好命中同一 `IsSame` shape 时返回该来源 `#id`，对业务无错误影响。
- **按需建立会话（有界 LRU）**：`collectStepIdsByGroup` 先把待查子形状句柄按所属 provenance 批次分组；对每个批次从 LRU（每 `OcctKernel` 一个，容量 16）取已开的 `{ stepReaderId }`，未命中则调用 `sid = raw.openStepReader(stepText)` 新建会话并放进 LRU。若调用方显式传了 `options.stepText`（或 `topologyGraph` 的 `options.stepText`）但 shape 不在 provenance 表中，则**在本次调用内临时 `openStepReader(stepText)`**，在 `finally` 中执行 `raw.closeStepReader(tmpId)`（临时会话不进 LRU，用完立即关）。对 LRU 常驻会话，仅对单次调用内自行调用 `stepReaderShape` 创建的临时 root 句柄做即时 `raw.release`（会话 `primaryIdByShape` 索引的 key 是 C++ `NCollection_DataMap` 中持有的 `TopoDS_Shape` 拷贝（含 `TShape` 引用计数），不依赖 arena 中 root 句柄存活）。
- **跨批次分组查询**：若查询形状由两次不同 STEP 导入的子形状拼成 compound，TS 按各自批次会话把句柄分成若干组，分别调用 `raw.stepEntityIds(sessionId, groupHandles)`（每组一次跨桥），按原下标写回各自的 `stepId` 数组；因为每次查询只进对应会话的 `primaryIdByShape` 哈希表，不同文件的 `#id` 不会串号。显式 `stepText` 临时会话查不到非该文件来源的子形状时返回 `-1`，TS 转为 `null` 并按实际命中情况给出 `'STEPID_PARTIAL_MAP'`/`'STEPID_SOURCE_UNAVAILABLE'` 诊断（不需要也不使用跨来源合并错误码）。

### 3.6 `stepId` 对导入路径的覆盖范围与诊断

- 完整支持（返回真实 `#id`）：`kernel.importStep` 通道导入的形状——涵盖 faijs `cad.import_step` 的**非装配路径**（`api/import-step.ts` → `loadBrep` → `kernel.importStep`，再经 `finishLoadedBrep` 拆包，见 `brep/brep-ops.ts`）以及直接调用 `kernel.importStep` 的用户。默认 STEP 修形（`FixShape`）照常执行，因为拓扑和映射来自同一个 `reader`，二者自洽；若 `FixShape` 产生了与任何原始 `ShapeResult` 都不 `IsSame` 的全新缝补面/边，对应项如实返回 `stepId: null` 并计入 `diagnostics.unmapped*Count`（这也是必须真实测试的指标：有修形变化的样本允许少量 null，无修形变化的干净 STEP 应全量命中）。
- 返回 `null` 并给诊断（不抛错）：经 XCAF 装配导入（`importStepAssemblyModel` / `STEPCAFControl_Reader`）、BREP 文件导入（`loadBrep` 的 BREP 分支）、建模算子新建的 Shape。`topologyGraph` 此时 `stepIdSource = 'no-step-map'`（部分命中时 `'partial-step-map'`，全命中 `'step-import-map'`），`diagnostics.codes` 包含 `'STEPID_SOURCE_UNAVAILABLE'`，`diagnostics.notes` 附人类可读说明；测试断言 `codes` 与 `stepIdSource` 一致。

### 3.7 K-01 验收要点

- `faces.length === getSubShapes(shape,'face').length`，且第 `i` 个 face 的 `faceIndex === i`，并通过句柄 `isSame` 验证 `faces[i]` 对应 `getSubShapes(shape,'face')[i]`。
- 圆柱（含轴向/径向缝边）：圆柱侧面只有 1 或 2 条边在 `edges[]` 去重，但其 `wires` 的 `edgeUses` 在包含缝边的环上保留两次出现（一条 `FORWARD` 一条 `REVERSED`，或按缝边真实方向），`orderInWire` 连续无跳号，与 `BRepTools_WireExplorer` 一致。
- 双孔板：`outerWireIndex` 唯一且 `isOuter=true`，两个内孔环 `isOuter=false`，`edgeUses` 的方向合成与 STEP 文本 `.T./.F.` oracle 在文本对应关系上整体一致（允许循环起点不同：按循环移位归一后比较）。
- 混合 compound（一个 solid + 一个独立 open shell 面）与纯 open shell：所有面都在 `faces[]` 中，开壳面 `solidIndices=[]`、所在 shell `kind='open'`，`orphanFace` 概念不再误报。
- 干净解析件 `stepId` 对拍：`faijs-step` 文本扫描得到的每个 `ADVANCED_FACE` `#id` 集合与 `topologyGraph` 的 face `stepId` 集合完全一致（不强制顺序相同，`stepId` 是跨顺序的稳定身份）；边对应 `EDGE_CURVE` `#id` 一致。

## 4. K-02：方向极值 `subShapeExtents` 与去重顶点 `subShapeVertices`

### 4.1 命名与 TypeScript 契约

由于 `cad.vertices` 已被链式选择器函数占用（`api-namespace.ts:360`），K-02 公开名称定为 `subShapeExtents` 与 `subShapeVertices`，二者与 `cad` 现有名称零冲突（已 grep 全 `packages/core/src` 确认无同名）。

放在 `packages/core/src/api/subshape-extents.ts`（普通函数），从 `index.ts` 导出并挂载到 `api-namespace.ts` 字面量与 `QUERY_TRACE_NAMES`。

```ts
export interface SubShapeExtentsOptions {
  /** 投影方向（任意非零有限三维向量，内部归一化）。必填。 */
  dir: [number, number, number]
  /** 需要返回的子形状类别；默认 ['edge','face']。 */
  kinds?: Array<'vertex' | 'edge' | 'face' | 'solid'>
  /** 期望数值容差预算（mm，>0 有限数），默认 1e-7。 */
  tolerance?: number
}

export interface SubShapeExtentEntry {
  kind: 'vertex' | 'edge' | 'face' | 'solid'
  ordinal: number                 // 该 kind 在 getSubShapes(shape, kind) / TopologyIndex 中的 0 基下标
  min: number                     // 沿归一化 dir 的高度下界 h_min = min P·dir
  max: number                     // 沿归一化 dir 的高度上界 h_max = max P·dir（>= min）
}

export interface SubShapeExtentsResult {
  dir: [number, number, number]   // 归一化后的单位方向
  tolerance: number
  accuracy: 'optimal-numeric'
  entries: SubShapeExtentEntry[]
  /** 所有 entries 的 min/max 包络；entries 为空时为 null。 */
  whole: { min: number; max: number } | null
}

export interface SubShapeVertexInfo {
  vertexIndex: number             // TopologyIndex TopAbs_VERTEX ordinal
  point: [number, number, number] // BRep_Tool::Pnt（世界 mm 坐标）
  tolerance: number               // BRep_Tool::Tolerance(vertex)
}

export function subShapeExtents(shape: Shape, options: SubShapeExtentsOptions): SubShapeExtentsResult
export function subShapeVertices(shape: Shape): SubShapeVertexInfo[]
```

`subShapeVertices` 在 faijs TS 中由 `raw.getSubShapes(brepOf(shape), 'vertex')` 取全部去重顶点句柄（底层为 `TopologyIndex` 的 `TopAbs_VERTEX` 集合，孤立顶点不在边端点内也会包含，不能只靠边端点汇总），逐个调用既有 `raw.vertexPosition(vh)`（`{x, y, z}`，底层 `BRep_Tool::Pnt` 已含 location）与新增薄标量原语 `raw.shapeTolerance(vh)`（`BRep_Tool::Tolerance(vertex)`）组装 `{ vertexIndex, point: [x,y,z], tolerance }`，下标天然与 `getSubShapes` / `EntityRef` 的 vertex ordinal 对齐，不新增批量顶点打包方法。

### 4.2 数学方法：旋转到方向坐标系后取最优包围区间（不投影未旋转 AABB）

需求给的目标高度函数是 `h(P) = d̂ · P`（`d̂ = dir / |dir|`）。

- **错误做法 A（本方案不采用）**：先用 `BndLib_AddSurface`/`BndLib_Add3dCurve` 求未旋转子形状的坐标轴对齐 Bnd_Box（AABB），再对 AABB 投影到 `d̂` 上取极值。未旋转 AABB 在斜方向 `d̂` 上的投影区间等于 AABB 八个角点的 `d̂·P` 极值，这是包围盒的支撑宽度，远大于斜切圆柱/斜盘等模型的真实高度极值。
- **采用做法 B（刚体旋转坐标系）**：构造正交旋转 `gp_Trsf trsf` 把单位方向 `d̂` 映射到全局 `+Z`（实现用 `gp_Quaternion` 从 `gp_Dir(dx,dy,dz)` 到 `gp_Dir(0,0,1)` 的旋转构造函数 `SetFromAxisAndAngle` 或 `gp_Quaternion(gp_Vec, gp_Vec)` 直接由两向量求最短弧旋转，避免手工 cross 在 `d̂ ≈ -Z` 时退化）。对子形状 `sub` 只做位姿移动 `TopoDS_Shape rotated = sub.Moved(trsf)`：`Moved(gp_Trsf)` 仅复合 `TopLoc_Location`，不复制底层曲线/曲面几何，开销极小且保持参数化不变。
- 在旋转坐标系中，`rotated` 沿 `+Z` 的坐标就是原模型沿 `d̂` 的投影坐标 `h(P)`。对每个目标子形状分别求 `rotated` 的紧包围盒 `Bnd_Box box`：
  - **顶点**：直接 `gp_Pnt p = BRep_Tool::Pnt(TopoDS::Vertex(sub)).Transformed(trsf)`，取 `p.Z()` 作为 `min` 和 `max`（精确到浮点舍入），不用包围盒。
  - **边 / 面 / solid**：调用 `BRepBndLib::AddOptimal(rotated, box, /*useTriangulation=*/false, /*useShapeTolerance=*/false)`，随后 `box.SetGap(0)`，再 `box.Get(x0,y0,z0,x1,y1,z1)`，取 `min = min(z0,z1)`、`max = max(z0,z1)`。
    - 为什么用 `BRepBndLib::AddOptimal` 而不是单独调 `BndLib_Add3dCurve::Add` 或 `BndLib_AddSurface::Add`：
      1. `BRepBndLib::AddOptimal` 对**面**不仅算曲面 UV 盒，还处理裁剪边界与面内极值（源码 `BRepBndLib.cxx:284-335`：`CanUseEdges` 分支 + 非自然 UV 域时 `FindExactUVBounds` + `AdjustFaceBox` 结合边界边 `BndLib_Add3dCurve::AddOptimal` 修正），避免对孔洞/修剪面把 UV 角点虚值当极值、或漏掉边界曲线真实极值；
      2. 对**边**走 `BndLib_Add3dCurve::AddOptimal`（含内部驻点与端点，而非控制点凸包松界）；
      3. `useTriangulation=false` 保证同一模型在渲染 tessellate 前后返回完全相同的极值（`occt-wasm` 的 `queryBatch` 注释已记录过 bbox 因三角化而漂移的教训）；`useShapeTolerance=false` 避免把导入修形公差叠加进极值区间。
    - 退化边（`BRep_Tool::Degenerated`）：用其端点顶点 `BRep_Tool::Pnt` 变换后高度给出退化区间（`min=max`），并在测试中锁定。

### 4.3 容差与精度契约（不写无条件 `exact:true`）

`BRepBndLib` 官方头文件注释与 `BndLib_AddSurface::AddOptimal` 实现均表明数值极值依赖内部迭代收敛精度，`Precision::Confusion()`（1e-7）是 OCCT 的基础容差尺度，个别非解析曲面达不到数学意义上的零误差。因此契约规定：

- 字段 `accuracy: 'optimal-numeric'`。底层 C++ 直接调用 `BRepBndLib::AddOptimal`（内部固定 `useTriangulation=false, useShapeTolerance=false`），`AddOptimal` 在 `useShapeTolerance=false` 时内部 `Tol` 参数为 0、不接受外部传入的收敛容差；因此返回的 `tolerance` 字段明确定义为「调用方声明的标称容差预算（mm，默认 `1e-7`）」，随结果透传并在验收判据中作为误差参考尺度，不宣称该参数直接控制 OCCT 内部迭代步长。实际数值精度由下方两档验收判据锁定。
- 验收精度判据分档：
  - 解析曲线/解析面可手算样本（平面、球、圆柱、圆/椭圆、直线、锥、环）：沿任意斜方向 `d̂` 与闭式解析解的绝对误差 `<= 1e-7 mm`（对无裁剪线性/平面与顶点 `<= 1e-12 mm`）。
  - 自由 B-spline 面/边样本：返回区间必须**包含**真实极值（保守性，可用 2000 点密采样极值校验 `returned.min <= sampledMin + 1e-7` 且 `returned.max >= sampledMax - 1e-7`），且上界-下界宽度超出密采样宽度的余量 `< 1e-4 * max(1, bboxDiag)`。
- 临界层应用对极值的数学要求正是「不漏层」的超集/紧界：旋转后的 `AddOptimal` 数值极值满足紧性（远小于控制点凸包保守界），faijs-step 侧再用 `levelMergeTol` 合并相邻极值层，不会漏掉真实突变层。

### 4.4 `occt-wasm` 薄标量/包围盒原语与 faijs TS 旋转区间组装

K-02 只需要 2 个独立的 OCCT 原语薄方法（K-01 的 `vertices[].tolerance` 与 K-03 的截面边 `tolerance` 也直接复用其中的 `shapeTolerance`），C++ 不接触 `dir`、不构造旋转矩阵、不做四类子形状遍历或极值区间聚合：

| 新薄方法 | 参数（`FacadeParam`） | `return_type` / TS 返回 | `category` | 扁平参数槽位数 | 封装的 OCCT 调用（1:1） |
|---|---|---|---|---|---|
| `optimalBoundingBox`（尚未交付） | `id: ShapeId, useTriangulation: Bool, useShapeTolerance: Bool` | `BBoxData` → `BoundingBox`（`{xmin,ymin,zmin,xmax,ymax,zmax}`，`value_object` 无需 `.delete()`） | `query` | 3 | `const auto& s = get(id); Bnd_Box box; BRepBndLib::AddOptimal(s, box, useTriangulation, useShapeTolerance); box.SetGap(0.0); if (box.IsVoid()) throw std::runtime_error("optimalBoundingBox: shape has no geometry"); BBoxData result{}; box.Get(result.xmin, result.ymin, result.zmin, result.xmax, result.ymax, result.zmax); return result;`（内联 `setup_code`；`includes` 为 `BRepBndLib.hxx`、`Bnd_Box.hxx`） |
| `shapeTolerance`（5.33.0 已交付） | `id: ShapeId` | `Double` → `number` | `query` | 1 | 按 `get(id).ShapeType()` 分支：`TopAbs_VERTEX` 调 `BRep_Tool::Tolerance(TopoDS::Vertex(s))`、`TopAbs_EDGE` 调 `BRep_Tool::Tolerance(TopoDS::Edge(s))`、`TopAbs_FACE` 调 `BRep_Tool::Tolerance(TopoDS::Face(s))`，读取自身公差（非子树最大值），返回值不小于 `1e-7`；其余类型抛 `Standard_DomainError("expected vertex, edge or face")`（已核实 OCCT `BRep_Tool::Tolerance` 只有这三种引用重载，无通用 `TopoDS_Shape` 重载） |

不直接复用既有 `getBoundingBox` 的原因：既有 `getBoundingBox` 的 C++ 体调用内部辅助 `addPreciseBounds`（对 B-spline/Bezier 面做控制网极值修正并附加 `Precision::Confusion()` 外扩），且不暴露 `useShapeTolerance` 开关；而 `optimalBoundingBox` 是干净的 `BRepBndLib::AddOptimal` 1:1 透传（显式 `useTriangulation`/`useShapeTolerance` 布尔参数、`SetGap(0.0)`、`Get` 读值），与 §4.2 数学契约逐项对应。两个 TS 包装均各 1～3 行：`optimalBoundingBox` 直接 `wrap("optimalBoundingBox", () => this.#raw.optimalBoundingBox(id, useTriangulation, useShapeTolerance))`（返回 `BoundingBox`），`shapeTolerance` 直接 `wrap("shapeTolerance", () => this.#raw.shapeTolerance(id))`；`raw-types.ts` 对应声明为 `optimalBoundingBox(id: number, useTriangulation: boolean, useShapeTolerance: boolean): BoundingBox` 与 `shapeTolerance(id: number): number`。

faijs 侧共享 TS 实现（放在 `packages/core/src/api/subshape-extents.ts` 并导出内部函数供 `topology-graph` 的 `extents` 复用）：

- **方向归一化与旋转 3×4 矩阵（纯 TS，不跨桥）**：校验 `dir` 为长度 3 的有限数组且模长 `>= 1e-12`（否则抛 `E_SUBSHAPE_EXTENTS_BAD_DIR`）。求单位向量 `d̂` 到目标轴 `t = (0,0,1)` 的最短弧旋转（Rodrigues / 四元数公式，数值稳定处理 `d̂ ≈ t` 与 `d̂ ≈ -t`：当 `d̂·t < -1 + 1e-12` 时选与 `d̂` 最垂直的坐标轴叉积作旋转轴、旋转角 `π`）：单位旋转四元数 `q = (qw, qx, qy, qz)` 转 3×3 旋转矩阵 `R`（标准四元数转矩阵公式，保证 `R · d̂ ≈ (0,0,1)`）。既有 `raw.located(subHandle, matrix)` 接受 **12 个 double 的 3×4 行主序仿射矩阵**（`[R00,R01,R02,tx, R10,R11,R12,ty, R20,R21,R22,tz]`，`index.ts:1528` 注释明确 3x4 row-major），平移 `t = (0,0,0)`，因此 `matrix = [R00,R01,R02,0, R10,R11,R12,0, R20,R21,R22,0]`。`located` 用 `TopLoc_Location(trsf)` + `Moved` 只移位不复制几何，旋转后的 `z` 坐标满足 `P'_z = (R·P)_z = d̂·P`（旋转矩阵精确正交，`R^T · e_z = d̂`），即子形状沿 `dir` 的高度。
- **`computeExtentsOnHandles(raw, subHandles, dir, tolerance, kind)` 共享函数**（供 `subShapeExtents` 与 `topologyGraph` 的 `faces[].extents`/`edges[].extents` 调用）：
  - 在 TS 预先算好一次 `matrix`（整个调用复用同一个 12 元数组）。
  - 对每个子句柄 `h`：顶点类不调包围盒，直接读 `p = raw.vertexPosition(h)` 得旋转前坐标，用 `d̂` 点积或矩阵第三行计算高度 `z' = R20*p[0] + R21*p[1] + R22*p[2]`（`vertexPosition` 返回 `{x,y,z}` 对象时取 `p.x/p.y/p.z`），令 `min = max = z'`；非顶点句柄调 `const rotH = raw.located(h, matrix)` 后 `try { const b = raw.optimalBoundingBox(rotH, false, false); lo = b.zmin; hi = b.zmax; } finally { raw.release(rotH); }`（`optimalBoundingBox` 参数传 `useTriangulation=false, useShapeTolerance=false`，保证 tessellate 前后数值不变）。
  - 对每个非退化 `edge` 若是退化边（`raw.isDegenerate(h)` 为 true，`AddOptimal` 对零长度边给出等价点区间，`min` 与 `max` 自然相等；若 `box.IsVoid` 抛错且 `isDegenerate(h)` 为 true，则用边中参数点 `raw.curvePointAtParam(h, (first+last)/2)` 旋转后的高度作为 `min=max` 兜底），正常边直接取 `b.zmin`/`b.zmax`（不做 TS 人为加宽）。
  - `subShapeExtents(shape, options)`：校验 `options.dir` 后 `assertKernelFor`/`brepOf` 取 `rootHandle`；`kinds = options.kinds ?? ['edge', 'face']`（校验每个元素属于 `'vertex'|'edge'|'face'|'solid'`，非法值抛 `E_SUBSHAPE_EXTENTS_BAD_KIND`），对每种 kind 取 `subHandles = raw.getSubShapes(rootHandle, kind)`（这些返回句柄在调用前后受 `try/finally` 管理——`subShapeExtents` 顶层记录 `mark = raw.checkpoint()` 在 `getSubShapes` 之前，所有输出组装为纯 JS 数值对象后在 `finally { raw.releaseSince(mark) }` 回收全部子句柄与 `located` 句柄），调用 `computeExtentsOnHandles` 得 `ordinal = 数组下标` 的 `{ kind, ordinal, min, max }` 列表；全部 kind 结果合并后 `whole = entries.length === 0 ? null : { min: Math.min(...entries.map(e => e.min)), max: Math.max(...entries.map(e => e.max)) }`（样本大时改用循环归约避免 `Math.min(...大数组)` 栈溢出）。返回 `tolerance: options.tolerance ?? 1e-7`（校验正有限数）、`accuracy: 'optimal-numeric'`。

错误处理：`dir` 长度 `< 1e-12`、长度非 3 或含非有限数在 TS 侧抛 `E_SUBSHAPE_EXTENTS_BAD_DIR`（含 hint 提示传非零有限向量）；`tolerance <= 0` 或非有限数抛 `E_SUBSHAPE_EXTENTS_BAD_TOL`；非 occt 内核 `assertKernelFor` 抛既有不支持错误；无 BREP 句柄抛 `E_SHAPE_TYPE_NO_BREP`。

## 5. WP1：原生 p-curve 暴露、`cad.pcurves` 扩展与 `nativeToBspline`

### 5.1 `pcurves` 签名演进（扁平结构兼容，不嵌套破坏）

保持 `PcurveData` 扁平继承结构（`measure-query/index.ts:574-611`），不改成 `pcurve` 子对象嵌套，因为 `FacePcurves.pcurves: EdgePcurve[]` 的现有消费者直接读 `pc.kind`、`pc.poles`、`pc.center` 等扁平字段。

增量修改（全部向后兼容的可选字段/可选第二参数）：

```ts
export type PcurveSource = 'reconstructed' | 'native'

export interface PcurveOptions {
  /**
   * 'reconstructed'（默认，完全保持既有行为与字段）：
   *   宿主 UV 采样 + line/circle/bspline 重建，带 fitError。
   * 'native'：
   *   直接读取 BRep_Tool::CurveOnSurface 原生 Geom2d_Curve，不做 UV 采样拟合。
   */
  source?: PcurveSource
}

// PcurveData 新增可选字段：
export interface PcurveData {
  // ……既有字段原样保留……
  /** 来源；缺省视为 'reconstructed'（兼容旧返回对象字面量）。 */
  source?: PcurveSource
  /**
   * pcurve 参数域标记：
   * - 'native'：first/last 即 Geom2d_Curve 在面上的真实参数区间，poles/knots 已精确对应 [first,last]；
   * - 'normalized'：reconstructed 旧行为（重建参数域约定）。
   */
  parameterDomain?: 'native' | 'normalized'
  /** 曲线细分类：native 模式下给真实 GeomAbs 类型名（如 'ellipse' | 'parabola' | 'hyperbola' | 'bezier' | 'bspline' | 'line' | 'circle'），reconstructed 不给。 */
  curveType?: 'line' | 'circle' | 'ellipse' | 'parabola' | 'hyperbola' | 'bspline' | 'bezier' | 'offset' | 'other'
  /** 非解析精确型（如 OCCT 求交得到的 2D B-spline 近似）时的曲线公差参考值（见 §5.2 定义，为 3D 模型空间公差参考而非 UV 误差上限）；解析类型给 0 或省略。 */
  tolerance?: number
  /**
   * 精确性语义：
   * - source='native' 且曲线为原生解析类型 line/circle/ellipse/parabola/hyperbola 时为 true（参数方程精确描述曲线）；
   * - 原生对象但类型为 bspline/bezier/offset/other 时为 false（交线 pcurve 通常是公差内逼近的 B-spline），绝不把「对象来自内核」直接等同于数学精确。
   */
  exact?: boolean
  /** parabola 专用（curveType==='parabola' 时给出）：焦距，抛物线顶点存于 `point`。 */
  focal?: number
  /** circle/ellipse 在宿主 UV 参数平面内椭圆/圆坐标架：u_param = cx + a*cos(t)*xDir_u + b*sin(t)*yDir_u 形式所需的基向量（单位向量）。 */
  xDir?: [number, number]
  yDir?: [number, number]
  /** ellipse 专用（curveType==='ellipse' 时给出）：长半轴/短半轴。center 沿用 PcurveData.center 存椭圆中心。 */
  majorRadius?: number
  minorRadius?: number
  /** 仅 source='native' 给出：2D pcurve 参数域 [first,last] 与 3D 边参数域 [edgeFirst,edgeLast] 是否一致或镜像对应（容差 1e-12）。 */
  domainAligned?: boolean
}
```

`FacePcurves` 无需改结构（`faceIndex`、`surfaceType`、`nativeUvBounds`、`pcurves` 已够）；`EdgePcurve` 已有 `edgeIndex`（该 face 内 `getSubShapes(face,'edge')` 的下标）与 `edgeFirst`/`edgeLast`，原生模式下同时填 `edgeFirst/edgeLast`（3D 边的参数域）与 `first/last`（2D pcurve 的参数域），并用可选字段 `domainAligned?: boolean` 标识 `|first-edgeFirst|<1e-12 && |last-edgeLast|<1e-12` 或差一个符号平移（接缝边 `PCurve2` 情形）。

### 5.2 `curveOnSurfaceData` 薄原语（5.33.0 最终 API：复用既有 `CurveData`）

`occt-wasm 5.33.0` 最终只增加 **1 个** pcurve 读取薄方法，1:1 封装 `BRep_Tool::CurveOnSurface` 与 `Geom2dAdaptor_Curve` 的解析读取。原提案的新结构体 `Curve2DData` **未被上游采用**：返回类型是既有 `CurveData`（`curveData` 同款 Embind 结构体），二维数据按 `z=0` 编码，TS 复用 `#decodeCurveData`，不新增 `RawCurve2DData`/`NurbsCurve2DData`/`Curve2DData` 类型，也不需要 `xtask` 新 `ReturnType` 或 native 新结构体字段表。

| 新薄方法 | 参数（`FacadeParam`） | `return_type` / TS 公开返回 | `category` | 扁平参数槽位数 | 封装的 OCCT 调用 |
|---|---|---|---|---|---|
| `curveOnSurfaceData`（已交付） | `edgeId: ShapeId, faceId: ShapeId` | `CurveData`（既有结构体，`class_` 绑定）→ TS 既有 `CurveData` | `curve` | 2 | `BRep_Tool::CurveOnSurface(e, f, first, last, &isStored)` + `Geom2dAdaptor_Curve(c2d, first, last)`，按既有 `CurveData` 填充并做 2D `z=0` 编码 |

- **参数校验与错误**：`get(edgeId)`/`get(faceId)` 类型必须是 `TopAbs_EDGE`/`TopAbs_FACE`，否则抛 `std::invalid_argument("expected (edge, face)")`（不强制统一 `curveOnSurfaceData:` 前缀）。
- **最终语义（与 5.33.0 实现一致）**：
  1. 保持输入 edge/face 的 orientation，**不强制置 `TopAbs_FORWARD`**；seam edge 由 face 上 orientation 选择一条 pcurve；反向边参数方向为 `last -> first`；普通边 orientation 不改变结果。返回对象只描述该条 pcurve 的参数方向；调用方沿 wire 行走的方向仍由 `edgeUses[].orientation` 独立给出（见 §2.5）。
  2. 使用 `BRep_Tool::CurveOnSurface(e, f, first, last, &isStored)` 的 `isStored` 输出判断边在面上是否有存储 pcurve：
     - **有存储 pcurve**：不要求边属于该 face 边界——例如 `interpolateUVCurveOnSurface` 生成、尚未加入 face 的边可直接查询宿主 face 的 pcurve；
     - **无存储 pcurve**：仅当边属于该 face 边界（`TopExp_Explorer own(f, TopAbs_EDGE)` 与 `IsSame` 命中）时接受 OCCT 对该平面的投影结果；否则抛 `Standard_ConstructionError("edge has no stored native pcurve on face")`（不存在存储 pcurve 且边不归属该面时，静默投影非平面或外来边会伪造错误 UV 曲线）。
  3. 参数域 `first`/`last` 来自 `CurveOnSurface` 写出的真实 pcurve 区间；`Geom2dAdaptor_Curve(c2d, first, last)` 在该区间求值与判型。反向边返回参数方向 `last -> first`，TS 侧不翻转系数、不额外附加 `orientationInFace` 歧义字段。
  4. UV 坐标系固定为底层 `Geom_Surface` 的参数平面，与 `raw.uvBounds(face)`、`raw.surfaceData(face)` 和 `faceOn` 的 UV 域同源。
- **既有 `CurveData` 的 2D `z=0` 编码**：
  - `line`：`point`/`direction` 的 `z=0`；`direction` 为 `D1(first)` 的一阶导数（不单位化），满足 `C(t) = point + (t - first) * direction`。
  - `circle`/`ellipse`/`hyperbola`/`parabola`：`center`/`vertex`/`xDir`/`yDir`/`axis` 等的 `z=0`，半径/焦距字段照常；平面基 `axis.z = ±1` 表达二维手性（`axis` 与 `xDir`/`yDir` 的叉积一致）。
  - `bspline`：`bspline.poles` 为扁平三元组数组 `[u, v, 0]`，`knots`/`multiplicities`/`weights` 与既有 3D 解码结构一致；`first`/`last` 与节点域对齐（`Segment` 后）。
  - `bezier`/`offset`/`other`：当曲线可转换为 B-spline 时携带 `bspline`（同样 `[u,v,0]` 极点）；不可转换时如实只给类型名与参数域。
- **C++ 实现要点**：`setup_code` 内取 `Geom2dAdaptor_Curve curve(c2d, first, last)` 判型并填充既有 `CurveData`；NURBS 系数按 `CurveOnSurface` 返回的 pcurve 读取并**先 `Copy()` 再按需 `Segment(first,last)`**，不修改原模型 pcurve；2D 点一律写成 `gp_Pnt(x, y, 0.0)` 风格的三元组，`CurveData` 的既有 `kind` 命名（`curveKindName`）不变。`includes` 由 `MethodSpec` 带入（`BRep_Tool.hxx`、`Geom2dAdaptor_Curve.hxx`、`Geom2d_BSplineCurve.hxx`、`TopoDS.hxx`、`TopoDS_Edge.hxx`、`TopoDS_Face.hxx`、`TopExp_Explorer.hxx`、`Standard_ConstructionError.hxx` 等）。
- **TS 包装**：`raw-types.ts` 的 `curveOnSurfaceData(edgeId: number, faceId: number): RawCurveData` 直接复用 `RawCurveData`；`OcctKernel.curveOnSurfaceData(edge, face)` 通过既有 `#decodeCurveData` 返回 `CurveData`（`try/finally` 释放 raw 与嵌套 `bspline`），与 `curveData` 行为一致；无新增公开类型。faijs 侧消费时按 `CurveData` 字段读取 `{x,y,z}` 对象的 `x`/`y`（以及扁平 `bspline.poles` 每 3 个取前两个）归一为内部 2D pcurve 数据（见 §5.3）。
- **与既有 `edgeOnSurface` 的差异**：`edgeOnSurface` 是 3D 拟合/投影建边原语；`curveOnSurfaceData` 只读宿主面上已有/存储的 2D pcurve 系数，不做拟合、不建边、不改模型。
### 5.3 `cad.pcurves` TS 分流、共享采集函数与句柄安全

原生 pcurve 的遍历与 `EdgePcurve` 组装全部在 faijs TS 中完成，不新增任何批量 facade 方法，也不解码 TLV。`occt-wasm` 只提供上一节的 `curveOnSurfaceData(edge, face)`，faijs 侧用既有 `getSubShapes`/`curveParameters`/`shapeTolerance`/`uvBounds`/`surfaceType` 组合采集：

- **`pcurves(shape, options?)` 分流**：
  - `options?.source !== 'native'`（含未传 `options`）：逐行执行原有主体（抽成 `pcurvesReconstructed(shape)` 私有函数，原函数体一行不动地迁入，保证默认返回对象连新增字段都不多带，彻底保护快照/深比较测试）。`source` 若传了非 `'native'|'reconstructed'` 的值抛 `E_PCURVES_BAD_SOURCE`（含 hint）。
  - `options?.source === 'native'`：`assertKernelFor('pcurves', 'occt')` 与 `brepOf` 检查复用原有；face 句柄集合规则与原 `pcurves` 完全一致（单 face 输入时 `faceHandles = [h0]` 且 `faceIndex = 0`；否则 `raw.getSubShapes(h0, 'face')`）。顶层记录 `const mark = raw.checkpoint()`（在取得 `faceHandles` 之前记录），调用 `collectNativePCurves` 组装纯 JS 结果后于 `finally { raw.releaseSince(mark) }` 回收本次全部临时 `getSubShapes` 子句柄。
- **共享 TS 采集函数 `collectNativePCurves`**（放在 `packages/core/src/api/measure-query/native-pcurves.ts` 或 `measure-query/index.ts` 内部导出，供 `pcurves` 与 `topologyGraph` 共同调用）：
  - 签名：`collectNativePCurves(raw: OcctKernel, faceHandles: ShapeHandle[], options?: { faceOffset?: number }): Array<FacePcurves & { faceLocalEdgeHandles: ShapeHandle[] }>`（返回值中的 `faceLocalEdgeHandles[i]` 与 `pcurves[i].edgeIndex === i` 一一对应，仅作内部句柄索引载体供 `topologyGraph` 映射 `globalEdgeIndex` 使用；公开 `pcurves` 返回前用对象解构去掉 `faceLocalEdgeHandles` 字段，保证公开返回与 `FacePcurves` 类型完全一致、不多出内部字段）。
  - 对每个面槽位 `f`（`faceHandle = faceHandles[f]`，`fh`）：
    - `edgeHandles = raw.getSubShapes(fh, 'edge')`（face 内去重边序，与既有 `pcurves` 的 `edgeIndex` 定义一致——缝边在 `FacePcurves.pcurves` 中只占一项，不按 wire 展开两次；需要每条 wire 出现次数与方向的信息由 `topologyGraph.edgeUses` 提供）。
    - 面的 `surfaceType = raw.surfaceType(fh)`、`nativeUvBounds` 由 `b = raw.uvBounds(fh)` 组装为 `{ uMin: b[0], uMax: b[1], vMin: b[2], vMax: b[3] }`（与 §3.3 一致）。
    - 对每条边 `edgeIndex = i`（`eh = edgeHandles[i]`）：`5.33.0` 的 `raw.curveOnSurfaceData(eh, fh)` 返回既有 `CurveData`（2D `z=0` 编码：`point`/`direction`/`center`/`vertex`/`axis`/`xDir`/`yDir` 为 `{x,y,z}` 对象，`bspline.poles` 为扁平 `[u,v,0,...]` 三元组数组），先用内部适配 `nativeCurve2DFromCurveData(d)` 归一成本节后续分支使用的 2D 形制（`point`/`direction`/`center`/`vertex` 取 `[x,y]`，`xDir`/`yDir` 取 `[x,y]`，`bspline.poles` 按每 3 个取前两个重排为 `Array<[number, number]>`；`kind`/`first`/`last`/半径/焦距/`knots`/`multiplicities`/`weights` 原样保留）。即 `const d2 = nativeCurve2DFromCurveData(raw.curveOnSurfaceData(eh, fh))`。同时读 3D 边参数域 `const eRange = raw.curveParameters(eh)`（返回 `{ first, last }`）。计算 `domainAligned = (Math.abs(d2.first - eRange.first) < 1e-12 && Math.abs(d2.last - eRange.last) < 1e-12) || (Math.abs(d2.first - eRange.last) < 1e-12 && Math.abs(d2.last - eRange.first) < 1e-12)`。注意面内去重边每条 `(eh, fh)` 只返回一条 pcurve（seam 由 face 上 orientation 选一条）；沿 wire 的两次 seam 使用方向由 `topologyGraph.edgeUses` 独立给出。
    - 基础公共字段：`{ edgeIndex, first: d2.first, last: d2.last, edgeFirst: eRange.first, edgeLast: eRange.last, source: 'native' as const, parameterDomain: 'native' as const, curveType: d2.kind as PcurveData['curveType'], domainAligned }`（`PcurveData` 需同步加可选 `domainAligned?: boolean` 字段——在 §5.1 接口块末尾补上该字段声明）。
    - 按 `d2.kind` 映射扁平 `EdgePcurve`（解析类型不输出参数域不一致的 `poles`；需要 NURBS 系数时调用方用 `nativeToBspline`，见 §5.4）：
      - `'line'`：`{ ...common, kind: 'line', point: d2.point, direction: d2.direction, exact: true }`（`point` 为 `C(first)`，`direction` 为每单位 pcurve 参数的 UV 位移导数，满足 `C(t) = point + (t - first)*direction`；在 `PcurveData` JSDoc 注明 native 模式下 `direction` 相对 `parameterDomain:'native'` 的参数 `t`）。
      - `'circle'`：`{ ...common, kind: 'circle', center: d2.center, radius: d2.radius, xDir: d2.xDir, yDir: d2.yDir, exact: true }`（参数 `t` 处精确点 `center + radius*cos(t)*xDir + radius*sin(t)*yDir`）。
      - `'ellipse'`：`{ ...common, kind: 'ellipse', center: d2.center, majorRadius: d2.majorRadius, minorRadius: d2.minorRadius, xDir: d2.xDir, yDir: d2.yDir, exact: true }`（`PcurveData` 的 `kind` 为 `string` 类型，原生模式下取真实 `d2.kind`；精确点 `center + majorRadius*cos(t)*xDir + minorRadius*sin(t)*yDir`）。
      - `'parabola'`：`{ ...common, kind: 'parabola', point: d2.vertex, focal: d2.focal, xDir: d2.xDir, yDir: d2.yDir, exact: true }`（`point` 存抛物线顶点，`xDir` 为对称轴方向即 `Position().XDirection()`；JSDoc 给出 OCCT `ElCLib::ParabolaValue` 的精确参数方程（`ElCLib.cxx:575-590`）：`P(t) = point + (t*t/(4*focal))*xDir + t*yDir`，并写明这与 `nativeToBspline` 未覆盖的抛物线 NURBS 分支无关）。
      - `'hyperbola'`：`{ ...common, kind: 'hyperbola', center: d2.center, majorRadius: d2.majorRadius, minorRadius: d2.minorRadius, xDir: d2.xDir, yDir: d2.yDir, exact: true }`（参数公式同 `Geom2d_Hyperbola`：`x = majorRadius*cosh(t), y = minorRadius*sinh(t)` 在 `(xDir, yDir)` 基下，JSDoc 写清双曲线参数方程为 `cosh/sinh` 而非 `cos/sin`）。
      - `'bspline'`：`{ ...common, kind: 'bspline', degree: b.degree, knots: b.knots, multiplicities: b.multiplicities, poles: b.poles, weights: b.weights, exact: false, tolerance: Math.max(raw.shapeTolerance(eh), raw.shapeTolerance(fh)) }`（`b = d2.bspline`；`poles` 直接是 `Array<[number, number]>`；`knots` 首尾与 `first/last` 在 `Segment` 后严格对应；`tolerance` 为 `max(边公差, 面公差)` 的 3D 模型空间公差参考，JSDoc 注明非 UV 距离上限）。同时 `PcurveData` JSDoc 中 `kind` 的说明由写死 `'line'|'circle'|'bspline'` 更新为「reconstructed 模式为 `'line'|'circle'|'bspline'`，native 模式为真实 2D `curveType` 名」。
      - `'bezier' | 'offset' | 'other'`（`d2.kind` 其余分支）：`{ ...common, kind: d2.kind, exact: false, tolerance: Math.max(raw.shapeTolerance(eh), raw.shapeTolerance(fh)) }`（上游 5.33.0 在 `CurveData` 可转换时已带 `bspline`；有则展开 `degree/knots/multiplicities/poles/weights`，没有则如实只给类型名与参数域，不用采样伪造 NURBS 系数）。
  - 该函数内 `raw.getSubShapes` 返回的 `faceLocalEdgeHandles` 归调用方外层 `checkpoint`/`releaseSince` 或 `try/finally` 统一回收，函数本身不擅自 `release` 句柄以免调用方拿到失效下标载体。
- **`topologyGraph` 的 `withPcurves: true`**：直接调用同一个 `collectNativePCurves(raw, faceHandles)`（外层已在 `topologyGraph` 的 `mark` 生命周期内），对第 `f` 项把 `items`（`pcurves` 数组）中每项的 `edgeIndex`（face 内下标）保留，同时通过 `globalEdgeIndex = raw.shapePositionIn(root, result.faceLocalEdgeHandles[edgeIndex])` 填上全局边下标（返回 `-1` 抛 `E_TOPOLOGY_GRAPH_INTERNAL`），组装为 §3.1 定义的 `facePcurves[f] = { faceIndex: f, items: items.map((item, i) => ({ ...item, globalEdgeIndex })) }`，并在返回对象前确保 `faceLocalEdgeHandles` 不泄漏到公开结果中（`items` 本身不含该字段，天然干净）。

### 5.4 `nativeToBspline(p)`：纯 TS 精确有理 NURBS 转换

作为纯函数导出（放 `packages/core/src/api/measure-query/native-to-bspline.ts` 或 `api/topology-graph/native-to-bspline.ts`；因直接操作 `EdgePcurve`，放 `api/measure-query/native-to-bspline.ts` 并从 `measure-query/index.ts` 与 core `index.ts` 导出，同时挂 `cad.nativeToBspline` 普通函数到 `api-namespace.ts` 字面量）。

```ts
export interface Bspline2DResult {
  kind: 'bspline'
  degree: number
  poles: Array<[number, number]>
  weights: number[]
  knots: number[]
  multiplicities: number[]
  rational: boolean
  periodic: false
  first: number
  last: number
  /** NURBS 参数 s 与原 pcurve 参数 t 的关系。 */
  parameterMapping:
    | { kind: 'identity' } // t = s（line / 原生 bspline）
    | { kind: 'rational-arc-mobius'; spans: RationalArcSpan[] }
}

export interface RationalArcSpan {
  /** 原曲线参数区间 [tA, tB]（圆心角或椭圆偏心率角，弧度）。 */
  tA: number
  tB: number
  /** 本段在输出 NURBS 中的参数区间 [sA, sB]。 */
  sA: number
  sB: number
  /** s∈[sA,sB] 归一局部参数 u∈[0,1] 到原参数 t 的精确映射：u=(s-sA)/(sB-sA)，t = tA + 2*atan2(sin(Δ/2)*u, (1-u)+cos(Δ/2)*u)，Δ=tB-tA。 */
}
```

转换规则：

1. **原生 bspline / bezier 输入**（`curveType === 'bspline' | 'bezier'` 或重建 bspline 带 `poles/knots/multiplicities/degree`）：深拷贝 `degree/poles/knots/multiplicities/weights`（无 weights 时填全 1），`first/last` 取输入 `p.first/p.last`，`parameterMapping = { kind:'identity' }`。要求 `poles` 非空、`knots` 与 `multiplicities` 长度一致、`sum(multiplicities)` 满足节点数公式（clamped 非周期：`nPoles + degree + 1`），不满足抛 `E_PCURVE_TO_BSPLINE_BAD_DATA`。
2. **`line` 输入**：`poles = [evalLine(first), evalLine(last)]`（用 `point + (t-first)*direction` 计算精确端点），`degree=1`，`knots=[first,last]`，`multiplicities=[2,2]`，`weights=[1,1]`，`first/last` 保持原区间，`parameterMapping={kind:'identity'}`。一次直线度验证：中间参数 `tMid` 处求值与线性插值误差为浮点舍入级。
3. **`circle` / `ellipse` 输入**：圆/椭圆的**圆心角参数 `t` 与二次有理 NURBS 参数 `s` 之间是分式线性（Möbius）关系，不是线性关系**。因此不宣称“同一 `t` 下 `eval(out, t)` 与原点重合”，而是显式给出精确参数映射：
   - 输出 NURBS 参数域固定为 `[s0, s1] = [0, 1]`（不沿用圆角度弧度区间，避免调用方误把角度当 NURBS 参数）。
   - 取输入角度区间 `tA = p.first, tB = p.last`，要求 `tB > tA`（若输入方向相反先按正向处理并记录，或由 TS 检查 `tB <= tA` 时抛 `E_PCURVE_TO_BSPLINE_BAD_DATA`）；总角宽 `W = tB - tA`。段数 `N = max(1, ceil(W / (π/2)))`（保证每段 `Δ = W/N <= π/2`，严格小于 `π`，Möbius 公式分母恒正且无 tangent 奇点）。整圆 `W=2π` 时 `N=4`（四个精确四分之一圆弧拼接，标准精确做法）。
   - 每段 `k=0..N-1`：局部区间参数中点角 `θ_m = tA + (k + 0.5)*Δ`（`Δ = W/N`），端点角 `θ_0 = tA + k*Δ`、`θ_2 = θ_0 + Δ`，权重中值因子 `wc = cos(Δ/2)`（注意 `wc` 是半角余弦，每段 Δ 相同故所有段 `wc` 相同）。
   - 全局控制点/权重（共 `2N + 1` 个）：
     - 端点（下标 `2k`）：`P_{2k} = pointOnConic(θ_k)`（圆：`C + R*(cosθ*xDir + sinθ*yDir)`；椭圆：`C + a*cosθ*xDir + b*sinθ*yDir`，其中 `xDir/yDir` 缺省时 `circle` 用 `xDir=[1,0], yDir=[0,1]`——对圆旋转对称仍精确，但为与角度定义一致优先取 `p.xDir ?? [1,0]` 和 `p.yDir ?? [0,1]`），权重 `1`。
     - 段内中间控制点（下标 `2k+1`）：`P_{2k+1} = C + (a*cos(θ_m)/wc)*xDir + (b*sin(θ_m)/wc)*yDir`（圆 `a=b=R`），权重 `wc = cos(Δ/2)`。
   - 节点与重数（distinct knots 共 `N+1` 个）：`knots[k] = k / N`（`k=0..N`），`multiplicities = [3, 2, ..., 2, 3]`（首尾 `degree+1 = 3`，内部 Bezier 拼接节点重数 `degree = 2`，相邻 Bezier 段在连接点共享一个控制点、C0 连续且几何精确），`degree = 2`，`rational = true`，`periodic = false`。
   - `parameterMapping = { kind:'rational-arc-mobius', spans }`，每个 span `sA = k/N, sB = (k+1)/N`；精确正向映射公式（由二次有理 Bezier 控制点与权重 `1, cos(Δ/2), 1` 精确推导，在 `s=0, 0.5, 1` 处分别严格给出 `θ_a, θ_a+Δ/2, θ_a+Δ`）：
     对全局 `s ∈ [sA,sB]`，令局部 `u = (s - sA)/(sB - sA) ∈ [0,1]`：
     **`t(s) = tA + 2 * atan2( sin(Δ/2)*u, (1-u) + cos(Δ/2)*u )`**。
     验证：`u=0` → `t=tA`；`u=1` → `t = tA + 2*atan2(sin(Δ/2),cos(Δ/2)) = tA + Δ = tB`；`u=0.5` → `t = tA + Δ/2`（因为分母 `0.5(1+cos(Δ/2))`、分子 `0.5 sin(Δ/2)`，比值 `tan(Δ/4)`）。
   - 验收测试必须同时断言两层：① `pointOnConic(t(s))` 与 NURBS 求值 `evalBspline2D(out, s)` 在各 span 的 `u ∈ {0, 0.1, 0.25, 0.5, 0.77, 1}` 处欧氏距离 `< 1e-12`（UV 单位）；② 若调用方错误地直接用同一数值当 `t` 求值不做映射，测试只作说明不作通过标准，测试名称明确标注 `GOTCHA: rational NURBS parameter is Mobius-related to angle, not linear`。
4. 不支持的输入（`kind` 缺失必要字段、`curveType` 为 `offset/other` 且无 `poles` 数据）抛 `E_PCURVE_TO_BSPLINE_UNSUPPORTED_KIND`。

## 6. K-03：任意平面精确剖面 `sectionProfile`

### 6.1 公开 TypeScript 契约（单一 SectionSegment 体系）

文件：`packages/core/src/api/section-profile.ts`（或目录 `api/section-profile/index.ts`），普通函数，导出到 core `index.ts` 并挂 `cad.sectionProfile` + `QUERY_TRACE_NAMES`。

直接复用 `sections/contract.ts` 的 `SectionSegment`、`SectionLineSegment`、`SectionArcSegment`、`SectionSpline2D`、`makeArcSegment` 类型与构造函数；对 `SectionOtherSegment` 只做**增量可选字段**扩展（见 §6.3），不引入 `a1/a2/ccw/sweep` 混合字段的第三套段格式，也不返回嵌套 `BandSeg`（`a1/a2` 格式留在 `bandProfiles` 内部兼容层，由适配器转换或共享底层段生成器后映射）。

```ts
export type Vec3 = [number, number, number]

export interface SectionProfilePlaneInput {
  point: Vec3
  normal: Vec3
  /** 2D x 轴参考方向（会正交化到垂直 normal 的平面内）；缺省用确定性规则选取。 */
  xAxis?: Vec3
}

export interface SectionProfileOptions {
  plane: SectionProfilePlaneInput
  /** 'faces'（默认）：输出闭合岛屿 outer/holes 与面积，同时返回 openChains；'curves'：只串环/开放链，不做面域建面与面积测量（更快）。 */
  want?: 'curves' | 'faces'
  /** 严格闭合模式：默认 false（开放链进 openChains 并记诊断，不抛错）；true 且存在 openChains 时抛 E_SECTION_PROFILE_OPEN_CHAIN。 */
  strictClosed?: boolean
  /** 多实体输入时是否按 island 归属记录来源 solid（不影响几何切法，仅元信息，默认 true）。 */
  withSourceSolid?: boolean
}

export interface SectionProfileIsland {
  islandIndex: number
  /** 面积（mm²，非负）。face 模式下来自 buildSectionFace 的面积测量（GProp）或 line/arc 精确 Green 积分（见 §6.4 规则）；curves 模式下来自环的有向 Green/段积分绝对值。 */
  area: number
  /** 面积是否为精确解析积分：仅当组成段全部为 line/arc 且面积由精确 Green 积分算出时为 true，否则为 false。 */
  areaExact: boolean
  areaMethod: 'green-analytic' | 'surface-gprop' | 'green-numeric'
  outer: SectionSegment[]       // 外环，CCW 闭合段序列
  holes: SectionSegment[][]     // 内孔环列表，CW 段序列
  /** 外环每一段对应的源面 faceIndex 列表（与 outer 等长，一般每项 1 个元素，共面重叠可多个，未识别为空数组）。 */
  outerSourceFaces: number[][]
  /** 每个孔环每一段的源面 faceIndex 列表（与 holes 同构嵌套）。 */
  holeSourceFaces: number[][][]
  /** 构成该岛外环+内环所有源面 faceIndex 的排序去重并集。 */
  sourceFaceIndices: number[]
  /** 来源面所属 solid 的全局下标集合（排序去重；withSourceSolid=false 或来源面不属于任何 solid 时为空数组）。 */
  solidIndices: number[]
}

export interface SectionProfileOpenChain {
  segments: SectionSegment[]
  sourceFaces: number[][]
}

export interface SectionProfileResult {
  schemaVersion: 1
  units: 'mm'
  angleUnit: 'deg'              // SectionArcSegment 角度字段单位为度，其余参数弧度见 spline/curve
  plane: {
    point: Vec3                 // 输入 point（2D 坐标原点 P0 恒等于它）
    normal: Vec3                // 归一化单位法向 n
    xAxis: Vec3                 // 正交化后的单位 u（满足 u·n=0）
    yAxis: Vec3                 // v = n × u（保证 u × v = n 右手系）
  }
  want: 'curves' | 'faces'
  islands: SectionProfileIsland[]
  openChains: SectionProfileOpenChain[]
  diagnostics: {
    codes: string[]             // 例如 'SECTION_COINCIDENT_FACE' | 'OPEN_SECTION_CHAIN' | 'SECTION_EMPTY'
    coincidentFaceIndices: number[]
    notes: string[]
  }
}

export function sectionProfile(shape: Shape, options: SectionProfileOptions): SectionProfileResult
```

### 6.2 平面基、2D 坐标变换与 OCCT `gp_Pln` 表示点的分离（关键细节）

- `n = normalize(plane.normal)`（长度 `<1e-12` 或非有限数抛 `E_SECTION_PROFILE_BAD_PLANE`）。
- 计算 `x0`：若给了 `plane.xAxis`，先算 `x0 = xAxis - (xAxis·n)*n`；若 `x0` 长度 `< 1e-12`（即 `xAxis` 与法向平行），抛 `E_SECTION_PROFILE_BAD_XAXIS`。若未给 `xAxis`：在 `X=(1,0,0)`、`Y=(0,1,0)`、`Z=(0,0,1)` 中选与 `n` 点积绝对值最小（最垂直）的轴作参考向量投影得到 `x0`（确定性规则，不用随机或任意不稳定启发）。
- `u = normalize(x0)`，`v = n × u`。验证叉积：`(u × v) = (u × (n × u)) = n*(u·u) - u*(u·n) = n`（右手正交基）。注意这与 `band-profiles` axis y 的 `u=+X, v=+Z`（`u×v=-Y`）相反——`sectionProfile` 以右手系 `u × v = n` 为准并在 `plane.yAxis` 明确返回 `v`，调用方无需猜测隐式基。`bandProfiles` 自身保持其既有基不变，不在这个任务里改 `bandProfiles` 坐标系。
- 2D 坐标变换：平面上 3D 点 `P` 对应 `(x,y) = ((P-P0)·u, (P-P0)·v)`，逆变换 `P = P0 + x*u + y*v`，其中 `P0 = plane.point`（输入平面点本身）。
- 传给剖切内核的平面表示点（`gp_Pln` 的 `Location`）**不直接用远离模型的输入 `point`**（吸取 `sections.ts:154-157` 的数值坑）：在 faijs TS 先读 `b = raw.getBoundingBox(rootHandle)`（既有方法返回 `{ xmin, ymin, zmin, xmax, ymax, zmax }`；若形状为空抛错则回退用 `P0` 作包围盒中心）计算 `C_bbox = [(b.xmin+b.xmax)/2, (b.ymin+b.ymax)/2, (b.zmin+b.zmax)/2]`，再算该点在平面上的垂足 `P_plane_anchor = C_bbox - n * ((C_bbox - P0)·n)`（纯 TS 向量运算）。
- 剖切直接调用**既有** `raw.sectionPlane(rootHandle, anchorVec3, normalVec3)`：已核实其 TS 签名是 `sectionPlane(shape: ShapeHandle, origin: Vec3, normal: Vec3): ShapeHandle`（`ts/src/index.ts:479`，参数 `origin` 与 `normal` 均为 `{ x, y, z }` 形式的 `Vec3` 对象），内部用 `origin` 构造 `gp_Pln` 并调用 `BRepAlgoAPI_Section`（保留解析圆，返回交线 compound 的 arena 句柄）。传入 `anchorVec3 = { x: P_plane_anchor[0], y: P_plane_anchor[1], z: P_plane_anchor[2] }`、`normalVec3 = { x: n[0], y: n[1], z: n[2] }`。因为 `P_plane_anchor` 与 `P0` 共面，几何平面完全一致但 `Location` 贴近模型，避免大偏移数值退化；交线点投影回 2D 时仍统一用 `P0 = plane.point` 计算 `(P-P0)·u, (P-P0)·v`。`raw.sectionPlane` 抛出的内核异常在 TS 包装为 `E_SECTION_PROFILE_KERNEL_FAILED`（原始 message 放入 `details.kernelMessage`）。**K-03 在 `occt-wasm` 侧新增方法数为 0，复用既有 `sectionPlane` 与其余既有查询原语完成。**

### 6.3 曲线类型、2D 参数与 `SectionOtherSegment` 增量字段

`SectionOtherSegment`（`packages/core/src/api/sections/contract.ts:145-153`）增加以下可选字段（对 `cad.sections` 现有消费者纯增量兼容；`sections/segments.ts` 的 `loopSegments` 同步填充 `approx/tolerance` 与 ellipse 块）：

```ts
export interface SectionOtherSegment {
  kind: 'other'
  curve: SectionOtherCurveKind   // 已含 ellipse/hyperbola/parabola/bspline/bezier/offset/other
  x1: number
  y1: number
  x2: number
  y2: number
  spline?: SectionSpline2D
  /** 截线是否为交线逼近曲线（自由曲面×平面等数值求交产生的 B-spline）；解析椭圆/抛物线/双曲线及精确 B-spline 原值投影为 false。 */
  approx?: boolean
  /** 曲线公差参考（mm，3D 边公差；approx=true 时给出非零参考值）。 */
  tolerance?: number
  /** ellipse 段精确参数（仅 curve==='ellipse' 时给出）：P(t)=center + majorRadius*cos(t)*xDir + minorRadius*sin(t)*yDir（t 为弧度偏心角，t 的取值范围由调用方按该边参数域确定；段端点对应参数域两端点，走向以 (x1,y1)->(x2,y2) 为准）。 */
  ellipse?: {
    cx: number
    cy: number
    majorRadius: number
    minorRadius: number
    xDir: [number, number]       // 2D 单位向量
    yDir: [number, number]       // 2D 单位向量
  }
  /** parabola 段精确参数（仅 curve==='parabola' 时给出）：P(t) = vertex + (t²/(4*focal))*xDir + t*yDir，xDir 为对称轴单位方向（OCCT ElCLib::ParabolaValue 约定）。 */
  parabola?: {
    vx: number
    vy: number
    focal: number
    xDir: [number, number]
    yDir: [number, number]
  }
  /** hyperbola 段精确参数（仅 curve==='hyperbola' 时给出）：P(t) = center + a*cosh(t)*xDir + b*sinh(t)*yDir。 */
  hyperbola?: {
    cx: number
    cy: number
    majorRadius: number
    minorRadius: number
    xDir: [number, number]
    yDir: [number, number]
  }
}
```

段生成规则（**全部在 faijs TS 完成**，数据来自既有 `raw.curveData(eh)` 的 `CurveData` 判别联合类型——OCCT `BRepAdaptor_Curve` 已处理 `Geom_TrimmedCurve` 的 `BasisCurve` 包装，且 `loopSegments` 本就接受 `curveCache?: Map<BrepHandle, LoopCurveInfo>` 缓存参数，`segments.ts:111-115`）：

1. **段方向与成环统一入口（复用 `loopSegments` 现有机制）**：`loopSegments(kernel, loop, ctx, curveCache)` 已实现：从 `curveCache` 命中 `LoopCurveInfo` 时直接使用缓存的 `snap`/`range`/`pFirst`/`pLast`（`segments.ts:126-134`）；由 `run.start` 与 `pFirst/pLast` 的距离判定 `traversalSign`（`+1` 沿参数增大方向行走，`-1` 反向）；`line` 按 `s2→e2` 输出，`circle` 按 `dot(axis, normal)` 与 `traversalSign` 合成 `ccw` 并调 `makeArcSegment`，其余类型输出 `other` 并调用 `spline2DOf`（含 `reverseSpline` 处理反向走向，`segments.ts:45-75`）投影 B-spline poles。因此 `sectionProfile` **不另写环方向翻转或起点排序算法，也不改 `loopSegments` 的函数签名**，只对其内部 `other` 分支做增量字段补齐，并对 `LoopCurveInfo` 增加两个可选字段（`tolerance?: number`、`approx?: boolean`，纯增量不影响现有构造 `curveCache` 的调用方）：
   - `LoopCurveInfo` 构造处（`sectionProfile` 缓存填充）：`snap` 直接放入 `raw.curveData(eh)`（TS `CurveData` 与 L1 `BrepCurveSnapshot` 各分支字段逐一对应：line 的 `point/direction`、circle 的 `center/axis/xDirection/radius`、ellipse/hyperbola 的 `center/axis/majorDirection/majorRadius/minorRadius`、parabola 的 `vertex/axis/xDirection/focal`、bspline 的 `bspline: { degree, rational, periodic, knots, multiplicities, poles, weights }`——注意 `CurveData` 的 `bspline.poles` 是扁平 `[x,y,z,...]` 数组，与 `BrepNurbsCurveData` 完全一致，无需转换即可结构兼容；TypeScript 类型断言前用辅助函数按字段显式组装 `BrepCurveSnapshot` 保证编译期类型精确），`range = { first: cd.first, last: cd.last }`，`pFirst = raw.curvePointAtParam(eh, cd.first)`，`pLast = raw.curvePointAtParam(eh, cd.last)`，`tolerance = raw.shapeTolerance(eh)`，`approx` 按下方规则填写。
   - `loopSegments` 内部补齐：当 `snap.kind === 'ellipse'` 时计算 2D `ellipse` 参数块——`c2 = project2D([center.x,center.y,center.z], basis, ctx.point)`，`xd3 = snap.majorDirection`（`majorDirection` 为 `gp_Elips` X 轴单位向量），`yd3 = cross3(snap.axis, snap.majorDirection)`（右手系 Y 轴），`xDir = projectVec2(xd3, basis)` 归一化、`yDir = projectVec2(yd3, basis)` 归一化（椭圆在剖切平面内故投影后仍正交单位），`ellipse` 块只存几何参数、不加方向标志字段（参数方向与行走方向统一由段端点 `(x1,y1)→(x2,y2)` 表达，JSDoc 固定写清这一约定，避免调用方同时解读两套方向信息）；同时若 `approx`/`tolerance` 在 `cached` 中存在则写入 `seg.approx`/`seg.tolerance`（正向分支对所有 `other` 段统一执行：若 `cacheEntry.approx !== undefined` 则写 `seg.approx = cacheEntry.approx`，`cacheEntry.tolerance !== undefined` 则写 `seg.tolerance = cacheEntry.tolerance`）。`parabola`/`hyperbola` 同理填充上述 `parabola`/`hyperbola` 块（`parabola` 用 `snap.vertex`、`focal`、`snap.xDirection` 与 `cross3(snap.axis, snap.xDirection)` 投影；`hyperbola` 用 `snap.center`、`majorRadius`、`minorRadius`、`snap.majorDirection` 投影）。
   - 参数域说明写入 `SectionOtherSegment` JSDoc：解析 `ellipse/parabola/hyperbola` 块给几何参数，参数方程对应的自变量区间为原边的 2D 参数区间（正向 `[range.first, range.last]`，反向遍历从 `range.last` 走向 `range.first`，段端点 `x1,y1` 对应起点参数）。
   - 不为 ellipse/parabola/hyperbola 强塞 `SectionSpline2D.spline`：圆/椭圆角度参数与线性 NURBS 参数是 Möbius 关系而非线性关系（见 §5.4 `GOTCHA:`），直接套线性参数区间写 `knots` 会产生隐性参数错位；解析参数块已 100% 精确表达曲线，`nativeToBspline` 提供显式映射的 NURBS 转换。`spline` 仅保留给原生/转换得到 B-spline 数据的类型。
2. `circle`（`GeomAbs_Circle`）：`loopSegments` 既有 `circle` 分支已用 `project2D` 投影圆心、原值 `snap.radius`（截面边在平面内故投影不缩半径）、`axis·normal` 与 `traversalSign` 决定 `ccw` 并调 `makeArcSegment` 输出全部度/弧度字段。缓存中解析类型统一填 `approx: false`，但 `loopSegments` 只在 `other` 分支写出 `seg.approx`/`seg.tolerance`——`line` 和 `arc` 分支不往 `SectionLineSegment`/`SectionArcSegment` 上多挂字段，保持这两类对象的既有键集合逐字节不变。
3. `ellipse`：输出 `curve: 'ellipse'` 与 `ellipse` 参数块（含 `cx/cy/majorRadius/minorRadius/xDir/yDir`）及 `approx: false`；该补齐对 `cad.sections` 与 `sectionProfile` 两条调用路径一致生效，并配 `GOTCHA:` 防回归测试（修复前 `loopSegments` 对 ellipse 只给端点 `other` 丢中心长短轴，钉住旧返回对象无 `ellipse` 字段/缺失值与新返回值）。
4. `parabola`/`hyperbola`：分别输出 `curve: 'parabola' | 'hyperbola'` 及对应 `parabola`/`hyperbola` 参数块、`approx: false`（原生解析曲线类型 `curveData.kind` 直接判定，不把数值交线逼近 B-spline 伪装成解析圆锥曲线）。
5. `bspline` / `bezier` / `offset` / `other`：
   - `spline` 由 `loopSegments` 既有 `spline2DOf` 从 `snap.bspline` 生成（`poles` 为 `BrepNurbsCurveData.poles` 扁平三元组经 `project2D` 仿射投影的 2D 点列，`reverseSpline` 已处理 `traversalSign < 0` 的参数镜像）。**参数区间对齐规则**：`spline2DOf` 当前把 `knots` 原样拷贝并写 `first/last = range.first/last`——若 `range` 与 `bspline.knots` 首尾（`knots[0]` 与 `knots[knots.length-1]`）差值超过 `1e-9`，在 `sectionProfile` 构造 `LoopCurveInfo` 的 `snap.bspline` 时先用纯 TS **Böhm 精确节点插入**函数 `segmentNurbsCurve(bs, first, last)` 截断到 `[first, last]`（插入节点到两端各达 `degree` 重并去多余控制点，零重拟合；放在 `native-to-bspline.ts` 旁或 `segments.ts` 内部纯函数并做单点求值 `<1e-12` 单测），使入缓存的 `bspline.knots` 首尾严格等于 `range.first`/`range.last`，保证 `spline` 的 `knots/poles` 与 `first/last` 自洽。
   - `approx` 与 `tolerance`：`curve === 'bspline'` 的截面段默认 `approx: true`（OCCT 自由曲面求交产生的 B-spline 通常是公差内逼近，保守如实标注），`tolerance = raw.shapeTolerance(eh)`（3D 模型空间边公差，mm）；`bezier` 若带 `bspline` 同样给 `approx: true` 与 `tolerance`，`offset`/`other` 给 `approx: true` 与 `tolerance`（只有 line/circle/ellipse/parabola/hyperbola 解析类型对应 `approx: false`）。

### 6.4 面域组装、源面归属与面积精确口径

1. **零新 `occt-wasm` 方法的纯 TS 执行管线**（一次 `sectionPlane` 调用 + TS 面归属 + 共享环/岛屿组装，全程无 TLV、无自定义 C++ 方法）：
   - 进入 `sectionProfile` 完成参数校验后，记录 `const mark = raw.checkpoint()`（必须在 `brepOf(shape)` 取得的根句柄之后记录，根句柄不回收），`try { ... } finally { raw.releaseSince(mark); }` 包住后续全部步骤。`secHandle = raw.sectionPlane(rootHandle, anchorVec3, normalVec3)`（内部 `BRepAlgoAPI_Section` 已检查 `IsDone()/HasErrors()`）。
   - `edgeHandles = raw.getSubShapes(secHandle, 'edge')`（截面边句柄数组，其句柄全部由末尾 `releaseSince(mark)` 回收）；同时 `faceHandles = raw.getSubShapes(rootHandle, 'face')`（源面全集，下标即 `faceIndex`，与 `topologyGraph` 的 `faceIndex` 严格一致，天然覆盖 shell/open shell/无实体面片）。
   - 为每条截面边 `eh` 建 `curveCache` 项（`Map<BrepHandle, LoopCurveInfo>`）和 `edgeSourceFaces: Map<BrepHandle, number[]>`：
     a. 曲线参数与缓存按 §6.3 第 1 点构造（`cd = raw.curveData(eh)`、端点 `raw.curvePointAtParam`、`tolerance = raw.shapeTolerance(eh)`、B-spline 必要时用 `segmentNurbsCurve` 精确截断节点域）。
     b. **源面归属（纯 TS 测距 + 面内分类）**：预先对每个源面 `j` 计算包围盒 `fb[j] = raw.getBoundingBox(faceHandles[j])`（`{xmin,ymin,zmin,xmax,ymax,zmax}`，`value_object` 纯数据无 `.delete()`）做候选预筛。对截面边 `eh` 取 3 个区间内部测试参数 `t_k = cd.first + (cd.last - cd.first) * r_k`（`r_k ∈ {0.25, 0.5, 0.75}`，严格在区间内部避开端点顶点），每点 `P = raw.curvePointAtParam(eh, t_k)` 与容差 `tolF = raw.shapeTolerance(faceHandles[j])`：先跳过包围盒外扩 `tolF + 1e-6` 后不包含 `P` 的面；其余候选面调用 `uv = raw.uvFromPoint(faceHandles[j], P)`（返回 `{u, v}`）、`q = raw.pointOnSurface(faceHandles[j], uv.u, uv.v)`（返回 `{x,y,z}`），计算曲面距离 `dSurf = Math.hypot(P.x - q.x, P.y - q.y, P.z - q.z)`；若 `dSurf <= Math.max(tolF, 1e-6)` 且 `raw.classifyPointOnFace(faceHandles[j], uv.u, uv.v)` 返回 `'in'` 或 `'on'`（`try/catch` 保护分类器异常时不计入该面），则该测试点落在带裁剪的源面 `j` 内。该源面得票数 `>= 2`（3 票中至少 2 票）即收入该截面边的 `sourceFaceIndices` 并升序排序（内部点投票避免共线跨界或单点落在边界的偶然命中）。**GOTCHA 注释**：不能用 `raw.projectPointOnFace` 替代这一步——它内部 `GeomAPI_ProjectPointOnSurf` 投的是未裁剪曲面且 TS 包装把距离字段丢弃了；而 `uvFromPoint` + `pointOnSurface` + `classifyPointOnFace` 三件套既测了到底层曲面的距离又测了 UV 是否在裁剪面域内。`edgeSourceFaces.set(eh, sourceFaceIndices)`。如果某个非退化截面边所有候选面都没通过（例如极端容差情况），`sourceFaceIndices` 如实给 `[]` 并在 `diagnostics.notes` 记录未归属边数（不伪造面号）。源面→solid 映射用既有 `const f2s = raw.ancestorsIndexed(rootHandle, 'face', 'solid')`，第 `j` 个面的 solid 列表为 `Array.from(f2s.values.subarray(f2s.offsets[j], f2s.offsets[j + 1]))`。
     c. **共面源面检测（纯 TS 用 `surfaceData`）**：对 `raw.surfaceType(fh) === 'plane'` 的源面读 `sd = raw.surfaceData(fh)`（`sd.kind === 'plane'` 时含 `normal: {x,y,z}` 与 `location: {x,y,z}`）：计算 `sinAngle = Math.hypot(sd.normal.x*n[1] - sd.normal.y*n[0], sd.normal.y*n[2] - sd.normal.z*n[1], sd.normal.z*n[0] - sd.normal.x*n[2])`（即 `|sd.normal × n|`），若 `sinAngle < 1e-9` 且 `Math.abs((sd.location.x - P0[0])*n[0] + (sd.location.y - P0[1])*n[1] + (sd.location.z - P0[2])*n[2]) < 1e-7`，把 `j` 收入 `coincidentFaceIndices`（不中断求交、不偏移平面、不丢弃截面边）。
   - **截面边拓扑穿环（采样仅用于拓扑连接，不用于曲线几何）**：用既有 `sampleEdge(kernelApi, eh as unknown as BrepHandle)`（`section-face.ts:119`）把每条截面边采成 `SectionEdge`（`kernelApi = getBrepApi()`），调既有 `chainLoopsDetailed(kernelApi, edges)`（返回 `{ loops, openChains }`）。**两处对 `section-face.ts` 的小幅增量扩展（默认行为完全不变）**：
     1. `OpenChainInfo` 增加可选字段 `edges?: BrepHandle[]`、`edgeRuns?: LoopEdgeRun[]`，并在 `chainLoopsDetailed` 内已有的开放链收尾分支把局部 `chainEdges`/`runs` 一并填入（现有 `OpenChainInfo` 只有 `start/end`，不附带边列表会让 `openChains` 无法还原段数组与源面归属；新增可选字段不影响任何旧消费者）。
     2. 把 `section-face.ts` 内现有的 `projectArea`（`:256`）、`pointInLoop`（`:271`）改为同文件导出的内部工具函数（不改算法），并新增导出函数 `groupSectionLoopsIntoIslands(loops: Loop[], basis: { u: Vec3Tuple; v: Vec3Tuple }): Array<{ outer: Loop; holes: Loop[] }>`——直接使用 `buildSectionFace`（`:348-366`）里逐行相同的「按 `|projectArea|` 降序排、对每个环找能包住 `loop.points[0]` 的最小已认定外环作 owner」逻辑（同时把 `buildSectionFace` 自身改为调用该共享函数，保证 `bandProfiles`/`sections` 与 `sectionProfile` 的内外环归类规则永远只有一份）。另新增导出 `buildSectionIslandFace(kernel: BrepEngineApi, island: { outer: Loop; holes: Loop[] }): BrepHandle`——复用 `section-face.ts` 已有的私有 `makeWireOrFail`（`kernel.makeWire(loop.edges)`）与 `makeFaceOrFail`（`kernel.makeFace(wire)` 后按需 `kernel.addHolesInFace(face, holeWires)`），对单岛建面（带孔建带孔面，孔中岛嵌套场景 `holes` 仅一层与 `buildSectionFace` 一致）。每次计算前对 `loops` 先执行 `for (const loop of loops) loop.signedArea = projectArea(loop, basis)`（已核实 `chainLoopsDetailed` 把 `signedArea` 初始化为 0，见 `section-face.ts:225`，必须由调用方用 `projectArea` 填充）。

2. **TS 侧段数组、岛屿与源面组装**：
   - 闭合环 `loops` 的段数组：对每个 `loop` 调 `const segs = loopSegments(kernelApi, loop, ctx, curveCache) ?? []`（`ctx: SegmentPlaneContext` 取 `{ point: P0, normal: n, u, v }`，`u`/`v`/`P0` 类型为 `Point2` 所在 `plane-geometry` 模块导出的 `Vec3` 三元组——`section-profile.ts` 的公开类型 `Vec3` 别名到 `sections/plane-geometry` 的 `Vec3` 避免同名结构冲突）。`loopSegments` 输出的 `segs` 与 `loop.edgeRuns` **严格按下标一一对应**（`segments.ts:117` 逐 `run` 一次 push 一条段），因此段级源面列表直接由 `loop.edgeRuns[k].handle` 查 `edgeSourceFaces.get(...) ?? []` 得到 `runSourceFaces[k]`。
   - **环方向归一（CCW 外环 / CW 内孔）**：`chainLoopsDetailed` 的贪心链走向与 `loopSegments` 的 `ccw` 合成已保证几何一致性，但外层还需确认外环在 `(u, v)` 右手系下为 CCW、内孔为 CW：对每组的 `outer` 与 `holes`，用段的有向 Green 面积 `signedGreen(segs)`（下式第 3 点的线/弧闭式项 + `other` 段 16 点 Gauss-Legendre 数值 Green 项之和）判定符号——`groupSectionLoopsIntoIslands` 按 `projectArea` 绝对值与包含关系已区分 outer 与 holes，若 `outer` 的 `signedGreen` 为负则把 `outer` 的 `edgeRuns` 整体反向（`edgeRuns` 逆序、每项 `reversed = !reversed`、`start` 改为相邻段前一点或直接用 `loopSegments` 的输出段序列反转：对 `SectionSegment[]` 写纯 TS `reverseSegments2D(segs)`——line 交换 `x1,y1/x2,y2`、arc 调 `makeArcSegment(cx,cy,r,endDeg,startDeg,!ccw)`、other 交换端点并对 `spline` 调与 `reverseSpline` 相同的反转）使外环 `signedGreen > 0`、每个 `hole` 的 `signedGreen < 0`。`reverseSegments2D` 同时写进 `sections/segments.ts` 与 `loopSegments` 内 `reverseSpline` 共用逻辑，单测验证反转前后各点反向采样轨迹重合且 Green 面积变号。
   - 组装 `SectionProfileIsland`（`islandIndex = 0, 1, ...`）：`outer`/`holes` 放方向归一后的段数组；`outerSourceFaces`/`holeSourceFaces` 按每个段对应的 `runSourceFaces`（若段数组经过 `reverseSegments2D` 则 `runSourceFaces` 同步逆序）填入；`sourceFaceIndices` 为组成该岛全部段的源面号排序去重并集；`solidIndices` 在 `withSourceSolid !== false` 时用上面 `f2s` 切片对每个 `sourceFaceIndices` 求并集并升序排序，`withSourceSolid === false` 时给 `[]`（与契约一致）。
   - **开放链 `openChains` 组装**：`chainLoopsDetailed` 返回的每个 `openChainInfo`（带扩展的 `edgeRuns`）构造伪 `Loop` 对象 `{ edges: oc.edges ?? [], points: [], signedArea: 0, edgeRuns: oc.edgeRuns }` 调 `loopSegments` 得 `segments`（返回 undefined 时退化为空段数组并记 `diagnostics.notes`），`sourceFaces` 按 `edgeRuns` 下标映射 `edgeSourceFaces`；`openChains` 为空时不加 `'OPEN_SECTION_CHAIN'` 诊断码，非空时加入该码并在 `strictClosed === true` 时于 `finally` 释放句柄后抛 `E_SECTION_PROFILE_OPEN_CHAIN`（`details` 带 `openChainCount`）。
   - **面域建面与面积读取（`want: 'faces'`）**：对每个 island 调 `islandFaceHandle = buildSectionIslandFace(kernelApi, { outer: outerLoopForIsland, holes: holeLoopsForIsland })`（注意此处传入 `buildSectionIslandFace` 的 `Loop` 应保证 `loop.edges` 的 wire 方向与 `outer`/`holes` 的几何走向一致：直接使用 `outerLoopForIsland.edges` 并按 `makeFaceOrFail` 建面；若 `kernel.makeFace` 对方向敏感的孔环需要 `reverseShape`，复用 `makeFaceOrFail` 的既有封装即可，它在 `section-face.ts` 中已被 `sections`/`bandProfiles` 生产路径验证）。读面积用 `raw.getSurfaceArea(islandFaceHandle)`（`OcctKernel.getSurfaceArea` 已核实返回 number，`index.ts:2148`）或 L1 `kernelApi.getSurfaceArea(...)`（与现有 `measureSectionArea` 同一 L1 调用，优先沿用现有 `measureSectionArea` 所用的同一 API 通道保证口径一致）；面句柄只在本次 `try` 内使用，不随返回值暴露，最终统一由 `finally { raw.releaseSince(mark) }` 回收。`want: 'curves'` 完全跳过 `buildSectionIslandFace`（零建面句柄创建），直接按段序列 Green 面积口径计算 `area`。
   - **空结果与临时句柄回收**：`edgeHandles.length === 0` 时直接返回 `{ schemaVersion: 1, units: 'mm', angleUnit: 'deg', plane: { point: P0, normal: n, xAxis: u, yAxis: v }, want, islands: [], openChains: [], diagnostics: { codes: ['SECTION_EMPTY'], coincidentFaceIndices, notes: [...] } }`（`finally` 照常执行 `raw.releaseSince(mark)`，净句柄数与调用前严格相等）。`coincidentFaceIndices.length > 0` 时 `diagnostics.codes` 追加 `'SECTION_COINCIDENT_FACE'`（若同时为空截面则两码并存）。所有公开返回字段均为纯 JS 数据（不引用任何临时句柄对象），因此 `releaseSince(mark)` 后返回结果完全独立有效。

**`loopSegments` 对 `cad.sections` 的兼容性**：不传 `curveCache` 时 `loopSegments` 走原 `kernel.curveData(handle)` 路径；本次对 `loopSegments` 的新增输出（ellipse/parabola/hyperbola 块与 `other` 的 `approx`/`tolerance`）属于在既有 `SectionOtherSegment` 上增加可选信息字段。先跑 `sections` 既有测试检查是否有 `toStrictEqual`/`deepStrictEqual` 快照断言：若有，只更新受影响的期望对象快照（新增精确可选字段是正向契约演进，绝不通过 `.skip`、放宽 matcher 或 `spyOn` 隐藏差异），并在 `test-d` 中同步覆盖新可选字段类型。

3. **面积精确口径（同步应用于 `bandProfiles`）**：
   - 全由 `line`/`arc` 组成的岛屿：用解析 Green 积分计算有符号面积。`line` 段贡献 `0.5*(x1*y2 - x2*y1)`；`arc` 段对 `∮(x dy - y dx)/2` 的闭式贡献为 `0.5*(r*r*Δθ + cx*r*(Math.sin(θ2)-Math.sin(θ1)) - cy*r*(Math.cos(θ2)-Math.cos(θ1)))`（`θ1=startRad, θ2=endRad, Δθ=θ2-θ1` 带符号弧度，等价于圆扇形项减去圆心位置修正项；实现附手算扇形样本单测验证闭式符号）。外环取正、孔环取负，岛屿 `area = abs(outerSignedArea) - sum(abs(holeSignedArea))`，`areaExact = true`，`areaMethod = 'green-analytic'`。
   - 包含任一 `other` 段的岛屿：`areaExact = false`。`want:'faces'` 时 `area` 取该岛 `buildSectionFace` 面域句柄的 `kernel.getSurfaceArea(faceHandle)`（用 `buildSectionIslandFace` 建面后经同一 `measureSectionArea` 通道取得的 `BRepGProp` 真实曲面面积，`areaMethod = 'surface-gprop'`）；`want:'curves'` 不建面时用每段 16 点 Gauss-Legendre 数值 Green 积分 `∮(x dy - y dx)/2` 求外环与孔环面积，`areaMethod = 'green-numeric'`。
   - `bandProfiles` 同步修正：`ringGreenArea`（`band-profiles.ts:367`）对带 `spline`/解析参数的 `other` 段改用上述数值 Green 积分（不再只算端点弦线 `0.5*(x1*y2-x2*y1)`；无曲线参数可用时退化弦线并把所在环标为非精确）；`buildIslands`（`:890`）的 `areaExact` 按该岛是否全为 `line/arc` 段计算，不再硬编码 `true`；非精确 Green 情形 `islands[].area` 优先写 `measureSectionArea` 已算出的 `surface-gprop` 面积。防回归测试用 `GOTCHA:` 注释同时钉住修正前的观测错误值（含 `other` 段岛屿 `areaExact === true`、弦线面积值）与修正后的正确值。

### 6.5 退化、共面、非实体与多实体行为

- **共面平面面**：切平面与模型某平面面共面时，`BRepAlgoAPI_Section` 仍可能返回重叠边或不完整环。策略：不在默认行为里把共面层悄悄偏移切平面（偏移会改变用户要求的精确平面位置）；而是如实执行精确平面求交，把共面源面 `faceIndex` 放进 `diagnostics.coincidentFaceIndices` 并加入诊断码 `'SECTION_COINCIDENT_FACE'`，`openChains` 若因此出现开放边链也如实输出。faijs-step 的临界层算法按「临界层只作 band 边界、不在 `L` 上切，连续性判定取 `L±ε_k`」的规则调用，从调用侧避开共面退化，与本接口精确不偏移语义正好互补。
- **相切/空交**：平面与几何相切或不相交导致结果为空 → `islands: []`, `openChains: []`，`diagnostics.codes` 含 `'SECTION_EMPTY'`（不报错）。非流形/壳体切出未闭合链 → `openChains` 非空、`diagnostics.codes` 含 `'OPEN_SECTION_CHAIN'`；`strictClosed:true` 时抛 `E_SECTION_PROFILE_OPEN_CHAIN`（details 带 `openChainCount`）。
- **多实体 compound**：所有 solid/shell/face 一起与平面求交（一次 `BRepAlgoAPI_Section` 对根 shape 整体求交），`islands` 包含所有相交区域的岛屿，`solidIndices` 标明每个 island 的源面所属 solid 下标集合。若不同 solid 截面重叠（装配干涉情形），面域组装按各自闭合环处理，不做跨实体布尔并（`sectionProfile` 是截面提取，不是实体布尔融合）。
- **非实体输入（wire/shell/face/edge 单独输入）**：支持 B-Rep 句柄非空的任意 shape；`BRepAlgoAPI_Section` 对线框/面同样给出交线，`islands` 仅在有闭合环时形成，`openChains` 承接开放折线，不因「无 solid」抛错。
- **参数校验错误码**：`E_SECTION_PROFILE_BAD_OPTIONS`（options/plane 缺失或非对象）、`E_SECTION_PROFILE_BAD_PLANE`（`point`/`normal` 长度非 3、非有限数、法向模长 `<1e-12`）、`E_SECTION_PROFILE_BAD_XAXIS`（`xAxis` 与法向共线）、`E_SECTION_PROFILE_OPEN_CHAIN`（仅 `strictClosed:true` 且有开放链）、`E_SECTION_PROFILE_KERNEL_FAILED`（既有 `raw.sectionPlane` 内部 `BRepAlgoAPI_Section` 失败或抛 `Standard_Failure` 时由 TS 捕获包装，原始错误文本放入 `details.kernelMessage`）。全部走 `faijsError(code, message, { hint, details })` 格式。接口无任何二进制/TLV 解码环节，因此不存在也不引入打包格式错误码。

## 7. WP2：`edgeOn`/`wireOn`/`faceOn` 原生 pcurve 路径、UV 点列、复合面展开与自适应

### 7.1 公开契约、坐标约定与选项语义

`EdgeOnOptions` 与 `EdgeOnPrecision` 定义在 `packages/core/src/api/wire-on.ts`（既有接口原地扩展）：

```ts
/** 宿主面参数域 (u, v) 内的一个二维点：[u, v]。 */
export type UvPoint = readonly [number, number]

export interface EdgeOnOptions {
  /** 3D 模型空间后验最大允许偏差（mm / 当前长度单位），默认 1e-6。仅 Shape 输入生效。 */
  tol?: number
  /** 每条边的参数区间数（初始区间数），默认 20；周期闭边最小保证 3 个区间。 */
  samples?: number
  /** true 时超差抛 E_WIREON_TOLERANCE_EXCEEDED，否则发 W_WIREON_TOLERANCE_EXCEEDED，默认 false。仅 Shape 输入生效。 */
  strictTolerance?: boolean
  /** 仅 edgeOn 的 UV 点列输入生效：按周期闭合曲线插值（默认 false）；Shape 输入忽略，由输入曲线自身属性判定。 */
  periodic?: boolean
  /** 开启 UV 域参数区间嵌套二分自适应加密（仅 Shape 输入生效，默认 false）。 */
  adaptive?: boolean
  /** 自适应区间数上限（正整数，默认 Math.max(4096, samples * 256)），仅 adaptive:true 时生效。 */
  maxSamples?: number
}

export interface EdgeOnPrecision {
  edgeIndex: number
  maxUvDeviation: number
  max3dDeviation: number
  effectiveSamples: number
  targetTol: number
  toleranceExceeded: boolean
  /** projectPointOnEdge 抛错未能测量的后验测试点数；>0 时一律视为超差。 */
  unmeasuredCount: number
}
```

- `UvPoint` 从 `packages/core/src/api/index.ts` 导出（`:71` 改为 `export type { EdgeOnOptions, UvPoint } from './wire-on'`；根 `packages/core/src/index.ts:180` 的 `export * from './api'` 自动透出库面）。`edgeOn` 的 `brep` 签名与 TS 类型改为 `edges: Shape | Shape[] | ReadonlyArray<UvPoint>`，`wireOn` 保持 `wires: Shape | Shape[]`，`faceOn` 保持 `faces: Shape | Shape[]` 但 `Shape` 允许是由 face 组成的 `compound`。
- 坐标约定不变：输入曲线点的 `(x, y)` 直接读作宿主面的 `(u, v)`（忽略 `z`、不做空间投影）；UV 点列输入的 `[u, v]` 直接作为宿主面 UV。宿主面 UV 参数域约定与既有 `edgeOnSurface`、`makeFaceOnSurface` 和 `fixWireOnFaceBrep` 一致。
- 几何精确性分层：`Geom2dAPI_Interpolate` 在宿主面 UV 参数域内精确插值通过给定 UV 点，生成 2D 曲线作为精确 pcurve；`BRepBuilderAPI_MakeEdge(pcurve, surface)` 将 pcurve 绑定到宿主面建边；3D 曲线由 `BRepLib::BuildCurves3d(edge, 1e-7, GeomAbs_C1, 14, 2000)` 从 pcurve 反算，3D 曲线为 `1e-7` 容差的近似，不宣称解析 3D 曲线类型保持。后验 `tol` 语义保持为「理想映射曲线与实际建成 3D 边的 3D 偏差上限」。
- 不扩 L1 `BrepEngineApi`：新内核原语经 `getOcctKernel()` 直接调用（`OcctKernel` 方法，非 `defineOp`、不进 `cad` 命名空间）。内核侧 `kernel: 'occt'` 声明保持不变。

| 选项 | Shape 输入（`edgeOn`/`wireOn`/`faceOn`） | `edgeOn` UV 点列输入 |
|---|---|---|
| `samples` | 区间数：默认 20；`adaptive:false` 作固定插值区间数，`adaptive:true` 作自适应初始根区间数 | 类型校验后忽略数值 |
| `tol` | 3D 后验偏差阈值（默认 `1e-6`），超差告警或抛错 | 类型校验后忽略数值（插值直接过 UV 点，无理想曲线可比对） |
| `strictTolerance` | `true` 时超差抛 `E_WIREON_TOLERANCE_EXCEEDED`（默认 `false`） | 类型校验后忽略 |
| `periodic` | 忽略（由输入曲线闭合/周期属性决定） | `true` 时按周期闭合曲线插值（默认 `false`），需 `>=3` 个不重复首点的 UV 点 |
| `adaptive` | `true` 时启用自适应 UV pcurve 细分（默认 `false`） | 传 `adaptive:true` 抛 `E_WIREON_BAD_ADAPTIVE` |
| `maxSamples` | 仅 `adaptive:true` 时限制最大叶子区间数（默认 `Math.max(4096, samples*256)`） | 类型校验后忽略数值 |

### 7.2 occt-wasm 薄原语 `interpolateUVCurveOnSurface` 与 faijs TS UV 采样组装

WP2 在 `occt-wasm` 侧**只新增 1 个**建边原语（`MethodKind::CustomBody`、`category: "construction"`、`return_type: ReturnType::ShapeId`），纯 TS 采样组装放在 faijs。不提供「直接读边采点建 pcurve」的 `occt-wasm` 组合方法——采多少点、如何 UV 去重、闭非周期/闭周期怎么收尾属于 faijs 的 `samples`/`adaptive` 业务策略，按隔离原则必须留在 faijs。

#### 7.2.1 `interpolateUVCurveOnSurface` 薄方法（5.33.0 最终 API）

- 参数：`faceId: ShapeId, uvFlat: VectorDouble, paramsFlat: VectorDouble, periodic: Bool, tolerance: Double`（扁平 wasm 槽位数 = 1+2+2+1+1 = **7**，远低于 `WASMTIME_MAX_PARAMS = 16`，正常进入 Embind、WASI 与 Rust crate）。
- C++ `setup_code`（全部内联，不改 `occt_kernel.h` 私有区、不改 `facade/src/kernel.cpp`，无外部自由函数；最终实现已随 5.33.0 合入）：
  1. **校验**：
     - `const auto& faceShape = get(faceId);` 非 `TopAbs_FACE` 抛 `std::invalid_argument("expected face")`；
     - `uvFlat` 长度非零偶数且所有元素有限（`std::isfinite`）；点数 `n = uvFlat.size()/2`，上限 `1,000,000`；非周期要求 `n >= 2`、周期要求 `n >= 3`；长度非法抛 `"uvFlat must be n>=2 pairs"`（周期 `n < 3` 抛 `"params length mismatch or periodic n < 3"` 或对应错误）；
     - `tolerance` 默认 `1e-9`，须为有限且 `> 0`，否则抛 `"tolerance must be positive"`；`tolerance` 语义是**相邻 UV 点最小间距**（`Geom2dAPI_Interpolate::CheckPoints` 的点重合判据），不是拟合误差上限；
     - **逐对检查相邻点距离**：非周期检查 `k = 0..n-2` 的 `(k, k+1)`；周期检查 `k = 0..n-1` 的 `(k, (k+1)%n)`（包含末点→首点）；任一对距离 `< tolerance` 抛 `std::runtime_error`，错误消息带具体两点下标；periodic 不重复首点同样由末→首间距检查拦截；
     - `paramsFlat` 长度必须等于 `periodic ? n + 1 : n`（`n+1` 为周期闭合跨度），上限 `1,000,001`；每个参数有限且严格递增；长度不匹配抛 `"params length mismatch or periodic n < 3"`。
  2. **插值（必须用 `NCollection_HArray1` 句柄构造函数；最终实现由 TS 包装负责缺省参数，raw 层始终传非空参数数组）**：
     ```cpp
     Handle(NCollection_HArray1<gp_Pnt2d>) pts = new NCollection_HArray1<gp_Pnt2d>(1, static_cast<int>(n));
     for (size_t i = 0; i < n; ++i) {
         pts->SetValue(static_cast<int>(i) + 1, gp_Pnt2d(uvFlat[2 * i], uvFlat[2 * i + 1]));
     }
     Handle(NCollection_HArray1<double>) params =
         new NCollection_HArray1<double>(1, static_cast<int>(paramsFlat.size()));
     for (size_t i = 0; i < paramsFlat.size(); ++i) params->SetValue(static_cast<int>(i) + 1, paramsFlat[i]);
     Geom2dAPI_Interpolate interp(pts, params, periodic, tolerance);
     interp.Perform();
     if (!interp.IsDone()) throw std::runtime_error("2D interpolation failed");
     Handle(Geom2d_Curve) uvCurve = interp.Curve();
     ```
     参数域缺省由 TS 生成均匀参数：非周期 `i/(n-1)`、周期 `i/n`（`i = 0..expected-1`，范围 `0..1`）；显式 `params` 时 pcurve 参数域精确为 `[paramsFlat[0], paramsFlat.back()]`（具体 `edgeOn` Shape 路径传入 3D 边参数，使 pcurve 与 3D 曲线参数对齐）。
  3. **建边与 3D 曲线反算（含 `TopLoc_Location` 处理）**：
     ```cpp
     TopLoc_Location loc;
     Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(faceShape), loc);
     BRepBuilderAPI_MakeEdge maker(uvCurve, surface);
     if (!maker.IsDone()) throw std::runtime_error("edge construction failed");
     TopoDS_Edge edge = maker.Edge();
     edge.Move(loc);
     if (!BRepLib::BuildCurves3d(edge, 1.0e-7, GeomAbs_C1, 14, 2000)) {
         throw std::runtime_error("building the 3D curve failed");
     }
     return store(edge);
     ```
     `BRep_Tool::Surface(face, loc)` 取出面自身 location 并最终 `edge.Move(loc)`，保证边与宿主面处于同一坐标；`BuildCurves3d` 固定参数 `1e-7, GeomAbs_C1, 14, 2000`。外层用 `try { ... } catch (const Standard_Failure& e) { throw std::runtime_error(...); }` 包装。错误消息不强制统一 `interpolateUVCurveOnSurface:` 前缀（沿用最终实现的消息文本）。
  - **`MethodSpec.includes`**：`"NCollection_HArray1.hxx"`、`"gp_Pnt2d.hxx"`、`"Geom2dAPI_Interpolate.hxx"`、`"Geom2d_Curve.hxx"`、`"Geom_Surface.hxx"`、`"BRep_Tool.hxx"`、`"BRepBuilderAPI_MakeEdge.hxx"`、`"BRepLib.hxx"`、`"GeomAbs_Shape.hxx"`、`"TopoDS.hxx"`、`"TopoDS_Face.hxx"`、`"TopoDS_Edge.hxx"`、`"TopLoc_Location.hxx"`、`"Standard_Failure.hxx"`、`"cmath"`、`"string"`。
  - 周期面 UV 不归一化到 `[0, P)`：跨缝 UV 曲线在 UV 平面连续，周期曲面求值自身处理越界参数，不引入整周期跳变；返回边后续仍经既有 `fixWireOnFaceBrep` 与宿主面对齐。

#### 7.2.2 occt-wasm TS 层包装（双运行时同一实现；5.33.0 最终 API）

- `ts/src/types.ts` 新增并在 `index.ts` 顶部导出 `InterpolateUVCurveOptions`（`points2d` 为 `{u,v}` 对象数组，不再用 `[u,v]` tuple）：
  ```ts
  export interface InterpolateUVCurveOptions {
      /** Explicit pcurve parameters: n values (n + 1 for periodic). Omit for uniform params: non-periodic i/(n-1), periodic i/n. */
      params?: number[];
      /** Interpolate a closed periodic curve (at least 3 points, first point not repeated at the end). Default false. */
      periodic?: boolean;
      /** Minimum pairwise UV spacing between adjacent points (including last->first when periodic), NOT a fit-error bound. Finite and > 0. Default 1e-9. */
      tolerance?: number;
  }
  ```
- `raw-types.ts` 在 `edgeOnSurface` 旁增加：`interpolateUVCurveOnSurface(faceId: number, uvFlat: EmbindVectorF64, paramsFlat: EmbindVectorF64, periodic: boolean, tolerance: number): number`。
- `OcctKernel` 类在 `edgeOnSurface` 之后新增手写包装（最终 5.33.0 实现）：
  ```ts
  interpolateUVCurveOnSurface(
      face: ShapeHandle,
      points2d: ReadonlyArray<{ u: number; v: number }>,
      options: InterpolateUVCurveOptions = {},
  ): ShapeHandle {
      const n = points2d.length;
      const periodic = options.periodic ?? false;
      if (periodic ? n < 3 : n < 2) {
          throw new Error("interpolateUVCurveOnSurface: invalid point count");
      }
      const tolerance = options.tolerance ?? 1e-9;
      if (!Number.isFinite(tolerance) || tolerance <= 0) {
          throw new Error("interpolateUVCurveOnSurface: tolerance must be positive");
      }
      const uvFlat: number[] = [];
      for (const p of points2d) {
          if (!Number.isFinite(p.u) || !Number.isFinite(p.v)) {
              throw new Error("interpolateUVCurveOnSurface: non-finite uv point");
          }
          uvFlat.push(p.u, p.v);
      }
      const expected = periodic ? n + 1 : n;
      let params = options.params;
      if (params === undefined) {
          params = Array.from({ length: expected }, (_, i) => i / (expected - 1));
      } else {
          if (params.length !== expected) {
              throw new Error("interpolateUVCurveOnSurface: params length mismatch");
          }
          for (let i = 0; i < params.length; i++) {
              if (!Number.isFinite(params[i]!) || (i > 0 && params[i]! <= params[i - 1]!)) {
                  throw new Error("interpolateUVCurveOnSurface: params must be finite and strictly increasing");
              }
          }
      }
      return wrap("interpolateUVCurveOnSurface", () =>
          this.#withF64(uvFlat, (uvVec) =>
              this.#withF64(params as number[], (paramsVec) =>
                  handle(this.#raw.interpolateUVCurveOnSurface(face, uvVec, paramsVec, periodic, tolerance)),
              ),
          ),
      );
  }
  ```
  只使用 `#withF64`、`wrap`、`handle`；`faijs-native` 注入的 `OcctKernel` 实例自动走 native transport 的 `VectorDouble`/`ShapeId` 分支，faijs 侧零运行时分支。TS raw 包装在调用前完成点有限性/点数/参数长度与严格递增/`tolerance` 校验，C++ 侧再做逐对间距 `>= tolerance` 检查。
#### 7.2.3 配套的纯 TS UV 采样与参数收尾（放 faijs `wire-on.ts`）

统一辅助函数 `assembleEdgeUVSamples(raw: OcctKernel, edge: ShapeHandle, tParams: number[], closed: boolean, periodic: boolean, tolUV: number): { uvPoints: Array<{ u: number; v: number }>; params: number[]; periodic: boolean; intervalCount: number }`（纯 TS，采样源只有 `raw.curveParameters(edge)` 与 `raw.curvePointAtParam(edge, t)`，坐标约定为 `p.x, p.y` 直接作 UV——`wire-on.ts:7-10` 注释明确 `(x, y)` 定义为宿主 `(u, v)`；5.33.0 最终 `interpolateUVCurveOnSurface` 的输入点形制是 `{u,v}` 对象）：

- 设 `pr = raw.curveParameters(edge)` 得 `{ first, last }`，参数跨度 `span = last - first`；若 `!(span > 1e-12)` 或 `!Number.isFinite(span)` 抛 `E_EDGE_ON_DEGENERATE`（参数域退化）。
- 开边（`closed === false`）：`tParams` 为调用方给定的单调递增参数列表（固定路径为 `t_k = first + span * k / intervals, k = 0..intervals`，共 `intervals + 1` 个参数；自适应路径为当前叶子区间端点的并集）。逐个算 `uv_k = { u: p.x, v: p.y }` 并按相邻 UV 距离 `< tolUV` 与上一个**保留点**比较：距离 `< tolUV` 时把该点与其参数**成对丢弃**，保留其余点与对应参数。丢弃后要求保留点数 `>= 2`（否则抛 `E_EDGE_ON_DEGENERATE`），`periodic` 返回 `false`。
- 闭非周期（`closed === true && periodic === false`）：调用方传入的 `tParams` 是**不含末端 `last` 的内部网格点参数**（固定路径 `k = 0..m-1`，`m = intervals`）。按相邻 UV 距离 `< tolUV` 去重后，再循环检查「当前末个保留点到首点 `uv_0` 的距离是否 `< tolUV`」，若是则弹出末点（保证首尾闭合段同样满足 `CheckPoints` 点距 `>= tolUV`）；要求剩余点数 `nKeep >= 2`。然后在 UV 末尾**显式追加首点精确值 `{ u: uv_0.u, v: uv_0.v }`**（不用 `curvePointAtParam(last)` 结果以免闭点数值微差），在 `params` 末尾**追加 `last`**（此时点数与参数数均为 `nKeep + 1`，满足非周期长度规则），`periodic` 返回 `false`。返回前检查最后一个参数差 `params[params.length - 1] - params[params.length - 2]` 是否 `> 1e-12`（若末保留参数太接近 `last` 则弹掉该末保留点再追加 `last` 并保证仍 `nKeep >= 2`），保证传给 OCCT 的 `params` 严格递增且满足 `1e-12` 裕量。
- 闭周期（`closed === true && periodic === true`）：调用方传入的 `tParams` 同样是不含末端 `last` 的网格点参数（固定路径 `m = Math.max(3, intervals)`，`k = 0..m-1`）。同样做相邻去重 + 弹出与首点距离 `< tolUV` 的末点；要求剩余不同点数 `nKeep >= 3`（不足则抛 `E_EDGE_ON_DEGENERATE`）。UV **不**追加首点，`params` 末尾**追加 `last`**（点数 `nKeep`、参数数 `nKeep + 1`，精确匹配周期 `n+1` 规则；参数域跨度精确等于 `last - first`），`periodic` 返回 `true`。
- 统一返回 `intervalCount = params.length - 1`（开边等于保留点数减 1、闭非周期等于去重后网格点数、闭周期等于去重后网格点数），供 `EdgeOnPrecision.effectiveSamples` 如实反映实际使用的参数区间数。去重只做「点与参数成对丢弃」，因此 `params` 子序列天然保持严格递增（上述闭合追加检查再兜住末尾区间裕量）。

### 7.3 `wire-on.ts` 默认原生 pcurve 路径（Shape 输入、`adaptive:false`）

- 导入与死代码清理：`wire-on.ts` 删除 `sampleEdgeAsHostUV` import（`:20`），新增常量 `const PCURVE_UV_TOL = 1e-7`（UV 量纲点距容差，与用户的 3D `tol` 彻底解耦——用户 `tol:1` 的既有测试用例不会把 UV 点判为过近）。删除仅被旧 3D 路径使用的私有 `dedupeAdjacent`（`:116-122`），文件头注释更新为「XY 读作 UV → 原生 UV 域插值建 pcurve 边」。`geometry2d/bridge/on-surface.ts` 与 `on-surface.test.ts` 保持原样不动（`sketchOnSurface` 等仍使用它们）。
- 退化预检 `assertMappedEdgeNotDegenerate(api, raw, hostFace, edge, edgeIndex)`：取参数域相对位置 `[0, 0.25, 0.5, 0.75, 1]` 五个点的 `raw.curvePointAtParam(edge, t)`，将 `(p.x, p.y)` 代入 `api.pointOnSurface(hostFace, p.x, p.y)` 得理想映射点，若五点两两最大 3D 距离 `< 1e-9` 则抛 `E_EDGE_ON_DEGENERATE`（`hint` 说明输入边落在宿主面退化参数行/列如球面极点，或 UV 参数域无效）。预检同时检查映射后是否全部落在同一极点，建边/成环后仍由既有 `isValid`/面积用例兜底。
- `buildEdgeOnFaceMeasured` 的非自适应分支（替换原 `:136-157` 的 3D 插值建边段，后验诊断通道复用）：
  1. `const closed = raw.curveIsClosed(edge)`；若 `closed && samples < 2` 抛 `E_EDGE_ON_DEGENERATE`（保持闭边 `samples:1` 既有报错语义）。
  2. 调 `assertMappedEdgeNotDegenerate`。
  3. 在 faijs TS 先组装 UV 采样参数并调用新薄原语（`pr = raw.curveParameters(edge)`，`m = closed && periodicProp ? Math.max(3, samples) : samples`，`tParams = Array.from({ length: closed ? m : m + 1 }, (_, k) => pr.first + (pr.last - pr.first) * (k / m))`，其中 `periodicProp = closed && raw.curveIsPeriodic(edge)`；闭边已确认 `samples >= 2`）：`const s = assembleEdgeUVSamples(raw, edge as never, tParams, closed, periodicProp, PCURVE_UV_TOL)`；随后 `const handle = raw.interpolateUVCurveOnSurface(hostFace as never, s.uvPoints, { params: s.params, periodic: s.periodic, tolerance: PCURVE_UV_TOL }) as unknown as BrepHandle`。`effectiveSamples = s.intervalCount`（即 `s.params.length - 1`）。`assertMappedEdgeNotDegenerate` 内的理想点也统一用 `raw.pointOnSurface(hostFace as never, p.x, p.y)`（返回 `{x,y,z}`）求 3D 坐标后做两两距离比较。
  4. 后验精度测量修复漏测：`measureBuiltEdgeOnPrecision` 的 `projectPointOnEdge` 失败分支（`wire-on.ts:230-234`）改为 `unmeasuredCount++` 后继续统计其它点（不再静默 `continue` 当成功），返回 `{ maxUvDeviation, max3dDeviation, unmeasuredCount }`（`max3dDeviation` 仍报告已测点中的最大偏差；理想点用 `raw.pointOnSurface` 计算，最近点距离由 `projectPointOnEdge` 返回对象的 `.point` 与理想点做 `Math.hypot` 得到）。`toleranceExceeded = max3dDeviation > tol || unmeasuredCount > 0`——测不到的点绝不等同于零误差。
  5. `precision` 对象带全 7 个字段（含 `unmeasuredCount` 与最终 `effectiveSamples`）。`toleranceExceeded` 时构造 `details`（含既有字段并增 `unmeasuredCount`）与 `msg`（`unmeasuredCount > 0` 时附加 `, ${unmeasuredCount} sample point(s) failed projection`）：`strictTolerance` 为 true 时先 `raw.release(handle as never)` 释放尚未组装进产物的边句柄再抛 `E_WIREON_TOLERANCE_EXCEEDED`，否则 `reportRuntimeNotice` 发 `W_WIREON_TOLERANCE_EXCEEDED`（保持 `{ code, severity:'warn', details:{ wireOn: details } }` 载荷）并返回 `{ handle, precision }`。`hint` 改为 `'增大 samples、开启 adaptive:true 或放宽 tol，或检查输入边映射后的 UV 是否落在宿主面有效参数域；或去掉 strictTolerance 以仅告警。'`（删除「改用原生 pcurve 贴合（中期方案）」字样）。
- `buildWireOnFace`（`:252-266`）主流程不变（逐边 `buildEdgeOnFaceMeasured` → `api.makeWire(built)` → `fixWireOnFaceBrep(wire, hostFace)`）：仅在外层加异常回收——记录已成功创建的中间边句柄列表 `builtSoFar`，第 `k` 条抛错时在 `catch (err)` 中对 `builtSoFar` 里尚未组装进 wire 的句柄逐个调 `raw.release(h as never)` 回收（释放前用 `raw.isNull` 或有效性保护确认句柄仍有效，避免二次释放异常），随后原样 `throw err` 抛出主异常，成功返回的 wire 句柄照常归结果产物。`orientOnHostCenter`、`makeFaceOnSurface`、`addHolesInFace` 保持原逻辑。

### 7.4 `edgeOn` UV 点列输入与 `periodic` 分支

- 分发判定：在 `edgeOnBrep` 中先 `const host = requireSingleHostFace(hostFace, 'edgeOn')`，再用 `isUvPointInput(edges)` 判断：`Array.isArray(edges) && edges.length > 0 && Array.isArray(edges[0])` 即进入 UV 点列分支 `edgeOnUvPoints(host, edges as unknown[], opts)`。这样即使点列里含结构非法的 `[0,0,0]` 或只有 1 个点 `[[0,0]]` 也会进入 UV 分支报专属错误，而不是掉进 Shape 分支报「不是 Shape」；空数组 `[]` 与以 Shape 开头的数组走原 Shape 分支（混合 `[Shape, [u,v]]` 在原分支报 `E_EDGEON_INPUT_NOT_EDGE` / `E_EDGEON_NO_BREP`）。
- `edgeOnUvPoints` 流程：
  1. 调 `resolveSamplesAndTol(opts)` 统一完成全部选项的类型/范围合法性校验（非法 `samples:0`、`periodic:'yes'`、`adaptive:'yes'` 等在两种输入下行为一致）。
  2. 若 `opts?.adaptive === true` 抛 `E_WIREON_BAD_ADAPTIVE`（hint 说明自适应只对 Shape 输入生效，UV 点列插值本身精确过点）。
  3. 校验点列：`periodic = opts?.periodic === true`；点数 `>= (periodic ? 3 : 2)`；每个元素是长度恰为 2 的数组且两个分量均为有限 `number`；若 `periodic` 且末点与首点 UV 距离 `< PCURVE_UV_TOL`，同样拒绝。任一失败抛 `E_EDGEON_BAD_UV_POINTS`（错误码与既有 `E_EDGEON_INPUT_NOT_EDGE` 命名风格一致，`hint` 分别写明非周期至少 2 点、周期至少 3 点且不重复首点、`[u,v]` 长度 2）。
  4. `built = raw.interpolateUVCurveOnSurface(hostFace, uvPoints, { periodic, tolerance: PCURVE_UV_TOL })`（C++ 若抛插值失败异常，TS 捕获非 `FaijsError` 的内核异常并包装为 `E_EDGEON_UV_BUILD_FAILED` 附原始 message 后抛出）；返回包装与 `edgeOnBrep` 单边既有写法逐字一致：`fromBrepCurve(solidToShape(api, built as unknown as BrepHandle), { solid: built as unknown as BrepHandle })`。UV 点列结果不做空间投影、不发 `tol` 偏差告警。
- **非有限数的双层错误码契约（`GOTCHA:`）**：通过公开 `cad.edgeOn`（`defineOp` 包装）传入 `[[0,0],[NaN,1]]` 时，`define-op.ts:652-660` 的全局 `findNonFinite` 门禁先于 op 实现抛 `E_ARGS_NOT_FINITE`——这是保护 OCCT 内核不挂死的既定门禁，不绕过、不改写为 `E_EDGEON_BAD_UV_POINTS`。测试据此断言：公开 op 传 NaN/Infinity 抛 `E_ARGS_NOT_FINITE`；长度非 2 的数组、点数不足、周期首尾重复点抛 `E_EDGEON_BAD_UV_POINTS`；`periodic:'yes'` 抛 `E_WIREON_BAD_PERIODIC`；UV 点列传 `adaptive:true` 抛 `E_WIREON_BAD_ADAPTIVE`。

### 7.5 `faceOn` compound 输入展开

- `collectInputFaces(input: Shape, index: number): BrepHandle[]` 递归展开（禁止直接对 compound 调 `api.getSubShapes(fh,'face')` 了事，因为那会连带把 compound 里混入的 solid/shell 内部面也抽出来，绕过对 box 的拒绝语义）：
  - `shapeType` 为 `'face'` → 返回 `[fh]`。
  - `shapeType` 为 `'compound'` → 调 `raw.iterShapes(fh)`（已核实其实现用 `TopoDS_Iterator`，只返回直接子项句柄，`kernel.cpp:3977-3987`）。直接子项为空时抛 `E_FACEON_INPUT_NOT_FACE`；否则对每个直接子句柄递归调用展开函数（子项若是 solid/shell/wire/edge/vertex 会命中下一条拒绝规则）。递归内部对来自 `iterShapes` 的临时非 face 中间 compound 句柄，在取完其子面句柄后调 `raw.release(childHandle)` 释放（子面句柄本身保留给后续建边使用，与现有 `getSubShapes` 返回句柄在 `wire-on.ts` 中的使用方式一致；输入参数自身的句柄不释放）。
  - 其它类型（含 solid box、shell）或空 face compound → 抛 `E_FACEON_INPUT_NOT_FACE`（`hint: 'faceOn 的输入必须是 face（或由 face 组成的 compound，例如复合文字轮廓）；实体/壳请先取面。'`）。
- `faceOnBrep` 主循环改为对 `list.flatMap((s, i) => collectInputFaces(s, i))` 展开后的 face 句柄列表逐项执行现有 `outerWire → buildWireOnFace → fixWireOnFaceBrep → makeFaceOnSurface → addHolesInFace → orientOnHostCenter` 流程。输出包装不变：`built.length === 1` 返回单面，否则 `makeCompound` 返回 Compound。传 box 抛 `E_FACEON_INPUT_NOT_FACE` 的既有测试断言保持通过（hint 文本更新不影响错误码断言）。

### 7.6 `EdgeOnOptions.adaptive` 与 `maxSamples`（UV pcurve 自适应）

1. 三处 `defineOp` 统一同步元数据（因三处共用 `EdgeOnOptions` 接口，`argKeys`/`schema`/JSDoc 必须完全对齐）：
   - `edgeOn`（`wire-on.ts:385-395`）、`wireOn`（`:417-427`）、`faceOn`（`:456-467`）的 `argKeys` 统一为 `['tol', 'samples', 'strictTolerance', 'periodic', 'adaptive', 'maxSamples']`。
   - 三处 `schema` 统一为 `{ tol: 'number?', samples: 'number?', strictTolerance: 'boolean?', periodic: 'boolean?', adaptive: 'boolean?', maxSamples: 'number?' }`。
   - 三处 `paramDims` 统一为 `{ tol: 'length', samples: 'plain', maxSamples: 'plain' }`（布尔不加 `paramDims`，与 `strictTolerance` 现状一致）。
   - 三处 JSDoc 同步补齐全部 6 个 `@param options.*` 条目（其中 `periodic` 在 `wireOn`/`faceOn` 的 JSDoc 中也注明「仅 `edgeOn` UV 点列输入生效，本 op 忽略」），保证 `verify-script-face-jsdoc.ts` 不会因 schema 与 JSDoc 参数集不一致而失败。
2. `resolveSamplesAndTol` 扩展返回 `{ samples, tol, strictTolerance, periodic, adaptive, maxSamples }`：
   - 保留既有 `samples`（正整数）、`tol`（正有限数）、`strictTolerance`（布尔）校验与错误码。
   - 新增校验：`periodic !== undefined && typeof periodic !== 'boolean'` 抛 `E_WIREON_BAD_PERIODIC`；`adaptive !== undefined && typeof adaptive !== 'boolean'` 抛 `E_WIREON_BAD_ADAPTIVE`；`maxSamples` 若非正整数（`!Number.isInteger(maxSamples) || maxSamples < 1`）抛 `E_WIREON_BAD_SAMPLES`。`maxSamples` 缺省值 `Math.max(4096, samples * 256)`。
3. 自适应 UV pcurve 细分算法（`adaptive:true`，保证 `tol` 收紧时区间数单调不降）：
   - 初始网格：输入边参数域 `[pr.first, pr.last]`（`pr = api.curveParameters(edge)`）等分为 `baseIntervals` 个固定根区间，`baseIntervals = closed && periodic ? Math.max(3, Math.min(samples, maxSamples)) : Math.max(1, Math.min(samples, maxSamples))`（`closed` 且 `samples<2` 仍先按 §7.3 抛 `E_EDGE_ON_DEGENERATE`）。后续只做区间二等分，因此固定根区间集下更严 `tol` 的叶子区间集合是宽松 `tol` 的超集，采样端点集合严格嵌套递增。
   - 候选构建 `buildAdaptiveCandidate(tList)`：从当前叶子区间生成**不含闭合末端 `last`** 的参数列表 `tParams`（把叶子区间集去重排序后取各区间左端点 `ta`，开边另加最右区间右端点 `tb`——开边 `tParams` 长度恰为叶子数 `+1`，闭边 `tParams` 长度恰为叶子数），直接调 §7.2.3 的同一纯 TS 函数 `s = assembleEdgeUVSamples(raw, edge, tParams, closed, periodic, PCURVE_UV_TOL)`（UV 平面连续、不做取模回绕，去重与闭合/周期参数收尾完全复用一份实现），再调 `raw.interpolateUVCurveOnSurface(hostFace, s.uvPoints, { params: s.params, periodic: s.periodic, tolerance: PCURVE_UV_TOL })` 生成候选 pcurve 边 `candidate`，同时记录 `candidateIntervals = s.intervalCount`。
   - 误差评估：对每个当前叶子区间 `[ta, tb]` 的 3 个固定内部相对位置 `r ∈ {0.25, 0.5, 0.75}`（绝对参数 `t = ta + (tb-ta)*r`），计算输入曲线上点 `p = raw.curvePointAtParam(edge, t)`（`{x,y,z}`），理想映射点 `ideal = raw.pointOnSurface(hostFace, p.x, p.y)`，调 `const prj = raw.projectPointOnEdge(candidate, ideal)` 后取 `d3 = Math.hypot(prj.point.x - ideal.x, prj.point.y - ideal.y, prj.point.z - ideal.z)`（已核实 `projectPointOnEdge` TS 包装返回 `{ point, tangent, parameter }` 对象而非标量距离）；**必须测插值曲线内部位置而不是插值节点本身**（UV 插值在节点处精确过点，只测节点会假收敛），投影抛错记该测试点误差为 `Infinity`。
   - 迭代与句柄回收：所有当前叶子区间最大测试误差 `<= 0.5*tol`（2 倍安全系数）则收敛停止；否则把误差 `> 0.5*tol`（含 `Infinity`）的区间二等分，用更新后的端点参数集构建下一轮新候选 `nextCandidate`，成功后立即 `raw.release(currentCandidate)` 释放被淘汰的旧候选句柄；循环用 `try/finally` 或局部 `try/catch` 保证未收敛提前抛错时已淘汰/未保留的候选句柄全部释放。当叶子区间总数达到 `maxSamples` 仍未达 `0.5*tol` 时停止细分，保留当前 `candidate` 进入最终全量后验，不谎报收敛。
   - 最终复核与输出：`effectiveSamples` 填最终选中候选的 `s.intervalCount`（即最终候选 pcurve 实际使用的参数区间数，去重后可能与叶子区间数略有差异，如实反映建成曲线）；随后调与默认路径完全相同的 `measureBuiltEdgeOnPrecision`（含 `unmeasuredCount`）做全量复核，按 `max3dDeviation > tol || unmeasuredCount > 0` 走 §7.3 的超差告警/抛错与句柄处理。数学性质：固定根区间 + 纯二等分 + 分裂阈值 `0.5*tol` 随 `tol` 减小单调收紧，故 `effectiveSamples` 随 `tol` 收紧单调不降。

### 7.7 `FaceOnSurfaceOptions.adaptivePcurve`（作用于 `faceOnSurface`，默认行为不变）

TS 改动点（`packages/core/src/api/surface-face/index.ts`）：

1. `FaceOnSurfaceOptions` 增加 `adaptivePcurve?: boolean`（默认 `false`）。语义：仅作用于 `pcurveMode === 'project'` 路径——把 `projectWireOnHost`（`:116-142`）的固定 `n = 64` 等分重投影改为按 3D 重投影插值曲线相对理想重投影曲线偏差的嵌套二分自适应加密；当 `adaptivePcurve` 为 `true` 时，`project` 失败后的回退行为与现有 `W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK` 保持一致（`adaptivePcurve:true` 但自适应到上限仍超 `tol` 时不静默回退掩盖误差：抛出 `faceOnSurfaceBuildFailed` 错误，因为用户显式要求了自适应精度；`adaptivePcurve:false` 保持现有 try/catch 回退行为一行不变）。
2. 同步 `normalizeFaceOnSurfaceOptions`（`:156-174`）：
   - 返回类型与默认对象加 `adaptivePcurve: false`；
   - 白名单循环放行 `k === 'adaptivePcurve'`，错误 hint 文本更新为 `'faceOnSurface 只支持 holes / orientation / tol / pcurveMode / adaptivePcurve。'`；
   - 类型校验：`rec.adaptivePcurve !== undefined && typeof rec.adaptivePcurve !== 'boolean'` 时抛 `E_FACEONSURFACE_BAD_OPTIONS`。
3. 同步 `faceOnSurface` `defineOp`（`:420-429`）：`argKeys` 改为 `['holes', 'orientation', 'tol', 'pcurveMode', 'adaptivePcurve']`（该 op 原本无 `schema` 字段，保持原结构只扩 `argKeys` 与 JSDoc `@param options.adaptivePcurve`）。
4. 自适应投影实现（`projectWireOnHostAdaptive`）：
   - 对输入 3D wire 每条边取 `{ first, last } = raw.curveParameters(eh)` 参数区间，初始 64 区间；每轮把当前采样参数点 `t_i` 先取 `p = raw.curvePointAtParam(eh, t_i)`（`{x,y,z}`），调 `uv = raw.uvFromPoint(hostFace, p)`（签名 `uvFromPoint(face, point: {x,y,z})` 返回 `{u, v}`）映射到宿主 UV，再重投影回曲面点 `q = raw.pointOnSurface(hostFace, uv.u, uv.v)`（返回 `{x,y,z}` 对象；周期 unwrap 沿用既有 `periodU` 规则处理 U 跨周期跳变），`q` 本身就是 `{x,y,z}` 的 `Vec3` 对象，连同未跨周期跳变修正前的基线点一起收集为 `Vec3[]`，直接传给 `raw.interpolatePoints(qList)`（`interpolatePoints(points: Vec3[], periodic = false)`，`index.ts:2488`）构建候选插值边 `candidateEdge`；
   - 评估误差：对每条当前叶子区间的 3 个固定内部测试参数位置 `t`，计算「理想重投影点 `ideal`（`raw.pointOnSurface(hostFace, uv.u, uv.v)` 的 `{x,y,z}`）」到候选插值边的最近距离：`const prj = raw.projectPointOnEdge(candidateEdge, ideal); const d3 = Math.hypot(prj.point.x - ideal.x, prj.point.y - ideal.y, prj.point.z - ideal.z);`（不直接使用 `projectPointOnEdge` 返回值当标量，它是 `{point, tangent, parameter}` 对象），而不是只测插值节点本身（插值节点由 `pointOnSurface` 生成，本身到面距离恒为 0，测节点会假收敛）；
   - 分裂超 `0.5*opts.tol` 的区间（投影失败点误差视为 Infinity 同样分裂），直到最大测试误差 `<= opts.tol` 或区间数达到上限（固定 `maxAdaptiveIntervals = 16384` 常量，测试可覆盖高曲率曲面）；随后按原路径 `fixWireOnFaceBrep` + `makeFaceOnSurface` 建面。
   - `fitTol` 调整（`:272`）：`adaptivePcurve === true` 时 `fitTol = opts.tol`（让用户收紧 `tol` 真正约束贴面距离，不再被 `max(tol,1e-4)` 下限卡住）；`adaptivePcurve !== true` 时仍为 `Math.max(opts.tol, 1e-4)`，保证默认行为完全不变。由于 `wireFitMetrics` 自身有固定采样段数（16 段），自适应模式对建面后的最终边另做一次独立测试点偏差复核（`want` 复核点集与细分测试点不重合，例如局部相对位置 `0.13, 0.37, 0.89`），最大复核偏差写入诊断或在超 `tol` 时报错，保证验收不是「自测自节点」。

### 7.8 WP2 依赖、生成物、文档与测试要点

- **occt-wasm 依赖与分类台账（5.33.0 已交付方法 + 后续请求分开登记）**：
  - 14 个请求的 `OcctKernel` 薄方法（完整清单与签名见 §11.1）中，`occt-wasm 5.33.0` 已交付 5 个（`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`），其余 9 个（`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 4 方法、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`）尚未交付，不能预先写成可用 API。`5.33.0` 还独立包含 `closestPoints`（不属于本方案）。已交付部分已在 commit `e2eb8e30` 中随 `occt-wasm ^5.33.0` 升级登记：分类台账当前共 247 个方法（含这 5 个与 `closestPoints`）。
  - 在 `docs/analysis/2026-12-18-occt-smlib-api-classification.json` 的 `occt` 数组中，当前只登记 `5.33.0` 真实存在的方法（已交付的 5 个 + `closestPoints`）；后续 9 个方法等上游交付后再各自补 `{"name": "<方法名>", "category": "occt-only"}` 条目（分类台账类别 `occt-only` 指仅 OCCT 引擎有、与 `occt-wasm` 内部 `category` 字段无关）。必须先登记，否则 `npm run gen:engine-namespaces` 会在缺分类条目时报错（`gen-engine-namespaces.ts:129-138`）。
  - 顺序执行：`npm run gen:engine-namespaces`（重生成 `packages/core/src/api/engine-namespaces.generated.ts`；当前 5.33.0 的 247 个方法进入 `occt` 引擎命名空间，**不进入 `cad` 命名空间**）、`npm run scan:occt-ops`（重生成 `packages/core/src/api/surface/occt-op-coverage.json`，未作为 op 暴露的方法 `coverage: []`）、`node scripts/api-surface-snapshot.mjs --write`（更新 `scripts/api-surface-snapshot.json` 以覆盖 `UvPoint` 导出与 `EdgeOnOptions` 字段扩展）、`npx tsx packages/core/scripts/gen-api-dts.ts`（重生成 `api.d.ts`）、`npm run gen-ops-api-inventory` 与 `npm run gen:surface`。当前升级结果已随 `e2eb8e30` 同步：`engine-namespaces.generated.ts`、`occt-op-coverage.json`、`engine-namespaces.test.ts` 与分类台账。
  - 外部依赖版本更新用 npm 安装器而非手改 JSON：已在 `faijs` 侧将 `occt-wasm` 依赖与根 `overrides.occt-wasm` 同步到 `^5.33.0` 并刷新 `package-lock.json`（commit `e2eb8e30`）；faijs 自身家族版本号不动，无需跑 `set-version`（只有家族版本升级才用 `npm run set-version`）。安装后用 `node scripts/check-lockstep.mjs` 验证 lockstep 不受影响。
- **接口文档同步**：更新 `docs/api-contract.md` §20.7（当前在 `:1215-1217`）与 `docs/api-contract.zh.md` 对应段、`docs/api-contract.i18n.yaml`：写清 XY 读作 UV → 原生 UV 域 `Geom2dAPI_Interpolate` → `BRepBuilderAPI_MakeEdge(pcurve, surface)` + `BuildCurves3d(1e-7)` 的当前路径、`samples` 为区间数（默认 20）、`edgeOn` 支持 UV 点列与 `periodic`（仅 Shape 输入生效的选项表）、`faceOn` 支持 face compound 展开（solid 仍拒绝）、`adaptive`/`maxSamples`/`adaptivePcurve` 语义与 `unmeasuredCount` 超差判定。改后跑 `npx tsx scripts/verify-translation-pairing.ts --write` 刷新配对记录，再跑 `npm run doc-sync`。
- **测试断言策略**：`packages/core/test/api/wire-on.test.ts` 既有 12 个用例保持全绿（其阈值如 `<1e-5`、`tol:1e-4`、`tol:1e-9` 拒绝/`tol:1` 通过、极点 `E_EDGE_ON_DEGENERATE`、柱面跨缝与球面闭合端点 `<1e-6`、box 抛 `E_FACEON_INPUT_NOT_FACE` 按原断言验证；若某阈值因弧长采样分布变化需要复核，先用实测偏差评估再决定收紧，绝不通过放宽断言掩盖误差）。新增更严断言与场景见 §12.3 测试矩阵。

## 8. WP3：周期、高阶、有理 NURBS `segmentBSplineSurface`

### 8.1 设计选择与改动点

- 非周期输入（`periodicU !== true && periodicV !== true`）：**继续走现有 JS `segmentSurfaceData`**（`nurbs-surface.ts:355`），一行不改算法，现有全部非周期分段测试与结果保持逐字节/逐数值一致。
- 周期输入（`periodicU === true || periodicV === true`）：不再抛 `E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC`。改为在 faijs TS 编排 3 个既有/薄封装 OCCT 原语：先用既有 `raw.nurbsSurface(input)` 从输入 `NurbsSurfaceOptions` 精确建立周期母面句柄 → 调新薄方法 `raw.bsplineSurfaceNotPeriodic(motherFace)` 得到非周期展开面 → 在 TS 用既有 `raw.uvBounds` 读取母面参数域并完成区间校验与裕量夹紧（越界在 TS 抛结构化 `E_SURFACE_SEGMENT_RANGE`）→ 调新薄方法 `raw.bsplineSurfaceSegment(npFace, u0, u1, v0, v1)` 得到裁剪后的非周期段面 → 用既有 `raw.surfaceData(segFace)` 读取标准 `SurfaceData`/`NurbsSurfaceData` 结构 → 立即 `raw.release` 释放上述 3 个临时面句柄 → 在 TS 把 `NurbsSurfaceData` 转成 `NurbsSurfaceOptions`（`periodicU/V: false`）后复用既有 `nurbsSurfaceBrep(opts)`（`nurbs-surface.ts:505`）生成最终返回 `Shape`。
- C++ 两个薄方法各自只封装一个 `Geom_BSplineSurface` 原生操作（`SetNotPeriodic` 或 `Segment`）并用 `BRepBuilderAPI_MakeFace` 包成面句柄返回；NURBS 数据进出与周期分段流程编排全部走库内既有 `nurbsSurface` / `surfaceData` / `NurbsSurfaceData` 通道加 faijs TS 组装（不在 `occt-wasm` 里做 NURBS 多数组重拼构造，也不在 faijs 里手写周期控制点复制规则）。
- 为什么不采用「手工平移复制首尾 `degree` 行/列控制点再扩节点」的 JS 简化法：周期 B-spline 的控制点重复数取决于重节点跨度与周期 knot 结构，非均匀周期节点下首尾直接按 `degree` 行复制容易错；OCCT 原生 `Geom_BSplineSurface::SetNotPeriodic()` 使用内核自身一致的周期展开算法，精确保持曲面几何与参数化，可靠性高得多。

### 8.2 两个 `SetNotPeriodic`/`Segment` 薄方法与 faijs TS 数据转换

#### 8.2.1 `occt-wasm` 两个薄方法（各封装一个 `Geom_BSplineSurface` 操作）

| 新薄方法 | 参数（`FacadeParam`） | `return_type` / TS 返回 | `category` | 扁平槽位数 | 内联 `setup_code` 封装的 OCCT 调用 |
|---|---|---|---|---|---|
| `bsplineSurfaceNotPeriodic` | `faceId: ShapeId` | `ShapeId` → `ShapeHandle`（非周期 B-spline 面） | `construction` | 1 | `const auto& s = get(faceId);` 校验 `ShapeType() == TopAbs_FACE`；`Handle(Geom_BSplineSurface) bs = Handle(Geom_BSplineSurface)::DownCast(BRep_Tool::Surface(TopoDS::Face(s))->Copy());`（必须先 `Copy()`，不改原面共享曲面）非空检查（非 B-spline 抛 `'bsplineSurfaceNotPeriodic: face surface is not a B-spline surface'`）；`bs->SetNotPeriodic();`（OCCT 原生展开所有仍为周期的方向，非周期方向不动）；`BRepBuilderAPI_MakeFace mf(bs, Precision::Confusion());` 检查 `mf.IsDone()`；`return store(mf.Face());` |
| `bsplineSurfaceSegment` | `faceId: ShapeId, u0: Double, u1: Double, v0: Double, v1: Double` | `ShapeId` → `ShapeHandle`（裁剪后的非周期段面） | `construction` | 5 | 同上校验面与 B-spline 拷贝 `bs`；校验 4 个参数全部 `std::isfinite` 且 `u1 > u0`、`v1 > v0`（否则抛 `'bsplineSurfaceSegment: invalid segment bounds'`）；`bs->Segment(u0, u1, v0, v1);`（OCCT 精确节点插入，次数与有理权重不变、不近似；若区间超出曲面自然域 OCCT 会抛 `Standard_RangeError`，被外层 `Standard_Failure` catch 包装）；`BRepBuilderAPI_MakeFace mf(bs, Precision::Confusion());` 检查 `mf.IsDone()`；`return store(mf.Face());`（`Segment` 后 `bs->Bounds` 即 `[u0,u1,v0,v1]`，`MakeFace(bs, tol)` 默认按曲面 `Bounds` 建面，返回面的 UV 边界精确等于输入区间） |

- 两方法 `setup_code` 外层均用 `try { ... } catch (const Standard_Failure& e) { throw std::runtime_error(std::string("<方法名>: ") + (e.GetMessageString() != nullptr ? e.GetMessageString() : "OCCT failure")); }` 包装；两个方法的 C++ 方法体各自在返回前只在最后一步调用一次 `store(...)`，中间对象全在栈上，异常时零 arena 泄漏。`mf.IsDone()` 失败抛 `'...: MakeFace failed'`。
- `MethodSpec.includes`（两个方法共用同一组即可，多列无害）：`"BRep_Tool.hxx"`、`"Geom_Surface.hxx"`、`"Geom_BSplineSurface.hxx"`、`"BRepBuilderAPI_MakeFace.hxx"`、`"Precision.hxx"`、`"TopoDS.hxx"`、`"TopoDS_Face.hxx"`、`"Standard_Failure.hxx"`、`"cmath"`、`"string"`。无需任何新 `struct`、无需 `NCollection_Array2` 手工组装（`SetNotPeriodic` 与 `Segment` 直接作用于从面 `Surface` 拷贝出来的 `Geom_BSplineSurface` 对象，彻底避开「手工拼 knots/mults 数组调构造函数可能因重数不合规抛错」的坑）。
- occt-wasm TS 包装（`index.ts`）各 3 行：
  ```ts
  bsplineSurfaceNotPeriodic(face: ShapeHandle): ShapeHandle {
      return wrap("bsplineSurfaceNotPeriodic", () => handle(this.#raw.bsplineSurfaceNotPeriodic(face)));
  }

  bsplineSurfaceSegment(face: ShapeHandle, u0: number, u1: number, v0: number, v1: number): ShapeHandle {
      return wrap("bsplineSurfaceSegment", () => handle(this.#raw.bsplineSurfaceSegment(face, u0, u1, v0, v1)));
  }
  ```
  `raw-types.ts` 对应声明：`bsplineSurfaceNotPeriodic(faceId: number): number`、`bsplineSurfaceSegment(faceId: number, u0: number, u1: number, v0: number, v1: number): number`。

#### 8.2.2 faijs TS 周期分段流程与域检查（`nurbs-surface.ts` 周期分支）

在 `segmentBSplineSurfaceBrep`（`nurbs-surface.ts:501-506`）中把周期与非周期分流提前到 `normalizeSurfaceData` 之前：`if (bspline?.periodicU === true || bspline?.periodicV === true)` 进入周期分支，否则保留原有 `normalizeSurfaceData` → `segmentSurfaceData` → `surfaceDataToOptions` → `nurbsSurfaceBrep` 四步逐字不变。参数合法性校验复用现有 `normalizeSurfaceData`：给它加默认参数 `allowPeriodic = false`，仅当 `allowPeriodic === true` 时跳过 `:288-292` 的 `E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC` 抛出，其余 `degreeU/V`、`poles`、`knots`、`multiplicities`、`weights` 检查照旧复用（默认 `false` 使非周期调用方行为完全不变；周期分支校验后使用输入 `opts` 的原始紧凑 `knotsU/multiplicitiesU/knotsV/multiplicitiesV` 组装 `NurbsSurfaceInput`，不使用为 Böhm 展开的数组）。周期分支内部函数签名：`segmentPeriodicSurfaceDataToOptions(opts: NurbsSurfaceOptions, u0: number, u1: number, v0: number, v1: number): NurbsSurfaceOptions`：

1. **构造周期母面（纯 TS 组装 `NurbsSurfaceInput`）**：
   ```ts
   const nurbsInput = {
     degreeU: opts.degreeU,
     degreeV: opts.degreeV,
     poles: opts.poles.map((row) => row.map(([x, y, z]) => ({ x, y, z }))),
     ...(opts.weights !== undefined ? { weights: opts.weights.map((row) => Array.from(row)) } : {}),
     knotsU: Array.from(opts.knotsU),
     knotsV: Array.from(opts.knotsV),
     multiplicitiesU: Array.from(opts.multiplicitiesU),
     multiplicitiesV: Array.from(opts.multiplicitiesV),
     periodicU: opts.periodicU === true,
     periodicV: opts.periodicV === true,
   }
   ```
   用 `const mark = raw.checkpoint()`（在创建 `motherFace` 之前记录）开启临时作用域，或显式逐个句柄释放（采用显式释放 + `try/finally` 列表收集 `tmpFaces` 逐个 `raw.release` 更直观，释放前确认句柄非空且未释放过，避免重复释放）。`motherFace = raw.nurbsSurface(nurbsInput)` 返回的即周期 B-spline 面 `ShapeHandle`。
2. **母面基础参数域与区间校验（纯 TS 读既有 `uvBounds`，域口径与 `SetNotPeriodic` 后域一致）**：`const mb = raw.uvBounds(motherFace)`（`[uMin, uMax, vMin, vMax]`，底层 `BRepAdaptor_Surface` 对周期面给出的基础周期参数域与 `SetNotPeriodic()` 保持的参数化一致）。复用 `nurbs-surface.ts` 现有 `checkRange`（`:370-382`）同款判定规则：先检查 `u1 > u0`、`v1 > v0`（含 `first`/`last` 有限数），再检查区间是否超出 `[min, max]` 的浮点裕量 `spanTol = 1e-9 * Math.max(1, max - min)`，越界抛 **`E_SURFACE_SEGMENT_RANGE`**，`details` 严格为 `{ axis: 'u' | 'v', first, last, domainMin: min, domainMax: max }`（与 `nurbs-surface.ts:378` 完全一致，错误 message 沿用 `segmentBSplineSurface <axis> range [...] is invalid or outside domain [...]` 模板）；通过后用 `[Math.max(min, first), Math.min(max, last)]` 夹紧得到 `[cu0, cu1]`、`[cv0, cv1]`。域限制与 JSDoc 一致：`u0..u1` 须落在母面基础周期域 `[uMin, uMax]` 内，跨周期缝的更长区间由调用方拆成两段分别裁剪（`SetNotPeriodic` 后基础域外虽是同一曲面的延拓，但本接口契约限定在基础参数域内，与非周期分支域语义统一）。
3. **非周期展开与裁剪**：`npFace = raw.bsplineSurfaceNotPeriodic(motherFace)`；`segFace = raw.bsplineSurfaceSegment(npFace, cu0, cu1, cv0, cv1)`。若这两个薄方法在 C++ 层抛异常（理论上区间已通过 TS 预检，不会触发域错误），捕获后包装为 `faijsError('E_SURFACE_SEGMENT_FAILED', 'segmentBSplineSurface periodic kernel operation failed: <原始 message>', { hint: '周期 NURBS 面去周期或区间裁剪失败，请检查输入曲面数据与区间。', cause: err, details: { causeMessage } })`（`E_SURFACE_SEGMENT_FAILED` 是本文件 `:422`、`:450` 已使用的同族分段失败错误码；`raw.release` 仍在 `finally` 执行）。
4. **读回标准 `NurbsSurfaceData` 并转换**：
   ```ts
   const sd = raw.surfaceData(segFace)
   if (sd.kind !== 'bspline') throw faijsError('E_SURFACE_SEGMENT_FAILED', 'segmented periodic surface is not a bspline surface')
   const ns = sd.bspline
   ```
   `ns` 是 `NurbsSurfaceData`（已核实字段：`poles: Vec3[][]`（`ns.poles[i][j]` 是 `{x,y,z}` 对象，顺序 `i` 沿 U、`j` 沿 V，与 faijs `NurbsSurfaceOptions.poles` 完全一致，无需按 `i*nbPolesV+j` 手工展开）、`knotsU/knotsV`、`multiplicitiesU/multiplicitiesV` 已是 `number[]`、`weights?: number[][]` 仅在有理面时存在、`periodicU`/`periodicV` 在此为 `false`）。组装 `NurbsSurfaceOptions`：
   ```ts
   const outOptions: NurbsSurfaceOptions = {
     degreeU: ns.degreeU,
     degreeV: ns.degreeV,
     poles: ns.poles.map((row) => row.map((p): [number, number, number] => [p.x, p.y, p.z])),
     knotsU: ns.knotsU,
     knotsV: ns.knotsV,
     multiplicitiesU: ns.multiplicitiesU,
     multiplicitiesV: ns.multiplicitiesV,
     ...(ns.weights !== undefined ? { weights: ns.weights } : {}),
     periodicU: false,
     periodicV: false,
   }
   ```
   非有理面 `ns.weights` 为 `undefined` 因此输出省略 `weights`（与 `NurbsSurfaceOptions` 契约一致，不塞全 1 数组）。可选轻量自检：确认 `outOptions.poles.length` 与 `knotsU/multiplicitiesU` 满足节点数关系（`sum(mults) == nbPoles + degree + 1`），`Segment` 与 `SetNotPeriodic` 天然保证成立。
5. **句柄回收与最终建面**：在 `finally` 中按逆创建顺序 `raw.release` 掉 `segFace`、`npFace`、`motherFace`（用局部数组保存已成功创建的临时面句柄，只释放已创建且未释放的项，确保中途抛错也无泄漏）。**必须在释放临时面句柄之后**再调用既有 `nurbsSurfaceBrep(outOptions)` 生成最终 `Shape`（返回句柄由 `nurbsSurfaceBrep` 内部创建，绝不在临时句柄释放列表中）。
- 验收性质：`SetNotPeriodic` 与 `Segment` 都是精确几何操作且保持参数化（`SetNotPeriodic` 在原参数值处求值不变，`Segment` 只做节点插入），因此子面在 `[cu0,cu1]×[cv0,cv1]` 内任意 `(u,v)` 处的求值与周期母面在同一 `(u,v)` 处的求值差 `< 1e-9 mm`。测试用 `raw.pointOnSurface(motherFace, u, v)`（测试内部自建母面句柄或直接用 `nurbsSurfaceBrep` 构建的输入周期面句柄调 `raw.pointOnSurface`）与子面结果在 20×20 网格 `(u,v)` 上逐点比对距离 `< 1e-9` 验证参数化保持。
- JSDoc 更新：删除 `nurbs-surface.ts:516` 的「当前不支持周期面（抛 ...）」句子，改为说明周期面经内核 `SetNotPeriodic` 展开并 `Segment` 为非周期子面（返回面 `periodicU/V` 为 false），`u0..u1`、`v0..v1` 须落在母面基础参数域内（与既有域限制一致），非周期面行为不变。同步重跑生成器与 `npm run doc-sync`。

## 9. WP4：`compareStepFiles`/`compareStepBuffers` 的 `bboxPrecision` 与 `topologyShapeMatch`

### 9.1 `bboxPrecision`（默认 `'precise'`，默认结果零变化）

- `packages/core/src/step/step-compare.ts` 的 `CompareOptions`（`:37` 起）增加：

```ts
/**
 * 包围盒计算精度模式：
 * - 'precise'（默认）：BRepBndLib 精确极值（occt-wasm getBoundingBox precise:true，useTriangulation:false），与既有行为一致；
 * - 'loose'：BRepBndLib::Add 快速保守包围盒（occt-wasm getBoundingBox precise:false），未网格化 B-spline 大模型更快但包围盒偏大。
 */
bboxPrecision?: 'precise' | 'loose'
```

- 新增内部辅助函数 `compareBBox(kernel: OcctKernel, shape: ShapeHandle, bboxPrecision: 'precise' | 'loose'): BrepBoundingBox`：`kernel.getBoundingBox(shape, { precise: bboxPrecision === 'precise', useTriangulation: false })`（该方法签名已在 `occt-wasm/ts/src/index.ts:2122-2132` 核实存在，`OcctKernel` 类型就是 `'occt-wasm'` 的类，`step-compare.ts` 第 27 行已 import）。注意 native 注入的 `OcctKernel` 实例是同一个类实例，TS 层 `getBoundingBox(shape, options)` 包装最终调 `#raw.getBoundingBox(shape, useTriangulation)` 或 `#raw.getBoundingBoxLoose(...)`，二者都是既有原生方法，**native 无需为此新增 facade 方法**（现有 `native-transport.generated.ts` 已有 `getBoundingBox` 和 `getBoundingBoxLoose` 分支，已核实）。
- 把 `step-compare.ts` 中所有 `kernel.getBoundingBox(...)` 调用点（`:639`、`:930`、`:1356`、`:1661`、`:1672`、`:1682`、`:1704`、`:1709`、`:1835`、`:1850`、`:1943-1944` 等）统一改走 `compareBBox`（或传入带 `bboxPrecision` 的上下文参数，避免全局变量），确保主 bbox 对比、solid fingerprint bbox（`:930`）与 canonical pose 对齐 bbox 使用同一种精度口径，不混用。`bboxPrecision` 未传时 `precise:true, useTriangulation:false` 与原来 `getBoundingBox(shape)` 默认行为（`BoundingBoxOptions` 默认 `precise:true`）需核对 `ts/src/index.ts:2125-2131` 的 `useTriangulation` 默认值——若原默认 `useTriangulation` 非 false，则 `'precise'` 模式显式传 `{ precise: true, useTriangulation: <与原默认一致的值> }` 以严格保持默认结果不变（实施时读 `ts/src/index.ts:2125-2132` 两行确认默认布尔值后写死该默认值，保证 `bboxPrecision` 缺省与基线逐数值一致）。
- `bboxBypassedByBoolean`（`:2626-2637`）保留原逻辑；`details` 中硬编码文案 `'bbox bypass: precise bbox diff ...'` 改为带精度模式名 `` `bbox bypass: ${bboxPrecision} bbox diff ...` ``（默认 `'precise'` 时字符串保持原样，现有快照不破）。`compareOptions` 返回对象（`:2681-2690`）增加 `bboxPrecision` 字段（若 `StepCompareResult['compareOptions']` 类型是显式字面量 interface，同步加 `bboxPrecision?: 'precise'|'loose'` 可选字段或必填并更新构造处——查 `StepCompareResult` 定义同步类型，建议可选字段避免外部构造对象报错）。
- 非法值校验：`bboxPrecision` 传入非 `'precise'/'loose'` 时抛 `FaijsError('E_COMPARE_BAD_BBOX_PRECISION', ...)`（含 hint）。

### 9.2 `topologyShapeMatch`：诚实的拓扑结构指纹（不把直方图吹成图同构）

- `CompareOptions` 增加：

```ts
/**
 * 拓扑结构形状匹配模式：
 * - 'off'（默认）：不计算、不改变报告与 equivalent；
 * - 'report'：计算并写入 result.topologyShape，不改变 equivalent 或 failedChecks；
 * - 'gate'：计算并纳入门禁——当 topologyShape.match 为 false 时 equivalent=false 且 failedChecks 含 'topologyShape'（不受 bboxBypassedByBoolean 影响）。
 */
topologyShapeMatch?: 'off' | 'report' | 'gate'
```

- `StepCompareResult` 增加可选字段 `topologyShape?: TopologyShapeMatchResult`；`compareOptions` 增加可选 `topologyShapeMatch?: 'off' | 'report' | 'gate'`。

```ts
export interface TopologyShapeMatchResult {
  mode: 'report' | 'gate'
  /** 两侧指纹与 WL 精炼色多重集是否一致。 */
  match: boolean
  /** 固定算法版本标识，方便复现。 */
  algorithm: 'brep-incidence-wl-v1'
  fingerprintA: TopologyStructureFingerprint
  fingerprintB: TopologyStructureFingerprint
  /** match=false 时给出首个不一致的维度名（确定性顺序）。 */
  firstMismatch?: 'counts' | 'faceSurfaceHistogram' | 'edgeCurveHistogram' | 'edgeFaceValenceHistogram' | 'faceWireCountHistogram' | 'wlColorMultisets'
  differences: string[]
}

export interface TopologyStructureFingerprint {
  counts: { solids: number; shells: number; faces: number; edges: number; vertices: number; wires: number }
  faceSurfaceHistogram: Record<string, number>          // key 为 surfaceType 字符串，排序遍历保证稳定
  edgeCurveHistogram: Record<string, number>            // curveType 字符串直方图
  edgeFaceValenceHistogram: Record<string, number>      // key 为边相邻面个数（如 '1','2','3'）→ 边数（用 getSubShapes/edgeToFaceMap/ancestorsIndexed）
  faceWireCountHistogram: Record<string, number>        // key 为面的 wire 数 → 面数
  /** Weisfeiler-Lehman 颜色精炼后的规范化哈希（非加密用途，字符串稳定编码 + FNV-1a 64 位双精度拆分十六进制或纯字符串列表 hash）。 */
  wlDigest: string
}
```

- 计算算法（纯 C++/内核批量接口加速可选，优先用现有 facade 批量方法避免 N 次跨桥）：
  - `counts` 与直方图数据来源：复用 `topologyGraph` 的 TS 组装函数（由薄原语采集 `faces[].surfaceType`、`faces[].wireIndices`、`edges[].curveKind`、`adjacency` 与 `shells`），不另外实现一套拓扑遍历。为此 `TopologyGraphEdge` 固定包含轻量必填字段 `curveKind: string`（如 `'line'/'circle'/'bspline'`，与 `surfaceType` 一样默认输出，不需要拉大 poles/knots 数组的 `withCurveParams`）。内部抽出共享函数 `topologyGraphFromHandle(h, opts)`（接收内核 `ShapeHandle`，公开 `topologyGraph(shape, opts)` 经 `brepOf(shape)` 调用它），`compareStepBuffers` 直接对内部持有的 `ShapeHandle` 调用 `topologyGraphFromHandle(handle, { withCurveParams:false, withSurfaceParams:false, withPcurves:false })` 取得指纹输入。
  - WL（Weisfeiler-Lehman）精炼在**二部关联图 + 边属性**上做，避免纯面邻接丢边信息：构造节点为全部 `face` 节点与全部 `edge` 节点（面节点初始标签 = `surfaceType + '|w' + wireCount`；边节点初始标签 = `curveKind`），边关联关系：`edgeNode — faceNode` 连接当且仅当 `faceIndex ∈ adjacency[edgeIndex].faceIndices`（反映面-边关联，另附边在 wire 中的出现次数可用 valence 已覆盖一部分；顶点信息已进 counts）。迭代 `K = min(10, max(4, diameterBound))` 轮（固定轮数如 `6` 轮，写死 `iterations = 6` 保证确定性）：每轮对每个节点把「自身当前颜色标签 + 排序后的邻居颜色标签列表」拼成字符串并做稳定字符串哈希（或直接保留规范字符串在节点数较少时，几百到几千节点用字符串哈希 FNV-1a 32/64 足够）生成新颜色；最后比较两侧各轮颜色直方图的规范化序列以及最终各颜色类计数，规范化 digest 为排序后的颜色多重集 JSON 的稳定哈希字符串。
  - 语义诚实声明（写进 JSDoc 与文档）：`topologyShape.match === true` 表示两侧在所有结构直方图与 WL 精炼颜色多重集上一致，是拓扑同构的**强必要条件筛选器**，**不是严格的图同构数学证明**（非同构图可以共享 WL 颜色多重集）；`match === false` 则明确证明拓扑连接/元素类型结构不同。因此默认 `'off'`，`report` 只报告不否决，`gate` 仅在调用方明确想要结构一致门禁时开启。
- 门禁集成点（`step-compare.ts:2638-2649`）：
  - 只在主结果计算路径（非 `:1997` 的提前返回路径）计算 `topologyShapeResult`（`mode === 'off'` 时为 `undefined`）；`topologyShapeMatchOk = opts.topologyShapeMatch !== 'gate' || topologyShapeResult?.match !== false`。
  - `equivalent` 改为 `bboxEquivalent && volMatch && comMatch && topoMatch && boolMatch && topologyShapeMatchOk`（默认 `mode` 非 `'gate'` 时 `topologyShapeMatchOk === true`，`equivalent` 表达式数值结果与基线完全相同）。
  - `failedChecks` 在 `if (!boolMatch) ...` 之后追加 `if (!topologyShapeMatchOk) failedChecks.push('topologyShape')`；`summaryParts` 在 gate 开启时追加 `topologyShape=match|mismatch` 摘要（默认 off 不追加，保护现有 summary 文本测试）。
- 报告与 CLI：
  - `packages/core/src/step/step-compare-report.ts` 的 `formatCompareReport`：当 `result.topologyShape` 存在时输出一段 `Topology shape match (mode=..., algo=...): MATCH/MISMATCH` 与 `firstMismatch`/直方图差异摘要（off 时一行不增）。`compareOptions` Options 行：默认未传时保持原字符串不变（只在 `o.bboxPrecision !== undefined && o.bboxPrecision !== 'precise'` 时追加 `bboxPrecision=...`，`topologyShapeMatch` 非 `'off'` 时追加），保证现有快照测试不破。
  - CLI（`packages/core/src/node-host/cli.ts`，`faijs` 命令由 `packages/cli` 转发到同一 `cliMain`）：在 compare 参数解析（`:1877` 附近）支持：
    - `--bbox-precision <precise|loose>`（消耗下一个参数，非法值报参数解析错误；缺省不写入 options 即默认 `'precise'`）；
    - `--topology-shape-match <off|report|gate>`（非法值报参数解析错误）；
    - 同步更新 compare 选项传递对象组装处与帮助文本（`:2005` 附近），补 CLI 单测 `packages/core/test/node-host/cli.test.ts`（仿照 `:524` 的 `--strict-topology` 测试）验证两个 flag 解析与非法值报错。

### 9.3 WP4 测试要点

- `bboxPrecision` 默认（不传）与 `'precise'` 结果完全一致；在含未网格化高次 B-spline 面的 STEP 对上 `'loose'` 成功运行且 bbox 包含 precise bbox（每个分量 `loose.min <= precise.min + 1e-9` 且 `loose.max >= precise.max - 1e-9`），`compareOptions.bboxPrecision` 如实回显；非法值抛 `E_COMPARE_BAD_BBOX_PRECISION`。
- `topologyShapeMatch`：同一几何不同面片拆分（例如一个平面被分成两块 vs 一整块）在 `off`/`report` 下 `equivalent` 判定与原来一致，`report` 下 `topologyShape.match === false`（counts/faces/wire 指纹不同）但 `failedChecks` 不含 `'topologyShape'`；同一切换到 `'gate'` 时 `equivalent === false` 且 `failedChecks` 含 `'topologyShape'`（且当 bbox 被 boolean bypass 时也不会被绕回 true）。相同 STEP 复制件在三种模式下 `topologyShape.match` 均为 true（report/gate）。直方图相同但邻接不同的合成例（例如两个 4 面四面体结构 vs 另一个面数边数相同但邻接环结构不同的闭壳）验证 WL 指纹能区分纯直方图无法区分的样本（选可手算 WL 不同的简单多面体，如带四棱锥顶点的方锥与另一非同构多面体，测试前用脚本先算出两侧 WL 中间值固化为测试期望值）。

## 10. WP5：`exportStep` / `exportStepInfo` / 库面 `allowNonSolid`

### 10.1 语义与守卫规则

- 新增选项 `allowNonSolid?: boolean`，默认 `false`（默认路径一行行为不变）：
  - 脚本面：`ExportStepOptions`（`packages/core/src/api/export-step.ts`）增加 `allowNonSolid?: boolean`，JSDoc 同步给 `exportStep` 与 `exportStepInfo` 加 `@param options.allowNonSolid`（`verify-script-face-jsdoc` 会检查 JSDoc 与导出签名）；`exportStep`/`exportStepInfo` 仍是 `hostGate('exportStep',['node'])` 之后走同一 `exportStepInternal`（`:161`、`:265`、`:290`），所以两个入口天然同步支持。
  - 库面：`ExportOptions`（`packages/core/src/brep/export/export-model.ts` 或 `types` 定义处）增加 `allowNonSolid?: boolean`，透传给 `exportStepFromSolids` 的 `opts`（`brep/export/step.ts:297` opts 类型加 `allowNonSolid?: boolean`）。
- 空守卫保留：`entries.length === 0` 依旧抛 `E_EXPORT_STEP_EMPTY`（`api/export-step.ts:177-179`），写出后文本为空依旧抛 `E_EXPORT_STEP_EMPTY`（`:217-219`）——任何 `allowNonSolid` 都不允许导出 0 字节/纯外壳空文件。
- 非实体守卫放宽：`E_EXPORT_STEP_NO_SOLID`（`api/export-step.ts:196-209`）触发条件由 `topologyCount === 0 && !hasMeshEntry` 改为 `!options?.allowNonSolid && topologyCount === 0 && !hasMeshEntry`。注意现有 `topologyCount` 只统计 `solid+shell+face`（`:188-193`），所以纯 wire 或纯 edge 输入在默认 `allowNonSolid:false` 下仍抛 `E_EXPORT_STEP_NO_SOLID`（原行为保留），而在 `allowNonSolid:true` 下放行进入导出流程。若传入的 wire/edge 是退化空形状（没有任何 edge/vertex 拓扑），XCAF 写不出有效几何时由下方的「空输出/零拓扑产物检查」兜底：在 `allowNonSolid:true` 时额外统计 `edge` 与 `vertex` 拓扑数（对非 shell/face/solid 的输入），若 `solid+shell+face+wire+edge+vertex` 全为 0（真空 compound）仍抛 `E_EXPORT_STEP_NO_SOLID`（错误消息补充 `edgeCount/vertexCount` 到 details，不破坏默认报错码）。这样 `allowNonSolid:true` 放行的是「有真实 wire/edge 几何的非实体模型」，而不是把空壳错误文件放过去。
- `stepFastPath` 限制（`api/export-step.ts:214` 与 `brep/export/step.ts:311-328`）：`exportStepInternal` 传 `stepFastPath` 给 `exportModelSync` 时，仅当所有精确 BREP 条目都是含 solid 的条目（无 wire/edge-only 条目）且 `options?.stepFastPath === true` 时才传 `true`；否则强制 `false` 走 XCAF 通道（`brep/export/step.ts` 内部对 `onlyEntry` 直写 `kernel.exportStep` 的 fast path 本来就要求 `opts?.stepFastPath === true`，双重保护）。`allowNonSolid` 本身不影响默认 `stepFastPath=false`。

### 10.2 XCAF 写出通道对 wire/edge 的保真（`brep/export/step.ts`）

现有 `exportStepFromSolids` 在 `:377` 的展平层级写死为：

```ts
const levels: BrepSubShapeType[] = ['solid', 'shell', 'face', 'edge']
```

问题：纯 wire（`TopAbs_WIRE`）输入不含 solid/shell/face，`getSubShapes(wire,'edge')` 会把 wire 拆成一根根独立 edge 各写一个 XCAF label，**丢失 `wire` 拓扑连接结构**（导出后重新导入得到的是散边 compound 而不是 `WIRE`）。

修改方案（只在 `opts?.allowNonSolid === true` 时启用新 levels，默认 levels 一字不动）：

- `allowNonSolid: true` 时 `levels` 为 `['solid', 'shell', 'face', 'wire', 'edge']`（把 `'wire'` 插在 `'face'` 之后、`'edge'` 之前）；`chosenLevel < 0` 时的整体 label 兜底逻辑（`:388-393`）保持不变，补齐游离低层形状的 `isSame` 覆盖逻辑（`:397-405`）也自动覆盖新插入的 `'wire'` 层。
- 纯单个 wire 输入：`getSubShapes(wireHandle, 'wire')` 对 wire 自身返回包含自身的列表（与 `brep/export/step.ts:367` 注释所述纯 solid `getSubShapes('solid')` 返回自身的 OCCT `TopExp::MapShapes` 行为一致；实施测试先用单测确认 `getSubShapes(wireHandle,'wire')` 行为，若 facade 对非 compound 非自映射类型有差异则在 C++ 侧确认——标准 `TopExp::MapShapes` 对 `TopAbs_WIRE` 目标类型包含 `S` 自身，`TopologyIndex` 亦如此），导出为一个独立的 wire XCAF label。散边 compound 走 `'edge'` 层导出为 edge labels。
- 与 `allowNonSolid` 对应的导入侧往返验证测试：导出后用 `kernel.importStep(text)`（底层 `STEPControl_Reader`）重新读入，断言：
  - 纯闭合 wire 导出文本非空、重新导入后 `edge` 数与原 wire 的 `edge` 数一致（且重新导入的形状拓扑含 wire 结构）；
  - 多根 wire + 一条独立 edge 混合 compound 导出后重新导入边总数守恒、且 `wire` 子形状数 ≥ 原 wire 数（不因展平丢成纯散边）；
  - 默认 `allowNonSolid`（false/省略）对同样纯 wire 输入仍抛 `E_EXPORT_STEP_NO_SOLID`；
  - `exportStepInfo` 与 `exportStep` 在同一输入与 `allowNonSolid:true` 下 `text` 逐字节相同、`bytes` 相等；`unit: 'inch'` 等带单位缩放的非实体导出往返尺寸缩放正确（验证 `makeStepEntryMapper` 的 scale transform 对线/边同样生效，`export-model.ts:510` 使用 `scale` 缩放句柄坐标）。
  - `ExportOptions`/`ExportStepOptions` 类型同步在 `packages/core/test-d/` 加正向与负向（`@ts-expect-error`）测试。

## 11. WP6：Node/native 双运行时同步、对拍与打包（跨仓契约）

### 11.1 `occt-wasm` 仓改动步骤（本方案的外部前置 1）

全部 14 个请求方法均为 `MethodKind::CustomBody`；截至 `occt-wasm 5.33.0`（PR #726）**已交付 5 个**（`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`），**其余 9 个尚未交付**（`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 4 方法、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`），仍按本文请求设计等待后续上游 PR。方法体直接作为 `OcctKernel` 成员函数内联在 `xtask/src/codegen/config.rs` 的 `setup_code` 字符串中，可直接调用私有成员 `get`/`store`/`keptTopology`/`BatchScope`。**不修改手写 `facade/src/kernel.cpp`，不新增外部自由函数，不需要 `friend` 声明**。`facade/include/occt_kernel.h` 是手写且 git 跟踪的文件（`emitter.rs` 只生成 `.cpp` 和 `bindings.cpp`），公开方法声明与私有成员必须与 `config.rs` 的签名严格一致。

1. **14 个请求方法的 `MethodSpec` 清单与签名总表**（状态列标注是否已在 5.33.0 交付；每个已交付方法的最终实现见 §5.2、§7.2、§3.4、§4.4；未交付方法保留为后续请求稿；扁平参数槽位数全部 `<= 7`，远低于 `WASMTIME_MAX_PARAMS = 16`，0 个 `MethodKind::Skip`）：

| # | 方法名 | `params`（`FacadeParam` 列表，名字与顺序和 TS 一致） | `return_type` | `category` | 扁平槽位数 | `setup_code` 位置 |
|---|---|---|---|---|---|---|
| 1 | `optimalBoundingBox`（未交付） | `id: ShapeId("id"), useTriangulation: Bool("useTriangulation"), useShapeTolerance: Bool("useShapeTolerance")` | `BBoxData`（`value_object`，TS 返回 `BoundingBox` 纯对象） | `"query"` | 3 | §4.4 |
| 2 | `shapeTolerance`（已交付） | `id: ShapeId("id")` | `Double` → `number` | `"query"` | 1 | §4.4 |
| 3 | `isDegenerate`（已交付，原提案名 `degeneratedShape`） | `id: ShapeId("id")` | `Bool` → `boolean` | `"query"` | 1 | §3.4 |
| 4 | `wireEdgesOnFace`（已交付） | `wireId: ShapeId("wireId"), faceId: ShapeId("faceId")` | `VectorShapeIds` → `ShapeHandle[]` | `"topology"` | 2 | §3.4 |
| 5 | `shapePositionIn`（未交付） | `rootId: ShapeId("rootId"), subId: ShapeId("subId")` | `Int` → `number` | `"topology"` | 2 | §3.4 |
| 6 | `seamOnFace`（未交付） | `edgeId: ShapeId("edgeId"), faceId: ShapeId("faceId")` | `Bool` → `boolean` | `"topology"` | 2 | §3.4 |
| 7 | `curveOnSurfaceData`（已交付） | `edgeId: ShapeId("edgeId"), faceId: ShapeId("faceId")` | `CurveData`（既有结构体，2D `z=0` 编码；未新增 `Curve2DData`/`ReturnType`） | `"curve"` | 2 | §5.2 |
| 8 | `openStepReader`（未交付） | `data: String("data")` | `Uint32` → `number` | `"io"` | 2 | §3.5 |
| 9 | `stepReaderShape`（未交付） | `stepReaderId: Uint32("stepReaderId")` | `ShapeId` → `ShapeHandle` | `"io"` | 1 | §3.5 |
| 10 | `stepEntityIds`（未交付） | `stepReaderId: Uint32("stepReaderId"), shapeIds: VectorShapeIds("shapeIds")` | `VectorInt` → `number[]`（仅与输入等长的平行 `#id` 数组，未命中 `-1`） | `"io"` | 3 | §3.5 |
| 11 | `closeStepReader`（未交付） | `stepReaderId: Uint32("stepReaderId")` | `Void` → `void` | `"io"` | 1 | §3.5 |
| 12 | `interpolateUVCurveOnSurface`（已交付） | `faceId: ShapeId("faceId"), uvFlat: VectorDouble("uvFlat"), paramsFlat: VectorDouble("paramsFlat"), periodic: Bool("periodic"), tolerance: Double("tolerance")` | `ShapeId` → `ShapeHandle` | `"construction"` | 7 | §7.2（紧邻 `edgeOnSurface` 之后放置） |
| 13 | `bsplineSurfaceNotPeriodic`（未交付） | `faceId: ShapeId("faceId")` | `ShapeId` → `ShapeHandle` | `"construction"` | 1 | §8.2.1 |
| 14 | `bsplineSurfaceSegment`（未交付） | `faceId: ShapeId("faceId"), u0: Double("u0"), u1: Double("u1"), v0: Double("v0"), v1: Double("v1")` | `ShapeId` → `ShapeHandle` | `"construction"` | 5 | §8.2.1 |

   注意上表参数名在 Rust 代码中的写法是 `FacadeParam::ShapeId("id")` 等；所有返回句柄的 `CustomBody` 方法体内只在最后一步调用一次 `store(...)`，多结果容器（`wireEdgesOnFace`）使用 `BatchScope result(*this, boundaryUses)`（不完整链抛 `Standard_DomainError` 并回滚）；`interpolateUVCurveOnSurface` 最终 TS 输入为 `{u,v}` 对象数组并默认 `tolerance=1e-9`、默认均匀参数（见 §7.2）。
2. **`occt-wasm 5.33.0` 已交付部分的实际改动（原 `Curve2DData`/`ReturnType` 设计已废止）**：
   - 上游最终未新增 `Curve2DData` 结构体，也未新增 `ReturnType::Curve2DData`；`curveOnSurfaceData` 直接返回既有 `CurveData`（2D `z=0` 编码），因此 `xtask` 的 `types.rs`/`emitter.rs`/`wasi_emitter.rs`/`rust_emitter.rs` 不需要新增结构体分支，crate 侧 `types.rs`/`kernel.rs` 也无需新增 `read_curve2d_result` 或 7 个 `occt_get_curve2d_*` accessor（复用既有 `CurveData` 读取通道即可）。
   - `facade/include/occt_kernel.h` 只声明已交付的 5 个方法：`double shapeTolerance(uint32_t id);`、`bool isDegenerate(uint32_t id);`、`std::vector<uint32_t> wireEdgesOnFace(uint32_t wireId, uint32_t faceId);`、`CurveData curveOnSurfaceData(uint32_t edgeId, uint32_t faceId);`、`uint32_t interpolateUVCurveOnSurface(uint32_t faceId, const std::vector<double>& uvFlat, const std::vector<double>& paramsFlat, bool periodic, double tolerance);`；实现内联于 `config.rs` 的 `MethodSpec.setup_code`，`cargo xtask codegen` 重新生成 3 个跟踪文件（`facade/generated/kernel.cpp`、`facade/generated/bindings.cpp`、`crate/src/kernel_generated.rs`），`facade/generated/wasi_exports.cpp` 不入库。
   - `stepReaders_` 会话注册表、STEP 4 方法、`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment` 均**尚未进入 5.33.0**；它们在本方案中的 C++ 声明、`setup_code` 与 `Curve2DData` 旧设计只保留为后续向 `occt-wasm` 提 PR 的请求稿，不应写成当前已存在 API。
3. **（历史/后续请求）原 `Curve2DData` 的 `xtask`/crate 触点**：仅当未来上游同意新增独立 2D 返回结构体时才需要按旧稿修改 `ReturnType` 与 crate；当前 `5.33.0` 不执行这一步，相关旧设计已由 §5.2 的 `CurveData`（2D `z=0`）方案取代。
4. **（历史/后续请求）原手写 Rust crate 的 `Curve2DData` 支持**：当前不执行；`CurveData` 既有支持直接复用。其余 9 个未交付方法仍按 §3.4/§3.5/§4.4/§8.2 的请求设计等待后续上游 PR。

5. **重新生成与生成物提交口径**（已核实仓内文件跟踪现状）：
   - 执行 `cargo xtask codegen && cargo fmt --all`；生成 4 个文件中**只有 3 个强制 git 跟踪并提交**：`facade/generated/kernel.cpp`、`facade/generated/bindings.cpp`、`crate/src/kernel_generated.rs`。**`facade/generated/wasi_exports.cpp` 不入 git 跟踪**（本地构建产物，CI 每次重新生成），不要 `git add` 它。
   - `crate/src/occt-wasm.wasm.br` **不拿本地 `cargo xtask build` 的未压缩 wasm 手编覆盖**：`publish-crate.yml:15` 与 `wasi-stale-comment.yml` 已明确仓内机制——每个 facade PR 由 CI 工作流自动调用 `scripts/reembed-wasmbr.sh`（`wasi-stale-comment.yml` 用 CI 构建产物执行重嵌）。本地开发验证直接用 `cargo xtask build` 产出的 `dist/occt-wasm.wasm`/`dist/occt-wasm.js` 跑 `npx vitest run`；提交 PR 后由 CI 重嵌 `occt-wasm.wasm.br`（若在无 CI 环境需手工重嵌，先取 CI 同款构建产物的 `wasm.br` 再运行 `scripts/reembed-wasmbr.sh`，保证 crate 内嵌 blob 与 facade 源码同版本）。
6. **`occt-wasm` TS 层改动（5.33.0 已交付部分；全部手写，生成器不生成 `index.ts`/`types.ts`/`raw-types.ts`）**：
   - `ts/src/types.ts`：5.33.0 只新增导出 `InterpolateUVCurveOptions`（`points2d` 为 `{u,v}`，`params?`/`periodic?`/`tolerance?` 含最终 JSDoc，见 §7.2.2）；**不新增** `NurbsCurve2DData`/`Curve2DData`（`curveOnSurfaceData` 复用既有 `CurveData`，无需 `RawCurve2DData`）。`ts/src/index.ts` 顶部 `export type InterpolateUVCurveOptions`。
   - `ts/src/raw-types.ts`：`curveOnSurfaceData(edgeId: number, faceId: number): RawCurveData`（复用既有 `RawCurveData`）；`interpolateUVCurveOnSurface(faceId: number, uvFlat: EmbindVectorF64, paramsFlat: EmbindVectorF64, periodic: boolean, tolerance: number): number`；`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace` 使用既有返回类型。其余 9 个未交付方法的 raw 声明（`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 4 方法、`bsplineSurfaceNotPeriodic`/`bsplineSurfaceSegment`）保留为后续请求实现清单。
   - `ts/src/index.ts`：5.33.0 交付的 5 个公开包装——`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace`（`#vecToHandles`）、`curveOnSurfaceData`（复用 `#decodeCurveData`，`finally` 释放 raw 与嵌套 `bspline`，返回既有 `CurveData`）、`interpolateUVCurveOnSurface`（按 §7.2.2 的 `{u,v}` 输入、默认 `tolerance=1e-9`、默认均匀参数与严格递增校验）。JSDoc 写清 `tolerance` 是相邻点最小 UV 间距、`periodic` 至少 3 点且不重复首点、`curveOnSurfaceData` 的 2D `z=0` 编码与方向语义；不返回自定义二进制 buffer。
7. **`occt-wasm` 自身测试**（新增 `test/topology-primitives-p2.test.ts`、`test/surface-pcurve.test.ts`，并在 `test/geometry-data.test.ts` 或 `test/surface-pcurve.test.ts` 补 `curveOnSurfaceData` 用例；全部直接测 `dist` 构建出的 `OcctKernel` 公开 TS API，不碰内部 C 符号；标注（未交付）的条目属于后续 9 方法请求，不随当前 5.33.0 验收）：
   - `optimalBoundingBox`（未交付）：box 与 `getBoundingBox` 一致；斜圆柱在 `useTriangulation:false, useShapeTolerance:false` 下 `xmin..zmax` 精度与 `BRepBndLib::AddOptimal` 口径一致；`optimalBoundingBox` 返回普通对象 `{xmin,...}`（断言 `typeof (b as any).delete === 'undefined'` 钉住 `value_object` 行为）。
   - `shapeTolerance`（已交付）：对顶点/边/面返回 `>= 1e-7` 的有限 double，与 `BRep_Tool::Tolerance` 一致（自身公差、非子树最大值）；传入 `solid`/`wire`/`shell` 句柄抛 `Standard_DomainError("expected vertex, edge or face")`（重载限制契约）。
   - `isDegenerate`（已交付，原 `degeneratedShape`）：球面极点退化边返回 `true`，普通边返回 `false`，非 edge 句柄抛 `Standard_DomainError("expected edge")`。
   - `wireEdgesOnFace`（已交付）：圆柱侧面 seam 边在环内出现 2 次且方向相反、`orderInWire` 序列边数大于 `getSubShapes(wire,'edge')` 去重数；`Current()` 方向只反映 wire orientation；与 `curveIsClosed(wire)` 组合结果合理；传入不构成 face 上单链的 wire 抛 `Standard_DomainError("the edges of the wire do not form one chain on the face")` 且不返回部分链（`BatchScope` 回滚、`getShapeCount()` 不变）；返回元素可直接传给 `isSame`/`curveData`，且每次调用后 `getShapeCount()` 不变。
   - `shapePositionIn`（未交付）：返回下标 `k` 满足 `isSame(getSubShapes(root, kind)[k], sub)` 为 `true`（其中 `kind` 由 `sub` 类型决定）；传入不属于 `root` 的子形状返回 `-1`。
   - `seamOnFace`（未交付）：圆柱侧面 seam 边对侧面返回 `true`、对端面返回 `false`；普通边返回 `false`。
   - `curveOnSurfaceData`（已交付，测最终 5.33.0 语义）：返回既有 `CurveData` 的 2D `z=0` 编码（`point`/`direction`/`center`/`xDir`/`yDir`/`vertex` 为 `{x,y,z}` 且 `z===0`，`axis.z===±1`，`bspline.poles` 为扁平 `[u,v,0,...]` 三元组）；圆柱侧面母线 `line` 的 `point`/`direction` 满足 `C(t)=point+(t-first)*direction`；端面圆 `circle` 的 `center/radius/xDir/yDir` 精确；样条交线 `bspline` 的 `knots` 首尾与 `first/last` 对齐、`weights` 全正；不强制 FORWARD：对同一 face 内 `REVERSED` 边/普通边查询保持输入 orientation 语义，反向边参数方向为 `last -> first`；seam 由 face orientation 选一条 pcurve；由 `interpolateUVCurveOnSurface` 生成、尚未加入 face 的边可直接查到宿主 face 的存储 pcurve；无存储 pcurve 且边不属于该 face 边界时抛 `Standard_ConstructionError("edge has no stored native pcurve on face")`；边属于该 face 边界且为平面时接受 OCCT 投影；把返回的 `Edge` 传 `release` 后再次查询未受污染的模型 pcurve 不变（验证 `Copy()`+`Segment` 不改原模型 pcurve）；参数类型错误抛 `"expected (edge, face)"`。
   - STEP 4 方法（未交付）：`openStepReader` 读含非连续 `#id`（如文件中出现 `#100` 前面只有 3 条实体记录、以及乱序 `#id` 段落，验证用 `IdentLabel` 而非内部序号）的 STEP 文本 → `stepReaderShape` 得根句柄 → 对 `getSubShapes(root,'face')` 调 `stepEntityIds` 返回长度严格相等的数组且 `#id` 与文本里对应 `ADVANCED_FACE` 的 `#<id>` 一致 → `release` 掉根句柄与临时子句柄后再次调 `stepEntityIds`（重新对 `getSubShapes` 或同 `IsSame` 句柄）仍能命中（证明 `primaryIdByShape` 不依赖 arena root 句柄存活）→ `kernel.releaseAll()` 后新 `importStep`/`getSubShapes` 句柄再查 `stepEntityIds` 仍正常（证明 `releaseAll` 不清会话）→ `closeStepReader` 后调 `stepEntityIds` 抛错，二次 `closeStepReader` 抛错。
   - `interpolateUVCurveOnSurface`（已交付，测公开 TS 包装 `(face, points2d: Array<{u,v}>, options?)`）：平面 4 点非周期开边（省略 `params` 默认均匀参数 `i/(n-1)`、传显式递增 `params` 两种）、球/柱面 UV 圆 `periodic:true`（点数 ≥3、首末点不重复、默认参数 `i/n` 长度 `n+1`）贴面残差 `<1e-9` 且返回边在宿主面带 pcurve（用 `curveOnSurfaceData` 回读非空）；默认 `tolerance=1e-9`；非法用例逐个抛错：`points2d.length < 2`（非周期）/`< 3`（周期）、显式 `params` 长度不等于 `n`（非周期）/`n+1`（周期）、参数非递增/非有限、周期仅 2 点、周期末点→首点距离 `< tolerance`、相邻点间距 `< tolerance`（错误消息带两点下标）、`tolerance <= 0`/非有限、`faceId` 非 face 句柄；每次抛错前后 `getShapeCount()` 不变（校验失败路径在 `store` 之前，无句柄泄漏）。
   - `bsplineSurfaceNotPeriodic` 与 `bsplineSurfaceSegment`（未交付）：用既有 `nurbsSurface` 建周期 B-spline 面母面，`bsplineSurfaceNotPeriodic` 后 `surfaceData` 读回 `periodicU === false && periodicV === false`；`bsplineSurfaceSegment` 裁剪区间 `[u0,u1,v0,v1]` 后 `uvBounds` 等于该区间、与母面 `pointOnSurface(u,v)` 在网格点上的距离 `<1e-9`；原母面句柄仍存活可继续 `pointOnSurface`（验证 `Copy()` 不改母面）；非 B-spline 面（如平面 box 面）调二者抛错；区间 `u1 <= u0` 抛错。

### 11.2 `faijs-native` 仓同步步骤（外部前置 2）

`faijs-native` 通过 vendored `occt-wasm` facade + 手写 koffi C ABI 桥接复用同一个 `occt-wasm` TS `OcctKernel` 类（`occt-native-host` 实例的方法体就是 `occt-wasm` `ts/src/index.ts` 的 TS 包装代码，底层 `#raw` 换成 native raw-shim）。因此 TS 包装层不需要在 native 重写一遍。`occt-wasm 5.33.0` **未新增返回结构体**（`curveOnSurfaceData` 复用既有 `CurveData`），native 侧无需新增 `Curve2DData` 字段表，只需让 native 的 facade 与 codegen/桥接同步到包含 5 个已交付方法的新版本：

1. **同步 vendored facade**：把 `occt-wasm 5.33.0` 的 `facade` 的 `include/`、`src/`、`generated/`、`js/`（及 `CMakeLists.txt` 若 vendored 目录原本包含对应文件）用普通文件复制到 `faijs-native/packages/occt-native/third_party/occt-wasm-facade/`（保持既有目录结构），把对应 commit 写入 `SOURCE-VERSION.txt`（保留原有文件格式）。不用任何符号链接/junction。已交付的 5 个方法实现内联在生成的 `facade/generated/kernel.cpp` 中，vendored `kernel.cpp` 与 `bindings.cpp` 同步后即包含其实现，native `src/` 不需要新增手实现。
2. **结构体字段表无需改动**：`curveOnSurfaceData` 使用既有 `CurveData`，`gen-cabi.mjs` 的 `STRUCT_FIELDS` 与 `occt-native-host/src/struct-fields.ts` 的 `STRUCT_SPECS` 中 `CurveData` 条目已存在并支持 `'bspline.*'` 点路径字段；**不要**新增 `Curve2DData` 条目（原提案未采用）。`codegen/parse-facade.mjs` 的 `/Data$/` 规则会把 `curveOnSurfaceData` 返回类型归为 `struct:CurveData`，走既有 `readStruct`/`bindStruct` 路径；`VectorShapeIds`/`VectorDouble`/`Bool`/`Double`/`ShapeId` 全部走既有分支。其余 9 个未交付方法若未来进入上游，再按各自返回类型（`BBoxData`/`Int`/`Bool`/`Uint32`/`VectorInt`/`ShapeId`）接入。
3. **同步 TS 包与跑 native codegen、重编原生库**：
   - 用 `occt-wasm 5.33.0`（npm 已发布版本，或从 `occt-wasm` `npm pack` 生成 `.tgz`）在 `faijs-native` 更新依赖并同步 `package-lock.json`，确保 `node_modules/occt-wasm/dist` 里的 `OcctKernel` 类含已交付的 5 个包装方法且 TS 类型声明同步（检查 `full-kernel.ts` 构造返回的对象原型链来自新版 `OcctKernel` 类）。
   - 运行 `node packages/occt-native/scripts/build-native-all.mjs`（驱动 `parse-facade.mjs` → `gen-cabi.mjs` / `gen-koffi-bindings.mjs` / `gen-transport.mjs` / `gen-raw-shim.mjs` → C++ 编译），并按 CMake 配置全量重编包含 facade 的原生库。
   - 检查生成的 transport 与 `raw-shim.generated.ts` 中已交付的 5 个方法均已生成：`curveOnSurfaceData` 走既有 `struct:CurveData` 的 `readStruct`/getter 分支；`shapeTolerance`/`isDegenerate` 走既有 `double`/`bool` 标量分支；`wireEdgesOnFace` 走既有句柄数组分支；`interpolateUVCurveOnSurface` 走既有 `VectorDouble` 参数与 `ShapeId` 返回分支。检查 `packages/occt-native/src/facade-gaps.cpp` 不含这 5 个新方法的桩定义（它们是真实 facade 方法，不应进入 facade-gaps；若该文件含手写白名单需同步排除）。其余 9 个未交付方法不在当前验证清单内。4. **重建上层运行时与打包产物**：
   - `packages/occt-native-host`：`npm run build`（`node ../../scripts/build-host-esm.mjs`）与根 `npm run build:host-bundle`（`sync-host-bundle.mjs` 并跑 `verify:host-bundle`）。
   - `faijs` 构建产物更新后（在 `faijs` 跑 `npm run build` 确保 `packages/core/dist` 与 `@faicad/faijs-all` 子包 dist 最新，因为 `faijs-native` 的 `file:../faijs/packages/core` 与 `build-faijs-runtime.mjs` 消费构建产物）：在 `faijs-native` 执行 `node scripts/build-faijs-runtime.mjs`、`node scripts/build-bundles.mjs`、`npm run build:runner`（以及 `npm run verify:runner`），保证 runner 内置的 JS runtime 与 native `.node`/dll 库版本匹配。
5. **版本号纪律区分两类**：
   - **外部 `occt-wasm` 依赖版本**：已交付的 5 个薄方法随 `occt-wasm 5.33.0` 发布（后续 9 个方法若被上游接收，再随新的 release-please 版本升级）。`faijs` 侧已通过 `npm run`/npm 安装器把 `packages/core/package.json` 的 `occt-wasm` 依赖 range 与根 `package.json` `overrides.occt-wasm` 同步到 `^5.33.0` 并刷新 `package-lock.json`（见 commit `e2eb8e30`）。这一外部依赖升级**不修改 faijs 家族自身 `version`**，不跑 `set-version`。
   - **faijs 家族自身版本号**：若项目另行决定升级 faijs 家族版本号，才执行 `npm run set-version -- <MAJOR.MINOR.PATCH>` 并跑 `node scripts/check-lockstep.mjs`（禁止手改家族 `version` 或 `@faicad/*` range）。完成后跑 `npm run pack` / `pack-smoke` 验证安装产物真实可用。

### 11.3 双运行时对拍设计（无分叉、直接比对深相等/数值容差）

- 在 `faijs` 本仓能测的部分：默认 wasm `OcctKernel` 下全部新 API 的功能与精度测试（详见 §12）；另设计一组「注入式原生 `OcctKernel` 对拍测试」放 `faijs-native` 仓的 `test/`（本仓测试环境默认没有原生 koffi `.node` 动态库，跨运行时 runner 对拍属于 `faijs-native` 既有测试体系），测试代码引用构建好的 `@faicad/faijs`：
  - 通道 A：标准 Node `createRuntime`（wasm `OcctKernel`）；
  - 通道 B：`faijs-native` headless 运行时（注入 native transport 的同一个 `OcctKernel` 类实例）。
  - 先在两端 `OcctKernel` 实例层直接对拍 `5.33.0` 已交付 5 个薄方法的**原始返回值**（后续 9 个方法交付后再补对拍；不经过 faijs 上层算法，先隔离定位 native struct 桥接问题）：
    - `shapeTolerance`、`isDegenerate` 严格 `deepStrictEqual`（浮点若存在 ULP 差异按 `<1e-12` 比；`optimalBoundingBox`/`seamOnFace`/`shapePositionIn` 待交付后再补）；
    - `wireEdgesOnFace` 返回的句柄数组长度相等且每个位置 `isSame(a[i], b[i])` 为 `true`（句柄整数本身可能不同，不直接比整数）；
    - `curveOnSurfaceData`：断言两端返回对象的 `kind`、`first/last`、所有坐标字段（`point`/`direction`/`center`/`xDir`/`yDir`/`vertex` 为 `{x,y,z}` 对象且 `z===0`；`axis.z===±1`；`radius`/`focal`/`majorRadius`/`minorRadius`）、`bspline` 的 `degree/rational/periodic/knots/multiplicities/weights` 严格相等，`bspline.poles` 长度相等（每极点 3 个分量、第 3 个分量为 0）且每个 `u,v` 分量差 `<1e-12`（这一项同时验证 `STRUCT_FIELDS` 与 `STRUCT_SPECS` 中 `CurveData` 的 `'bspline.*'` 点路径字段解码完全正确）；
    - STEP 4 方法（未交付）：`openStepReader` → `stepReaderShape` → `stepEntityIds` → `closeStepReader` 在两端对同一 STEP 文本返回完全相同的 `number[]`（`#id` 整数序列必须 `deepStrictEqual` 逐元素相等）；调用 `releaseAll()` 后再查两端行为一致；`closeStepReader` 后两端都抛错；
    - `interpolateUVCurveOnSurface`（固定 `params`、默认 `tolerance=1e-9` 与 `periodic:true/false`；`bsplineSurfaceNotPeriodic`/`bsplineSurfaceSegment` 待交付后补）返回的新句柄整数不直接比较，而是比较产物 `shapeType`、边数、`curveParameters`、`pcurves`/`pointOnSurface` 读取结果一致。
  - 再用两端运行时分别计算 faijs 公开 API（对同一组 STEP 样本：box、双孔板、圆柱/圆环缝边样本、球、斜切圆锥/抛物线双曲线件、自由 NURBS 块、开壳 compound、多实体 STEP）：
    - `topologyGraph(shape, { withUvBounds:true, withAdjacency:true, withPcurves:true, withVertices:true, withStepIds:true, extents:{dir:[0.3,0.4,0.8660254]}, withCurveParams:true, withSurfaceParams:true })`：对返回普通 JS 对象做**深度严格相等断言（`assert.deepStrictEqual`）**。若两端编译器（emscripten vs MSVC）在个别浮点上有末位 ULP 差异，则只对浮点字段使用 `1e-12` 绝对容差递归比较，但**数组长度、字段集合、整数下标、枚举码、字符串、`stepId`、布尔标志必须 100% 严格相等**（测试先直接尝试 `deepStrictEqual`，一旦实测有 ULP 差异再把该测试的浮点比较方式定下来并注释说明）。
    - faijs 的 `stepEntityIds` 查询函数、`subShapeExtents`、`subShapeVertices`、`pcurves(shape,{source:'native'})`、`sectionProfile`（含 `faces` 与 `curves` 两种模式、斜剖/过轴剖/共面剖样本）、`segmentBSplineSurface` 周期样本、`compareStepFiles`（`bboxPrecision`/`topologyShapeMatch` 各模式）、`exportStep`（`allowNonSolid` 往返）：同样比较字段结构、枚举/下标严格相等与数值一致。
    - `edgeOn`（Shape 输入固定 `samples` 与 `adaptive:true` 两种模式、UV 点列 `periodic:false/true`）、`wireOn`、`faceOn`（单 face 与纯 face compound）：`interpolateUVCurveOnSurface` 返回的 arena 句柄整数在不同运行时分配序列下可能不同，因此**不对句柄整数本身做 `deepStrictEqual`**，而是比较产物的 `shapeType`、边数/面数、`curveParameters`、曲线上 32 个均匀参数点的 3D 坐标（差 `< 1e-9`）、`isValid` 与面面积（相对差 `< 1e-9`），并断言两端返回边的 `pcurves` 原生 UV 曲线非空、`W_WIREON_TOLERANCE_EXCEEDED` notice 触发行为一致。
    - 额外校验 native 通道走的是新 C++ 实现而非 `facade-gaps` 桩：断言返回值非抛错且关键非平凡字段非空（例如 `curveOnSurfaceData` 的圆柱母线 `kind==='line'` 且 `direction` 非零向量、`topologyGraph` `withPcurves` 的 `source==='native'` 且 bspline poles 非空），并抽查单次 `sectionProfile` 后 `kernel.getShapeCount()` 回到调用前值。

## 12. faijs 本仓装配、生成物、类型门禁与测试计划

### 12.1 公开导出与 `cad` 命名空间装配清单

新增普通函数（全部非 `defineOp`，返回值是数据对象/数组，不会被 `defineOp` 的 `brep` 包装误收养为 `Shape`）：

| 名称 | 所在文件（建议） | 库面 `src/index.ts` 导出 | `api/api-namespace.ts` 字面量显式列出 | 加入 `QUERY_TRACE_NAMES` | `kernel` 门 |
|---|---|---|---|---|---|
| `topologyGraph` | `api/topology-graph/index.ts` | 是（含全部相关类型） | 是 | 是 | `assertKernelFor('topologyGraph','occt')` |
| `stepEntityIds` | `api/topology-graph/step-entity-ids.ts` | 是 | 是 | 是 | `assertKernelFor('stepEntityIds','occt')` |
| `subShapeExtents` | `api/subshape-extents.ts` | 是 | 是 | 是 | `assertKernelFor('subShapeExtents','occt')` |
| `subShapeVertices` | `api/subshape-extents.ts` | 是 | 是 | 是 | `assertKernelFor('subShapeVertices','occt')` |
| `sectionProfile` | `api/section-profile.ts` | 是 | 是 | 是 | `assertKernelFor('sectionProfile','occt')` |
| `nativeToBspline` | `api/measure-query/native-to-bspline.ts` | 是 | 是 | 否（纯数学变换不读内核，可不产生 query trace；也可加入，建议不加避免噪声，测试断言纯函数性） | 无内核依赖（纯函数，接受 `EdgePcurve` 数据对象） |

既有函数原地扩展（不改变原函数类型类别）：
- `pcurves(shape, options?: PcurveOptions)`：`measure-query/index.ts`，已挂载在 `api-namespace.ts` 与 `QUERY_TRACE_NAMES`（无需重复添加，避免 Set 重复无副作用但保持整洁）。
- `edgeOn` / `wireOn` / `faceOn`：`wire-on.ts` 切到原生 pcurve 建边（含 `adaptive:true` 的 UV pcurve 细分）、`EdgeOnOptions` 增 `periodic`/`adaptive`/`maxSamples`、`EdgeOnPrecision` 增 `unmeasuredCount`、`edgeOn` 支持 UV 点列输入、`faceOn` 支持 face compound 展开；三处 `defineOp` 统一 `argKeys`（6 键）/`schema`（6 键）/`paramDims(maxSamples)`/JSDoc（6 个 `options.*`）；`packages/core/src/api/index.ts` 额外导出类型 `UvPoint`（经根 `src/index.ts` 的 `export * from './api'` 透出库面，无需在 `api-namespace.ts` 增加新键，`edgeOn` 本身已在 `cad` 面）。

`occt-wasm` 新增的 **14 个请求内核薄方法**中，`5.33.0` 已交付 **5 个**（`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`），其余 **9 个尚未交付**（`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 4 方法、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`，清单见 §11.1）。这些方法属于引擎 `OcctKernel` 层能力，按 `occt-only` 进入 `occt` 引擎命名空间（`engine-namespaces.generated.ts` 当前已包含 5.33.0 实际方法，后续 9 方法交付时再补台账），**均不在 `cad` 命名空间新增同名键**（`cad` 面只暴露上表 `topologyGraph`/`stepEntityIds`/`subShapeExtents`/`subShapeVertices`/`sectionProfile` 等 faijs 契约函数与既有 `pcurves`/`edgeOn` 等扩展；尤其 faijs 的公开 `stepEntityIds(shape, kind, options?)` 与 `OcctKernel` 的底层 `stepEntityIds(stepReaderId, shapeIds)` 同名但分层独立，互不进错命名空间）。
- `faceOnSurface`：`surface-face/index.ts` 的 `FaceOnSurfaceOptions` + `normalizeFaceOnSurfaceOptions` 白名单与类型校验 + `defineOp` `argKeys` + JSDoc。
- `segmentBSplineSurface`：`nurbs-surface.ts` 的 `segmentBSplineSurfaceBrep` 周期分流 + JSDoc。
- `compareStepFiles` / `compareStepBuffers`：`step-compare.ts` 的 `CompareOptions`、`StepCompareResult`、实现逻辑，`step-compare-report.ts` 报告，`node-host/cli.ts` CLI 参数（`compareStepFiles` 位于 `node-host/step-compare-files.ts`，直接透传 `CompareOptions`，无需改文件签名；确认 `node-host` 导出与 `faijs` CLI 导出声明文件同步）。
- `exportStep` / `exportStepInfo`：`export-step.ts` 的 `ExportStepOptions` 与 `exportStepInternal`；库面 `export-model.ts` 的 `ExportOptions` 与透传；`brep/export/step.ts` 的 `exportStepFromSolids` `opts` 与 `levels`。
- `SectionOtherSegment` 增量可选字段（`approx`/`tolerance`/`ellipse`/`parabola`/`hyperbola`）：`sections/contract.ts` 与 `sections/segments.ts`（`loopSegments` 填充逻辑同步补齐，对 `cad.sections` 返回结果是增加可选信息字段；若既有测试存在 `toStrictEqual`/`deepStrictEqual` 快照断言，只同步更新受影响测试的期望对象并保留测试强度，不跳过、不放宽断言）。
- `bandProfiles` 面积精确口径修正：`band-profiles.ts` 的 `ringGreenArea`、`buildIslands` 与 `islands[].area` 写入（同步更新 `band-profiles` 测试中的 `areaExact`/`area` 期望值与注释）。

### 12.2 必须重跑与核对的生成器 / 静态门禁

按 `AGENTS.md` 与 `docs/AGENTS.md` 要求，改了公开类型、JSDoc、`defineOp` `schema/argKeys` 与 `api-namespace.ts` 字面量后执行：

1. `packages/core/scripts/gen-symbol-table.ts`（生成 `packages/core/src/lang/symbol-table.generated.ts`；该文件是 tracked 源文件，随改动一起提交）——确认新生成的符号表包含 `topologyGraph`、`stepEntityIds`、`subShapeExtents`、`subShapeVertices`、`sectionProfile`、`nativeToBspline`（普通函数在 `api-namespace.ts` 字面量中以 ShorthandPropertyAssignment 出现才能被 `gen-symbol-table.ts` 识别，`api-namespace.ts:17-19` 已注明不用 spread 的原因）。跑 `npm run build` 后 `scripts/check-dist-sync.mjs` 在 CI 会校验 dist 与 src 符号表一致。
2. `npm run gen:surface`（`packages/core/scripts/gen-l3-surface.ts`）与 `npx tsx packages/core/scripts/gen-api-dts.ts`（若 `gen-l3-surface` 已内部调用则以其输出为准；核对 `packages/core/src/api-dts` 或对应生成文件 diff 是否包含新签名）。
3. occt-wasm 新方法的分类台账与引擎面生成物：先在 `docs/analysis/2026-12-18-occt-smlib-api-classification.json` 的 `occt` 数组为全部 **14** 个新方法各添加 `{"name":"...","category":"occt-only"}` 条目（当前 `5.33.0` 实际已按上述 `e2eb8e30` 同步 247 个方法，含 5 个已交付方法及独立的 `closestPoints`；9 个未交付方法等上游交付后再登记，避免把不存在的方法写入生成物；缺条目时 `gen-engine-namespaces.ts:129-138` 直接报错），再依次跑 `npm run gen:engine-namespaces`（重生成 `engine-namespaces.generated.ts`）、`npm run scan:occt-ops`（重生成 `occt-op-coverage.json`）、`node scripts/api-surface-snapshot.mjs --write`（`UvPoint` 导出与 `EdgeOnOptions` 扩展会改变公开类型面快照，提交更新后的 `scripts/api-surface-snapshot.json`，验收跑 `--check` 须通过）、`npm run gen-ops-api-inventory`（生成 ops API 清单）。`engine-namespaces` 与 `occt-op-coverage` 的生成 diff 属于预期内变更，随功能一并提交。
4. `packages/core/test-d/` 类型测试：新建 `packages/core/test-d/kernel-queries-and-p2.test-d.ts` 并扩展既有 `packages/core/test-d/public-contracts.test-d.ts`。核对 `tsconfig.type-tests.json` 是否由 `node scripts/gen-type-tests.mjs --write` 生成：若是清单生成文件则新增 `test-d` 文件后必须运行 `node scripts/gen-type-tests.mjs --write` 并保证 `--check` 通过。测试内容用 `expectTypeOf` 正向断言每个新接口字段类型、`sectionProfile` 返回 `SectionProfileResult`、`nativeToBspline` 返回 `Bspline2DResult`、`EdgePcurve` 新增可选字段类型、`edgeOn` 第二参接受 `ReadonlyArray<UvPoint>` 且 `UvPoint` 在测试中显式 import 标注（同时满足类型导出被测试引用的覆盖率门禁）、`EdgeOnOptions` 含 `periodic?: boolean`/`adaptive?: boolean`/`maxSamples?: number`；用 `@ts-expect-error` 负向断言非法方向数组长度过短、非法 `bboxPrecision` 字符串、非法 `topologyShapeMatch` 字符串、`subShapeExtents` 缺 `dir`、`compare` 非法 `bboxPrecision`、`edgeOn(host, 'not-uv')`、`edgeOn(host, e, { periodic: 'yes' })`、`edgeOn(host, e, { adaptive: 'yes' })`。确认所有负向 `@ts-expect-error` 都真实触发错误（未报错会被 tsc 判未使用指令失败）。
5. API 覆盖率门禁：`packages/core/test/api/api-coverage-p0-p1.test.ts` 等 API 参数覆盖测试会检查公开 op/函数参数在测试调用点被覆盖——为每个新函数或扩展 op 的**每一个可选参数/选项字段**写至少一个真实调用测试（例如 `withCurveParams:true/false`、`extents.dir` 与 `extents.tolerance`、`want:'curves'/'faces'`、`strictClosed:true`、`withSourceSolid:false`、`pcurves` 的 `source:'reconstructed'` 与 `'native'`、`edgeOn` 的 `periodic:true/false`、`adaptive:true/false` 与非默认 `maxSamples` 都显式传到调用点），确保参数级覆盖率检查全绿。
6. 文档同步与静态守卫：
   - 同步更新 `docs/api-contract.md` §20.7（`wire-on` 段）与 `docs/api-contract.zh.md` 对应段、`docs/api-contract.i18n.yaml`（当前态描述原生 UV pcurve 路径、`edgeOn` UV 点列/`periodic`、`faceOn` face compound、`adaptive`/`maxSamples`/`adaptivePcurve`），改完先跑 `npx tsx scripts/verify-translation-pairing.ts --write` 刷新一致性记录。
   - `npm run doc-sync`（内含 `check-ops-api-inventory`、`verify-script-face-jsdoc.ts`、`verify-md-links.ts`、`verify-md-wrap.ts`、`verify-translation-pairing.ts`、`verify-type-equiv.ts`、`verify-mermaid.ts`、`verify-export-jsdoc.ts`、`doc-typecheck.ts`、`verify-doc-refs.ts`）。本方案文档在 `docs/plans/` 下，豁免双语配对和硬换行检查，正文也不硬换行、不链接其它 plan 文件；其他代码文件的 JSDoc 修改必须保持 JSDoc 单一标准调用形式（`docs/AGENTS.md` JSDoc 规则：不在 JSDoc 中写历史兼容形式与内部推理）。
   - `npm run typecheck`（`scripts/typecheck-all.mjs` 全部 tsc job）、`npm run lint`（分层 + lint-all）、`node scripts/check-ghost-deps.mjs`、`node scripts/check-workspaces-order.mjs`、`npx madge --circular packages/*/src`。
   - 版本变更分两类处理：升级外部依赖 `occt-wasm` 到 `<occtVer>` 走 npm 安装器并同步根 `overrides.occt-wasm` 与 `package-lock.json`；只有升级 faijs 家族自身版本号时才运行 `npm run set-version -- <ver>`（版本唯一写入端），写完都跑 `node scripts/check-lockstep.mjs`（绝不手改 `package.json` version 或 `@faicad/*` range）。

### 12.3 测试文件清单（本仓 `packages/core/test/`）

测试文件放各包 `test/` 目录（与 `src` 平级，不放 `src` 里，遵守测试卫生），vitest 配置 `allowOnly:false`，不新增未登记 `.skip`：

| 测试文件 | 覆盖内容 |
|---|---|
| `packages/core/test/api/topology-graph.test.ts` | `topologyGraph` 下标与 `getSubShapes`/`EntityRef.ordinal` 一致（face/edge/vertex/solid/shell 逐类核对 `isSame`）；box/圆柱缝边（seam edge 两次 edgeUse、方向相反、`orderInWire` 连续）/双孔板外内环 `isOuter`/`outerWireIndex`/方向 `orientation` 与 `edgeUses` 旋转循环移位对拍；混合 compound（solid + 独立 open shell）与纯 open shell 面集合、`solidIndices`/`shellIndices` 归属；`nativeUvBounds` 与 `api.uvBounds` 一致、`bsplineUvDomain` 与 `faceDetails` 一致；`withCurveParams`/`withSurfaceParams` 时与 `edgeDetails`/`faceDetails` 曲线曲面参数同源一致；`adjacency` 对称性不变量（edge e 在任一 face f 的某个 wire 的 `edgeUses` 中出现（含缝边重复出现）⇔ f 出现在 e 的 `adjacency.faceIndices` 中，`faceIndices` 为该 edge 所属全部去重邻接面的升序集合）；`shells[j].kind`：闭圆柱壳（侧面缝边在侧面 wire 内出现 2 次、上下圆边在侧面与端面各出现 1 次合计 2 次）判 `'closed'`，去掉端盖或只保留侧面外壳的单侧开口壳判 `'open'`，无面 shell 判 `'open'`（不以 `curveIsClosed` 对 shell 调用）；`extents.dir` 开启时与 `subShapeExtents` 同 dir 结果逐项一致；`withStepIds` 干净 STEP 与文本 `ADVANCED_FACE #id` oracle 对拍、非 STEP 来源（如 `box` 建模 Shape）`stepId===null` 且 `diagnostics.codes` 含 `STEPID_SOURCE_UNAVAILABLE`；每次调用前后 `kernel.getShapeCount()` 不变；`topologyGraph` 的 `facePcurves`（`withPcurves:true`）`globalEdgeIndex` 与 `edgeIndex` 双下标映射正确且与 `pcurves(...,{source:'native'})` 参数一致。 |
| `packages/core/test/api/step-entity-map.test.ts` | `stepEntityIds` 五种 `kind`（`face/edge/vertex/solid/shell`）数组长度等于 `getSubShapes` 长度、与 `topologyGraph` 单值 `stepId` 一致；拆包单 solid（`cad.import_step` 非装配路径返回的子 solid）仍命中正确 `ADVANCED_FACE`/`EDGE_CURVE` `#id`；多次导入不同文件后查询子形状不会串用另一文件的 `#id`（同几何形状两次不同编号导入测试隔离 map）；`kernel.releaseAll()` **不影响** C++ `stepReaders_` 显式会话（新导入形状后旧 STEP 来源的子形状仍可在 LRU 会话内正常查到 `#id` 且无悬垂访问）；LRU 逐出（容量 16 压入第 17 个批次）后再次查询被逐出批次的形状自动重开 `openStepReader` 会话且返回的 `stepId` 与逐出前完全一致；显式传 `options.stepText` 的临时会话在调用结束（含抛错路径）后被 `closeStepReader` 关闭、不常驻；非连续/非升序 `#id` 的 STEP 文本（含 `#100`、`#205` 等）返回真实 `#id` 而非内部实体序号（`IdentLabel` 防回归）；方向翻转面（`REVERSED`）与 `ADVANCED_FACE` `same_sense` 组合下 `stepId` 仍指向 `ADVANCED_FACE` 的 `#id` 而非 `PLANE`/`CYLINDRICAL_SURFACE` 的 `#id`。 |
| `packages/core/test/api/subshape-extents.test.ts` | 斜方向 `dir`（如 `[0.3,0.7,0.65]`）下倾斜圆柱/斜圆盘/球/圆环/圆锥与解析闭式极值差 `<=1e-7 mm`（直线/平面/顶点 `<=1e-12`）；对比「错误 AABB 投影值」在斜圆柱样本上确实偏大而本接口值接近解析真值（`GOTCHA:` 注释记录未旋转 AABB 投影错误值与正确极值）；渲染 tessellate 前后结果不变（`useTriangulation:false` 验证）；B-spline 面区间包含密采样真实极值且宽度余量达标；`dir` 零向量/含 NaN/长度非 3 抛 `E_SUBSHAPE_EXTENTS_BAD_DIR`；`kinds` 过滤与 `ordinal` 正确；`whole` 在空过滤（如空几何）下为 `null`；`subShapeVertices` 去重数与 `getSubShapes('vertex')` 一致、孤立顶点包含在内、与 `cad.vertices` 选择器函数互不干扰。 |
| `packages/core/test/api/pcurves-native.test.ts` | `pcurves(shape)` 默认不传第二参返回与基线快照一致（无 `source` 等多余字段）；`source:'native'` 时圆柱侧面直线母线 `line` 的 `C(t)=point+(t-first)*direction` 精确（多点距离 `<1e-12`）、端面圆 `circle` 的 `center/radius/xDir` 参数方程精确、圆柱/球面交线 pcurve `source==='native'` 且 `first/last` 对应参数域；`bspline` 类型 pcurve 的 `knots` 首尾与 `first/last` 一致（节点域对齐验证）且 `exact` 语义符合 §5.2；周期面 seam `PCurve()` 参数方向稳定、沿 wire `orientation=-1` 行走参数反向规则验证；临时句柄数不变；`nativeToBspline` 对 line/bspline `parameterMapping.kind==='identity'` 且同参数求值差 `<1e-12`；对 circle/ellipse（含整圆 4 段、半圆 2 段、椭圆偏心角区间）生成精确二次有理 NURBS（权重含 `cos(Δ/2)`、节点重数 `[3,2..,3]`），按 Möbius 映射 `t(s)` 计算的椭圆/圆点与 `evalBspline2D` 多点距离 `<1e-12`（`GOTCHA:` 测试同时记录不做映射直接同参数求值在非端点处会偏离的事实与偏差量级）；非法输入抛对应 `E_PCURVE_TO_BSPLINE_*` 错误码。 |
| `packages/core/test/api/section-profile.test.ts` | 板（直线+圆孔+弧）、台阶轴、斜切圆柱/圆锥（截出 ellipse 给 `curve:'ellipse'` + `ellipse` 块、抛物线/双曲线给 `parabola`/`hyperbola` 不伪装成 arc）、自由 NURBS 面块（`bspline` + `spline` 且 `approx:true` + `tolerance` 有限数）；平面基右手系 `u×v≈n` 与 `P=P0+x*u+y*v` 逆变换误差 `<1e-12`、2D 原点 `plane.point` 与 `origin` 一致；大坐标远离模型 `point` 下截面仍非空且数值正确（回归 `sections.ts:154-157` 坑）；外环 CCW/内孔 CW 方向与 `makeArcSegment` 角度单位为度一致；`outerSourceFaces`/`holeSourceFaces`/`sourceFaceIndices` 每项都是合法的源 shape `faceIndex` 且截面段在源面 UV/边界上；`want:'curves'` 不建面且 `islands` 环段与 `faces` 模式一致、`areaMethod` 正确；面积：全 line/arc 岛 `areaExact===true` 且面积与手算差 `<1e-9`，含 `ellipse/bspline` `other` 段岛 `areaExact===false`、`area` 与独立 `BRepGProp` 面面积一致；共面平面样本 `diagnostics.codes` 含 `'SECTION_COINCIDENT_FACE'` 且不崩；空截面返回空数组+`'SECTION_EMPTY'`；开放截面链 `strictClosed:false` 进 `openChains`，`strictClosed:true` 抛 `E_SECTION_PROFILE_OPEN_CHAIN`；非法 `normal`/`xAxis` 抛对应参数错误码；多次调用前后 `kernel.getShapeCount()` 完全相等（验证 `checkpoint/releaseSince` 无句柄泄漏，失败路径用触发建面异常样本也断言无泄漏）。 |
| `packages/core/test/api/band-profiles-area-exact.test.ts`（或扩展现有 `band-profiles.test.ts`） | 含 `other` 段轮廓的面积与 `areaExact` 修正：`areaExact` 只在全 `line/arc` 岛为 true；`other` 段岛屿 `area` 取 `surface-gprop` 面积、与 `buildSectionFace` 面积一致（`GOTCHA:` 注释写明修正前 `areaExact` 被硬编码为 `true`、弦线 Green 面积仅为 `0.5*(x1*y2-x2*y1)` 的错误值与修正后正确值）；`line/arc` 主轴 band 既有面积结果不回归。 |
| `packages/core/test/api/wire-on.test.ts`（扩展） | 既有 12 个用例原断言全绿（`samples:1` 直线、周期圆、闭合非周期样条、球面极点 `E_EDGE_ON_DEGENERATE`、柱面跨缝、球面闭合端点 `<1e-6`、带孔面贴柱面、文字轮廓残差 `<1e-5`、`strictTolerance` 的 `tol:1e-9` 拒绝 / `tol:1` 通过、`samples:20` 计时基线、box 抛 `E_FACEON_INPUT_NOT_FACE`）；新增：原生 pcurve 建边结果边带宿主面 pcurve（`pcurves(e,{source:'native'})` 非空）且 `edgeOn` 半圆贴球面/圆柱 `{samples:8,tol:1e-5}` 对结果边按 200 个参数采样 `distToFace < 1e-6`（收紧到原生 UV 插值目标）；`edgeOn` UV 点列输入（平面 `[[0,0],[2,0],[2,2]]` 端点 XY 一致、柱面 UV 圆点列 `{periodic:true}` 闭合且贴面 `<1e-6`、`periodic:true` 首尾重复首点抛 `E_EDGEON_BAD_UV_POINTS`、周期 2 点抛 `E_EDGEON_BAD_UV_POINTS`、`[[0,0]]` 抛 `E_EDGEON_BAD_UV_POINTS`、三元组 `[[0,0,0],[1,2,3]]` 抛 `E_EDGEON_BAD_UV_POINTS`）；`GOTCHA:` 钉住公开 op 传 `[[0,0],[NaN,1]]` 由 `findNonFinite` 抛 `E_ARGS_NOT_FINITE` 而结构非法点列抛 `E_EDGEON_BAD_UV_POINTS` 的分工；`periodic:'yes'` 抛 `E_WIREON_BAD_PERIODIC`、UV 点列 `adaptive:true` 抛 `E_WIREON_BAD_ADAPTIVE`；`faceOn` 纯 face compound（含嵌套纯 face compound）展开面数正确且贴面 `<1e-6`、compound 混入 box/solid 抛 `E_FACEON_INPUT_NOT_FACE` 而不偷抽实体面。 |
| `packages/core/test/api/wire-on-adaptive.test.ts` | `wireOn`/`edgeOn` `adaptive:true`（UV pcurve 自适应）在 `tol` 序列 `[1e-2,1e-3,1e-4,1e-5]` 下 `effectiveSamples` 单调不降且 `strictTolerance:true` 时 `max3dDeviation <= tol`（同高曲率样本对比固定 `samples` 的超差告警与自适应后的收敛改善）；自适应中间候选句柄释放检查（多次调用前后 arena 句柄无随轮数线性堆积泄漏）；`maxSamples` 上限与非正整数 `E_WIREON_BAD_SAMPLES`；`faceOnSurface` 默认行为不变（与基线 `area/edges count/bbox` 一致）；`faceOnSurface` `adaptivePcurve:true` 放宽白名单、`argKeys` 包含新键、与 `pcurveMode:'project'` 组合在高曲率样本误差小于固定 64 点；`fitTol` 在 `adaptivePcurve:true` 时允许 `<1e-4` 的 `tol` 生效；投影失败不漏计 `unmeasuredCount`（`GOTCHA:` 注释写明修复前 `catch{continue}` 导致的错误 `toleranceExceeded=false` 与修复后 `unmeasuredCount>0` 对应 `toleranceExceeded=true` 的正确值）；未知键与非布尔值（`adaptive:'yes'`→`E_WIREON_BAD_ADAPTIVE`，`adaptivePcurve:1`→`E_FACEONSURFACE_BAD_OPTIONS`）错误码及 hint 验证。 |
| `packages/core/test/api/segment-periodic-nurbs.test.ts` | 仅 U 周期、仅 V 周期、双周期、高阶（degree 5/7）、有理 weights 的 NURBS 面在域内区间分段成功；结果子面在 `[u0,u1]×[v0,v1]` 网格点用 `pointOnSurface` 与母面同 `(u,v)` 求值距离 `<1e-9 mm`（参数化保持，不做重新归一化）；`surfaceData`/`faceDetails` 检查返回段面 `bspline.periodicU === false && periodicV === false` 且 `uvBounds` 与 `[u0,u1,v0,v1]` 一致；越界区间抛 `E_SURFACE_SEGMENT_RANGE`（`details` 含 `axis/first/last/domainMin/domainMax`）且调用前后临时句柄全释放（`getShapeCount()` 不变，含 C++ 中途抛错路径）；非周期既有分段测试原样通过。 |
| `packages/core/test/step/step-compare-p2-options.test.ts`（按现有 step compare 测试所在目录放置，先 `Glob packages/core/test/**/step-compare*.test.ts` 选同目录命名） | `bboxPrecision` 默认与 `'precise'` 一致、`'loose'` 保守包含 precise bbox、非法值报错；`topologyShapeMatch` 三档（`off` 不产出字段、`report` 不否决、`gate` 否决并写 `failedChecks`，且 `bboxBypassedByBoolean` 不会覆盖 `gate`）；WL 指纹对直方图相同但连接关系不同的多面体样本给出区分（或 WL digest 可复现稳定性测试）；`formatCompareReport` 在 off 时与基线字符串一致、report/gate 时输出拓扑形状段。 |
| `packages/core/test/node-host/cli.test.ts`（扩展）与 `packages/core/test/api/export-step-non-solid.test.ts`（或现有 export-step 测试文件扩展） | CLI `--bbox-precision` 与 `--topology-shape-match` 合法/非法值解析；`exportStep`/`exportStepInfo`/`exportModelSync` 的 `allowNonSolid` 默认 false 对纯 wire 抛 `E_EXPORT_STEP_NO_SOLID`、`E_EXPORT_STEP_EMPTY` 在 `allowNonSolid:true` 空装配下仍抛；纯 wire 开启后导出非空且重导入 wire/edge 拓扑保留（不散成丢 wire 结构的边集，验证 `levels` 含 `'wire'`）、散边 compound 导出往返边数一致、非 mm `unit` 导出往返尺寸缩放正确、`allowNonSolid:true` 与 `stepFastPath:true` 同传时非 solid 条目安全走 XCAF 不崩。 |

### 12.4 性能基准与执行顺序

- 性能基准放在 `packages/core/bench/*.bench.ts`（如 `kernel-topology-graph.bench.ts`，通过 `npm run bench -w @faicad/faijs` 显式运行），不进默认测试集，不挂慢速固定超时断言。对比指标：百面/千面级模型的 `topologyGraph`（分别开关 `withCurveParams`/`withPcurves`/`withStepIds`）耗时与 `pcurves` 重建模式耗时；`sectionProfile`（`want:'curves'` 不建面 vs `want:'faces'`）相对旧文本/采样剖面链的耗时与源面归属耗时占比。`topologyGraph` 的跨桥次数应集中在 `O(F + W + E)`（每 wire 一次 `wireEdgesOnFace`、每 edge/face 一次既有属性查询），不在逐边环内再叠 `ancestors` 查询；`stepEntityIds` 按 provenance 批次分组每批 1 次跨桥（而非逐子形状 1 次跨桥）；`sectionProfile` 只调用 1 次 `sectionPlane` 求交，其余源面归属在 TS 以 bbox 预筛减少无效 `uvFromPoint` 调用。
- 本地测试顺序（遵守 `AGENTS.md` 的「先自写测试 → 受影响单测 → 静态/快环 CI」流程，严禁靠跑 CI 找 bug）：
  1. 先跑本方案新增/修改的测试文件（`npm run test -w @faicad/faijs -- <files>` 或按包目录 vitest 命令）；
  2. 再单独跑受影响的既有测试：`measure-query`、`sections`、`band-profiles`、`wire-on`、`face-on-surface`/`surface-face`、`nurbs-surface`、`step-compare`、`export-step`、`entity`/`topology`、`symbol-table`、`api-dts-sync`、`api-coverage` 相关测试；
  3. 上述全绿后跑 `npm run typecheck`、`npm run lint`、`node scripts/gen-type-tests.mjs --check`、`node scripts/api-surface-snapshot.mjs --check` 和 `npm run doc-sync`；
  4. 最后按需运行 `node scripts/ci.mjs --profile=static` 或 `--profile=pr-fast`；如一次 CI 出现失败项，记录失败项后后续只重跑失败项，不反复全量重跑 CI。
- 跨仓联调顺序：
  1. `occt-wasm`：已交付的 5 个方法（`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`）已按 5.33.0 最终实现合入并发版；尚未交付的 9 个方法（含 STEP 会话注册表、`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`）按本文后续请求稿另开分支与 PR（本地先编译并跑通测试后再推送）；
  2. `faijs` 本仓：已升级到 `occt-wasm 5.33.0`（commit `e2eb8e30`）；后续实现用 5.33.0 的 5 个方法完成可落地的 TS API/算法与本仓测试（依赖未交付 9 方法的条目等待上游，不伪造可用接口）；
  3. `faijs-native`：同步 `5.33.0` vendored facade 与 `SOURCE-VERSION.txt`（无需新增 `Curve2DData` 字段表）→ 更新 `occt-wasm` 依赖到 5.33.0 → `build-native-all.mjs` 重编原生库 → 重建 `occt-native-host` / `faijs-runtime.js` / runner bundle → 在 `faijs` 完成 `npm run build` 后跑 `faijs-native` 的 Node(wasm) vs native headless 双通道对拍测试（先 5 个已交付薄方法原始返回对拍，后续 9 方法交付后再补）与打包校验（`verify:host-bundle`、`check:no-duplicate-native`、`check:faijs-runtime-ready` 等既有守卫）；
  4. 交付给 `faijs-step` 的接口确认：`faijs-step` 侧随后接入 `topologyGraph`（含 `topologySource` 过渡期选择）、`subShapeExtents`/`subShapeVertices` + `sectionProfile` 临界层扫描与 `band_profiles.mjs` 集成；faijs 本仓只保证接口契约与 Node/native 一致性测试稳定。

## 13. 分阶段实施计划（本仓与跨仓依赖顺序）

| 阶段 | 目标 | 包含工作项 | 交付与退出条件 |
|---|---|---|---|
| Phase 0 | 契约冻结与基线确认 | 冻结 **14 个请求薄方法**的精确签名、`return_type`、`category`、`includes` 与扁平参数槽位数（§11.1 表，槽位全部 `<= 7`）；**上游 5.33.0 已交付其中 5 个**（按 §5.2/§7.2/§3.4/§4.4 最终 API：`curveOnSurfaceData` 复用既有 `CurveData` 2D `z=0`、`interpolateUVCurveOnSurface` 输入 `{u,v}` 默认 `tolerance=1e-9`、`wireEdgesOnFace` 单链校验、`isDegenerate` 更名、`shapeTolerance` 错误消息）；原 `Curve2DData` 结构体提案废止，其余 9 个方法保留为后续请求；冻结 faijs 公开 TS 类型骨架（含 `UvPoint`、`EdgeOnOptions` 新字段）与分类台账（当前 5.33.0 实有 247 个方法，含这 5 个及独立 `closestPoints`） | 5 个已交付方法签名与最终语义无歧义、OCCT 重载签名核对无误；9 个未交付方法明确标注未交付；本文档评审通过 |
| Phase 1 | occt-wasm 查询/拓扑/曲线/会话薄原语（外部前置；5.33.0 已交付 5 个，其余 9 个待后续） | **已交付**：`shapeTolerance`、`isDegenerate`、`wireEdgesOnFace`、`curveOnSurfaceData`（复用 `CurveData`，无新结构体）、`interpolateUVCurveOnSurface`（`{u,v}` + 默认参数与 `tolerance=1e-9` + `TopLoc_Location`）；**未交付待后续 PR**：`optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、STEP 4 方法与 `stepReaders_` 会话注册表、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment` | `occt-wasm` 已在 5.33.0 发版并通过上游测试（已合入 PR #726）；后续 9 个方法按 skill 要求本地先编译并跑通测试后再提 PR（不阻塞当前 5.33.0 集成）；普通查询调用前后 `getShapeCount()` 不变 |
| Phase 2 | faijs K-01 + K-02 + WP1（拓扑图、stepId、方向极值、原生 pcurve） | 基于 Phase 1 薄方法与既有 `getSubShapes`/`ancestorsIndexed`/`curveData`/`curveIsClosed`/`surfaceData`/`uvBounds` 等纯 TS 组装：`topologyGraph`/`stepEntityIds`（provenance LRU 容量 16 + 显式 `stepText` 临时会话）/`subShapeExtents`/`subShapeVertices`（共享 `computeExtentsOnHandles` + `located` + `optimalBoundingBox`）普通函数与 `api-namespace` 挂载；`pcurves` `source` 选项（共享 `collectNativePCurves`）与 `nativeToBspline`；对应分类台账条目与 `gen:engine-namespaces`/`scan:occt-ops`；`test-d`、API 覆盖测试 | Phase 2 全部新增测试（含 `shells[].kind` 闭壳规则、`stepId` 会话生命周期、`GOTCHA:` 极值与 Möbius 映射用例）与 `measure-query`/`entity` 受影响测试全绿；`test-d` typecheck 通过；Node(wasm) 下达标、句柄净增长为 0 |
| Phase 3 | occt-wasm construction 薄方法 + faijs K-03 + WP3 + WP2 的 `wire-on` 部分 | occt-wasm：`interpolateUVCurveOnSurface` 已随 5.33.0 交付（7 槽，`NCollection_HArray1` 插值 + `MakeEdge` + `Loc`/`BuildCurves3d`）；`bsplineSurfaceNotPeriodic`/`bsplineSurfaceSegment` 仍待后续上游 PR。faijs：`sectionProfile`（**0 新 `occt-wasm` 方法**，纯 TS 编排既有 `sectionPlane` + `uvFromPoint`/`pointOnSurface`/`classifyPointOnFace` 归属 + `loopSegments`/`chainLoopsDetailed` 扩展组装；同步面积口径与 `bandProfiles` 修正）、周期 `segmentBSplineSurface`（依赖尚未交付的 `bsplineSurfaceNotPeriodic`/`bsplineSurfaceSegment`，先留请求/待办）、`wire-on.ts` 原生 pcurve 建边切换 + UV pcurve `adaptive`（`assembleEdgeUVSamples`）+ UV 点列/`periodic` + `faceOn` compound 展开 + `unmeasuredCount` 修复 + `UvPoint` 导出 | `interpolateUVCurveOnSurface` 已按 5.33.0 通过上游测试；剖面与 `wire-on` 可执行部分测试全绿（`wire-on.test.ts` 既有 12 用例与新增 `<1e-6` 贴合、UV 点列、compound、自适应单调性与 `GOTCHA:` 用例全绿）；无悬垂/泄漏句柄；WP3/WP2 相关生成物（含 `api-surface-snapshot`）同步更新；周期分段条目等上游交付后再验收 |
| Phase 4 | faijs 不依赖新 facade 方法的独立工作项（可与 Phase 1～3 并行开发） | `faceOnSurface` 的 `adaptivePcurve`（纯 TS/L1 编排既有 `pointOnSurface`/`uvFromPoint`/`interpolatePoints`/`projectPointOnEdge`）；`compare` 的 `bboxPrecision`/`topologyShapeMatch` + 报告 + CLI flag（复用现有 `getBoundingBox`）；`exportStep`/`exportModelSync` 的 `allowNonSolid` 与 `'wire'` 层级 | 各自默认兼容测试与新增行为测试全绿；CLI 帮助/测试同步；无类型与 lint 错误 |
| Phase 5 | WP6 native 同步、双通道对拍与本仓收口 | `faijs-native` vendored facade 同步到 `occt-wasm 5.33.0` 与 `SOURCE-VERSION.txt` 更新（**无需** `Curve2DData` 字段块，`CurveData` 字段表已有）、`build-native-all.mjs` 重编、`occt-native-host`/`faijs-runtime.js`/runner 重建；`faijs` 已通过 npm 安装器升级 `occt-wasm` 到 `^5.33.0` 并同步根 `overrides`（commit `e2eb8e30`）；`faijs-native` 双运行时对拍测试（先 5 个已交付薄方法原始返回对拍，后续 9 方法交付后再补，再 `topologyGraph`/`stepEntityIds`/`pcurves`/`sectionProfile`/`segmentBSplineSurface`/`edgeOn`/`wireOn`/`faceOn` 几何对拍）；本仓 `npm run build` 后生成物、`api-surface-snapshot --check`、`doc-sync`、`typecheck`、`lint` 与分阶段 CI | 双通道 `deepStrictEqual`（或对拍项规定的数值容差且整数下标/字段严格相等）通过；本仓 static/pr-fast 门禁通过；安装冒烟（`pack-smoke`）通过 |

各功能点完成且测试通过后按项目既有 git 流程提交推送（提交前 `git pull` 同步远端、显式路径 `git add` 涉及文件与重新生成的 tracked 文件）。

修订记录：2027-01-02 按 `occt-wasm 5.33.0` 最终 API 修订本文档；按用户要求“必须也修改了，不准提交”，本次对本文档的本地修订**不执行 git add/commit/push**。
