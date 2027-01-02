# 2027-01-01 faijs 内核拓扑/极值/剖面查询与 P2 能力开发方案（occt-wasm 最小 5 方法版）

> 状态：方案（未实施）
> 日期：2027-01-01（2027-01-02 按 `occt-wasm 5.33.0` 最终 API 修订）
> 方案出处：Kimi-K3.2-Flash + WorkBuddy
> 方案范围：跨仓 `occt-wasm` 请求面收敛为 **5 个薄方法、0 个新结构体、0 个新 ReturnType**；其余拓扑遍历、子形状归属、极值聚合、UV 采样与周期展开均由 faijs TS 基于既有原语完成，STEP `#id` 映射本期不交付。
> 代码基线：`faijs` `@faicad/faijs` `0.59.0`（依赖 `occt-wasm ^5.33.0`）；上游 5 个薄原语已由 PR #726 合入 `occt-wasm` 并随 npm `5.33.0` / crate `8.12.0` 发布，其中 `degeneratedShape` 最终命名为 `isDegenerate`；`occt-wasm 5.33.0` 另包含独立新增的 `closestPoints`（不属于本方案 5 方法范围）；OCCT 本地源码树 `C:\my\Faicad\OCCT\src`
> 实施范围：本仓（`faijs`）的公开类型、API 装配、TS 契约与算法、测试与生成物；跨仓前置（`occt-wasm` 5 个薄原语、`faijs-native` 同步、`faijs-step` 消费侧切换）以接口契约与外部交付物形式列出

## 0. 用户原话

本次会话用户请求原话：

> 阅读文档：
> - `C:\my\Faicad\faijs-step\docs\plans\2026-12-31-step2faijs-faijs-kernel-interface-requests.md`
> - `C:\my\Faicad\faijs-step\docs\plans\2026-12-31-step2faijs-kernel-boundary-and-section-levels-plan.md`  和 docs/2027-01-01-faijs-p2-cross-repo-improvement-plan.md
> 分析设计是否合理？请在理解了需求后，直接从0开始写新的文档，先写一份faijs的开发方案文档。

逆向工程需求讨论中的用户原始诉求原话：

> 我的目的不是导出svg。我的目的是拿到精确的剖面曲线，方便参数化重建。你去看../faijs-step项目，它在逆向的过程中，是自己逐层扫描step文件拿到边界数据的，这个能否通过occt内置算法实现？

> 我记得之前faijs-step/scripts目录还有逐层扫描step文件的，当时拿到的是精确的解析曲线吗？也能够用OCCT内置api实现吗？还有，之前逐层扫描碰到的难点是不知道应该扫描哪些层，其实主要是关注几何轮廓突变的层，代表有新的实体，这个能用OCCT解决吗？

UV 映射与精确 pcurve 路线整合的用户请求原话：

> 这里还有一份方案docs/plans/2027-01-01-exact-pcurve-surface-edge-mapping-plan.md， 其设计是否合理？请把它的需求和api变更（可能需要调整）整合进我们写的这份文档里。

> 那么，根据之前的两份方案，还有当前的代码现在，请写一份新的整合的方案，把occt-wasm和faijs需要的改动和api实现细节都写出来。

> faijs的api里，faceOnSurface ，faceOn区别是什么？

> faceOn为什么是采样呢？能否不是采样呢？

> 精确 pcurve 路径（计划中的 M6），到底写在哪里？

第三方边界与最小请求的用户请求原话：

> 请重新审视你的occt-wasm的api的设计，occt-wasm是第三方的项目，必须和faijs隔离。occt-wasm 只封装 OCCT 已有原语/API，尽量 1:1 透传。不要把它当成业务逻辑层。

> 还有，occt-wasm是别人的项目，提这么多修改意见，很难被接受，真正必须occt-wasm提供的最小的api是哪些？

> 好的，就按你的“最小请求 = 5 个方法”，重写整份方案"C:\my\Faicad\faijs\docs\plans\2027-01-01-faijs-kernel-topology-section-p2-plan.md"，请写一份新的文档，不要直接改原方案。

2027-01-02 按上游最终 API 修订时的用户请求原话：

> 那么请升级faijs的occt-wasm版本。然后请找到昨天写的文章，根据最新的api修正设计。

## 1. 需求拆解、目标与非目标

### 1.1 需求项与 faijs 交付面映射

| 编号 | 需求项 | faijs 公开交付面 | 形态 | 内核依赖（5 方法内）与其他既有原语 |
|---|---|---|---|---|
| K-01 | 跨层 B-Rep 引用链拓扑图、原生 UV 域、开壳/混合 compound 面集合 | `cad.topologyGraph(shape, opts?)` 及 TS 导出 `topologyGraph` | 返回纯数据的普通函数（非 `defineOp`） | 5 方法：`wireEdgesOnFace`、`isDegenerate`、`shapeTolerance`；既有：`getSubShapes`、`subShapesIndexed`、`ancestorsIndexed`、`outerWire`、`shapeOrientation`、`curveIsClosed`、`curveData`、`surfaceData`、`uvBounds`、`isSame`、`curveParameters`、`curvePointAtParam`。**不含 `stepId` 映射**（§3.6 延后） |
| K-02 | 任意方向 `dir` 的子形状紧极值与去重顶点 | `cad.subShapeExtents(shape, opts?)`、`cad.subShapeVertices(shape)` 及 TS 导出 | 返回纯数据的普通函数 | 5 方法：`shapeTolerance`、`isDegenerate`；既有：`getBoundingBox(shape,{precise:true,useTriangulation:false})`、`located`、`getSubShapes`、`vertexPosition`、`curvePointAtParam` |
| K-03 | 任意平面精确剖面曲线/带孔面域、源面归属、共面退化诊断 | `cad.sectionProfile(shape, opts)` 及 TS 导出 | 返回纯数据的普通函数 | 0 个新方法；既有：`sectionPlane`、`getBoundingBox`、`getSubShapes`、`curveData`、`curvePointAtParam`、`uvFromPoint`、`pointOnSurface`、`classifyPointOnFace`、`surfaceData`、`ancestorsIndexed` + 5 方法中的 `shapeTolerance`、`isDegenerate`；`segments.ts` 的段生成/`section-face.ts` 的 `chainLoopsDetailed` 复用并做计划内增量扩展 |
| WP1 | 原生 `BRep_Tool::CurveOnSurface` pcurve；`cad.pcurves` 区分来源；2D NURBS 转换 | `pcurves(shape, opts?)` 新增可选 `source`；`PcurveData`/`EdgePcurve` 增量字段；`nativeToBspline(p)` 纯函数 | `pcurves` 仍为普通函数；`nativeToBspline` 纯 TS | 5 方法：`curveOnSurfaceData`、`shapeTolerance`；既有 `getSubShapes`、`curveParameters`、`surfaceType`、`uvBounds` |
| WP2 | `edgeOn`/`wireOn`/`faceOn` 切到原生 UV pcurve 建边；`edgeOn` 支持 UV 点列与 `periodic`；`faceOn` 支持 face compound 展开；`adaptive`/`maxSamples`；`faceOnSurface.adaptivePcurve` | `EdgeOnOptions` 扩选项；导出 `UvPoint`；`EdgeOnPrecision.unmeasuredCount`；`FaceOnSurfaceOptions.adaptivePcurve` | 既有 `defineOp` 原地扩展 | 5 方法：`interpolateUVCurveOnSurface`；既有 `curveParameters`、`curveIsClosed`、`curveIsPeriodic`、`curvePointAtParam`、`pointOnSurface`、`projectPointOnEdge`、`uvFromPoint`、`interpolatePoints`；采样/去重/周期收尾/自适应全在 faijs TS |
| WP3 | `segmentBSplineSurface` 支持周期、高阶、有理 NURBS | 既有 `segmentBSplineSurface`（签名不变，解除周期报错） | 既有 `defineOp` | 0 个新方法；纯 TS 移植 OCCT `BSplCLib::PrepareUnperiodize`/`BSplCLib::Unperiodize`（曲面版 `BSplSLib::Unperiodize`）做周期展开，再走既有 `segmentSurfaceData`（Böhm）+ `nurbsSurfaceBrep`；既有 `nurbsSurface`/`pointOnSurface` 仅作测试 oracle |
| WP4 | `compareStepFiles`/`compareStepBuffers` 的 `bboxPrecision` 与 `topologyShapeMatch` | `CompareOptions`、`StepCompareResult`、报告与 CLI flag | 既有接口增量字段 | 0 个新方法；既有 `getBoundingBox(shape, options)`；`topologyShapeMatch` 复用 `topologyGraph` 组装 |
| WP5 | `exportStep`/`exportStepInfo` 允许导出纯 wire/edge/非实体拓扑 | `ExportStepOptions.allowNonSolid?`、`ExportOptions.allowNonSolid?` | 既有函数选项扩展 | 0 个新方法；`brep/export/step.ts` 展平层级补 `wire` |
| WP6 | Node(wasm) 与 native 双运行时同接口、对拍与运行时同步 | `getOcctKernel()` 上 5 个新方法在两个运行时同一 TS 包装、同一 C++ 原语 | 上游 occt-wasm 5 方法已由 PR #726 合并并随 `5.33.0` 发版；本仓做 `faijs-native` 同步与对拍 | `faijs-native` 同步 vendored facade（到 `5.33.0`，含 `closestPoints`）并重编；**无新结构体，无需补 `STRUCT_FIELDS`/`STRUCT_SPECS`** |

### 1.2 目标

1. 逆向取证所需的 B-Rep 引用链（`solid → shell → face → wire → 有序带方向 edgeUse → edge`）与原生 UV 域直接从 OCCT 拓扑给出，替代文本引用链解析与采样首尾猜测。
2. 精确剖面交线、闭合带孔面域、段级源面归属、任意方向极值、原生 p-curve 作为内核精确查询能力暴露给宿主；解析曲线保持解析参数与类型，非解析交线如实给出曲线类别、NURBS 控制数据与公差。
3. 默认行为兼容：`pcurves` 默认重建模式结果逐字节不变；`edgeOn`/`wireOn`/`faceOn` 公开选项、错误码、返回 Shape 包装不变，Shape 输入内部升级为原生 pcurve；`faceOnSurface` 默认不变；WP3 把原本抛错的周期输入变为可执行，非周期结果不变；WP4/WP5 新选项默认关闭/保持默认口径。
4. Node(wasm) 与 native 共享同一份 faijs TS 业务逻辑与同一份 `occt-wasm` 薄 C++ 原语，不维护两套拓扑遍历、剖面组装或 p-curve 读取代码。
5. **对第三方 `occt-wasm` 的修改请求收敛为 5 个方法**：全部复用既有 `FacadeParam`、既有 `ReturnType`、既有 C++/TS 返回结构体（`CurveData`、`ShapeId`、`VectorShapeIds`、`Double`、`Bool`）；不新增结构体、不新增 ReturnType、不改 Rust crate、不改 emitter、不改既有方法签名。业务聚合、遍历、采样、周期展开、旋转、2D 投影全部在 faijs TS。

### 1.3 非目标（边界划分）

- 不做工程图/剖视图渲染语义（HLR/SVG/hatch/标注/半剖/旋转剖）。
- `cad` 面不引入网格/三角化兜底；查询无 BREP 句柄直接报错。
- 不把「扫描哪些层」的业务判定放进 faijs core：`subShapeExtents`/`subShapeVertices`/`sectionProfile` 是精确原语；临界层合并、band 签名、去噪、新实体层判定属于 `faijs-step`。
- 不在 faijs core 用正则扫 STEP 文本补 `stepId`。**本期不交付 STEP `#id` 映射**（§3.6）：它需要 `STEPControl_Reader` 会话与实体号 provenance，超出 5 方法最小集；`topologyGraph` 不暴露 `stepId`/`withStepIds`，`stepEntityIds` 公开函数延后到后续独立请求（可选 2 方法 `importStepWithEntityIds` + `stepEntityIds`，见 §3.6），本期不向 `occt-wasm` 提任何 STEP 方法。
- 不修改 BTPP v1 二进制格式，`session.topology()` 既有扁平摘要通道保持原样。
- `wireOn`/`edgeOn`/`faceOn` 切换原生 pcurve 不改 `sketchOnSurface` 与 `geometry2d/bridge/on-surface.ts` 的 `sampleEdgeAsHostUV`/`unwrapPeriodicU` 导出与单测；不改 `faceOnSurface` 非自适应默认路径、`nonPlanarFace`、`fillSurface`、`makeFaceOnSurface`。
- 不做解析曲线 `(X,Y)` 零采样直译解析 2D 曲线增强路径，不新增 `edgeOnSurfaceExact`。
- `occt-wasm` 不承担 faijs 业务编排；不要求它提供 `optimalBoundingBox`、`shapePositionIn`、`seamOnFace`、`bsplineSurfaceNotPeriodic`、`bsplineSurfaceSegment`、`Curve2DData`、STEP 会话方法。

### 1.4 仓库职责分工

| 仓库/包 | 本方案职责 | 明确不承担 |
|---|---|---|
| `occt-wasm`（第三方薄绑定，外部前置） | 上游已交付（PR #726，`5.33.0`）5 个 `MethodSpec`（全部内联 `CustomBody` + 既有参数/返回类型）：`curveOnSurfaceData`、`interpolateUVCurveOnSurface`、`wireEdgesOnFace`、`shapeTolerance`、`isDegenerate`；`occt_kernel.h` 补 5 个成员函数声明；TS `OcctKernel` 补 5 个薄包装（含 worker proxy）；codegen 生成 kernel.cpp/bindings.cpp/kernel_generated.rs；上游测试、README 与 release-please 发版已完成 | 不新增结构体/ReturnType/Rust crate 字段/emitter 分支；不写 faijs `TopologyGraph`/`SectionProfile`/UV 采样去重/方向旋转/周期展开/STEP 会话缓存；不引用 faijs 类型 |
| `faijs` / `packages/core`（本仓主体） | 公开 TS 类型与契约；在 TS 编排 5 方法 + 既有薄原语完成：拓扑图组装、`subShapesIndexed` 映射、邻接/归属/缝边推导、方向旋转+`getBoundingBox` 极值聚合、原生 pcurve 2D 解码与 `nativeToBspline`、剖面 2D 投影/解析参数/源面归属/面积、WP2 UV 采样/去重/周期/自适应/compound 展开、WP3 周期展开 TS 移植+Böhm 分段、WP4/WP5、生成物/测试/文档 | 不修改第三方库约定；不在 faijs 模拟 OCCT BOP/`Geom2dAPI_Interpolate`/`BRep_Tool::CurveOnSurface`/`BRep_Tool::Tolerance`/`BRep_Tool::Degenerated`/`BRepTools_WireExplorer`（这 5 个由薄原语提供）；周期 unperiodize 与 Böhm 分段是 B-spline 线性代数变换，按 OCCT 算法纯 TS 移植并有对拍 |
| `faijs-native`（外部前置） | 同步 vendored `occt-wasm-facade`（含 `SOURCE-VERSION.txt`/generated C++/ts），重新运行既有 codegen 与 `build-native-all.mjs`，确认 5 个新方法出现在 C ABI/transport/raw-shim 且不在 `facade-gaps.cpp` 桩表里；重编原生库、`occt-native-host`、`faijs-runtime.js`、runner；跑 native 对拍 | 不新增任何结构体字段表；不写 native 专用算法分支；不要求 BTPP v2 |
| `faijs-step`（消费方） | 用 `topologyGraph` 替换 `buildBrepGraph` 数据源；用 `subShapeExtents`/`subShapeVertices`+`sectionProfile` 做临界层扫描、band 签名与去噪；保留文本/P 层 oracle | 不维护第二份拓扑/剖面实现；`stepId` 映射等后续 `stepEntityIds` 交付后再接入 |

## 2. 架构设计与跨运行时契约

### 2.1 设计原则与基线锚点

1. `occt-wasm` 是第三方 OCCT 薄绑定层，只做「校验 + 调用 1 个（或同方法内极小且既有的）OCCT 原语 + 返回既有结构」。本方案对它只提 5 个方法，每个方法都能用一两句 OCCT 原语解释：`BRep_Tool::CurveOnSurface`、`Geom2dAPI_Interpolate + BRepBuilderAPI_MakeEdge + BRepLib::BuildCurves3d`、`BRepTools_WireExplorer`、`BRep_Tool::Tolerance`、`BRep_Tool::Degenerated`。
2. `occt-wasm` 既有返回约定：结构化记录用 Embind 值结构体（`BBoxData`/`CurveData`/`SurfaceData` 等，`occt_kernel.h` 定义、`emitter.rs` 绑定、TS 包装 `try/finally` 读成纯 JS 对象后释放）；多句柄返回 `VectorShapeIds` + `BatchScope`；标量直接返回。本方案 5 方法全部沿用这些既有类型，**0 新结构体、0 新 ReturnType**。
3. `WASMTIME_MAX_PARAMS = 16`（`Vector*`/`String`/`Bytes` 各占 2 槽，标量/句柄各占 1 槽）；5 方法最大扁平槽位 7（`interpolateUVCurveOnSurface` = 1+2+2+1+1），全部进 Embind、WASI C-ABI 与 Rust crate `kernel_generated.rs`，无 `MethodKind::Skip`。
4. `occt-wasm` codegen 边界：`facade/include/occt_kernel.h` 手写且跟踪；`facade/src/kernel.cpp` 手写，本方案不动；`cargo xtask codegen` 生成 `generated/kernel.cpp`、`generated/bindings.cpp`、`crate/src/kernel_generated.rs` 三个跟踪文件，`generated/wasi_exports.cpp` 不跟踪；`wasm.br` 由 CI `scripts/reembed-wasmbr.sh` 重嵌。
5. `occt_kernel.h` 既有 `CurveData` 定义与注释：`kind/first/last/params/hasBSpline/bspline`；`params` 布局 line=`[Location xyz, Direction xyz]`（`Location` 是参数 `t=0` 处的点，不是 `t=first` 处，直线求值为 `Location + t*Direction`），circle/ellipse/hyperbola/parabola=`[frame(location xyz, axis xyz, xDirection xyz), 半径/焦距...]`，frame 的 `axis × xDirection = yDirection`；`bspline` 复用 `NurbsCurveData{degree, rational, periodic, knots, multiplicities, poles(flat xyz), weights}`，其中 `knots` 与 `multiplicities` 是**平行数组的 distinct knots**（`knots` 长度 = `multiplicities` 长度，非展开重节点数组），非有理曲线 `weights` 为空数组（faijs `PcurveData.weights` 约定为非有理时全 1，两者转换时显式处理）。**本方案的 2D pcurve 就编码在这个既有结构里**（§5.2），不新增 `Curve2DData`。
6. emitter 的 `emit_custom_body` 只 `catch (const Standard_Failure&)`（转 runtime_error）；WASI C 外壳另 catch `std::exception`。因此 5 个方法的 `setup_code` 内**不写内层 try/catch**；输入/类型/构造错误用 `throw Standard_ConstructionError(...)` / `throw Standard_DomainError(...)`（均为 `Standard_Failure` 子类）抛出，由生成外壳统一包装；唯一例外是 `interpolateUVCurveOnSurface` 的相邻点距离校验（5.33.0 最终实现）显式 `throw std::runtime_error("interpolateUVCurveOnSurface: points k and next are closer than the tolerance")` 以带出具体点下标，其余分支仍抛 `Standard_*`。
7. 既有可复用的 occt-wasm 方法（已核实签名）：`getSubShapes(id, type): ShapeHandle[]`、`subShapesIndexed(shapeId, partId, shapeType): number[]`（part 内每个该 kind 子形状映射到 whole 中的 0 基 ordinal，顺序与 `getSubShapes(partId, shapeType)` 一致——两者读同一 `TopologyIndex::of(kind)` 有序 map，`positionOf` = `FindIndex(s)-1`）、`ancestorsIndexed(shape, subType, ancestorType): {offsets: Int32Array, values: Int32Array}`、`outerWire(face)`、`shapeOrientation(id): 'forward'|'reversed'|'internal'|'external'`、`isSame(a,b): boolean`、`curveIsClosed(id)`、`curveIsPeriodic(id)`、`curveParameters(edge): {first,last}`、`curvePointAtParam(edge,t): {x,y,z}`、`curveData(edge): CurveData`、`surfaceData(face): SurfaceData`、`surfaceType(face): string`、`uvBounds(face): {uMin,uMax,vMin,vMax}`（TS 包装返回 `UVBounds` 对象，**不是 `[u0,u1,v0,v1]` 元组**）、`getBoundingBox(shape, options?: {precise?:boolean; useTriangulation?:boolean} | boolean)`（默认 precise true / useTriangulation false；precise 走 C++ `getBoundingBox` = `addPreciseBounds`：B-spline/Bezier 面经 `surfaceExtremes` 后 `faceBox.Enlarge(Precision::Confusion())` 固定外扩 1e-7，其余面与非面内边/顶点走 `BRepBndLib::AddOptimal` 不外扩；loose 走 `getBoundingBoxLoose` = `BRepBndLib::Add`）、`located(id, matrix12): ShapeId`、`uvFromPoint(face,{x,y,z}): {u,v}`、`pointOnSurface(face,u,v): {x,y,z}`、`classifyPointOnFace(face,u,v): 'in'|'on'|'out'`、`projectPointOnEdge(edge,{x,y,z}): {point,tangent,parameter}`、`interpolatePoints(points: Vec3[], periodic?): ShapeId`、`sectionPlane(shape, origin:{x,y,z}, normal:{x,y,z}): ShapeId`（内部 `BRepAlgoAPI_Section`，`!IsDone() || HasErrors()` 抛错）、`iterShapes(id): ShapeHandle[]`、`checkpoint()/releaseSince(mark)/shapeCount/releaseAll()`。arena 机制（已核实 `config.rs`）：句柄 id 由 `nextId_` 单调递增分配、**除 `releaseAll()` 外永不复用**；`release(id)` 即 `arena_.erase(id)`（对不存在/已释放 id 重复调用安全不抛错）；`releaseSince(mark)` 只清除当前存活且 `id >= mark` 的 arena 项，**不回退 `nextId_`**，重复调用安全。
8. faijs 侧既有结构：`wire-on.ts` 当前 `sampleEdgeAsHostUV` + `dedupeAdjacent` + `raw.interpolatePoints` 3D 插值建边，`measureBuiltEdgeOnPrecision` 在 `projectPointOnEdge` 抛错时 `continue` 漏计；`faceOnSurface` `pcurveMode:'project'` 固定 64 等分；`segmentBSplineSurface` 的 `normalizeSurfaceData` 对周期抛 `E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC`，非周期走 JS `segmentSurfaceData` + `nurbsSurfaceBrep`；`exportStep` 展平 `levels=['solid','shell','face','edge']`；`compare` 全部走 `kernel.getBoundingBox(...)`。这些是 §6～§10 的改动锚点。

### 2.2 为什么仍然是「occt-wasm 薄原语 + faijs 单一 TS 组装」

`faijs-native` 向 faijs 注入的就是 `occt-wasm` 的 `OcctKernel` 实例（仅底层 transport 走 koffi 到原生库），原生库编译的正是 vendored `third_party/occt-wasm-facade` 的 `kernel.cpp`。因此把 5 个最小原语加进 `occt-wasm` facade ⇒ 经既有 codegen/transport 自动在 native 生效，faijs 只有一份 TS 逻辑；BTPP v1 继续服务旧快路径，不升级 BTPP v2。

### 2.3 `occt-wasm` 最小 5 方法边界（摘要，完整规格见 §11.1）

| # | 方法 | 参数 | 返回（既有类型） | category | 槽位 | faijs 用途 |
|---|---|---|---|---|---|---|
| 1 | `curveOnSurfaceData` | `edgeId: ShapeId, faceId: ShapeId` | `CurveData`（2D 编码，z=0） | `curve` | 2 | WP1 `pcurves(source:'native')`、`topologyGraph(withPcurves)`、`collectNativePCurves`；有存储 pcurve 或平面边界边可投影，否则抛错 |
| 2 | `interpolateUVCurveOnSurface` | `faceId: ShapeId, uvFlat: VectorDouble, paramsFlat: VectorDouble, periodic: Bool, tolerance: Double` | `ShapeId` | `construction` | 7 | WP2 `edgeOn`/`wireOn`/`faceOn` 原生 pcurve 建边、UV 点列输入、自适应；TS 包装输入 `{u,v}`，`tolerance` 默认 `1e-9`（相邻点最小间距） |
| 3 | `wireEdgesOnFace` | `wireId: ShapeId, faceId: ShapeId` | `VectorShapeIds` | `topology` | 2 | K-01 面→wire→有序带方向 edgeUse、缝边判定、`isSeam`；wire 不能构成面内单链时抛错（不返回部分链） |
| 4 | `shapeTolerance` | `id: ShapeId` | `Double` | `query` | 1 | K-01/02/03、WP1 pcurve 公差参考；仅 vertex/edge/face，返回值不小于 `1e-7` |
| 5 | `isDegenerate` | `id: ShapeId` | `Bool` | `query` | 1 | K-01 `degenerated`/`isSeam` 排除退化边、K-02 退化边极点极值、K-03 退化边过滤、WP2 退化边预检；仅 edge |

不向 `occt-wasm` 请求的周边能力及 faijs 侧实现方式（本设计边界约定）：紧极值用既有 `getBoundingBox(precise:true,useTriangulation:false)` 配合 `located` 旋转（§4）；part 子形状到 root 的下标映射用既有 `subShapesIndexed` + 局部 `isSame`（§2.5/§3.2）；缝边用 `wireEdgesOnFace` 同面出现次数统计（§2.5）；周期曲面展开由 faijs TS 移植 OCCT `Unperiodize` 后走既有 Böhm 分段（§8）；2D pcurve 复用既有 `CurveData` 的 z=0 编码（§5.2）；STEP `#id` 映射本期不做（§3.6 延后）。

### 2.4 句柄与临时对象生命周期

arena 底层事实（已核对 `occt-wasm` `config.rs`）：`arena_` 为 `std::unordered_map<uint32_t, ArenaEntry>`，`nextId_` 单调递增、除 `releaseAll()` 外不复用 id；`release(id)` 即 `arena_.erase(id)`（对不存在/已释放 id 重复调用不抛错）；`releaseSince(mark)` 只删除当前存活且 `id >= mark` 的项、**不回退 `nextId_`**。C++ 中 `makeWire`/`makeFace`/`makeCompound` 等生成的新 `TopoDS_Shape` 持有子形状的独立 TShape 引用，因此父形状句柄存活不依赖子形状在 arena 里的句柄是否已释放；但返回给调用方的**顶层产物句柄本身**绝不能被回收。

1. **只读不写 arena**：`curveOnSurfaceData`（栈上 `Geom2dAdaptor_Curve`/`CurveData`）、`shapeTolerance`、`isDegenerate` 在 C++ 不调用 `store()`；TS 断言调用前后 `shapeCount` 不变。
2. **多句柄**：`wireEdgesOnFace` 用 `BatchScope result(*this, boundaryUses)` 逐个 `result.add(use)`（`BatchScope::add(const TopoDS_Shape&)` 内部 `store` 并返回 id，不写 `add(store(...))`）、`return result.take()`；若 wire 的边界边块（FORWARD/REVERSED 直接子边）数量与 `BRepTools_WireExplorer` 实际走过数量不等，抛 `Standard_DomainError("the edges of the wire do not form one chain on the face")`，绝不返回部分链；异常中途展开由 `BatchScope` 析构清理未 `take()` 的句柄。TS 拿到后映射序号，随后在 `finally` 中 `raw.release` 这些临时句柄或由外层 `checkpoint/releaseSince` 统一回收（`release` 幂等安全，但同一代码路径只用一种回收口径以免心智负担）。
3. **单句柄构造与所有权移交**：`interpolateUVCurveOnSurface` 先用 `BRep_Tool::Surface(face, loc)` 取带 `TopLoc_Location` 的面并最后 `edge.Move(loc)`（保证 pcurve/3D 边随面位置一致），成功时 `return store(edge)`，中间对象在栈上，异常时不遗留 arena 句柄。faijs 侧所有新建且尚未移交的句柄统一登记在局部 `owned = new Set<BrepHandle>()`：需要提前释放时只从 `owned` 中取出并 `delete` 后 `raw.release`；`makeWire`/`makeCompound` 等父形状句柄**成功**创建后，子边句柄的 TShape 已被父形状持有，可从 `owned` 移除并按需释放子句柄（保留返回的父形状句柄 `wire`/`comp`/面句柄并从 `owned` 移除）；外层 `try/catch` 只对 `owned` 中剩余句柄逐个释放后原样抛出，`try/finally` 同样只清 `owned` 剩余项。禁止对已经移交或已 `delete` 出 `owned` 的句柄再走第二套独立释放逻辑；任何外层 `releaseSince(mark)` 范围内的产物句柄（要返回给调用方的 wire/edge/face/compound 句柄）要么在 `mark` 之前产生（非本函数新建的顶层句柄），要么在返回前复制到新句柄并把旧句柄留给 `releaseSince`（本方案优先用 `owned` 精确释放而不依赖 `releaseSince` 保留产物）。
4. **纯数据返回 API 的生命周期基线**：`topologyGraph`/`subShapeExtents`/`subShapeVertices`/`sectionProfile`/`pcurves` 返回纯数据，其 `const mark = raw.checkpoint()` 必须在取得输入 `root`/`host` 句柄之后、创建任何临时句柄之前记录；所有中间临时句柄（`outerWire`、`getSubShapes` 子句柄、`sectionPlane` 交线 compound 及其 `getSubShapes` 边句柄、`located` 旋转形状、`iterShapes` 递归中间句柄、串环 `reverseShape` 句柄、建面临时 wire/face 句柄等）统一在 `try/finally { raw.releaseSince(mark) }` 回收，单测断言调用前后 `shapeCount` 净增长为 0（`raw.release` 清过的项在 map 中已不存在，`releaseSince` 不会重复触碰）。
5. **无 STEP 会话状态**：本期 `occt-wasm` 不保存跨调用 reader/状态，`releaseAll()` 语义不变。

### 2.5 拓扑下标与显示拾取拓扑边界

1. **唯一 ordinal 口径**：`topologyGraph`/`subShapeExtents`/`subShapeVertices` 的 `solidIndex/shellIndex/faceIndex/edgeIndex/vertexIndex` 一律等于 `getSubShapes(brepOf(shape), kind)` 的 0 基下标，也等于 `EntityRef.ordinal`。禁止用裸 `TopExp_Explorer` 出现次数当下标（会重复计缝边/共享边）。
2. **wire 内 edgeUse → 全局 edgeIndex 的纯 TS 映射**：对每条 wire，取 `unique = getSubShapes(wireHandle,'edge')` 与 `pos = subShapesIndexed(rootHandle, wireHandle, 'edge')`（二者读同一 `TopologyIndex` map，顺序一一对应，`pos[j]` 是 `unique[j]` 在 root 全局 edge 序中的 0 基 ordinal 或 `-1`）；对 `wireEdgesOnFace(wireHandle, faceHandle)` 返回的每个 `useHandle`，在 `unique` 中找 `isSame(useHandle, unique[j])` 的 j（`isSame` 忽略方向；wire 边数通常很小，必要时可用 `subShapeHashes` 做桶加速），则 `edgeIndex = pos[j]`；若 `pos[j] < 0` 或找不到抛 `E_TOPOLOGY_GRAPH_INTERNAL`。每个临时 `useHandle` 由外层 `mark/releaseSince` 或 `finally` 中的 `release` 统一回收。
3. **face 内唯一边 → 全局 edgeIndex 的同类映射**：`unique = getSubShapes(face,'edge')`（与 `pcurves` 的 `edgeIndex` 定义一致，缝边只占一项）与 `pos = subShapesIndexed(root, face, 'edge')` 直接一一对应；`collectNativePCurves` 与 `facePcurves[f].items[i].globalEdgeIndex` 直接用 `pos[i]`，不需要逐边 `isSame`。
4. **`isSeam` 判定与 `edgeUses` 覆盖边界**：对每个面，统计该面所有 wire 的 edgeUse 映射后的全局 `edgeIndex` 出现次数 `countInFace`；`isSeam = !degenerated && countInFace > 1`（`edgeUses` 在 `isSeam` 回填前不依赖自身字段，按面收集完全部 use 后统一回填）。依据：OCCT 中闭合曲面/圆柱侧面的缝边在同一面的边界 wire 里被走两次（一正一反），而普通共享边在两个不同面中各出现一次；非流形边在同一面被引用超过一次时同样满足计数式——JSDoc 写明 `isSeam` 是「同一面边界 wire 引用次数 >1 且非退化」的图论定义。`wireEdgesOnFace` 底层 `BRepTools_WireExplorer` **只枚举 FORWARD/REVERSED 边并跳过 `TopAbs_INTERNAL`/`TopAbs_EXTERNAL` 边**（OCCT 源码硬跳过），因此 `edgeUses`/`orderInWire` 是边界遍历使用序列，不包含 INTERNAL/EXTERNAL 边；`TopologyEdgeUse.orientationCode` 实际只会为 `'forward'|'reversed'`（类型保留 4 枚举与 `shapeOrientation` 对齐）。验收用圆柱侧面缝边 `isSeam=true`（两次 use、`orientation` 相反、`orderInWire` 不同且连续）、上下端面圆边 `isSeam=false`、球面极点退化边 `degenerated=true/isSeam=false` 锁定。
5. **shell 闭合判定**：`shells[j].kind = 'closed'` 当且仅当该 shell 含至少一个面、shell 内所有面的每条 wire 均 `curveIsClosed`、且 shell 的每个非退化边在 shell 内所有面的 `edgeUses` 总出现次数恰为 2；否则 `'open'`（无面 shell 判 `'open'`，不对 `curveIsClosed` 传 shell；shell 内若有 INTERNAL/EXTERNAL 边因其不进 `edgeUses` 不参与计数，记 diagnostic `TOPOLOGY_GRAPH_SKIPPED_NONMANIFOLD_EDGE`）。圆柱侧面带两端盖：缝边在侧面 wire 出现 2 次，圆边在侧面+端面各 1 次合计 2 → closed；去掉端盖：圆边只出现 1 次 → open。
6. **与显示拾取拓扑分层**：`brep/brep-topology.ts` 的 `SelectorRuntime`/`faceIds` 是显示 mesh 拾取哈希域，与 tessellation 绑定；本方案 `faceIndex/edgeIndex` 是精确 B-Rep 几何拓扑下标。`TopologyFaceRecord`/`TopologyEdgeRecord` 只提供数字下标 `faceIndex`/`edgeIndex`（与数组下标一致），**不另造 `faceKey`/`edgeKey` 字符串键**；JSDoc 写明该下标不等于显示拾取 `F<hash>`，也不等于 STEP 实体号。

### 2.6 平台与错误契约

- K-01/K-02/K-03/WP1 原生 pcurve 均为 OCCT 专用能力：普通函数开头 `assertKernelFor('<apiName>', 'occt')`，并检查 `brepOf(shape)` 非空，否则抛既有 `E_SHAPE_TYPE_NO_BREP`；不改变 `defineOp` 只收 `brep` 槽的约定，不扩 L1 `BrepEngineApi`（新原语经 `getOcctKernel()` 直接调用 `OcctKernel` 方法，不是新 `cad.<op>` 脚本 op）。
- 参数错误（非有限数、零方向、未知枚举、非法区间、非法 UV 点列）在 TS 边界抛带 `.hint` 的 `FaijsError`；内核异常（无 pcurve、插值/建边失败、MakeFace 失败）由 TS 捕获非 `FaijsError` 的内核异常包装成对应 `E_*` 错误码并附 `details.kernelMessage`，绝不返回伪造空精确结果。空几何或平面不相交返回空数组/diagnostic，不报错。

## 3. K-01：`topologyGraph`

### 3.1 公开 TypeScript 契约

文件：`packages/core/src/api/topology-graph/index.ts`（普通函数，挂 `api/api-namespace.ts` 字面量、`QUERY_TRACE_NAMES`、core `index.ts` 导出）。

```ts
export type Vec3 = [number, number, number]

export interface TopologyGraphOptions {
  /** 为 true 时 edges[i] 附 curveKind 与 CurveData（既有 raw.curveData）。默认 false；curveKind 始终输出。 */
  withCurveParams?: boolean
  /** 为 true 时 faces[i] 附 surfaceType、nativeUvBounds、bsplineUvDomain 与 SurfaceData（surfaceType/nativeUvBounds/bsplineUvDomain 始终输出）。 */
  withSurfaceParams?: boolean
  /** 为 true 时附 facePcurves（原生 pcurve，经 curveOnSurfaceData 采集）。默认 false。 */
  withPcurves?: boolean
  /** 给定向时给 faces/edges/vertices 附该方向极值（与 subShapeExtents 同一 dir 口径）。 */
  extents?: { dir: Vec3 }
}

export interface TopologyEdgeUse {
  /** wires[] 数组下标。 */
  wireIndex: number
  /** wire 内有序出现序号（从 0 连续递增；缝边两次出现各占一条）。 */
  orderInWire: number
  /** 全局去重 edge 下标（edges[] 下标）。 */
  edgeIndex: number
  /** 1 = forward，-1 = reversed（wireEdgesOnFace 不产出 internal/external）。 */
  orientation: 1 | -1
  /** 原始 shapeOrientation 字符串（实际取值 'forward'|'reversed'，类型保留完整枚举）。 */
  orientationCode: 'forward' | 'reversed' | 'internal' | 'external'
  /** 是否缝边（同一面边界 wire 引用次数 >1 且非退化）。 */
  isSeam: boolean
  degenerated: boolean
}

export interface TopologyWireRecord {
  wireIndex: number
  faceIndex: number
  /** 是否外环（由 outerWire(face) 的 isSame 判定；无 outerWire 时 false）。 */
  isOuter: boolean
  closed: boolean
  edgeUses: TopologyEdgeUse[]
}

export interface TopologyFaceRecord {
  faceIndex: number
  surfaceType: string
  /** 由 raw.uvBounds 返回的 UVBounds 对象原值拷贝组装（非元组下标读取）。 */
  nativeUvBounds: { uMin: number; uMax: number; vMin: number; vMax: number }
  /** 仅 B-spline 面给出曲面节点域；其他为 null。 */
  bsplineUvDomain: { uMin: number; uMax: number; vMin: number; vMax: number } | null
  shellIndex: number | null
  solidIndex: number | null
  /** 该面自身 direct wires 的全局 wires[] 下标，顺序与 `getSubShapes(face,'wire')` 一致。 */
  wireIndices: number[]
  outerWireIndex: number | null
  /** withSurfaceParams:true 时给出既有 SurfaceData。 */
  surface?: SurfaceData
  /** extents 开启时给出该面极值。 */
  extents?: SubShapeExtentItem
}

export interface TopologyEdgeRecord {
  edgeIndex: number
  /** 非退化边为 curveType(edge) 返回名；isDegenerate 为 true 的边固定为 'degenerated'（避免 BRepAdaptor_Curve 对无 3D 曲线边抛错或回退到面上 pcurve 类型）。 */
  curveKind: string
  faceIndices: number[]
  /** 该边出现过的全局 wires[] 下标，升序去重（缝边在同一个 wire 只算一个 wireIndex，出现次数见该 wire.edgeUses）。 */
  wireIndices: number[]
  /** withCurveParams:true 且非退化边时给出既有 raw.curveData；退化边不输出 curve（不提供有歧义的退化曲线参数）。 */
  curve?: CurveData
  extents?: SubShapeExtentItem
}

export interface TopologyVertexRecord {
  vertexIndex: number
  position: Vec3
  faceIndices: number[]
  edgeIndices: number[]
  extents?: SubShapeExtentItem
}

export interface TopologySolidRecord { solidIndex: number; shellIndices: number[]; faceIndices: number[] }
export interface TopologyShellRecord { shellIndex: number; kind: 'closed' | 'open'; solidIndex: number | null; faceIndices: number[] }
export interface TopologyAdjacencyRecord {
  edgeIndex: number
  /** 升序去重的邻接面下标：edge 在 face 的任一 wire edgeUse 中出现（含缝边两次）⇔ face 在列表中。 */
  faceIndices: number[]
}

export interface TopologyFacePcurvesItem extends EdgePcurve { /** 该面内第 edgeIndex 条唯一边的全局 edge 下标。 */ globalEdgeIndex: number }
export interface TopologyFacePcurves { faceIndex: number; items: TopologyFacePcurvesItem[] }

export interface TopologyGraph {
  schemaVersion: 1
  counts: { solids: number; shells: number; faces: number; wires: number; edges: number; vertices: number }
  solids: TopologySolidRecord[]
  shells: TopologyShellRecord[]
  faces: TopologyFaceRecord[]
  wires: TopologyWireRecord[]
  edges: TopologyEdgeRecord[]
  vertices: TopologyVertexRecord[]
  adjacency: TopologyAdjacencyRecord[]
  /** withPcurves:true 时按 faceIndex 升序排列；与 faces 一一对应（无 pcurve 面 items 为空）。 */
  facePcurves?: TopologyFacePcurves[]
  diagnostics: { codes: string[]; notes: string[] }
}

export function topologyGraph(shape: Shape, options?: TopologyGraphOptions): TopologyGraph
```

内部实现函数（同文件导出供同包 `step-compare.ts` 使用，不挂 `cad`）：`topologyGraphFromHandle(raw: OcctKernel, root: ShapeHandle, options?: TopologyGraphOptions): TopologyGraph`——不执行 `assertKernelFor`/`brepOf`、不获取也不释放 `root` 句柄；公开 `topologyGraph(shape, options)` 只做 `assertKernelFor('topologyGraph','occt')` + `brepOf(shape)` 后调用 `topologyGraphFromHandle(raw, root, options)`。

说明：`wires[]` 是面内边界环出现项（同一 TShape wire 被两张面共享时在两面的记录中各有一项，`wireIndex` 是数组下标）；`edgeUses` 只存在于每个 `wires[i]` 上（拓扑图顶层没有独立 `edgeUses` 数组，正文单独写「`edgeUses`」时均指各 `wires[i].edgeUses` 或其汇总视图）；`solids/shells/faces/edges/vertices` 的 index 均为 `getSubShapes` 全局 ordinal。`diagnostics.codes` 典型：`TOPOLOGY_GRAPH_EMPTY`、`TOPOLOGY_GRAPH_NO_OUTER_WIRE`、`TOPOLOGY_GRAPH_INTERNAL`；本期无 `STEPID_SOURCE_UNAVAILABLE`，因为不暴露 `stepId` 字段。

### 3.2 TS 组装流程（使用 5 方法中的 `wireEdgesOnFace`、`shapeTolerance`、`isDegenerate`）

1. `topologyGraphFromHandle(raw, root, options)`：先校验 options（`dir` 长度 3、全有限、长度 > 0，只有 `extents` 需要；未知键抛 `E_TOPOLOGY_GRAPH_BAD_OPTIONS`）；`const mark = raw.checkpoint()`（此时 `root` 句柄由调用方在 mark 前持有）。
2. `const facesH = raw.getSubShapes(root,'face')`、`edgesH = raw.getSubShapes(root,'edge')`、`verticesH = raw.getSubShapes(root,'vertex')`、`solidsH = raw.getSubShapes(root,'solid')`、`shellsH = raw.getSubShapes(root,'shell')`；这些数组下标即公开 ordinal。
3. **面归属**：`ancestorsIndexed(root,'face','shell')` 转置为 `face→shell`；`ancestorsIndexed(root,'face','solid')` 转置为 `face→solid`；`ancestorsIndexed(root,'shell','solid')` 转置为 `shell→solid`；`ancestorsIndexed(root,'edge','face')` 转置为 `edge→face`。注意 `ancestorsIndexed`（`TopExp::MapShapesAndAncestors` 系）**包含** INTERNAL/EXTERNAL 边，而 `wireEdgesOnFace` 不含它们：因此 `edges[].faceIndices`/`adjacency` 一律以 wire `edgeUses` 推导结果为公开权威，仅对 `shapeOrientation(edgeH)` 为 `'forward'|'reversed'` 的边断言其与 `ancestorsIndexed` 反查结果一致；若发现 `ancestorsIndexed` 含而 `edgeUses` 不含的面关联，仅记 diagnostic `TOPOLOGY_GRAPH_SKIPPED_NONMANIFOLD_EDGE` 并把受影响 faceIndex 补入 `edges[e].faceIndices` 与对应 `adjacency[e]`（同时保证该 face 的 `edgeUses` 不伪造），不抛内部不一致错误。
4. **面内 wire/edgeUse**：
   - 对每个面 `f`：`const wireHs = raw.getSubShapes(faceH,'wire')`（面自身 direct wires；若为空则 face wireIndices=[]、outerWireIndex=null 并记 diagnostic）；`let outerH: ShapeHandle|null` 尝试 `raw.outerWire(faceH)`（失败则 null，记 `TOPOLOGY_GRAPH_NO_OUTER_WIRE`）。
   - 对每条 wire `w`：`const useHs = raw.wireEdgesOnFace(wireH, faceH)`（若 wire 的边在该面上不构成单链，内核抛错，整个 `topologyGraph` 包装为 `E_TOPOLOGY_GRAPH_INTERNAL` 并附 `details.kernelMessage`，不返回部分 edgeUse）；`const unique = raw.getSubShapes(wireH,'edge')`；`const pos = raw.subShapesIndexed(root, wireH, 'edge')`（`pos.length===unique.length`，`pos[j]` 为 `unique[j]` 在 root 全局 edge 序中的 0 基 ordinal，-1 表示不在 root；若长度不等立即抛 `E_TOPOLOGY_GRAPH_INTERNAL`）；按 §2.5 对每个 use 找 j → `edgeIndex=pos[j]`；`orientationCode = raw.shapeOrientation(useH)`（`wireEdgesOnFace` 只产出 `'forward'|'reversed'`）、`orientation = orientationCode === 'forward' ? 1 : -1`；`degenerated = raw.isDegenerate(useH)`；先记录临时 `useInfo`，同一面全部 wire 完成后按 `countInFace` 回填 `isSeam = !degenerated && countInFace(edgeIndex) > 1`。
   - `closed`：`raw.curveIsClosed(wireH)`（底层 `BRep_Tool::IsClosed` 对 wire 判定边界闭合，不对 shell/face 传）。
   - `isOuter`：`outerH !== null && raw.isSame(wireH, outerH)`；`outerWireIndex` 是该面第一条 `isOuter` 的 wire 全局 `wireIndex`（找不到则 null）。
5. **边与顶点记录**：先取 `degE = raw.isDegenerate(edgesH[e])`（全局每条边只查一次并缓存为布尔数组供 `degenerated` 复用）；`curveKind = degE ? 'degenerated' : String(raw.curveType(edgesH[e]))`（非退化边走 `BRepAdaptor_Curve::GetType()`，与 `edgeDetails.curveKind` 同源；退化边固定 `'degenerated'`，不依赖 `curveType` 的 3D/pcurve 兜底）；`edges[e].faceIndices` 由上一步各面 `wires[i].edgeUses` 收集并升序去重（INTERNAL/EXTERNAL 补充项按第 3 条并入）；`wireIndices` 该边在各面 wire 出现项下标升序去重；顶点 `vertices[i].position` 必须把 `raw.vertexPosition(v)` 返回的 `{x,y,z}` 对象转成元组：`const vp = raw.vertexPosition(vh); position = [vp.x, vp.y, vp.z]`（公开 `Vec3` 是元组，occt-wasm `Vec3` 是 `{x,y,z}` 接口，二者不可直接赋值）。
6. **shell kind**：按 §2.5 第 5 条，从 `edgeUses` 统计每个 shell 内每个非退化 edge 的总出现次数与每面 wire 闭合状态；`solidIndex` 取 shell→solid 反查（无则 null）。
7. **可选参数**：
   - `withSurfaceParams:true`：对每个面 `raw.surfaceData(faceH)` 填入 `surface`；`surfaceType=String(surfaceData.kind)`（未开 `withSurfaceParams` 时 `surfaceType` 取 `raw.surfaceType(faceH)`）；`nativeUvBounds` 直接展开 `const b=raw.uvBounds(faceH)` 得 `{uMin:b.uMin,uMax:b.uMax,vMin:b.vMin,vMax:b.vMax}`（`uvBounds` 返回对象，禁止 `b[0]` 下标访问）；`bsplineUvDomain` 当且仅当面类型为 `'bspline'` 时计算：把 `knotsU/multiplicitiesU` 展开为升序重复数组 `ku`（长度 `= sum(mults)`），`uMin=ku[degreeU]`、`uMax=ku[ku.length-1-degreeU]`，V 同理，否则 `null`。该公式与 `measure-query` 既有 `bsplineDomainOf` 完全一致；实现时把该纯函数抽到共享模块 `api/measure-query/bspline-domain.ts`（内部导出 `bsplineDomainOf`，参数为 `{degreeU,degreeV,knotsU,knotsV,multiplicitiesU,multiplicitiesV}`），`faceDetails` 与 `topologyGraph` 共用，不复制第二份，并保留既有 `faceDetails` 单测。为省跨桥：`surfaceType`/`nativeUvBounds` 默认就调 `raw.surfaceType(faceH)` 与 `raw.uvBounds(faceH)`；`bsplineUvDomain` 需要 `surfaceData`，只在 `surfaceType==='bspline'` 或 `withSurfaceParams:true` 时读取 `surfaceData`（`withSurfaceParams:true` 时 `surface` 与 `bsplineUvDomain` 共用同一次 `surfaceData` 读取，`surfaceType` 复用其结果 `kind`）。
   - `withCurveParams:true`：仅当 `!degE`（第 5 步 `isDegenerate` 结果）时写 `edges[e].curve = raw.curveData(edgesH[e])`，非退化边 `curveKind` 可直接取该 `curve.kind`（第 5 步 `curveType` 与 `curveData` 二选一读取，不重复跨桥）；退化边不写 `curve` 键。
   - `withPcurves:true`：调用 §5.3 的共享 `collectNativePCurves(raw, root, facesH)`（返回每面 `{...FacePcurves, faceLocalEdgeHandles}`），转为 `facePcurves[f] = { faceIndex: f, items: native[f].pcurves.map((it,i)=>({...it, globalEdgeIndex: posFace[i]})) }`，其中 `posFace = raw.subShapesIndexed(root, facesH[f]!, 'edge')`（顺序与 `getSubShapes(facesH[f]!,'edge')` 一致，与 `collectNativePCurves` 内部 `edgeIndex` 定义相同）；断言 `posFace.length===native[f].pcurves.length` 且 `posFace[i]>=0`，否则抛 `E_TOPOLOGY_GRAPH_INTERNAL`；返回前不携带 `faceLocalEdgeHandles` 等内部字段（只构造公开对象）。
   - `extents`：复用 §4.2 的 `computeExtentsForHandles(raw, entries, dir)`：传 `facesH.map((h,i)=>({kind:'face' as const,index:i,handle:h}))`、edges/vertices 同构 entries，分别把返回的 item 按 index 挂到 `faces[i].extents`/`edges[i].extents`/`vertices[i].extents`；同一方向只构造一次旋转矩阵；`computeExtentsForHandles` 判定 `conservative` 需要的 face `surfaceType` 复用第 7 步已读结果（传入可选预计算 `Set<BrepHandle>` 或映射，避免重复跨桥读 `surfaceType`）。
8. `finally { raw.releaseSince(mark) }`；公开返回对象前不携带任何句柄或内部字段。

### 3.3 与 `EntityRef.ordinal`、`getSubShapes` 的一致性

验收逐类检查 `topologyGraph(shape).faces[i]`/`edges[i]`/`vertices[i]`/`solids[i]`/`shells[i]` 与 `getSubShapes(shape,kind)[i]` 的 `isSame` 为 true；`faces[f].wireIndices` 顺序与 `getSubShapes(face,'wire')` 一致；`edgeUses` 的 `orderInWire` 从 0 连续、`edgeIndex` 全局去重、`orientation` 与 `shapeOrientation(useHandle)` 一致（`useHandle` 临时句柄在 `releaseSince(mark)` 前比对）；对不含 INTERNAL/EXTERNAL 边的普通流形/开壳模型满足邻接对称不变量 `f ∈ adjacency[e].faceIndices` ⇔ 存在属于 face f 的 wire `w` 且其 `edgeUses` 含该 e 的一条 use（含 INTERNAL/EXTERNAL 边的模型按 §3.2 第 3 条的补充规则断言 `edgeUses` 推导项 ⊆ `faceIndices` 且额外项仅来自 `ancestorsIndexed` 的 INTERNAL/EXTERNAL 归属）。

### 3.4 薄原语支撑与 TS 组装对照

| 数据 | 来源 | 说明 |
|---|---|---|
| solid/shell/face/edge/vertex 集合与 ordinal | 既有 `getSubShapes` | 唯一顺序事实源 |
| 面→wire 与 wire 内边序 | 既有 `getSubShapes(face,'wire')` + 新 `wireEdgesOnFace(wire,face)` | `wireEdgesOnFace` 按 `wireId` 自身方向（含 `getSubShapes(face,'wire')` 已合成的面方向）输出有序边使用，不额外乘 `faceId` 方向；跳过 INTERNAL/EXTERNAL 边；wire 的边界边在该面上不构成单链时抛错而不返回部分链（§11.1.3） |
| use→全局 edgeIndex | 既有 `subShapesIndexed` + `isSame` 局部匹配 | 纯 TS 下标映射；不依赖跨 reader 的 shape map |
| use orientation | 既有 `shapeOrientation` | 实际产出 `'forward'|'reversed'`（类型保留完整 4 枚举） |
| degenerated / seam | 新 `isDegenerate` + 面内计数 | `degenerated` 直接给内核布尔；`isSeam` 由同面非退化出现次数 `>1` 导出 |
| face shell/solid、edge face | 既有 `ancestorsIndexed` | 转置为正向索引 |
| 曲面类型、UV 域、曲线类型/参数 | 既有 `surfaceData`/`surfaceType`/`uvBounds`/`curveData` | 与 `faceDetails`/`edgeDetails` 同源 |
| 面内 pcurve | 新 `curveOnSurfaceData` | 见 §5 |

### 3.5 空几何/混合 compound/开壳

- 混合 compound（solid + 独立 open shell）：`faces[]` 包含所有 face 子项（两来源都在），`faces[f].solidIndex`/`shellIndex` 按祖先索引如实填（独立 open shell 的 `solidIndex=null`、对应 `shells[j].kind='open'`）；`shells[]` 全量包含（含无 solid 的壳）。纯 open shell 输入同理。
- 空 compound：返回全空数组 + `counts` 全 0 + `diagnostics.codes` 含 `TOPOLOGY_GRAPH_EMPTY`，不抛错。
- 极点/退化边：`vertices` 含退化边的顶点（`vertexPosition` 同坐标也只有在同一 `TopologyIndex` 去重后保留各自的 vertexIndex，不合并不同 TShape）；退化边 `edges[].curveKind` 固定 `'degenerated'`，即使 `withCurveParams:true` 也不写 `edges[].curve`；`isDegenerate` 仅对 edge 合法，TS 只对 `useH`/`edgeH` 调用，不对 wire/face/vertex 调用。

### 3.6 STEP `stepId` 映射：本期范围外（延后）

- 结论：**本期不向 `occt-wasm` 请求 STEP 会话方法，`topologyGraph` 不包含 `stepId` 字段与 `withStepIds` 选项，不新增公开 `cad.stepEntityIds`**。原因：`primaryIdByShape` 映射只能来自 `STEPControl_Reader` 的 `TransferReader`/`StepModel`（`XSControl_TransferReader::ShapeResult(ent)` 的 `TopoDS_Shape` 绑定同一 reader 的 TShape 树），跨 reader 用 `TopTools_ShapeMapHasher`/`IsSame` 必然对不上（H1：每个 reader 独立建 TShape 树，`IsSame` 比较 TShape 指针+Location，跨 reader 永远 false），无法用无状态薄方法拼出；它不属于 5 方法最小集。
- 影响：`faijs-step` 的拓扑图消费方暂以 `topologyGraph` 的 B-Rep ordinal 与自身文本 P 层 oracle 对齐，不依赖 `stepId`；`topologyGraph` 契约后续可纯增量加 `stepId?: number | null` 与 `withStepIds?: boolean`（加字段不破坏现有消费者）。
- 未来独立请求（**不计入本期 5 方法**，需 `occt-wasm` 愿意再收时再发）：最小 2 方法方案——`importStepWithEntityIds(data: Bytes): ShapeId`（`STEPControl_Reader` 读入 + `TransferRoots`，在 root 句柄关联的 `ArenaEntry` 缓存 `Shape→#id` 的 `primaryIdByShape`，与 keptTopology 同生命周期，不新增长期会话表）与 `stepEntityIds(rootId: ShapeId, shapeIds: VectorShapeIds): VectorInt`（平行数组，未命中 `-1`；`#id` 用 `StepData_StepModel::IdentLabel(ent)` 取真实 `#id`，按 `ShapeResult(ent)` 的 `IsSame` 匹配）。在此之前不写任何 STEP 文本解析或会话缓存代码。

## 4. K-02：`subShapeExtents` 与 `subShapeVertices`

### 4.1 公开 TS 契约

文件：`packages/core/src/api/subshape-extents.ts`（普通函数；`vertices` 名字已被 `cad` 既有选择器占用，故用 `subShapeVertices`）。

```ts
export type SubShapeKind = 'solid' | 'shell' | 'face' | 'wire' | 'edge' | 'vertex'

export interface SubShapeExtentsOptions {
  /** 方向向量（会被归一化；数组长度非 3、长度 <1e-12 或分量非有限数抛 E_SUBSHAPE_EXTENTS_BAD_DIR）。 */
  dir: Vec3
  /** 过滤子形状类别（合法值为 SubShapeKind 6 种含 'wire'；默认 ['solid','shell','face','edge','vertex'] 不含 wire，输出顺序按该数组顺序再按 index 升序；未知类别抛 E_SUBSHAPE_EXTENTS_BAD_KIND）。 */
  kinds?: SubShapeKind[]
  /** 可选 ordinal 过滤：对每个被选 kind 应用同一白名单；非整数或 <0 抛 E_SUBSHAPE_EXTENTS_BAD_ORDINAL，>= 该 kind 总数的项忽略。 */
  ordinals?: number[]
}

/** 单个子形状沿 dir 的极值（模型空间沿 dir 投影区间，单位 mm）。 */
export interface SubShapeExtentItem {
  kind: SubShapeKind
  index: number
  min: number      // min p·dir（已由 dir 归一化，故为长度 mm）
  max: number
  /** 是否来自含固定外扩的保守包围盒：仅当 source==='bbox' 且该子形状（面自身或所含面）存在 surfaceType 为 'bspline'|'bezier' 的面时为 true；其余均为 false。 */
  conservative: boolean
  /** 极值数据来源：'bbox'（located + getBoundingBox(precise:true,useTriangulation:false)）或 'vertex'（vertex 本身/退化边顶点的 vertexPosition 投影，精确值）。 */
  source: 'bbox' | 'vertex'
  /** source==='bbox' 时旋转后沿 dir 的包围盒区间（与 min/max 相等，供诊断）；source==='vertex' 时省略。 */
  bboxMin?: number
  bboxMax?: number
}

export interface SubShapeExtentsResult {
  schemaVersion: 1
  units: 'mm'
  dir: Vec3         // 归一化后的单位方向
  items: SubShapeExtentItem[]
  /** 所有 items 的汇总区间；items 为空时为 null。conservative 为 contributing items 的逻辑或（任一来源含固定外扩则提示整体宽度可能含外扩余量）。 */
  whole: { min: number; max: number; width: number; conservative: boolean } | null
}

export function subShapeExtents(shape: Shape, options: SubShapeExtentsOptions): SubShapeExtentsResult
export function subShapeVertices(shape: Shape): Vec3[]   // 全局去重后的顶点坐标列表（按 getSubShapes(vertex) 序去重）
```

说明：`subShapeVertices` 的确定性定义为：返回按 `getSubShapes(shape,'vertex')` 顺序首次出现去重的顶点坐标列表 `[x,y,z]`；去重键为三个 double 按 `String(v)`（`-0` 规范化为 `0`）拼接的精确值，不引入距离容差合并（同一位置但不同 TShape 顶点合并为一项，不同坐标即使差 1e-15 也保留）；`subShapeExtents({kinds:['vertex']})` 给逐 vertex ordinal 极值；JSDoc 明确 `subShapeVertices` 是几何点列表，与 `cad.vertices` 链式选择器互不干扰。

### 4.2 任意方向极值实现（基于既有 `located` + `getBoundingBox`）

- 原理：对单位方向 `d`，构造正交右手矩阵 `R`（`det(R)=+1`），其第 0 行为 `d^T`，使 `(R p)·e_x = p·d`。显式构造：选与 `d` 点积绝对值最小的坐标单位轴 `h`（`X/Y/Z` 中确定性选取；并列按 `X<Y<Z`），`e2 = normalize(h - (h·d)d)`，`e3 = d × e2`；`R` 的三行为 `d`、`e2`、`e3`（手性验证：`e2 × e3 = d`，故 `det(R)=d·(e2×e3)=1`）。于是对任意 `p`：`x' = (R p)_x = p·d`，故旋转后轴对齐包围盒满足 `xmin' = min(p·d)`、`xmax' = max(p·d)`。
- `located` 矩阵布局（已从 `occt-wasm/xtask/src/codegen/config.rs:1548-1561` 核实）：`raw.located(h, matrix12)` 把 12 个数按 `gp_Trsf::SetValues(a11,a12,a13,a14,a21,a22,a23,a24,a31,a32,a33,a34)` 传入，即 **3×4 行优先、平移在第 3/7/11 位**，点变换为 `p' = R p + t`。因此本方案传 `matrix12 = [R[0][0],R[0][1],R[0][2],0, R[1][0],R[1][1],R[1][2],0, R[2][0],R[2][1],R[2][2],0]`（旋转矩阵按行展开，`t=0`）。实现必须写单测：对已知顶点 `v`（先由 `raw.vertexPosition(vh)` 的 `.x/.y/.z` 取分量），旋转后顶点 `p0 = raw.vertexPosition(getSubShapes(raw.located(edge, matrix12), 'vertex')[0])`（返回 `{x,y,z}` 对象），断言 `p0.x`、`p0.y`、`p0.z` 与 `(R v)` 的 x、y、z 分量差均 `<1e-12`，锁定矩阵方向不反（测试完释放 `located` 与 `getSubShapes` 临时句柄）。
- 对非退化/非顶点类子形状句柄 `h`（`kind` 为 `face/wire/shell/solid`，以及非退化的 `edge`）：`rotH = raw.located(h, matrix12)`（临时句柄，登记到局部 `owned` 集合并由 `finally` 释放）；`box = raw.getBoundingBox(rotH, { precise: true, useTriangulation: false })`（occt-wasm TS 包装签名 `getBoundingBox(shape, options?: BoundingBoxOptions \| boolean)`，返回 `{xmin,ymin,zmin,xmax,ymax,zmax}` 纯对象）；`min=box.xmin`, `max=box.xmax`, `bboxMin=min`, `bboxMax=max`, `source='bbox'`。若 `getBoundingBox` 或 `located` 对非退化形状抛内核异常（如空几何），**不降级成 5 点参数采样冒充极值**，而是包装抛 `FaijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', ...)`（附 `details.kind/index/kernelMessage`；`details` 不返回任何伪造 `min/max`）。`getBoundingBox` 的 `precise:true` 走 C++ `addPreciseBounds`（`TopExp_Explorer` 遍历面 + 非面内边 + 非边内顶点：B-spline/Bezier 面经 `surfaceExtremes` 后固定 `faceBox.Enlarge(Precision::Confusion())`，其余面与边/顶点走 `BRepBndLib::AddOptimal`；`TopExp_Explorer` 根类型等于查找类型时包含根本身，单 face/单 edge 输入不会漏根），`useTriangulation:false` 保证与显示三角化无关。
- 矩阵构造边界：`dir` 数组长度非 3、长度 `<1e-12` 或分量非有限抛 `E_SUBSHAPE_EXTENTS_BAD_DIR`；归一化后再构造 `R`；选与 `d` 点积绝对值最小的坐标轴 `h`（并列按 `X<Y<Z`）保证 `|h·d| <= 1/sqrt(3)`，故 `h-(h·d)d` 长度 `>= sqrt(2/3) > sqrt(2)/2`，无除零。
- **精度与保守性（如实告知）**：`conservative` 的精确判定规则与 `addFaceBounds` 对齐——`source==='bbox'` 时：若子形状为 `edge` 则 `conservative=false`（走 `AddOptimal`）；若子形状为 `face` 则 `conservative = surfaceType∈{'bspline','bezier'}`（只有这两类面进入 `surfaceExtremes` + `Enlarge(Precision::Confusion())` 分支，解析面走 `AddOptimal` 不外扩）；若为 `wire/shell/solid` 则检查 `raw.getSubShapes(h,'face')` 中是否存在 `surfaceType(f)∈{'bspline','bezier'}` 的面，有则 `true` 否则 `false`。`conservative=true` 表示该框对 B-spline/Bezier 面含有约 `1e-7 mm` 的固定外扩并保守覆盖其极值（外扩余量通常远小于 `1e-5 * 对角 + 1e-6`）；`conservative=false` 表示 occt-wasm 未加固定外扩（`AddOptimal` 解析/数值极值，数学精度按 OCCT `BRepBndLib` 口径）。验收：解析形状极值与解析闭式值差 `<= 1e-7 mm`（直线/平面/顶点 `<= 1e-12`）；B-spline 形状要求「包围盒包含密采样真极值，且宽度余量 `<= 1e-5 * 对角 + 1e-6`」，不宣称更紧。`topologyGraph({extents})` 只含 `facesH/edgesH/verticesH` 三类 entry，face 的 `surfaceType` 复用已读缓存，不触发额外 `getSubShapes`。
- **整形状与子形状**：`whole` 由所有选中项 `min=min(items.min)`、`max=max(items.max)`、`width=max-min`、`conservative=items.some(i=>i.conservative)` 汇总（注意：`whole.conservative` 是「汇总区间是否依赖保守项」——任一贡献项为保守包围盒则整体 `conservative=true` 才诚实；若写成 `every`，一个 B-spline 宽外扩区间混在多个解析精确项中会被标成 false。区间 `whole.min/width` 本身仍是保守上下界，因为 `min` 取所有下界最小、`max` 取所有上界最大），`items` 空则 `whole=null`。内部共用函数 `computeExtentsForHandles(raw, entries: Array<{kind:SubShapeKind; index:number; handle:ShapeHandle}>, dir: Vec3, surfaceTypeOf?: (faceHandle: ShapeHandle) => string): SubShapeExtentItem[]` 是唯一实现（`surfaceTypeOf` 仅供 `topologyGraph` 传入缓存查询，缺省回退到 `raw.surfaceType`）：公开 `subShapeExtents` 先校验 `kinds`（未知 kind 抛 `E_SUBSHAPE_EXTENTS_BAD_KIND`）与 `ordinals` 再按 `kinds`/`ordinals` 从 `getSubShapes(root,kind)` 构造 entries 调用；`topologyGraph({extents})` 直接传已取得的 `facesH/edgesH/verticesH` 对应 entries。句柄生命周期：`computeExtentsForHandles` 只对自身 `located` 生成的 `rotH` 及内部临时 `getSubShapes` 句柄负责释放，绝不释放传入的 `handle`；`subShapeExtents` 在取得子句柄前记录 `mark`（输入 `root` 在 `mark` 前取得），`finally { raw.releaseSince(mark) }`；`topologyGraph` 已有根句柄后的 `mark/releaseSince` 覆盖。同一次调用共享一份旋转矩阵。
- **退化边与顶点（先查 `isDegenerate`，严禁先调曲线参数 API）**：对 `kind==='vertex'` 的 entry 直接 `vp=raw.vertexPosition(handle)`（`{x,y,z}` 对象），`min=max=vp.x*d[0]+vp.y*d[1]+vp.z*d[2]`，`source='vertex'`, `conservative=false`，不填 `bboxMin/bboxMax`，不调 `located/getBoundingBox`。对 `kind==='edge'` **第一步先调 `raw.isDegenerate(handle)`**：为 `true` 时该边在 3D 中退化成一个点（极点），**禁止调用 `curveParameters`/`curvePointAtParam`**（无 3D 曲线时 `BRepAdaptor_Curve` 抛 `No geometry`），改为 `verts = raw.getSubShapes(handle,'vertex')` 对每个顶点取 `vp=raw.vertexPosition(vh)` 的投影值 `vp.x*d[0]+vp.y*d[1]+vp.z*d[2]` 的集合（正常拓扑退化为 1 个或 2 个重合顶点，取 `min/max`；临时 `verts` 句柄由外层 `mark/releaseSince` 回收），`source='vertex'`, `conservative=false`，不填 `bboxMin/bboxMax`（若极端情况 `verts.length===0` 则抛 `E_SUBSHAPE_EXTENTS_BBOX_FAILED`，不伪造 0 值）。非退化边才走 `located + getBoundingBox`；`wire/shell/solid/face` 走整体 `located + getBoundingBox` 不特化。
- **为什么不用「未旋转 AABB 投影」**：`max(p·d)` 不等于轴对齐 bbox 角点投影（斜置圆柱/球会偏大），单测用 `GOTCHA:` 钉住错误上界与旋转极值差异。

### 4.3 `subShapeVertices` 实现

`getSubShapes(root,'vertex')` 逐个取 `vp = raw.vertexPosition(vh)`（`{x,y,z}` 对象），先组装公开元组 `pt: Vec3 = [vp.x === 0 ? 0 : vp.x, vp.y === 0 ? 0 : vp.y, vp.z === 0 ? 0 : vp.z]`（把 `-0` 归一化为 `0`，满足 `-0` 与 `0` 同点去重）；校验三个分量 `Number.isFinite`（异常非有限值抛 `E_SUBSHAPE_EXTENTS_VERTEX_FAILED`），再按 `(pt[0],pt[1],pt[2])` 精确值字符串拼接作 key 去重，结果顺序按首次出现 ordinal；返回 `Vec3[]` 元组列表；临时 `vertex` 句柄由外层 `mark/releaseSince` 回收，不调用 `getBoundingBox`。

## 5. WP1：原生 pcurve、`cad.pcurves(source)` 与 `nativeToBspline`

### 5.1 `pcurves` 契约增量（默认重建模式完全不变）

`PcurveData`/`EdgePcurve`（`api/measure-query/index.ts`）增加可选字段。原生 B-spline 系数**直接复用 `PcurveData` 既有顶层字段** `degree/knots（distinct）/multiplicities/poles（[u,v][]）/weights` 与 `kind`（不另造 `p.bspline` 或 `p.curveType` 字段），圆锥曲线与基向量通过下列新增可选字段表达：

```ts
export interface PcurveOptions { source?: 'reconstructed' | 'native' } // 默认 'reconstructed'

// 在既有 PcurveData 接口中叠加以下可选字段（reconstructed 模式一律不写入，保证默认返回对象键集合逐字节不变）：
//   source?: 'reconstructed' | 'native'  // 原生模式写 'native'；reconstructed 不写（保持兼容，不补写 'reconstructed'）
//   parameterDomain?: 'native'           // first/last 为 pcurve 参数域；EdgePcurve.edgeFirst/edgeLast 另记边参数域
//   domainAligned?: boolean              // 仅当输出顶层 degree/knots/poles 系数时写：knots[0]、knots[knots.length-1] 与 [first,last] 差均 <=1e-9
//   xDir?: [number, number]              // circle/ellipse/hyperbola/parabola 的 2D X 基（circle/parabola 取 xDirection，ellipse/hyperbola 取大轴 majorDirection）
//   yDir?: [number, number]              // 对应 2D Y 基：s*(-xDir[1], xDir[0])，s = axis.z >= 0 ? 1 : -1
//   majorRadius?: number                 // ellipse / hyperbola
//   minorRadius?: number                 // ellipse / hyperbola
//   vertex?: [number, number]            // parabola 顶点（t=0 处点；独立字段，避免与 line 的 point（位于 first 处）混淆）
//   focal?: number                       // parabola 焦距 f（P(t)=vertex+(t²/(4f))xDir+t*yDir）
//   rational?: boolean                   // bspline/bezier/offset/other 输出系数时的有理标志；非有理 weights 全 1 且 rational=false
//   periodic?: boolean                   // bspline 底层曲线 IsPeriodic 原值（native pcurve 系数不裁剪，周期曲线可 periodic=true）
//   tolerance?: number                   // max(shapeTolerance(edge), shapeTolerance(face)) 3D 模型空间参考公差（非 UV 距离上限）
//   exact?: boolean                      // 解析闭式或原生 bspline/bezier 系数为 true；offset/other（含转换得到的 bspline）为 false；只指来源精确性，与 domainAligned 无关
```

`pcurves(shape, options?)` 分流：`options?.source !== 'native'` 时先校验 `source===undefined || source==='reconstructed'`（`source` 非 `'native'|'reconstructed'` 统一抛 `E_PCURVES_BAD_SOURCE`），然后逐行执行原主体（抽为 `pcurvesReconstructed(shape)`，原函数体不动地迁入，返回对象不输出 `source` 等任何新增字段）；`source:'native'`：`assertKernelFor('pcurves','occt')` + `brepOf`，`mark = raw.checkpoint()`（在取得 face 句柄之前记录），face 句柄集合与既有 `pcurves` 一致（单 face 输入 `[h0]`，否则 `raw.getSubShapes(h0,'face')`），调用共享 `collectNativePCurves`，`finally { raw.releaseSince(mark) }`。`PcurveData.kind` 的 JSDoc 更新为「reconstructed 为 `'line'|'circle'|'bspline'`；native 为真实 2D 曲线类型名：`'line'|'circle'|'ellipse'|'hyperbola'|'parabola'|'bspline'|'bezier'|'offset'|'other'`」；`PcurveData.point` 的 JSDoc 保持「line 在参数 `first` 处的点」（parabola 用独立 `vertex` 字段）。

### 5.2 新薄原语 `curveOnSurfaceData(edgeId, faceId): CurveData` 的 2D-z=0 编码（不新增结构体/ReturnType）

`occt-wasm` 只新增一个 `CurveData` 返回的方法（规格见 §11.1.1）。C++ 内取 pcurve：

```cpp
const TopoDS_Shape& sEdge = get(edgeId);
const TopoDS_Shape& sFace = get(faceId);
if (sEdge.IsNull() || sEdge.ShapeType() != TopAbs_EDGE || sFace.IsNull() || sFace.ShapeType() != TopAbs_FACE)
    throw Standard_DomainError("expected (edge, face)");
// A seam edge stores two pcurves, and its orientation on the face picks one.
const TopoDS_Edge& e = TopoDS::Edge(sEdge);
const TopoDS_Face& f = TopoDS::Face(sFace);
Standard_Real first = 0.0, last = 0.0;
bool isStored = false;
Handle(Geom2d_Curve) c2 = BRep_Tool::CurveOnSurface(e, f, first, last, &isStored);
// On a plane without a stored pcurve, OCCT projects any edge, also one that is not on the face.
if (!isStored) {
    TopExp_Explorer own(f, TopAbs_EDGE);
    while (own.More() && !own.Current().IsSame(e)) own.Next();
    if (!own.More()) c2.Nullify();
}
if (c2.IsNull())
    throw Standard_ConstructionError("edge has no stored native pcurve on face");
Geom2dAdaptor_Curve ga(c2, first, last);
```

- 显式校验 `ShapeType()` 后再 `TopoDS::Edge/Face` 下转换（类型错抛 `Standard_DomainError`，不依赖 Release 下会被编译掉的 `Standard_Failure` 宏）；**保持传入 edge/face 句柄的 orientation，不强制改成 `TopAbs_FORWARD`**。seam edge 有两条 pcurve，由该边在 face 上的 orientation 选择一条；`wireEdgesOnFace` 可给出 seam 的两次使用（两个 use，方向相反），分别把两个 use 传入即可取得两条 pcurve。反向边参数方向为 `last -> first`；除 seam 外的普通边 orientation 不改变结果。`first/last` 为该 pcurve 参数域，写入 `CurveData.first/last`。
- **pcurve 来源与错误边界（5.33.0 最终语义）**：`BRep_Tool::CurveOnSurface(e, f, first, last, &isStored)` 优先返回存储 pcurve（`isStored=true`）；边带有存储 pcurve 时**不必**属于该 face 的边界（例如 `interpolateUVCurveOnSurface` 生成、尚未加入 face 的边可直接查询）。`isStored=false` 时，OCCT 会在平面上把边的 3D 曲线投影成 pcurve；此时必须用 `TopExp_Explorer own(f, TopAbs_EDGE)` + `IsSame` 确认该边实际属于该 face 的边界，否则 `c2.Nullify()` 并抛 `Standard_ConstructionError("edge has no stored native pcurve on face")`——防止接受“平面上与该面无拓扑关系的游离边”的投影结果。非平面面既无存储 pcurve 又不属于投影分支时同样抛该错。调用方（faijs `collectNativePCurves`）仅在收到该错误时包装为 `E_PCURVES_NATIVE_MISSING`（§5.3）；平面边界边的合法投影结果**不要**再当成错误拒绝。
- `setup_code` 开头声明局部变量 `CurveData result;`（`emitter.rs` `emit_custom_body` 只原样输出 `setup_code` 包在 `try { ... } catch (const Standard_Failure& e)` 中，**不自动生成局部变量也不补 return**，各分支必须显式 `return result;`，完整可编译代码见 §11.1.1）：`result.kind = curveKindName(ga.GetType()); result.first = first; result.last = last;`（`curveKindName` 由 emitter 在检测到 `setup_code` 含 `curveKindName(` 时自动生成为 `kernel.cpp` 内 static helper，已核对 `emitter.rs` `emit_geometry_helpers`，与既有 `curveData` 同源；`GeomAbs_Line→"line"`、`Circle→"circle"`、`Ellipse→"ellipse"`、`Hyperbola→"hyperbola"`、`Parabola→"parabola"`、`BezierCurve→"bezier"`、`BSplineCurve→"bspline"`、`OffsetCurve→"offset"`、`OtherCurve→"other"`）。填充任何 `NurbsCurveData` 时必须同时写 `result.hasBSpline = true`（`CurveData` 默认 `hasBSpline=false`），因为 TS 解码器按 `hasBSpline` 决定是否读 `bspline`。
- 2D 几何塞进既有 `CurveData.params`（沿用 `occt_kernel.h` frame 布局 `[location xyz, axis xyz, xDirection xyz]`）：

| kind | `params` 长度与布局（2D 编码到 z=0 平面，C++ 字段名） | faijs 反向解码（先读 `#decodeCurveData` 解码出的 `d: CurveData` 字段，再转成 `PcurveData`） |
|---|---|---|
| `line` | 6：`[x, y, 0, dx, dy, 0]`（`gp_Lin2d::Location()`/`Direction()`，`Location` 为 `t=0` 处点） | `d.kind='line'`：`d.point/d.direction`（均为 `{x,y,z}`）→ `dx=d.direction.x, dy=d.direction.y`；`point=[d.point.x+first*dx, d.point.y+first*dy]`（`curveDataTo2D` 把 `t=0` 原点换算到 `first` 处，满足 `PcurveData.point` 在 `first` 处的契约）、`direction=[dx,dy]`；换算后 `P(t)=point+(t-first)*direction` 与 `loc+t*direction` 恒等 |
| `circle` | 10：`frame[9] + radius` | `d.kind='circle'`：`d.center/d.axis/d.xDirection/d.radius`；`center=[d.center.x,d.center.y]`、`xDir=[d.xDirection.x,d.xDirection.y]`、`s=d.axis.z>=0?1:-1`、`yDir=[s*(-xDir[1]), s*xDir[0]]`、`radius=d.radius`；`P(t)=center+r*cos(t)*xDir+r*sin(t)*yDir` |
| `ellipse` | 11：`frame[9] + majorRadius + minorRadius`（`gp_Elips2d`，`XDirection` 为大轴方向） | `d.kind='ellipse'`：`d.center/d.axis/d.majorDirection/d.majorRadius/d.minorRadius`（`#decodeCurveData` 对 ellipse/hyperbola 填的是 `majorDirection`，不是 `xDirection`）；`xDir=[d.majorDirection.x,d.majorDirection.y]`、`yDir=[s*(-xDir[1]), s*xDir[0]]`、`majorRadius/minorRadius`；`P(t)=center+a*cos(t)*xDir+b*sin(t)*yDir` |
| `hyperbola` | 11：`frame[9] + majorRadius + minorRadius` | `d.kind='hyperbola'`，字段同 `ellipse`；`P(t)=center + a*cosh(t)*xDir + b*sinh(t)*yDir`（已核对 `ElCLib::HyperbolaValue`） |
| `parabola` | 10：`frame[9] + focal`（`gp_Parab2d` 只有 `Axis()`/`Location()`/`Focal()`，**没有 `Position()`/`Vertex()`**：frame 轴系取 `p.Axis()`（`const gp_Ax22d&`），`frame.location` 取顶点 `p.Location()`（`const gp_Pnt2d&`），焦距 `p.Focal()`） | `d.kind='parabola'`：`d.vertex/d.axis/d.xDirection/d.focal`；`vertex=[d.vertex.x,d.vertex.y]`（写 `PcurveData.vertex`，**不写 `point`**）、`xDir=[d.xDirection.x,d.xDirection.y]`、`yDir=[s*(-xDir[1]), s*xDir[0]]`、`focal=d.focal`；`P(t)=vertex+(t²/(4f))*xDir+t*yDir`（已核对 `ElCLib::ParabolaValue`：`f <= gp::Resolution()` 时内核退化为 `vertex+t*xDir`；正常输入直接用上式） |
| `bspline` | `params` 空；`hasBSpline=true`；`bspline` = 整条 `Geom2d_BSplineCurve` 的 `NurbsCurveData`（`bspline` 存整条曲线、`first/last` 存该曲线区间）：`degree/rational/periodic/knots(distinct)/multiplicities/weights(非有理为空)/poles` 扁平 `[u,v,0, ...]` | `d.kind='bspline'`：`d.bspline` 必填；写入 `PcurveData` 顶层 `degree`、`knots=[...b.knots]`、`multiplicities=[...b.multiplicities]`、`poles`（按每 3 元取前两项组成 `[u,v]`）、`weights`（`b.rational` 时 `[...b.weights]`，否则全 1 数组长度 = `b.poles.length/3`）、`rational=b.rational`、`periodic=b.periodic`；`exact:true`；写 `domainAligned` |
| `bezier` | `params` 空；固定 `hasBSpline=true`：`Geom2dConvert::CurveToBSplineCurve(Handle(Geom2d_Curve)(ga.Bezier()))` 精确转整条 B-spline（poles z=0）。注意 `Geom2dConvert.cxx` 的 Bezier 分支把节点硬编码为 `Knots=[0,1]`、mults `[p+1,p+1]`，因此 trimmed bezier 的 `first/last` 为 `[0,1]` 子区间时 `bspline` 自然域仍是 `[0,1]`，`domainAligned` 实算为 false（但参数 `t∈[first,last]` 仍直接对应 `t`，消费方 `nativeToBspline` 经 `trimNurbsCurve` 在 `[0,1]` 自然域内裁剪即精确） | `d.kind='bezier'`：`d.bspline` 必在；展开为与 `bspline` 行相同的 `PcurveData` 顶层字段（`periodic=false`、`rational` 按转换结果）；`exact:true`（精确系数非解析闭式）；写 `domainAligned`（实算，不强制 true） |
| `offset`/`other` | `params` 空；尽力转换：对原始 pcurve 句柄 `c2` 构造 `Handle(Geom2d_Curve) trimmed = new Geom2d_TrimmedCurve(c2, first, last)`，再调**两参签名** `Geom2dConvert::CurveToBSplineCurve(trimmed)`（该函数只有 `(const Handle(Geom2d_Curve)&, const Convert_ParameterisationType = Convert_TgtThetaOver2)`，**不存在 `(c, GeomAbs_C1, 14, 200)` 四参重载**；用局部 `Handle(Geom2d_BSplineCurve) conv;` 承接，`try { ... } catch (const Standard_Failure&) {}`）；成功则填 `NurbsCurveData` 并设 `hasBSpline=true`（poles z=0、`periodic=conv->IsPeriodic()`），失败保持 `hasBSpline=false`（不抛错）。`Convert_TgtThetaOver2` 参数化与 offset 的 `1e-4` 近似转换使结果自然域**不保证等于 `[first,last]`**，消费方必须按实算的 `domainAligned` 判断 | `d.kind='offset'|'other'`：若 `d.bspline` 存在，展开为 `PcurveData` 顶层系数字段（`weights` 非有理全 1）、写 `domainAligned`（按 `[first,last]` 实算，通常为 false），但 `exact:false`（转换近似，非原生精确系数，且 `domainAligned=false` 时不得把系数当作定义在 `[first,last]` 上）；若 `d.bspline===undefined`，不输出系数字段，只给 `kind/first/last/source/tolerance` 等基础字段，`exact:false` |

- **frame 的手性编码与 2D 类的 getter 差异（C++ 编译级核对）**：`gp_Circ2d` 有 `Position()`（`const gp_Ax22d&`），而 **`gp_Elips2d`/`gp_Hypr2d`/`gp_Parab2d` 只有 `Axis()` 没有 `Position()`**；`gp_Parab2d` 顶点用 `Location()`（不是 `Position().Location()`/`Vertex()`）。因此 C++ 统一写局部 lambda `auto pushFrame2D = [&result](const gp_Ax22d& ax, const gp_Pnt2d& loc) { const double s = (ax.XDirection().X()*ax.YDirection().Y() - ax.XDirection().Y()*ax.YDirection().X()) >= 0.0 ? 1.0 : -1.0; result.params = {loc.X(), loc.Y(), 0.0, 0.0, 0.0, s, ax.XDirection().X(), ax.XDirection().Y(), 0.0}; };`：circle 传 `pushFrame2D(c.Position(), c.Location())`，ellipse/hyperbola 传 `pushFrame2D(e.Axis(), e.Location())`/`pushFrame2D(h.Axis(), h.Location())`，parabola 传 `pushFrame2D(p.Axis(), p.Location())`。faijs 恢复公式 `yDir = [s*(-xDir[1]), s*xDir[0]]`（`s = axis.z>=0?1:-1`），满足 `xDir[0]*yDir[1] - xDir[1]*yDir[0] = s`（`xDir` 为单位向量），与 C++ 编码的 `s` 完全一致。`line` 无 `yDir` 只需方向（`gp_Lin2d::Location()`/`Direction()`）。
- **bspline/bezier 整条返回（与既有 `CurveData` 语义完全一致，不截断）**：`CurveData` 既有文档规定 `bspline` 对 `bspline`/`bezier` 存整条曲线、`first/last` 界定区间。因此 `curveOnSurfaceData` 对 `GeomAbs_BSplineCurve` 取 `Handle(Geom2d_BSplineCurve) b = ga.BSpline();` **不 Copy/Segment**，用统一 lambda `fillBspline(const Handle(Geom2d_BSplineCurve)& b)` 填 `result.bspline`：`degree=b->Degree()`、`rational=b->IsRational()`、`periodic=b->IsPeriodic()`、`knots/multiplicities` 从标量 getter `b->Knot(i)`/`b->Multiplicity(i)`（`i=1..b->NbKnots()`，避开 `Knots(out)`/`KnotSequence(out)` 的 `Standard_DEPRECATED` 重载，也无需 `NCollection_Array1` 栈数组）按 distinct 值读取（与 `emitter.rs` `toNurbsCurveData` 一致，**不能调 `toNurbsCurveData`——它只收 3D `Geom_BSplineCurve`**）、`poles` 每极点 push `b->Pole(i).X(), b->Pole(i).Y(), 0.0`（`i=1..b->NbPoles()`）、`weights` 仅当 `b->IsRational()` 时按 `b->Weight(i)` 填充否则 `clear()`，末尾 `result.hasBSpline = true`。对 `GeomAbs_BezierCurve` 用 `fillBspline(Geom2dConvert::CurveToBSplineCurve(Handle(Geom2d_Curve)(ga.Bezier())))`（`periodic` 由转换结果给出，为 `false`）。区间 `first/last` 已由 `BRep_Tool::CurveOnSurface` 写入；faijs 侧按需用纯 TS `trimNurbsCurve` 截断（§5.3/§5.4），不要求 occt-wasm 做业务裁剪。**注意**：`CurveData` 无 `isDirect` 字段，2D 手性完全靠 `axis.z` 符号；`CurveData.bspline.poles` 的 z 恒为 0，既有 `#decodeCurveData`/`#extractNurbsCurve` 原样解析为 `CurveData`/`NurbsCurveData`（`knots` distinct、`weights` 非有理为 `[]`，TS `CurveData` 为按 `kind` 判别的联合类型，circle/ellipse/hyperbola 解码出 `center/axis/xDirection` 或 `majorDirection`、parabola 解码出 `vertex/axis/xDirection/focal`，与 §5.3 `curveDataTo2D` 读取字段完全一致），Rust crate 既有 `CurveGeometry`/`read_curve_result` 与 native `gen-cabi` 均按既有 `CurveData` 解码，无需任何 crate 改动。
- **C++ 槽位/返回**：参数 2（两个 `ShapeId`），返回 `ReturnType::CurveData`（`cpp_return_type` 为 `CurveData`）；`includes`：`BRep_Tool.hxx`、`Geom2dAdaptor_Curve.hxx`、`Geom2d_Curve.hxx`、`Geom2d_BSplineCurve.hxx`、`Geom2d_BezierCurve.hxx`、`Geom2d_TrimmedCurve.hxx`、`Geom2dConvert.hxx`、`Convert_ParameterisationType.hxx`（`Geom2dConvert.hxx` 默认参数声明处引用该枚举类型，显式包含更稳）、`GeomAbs_CurveType.hxx`、`gp_Lin2d.hxx`、`gp_Dir2d.hxx`、`gp_Circ2d.hxx`、`gp_Elips2d.hxx`、`gp_Hypr2d.hxx`、`gp_Parab2d.hxx`、`gp_Ax22d.hxx`、`gp_Pnt2d.hxx`、`TopAbs.hxx`、`TopExp_Explorer.hxx`、`TopoDS.hxx`、`TopoDS_Shape.hxx`、`TopoDS_Edge.hxx`、`TopoDS_Face.hxx`、`Standard_ConstructionError.hxx`、`Standard_DomainError.hxx`、`Standard_Failure.hxx`、`vector`、`string`。无新 `store()`（返回纯数据）。
- **TS 包装（occt-wasm 5.33.0）**：把 `curveData(edge)` 现有的 raw→`CurveData` 解码体抽成私有 `#decodeCurveData(raw: RawCurveData): CurveData`（内部负责 `#drainVector`/`#extractNurbsCurve` 与 `raw.delete()`），`curveData` 与 `curveOnSurfaceData` 共用；新增 `curveOnSurfaceData(edge: ShapeHandle, face: ShapeHandle): CurveData { return wrap("curveOnSurfaceData", () => this.#decodeCurveData(this.#raw.curveOnSurfaceData(edge, face))); }`（Embind 方法名由 codegen `MethodSpec` 生成，签名参数为两个 `uint32_t` 句柄 id，TS 传 `ShapeHandle` 数值即可）。**不新增公共 TS 类型**。

### 5.3 faijs 共享采集 `collectNativePCurves` 与 `pcurves`/`topologyGraph` 集成

- 位置：`packages/core/src/api/measure-query/native-pcurves.ts`（内部导出 `collectNativePCurves` 与纯解码函数 `curveDataTo2D`）。
- 签名：`collectNativePCurves(raw: OcctKernel, rootHandle: ShapeHandle, faceHandles: ShapeHandle[]): Array<FacePcurves & { faceLocalEdgeHandles: ShapeHandle[] }>`；`faceLocalEdgeHandles[i]` 与 `pcurves[i].edgeIndex===i` 一一对应，仅作内部句柄载体；公开 `pcurves` 返回前解构去掉该字段（`topologyGraph` 用 `collectNativePCurves` 的完整返回组装公开 `facePcurves`）。
- **数组长度与下标对齐硬约束**：每面 `edgeHandles = raw.getSubShapes(fh,'edge')`（face 内去重边序，缝边只占一项，与 `pcurves` 的 `edgeIndex` 一致）。**缝边口径（5.33.0 最终语义）**：`curveOnSurfaceData` 保持传入 edge/face 句柄的 orientation；seam edge 有两条 pcurve，由该边在 face 上的 orientation 选择一条（`wireEdgesOnFace` 给出正反两个 use）。因 `edgeHandles` 按唯一边采集，`pcurves` 中缝边只出现一次、只返回该唯一边句柄在面方向上选中的一支，不另列反向支（JSDoc 如实写明；若消费方需要 seam 双向使用序列，用 `topologyGraph` 的 `wires[i].edgeUses`，或对 `wireEdgesOnFace` 返回的两个 use 分别调用 `curveOnSurfaceData(useH, fh)` 取到两条 pcurve）。输出的 `pcurves` 长度必须严格等于 `edgeHandles.length`、第 `i` 项 `edgeIndex === i`——绝不因某条边采集失败而 `splice/continue` 掉元素（否则后续 `globalEdgeIndex` 与 `posFace[i]` 的按下标 zip 会全部错位）。任一 `edgeHandles[i]` 调 `raw.curveOnSurfaceData(eh, fh)` 抛内核异常（仅当该边无存储 pcurve 且不是该平面面的边界边时，即 `edge has no stored native pcurve on face`；平面边界边无存储 pcurve 会由内核投影成功）时，立即包装为 `FaijsError('E_PCURVES_NATIVE_MISSING', ...)`（`details: { faceIndex: f, edgeIndex: i, kernelMessage }`）整次失败抛出，不伪造空项；外层 `try/finally` 照常回收临时句柄。
- 每个面 `fh`：`surfaceType = raw.surfaceType(fh)`；`const ub = raw.uvBounds(fh)` → `{ uMin: ub.uMin, uMax: ub.uMax, vMin: ub.vMin, vMax: ub.vMax }`（`uvBounds` 返回对象，用字段名取值，不用 `ub[0]`）；`tolerance` 中面公差 `fTol = raw.shapeTolerance(fh)` 每面只读一次。对每条 `eh`（下标 `i`）：先取 `d2 = raw.curveOnSurfaceData(eh, fh)`；`eRange` 用 `try { raw.curveParameters(eh) } catch { { first: d2.first, last: d2.last } }`（正常非退化边两者参数域一致；个别退化边若无 3D 曲线但 pcurve 存在时回退到 pcurve 参数域，仅作 `edgeFirst/edgeLast` 参考元数据）；`rangeMatchesEdge` 判断 `|d2.first-eRange.first|<=1e-12 && |d2.last-eRange.last|<=1e-12`（或反向端点互换）仅用于测试断言；`domainAligned` 仅当本次会写入系数字段（`b=d2.bspline` 存在）时计算：`b.knots.length >= 2 && Math.abs(b.knots[0]-d2.first) <= 1e-9 && Math.abs(b.knots[b.knots.length-1]-d2.last) <= 1e-9`（distinct `knots` 首尾即 B-spline 自然域首尾；与 `first/last` 比，不与 `edgeFirst/edgeLast` 比）。
- 2D 解码 `curveDataTo2D(d2: CurveData)`（纯函数，返回去掉 `edgeIndex` 等索引字段的 `Omit<PcurveData, 'edgeIndex'>` 兼容结构或内部中间类型）：按 §5.2 表固定按 `d2.kind` 分支读取 `#decodeCurveData` 已产出的字段：
  - `line`：`point = [d2.point.x + d2.first*d2.direction.x, d2.point.y + d2.first*d2.direction.y]`、`direction = [d2.direction.x, d2.direction.y]`；校验 `d2.point.z`、`d2.direction.z` 满足 `|z|<=1e-9`（line 的 `location` 在 UV 平面 z=0 上，`direction` 单位向量）；`exact:true`，不写 `domainAligned`。
  - `circle`：`center`、`radius`、`xDir` 来自 `d2.center/d2.radius/d2.xDirection`，`s = d2.axis.z >= 0 ? 1 : -1`，`yDir = [s*(-xDir[1]), s*xDir[0]]`；校验 `|axis.z| >= 1-1e-9`（`axis.z` 是手性 ±1，**不参与 z≈0 检查**）以及 `center.z/xDirection.z` 满足 `|z|<=1e-9`；`exact:true`。
  - `ellipse`/`hyperbola`：`center`、`majorRadius`、`minorRadius`、`xDir` 来自 `majorDirection`（不是 `xDirection`），`yDir` 同上公式；`exact:true`。
  - `parabola`：`vertex = [d2.vertex.x, d2.vertex.y]`（写 `vertex` 字段，不写 `point`）、`focal = d2.focal`、`xDir/yDir`；`exact:true`。
  - `bspline`/`bezier`/`offset`/`other`：若 `d2.bspline`（记 `b`）存在，校验 `b.poles.length % 3 === 0 && b.poles.length/3 >= b.degree+1`、每个极点 `|z|<=1e-9`（不静默投影），生成顶层 `degree`、`knots:[...b.knots]`、`multiplicities:[...b.multiplicities]`、`poles`（`Array.from` 循环按 `3k, 3k+1` 组 `[u,v]` 元组）、`weights`（`b.rational` 时 `[...b.weights]` 且长度等于极点数，否则 `Array.from({length:nPoles}, () => 1)`）、`rational:b.rational`、`periodic:b.periodic`、`domainAligned`；`exact` 为 `bspline`/`bezier` 时 `true`、`offset`/`other` 时 `false`。若 `offset/other` 无 `b`，不输出 `degree/knots/multiplicities/poles/weights/domainAligned`，只输出基础字段与 `exact:false`。
  - 公共必填校验：以上各分支所有必需字段为有限 `number`（用 `Number.isFinite` 逐项检查，缺失或 `NaN/Infinity` 一律抛 `E_PCURVES_BAD_2D_DATA`）；`circle` 缺 `xDirection` 时不默认 `[1,0]` 伪造手性（C++ 固定写 frame，缺失属于数据异常抛 `E_PCURVES_BAD_2D_DATA`）。
- 返回每个面的公共对象 `{ faceIndex: f, surfaceType, nativeUvBounds: {uMin,uMax,vMin,vMax}, pcurves: items }`，每项在 `curveDataTo2D` 结果上补 `{ edgeIndex: i, first: d2.first, last: d2.last, edgeFirst: eRange.first, edgeLast: eRange.last, source: 'native' as const, parameterDomain: 'native' as const, tolerance: Math.max(raw.shapeTolerance(eh), fTol) }`（`tolerance` 为 3D 模型空间参考公差，非 UV 距离上限，JSDoc 注明）。`collectNativePCurves` 不在此裁剪 bspline；裁剪由 `nativeToBspline` 或消费方按 `[first,last]` 执行。
- `topologyGraph(withPcurves:true)` 用同一个 `collectNativePCurves(raw, root, facesH)`；对第 `f` 项 `posFace = raw.subShapesIndexed(root, facesH[f], 'edge')`，`items = native[f].pcurves.map((it,i) => ({...it, globalEdgeIndex: posFace[i]!}))`；若 `posFace.length !== native[f].pcurves.length` 或 `posFace[i] < 0` 抛 `E_TOPOLOGY_GRAPH_INTERNAL`。`native[f].faceLocalEdgeHandles` 不进入公开 `items`（`collectNativePCurves` 内部返回句柄仅为索引载体，调用结束后外层 `releaseSince` 统一回收）；`getSubShapes(faceH,'edge')` 与 `subShapesIndexed(root,faceH,'edge')` 读同一 `TopologyIndex` map，长度/顺序一致（单测显式验证该前提）。

### 5.4 `nativeToBspline(p)` 纯 TS 精确 2D 有理 NURBS 转换

纯函数放 `packages/core/src/api/measure-query/native-to-bspline.ts`，从 `measure-query/index.ts` 与 core `index.ts` 导出，并作为普通函数挂 `cad.nativeToBspline`（`api-namespace.ts` 字面量；不进 `QUERY_TRACE_NAMES`，测试断言纯函数性）。

共享纯函数 `trimNurbsCurve`（放同文件导出供 `nativeToBspline` 与 §6.3 `sectionProfile` 复用，纯数学、不读内核、不抛 `FaijsError`）签名固定为：

```ts
export interface TrimNurbsInput {
  degree: number
  knots: number[]             // distinct knots，与 multiplicities 平行
  multiplicities: number[]
  poles: number[][]           // 每个元素为固定维数极点向量（2D [u,v] 或 3D [x,y,z] 均可，纯线性插值/组合）
  weights?: number[]          // 有理时长度 = poles.length；非有理省略或全 1
  rational?: boolean
  periodic?: boolean          // 必须为 false/undefined；周期输入拒绝
}
export interface TrimNurbsResult {
  degree: number; knots: number[]; multiplicities: number[]
  poles: number[][]; weights: number[]   // weights 非有理时返回全 1
  rational: boolean; periodic: false
}

export interface RationalArcSpan { tA: number; tB: number; sA: number; sB: number }
export interface Bspline2DResult {
  kind: 'bspline'; degree: number; poles: Array<[number, number]>; weights: number[]
  knots: number[]; multiplicities: number[]; rational: boolean; periodic: false
  first: number; last: number
  parameterMapping:
    | { kind: 'identity' }
    | { kind: 'rational-arc-mobius'; spans: RationalArcSpan[] }
}
export function nativeToBspline(p: EdgePcurve): Bspline2DResult
```

`trimNurbsCurve(input, first, last)` 通用契约：输入须 `periodic !== true`、`degree >= 1` 整数、`knots` 严格递增且与 `multiplicities` 同长、`sum(multiplicities) === poles.length + degree + 1`、`first < last`（区间退化/非递增直接拒绝），自然域 `[U[degree], U[nPoles]]`（`U` 为展开后 expandedKnots）须以 `1e-9` 容差包含 `[first,last]`；否则抛普通 `Error`（由调用方包装错误码）。`nativeToBspline` 捕获 `trimNurbsCurve` 的非 `FaijsError` 错误包装为 `E_PCURVE_TO_BSPLINE_BAD_DATA`（§6.3 包装为 `E_SECTION_PROFILE_CURVE_DATA`）。算法本体见下方第 5 条步骤①–③（维数无关的极点向量逐分量线性插值）。

1. **原生 bspline/bezier**（分支条件用 `p.kind === 'bspline' || p.kind === 'bezier'`）：若 `p.periodic === true` 抛 `E_PCURVE_TO_BSPLINE_UNSUPPORTED_PERIODIC`（hint：原生周期 B-spline pcurve 先用 §8 `unperiodize1D` 展开为非周期再处理；本函数只输出非周期结果）；组装 `inData: TrimNurbsInput = { degree: p.degree!, knots: p.knots!, multiplicities: p.multiplicities!, poles: p.poles!, weights: p.rational ? p.weights : undefined, rational: p.rational, periodic: p.periodic }`（任一必需字段 undefined 抛 `E_PCURVE_TO_BSPLINE_BAD_DATA`）；校验 `degree>=1` 整数、`knots.length===multiplicities.length`、`sum(multiplicities) === p.poles.length + degree + 1`（非周期节点总数公式，端点重数允许 `< degree+1`），不满足抛 `E_PCURVE_TO_BSPLINE_BAD_DATA`；若 `p.domainAligned === true`（`knots` 域与 `p.first/p.last` 差 `<=1e-9`），深拷贝全部字段，输出 `first=p.first, last=p.last`、`knots` 原样拷贝；否则 `trimNurbsCurve(inData, p.first, p.last)` 精确裁剪到边区间（裁剪后 `knots` 首尾严格等于 `p.first/p.last`、首尾重数 `degree+1`）。两者输出均带 `weights = p.rational ? [...weights] : 全 1`、`rational = p.rational ?? false`、`periodic: false`、`parameterMapping = { kind: 'identity' }`（`poles` 转为 `[number,number]` 元组类型）。
2. **line**：要求 `p.point`、`p.direction` 存在且有限、`p.last > p.first`、`direction` 长度 `>= 1e-12`（否则 `E_PCURVE_TO_BSPLINE_BAD_DATA`）；`eval(t) = [p.point[0] + (t-p.first)*p.direction[0], p.point[1] + (t-p.first)*p.direction[1]]`（`p.point` 已是 `first` 处点），`poles = [eval(p.first), eval(p.last)]`，`degree=1`，`knots=[p.first, p.last]`，`multiplicities=[2,2]`，`weights=[1,1]`，`rational=false`，`parameterMapping` identity。
3. **circle/ellipse**：`tA = Math.min(p.first, p.last)`? **不做静默交换**：要求 `p.last > p.first` 且 `p.center/xDir/yDir` 存在（圆另要求 `p.radius > 0`；椭圆要求 `p.majorRadius > 0 && p.minorRadius > 0`），否则抛 `E_PCURVE_TO_BSPLINE_BAD_DATA`。令 `tA = p.first, tB = p.last`，`a = p.kind==='circle' ? p.radius! : p.majorRadius!`，`b = p.kind==='circle' ? p.radius! : p.minorRadius!`；圆心角/偏心率角参数 `t` 与有理二次 NURBS 参数 `s` 是 Möbius（分式线性）关系，**不是线性**；输出域固定 `[0,1]`，段数 `N = max(1, ceil((tB-tA)/(π/2)))`，每段 `Δ = (tB-tA)/N`，`wc = cos(Δ/2)`；控制点 `2N+1` 个：端点 `P_{2k} = center + a*cos(t_k)*xDir + b*sin(t_k)*yDir` 权重 1；段内控制点 `P_{2k+1} = center + (a*cos(θ_m)/wc)*xDir + (b*sin(θ_m)/wc)*yDir`（`θ_m = tA + (k+0.5)*Δ`），权重 `wc`；`degree=2`，`knots=[0, 1/N, ..., 1]`（distinct），`multiplicities=[3, 2, ..., 2, 3]`，`rational=true`，`periodic=false`；`spans[k] = { tA: tA+k*Δ, tB: tA+(k+1)*Δ, sA: k/N, sB: (k+1)/N }`。精确参数映射：对 `s∈[sA,sB]`，`u = (s-sA)/(sB-sA)`，`t(s) = tA + 2*atan2(sin(Δ/2)*u, (1-u)+cos(Δ/2)*u)`（因 `Δ <= π/2` 故 `cos(Δ/2)>0`，分母在 `u∈[0,1]` 恒正，参数映射严格单调不跨 `atan2` 支跳变：`u=0→tA`，`u=1→tB`，`u=0.5→tA+Δ/2`）。端点/中点必须与 NURBS 求值 `<1e-12`。
4. **parabola/hyperbola**：不做 NURBS 转换（抛物线/双曲线不是有理多项式曲线，不硬凑），抛 `E_PCURVE_TO_BSPLINE_UNSUPPORTED_KIND`（JSDoc 写明支持 `line/circle/ellipse/bspline/bezier`；这是本函数自身的能力边界）。
5. **offset/other**：无论 `p.poles` 系数是否存在，固定抛 `E_PCURVE_TO_BSPLINE_UNSUPPORTED_KIND`（`offset/other` 尽力转换得到的系数仍保留在 `pcurves(source:'native')` 的顶层 `poles/knots/...` 字段中供消费方自行使用，但不冒充精确 NURBS 转换）。

`trimNurbsCurve` 精确流程（全部下标 0-based；输入 `periodic === true` 一律抛普通 `Error`；自然域 `[U[degree], U[nPoles]]`，`U` 指先把 distinct `knots`/`multiplicities` 展开得到的 expandedKnots，长度 `sum(multiplicities) = nPoles + degree + 1`）：
① 校验 `last > first` 且 `first >= U[degree]-1e-9 && last <= U[nPoles]+1e-9`（容差内的端点微差吸附到 `U[degree]`/`U[nPoles]`），否则抛普通 `Error`；同时校验 `poles.length >= degree+1` 与 weights 长度（有理时须等于 `poles.length` 且每项 `> 0` 有限），非有理权重内部用全 1 参与插值。
② 用 Böhm 节点插入（必须在**齐次坐标** `(w*P, w)` 上线性插值，**禁止对欧氏极点 `P` 与 `weights` 分别插值再直接拼回**——后者在 `rational:true` 时数学上不精确）：先把当前欧氏 `P` 与权重 `w`（非有理内部全 1）转成齐次控制点 `H[i] = P[i].map(c => c*w[i])` 与 `W[i] = w[i]`（`W` 即第 `dim` 个齐次分量），对 `(H, W)` 一起执行标准 A5.1 单节点插入：区间 `t ∈ [U[k], U[k+1])` 内，`QH[i] = H[i]`（`i <= k-p`）、`QH[i] = α_i*H[i] + (1-α_i)*H[i-1]`（`k-p+1 <= i <= k`，`α_i = (t-U[i])/(U[i+p]-U[i])`，只有 `U[i+p] > U[i]` 才进入该插值分支）、`QH[i] = H[i-1]`（`i >= k+1`）；`QW` 用完全相同的 `α_i` 规则同步插值；每次插入后（或插入全部完成后、裁剪前）反齐次化 `newP = QH.map(c => c/QW)`、`newW = QW` 并同步更新 expandedKnots（expandedKnots 在每次插入后插入对应位置 `t`，不能只在最后重算）。按逐个节点重复插入把 `first` 与 `last` 的重数各补到 `degree+1`（已在 expandedKnots 中的值只补插差值次数）。验证：`rational:true`（权重非全 1）下裁剪前后在 `[first,last]` 上按齐次 de Boor（对 `(w*P,w)` de Boor 后除以第 4 分量）求值差 `<1e-12`（测试必须含非全 1 weights 的 NURBS 圆/椭圆，不能只用非有理曲线）。
③ 插入后 expandedKnots 中 `first` 首次出现下标 `i0`、`last` 首次出现下标 `i1`（已因首尾重数 `degree+1` 保证连续块起点），`newPoles = poles.slice(i0, i1)`、`newWeights = weights.slice(i0, i1)`、`newExpandedKnots = expandedKnots.slice(i0, i1 + degree + 1)`（长度校验 = `newPoles.length + degree + 1`），把 `newExpandedKnots` 按连续相同值重分组为 distinct `newKnots`/`newMults`（首尾重数均 `degree+1`，`sum(newMults) = newPoles.length + degree + 1`，强制把首尾值精确赋为请求参数 `first`/`last` 消除浮点漂移）。单测覆盖 clamped、非 clamped 输入与 `[u,v]`/`[x,y,z]` 两种极点维数，验证裁剪前后在 `[first,last]` 上 de Boor 求值差 `<1e-12`。

## 6. K-03：任意平面精确剖面 `sectionProfile`

### 6.1 公开 TypeScript 契约

文件：`packages/core/src/api/section-profile.ts`；普通函数，挂 `cad.sectionProfile` + `QUERY_TRACE_NAMES`。复用 `sections/contract.ts` 的 `SectionSegment`/`SectionLineSegment`/`SectionArcSegment`/`SectionSpline2D`/`makeArcSegment`；对 `SectionOtherSegment` 只加增量可选字段（§6.3），不引入第三套段格式，不返回 `BandSeg`。

```ts
export type Vec3 = [number, number, number]
export interface SectionProfilePlaneInput { point: Vec3; normal: Vec3; xAxis?: Vec3 }
export interface SectionProfileOptions {
  plane: SectionProfilePlaneInput
  /** 'faces' 默认：输出闭合岛屿 outer/holes 与面积，同时返回 openChains；'curves'：同样输出 islands/openChains 与 Green 面积，但不建 BREP 面（面积口径见 §6.4）。 */
  want?: 'curves' | 'faces'
  /** 严格闭合：默认 false（开放链进 openChains 并记诊断）；true 且存在 openChains 抛 E_SECTION_PROFILE_OPEN_CHAIN。 */
  strictClosed?: boolean
  /** 多实体输入时是否按 island 归属记录来源 solid（默认 true，仅元信息）。 */
  withSourceSolid?: boolean
}
export interface SectionProfileIsland {
  islandIndex: number
  /** 面积 mm²（非负）；faces 模式来自精确面域 `getSurfaceArea` 或 line/arc 精确 Green 积分。 */
  area: number
  /** 仅当全部段为 line/arc 且面积由精确 Green 积分算出时为 true。 */
  areaExact: boolean
  areaMethod: 'green-analytic' | 'surface-gprop' | 'green-numeric'
  outer: SectionSegment[]       // 外环，CCW 闭合段序列
  holes: SectionSegment[][]     // 内孔环列表，CW
  outerSourceFaces: number[][]  // 外环每段来源 faceIndex 列表（与 outer 等长）
  holeSourceFaces: number[][][]
  sourceFaceIndices: number[]   // 外环+内环源面 faceIndex 升序去重并集
  solidIndices: number[]        // 来源面所属 solid 全局下标升序去重（withSourceSolid=false 或无归属为空）
}
export interface SectionProfileOpenChain { segments: SectionSegment[]; sourceFaces: number[][] }
export interface SectionProfileResult {
  schemaVersion: 1
  units: 'mm'
  angleUnit: 'deg'
  plane: { point: Vec3; normal: Vec3; xAxis: Vec3; yAxis: Vec3 } // normal/xAxis 归一化，yAxis = normal × xAxis（u×v=n 右手系）
  want: 'curves' | 'faces'
  islands: SectionProfileIsland[]
  openChains: SectionProfileOpenChain[]
  diagnostics: { codes: string[]; coincidentFaceIndices: number[]; notes: string[] }
}
export function sectionProfile(shape: Shape, options: SectionProfileOptions): SectionProfileResult
```

### 6.2 平面基与 OCCT 平面锚点分离

- `n=normalize(plane.normal)`（长度 `<1e-12` 或非有限抛 `E_SECTION_PROFILE_BAD_PLANE`）；给 `xAxis` 则 `x0=xAxis-(xAxis·n)n`，长度 `<1e-12` 抛 `E_SECTION_PROFILE_BAD_XAXIS`；没给则在 `X/Y/Z` 单位轴中选与 `n` 点积绝对值最小者投影（确定性）。`u=normalize(x0)`，`v=n×u`，验证 `u×v=n`；2D 坐标 `(x,y)=((P-P0)·u,(P-P0)·v)`，逆变换 `P=P0+x*u+y*v`，`P0=plane.point`。
- 传给内核的 `gp_Pln` 锚点不用远离模型的输入 `point`（吸取 `sections.ts:154-157` 数值坑）：`b=raw.getBoundingBox(rootHandle)` 取包围盒中心 `C_bbox`（若失败回退 `P0`），垂足 `P_anchor=C_bbox - n*((C_bbox-P0)·n)`；调既有 `raw.sectionPlane(rootHandle, {x:P_anchor[0],...}, {x:n[0],...})`；交线点投影回 2D 仍统一用 `P0`。`sectionPlane` 内部用 `BRepAlgoAPI_Section(..., Standard_False)`，`!op.IsDone() || op.HasErrors()` 时抛错，共面时可能产交线也可能直接失败——faijs 必须在调 `sectionPlane` **之前**预扫描共面面（§6.4），`sectionPlane` 抛错时若 `coincidentFaceIndices.length > 0` 包装为专属 `FaijsError('E_SECTION_PROFILE_COINCIDENT_SECTION', ...)`（带 `details.coincidentFaceIndices/kernelMessage` 与微小平移平面避开共面的 hint），否则才包装为 `E_SECTION_PROFILE_KERNEL_FAILED`（`details.kernelMessage`）。**K-03 在 occt-wasm 新方法数为 0**（仅使用 5 方法中的 `shapeTolerance`/`isDegenerate` 作公差参考与退化预检，其余全为既有原语）。

### 6.3 曲线类型、2D 解析参数与 `SectionOtherSegment` 增量字段

`SectionOtherSegment`（`sections/contract.ts`）只增可选字段（不往 `line`/`arc` 段加任何键）：

```ts
// 均为可选；ellipse/parabola/hyperbola 块只在 curve 为对应 kind 时写入，块内 first/last 必填：
approx?: boolean        // 曲线是否为非解析闭式的数值/转换曲线：line/circle/ellipse/parabola/hyperbola 为 false；bspline/bezier/offset/other 为 true（spline 系数仍是该 B-spline 的精确投影，不做二次拟合；false≠2D 参数重参数化为线性）
tolerance?: number      // mm 3D 边公差参考（raw.shapeTolerance(eh)）
ellipse?: { cx: number; cy: number; majorRadius: number; minorRadius: number; xDir: [number, number]; yDir: [number, number]; first: number; last: number }
parabola?: { vx: number; vy: number; focal: number; xDir: [number, number]; yDir: [number, number]; first: number; last: number }
hyperbola?: { cx: number; cy: number; majorRadius: number; minorRadius: number; xDir: [number, number]; yDir: [number, number]; first: number; last: number }
```

块参数语义（`t` 为原始边参数）：`ellipse`/`hyperbola` 为 `P(t)=center+a cos t xDir+b sin t yDir` 与 `P(t)=center+a cosh t xDir+b sinh t yDir`；`parabola` 为 `P(t)=vertex+(t²/(4f))xDir+t*yDir`（`xDir` 为抛物线对称轴方向即焦距方向，`yDir` 为顶点切线方向）。块内 `first/last` 是**当前段遍历方向**上的起止参数（`traversalSign>0` 时为 `range.first/range.last`，`traversalSign<0` 时为 `range.last/range.first`），因此采样器直接按 `t = first + (last-first)*u (u∈[0,1])` 顺序求值即从 `(x1,y1)` 走到 `(x2,y2)`（双曲线尤其依赖这一点区分参数正负支，不能只看几何端点）。翻转段方向时 `first/last` 随之互换。

为在**不改变既有 `loopSegments` 默认输出**的前提下支持以上扩展，对 `sections/segments.ts` 做如下非破坏增量：

- `LoopCurveInfo` 增加可选字段 `approx?: boolean; tolerance?: number`（`snap/range/pFirst/pLast` 保持原类型）。把 `runsToSegments` 内的 `extended` 取为 `cached !== undefined && cached.approx !== undefined`（`cached` 为 `curveCache.get(run.handle)` 结果）。
- 在 `sections/segments.ts` **模块级导出**（不挂 `cad` 命名空间）`export function runsToSegments(kernel: BrepEngineApi, runs: LoopEdgeRun[], ctx: SegmentPlaneContext, curveCache?: Map<BrepHandle, LoopCurveInfo>): SectionSegment[]`：函数体由现有 `loopSegments` 去掉 `const runs = loop.edgeRuns; if (!runs || runs.length === 0) return undefined` 后的循环部分原样抽出；`loopSegments` 改为 `const runs = loop.edgeRuns; if (!runs || runs.length === 0) return undefined; return runsToSegments(kernel, runs, ctx, curveCache)`。`sectionProfile` 的闭合环与开放链都调 `runsToSegments(api, runs, ctx, curveCache)`，保证**每个 run 恰好输出一段**（`snap===undefined` 分支同样 push 一段 `other`），段下标与 `runs` 下标严格 1:1。`api` 即 `getBrepApi()`（类型满足 `BrepEngineApi`），与 `raw` 共享同一 arena 数字句柄（`occt-primitives.ts` 中 `asHandle`/`asShape` 均为数字恒等转换）。
- `runsToSegments`/`loopSegments` 既有 `traversalSign` 逻辑保持不变（仅当 `dist3(pFirst,pLast)>1e-9` 时按 `run.start` 到两端点距离判定；否则用 `run.reversed`——注意闭合曲线首末点重合时完全靠 `run.reversed` 定走向，且 `run.start` 字段本身在翻转时不会自动更新，所以方向规范采用先按原始 runs 生成段再整体 `reverseSegmentCycle` 的方案，见 §6.4，不能靠改 `run.reversed` 重跑 `runsToSegments`）。
- `other` 分支在现有 `seg`（含可选 `spline`）构造之后追加：`if (extended) { seg.approx = cached!.approx!; if (cached!.tolerance !== undefined) seg.tolerance = cached!.tolerance }`；仅当 `extended` 且 `snap.kind` 为 `'ellipse'|'parabola'|'hyperbola'` 时写入对应参数块；`!extended` 时不写 `approx/tolerance` 与参数块，既有调用方输出逐字节不变。参数块 2D 基向量构造：`projDir3(v: BrepVec3): [number,number] = [v.x*ctx.u[0]+v.y*ctx.u[1]+v.z*ctx.u[2], v.x*ctx.v[0]+v.y*ctx.v[1]+v.z*ctx.v[2]]`（**方向向量投影是点积，禁止用减原点的点投影 `project2D`**，否则 `plane.point` 非零会污染 `xDir`）；`pt3(p: BrepVec3): [number,number,number] = [p.x,p.y,p.z]`，椭圆/双曲线中心 `[cx,cy]` 用 `project2D(pt3(snap.center), {u:ctx.u,v:ctx.v}, ctx.point)`，抛物线顶点 `[vx,vy]` 用 `project2D(pt3(snap.vertex), {u:ctx.u,v:ctx.v}, ctx.point)`；`xr = projDir3(snap.kind==='parabola' ? snap.xDirection : snap.majorDirection)`，先校验 `hypot(xr) > 1e-9`（截面与圆锥轴平行等退化情形 `projDir3` 近零时抛 `E_SECTION_PROFILE_CURVE_DATA` 而非产 NaN），`xDir = [xr[0]/len, xr[1]/len]`；`s = (snap.axis.x*ctx.normal[0]+snap.axis.y*ctx.normal[1]+snap.axis.z*ctx.normal[2]) >= 0 ? 1 : -1`，`yDir: [number,number] = [s*(-xDir[1]), s*xDir[0]]`（使二维叉积 `xDir×yDir = s`，与 `P(t)` 几何一致）；`first = traversalSign>0 ? range.first : range.last`、`last = traversalSign>0 ? range.last : range.first`。单测在 16 个参数点断言参数块公式值与 `project2D` 后的 `curvePointAtParam` 差 `<1e-9`，且 `P(first)≈(x1,y1)`、`P(last)≈(x2,y2)`。

`sectionProfile` 填 `curveCache` 的具体流程（键为截面边句柄 `eh`）：

1. 过滤退化边：先调 `raw.isDegenerate(eh)`，为 `true` 的不进缓存/边集合（记 diagnostic `SECTION_DEGENERATED_EDGE`），避免对无 3D 曲线边调 `curveData` 或零长度段污染 Green 积分。
2. `cd = raw.curveData(eh)`（非退化边安全；异常包装为 `E_SECTION_PROFILE_CURVE_DATA`），用 `occt-primitives.ts` 内部导出（仅加 `export` 不改逻辑）的既有 `mapOcctCurveData(cd)` 转为 `BrepCurveSnapshot`（`BrepCurveSnapshot` 的 B-spline 数据嵌套在 `snap.bspline` 且 `poles` 为扁平 `number[]`，`mapOcctCurveData` 是 L1 `BrepEngineApi.curveData` 既有的同一转换函数，单一实现不复制字段映射）；`range = raw.curveParameters(eh)`；`pFirst = raw.curvePointAtParam(eh, range.first)`；`pLast = raw.curvePointAtParam(eh, range.last)`；`tolerance = raw.shapeTolerance(eh)`。`pFirst/pLast` 运行时即 `{x,y,z}` 对象，与 `LoopCurveInfo.pFirst/pLast: BrepVec3` 直接匹配。
3. **B-spline 系参数域对齐（入缓存前一次性做好）**：对 `bs = 'bspline' in snap ? snap.bspline : undefined` 存在时（`bspline` 必有；`bezier/offset/other` 有 `bspline` 才做）：
   - 展开 3D 极点元组 `poles3 = Array.from({length: bs.poles.length/3}, (_,k) => [bs.poles[3*k]!, bs.poles[3*k+1]!, bs.poles[3*k+2]!])`。
   - 若 `bs.periodic === true`：先用 §8 的纯 TS 泛型 `unperiodize1D<T>(degree, knots, mults, values: T[])`（对 `values` 做纯下标置换，不依赖 `T` 的数值运算）直接对 3D 极点向量数组整体调用：`u1 = unperiodize1D(bs.degree, bs.knots, bs.multiplicities, poles3)`（`u1.values` 即 `number[][]`）。先按展开后 distinct `knots/mults` 还原 flat knots `flat = expandKnots(u1.knots, u1.mults)`（局部 5 行 helper：每个 distinct knot 重复对应 mult 次），自然域为 `[domMin, domMax]`，其中 `domMin = flat[bs.degree]`、`domMax = flat[u1.values.length]`（**必须用 flat knots 下标 `degree` 与极点数，不能用 distinct `u1.knots[degree]`——非 clamped 前缀首 knot 重数可小于 degree+1，但由 `PrepareUnperiodize` 构造可证 `flat[degree] = bs.knots[0]` 且 `domMax - domMin = T = bs.knots[last] - bs.knots[0]`，单测断言锁定该恒等式**）。展开后非周期曲线在自然域 `[domMin + m*T, domMax + m*T]`（整数 `m`）上与原周期曲线逐参数相等（由 T 周期性保证， knots 常数平移 `c = m*T` 只把参数轴整体平移 `c`）。若 `range.last - range.first > T + 1e-9`（跨多周期边超出单周期）抛 `E_SECTION_PROFILE_CURVE_DATA`；否则令 `m0 = Math.round(((range.first+range.last)/2 - (domMin+domMax)/2)/T)`，在 `{m0-1, m0, m0+1}` 中取第一个满足 `range.first >= domMin + m*T - 1e-9 && range.last <= domMax + m*T + 1e-9` 的整数 `m`（三个候选必有一个满足，找不到同样抛 `E_SECTION_PROFILE_CURVE_DATA`），令 `c = m*T`，构造输入 `{ degree: bs.degree, knots: u1.knots.map(k => k + c), multiplicities: u1.mults, poles: u1.values, weights: bs.rational ? bs.weights : undefined, rational: bs.rational, periodic: false }`。
   - 非周期直接取 `{ degree: bs.degree, knots: bs.knots, multiplicities: bs.multiplicities, poles: poles3, weights: bs.rational ? bs.weights : undefined, rational: bs.rational, periodic: false }`。调 `trimNurbsCurve(inData, range.first, range.last)`（`trimNurbsCurve` 定义见 §5.4）裁剪对齐；捕获其普通 `Error` 包装为 `FaijsError('E_SECTION_PROFILE_CURVE_DATA', ...)`（`details` 带参数域与错误消息）。将结果组装回 `BrepNurbsCurveData`：`{ degree: tr.degree, rational: tr.rational, periodic: false, knots: tr.knots, multiplicities: tr.multiplicities, poles: tr.poles.flatMap(p => p), weights: tr.rational ? tr.weights : [] }`，缓存 `snap` 用 `{ ...snap, first: range.first, last: range.last, bspline: trimmedBs }`（`bspline` 变体 `poles` 扁平 xyz 与 `spline2DOf` 完全兼容；`spline2DOf` 内部 `reverseSpline` 处理 `traversalSign<0` 时反向参数 `sum-k` 基于已裁剪的 `first+last` 精确正确）。
   - 缓存 `range` 统一用 `raw.curveParameters(eh)` 的 `range` 入 `LoopCurveInfo.range`（确保与裁剪后 `first/last` 一致，且不依赖 `snap.first/last` 原值）；`approx` 按统一口径写入：`snap.kind` 为 `'line'|'circle'|'ellipse'|'parabola'|'hyperbola'` 时 `approx: false`，其余 `'bspline'|'bezier'|'offset'|'other'` 一律 `approx: true`；`circle` 段仍由既有 `arc` 分支输出 `makeArcSegment` 且不往 arc 段加 `approx` 键（`approx` 只写 `other` 段，圆/直线保持既有键集合）。

`approx` 口径的完整解释（JSDoc 同文）：`approx:false` 表示输出段携带解析闭式几何参数（`line` 端点、`arc` 圆心/半径/起止角或 `ellipse/parabola/hyperbola` 解析块）；`approx:true` 表示段几何由 B-spline 表示给出——其中截面交线 B-spline 系数本身就是 OCCT 对真实交线的容差内逼近，`bezier/offset/other` 亦非解析交线闭式；`tolerance` 给出 3D 边公差参考。

### 6.4 面域组装、源面归属与面积精确口径

统一约定：`raw = getOcctKernel()`，`api = getBrepApi()`（`OcctBrepEngineApi` 接口，底层即同一 `OcctKernel` 实例，`asHandle`/`asShape` 为数字恒等转换，故 `api` 产出的句柄与 `raw` 句柄同属一个 arena，`raw.release`/`raw.releaseSince` 可正常回收）。`ctx` 为 `SegmentPlaneContext`（`{ u, v, normal, point: [P0.x,P0.y,P0.z] }`，字段类型与 `sections/segments.ts` 既有定义对齐）。在取得输入 `rootHandle` 与 `faceHandles = raw.getSubShapes(rootHandle, 'face')`（共 `F` 个面，下标即全局 `faceIndex`）之后立即记 `mark = raw.checkpoint()`，最外层 `try { ... } finally { raw.releaseSince(mark) }` 回收 mark 后创建的全部临时句柄（截面 compound、截面边、`chainLoopsDetailed` 内部 `reverseShape` 副本、建面 wire/face/孔 wire、定向 `reverseShape` 边），输入句柄全在 mark 前，不被释放。`diagnostics` 的 `codes` 允许重复或按实现统一去重（本节统一约定：**同一 code 在一次调用中最多 push 一次**，`notes` 记录明细消息），测试断言用 `toContain`。

- **第 0 步：共面预扫描（必须在 `sectionPlane` 之前）**：令截面单位法向 `n`（§6.2）、平面锚点对象 `anchorObj = {x:P_anchor[0], y:P_anchor[1], z:P_anchor[2]}`。遍历 `faceHandles`，`sd = raw.surfaceData(fH)` 为 `kind==='plane'`（字段为 `sd.normal`/`sd.location`，均为 `{x,y,z}` 对象）时，设 `sn` 为 `sd.normal` 单位向量，`dN = |sn.x*n[0]+sn.y*n[1]+sn.z*n[2]|`，`dP = |(sd.location.x-anchorObj.x)*n[0]+(sd.location.y-anchorObj.y)*n[1]+(sd.location.z-anchorObj.z)*n[2]|`；若 `dN > 1 - 1e-9` 且 `dP < max(raw.shapeTolerance(fH), 1e-6)`，把全局下标 `f` 记入 `coincidentFaceIndices`（自然升序）并记一次 diagnostic `SECTION_COINCIDENT_FACE`，结果写入 `diagnostics.coincidentFaceIndices`。非共面候选面下标集 `candidateFaceIndices` = 其余全部面下标。共面面**不参与后续源面归属**（共面自相交不产生有限交线，且其内部区域点全落在面上会造成 5 点误判）。
- **第 1 步：截面求交与共面两路径确定行为**：
  - 调 `raw.sectionPlane(rootHandle, anchorObj, {x:n[0],y:n[1],z:n[2]})`。若抛错：`coincidentFaceIndices.length > 0` 时抛 `new FaijsError('E_SECTION_PROFILE_COINCIDENT_SECTION', ..., { details: { coincidentFaceIndices: [...coincidentFaceIndices], kernelMessage: msg }, hint: '截面平面与模型平面共面，OCCT BRepAlgoAPI_Section 无法给出稳定有限交线；请将 plane.point 沿 normal 微小平移（如 1e-4 mm）避开共面后重试。' })`（不使用笼统 `E_SECTION_PROFILE_KERNEL_FAILED`，也不伪造轮廓）；无共面面时才抛 `E_SECTION_PROFILE_KERNEL_FAILED`（`details.kernelMessage`）。外层 `finally` 负责 `releaseSince(mark)`。
  - 若 `sectionPlane` 成功返回 `sec`（含共面情况下 OCCT 返回交线的情况）：`edgeHandles = raw.getSubShapes(sec, 'edge')`。先排除退化边（`raw.isDegenerate(eh) === true` 的跳过并记一次 `SECTION_DEGENERATED_EDGE`），再对每条保留边计算源面归属（见第 2 步），**只把 `sourceFaces.length > 0` 的非退化边送入串环**；被剔除的纯共面面自贡献边（或无归属边）记一次 `SECTION_COINCIDENT_EDGE_FILTERED`（仅当确有剔除时），不进入假外环/假孔。若过滤后 `sectionEdges` 为空，直接返回空 `islands`、空 `openChains` 并记 `SECTION_EMPTY`（仍过 `finally` 回收，净句柄变化 0）。
- **第 2 步：`SectionEdge` 构造与源面归属（纯 TS）**：
  - `SectionEdge`（`api/section-face.ts`）定义为 `{ handle: BrepHandle; points: number[]; start: P3; end: P3 }`（`points` **必填**、`P3` 为 `[number,number,number]` 元组，`BrepVec3` 则是 `{x,y,z}` 对象，不可混写）。对每条保留边 `eh`：非退化已保证，取 `range = raw.curveParameters(eh)`（`curveParameters` 若抛错包装 `E_SECTION_PROFILE_CURVE_DATA`），`pf = raw.curvePointAtParam(eh, range.first)`、`pl = raw.curvePointAtParam(eh, range.last)`，`start: [number,number,number] = [pf.x,pf.y,pf.z]`，`end = [pl.x,pl.y,pl.z]`，`points = [...start, ...end]`。`chainLoopsDetailed` 的串环条件（`section-face.ts:206`）只比较 `e.start`/`e.end` 到 `cursor` 的距离，`points` 仅被拷入未被 `sectionProfile` 使用的 `Loop.points`（面积与包含判定后面全部用段几何重算），故 2 点 `points` 足够，不需要显示网格采样。同时填 §6.3 的 `curveCache.set(eh, ...)`。
  - 源面归属缓存：预先对每个候选源面算 `faceTol = raw.shapeTolerance(fH)`、`faceBox = raw.getBoundingBox(fH, {precise:false, useTriangulation:false})`（`{xmin,ymin,zmin,xmax,ymax,zmax}`）并缓存。对截面边 `eh` 取 5 个参数点 `t_k = first + (last-first)*k/4 (k=0..4)`、`p = raw.curvePointAtParam(eh, t_k)`（`{x,y,z}`）；对候选面先用外扩 `pad = max(faceTol, 1e-6)` 的 `faceBox` 预筛（5 点任一点越界即跳过），其余点 `uv = raw.uvFromPoint(fH, p)`（`p` 传 `{x,y,z}` 对象，与 native `Vec3` 参数类型一致）、`q = raw.pointOnSurface(fH, uv.u, uv.v)`、`d3 = Math.hypot(q.x-p.x, q.y-p.y, q.z-p.z)`；5 点全部满足 `d3 <= max(2*faceTol, 1e-5)`（`uvFromPoint` 内层 `ShapeAnalysis_Surface::ValueOfUV(p, 1e-6)` 用固定 `1e-6` 投影容差，阈值须留 10× 余量，不能卡死在 `1e-6`）且 `raw.classifyPointOnFace(fH, uv.u, uv.v)` 为 `'in'` 或 `'on'` 才归属该面（`uvFromPoint`/`pointOnSurface`/`classifyPointOnFace` 单次抛错用局部 `try/catch` 视为该面不匹配，不吞为其它错误也不发告警）。结果存 `edgeSourceFaces: Map<BrepHandle, number[]>`，值为升序去重的全局 `faceIndex`。
  - solid 归属：`anc = raw.ancestorsIndexed(rootHandle, 'face', 'solid')`（返回 `{offsets: Int32Array, values: Int32Array}`；`of('solid')` 与 `getSubShapes(rootHandle,'solid')` 同源，且根为单 solid 时 `TopExp_Explorer` 含根，故 `values` 下标与全局 `solidIndex` 一致）——第 `f` 个面的所属 solid 下标为 `Array.from(anc.values.subarray(anc.offsets[f]!, anc.offsets[f+1]!))`（已按 holder 升序且每个 holder 去重），预存 `faceSolids: number[][]`。
- **第 3 步：串环与 `runsToSegments` 对齐**：
  - 在 `api/section-face.ts` 的 `OpenChainInfo` 增可选字段 `edgeRuns?: LoopEdgeRun[]`，并把 `chainLoopsDetailed` 的 `if (!closed)` 分支（现 `:222`）改为 `openChains.push({ start: first.start, end: cursor, edgeRuns: runs })`（现有算法已持有 `runs`，对既有调用方完全非破坏；`chainEdges` 与内部 `reverseShape` 句柄仍由 mark 统一回收，`sectionProfile` 不读 `Loop.edges`/`OpenChainInfo` 之外的句柄）。
  - `chainLoopsDetailed(api, sectionEdges)` 返回 `{loops, openChains}`；**立即在串环后检查 `strictClosed`**：若 `openChains.length > 0 && options.strictClosed === true`，抛 `FaijsError('E_SECTION_PROFILE_OPEN_CHAIN', ...)`（`details.openChainCount = openChains.length`），不进建面。若 `openChains.length > 0` 且未 strict，记一次 `OPEN_SECTION_CHAIN`。
  - 每个闭合 loop `L`：`runs = L.edgeRuns ?? []`，`segs = runsToSegments(api, runs, ctx, curveCache)`；断言 `segs.length === runs.length`（缓存已为全部截面边句柄填充，`runsToSegments` 每 run 恰输出 1 段）。段源面数组 `srcFaces: number[][] = runs.map(r => edgeSourceFaces.get(r.handle) ?? [])`——**必须按 `r.handle`（原始截面边句柄）查 Map**，禁止用 `r.start` 三维点反查（多段共享端点且存在浮点差）。每个开放链 `oc` 同理：`runs = oc.edgeRuns ?? []`，`segments = runs.length ? runsToSegments(api, runs, ctx, curveCache) : []`，`sourceFaces` 同上。
- **第 4 步：段求值、Green 面积与奇偶深度包含森林**（替代原「最小容器二级归属」——旧算法在「岛中岛」（外环套孔、孔内再套独立岛）时会把内层外环误塞进外层 island 的 holes 导致面积重复扣减/拓扑错误）：
  1. **段上点求值 `evalOther2D(seg, u)`（`u∈[0,1]` 从段起点走到终点）与段稠密折线**：`line` 取 `(1-u)*x1+u*x2` 同式 y；`arc` 由 `startDeg/endDeg/ccw` 求带方向的终止角 `endA`（`ccw` 时把 `endDeg` 调整为大于等于 `startDeg` 的同余最小角，`!ccw` 时调整为不大于 `startDeg` 的同余最大角），`a = startRad + u*(endA-startRad)`，点 `(cx+r cos a, cy+r sin a)`；`other` 有 `spline` 时按 `t = sp.first + (sp.last-sp.first)*u` 用 2D NURBS de Boor（优先复用仓内已有曲线求值工具，无则写私有纯函数）求值（`reverseSpline2D` 已镜像 knots 并反转 poles 且保持 `first/last` 不变，故直接按 `[sp.first,sp.last]` 参数求值即从当前段 `(x1,y1)` 走到 `(x2,y2)`）；无 `spline` 但有 `ellipse/parabola/hyperbola` 块时按块 `t = blk.first + (blk.last-blk.first)*u` 代 §6.3 公式；`other` 既无 `spline` 又无解析块（仅无 `bspline` 转换结果的 `bezier/offset/other`）退化为 `(x1,y1)→(x2,y2)` 弦线参与归属（JSDoc 如实声明该兜底）。环折线由各段按 `line 2 点、arc 32 子区间、other 64 子区间` 采样拼接（去重相邻重复点、首尾闭合），仅用于包含测试。
  2. **每环有向面积 `A`（`A>0` 为相对 `u×v=normal` 的 CCW）**：全 `line/arc` 用**精确解析 Green**：`line` 贡献 `0.5*(x1*y2 - x2*y1)`；`arc` 贡献 `0.5*(cx*r*(sin aEnd - sin aStart) - cy*r*(cos aEnd - cos aStart) + r*r*(aEnd - aStart))`（含圆心平移项，**禁止只算扇形项而漏圆心项**，`aStart/aEnd` 即上面带方向的参数角）；含 `other` 段的环在环排序/方向判定阶段用段参数 64 子区间 Green（`0.5*Σ(x_k y_{k+1} - x_{k+1} y_k)` 沿段采样折线累加），最终输出面积另按第 6 步口径取高精度值。
  3. **包含森林**：环按 `|A|` 降序（并列按原下标升序稳定）排成处理序；`pointInLoop2D(pt, poly)` 用标准射线法（与多边形边距离 `<1e-7` 判为边界，返回 `inside=false`）。对每个环 `i` 取测试点：依次试各段中点 `u=0.5` 的求值点，选第一个不在其它候选环边界上的点 `q`（找不到则用首段中点）；`parent[i]` = 在已处理环中满足 `pointInLoop2D(q, poly_j) === true` 且 `|A_j|` 最小（并列取先处理者）的 `j`（`j !== i`），无则 `-1`；`depth[i] = parent[i] < 0 ? 0 : depth[parent[i]] + 1`（父必先处理故 `depth[parent]` 已知）。
  4. **岛屿组装**：每个**偶深度**环 `i` 生成一个独立 island（含 `depth=0` 与岛内岛 `depth=2`，`islandIndex` 按偶深度环在稳定 `|A|` 降序中的次序从 0 连续编号），其 `holes` 只收**直接父 `parent[h] === i` 的奇深度环 `h`**（各 island 互不串层、面积互不重复扣减；深度 2 岛有自己的独立 island 条目）。`outer`/`holes` 用下方方向规范后的段序列，`outerSourceFaces`/`holeSourceFaces` 用同步重排后的源面数组；`sourceFaceIndices` = outer 与各直属 hole 的全部 `sourceFaces` 并集升序去重；`solidIndices` = `withSourceSolid === false` 时为 `[]`，否则 `sourceFaceIndices` 经 `faceSolids` 映射后的并集升序去重。各孔源面数组按同一 island 内 `holes` 数组顺序对应。
  5. **方向规范（避开 `run.start` 不更新陷阱，禁止只改 `run.reversed` 重跑 `runsToSegments`）**：对每个环先按原始 `runs` 算 `segs` 与 `A`：outer 要求 `A > 0`（`flipCycle = A < 0`），hole 要求 `A < 0`（`flipCycle = A > 0`；`|A| < 1e-14` 退化零面积环不翻转）。`flipCycle === false` 时：`canonSegs = segs`、`canonSrc = srcFaces`、`buildRuns = runs.map(r => ({ handle: r.handle, useRev: r.reversed }))`；`flipCycle === true` 时：`canonSegs = reverseSegmentCycle(segs)`（`segs` 逆序并逐段翻转方向）、`canonSrc = srcFaces.slice().reverse()`、`buildRuns = runs.slice().reverse().map(r => ({ handle: r.handle, useRev: !r.reversed }))`（`buildRuns[k]` 对应原 `runs[n-1-k]`，相对原始截面边参数方向的反向标志必须取反）。建面边句柄由 `buildRuns.map(b => b.useRev ? api.reverseShape(b.handle) : b.handle)` 生成；源面查找始终用原始 `b.handle`（此处源面数组已随段重排好，不再重查 Map）。验证不变量：`canonSegs[k]` 的起点对应 `buildRuns[k]` 走向起点，且 `outer` 的 `A_canon > 0`、hole 的 `A_canon < 0`（单测逐环断言）。
- **`sections/contract.ts` 配套修改（非破坏）**：给 `reverseSegmentCycle` 加 `export`（内部模块导出，不挂 `cad`）；私有 `flipSegment` 的 `other` 分支改为：
  ```ts
  const out: SectionOtherSegment = { ...seg, x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1 }
  if (seg.spline !== undefined) out.spline = reverseSpline2D(seg.spline)
  if (seg.ellipse) out.ellipse = { ...seg.ellipse, first: seg.ellipse.last, last: seg.ellipse.first }
  if (seg.parabola) out.parabola = { ...seg.parabola, first: seg.parabola.last, last: seg.parabola.first }
  if (seg.hyperbola) out.hyperbola = { ...seg.hyperbola, first: seg.hyperbola.last, last: seg.hyperbola.first }
  return out
  ```
  必须用 `...seg` spread 保留全部字段，若只手工重组 5 个基础字段会**丢掉 `approx/tolerance/ellipse/parabola/hyperbola`**；spread 写法对不含扩展字段的 `other` 段其输出键集合与值与 `sections/segments.ts` 既有消费方兼容。写 `GOTCHA:` 单测钉住翻转后 conic `first/last` 互换、`approx/tolerance` 保留、`reverseSegmentCycle` 保持相邻段首尾相接。
- **第 5 步：建面与面积口径（`SectionProfileIsland` 不返回 face 句柄，建面仅供 `getSurfaceArea` 精确面积与可建面性验证）**：每个 island 是否全 line/arc 按自身 `outer` 与直属 `holes` 全部段判断：
  - 记 `Ao = Math.abs(A_outer)`、`AhSum = holes.reduce((s, h) => s + Math.abs(A_hole(h)), 0)`（与环原始符号无关）。
  - 全 `line/arc`：用第 4 步精确解析 Green 计算 `Ao`、`AhSum`，`area = Math.max(0, Ao - AhSum)`，`areaMethod='green-analytic'`、`areaExact=true`（两种 `want` 模式一致）。
  - 含 `other` 段且 `want === 'curves'`：不调用任何 `makeWire/makeFace`；用段参数采样 Green（各 `other` 段 256 子区间、line/arc 用解析贡献）计算 `Ao`、`AhSum`，`area = Math.max(0, Ao - AhSum)`，`areaMethod='green-numeric'`、`areaExact=false`。
  - 含 `other` 段且 `want === 'faces'`（默认）：对每个闭合环句柄序列 `const ws = api.makeWire(edgeHs)`，外层 `f0 = api.makeFace(outerWire)`，有孔时 `fFinal = api.addHolesInFace(f0, holeWires)`（`BrepEngineApi.addHolesInFace(face, holeWires: BrepHandle[]): BrepHandle` 一次传全部孔 wire，签名同 `api/section-face.ts` `makeFaceOrFail`；`addHolesInFace` 返回新句柄，赋给 `fFinal`，不要假定原地修改后仍用 `f0`）；成功则 `area = Math.max(0, api.getSurfaceArea(fFinal))`（返回 `number`），`areaMethod='surface-gprop'`、`areaExact=false`。**建面或 `getSurfaceArea` 任一步抛错**：局部 `try/catch` 捕获（临时句柄仍由最外层 `releaseSince(mark)` 统一回收，不在 catch 里二次手动 release），记一次 `SECTION_FACE_BUILD_FAILED` 并 `notes.push` 原错误消息，回退为该岛段采样 256 子区间 `green-numeric` 面积（若恰为全 line/arc 则回退解析 `green-analytic`），回退时若含 `other` 段额外记一次 `SECTION_AREA_NUMERIC_FALLBACK`；不使整个 `sectionProfile` 抛错。
  - `want:'curves'` 下 `outerSourceFaces`/`holeSourceFaces`/`sourceFaceIndices`/`solidIndices` 与 `want:'faces'` 完全一致，且 `outer`/`holes` 段序列逐字段一致（测试断言）。`want:'faces'` 时也照常输出 `openChains`（开放链仅由段给出，不进 `makeFace`）。
- **`band-profiles.ts` 同步**：`ringGreenArea` 改为接收分段序列（或与 `sectionProfile` 共用的段级解析/采样 Green helper）而非把 `other` 段当弦线：全 line/arc 用上述含圆心项的精确解析 Green（`areaExact:true`，`areaMethod='green-analytic'`）；含 `other` 段时若该岛已有精确面句柄则用 `getSurfaceArea`（`surface-gprop`，`areaExact:false`），否则用段参数采样 Green（`green-numeric`，`areaExact:false`）并在结果里如实保留 `areaMethod`/`areaExact` 字段；用 `GOTCHA:` 回归测试钉住旧实现把 `other` 段当弦线、圆心不在原点漏圆心项、硬编码 `areaExact:true` 的错误值与正确值。
- **句柄守恒与诊断汇总**：所有正常返回路径（含空截面 `SECTION_EMPTY`、开链非 strict、建面回退）与参数/`strictClosed`/共面求错路径，`shapeCount` 调用前后完全相等（`sectionProfile` 返回纯数据对象，不返回任何内核句柄；`sectionPlane` 在 `!IsDone() || HasErrors()` 时于 store 结果前抛错）。非法选项全部在 `mark` 前校验并抛带 `hint` 的 `FaijsError`：`plane.point`/`plane.normal` 结构非法、长度非 3、非有限数或零法向抛 `E_SECTION_PROFILE_BAD_PLANE`（§6.2），`xAxis` 结构非法或投影长度 `<1e-12` 抛 `E_SECTION_PROFILE_BAD_XAXIS`（§6.2）；`want` 非 `'curves'|'faces'`、`strictClosed`/`withSourceSolid` 非布尔抛专属参数码 `E_SECTION_PROFILE_BAD_OPTIONS`。

## 7. WP2：`edgeOn`/`wireOn`/`faceOn` 原生 pcurve 路径、UV 点列、复合面展开与自适应

### 7.1 公开契约与选项语义

`EdgeOnOptions`/`EdgeOnPrecision` 在 `api/wire-on.ts` 原地扩展；`UvPoint` 从 `api/index.ts` 导出（根 `index.ts` 自动透出）：

```ts
export type UvPoint = readonly [number, number]
export interface EdgeOnOptions {
  tol?: number               // 3D 后验偏差阈值（mm），默认 1e-6；仅 Shape 输入生效
  samples?: number           // 参数区间数，默认 20（正整数）；闭合输入边 UV 周期插值有效区间数上限为去重后点数，最少取 m=max(3,samples) 个左端点起步
  strictTolerance?: boolean  // true 超差抛 E_WIREON_TOLERANCE_EXCEEDED，否则 W_ 告警；默认 false；仅 Shape 输入生效
  periodic?: boolean         // 仅 edgeOn UV 点列生效：按周期闭合曲线插值（默认 false）；Shape 输入忽略
  adaptive?: boolean         // UV pcurve 嵌套二分自适应（仅 Shape 输入，默认 false）
  maxSamples?: number        // 自适应叶子区间上限（默认 Math.max(4096, samples*256)），仅 adaptive:true 生效
}
export interface EdgeOnPrecision {
  edgeIndex: number; maxUvDeviation: number; max3dDeviation: number
  effectiveSamples: number; targetTol: number; toleranceExceeded: boolean
  unmeasuredCount: number    // projectPointOnEdge 抛错未测点；>0 一律视为超差
}
```

`faceOnSurface` `FaceOnSurfaceOptions` 增 `adaptivePcurve?: boolean`（默认 false），`normalizeFaceOnSurfaceOptions` 白名单放行并校验布尔，`defineOp` `argKeys=['holes','orientation','tol','pcurveMode','adaptivePcurve']`，JSDoc 补 `@param options.adaptivePcurve`。

| 选项 | Shape 输入（edgeOn/wireOn/faceOn） | edgeOn UV 点列输入 |
|---|---|---|
| `samples` | 区间数：默认 20；adaptive:false 为初始插值区间数（闭合输入边 UV 插值最少 3 个左端点起步，去重后 `intervalCount` 以实际保留点数为准），adaptive:true 为初始根区间数 | 合法性统一校验（正整数），数值不参与插值 |
| `tol` | 3D 后验偏差阈值（默认 1e-6） | 合法性统一校验（正有限数），数值不参与后验判定（直接过 UV 点，无理想曲线可比） |
| `strictTolerance` | true 超差抛错，默认 false | 类型合法性统一校验，数值忽略 |
| `periodic` | 类型合法性统一校验；数值忽略（闭合与否由 `raw.curveIsClosed(edge)` 决定，不读 `periodic` 选项） | true 按周期闭合 UV 插值（默认 false），需 >=3 个不重复首点 UV 点 |
| `adaptive` | true 启用自适应 UV pcurve 细分（默认 false） | 传 true 抛 `E_WIREON_BAD_ADAPTIVE` |
| `maxSamples` | 仅 adaptive:true 生效（须为整数且 `>=3`），默认 `max(4096, samples*256)`（非 adaptive 时也校验正整数） | 合法性校验（非正整数抛 `E_WIREON_BAD_SAMPLES`），数值忽略 |

坐标约定不变：输入曲线点 `(x,y)` 直接读作宿主面 `(u,v)`（忽略 z，不空间投影）；`edgeOn` 的 UV 点列 `[u,v]` 直接作宿主 UV。几何精确性分层：`Geom2dAPI_Interpolate` 在宿主 UV 域精确过给定 UV 点生成 2D 曲线作精确 pcurve；`BRepBuilderAPI_MakeEdge(pcurve, surface)` 把 pcurve 绑定宿主面建边；3D 曲线由 `BRepLib::BuildCurves3d(edge, 1e-7, GeomAbs_C1, 14, 2000)` 从 pcurve 反算（3D 曲线为 1e-7 容差近似，不宣称解析 3D 类型保持）；后验 `tol` 仍是理想映射曲线与实际建成 3D 边的 3D 偏差上限。

### 7.2 薄原语 `interpolateUVCurveOnSurface` 与 TS 采样组装

`occt-wasm` 完整规格见 §11.1.2（5.33.0 最终 API）；faijs 调用经 `raw.interpolateUVCurveOnSurface(hostFace, uvPoints2D, { params, periodic, tolerance })`（occt-wasm TS 包装接受 `Array<{u:number;v:number}>`，faijs 直接传 `UvPoint` 的 `{u,v}`，不再映射为 `{x,y}`；`params` 缺省时包装内生成均匀参数：非周期长度 `n` 的 `i/(n-1)`、周期长度 `n+1` 的 `i/n`，即 `i/(expected-1)`，范围 `0..1`；`tolerance` 默认 `1e-9`，语义是相邻点的最小 UV 间距，过近抛错，不是拟合误差或参数域上限）。已按 `Geom2dAPI_Interpolate.cxx` 与 5.33.0 TS 包装核实约束，设计必须全部满足：
1. 显式参数构造要求 `periodic ? params.length === n + 1 : params.length === n`；TS 包装要求所有参数有限且严格递增，缺省生成均匀参数。
2. 相邻 `uvPoints[i]` 与 `uvPoints[i+1]` 距离必须 **`>= tolerance`**；5.33.0 C++ 在构造插值器前显式逐对检查（非周期查 `k=0..n-2`，周期查 `k=0..n-1` 且 `next=(k+1)%n`，含末点到首点的闭合跨段），过近抛 `std::runtime_error` 并指出具体点下标；周期 `uvPoints` **不得重复首点**（否则末点到首点距离为 0 会被拒）。
3. `CheckParameters`（`Geom2dAPI_Interpolate.cxx`）要求相邻参数差 `>= RealSmall()`，其中 `RealSmall()` 在 `Standard_Real.hxx:131-135` 定义为 **`DBL_MIN`（最小正正规 double，约 `2.225e-308`，不是 `1e-15`）**，且对 NaN 参数差比较返回 false；TS 层统一要求参数有限且严格递增（相邻差 `>=1e-12`），远严于内核阈值。`periodic:true` 时 `n >= 3`（主动收紧到 `>=3`，保证三次周期插值分支稳定）；点数上限 1,000,000，参数数组上限 1,000,001（C++ 校验）。

TS 内部纯编排函数（不挂公开命名空间）：
```ts
function assembleEdgeUVSamples(
  raw: ReturnType<typeof getOcctKernel>,
  edge: BrepHandle,
  tParams: number[],   // 原始边参数采样列表；closed=true 时为各区间左端点（可含或不含末端，函数统一处理），closed=false 时首元素=pr.first 末元素=pr.last
  closed: boolean,     // raw.curveIsClosed(edge) —— 3D 闭合边其映射 UV=(p.x,p.y) 首尾也重合
  uvTol: number,       // 固定传 PCURVE_UV_TOL = 1e-7（UV 量纲，与用户 3D tol 解耦）
): { uvPoints: Array<{ u: number; v: number }>; params: number[]; periodic: boolean; intervalCount: number }
```
精确算法（核心规则：**UV 插值闭合与否只看 `closed = raw.curveIsClosed(edge)`（3D 闭合 ⇒ UV 首尾重合），不读 `curveIsPeriodic` 或选项 `periodic`**；开放 UV 曲线走非周期插值保留首末端点，闭合 UV 环走周期插值且采样点不重复首点）：
- 取 `pr = raw.curveParameters(edge)`（`pr.last - pr.first <= 1e-12` 直接抛 `E_EDGE_ON_DEGENERATE`）；对每个 `t∈tParams` 调 `p = raw.curvePointAtParam(edge, t)`（`try/catch` 抛错包装为 `E_EDGE_ON_DEGENERATE`），`uv_k = { u: p.x, v: p.y }`；断言全部 `t` 与 `uv` 分量有限。记 `duv(a,b) = Math.hypot(a.u-b.u, a.v-b.v)`。
- **`closed === true`（闭合 UV 环 → 周期 UV 插值）**：若输入 `tParams` 末项 UV 与首项 `duv < uvTol` 且对数长度 `> 1`，先去掉末项对（即使调用方误传了含末端列表也不会产生重复闭合点）。从左到右顺序扫描剩余对：首对必保留；后续对仅当 `duv(uv, lastKeptUv) >= uvTol` 才保留（同时把对应 `t` 压入 `keptT`）。扫描完后，若 `keptT` 长度 `>= 2` 且最后一对 `duv(keptLastUv, firstUv) < uvTol`（末端内点离闭合起点太近，会在 `MakeEdge` 闭合跨段附近挤点），持续从尾部弹出最后保留对直到只剩 1 对或 `duv >= uvTol`。之后校验：保留点数 `n >= 3`、`keptT` 严格递增、`pr.last - keptT[n-1] > 1e-12`（保证闭合末参数严格大于最后一个左端点参数）；不满足抛 `E_EDGE_ON_DEGENERATE`。`params = [...keptT, pr.last]`（因首对保留 `keptT[0] === tParams[0]`，长度恰 `n+1` 且末段差 `pr.last - keptT[n-1] > 1e-12`），`uvPoints = keptUv`（长度 `n`，不重复首点），返回 `periodic: true, intervalCount: n`（`intervalCount = params.length - 1`）。
- **`closed === false`（开放 UV 曲线 → 非周期 UV 插值）**：先整理 `tParams` 使其首参数 `= pr.first`、末参数 `= pr.last`（调用方标准输入本就含两端；内部去重只作用于内部索引 `1..tParams.length-2`）：首对（`t=pr.first`）必保留；内部对仅当 `duv(uv_i, lastKeptUv) >= uvTol` 才保留；处理末对（`t=pr.last`）时若 `duv(lastUv, lastKeptUv) < uvTol`，从尾部弹出内部保留对（不弹首对）直到 `lastKeptUv` 是首对或 `duv(lastUv, lastKeptUv) >= uvTol`，随后推入末对；若最终只剩首末两对仍 `duv(firstUv, lastUv) < uvTol`，说明整条 UV 映射塌缩，抛 `E_EDGE_ON_DEGENERATE`。要求 `n >= 2` 且 `keptT` 严格递增、`params` 相邻差 `> 1e-12`（参数域本身极短由前置 `pr.last-pr.first > 1e-12` 保证，内部参数间距因 `tParams` 非均匀或二次映射在极端退化时仍兜底检查），`params = keptT`（长度 `n`，首尾精确等于 `pr.first`/`pr.last`），返回 `periodic: false, intervalCount: n - 1`（`= params.length - 1`）。**非周期分支绝不把首尾重合的重复点直接送进 `Geom2dAPI_Interpolate`**。
- 两种分支在返回前统一断言：所有 `uvPoints` 分量与 `params` 均有限、`params` 严格递增（相邻差 `>= 1e-12`）、所有相邻 `uvPoints` 距离 `>= uvTol`、周期模式 `params.length === n+1` 且 `n >= 3`、非周期模式 `params.length === n` 且 `n >= 2`——任一断言失败抛 `E_EDGE_ON_DEGENERATE`，绝不把非法点列送内核产生裸 `Standard_ConstructionError`。

### 7.3 `wire-on.ts` 默认原生 pcurve 路径（Shape 输入、adaptive:false）

- 清理与统一句柄所有权规则：`wire-on.ts` 删除 `sampleEdgeAsHostUV` import 与仅旧 3D 路径使用的私有 `dedupeAdjacent`；新增 `PCURVE_UV_TOL=1e-7`；文件头注释更新为「XY 读作 UV → 原生 UV 域插值建 pcurve 边」。`geometry2d/bridge/on-surface.ts` 与 `on-surface.test.ts` 保持不动。`defineOp` **不会**自动 `checkpoint/releaseSince`（已核实 `define-op.ts`），故所有涉及建边/建面/wire 的函数采用显式 `owned = new Set<BrepHandle>()` 记账：每创建一个新 arena 句柄即 `owned.add(h)`；同一函数内被后继产物替换或已并入父 TopoDS 形状且不再单独需要的句柄可随时 `releaseOwned(owned, h)`（内部 `if (owned.delete(h)) raw.release(h)`，集中封装只此一处）；函数正常返回前把**移交调用方/返回值引用的句柄** `owned.delete(keepH)`，最后 `finally { for (const h of owned) raw.release(h); owned.clear() }`（C++ `release` 底层为 `arena_.erase(id)` 幂等安全，但代码层面坚持每句柄只经 `releaseOwned` 释放一次）。注意 `fromBrepCurve(..., { solid: finalH })`/`fromBrepFace(..., { solid: finalH })` 返回的 `Shape` 持有 `finalH` 作后续生命周期句柄，因此**只有 `{ solid: finalH }` 里的那一个顶层句柄保留**（单条结果即该条边/面句柄，多条 compound 结果即 `comp` 句柄；组成 `comp` 的子边句柄在 `makeCompound` 成功后不再单独保留，可留在 `owned` 里随 `finally` 释放——C++ `TopoDS_Compound`/`TopoDS_Wire` 自持子形状 `TShape` 引用，释放 arena 子句柄不影响父形状）。输入参数 `edges`/`wires`/`faces`/`hostFace` 的原始句柄**绝不加入 `owned`**。
- 退化预检 `assertMappedEdgeNotDegenerate(api, raw, hostFace, edge, edgeIndex)`：**第一步先调 `raw.isDegenerate(edge as never)`**，为 true 立即抛 `E_EDGE_ON_DEGENERATE`（避免对无 3D 曲线退化边调 `curveParameters`/`curvePointAtParam` 触发内核 `No geometry`）；其次取参数域相对位置 `[0,0.25,0.5,0.75,1]` 五点（`pr = raw.curveParameters(edge)`，`t = pr.first + (pr.last-pr.first)*r`）调 `raw.curvePointAtParam(edge,t)`（抛错同样包装 `E_EDGE_ON_DEGENERATE`），把 `(p.x,p.y)` 代 `api.pointOnSurface(hostFace,p.x,p.y)` 得理想映射点（`{x,y,z}`），五点两两最大 3D 距离 `<1e-9` 抛 `E_EDGE_ON_DEGENERATE`（覆盖既有球面极点 `v=π/2` 退化测试与 hint 要求）。该预检对 `adaptive:false` 与 `adaptive:true` 一致执行。
- 抽共享建边小工具 `buildMappedCandidate(raw, hostFace, edge, tParams, closed)`：调 §7.2 `assembleEdgeUVSamples(raw, edge, tParams, closed, PCURVE_UV_TOL)` 得 `s`，再 `raw.interpolateUVCurveOnSurface(hostFace, s.uvPoints, { params: s.params, periodic: s.periodic, tolerance: PCURVE_UV_TOL })` 得边句柄（`BrepHandle`），返回 `{ handle, s }`；非 `FaijsError` 的内核异常包装为 `FaijsError('E_WIREON_PCURVE_BUILD_FAILED', ...)`（`details.kernelMessage`），不静默回退旧 3D 采样路径。
- `buildEdgeOnFaceMeasured` 主流程（同时服务默认与 `adaptive:true`）：
  1. `resolveSamplesAndTol(opts)`（§7.6 扩展版）得 `{samples,tol,strictTolerance,adaptive,maxSamples,...}`；`closed = raw.curveIsClosed(edge as never)`；`closed && samples < 2` 抛 `E_EDGE_ON_DEGENERATE`（保持闭边 `samples:1` 拒绝契约；开放边 `samples:1` 允许，`Geom2dAPI_Interpolate` 2 点走 degree 1 精确直线段，既有 `samples:1` 直线用例继续通过）。
  2. 调 `assertMappedEdgeNotDegenerate`。`pr = raw.curveParameters(edge)`，`periodU = hostUPeriod(api, hostFace)`（保留既有函数与 `u` unwrap 逻辑）。
  3. `adaptive === false`：取 `m = closed ? Math.max(3, samples) : samples`，`tParams = closed ? Array.from({length: m}, (_,k) => pr.first + (pr.last-pr.first)*(k/m))`（闭合左端点，不含重复末端）`: Array.from({length: m + 1}, (_,k) => pr.first + (pr.last-pr.first)*(k/m))`（开放含两端）；`const owned = new Set<BrepHandle>()`，调 `buildMappedCandidate` 建边并 `owned.add(handle)`；`intervalCount = s.intervalCount`、`measureIntervals = s.intervalCount`。`adaptive === true` 走 §7.6 自适应循环（同一 `buildMappedCandidate` 与后验函数），得最终 `handle` 并放入该 `owned`、最终 `s.intervalCount`。
  4. 后验测量修复漏测（改造 `wire-on.ts:203-249` 的 `measureBuiltEdgeOnPrecision`）：签名 `denseIntervals` 参数替代原 `samples`（调用方传 `Math.max(samples, intervalCount)`），公式仍用 `dense = Math.min(1024, Math.max(64, denseIntervals * 4))` 保持既有采样密度上限不变；返回类型改为 `{ maxUvDeviation: number; max3dDeviation: number; unmeasuredCount: number }`，初始化 `unmeasuredCount = 0`；`try { closest = raw.projectPointOnEdge(built, ideal) ... } catch { unmeasuredCount++; continue }`（原空 `catch { continue }` 把漏测当零误差，必须改掉）；`d3 = dist3(closest.point, ideal)` 更新 `max3d`；`raw.uvFromPoint` 计算 `maxUv` 保持原 best-effort（`uvFromPoint` 失败不影响 3D 偏差与 `unmeasuredCount`）。返回 `unmeasuredCount` 一并传出。
  5. `toleranceExceeded = max3dDeviation > tol || unmeasuredCount > 0`；组装 `precision` 全 7 字段：`{ edgeIndex, maxUvDeviation, max3dDeviation, effectiveSamples: intervalCount, targetTol: tol, toleranceExceeded, unmeasuredCount }`（`EdgeOnPrecision` 接口显式声明这 7 个字段，既有 6 字段保留并新增 `unmeasuredCount: number`）。超差时 `details` 在原字段基础上补 `unmeasuredCount`，`msg` 在 `unmeasuredCount > 0` 时追加 `, ${unmeasuredCount} sample point(s) failed projection`；`strictTolerance: true` 抛 `FaijsError('E_WIREON_TOLERANCE_EXCEEDED', ...)`（`handle` 仍在 `owned` 内，由 `finally` 自动释放，不要手动 release 后再让 finally 重复管）；否则 `reportRuntimeNotice` 发 `W_WIREON_TOLERANCE_EXCEEDED`（保持 `{code:'W_WIREON_TOLERANCE_EXCEEDED', severity:'warn', details:{wireOn: details}}`）。正常或仅告警返回前把最终 `handle` 从 `owned.delete(handle)`（不立即 release），`finally` 释放 `owned` 中其余临时句柄后把 `handle` 返回给调用方（所有权移交调用方）。`hint` 更新为「增大 samples、开启 adaptive:true 或放宽 tol，或检查输入边映射后的 UV 是否落在宿主面有效参数域；或去掉 strictTolerance 以仅告警」。
- `buildWireOnFace`（`:252-266`）改造与句柄守恒：`st = String(api.shapeType(wireHandle)).toLowerCase()`；`edges = st === 'edge' ? [wireHandle] : api.getSubShapes(wireHandle, 'edge')`（注意 `getSubShapes` 返回的是新 arena 句柄：当 `st !== 'edge'` 时把这些 `edges` 句柄放入 `owned`，`st === 'edge'` 时 `edges[0]` 是输入句柄**绝不入 `owned`**）。局部 `owned = new Set<BrepHandle>()` 内：逐边 `r = buildEdgeOnFaceMeasured(hostFace, e, opts, i)`，`built.push(r.handle)` 并 `owned.add(r.handle)`（`buildEdgeOnFaceMeasured` 内部已清理它自己的临时项，交出的 `handle` 现在归 `buildWireOnFace` 的 `owned` 管）；`w0 = api.makeWire(built)`（`owned.add(w0)`）；`wire = fixWireOnFaceBrep(w0, hostFace)`（`owned.add(wire)`，若 `wire !== w0` 因 `Set` 自动去重两个句柄都在 `owned` 中受控）；返回前 `owned.delete(wire)`（最终 wire 句柄移交调用方），`finally` 统一释放 `owned` 剩余项（包含全部 `built` 中间映射边、`edges` 派生子句柄、被 `fixWireOnFaceBrep` 替换掉的 `w0`）——中途第 `k` 条建边失败时 `owned` 内已成功句柄同样全部回收。同时修掉 `edgeOnBrep`/`wireOnBrep`/`faceOnBrep` 多结果时 `built` 中间边/wire/face 在 `makeCompound` 后的 arena 句柄滞留：外层同样用 `owned` 集合管理 `built` 各项、`comp` 与 `edgeOnBrep`/`wireOnBrep` 的包装中间句柄，返回前仅 `owned.delete(finalKeepHandle)`（单结果即传给 `solidToShape`/`fromBrep*` 的 `{ solid: finalH }` 里的那个句柄；多结果即 `comp` 句柄），其余 `owned` 在 `finally` 释放（C++ 父形状自持子 TShape；若包装链还新建了非 `{solid}` 引用的中间 compound 句柄也一并纳入 `owned`）。

### 7.4 `edgeOn` UV 点列输入与 `periodic` 分支

- 分发判定：`edgeOnBrep` 先 `host=requireSingleHostFace(hostFace,'edgeOn')`，再用 `isUvPointInput(edges)` 判断：`Array.isArray(edges) && edges.length>0 && Array.isArray(edges[0])` 即进入 `edgeOnUvPoints(host, edges, opts)`（即使结构非法 `[0,0,0]` 或单点 `[[0,0]]` 也进 UV 分支报专属错误，不掉进 Shape 分支报「不是 Shape」）；空数组与以 Shape 开头的数组走原 Shape 分支。
- `edgeOnUvPoints` 流程：
  1. `resolveSamplesAndTol(opts)` 统一完成选项类型/范围校验（非法 `samples:0`、`periodic:'yes'`、`adaptive:'yes'` 两种输入一致）。
  2. `opts?.adaptive===true` 抛 `E_WIREON_BAD_ADAPTIVE`（自适应只对 Shape 输入生效）。
  3. 点列校验：`periodic=opts?.periodic===true`；点数 `>=(periodic?3:2)`；每元素长度恰为 2 且两分量均有限 `number`；**相邻点（`i` 与 `i+1`，`i=0..n-2`）UV 欧氏距离全部 `>= PCURVE_UV_TOL`**（两种模式都查——`Geom2dAPI_Interpolate` 构造器 `CheckPoints` 要求相邻点距 `>= tolerance`，漏查非周期相邻重合点会直接在内核抛裸异常）；若 `periodic` 且末点与首点 UV 距离 `< PCURVE_UV_TOL` 也拒绝；任一失败抛 `E_EDGEON_BAD_UV_POINTS`（hint 写明非周期至少 2 点且相邻不重合、周期至少 3 个不重复首点且相邻不重合、`[u,v]` 长度 2）。
  4. 参数：`n=uvPoints.length`；`params = Array.from({length: periodic ? n+1 : n}, (_,k) => periodic ? k/n : k/(n-1))`（因第 3 步已保证周期 `n>=3`、非周期 `n>=2`，无需 `Math.max(1,...)` 兜底除零；周期 `params[n]=1` 对应闭合末参数；非周期首 0 末 1 且严格递增）；局部 `owned = new Set<BrepHandle>()`，`built=raw.interpolateUVCurveOnSurface(host, uvPoints.map(([u,v])=>({u, v})), {params, periodic, tolerance:PCURVE_UV_TOL})` 入 `owned`；内核异常（非 `FaijsError`）包装为 `E_EDGEON_UV_BUILD_FAILED`（附原 message，由 `finally` 清 `owned`）后抛出；返回包装与 `edgeOnBrep` 单边既有写法一致：`const result = fromBrepCurve(solidToShape(api, built), {solid: built})`，随后 `owned.delete(built)`（`built` 移交返回的 `Shape`），`finally` 清 `owned`。UV 点列结果不做空间投影、不发 `tol` 偏差告警。
- **非有限数双层错误码契约（`GOTCHA:`）**：公开 `cad.edgeOn(host, [[0,0],[NaN,1]])` 由 `define-op.ts` 的 `findNonFinite` 门禁先抛 `E_ARGS_NOT_FINITE`（既定保护，不改写为 `E_EDGEON_BAD_UV_POINTS`）；长度非 2、点数不足、周期首尾重复点抛 `E_EDGEON_BAD_UV_POINTS`；`periodic:'yes'` 抛 `E_WIREON_BAD_PERIODIC`；UV 点列传 `adaptive:true` 抛 `E_WIREON_BAD_ADAPTIVE`。

### 7.5 `faceOn` compound 输入展开

- `collectInputFaces(inputH: BrepHandle, out: BrepHandle[], derived: Set<BrepHandle>): void` 递归展开（模块内私有函数；禁止直接对 compound 调 `getSubShapes('face')`，否则会把 compound 里混入的 solid/shell 内部面抽出来绕过拒绝语义）：
  - `String(api.shapeType(inputH)).toLowerCase() === 'face'` → `out.push(inputH)`；`inputH` 不加入 `derived`（若它是 `iterShapes` 产生的子面句柄，已在父层压入 `derived`；若它是用户输入根句柄则永不被释放）。
  - `shapeType === 'compound'` → `const children = raw.iterShapes(inputH as never) as unknown as BrepHandle[]`（`TopoDS_Iterator` 只返回直接子项，且 `iterShapes` 内部 `#vecToHandles` 已为每个直接子项在 arena store 新句柄）；`children.length === 0` 抛 `E_FACEON_INPUT_NOT_FACE`；对每个 `c` 先 `derived.add(c)` 再递归 `collectInputFaces(c, out, derived)`。**注意 `derived` 必须由调用方传共享 Set，任何一步递归抛错时调用方的 `finally` 都能释放已收集的全部 `derived` 句柄**（禁止在递归内部就地 `release` 而不登记 `derived`，否则深层子项递归抛错时会漏释放兄弟分支或半途 compound 句柄）。顶层输入句柄本身不入 `derived`。
  - 其他类型（含 solid box、shell、edge、wire）抛 `E_FACEON_INPUT_NOT_FACE`（hint：「faceOn 的输入必须是 face（或由 face 组成的 compound，例如复合文字轮廓）；实体/壳请先取面。」）。纯嵌套空 compound / 纯 edge compound 也会因上述分支抛该错。
- `faceOnBrep` 主循环改为：维护结果级 `owned = new Set<BrepHandle>()` 与 `built: BrepHandle[]`；对 `list` 逐项 `i` 在局部 `try/finally` 内处理：建 `itemOwned = new Set<BrepHandle>()`（`itemDerived` 收集后逐项 `itemOwned.add(h)` 汇入 `itemOwned`）与 `itemOut: BrepHandle[]`，调 `collectInputFaces(fh, itemOut, itemDerived)`，再对展开后的每个面 `itemFaceH` 执行既有 `outerWire → buildWireOnFace → fixWireOnFaceBrep → makeFaceOnSurface → addHolesInFace → orientOnHostCenter` 调用序列。当项产生的所有非返回句柄一律进 `itemOwned`（含 `itemDerived` 派生子句柄、`outerRaw`、`innerWires`、每次 `buildWireOnFace` 返回的原始 wire 与 `fixWireOnFaceBrep` 返回的 `outerFixed`——两者若不同都在 `itemOwned` 中、每轮孔 wire 的原句柄与 `fix` 后句柄、每步 `makeFaceOnSurface`/`addHolesInFace`/`orientOnHostCenter` 的新旧中间 `f`）。任一中间步骤抛错时局部 `finally` 释放 `itemOwned` 全部（并用 `raw.release` 逐个从 Set 清除的安全封装）；当项成功产出最终 `f` 时把 `f` 从 `itemOwned` 删去并 `itemOwned` 在 `finally` 释放剩余项、`f` 移交外层 `owned.add(f)` 与 `built.push(f)`。最终 `built.length === 1` 走 `fromBrepFace(solidToShape(api, built[0]), { solid: built[0] })` 并从 `owned.delete(built[0])`；多面 `comp = api.makeCompound(built)`（入 `owned`）后 `fromBrep(solidToShape(api, comp), { solid: comp })` 并从 `owned.delete(comp)`（`built` 子面句柄留在 `owned` 由 `finally` 释放，compound 自持 TShape 不受影响）；外层最末 `finally` 释放 `owned` 剩余全部。传 box 仍抛 `E_FACEON_INPUT_NOT_FACE`，且拒绝路径同样零句柄残留（用 `raw.shapeCount` 前后相等断言锁定）。

### 7.6 `edgeOn`/`wireOn`/`faceOn` 的 `adaptive`/`maxSamples`

1. 三处 `defineOp` 统一元数据：`argKeys=['tol','samples','strictTolerance','periodic','adaptive','maxSamples']`；`schema={tol:'number?',samples:'number?',strictTolerance:'boolean?',periodic:'boolean?',adaptive:'boolean?',maxSamples:'number?'}`；`paramDims={tol:'length',samples:'plain',maxSamples:'plain'}`（布尔不加，与 `strictTolerance` 现状一致）；三处 JSDoc 补齐 6 个 `@param options.*`（`periodic` 在 wireOn/faceOn 注明「仅 edgeOn UV 点列生效，本 op 忽略」），保证 `verify-script-face-jsdoc` 不因 schema/JSDoc 参数集不一致失败。注意 `edgeOn`/`wireOn`/`faceOn` 的 `options` 参数 JSDoc 与 TS 类型同时扩展（`edgeOn` 第二参类型接受 `Shape | Shape[] | ReadonlyArray<UvPoint>` 或对应公开重载，保持 test-d 与 `api-surface-snapshot` 一致）。
2. `resolveSamplesAndTol` 返回 `{samples,tol,strictTolerance,periodic,adaptive,maxSamples}`：保留既有校验与错误码（`samples` 正整数、`tol` 正有限数、`strictTolerance` 布尔）；新增显式类型检查 `periodic !== undefined && typeof periodic !== 'boolean'` 抛 `E_WIREON_BAD_PERIODIC`、`adaptive !== undefined && typeof adaptive !== 'boolean'` 抛 `E_WIREON_BAD_ADAPTIVE`；`maxSamples = opts?.maxSamples ?? Math.max(4096, samples*256)`，`!Number.isInteger(maxSamples) || maxSamples < 1` 抛 `E_WIREON_BAD_SAMPLES`；`adaptive === true` 时额外要求 `maxSamples >= 3`，否则抛 `E_WIREON_BAD_SAMPLES`（hint 写明 `adaptive:true 时 maxSamples 至少为 3，以满足闭合 UV 周期插值最少 3 点约束`）。
3. 自适应 UV pcurve 细分算法（`adaptive:true` 在 `buildEdgeOnFaceMeasured` 内执行，产出 `{ handle, intervalCount }` 后与 `adaptive:false` **共用 §7.3 第 4～5 步后验全量复核、超差告警/抛错与 `owned` 清理**，不另写一套超差分支）：
   - 前提已满足：`assertMappedEdgeNotDegenerate` 已跑、`closed = raw.curveIsClosed(edge)` 已知、`closed && samples<2` 已拒、`maxSamples >= 3` 已验。初始叶子区间集 `leaves: Array<[number, number]>` 为 `[pr.first, pr.last]` 的 `baseIntervals` 等分，其中 `baseIntervals = closed ? Math.max(3, Math.min(samples, maxSamples)) : Math.max(1, Math.min(samples, maxSamples))`（保证 `baseIntervals <= maxSamples`）；叶子端点用 `pr.first + (pr.last-pr.first)*k/baseIntervals`（末叶子右端精确写 `pr.last`）避免累计误差。
   - 从当前 `leaves` 生成 `tParams`：闭合边取各叶子左端点 `leaves.map(([a]) => a)`（长度 = 叶子数，不含重复末端）；开放边取 `[...leaves.map(([a]) => a), pr.last]`（长度 = 叶子数+1）。调 §7.3 的共享 `buildMappedCandidate(raw, hostFace, edge, tParams, closed)` 得 `{ handle: nextHandle, s }`（新句柄立即 `owned.add(nextHandle)`，`candidateIntervals = s.intervalCount`）。
   - 误差评估：对每个当前叶子区间 `[ta,tb]` 的固定内部相对位置 `r ∈ {0.25, 0.5, 0.75}`（`t = ta+(tb-ta)*r`），`p = raw.curvePointAtParam(edge, t)`，`ideal = api.pointOnSurface(hostFace, p.x, p.y)`，`try { prj = raw.projectPointOnEdge(nextHandle, ideal) → d = dist3(prj.point, ideal) } catch { d = Infinity }`（`!Number.isFinite(d)` 也记 `Infinity`）；记录每叶子最大测试误差 `leafErr[i]`。**必须测叶子内部非节点位置**（插值节点处精确过点会假收敛）。
   - 迭代规则：若所有 `leafErr[i] <= 0.5*tol`（2 倍安全系数）则**收敛**：采用本轮 `nextHandle` 作为最终候选、`intervalCount = s.intervalCount`，释放淘汰的旧 `candidate` 后结束循环。否则记 `marked` = 所有 `leafErr[i] > 0.5*tol`（含 `Infinity`）的下标；**若触上限无法全量二分当前叶子**（`leaves.length >= maxSamples` 或 `leaves.length + marked.length > maxSamples`，或 `marked.length === 0` 防御分支）则**停止细分但采用已按当前叶子建好的本轮 `nextHandle`** 作为最终候选（比保留上一轮更粗候选更合理，`intervalCount = s.intervalCount` 同样取本轮 `s.intervalCount`），释放旧 `candidate` 后退出循环；未触上限时把 `marked` 叶子二等分、其余原样保留生成新 `leaves`，释放本轮已淘汰的上一 `candidate`（通过 `releaseOwned(owned, oldCandidate)` 保证只释放一次）并继续下一轮。
   - 终止性证明：未收敛且未触顶退出的每一轮，`marked.length >= 1` 使叶子总数严格增加（至少 `+1`）且始终 `<= maxSamples`，故循环轮数不超过 `maxSamples - baseIntervals`（实际远小，约 `log2` 量级），**数学保证有限步终止**，无需魔法超时。`try/finally` 外层保证任何中途异常（如某轮插值失败、参数点异常）都释放 `owned` 中所有尚未移交的候选边句柄，正常返回前仅 `owned.delete(finalHandle)` 移交最终句柄。
   - **单调性诚实契约**：参数层面的叶子二分网格确实嵌套加细，但 `Geom2dAPI_Interpolate` 是全局三次 B-spline 插值（改一个内部区间会重分布整条曲线的插值误差），加上 `assembleEdgeUVSamples` 按 `uvTol` 做相邻 UV 去重，**不能保证相邻两档 `tol` 调用间 `effectiveSamples` 严格单调不降**。对外 JSDoc 与文档只承诺：① 分裂判据与嵌套二分规则确定；② 收敛阈值 `0.5*tol`（测试点取内部非节点位置）；③ `effectiveSamples === 最终选中候选的 s.intervalCount` 且恒有 `2 <= effectiveSamples <= maxSamples`（闭合周期 `3 <= effectiveSamples <= maxSamples`）；④ 最终结果一律经 `measureBuiltEdgeOnPrecision` 全量复核，`toleranceExceeded` 与 `strictTolerance` 反映真实后验偏差而非“细分了就是收敛了”。测试断言改为：随 `tol` 收紧最终 `max3dDeviation` 总体下降且最严档（可达精度内）`strictTolerance:true` 成功（`max3dDeviation <= tol`），以及 `effectiveSamples <= maxSamples` 与句柄守恒（`raw.shapeCount` 调用前后回到基线）；**禁止写跨档位 `effectiveSamples` 严格单调断言**。

### 7.7 `faceOnSurface.adaptivePcurve`（默认行为不变）

`api/surface-face/index.ts` 改动（已核实该文件现状：`pcurveMode` 默认 `'native'`、`fitTol = Math.max(opts.tol, 1e-4)`、`prepareWire(w, which)` 统一处理 outer 与每条 hole wire、`faceOnSurfaceBuildFailed(api, fh, wh, reason, holesCount)` 返回 `FaijsError`）：
1. `FaceOnSurfaceOptions` 加 `adaptivePcurve?: boolean`（默认 false），JSDoc 写明：**`adaptivePcurve:true` 对输入 3D wire 采用宿主 UV 重投影 + 自适应加密插值（不依赖输入原生 pcurve）**。在 `prepareWire` 入口把分支条件从 `opts.pcurveMode === 'project'` 改为 `opts.pcurveMode === 'project' || opts.adaptivePcurve === true`；内部当 `opts.adaptivePcurve === true` 时走 `projectWireOnHostAdaptive` 且**不走 `catch` 后的 native `fixWireOnFace` 静默回退**，失败或复核超差直接抛 `faceOnSurfaceBuildFailed(api, fh, wh, reason, opts.holes.length)`（若用户显式传 `pcurveMode:'native'` 与 `adaptivePcurve:true` 组合，在 `normalizeFaceOnSurfaceOptions` 抛 `E_FACEONSURFACE_BAD_OPTIONS` 提示二选一或改 `pcurveMode:'project'`，避免用户以为 native 模式被悄悄改掉）；`adaptivePcurve:false` 时 `prepareWire` 原逻辑（含 `W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK` 告警回退）逐字节不变。
2. `normalizeFaceOnSurfaceOptions`：返回类型与默认对象加 `adaptivePcurve:false`；白名单放行 `'adaptivePcurve'`；未知键错误 hint 更新为 `'faceOnSurface 只支持 holes / orientation / tol / pcurveMode / adaptivePcurve。'`；`adaptivePcurve !== undefined && typeof !== 'boolean'` 抛 `E_FACEONSURFACE_BAD_OPTIONS`；`adaptivePcurve === true && rec.pcurveMode === 'native'`（即调用方**显式**传了 `'native'`，用原始 `rec` 判断而非默认填充后的 `out.pcurveMode`）同样抛 `E_FACEONSURFACE_BAD_OPTIONS`。
3. `faceOnSurface` `defineOp`：`argKeys` 加 `'adaptivePcurve'`（原无 `schema`，保持原结构只扩 `argKeys` 与 JSDoc `@param options.adaptivePcurve`），JSDoc 参数集与 `argKeys` 一致过 `verify-script-face-jsdoc`。
4. 自适应投影 `projectWireOnHostAdaptive(api, raw, hostFace, wire): BrepHandle`（内部私有函数，外环与每条孔 wire 都经 `prepareWire` 走同一函数）：
   - 对 `edges = api.getSubShapes(wire, 'edge')` 逐边建候选：取 `{first,last} = raw.curveParameters(eh)`，初始叶子区间 64 等分（固定上限 `maxAdaptiveIntervals = 16384`）。每轮由当前叶子左端点（闭合输入边不含末端重复点，开放边含 `last`）组成采样参数列表 `ts`；对每个 `t`：`p = raw.curvePointAtParam(eh, t)`，`uv = raw.uvFromPoint(hostFace, p)`（若相邻采样 `u` 跨周期跳变超 `periodU/2`，用既有 `periodU` 规则对 `u` 连续 unwrap；`q = raw.pointOnSurface(hostFace, uv.u, uv.v)` 在周期面上与 unwrap 无关，仍得正确 3D 理想点），收集 `qList: BrepVec3[]`（`raw.interpolatePoints` 接受 `{x,y,z}` 点对象），调 `cand = raw.interpolatePoints(qList)` 建候选 3D 插值边（`cand` 入本函数 `owned` Set）。评估误差：对每个叶子 `[ta,tb]` 在相对位置 `{0.25,0.5,0.75}` 计算理想点 `p_t = raw.curvePointAtParam(eh, ta+(tb-ta)*r)` → `uv_t = raw.uvFromPoint(hostFace, p_t)` → `ideal = raw.pointOnSurface(hostFace, uv_t.u, uv_t.v)`，`prj = raw.projectPointOnEdge(cand, ideal)`，`d3 = dist3(prj.point, ideal)`（`projectPointOnEdge` 返回 `{point,...}` 对象，必须取 `.point` 算距离；不测插值节点本身）；`try/catch` 中投影或点求值失败记该点误差 `Infinity`。每叶子最大误差 `<= 0.5*opts.tol` 收敛；否则分裂 `leafErr > 0.5*opts.tol` 的区间，若 `leafCount + marked > maxAdaptiveIntervals` 则采用本轮已建好的 `cand` 停止细分，否则释放上一轮旧 `cand` 继续（终止性同 §7.6 严格增叶子数保证）。
   - 把该边最终选中 `cand` 收集进 `built`（同时从逐边候选循环的临时 `owned` 移交到本 wire 级 `owned`），随后 `w = api.makeWire(built)`（入 `owned`）；正常返回 `w` 前 `owned.delete(w)`，`finally` 释放 `owned` 中全部淘汰候选边、`built` 中间边（`makeWire` 后 C++ wire 自持子 TShape）与 `getSubShapes` 派生 `edges` 句柄。调用方 `prepareWire` 在拿到 `builtW = projectWireOnHostAdaptive(...)` 后调 `fixedW = fixWireOnFaceBrep(builtW, fh)`，若 `fixedW !== builtW` 用局部 `try/finally` 释放 `builtW`（两个都非输入句柄），返回 `fixedW`。
   - `fitTol` 调整：`const fitTol = opts.adaptivePcurve ? opts.tol : Math.max(opts.tol, 1e-4)`（让 `adaptivePcurve:true` 收紧 `tol` 不被 `1e-4` 下限卡住，outer 与 holes 两处既有 `wireFitMetrics` 守卫自动共用该 `fitTol`）。
   - **独立复核（超差统一报错，不与细分自测混用）**：在 `projectWireOnHostAdaptive` 内每条源边选出最终 `cand` 后、组装进 wire **之前**，立即对该 `cand` 做独立复核：取源边相对参数位置 `r ∈ {0.13, 0.37, 0.89}`（刻意避开细分的 `0.25/0.5/0.75` 测试点与插值节点），计算理想点 `ideal_r = raw.pointOnSurface(hostFace, uv_r.u, uv_r.v)`（`uv_r = raw.uvFromPoint(hostFace, raw.curvePointAtParam(eh, first + (last-first)*r))`），`dev = Math.max(...)` 取 `d3 = dist3(raw.projectPointOnEdge(cand, ideal_r).point, ideal_r)` 最大值（投影抛错记 `Infinity`）。若 `d > opts.tol`，抛内部专用错误 `FaijsError('E_FACEONSURFACE_ADAPTIVE_EXCEEDED', ..., { details: { maxDeviation: d, tol: opts.tol } })`；`cand` 等临时句柄由 `projectWireOnHostAdaptive` 的 `finally` 正常释放。外层 `prepareWire` 在 `adaptivePcurve === true` 分支捕获任何异常（含该内部错误与 `projectWireOnHostAdaptive` 其它失败），统一包装 `throw faceOnSurfaceBuildFailed(api, fh, w, reasonWithMaxDeviationAndTol, opts.holes.length)`（其中 `w` 为 `prepareWire` 入参原始 wire 句柄），不发 `W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK`、不回退 native。`fitTol` 的 `wireFitMetrics` 守卫同时保留生效。

### 7.8 WP2 依赖与生成物

- 5 方法中 WP2 只依赖 `interpolateUVCurveOnSurface`；`faceOnSurface.adaptivePcurve`、`unmeasuredCount` 修复、compound 展开、UV 点列校验不依赖新 facade 方法。
- 分类台账：`docs/analysis/2026-12-18-occt-smlib-api-classification.json` 的 `occt` 数组只为 5 个方法各加 `{"name":"<方法名>","category":"occt-only"}`（缺条目 `gen-engine-namespaces.ts:129-138` 报错），再跑 §12.2 生成器。
- 文档同步：更新 `docs/api-contract.md` §20.7 与 `.zh.md`/`.i18n.yaml`（原生 UV pcurve 路径、samples 区间数、UV 点列/periodic、faceOn compound、adaptive/maxSamples/adaptivePcurve、unmeasuredCount），跑 `verify-translation-pairing --write` 后 `npm run doc-sync`。
- 测试策略：`packages/core/test/api/wire-on.test.ts` 既有 12 用例断言全绿（阈值如 `<1e-5`、`tol:1e-4`、`tol:1e-9` 拒绝/`tol:1` 通过、极点 `E_EDGE_ON_DEGENERATE`、柱面跨缝与球面闭合端点 `<1e-6`、box 抛 `E_FACEON_INPUT_NOT_FACE` 按原断言验证；若某阈值因采样分布变化需复核，先实测偏差再决定，绝不放宽断言掩盖误差），新增用例见 §12.3。

## 8. WP3：周期、高阶、有理 NURBS `segmentBSplineSurface`

### 8.1 方案：faijs TS 移植 OCCT 周期展开 + 既有 Böhm 分段（0 新 occt-wasm 方法）

- 输入类型就是既有 `NurbsSurfaceOptions`（`nurbs-surface.ts:24-45`）：`degreeU/degreeV/poles[i][j]/knotsU/knotsV/multiplicitiesU/multiplicitiesV/weights?/periodicU?/periodicV?`。
- 非周期输入（`periodicU!==true && periodicV!==true`）：继续走现有 `segmentBSplineSurfaceBrep` 的 `normalizeSurfaceData → segmentSurfaceData → surfaceDataToOptions → nurbsSurfaceBrep`（`nurbs-surface.ts:501-506`），一行不改，既有非周期测试逐数值一致。
- 周期输入（`periodicU===true || periodicV===true`）：不再抛 `E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC`。在 `segmentBSplineSurfaceBrep` 开头分支：若任一方向周期，先调用新的纯函数 `unperiodizeSurfaceOptions(input: NurbsSurfaceOptions): NurbsSurfaceOptions` 把周期方向展开成**非周期（不要求 clamped）** B-spline 选项（`periodicU:false, periodicV:false` 显式写出），再走既有 `normalizeSurfaceData → segmentSurfaceData → surfaceDataToOptions → nurbsSurfaceBrep`。其中 **`unperiodizeSurfaceOptions` 展开步骤本身是纯 TS 数据运算、无临时内核句柄（`shapeCount` 净变化 0）**；随后分段建面的最终 `nurbsSurfaceBrep` 正常产生 1 个新面句柄（成功返回的 `Shape` 持有该句柄，释放 `Shape` 后 `raw.shapeCount` 回基线）。`normalizeSurfaceData` 本身不改（仍对周期输入抛 `E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC`，但 `segmentBSplineSurfaceBrep` 在调用它之前已展开），非周期输入路径逐行不动。
- **周期分支入口合法性预检（在 `unperiodizeSurfaceOptions` 内完成，错误码用 `E_SURFACE_SEGMENT_*`；非周期整路径仍走 `normalizeSurfaceData` 原校验不动，其共享 `checkKnots` 抛 `E_NURBS_SURFACE_BAD_KNOTS`）**：两方向分别按下式核对（与 `config.rs` `nurbsSurface` 的 `polesFor` 完全一致，`config.rs:3090-3123`）：
  - `degreeU/degreeV` 必须是整数且 `>=1`（内核另限 `<= Geom_BSplineSurface::MaxDegree() = 25`），否则抛 `E_SURFACE_SEGMENT_BAD_DEGREE`；
  - `poles` 为非空矩形二维网格、每行等长、`poles.length >= 2` 且 `poles[0].length >= 2`（`nurbsSurface` 要求 `nbU>=2 && nbV>=2`），每极点为有限 `[x,y,z]` 三元组，否则抛 `E_SURFACE_SEGMENT_BAD_POLES`；V 方向极点数记为 `poles[0].length`；
  - `knots.length >= 2`、`knots.length === mults.length`、所有 `knots` 有限严格递增、所有 `mults` 为正整数（且 knots 增量满足内核 `knots[i]-knots[i-1] > Number.EPSILON*|knots[i-1]|` 的正常浮点间隔）；任一不满足抛 `E_SURFACE_SEGMENT_BAD_KNOTS`；
  - 周期方向：`mults[0] === mults[last]`、`1 <= mults[0] <= degree`、每个内部重数 `1..degree`、极点数量（U 为 `poles.length`，V 为 `poles[0].length`）必须等于 `sum(mults) - mults[0]`（`polesFor` 周期分支 `sigma` 初值为 `first = mults[0]` 后累加内部重数返回，等于 `first + sum(interior) = sum(mults) - last = sum(mults) - mults[0]`）；不满足抛 `E_SURFACE_SEGMENT_BAD_KNOTS`（`details` 注明期望极点数 `expectedPoles` 与实际值 `actualPoles`）；
  - 非周期方向（混合周期输入时另一方向仍须核对）：`1 <= mults[0], mults[last] <= degree+1`、内部 `1..degree`、极点数 `= sum(mults) - degree - 1`，不满足同样抛 `E_SURFACE_SEGMENT_BAD_KNOTS`（保证展开后的非周期方向一定能通过后续 `normalizeSurfaceData`）；
  - `weights` 可选，若提供必须与 `poles` 同形状且每项 `Number.isFinite(w) && w > 0`（内核阈值 `w > gp::Resolution()` 中 `gp::Resolution() = RealSmall() = DBL_MIN ≈ 2.225e-308`，正常正数权重 `w > 0` 即满足，内核最终仍自行复核 `w > DBL_MIN`），否则抛 `E_SURFACE_SEGMENT_BAD_WEIGHTS`；`periodicU/periodicV` 若显式传入非布尔值抛 `E_SURFACE_SEGMENT_BAD_KNOTS`（提示 `periodicU/periodicV` 必须是布尔值）。
- **1D 精确展开算法（按 `OCCT/src/FoundationClasses/TKMath/BSplCLib/BSplCLib.cxx:2967-3080` 逐行 0-based 移植；不是按 degree 硬复制）**：
  ```
  function unperiodize1D(degree, knots, mults, values): { knots, mults, values }
    nK = knots.length; nV = values.length
    // PrepareUnperiodize 的 index/excessStart
    sigma = mults[0]; k = nK - 2; index = 0
    while (sigma < degree + 1) { sigma += mults[k]; k--; index++ }
    excessStart = sigma - (degree + 1)
    // PrepareUnperiodize 的 endCount
    sigma = mults[nK - 1]; k = 1; endCount = 0
    while (sigma < degree + 1) { sigma += mults[k]; k++; endCount++ }
    newKCount = nK + index + endCount
    newKnots = Array(newKCount); newMults = Array(newKCount)
    for (i = 0; i < nK; i++) { newKnots[i + index] = knots[i]; newMults[i + index] = mults[i] }
    period = knots[nK - 1] - knots[0]
    for (k = 0; k < index; k++) { newKnots[k] = newKnots[k + nK - 1] - period; newMults[k] = newMults[k + nK - 1] }
    newMults[0] -= excessStart
    sigmaEnd = newMults[index + nK - 1]
    for (pos = index + nK; pos < newKCount; pos++) {
      newKnots[pos] = newKnots[pos - nK + 1] + period
      newMults[pos] = newMults[pos - nK + 1]
      sigmaEnd += newMults[pos - nK + 1]
    }
    newMults[newKCount - 1] -= (sigmaEnd - (degree + 1))   // 对应 OCCT NewMults(末位) -= sigma - Degree - 1，其中 sigma 为末端累计 sigmaEnd
    newVCount = sum(newMults) - degree - 1   // 必等于 PrepareUnperiodize 的 NbPoles
    newValues = Array.from({ length: newVCount }, (_, i) => values[i % nV])
    return { knots:newKnots, mults:newMults, values:newValues }
  ```
  - 与 OCCT `BSplCLib::Unperiodize`（`BSplCLib.cxx:3024-3080`）逐句对应：首端 `newMults[0] -= excessStart` 对应 1-based `NewMults(1) -= sigma - Degree - 1`（首循环结束时的累计 `sigma = excessStart + degree + 1`）；末端 `sigmaEnd` 初值为 `newMults[index + nK - 1]`（0-based，对应 1-based `NewMults(index + Knots.Length())`）并在末端循环内累加每个镜像末端位置的重数，最后扣减的是 **`sigmaEnd - (degree + 1)`**（对应 `NewMults(NewMults.Length()) -= sigma - Degree - 1`），其中 `sigmaEnd` 是从 `newMults[index + nK - 1]` 起累加镜像末端重数的累计值（即 OCCT 末端循环结束后的 `sigma` 变量，与首端 `excessStart` 的首循环累计口径对称）。`newValues[i] = values[i % nV]` 对应 `Poles((k - 1) % Poles.Length() + 1)`。`newVCount` 必须与 `PrepareUnperiodize` 的 `NbPoles` 相等（单测断言）。结果满足 `sum(newMults) = newVCount + degree + 1`、`periodic=false`；**结果是非周期但不必 clamped**（首尾重数可 `< degree+1`，端点处仅有部分支撑）。
  - **精确展开示例（方案编写时已用本机 `occt-wasm` 5.29.0 `nurbsSurface` + `pointOnSurface` 实测对拍，最大误差 `< 8e-15`；升级到 5.33.0 后作为回归基线复测）**：① `degree=2`、`knots=[0,1,2,3,4]`、`mults=[1,1,1,1,1]`（`nV = 4`）→ `index=2, endCount=2, newKCount=9`，`newKnots=[-2,-1,0,1,2,3,4,5,6]`、`newMults` 为 9 个 `1`、`newVCount=6` 个极点（`values[i%4]`），展开后 flat 节点数组即这 9 个节点，自然域 `[flat[2], flat[6]] = [0,4]`；② `degree=2`、`knots=[0,1,2,3]`、`mults=[2,1,1,2]`（`nV = 3`）→ 自然域为 **`[0,3]`（即 `[knots[0], knots[nK-1]]`，不是 `[1,4]`）**。后续必须沿用 `segmentSurfaceData` 已有的 flat knots 域口径 `U[pU]`/`U[nu]`（其中 `U` 是展开后的 flat knots、`nu` 是展开后极点数，`nurbs-surface.ts:388-391`），**禁止用 distinct `newKnots[degree]` 当自然域起点**（非 clamped 首重数 `< degree+1` 时 `newKnots[degree]` 不等于 `U[degree]`）。
  - **曲面版**（对应 `BSplSLib::Unperiodize`，`C:\my\Faicad\OCCT\src\FoundationClasses\TKMath\BSplSLib\BSplSLib.cxx` 同名函数）：`poles[i][j]` 中 `i` 沿 U、`j` 沿 V，`weights` 同形状或 undefined。
    - 若 `periodicU`：对每个固定 `j` 列 `values[i]=poles[i][j]`（及 weights 列）调 `unperiodize1D(degreeU, knotsU, multiU, col)`，设返回新长度 `nU'`；重建 `polesU[i][j]`（`i=0..nU'-1`），weights 同。
    - 若 `periodicV`：在（已做 U 后的）网格上对每行 `i` 的 `values[j]=poles[i][j]` 调 `unperiodize1D(degreeV, knotsV, multiV, row)`，设新长度 `nV'`；重建。
    - 两方向均周期时先 U 后 V（算法各自只读对应方向 knots/mults，可交换，测试同时验证两顺序结果逐值相同）；非周期方向原样保留其 knots/mults/poles/weights，但输出选项统一带 `periodicU:false, periodicV:false`。
    - 返回 `NurbsSurfaceOptions`：`{degreeU,degreeV,poles:新网格,weights:有则新网格否则undefined,knotsU:新knotsU,multiplicitiesU:新multsU,knotsV:新knotsV,multiplicitiesV:新multsV,periodicU:false,periodicV:false}`。
  - **实现注意（1-based → 0-based）**：OCCT 算法为 1-based，TS 移植必须逐项改写并配 1D 单元测试（均匀周期圆 degree 2、非均匀重节点周期、degree 1/3/5、首尾重数 >1 的周期例含 `mults=[2,1,1,2]`/`[2,2,1,1,2]`、仅 U/仅 V/双周期、有理 weights）；测试用既有 `raw.nurbsSurface(input)` 建母面（**raw 层 `NurbsSurfaceInput.poles` 元素类型是 `{x,y,z}` 对象，必须把 `NurbsSurfaceOptions.poles` 的 `[x,y,z]` 元组逐点转换为 `{x:p[0],y:p[1],z:p[2]}`**，不可原样透传元组，否则内核抛 `pole coordinates must be finite`；母面句柄在测试 `finally` 中 `raw.release` 回收），对展开后的非周期 B-spline 用纯数学齐次 de Boor 求值（需要时实现私有 `evalNurbsSurface`，对 `(w*P,w)` 求值后除以权重，并先把 distinct `knots/mults` 展开成 flat knots 后取 `flat[degree]` 与 `flat[nPoles]` 作自然域端点）比对母面 `raw.pointOnSurface(mother,u,v)` 在自然域网格点上 `<1e-10`（返回 `{x,y,z}` 对象，按坐标算欧氏距离；非 clamped 端点及域边界同样验证），证明展开本身精确，再测 `segmentBSplineSurface` 最终面（结果面句柄同样释放）。
- **周期面参数域口径（恒等式，已由源码推导与实测双重验证）**：`unperiodize1D` 展开后的 flat 自然域端点满足**恒等式 `Uflat[degree] === knots[0]` 且 `Uflat[newVCount] === knots[nK-1]`**，展开后非周期曲线的自然域**恒等于原周期参数区间 `[knots[0], knots[nK-1]]`**（对首尾重数 >1 同样成立，如 `knots=[0,1,2,3], mults=[2,1,1,2]` 域为 `[0,3]`，实测 `uvBounds` 也等于 `[0,3]`），周期长度 `period = knots[nK-1] - knots[0]`。因此分段输入 `[u0,u1]×[v0,v1]` 的合法域 = `segmentSurfaceData` 内的 `[U[pU], U[nU]] × [V[pV], V[nV]]`（`U/V` 为展开后 flat knots，`nU/nV` 为展开后极点数）= **`[knotsU[0], knotsU[last]] × [knotsV[0], knotsV[last]]`**（也与原周期面 `uvBounds` 一致）。JSDoc 直接写「周期输入的合法域即原周期面的 UV 参数域 `[knotsU[0],knotsU[last]]×[knotsV[0],knotsV[last]]`」，越界仍由 `segmentSurfaceData.checkRange` 抛 `E_SURFACE_SEGMENT_RANGE`（`details.axis/first/last/domainMin/domainMax` 自动填入上述域值，容差 `eps = 1e-12*max(1,|min|,|max|)` 原样保留）。
- **验收 oracle 不依赖新 occt-wasm 方法**：`raw.nurbsSurface(motherInput)` 建母面句柄（`motherInput` 由 `NurbsSurfaceOptions` 转换：`poles` 从 `[x,y,z]` 元组映射为 `{x,y,z}` 对象，`weights` 二维数组与 `periodicU/V` 透传，字段名与 `NurbsSurfaceInput` 其余字段同名），在合法域内取网格 `(u,v)`，分段结果面对应 `Shape` 句柄 `segH` 的 `raw.pointOnSurface(segH,u,v)` 与 `raw.pointOnSurface(mother,u,v)`（两者均返回 `{x,y,z}` 对象）欧氏距离 `<1e-9 mm`（参数化保持，不重新归一化；注意分段面 `u0..u1` 参数不变）；测完 `finally` 中释放母面句柄与分段 `Shape`（释放后 `raw.shapeCount` 回基线）。再验证结果面 `surfaceData`/`faceDetails` 的 `periodicU===false && periodicV===false`、`uvBounds` 等于 `[u0,u1,v0,v1]`（分段后边界被 Böhm 插到重数 `degree+1`，结果面自然域即输入矩形）、`surfaceData.bspline` 的 `degreeU/V` 与 `weights` 保留（抽查关键权重）。

### 8.2 依赖、边界与测试

- 需改：新增纯函数文件 `packages/core/src/api/nurbs/unperiodize.ts`（导出 `unperiodizeSurfaceOptions(input: NurbsSurfaceOptions): NurbsSurfaceOptions` 与内部 `unperiodize1D`，仅由 `nurbs-surface.ts` 引用，不挂 `cad` 命名空间）；`packages/core/src/api/nurbs-surface.ts` 的 `segmentBSplineSurfaceBrep` 在 `normalizeSurfaceData` 前插入周期分支（`let opts = input.periodicU===true || input.periodicV===true ? unperiodizeSurfaceOptions(input) : input`），并更新 `segmentBSplineSurface` 的 JSDoc（删除「当前不支持周期面」，写明周期域口径与错误码）；`normalizeSurfaceData`、`segmentSurfaceData`、`surfaceDataToOptions` 代码保持不动（仅被传入展开后的非周期数据）；`docs/api-contract.md` 与 `.zh.md` 同步。
- 测试：`segment-periodic-nurbs.test.ts` 覆盖仅 U/仅 V/双周期、degree 5/7（`<=25` 内核上限内）、首尾重数 >1 周期例（含 `mults=[2,1,1,2]`、`[2,2,1,1,2]`）、有理 weights（`weights` 提供与非全 1 有理面）、越界 `E_SURFACE_SEGMENT_RANGE`（`details.domainMin/domainMax` 等于原周期域端点）且建面前失败 `raw.shapeCount` 净变化 0、非法周期结构 `E_SURFACE_SEGMENT_BAD_KNOTS` / 非正或超 degree 重数 `BAD_KNOTS` / 错误极点数 `BAD_KNOTS`（`details.expectedPoles/actualPoles`）/ 非法 degree `BAD_DEGREE` / 非法权重 `BAD_WEIGHTS` / 非矩形或非有限极点 `BAD_POLES`、非周期原测试逐数值一致；句柄守恒断言分三层写准：纯函数 `unperiodizeSurfaceOptions` 调用前后 `raw.shapeCount` 净变化 0（不碰内核）；`segmentBSplineSurface` 成功产物 `Shape` 在释放前持有 1 个新面句柄（`raw.shapeCount` 净增 1），释放返回 `Shape` 后回到基线；参数/越界失败路径在建面前抛出，`shapeCount` 净变化 0。母面 oracle 句柄与临时 raw 句柄在测试 `finally` 全部 `raw.release` 回收，测试结束断言 `raw.shapeCount` 等于测试前基线。`unperiodize` 纯函数单测（1D 与 `BSplCLib` 公式逐项核对 + 2D 母面 `pointOnSurface` 对拍）与 `GOTCHA:` 说明周期展开后是非周期但**非 clamped**（端点重数可为 1，自然域按展开后 flat knots 的 `U[degree]`/`U[nPoles]` 取，且恒等于 `[knots[0], knots[nK-1]]`，不能按 degree 硬复制首尾极点/节点，也不能用 distinct `knots[degree]` 当下标域）。

## 9. WP4：`compareStepFiles`/`compareStepBuffers` 的 `bboxPrecision` 与 `topologyShapeMatch`

### 9.1 `bboxPrecision`（默认 `'precise'`，默认结果零变化）

- `packages/core/src/step/step-compare.ts` 的 `CompareOptions` 增 `bboxPrecision?: 'precise' | 'loose'`（JSDoc：`'precise'` 默认，BRepBndLib 精确极值即 `getBoundingBox(shape,{precise:true,useTriangulation:false})`；`'loose'` 为 `getBoundingBox(shape,{precise:false})` 即 `BRepBndLib::Add` 快速保守框，未网格化 B-spline 大模型更快但偏大）。
- 新增内部 `compareBBox(kernel, shape, bboxPrecision): BrepBoundingBox`：`kernel.getBoundingBox(shape, { precise: bboxPrecision==='precise', useTriangulation: false })`（既有 `OcctKernel.getBoundingBox(shape, options?|boolean)` 已支持；native 同一实例走既有 transport，无需新 facade 方法）。`ts/src/index.ts:2125-2132` 已核实默认值为 `{precise=true, useTriangulation=false}`，故 `getBoundingBox(shape)` 等价于 `{precise:true,useTriangulation:false}`，`'loose'` 显式传 `{precise:false,useTriangulation:false}`（走 `getBoundingBoxLoose`），默认 `precise` 路径传 `{precise:true,useTriangulation:false}`，与现有调用逐值一致。
- 把 `step-compare.ts` 所有 `kernel.getBoundingBox(...)` 调用点（`:639`、`:930`、`:1356`、`:1661`、`:1672`、`:1682`、`:1704`、`:1709`、`:1835`、`:1850`、`:1943-1944` 等）统一改走 `compareBBox`（或传带 `bboxPrecision` 的上下文），确保主 bbox、solid fingerprint bbox（`:930`）、canonical pose 对齐 bbox 同一精度口径，不混用。
- `bboxBypassedByBoolean`（`:2626-2637`）保留；details 硬编码文案 `'bbox bypass: precise bbox diff ...'` 改为带精度模式名 `` `bbox bypass: ${bboxPrecision} bbox diff ...` ``（默认 `'precise'` 时字符串保持原样，现有快照不破）；`compareOptions` 返回对象（`:2681-2690`）增加可选字段 `bboxPrecision?: 'precise' | 'loose'`（`StepCompareResult['compareOptions']` 类型同步声明可选），**仅当传入值非默认即为 `'loose'` 时写入 `'loose'`；默认与显式 `'precise'` 均不写该字段**，保证默认返回对象与既有快照逐字段一致；非法值抛 `FaijsError('E_COMPARE_BAD_BBOX_PRECISION', ...)`（含 hint）。

### 9.2 `topologyShapeMatch`：诚实的拓扑结构指纹

- `CompareOptions` 增 `topologyShapeMatch?: 'off'|'report'|'gate'`（默认 `'off'`）；`StepCompareResult` 增 `topologyShape?: TopologyShapeMatchResult`（仅 `'report'|'gate'` 时写入）；`compareOptions` 增可选字段 `topologyShapeMatch?: 'report'|'gate'`（仅非默认 `'report'|'gate'` 时写入；`'off'` 不写，默认对象零变化）。`report` 计算写入但不改变 `equivalent`/`failedChecks`；`gate` 时 `topologyShape.match===false` 使 `equivalent=false` 且 `failedChecks` 含 `'topologyShape'`（不受 `bboxBypassedByBoolean` 影响）。
- 类型：`TopologyShapeMatchResult { mode:'report'|'gate'; match:boolean; algorithm:'brep-incidence-wl-v1'; fingerprintA/B: TopologyStructureFingerprint; firstMismatch?: 'counts'|'faceSurfaceHistogram'|'edgeCurveHistogram'|'edgeFaceValenceHistogram'|'faceWireCountHistogram'|'wlColorMultisets'; differences:string[] }`；`TopologyStructureFingerprint { counts:{solids,shells,faces,edges,vertices,wires}; faceSurfaceHistogram:Record<string,number>; edgeCurveHistogram:Record<string,number>; edgeFaceValenceHistogram:Record<string,number>; faceWireCountHistogram:Record<string,number>; wlDigest:string }`。
- 算法：复用 §3.1 的内部函数 `topologyGraphFromHandle(kernel, rootHandle, opts)`（签名首参为 `OcctKernel`，第二参为 `ShapeHandle`；`compareStepBuffers` 内部 `runCompare` 持有的 `kernel` 与 `shapeA/shapeB` 正好是该类型，直接调 `topologyGraphFromHandle(kernel, shapeA, { withCurveParams: false, withSurfaceParams: false, withPcurves: false })` 与对 `shapeB` 同参调用），不另写拓扑遍历；`shapeA/shapeB` 归 `compareStepBuffers` 的 `HandleScope` 所有，`topologyGraphFromHandle` 不释放根句柄、其内部 `checkpoint/releaseSince` 保证自身临时句柄零残留（`kernel.shapeCount` 调用前后不变）。WL 在二部关联图上做：节点 = 全部 face 节点（初始标签 `'F:' + surfaceType + '|w' + wireIndices.length`）与全部 edge 节点（初始标签 `'E:' + curveKind`，加 `F:`/`E:` 前缀杜绝跨类型标签串碰撞）；关联边 `edgeNode—faceNode` 当且仅当 `faceIndex ∈ adjacency[edgeIndex].faceIndices`（按集合邻接建图，缝边多一次 `edgeUses` 已由 `faceIndices` 去重表达，不重复加关联边）；固定 `iterations=6` 轮，每轮每节点把「自身当前颜色标签 + `|` + 排序后的邻居颜色标签列表 join(',')」拼成字符串做跨图确定的稳定 FNV-1a 哈希（16 进制无符号字符串）作为下一轮颜色标签（**直接用规范字符串哈希，禁止用依赖遍历顺序的局部整数编号**，保证两图间哈希可直接比对）；最终记录每轮两侧颜色多重集的规范化 JSON（排序后的 `[color, count][]`），`wlDigest` 为 6 轮多重集 JSON 序列整体的稳定哈希字符串；两侧比较项依次为 `counts`（6 项计数）→ `faceSurfaceHistogram` → `edgeCurveHistogram` → `edgeFaceValenceHistogram`（由 `adjacency[e].faceIndices.length` 分桶计数）→ `faceWireCountHistogram`（由 `faces[f].wireIndices.length` 分桶计数）→ `wlColorMultisets`（逐轮多重集与最终多重集一致且 `wlDigest` 相同）；全部相等时 `match=true` 且不写 `firstMismatch`，任一不等时 `match=false` 并把 `firstMismatch` 设为**上述固定优先序中第一个不等项**、`differences` 列出全部不等项的可读摘要。JSDoc/文档诚实声明：`match===true` 是拓扑同构的强必要条件筛选器，**不是严格图同构数学证明**（非同构图可共享 WL 颜色多重集）；`match===false` 明确证明结构不同。因此默认 off，report 只报告，gate 仅调用方明确需要结构一致门禁时开启。
- 选项值校验：`bboxPrecision` 若显式传入非 `'precise'|'loose'` 抛 `FaijsError('E_COMPARE_BAD_BBOX_PRECISION', ...)`；`topologyShapeMatch` 若显式传入非 `'off'|'report'|'gate'` 抛 `FaijsError('E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH', ...)`（均带 `hint`），且在进入耗时比较/拓扑计算前完成校验。
- 门禁接线（`step-compare.ts:2638-2649`）：只在主结果计算路径（非 `:1997` 提前返回）计算；`topologyShapeMatchOk = opts.topologyShapeMatch !== 'gate' || topologyShapeResult?.match !== false`；`equivalent = bboxEquivalent && volMatch && comMatch && topoMatch && boolMatch && topologyShapeMatchOk`（默认非 gate 时结果与基线相同）；`failedChecks` 在 `if(!boolMatch)` 后追加 `if(!topologyShapeMatchOk) failedChecks.push('topologyShape')`；`summaryParts` 仅 gate 开启时追加 `topologyShape=match|mismatch`（默认 off 不追加，保护现有 summary 测试）。
- 报告与 CLI：`step-compare-report.ts` 的 `formatCompareReport` 当 `result.topologyShape` 存在时输出 `Topology shape match (mode=..., algo=...): MATCH/MISMATCH` 与 `firstMismatch`/直方图差异摘要（off 一行不增）；`compareOptions` Options 行默认不改变字符串（只在新选项非默认时追加 `bboxPrecision=...`/`topologyShapeMatch=...`）；CLI `node-host/cli.ts` compare 参数解析支持 `--bbox-precision <precise|loose>` 与 `--topology-shape-match <off|report|gate>`（非法值报参数解析错误，缺省不写入 options），同步选项传递与帮助文本，补 CLI 单测（仿 `--strict-topology`）。

### 9.3 WP4 测试

- `bboxPrecision` 默认/`precise` 与基线一致（`compareOptions` 无 `bboxPrecision` 字段）；含未网格化高次 B-spline 面的 STEP 对 `'loose'` 成功且 bbox 包含 precise bbox（每分量 `loose.min<=precise.min+1e-9`、`loose.max>=precise.max-1e-9`），`compareOptions.bboxPrecision==='loose'` 如实回显；非法 `bboxPrecision` 抛 `E_COMPARE_BAD_BBOX_PRECISION`，非法 `topologyShapeMatch` 抛 `E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH`（且失败路径 `kernel.shapeCount` 不残留临时句柄）。
- `topologyShapeMatch`：同一几何不同面片拆分（一平面分成两块 vs 一整块）在 `off`/`report` 下 `equivalent` 与基线一致，`report` 下 `match===false` 但 `failedChecks` 不含 `'topologyShape'`，切 `'gate'` 时 `equivalent===false` 且 `failedChecks` 含 `'topologyShape'`（bbox 被 boolean bypass 也不会绕回 true）；同一 STEP 复制件三种模式 `match` 均 true（report/gate）；直方图相同邻接不同的合成多面体验证 WL 指纹可区分（先算期望 WL 中间值固化测试）。

## 10. WP5：`exportStep`/`exportStepInfo`/库面 `allowNonSolid`

### 10.1 语义与守卫

- 新选项 `allowNonSolid?: boolean`，默认 `false`（默认路径一行不变）：
  - 脚本面 `ExportStepOptions`（`api/export-step.ts`）加 `allowNonSolid?: boolean`，JSDoc 同步给 `exportStep` 与 `exportStepInfo` 加 `@param options.allowNonSolid`；两者都是 `hostGate('exportStep',['node'])` 之后走同一 `exportStepInternal`，天然同步支持。
  - 库面 `ExportOptions`（`brep/export/export-model.ts` 类型定义处）加 `allowNonSolid?: boolean`（JSDoc 写明允许导出纯 wire/edge 等非实体拓扑），并在 `export-model.ts` 中**两处** `exportStepFromSolids(kernel, stepEntries, undefined, { unit, ... })` 调用点同步透传 `...(opts?.allowNonSolid === true ? { allowNonSolid: true } : {})`（仅 `true` 时写入键，默认 opts 对象键集合不变）；`brep/export/step.ts` 的 `exportStepFromSolids` `opts` 参数类型（`:295`）加 `allowNonSolid?: boolean`，`StepExportEntry.solid` JSDoc 补充 `allowNonSolid:true` 时可承载 wire/edge（字段类型本来就是 `BrepHandle`，无需改 TS 类型）。
- 空守卫保留：`api/export-step.ts` 的 `entries.length===0` 抛 `E_EXPORT_STEP_EMPTY`、写出后文本为空抛 `E_EXPORT_STEP_EMPTY` 均不动；库面 `exportStepFromSolids` 的 `entries.length===0` 仍抛既有 `E_STEP_EXPORT_NO_GEOMETRY`（不改既有错误码），XCAF `doc` 正常写出非空文本——任何 `allowNonSolid` 都不允许空文本文件。
- 非实体守卫放宽（`api/export-step.ts:182-209`）：`E_EXPORT_STEP_NO_SOLID` 触发条件由 `topologyCount===0 && !hasMeshEntry` 改为 `!options?.allowNonSolid && topologyCount===0 && !hasMeshEntry`。现有 `topologyCount` 与 `solidEntryCounts` 仍只用 `getBrepApi().subShapeCount(entry.solid, 'solid'|'shell'|'face')`（返回纯数值，不产生临时句柄），故纯 wire/edge 默认仍抛 `E_EXPORT_STEP_NO_SOLID` 且 `details` 字段逐字节不变。当 `options?.allowNonSolid === true` 时，另用 `api.subShapeCount(entry.solid, 'wire'|'edge'|'vertex')` 统计并汇总 `wireCount/edgeCount/vertexCount`；若 `topologyCount + wireCount + edgeCount + vertexCount === 0`（真空 BREP compound）仍抛 `E_EXPORT_STEP_NO_SOLID`（此时 `details` 在原有字段上追加 `wireCount/edgeCount/vertexCount`，`hint` 说明输入不含任何可导出拓扑；默认 `allowNonSolid` 未开启路径不追加这些字段）。
- `stepFastPath` 限制（放在公共底层 `exportStepFromSolids`，同时覆盖脚本面 `exportStep` 与库面 `exportModelSync` 直接调用）：`brep/export/step.ts` 直写 `kernel.exportStep(onlyEntry.solid)` 的条件块（`:309-325`）在现有 `if (opts?.stepFastPath === true && ...)` 上增加 `opts?.allowNonSolid !== true` 条件，并在 JSDoc 注明 `stepFastPath` 只在 `allowNonSolid` 为 false/缺省时生效。理由：现有 `if` 只检查 `onlyEntry.solid !== undefined`（字段名叫 `solid` 但可装任意 `BrepHandle`），若调用方把 wire/edge 句柄放进 `entry.solid` 并同时传 `stepFastPath:true`，直写内核 `exportStep` 对裸 wire（`GEOMETRIC_CURVE_SET`）实测会产出 `importStep` 解析报 `Incorrect Syntax` 的文本；强制走 XCAF `doc.addShape` 通道才能稳定写出合法 STEP。默认 `allowNonSolid` 缺省/`false` 时 `stepFastPath` 行为完全不变。

### 10.2 XCAF 写出对 wire/edge 的保真

现有 `exportStepFromSolids` 展平层级写死 `const levels: BrepSubShapeType[] = ['solid', 'shell', 'face', 'edge']`（`brep/export/step.ts:381`，已在 `BrepSubShapeType` 枚举内包含 `'wire'`），纯 wire 会被拆成独立 edge labels。修改：仅 `opts?.allowNonSolid===true` 时 `levels=['solid','shell','face','wire','edge']`（`'wire'` 插在 `'face'` 后、`'edge'` 前）；默认 levels 一字不动。`chosenLevel<0` 整体 label 兜底（`:388-393`）与 `isSame` 覆盖补齐（`:397-405`）自动覆盖新 `'wire'` 层；单个 wire 输入时 `kernel.getSubShapes(wire,'wire')` 包含根自身（已实测 `length===1` 且 `isSame` 为 true），因此该输入产生 1 个 wire label（写入 XCAF 顶层 label）；单测显式断言该前提，不向 occt-wasm 提新方法。`export-model.ts` 中 `makeStepEntryMapper`（`:391-424`）对 `e.solid` 的 `kernel.scale` 与 `transform` 对 wire/edge 同样生效，非 mm 单位缩放链无需改动。
- **STEP 往返的实测边界（必须写进 JSDoc 与 `GOTCHA:` 测试，不能按「保留 wire 拓扑」写断言）**：XCAF `doc.addShape(wire, ...)` 对裸 `TopAbs_WIRE` 经 `STEPControl_Writer` 以 `As Is` 模式写成 **`GEOMETRIC_CURVE_SET`**（方案编写时已用 `occt-wasm` 5.29.0 实测：STEP 文本含 `#... = GEOMETRIC_CURVE_SET('',(...))`，`PRODUCT` 名为 label 名；升级到 5.33.0 后作为回归基线复测）。用 `kernel.importStep(text)`（或 `raw.importStep`）重读时，OCCT STEP reader 把 `GEOMETRIC_CURVE_SET` 读回为 **compound 下的独立边集合**，实测 **`getSubShapes(reimported,'wire').length === 0`、`getSubShapes(reimported,'edge').length` 等于原 wire 的边数（如 box 外环 wire 为 4）**。因此验收断言只能写：① 导出 STEP 非空且含 `PRODUCT` 与曲线几何实体；② 重导入非空、`getSubShapes(imp,'edge')` 边数守恒（纯 wire、多 wire+孤立 edge 混合 compound 均按导出前边去重口径核对总边数，且游离低层补齐 `isSame` 覆盖逻辑不会把已选 wire 的边重复加成独立 label）、各边曲线长度总和与导出前在容差 `<1e-6 * max(1, scale)` 内一致（`inch` 单位按 mm 导出长度 × 25.4 换算核对）；③ **禁止断言重导入后 `wire` 子形状数 ≥ 原 wire 数，禁止对重导入 compound 根句柄调 `curveIsClosed`**（`curveIsClosed` 非 wire 即按 `BRepAdaptor_Curve(TopoDS::Edge(shape))` 处理，对 compound 调会抛错；wire 闭合检查只对导出前原始 wire 句柄做 `raw.curveIsClosed(w)`）。`GOTCHA:` 测试同时钉住错误预期值（`reimported` 的 `wire` 数 > 0）与实际值（`0`，但 `edge` 数正确）并注释说明这是 STEP `GEOMETRIC_CURVE_SET` 往返的 OCCT 固有行为。
- 其余测试与类型：`allowNonSolid` 默认 `false` 对纯 wire 仍抛 `E_EXPORT_STEP_NO_SOLID`；`exportStepInfo` 与 `exportStep` 在 `allowNonSolid:true` 下 `text` 逐字节相同，且 `exportStepInfo` 的 `bytes` 等于 `text` 的 UTF-8 字节长度（既有 `ExportStepInfo` 字段为 `{ text, bytes }`，`api/export-step.ts:286`）；`ExportOptions`/`ExportStepOptions` 类型在 `packages/core/test-d/` 加正向与 `@ts-expect-error` 负向（如 `@ts-expect-error` 传 `allowNonSolid: 'yes'`）。

## 11. WP6：occt-wasm 最小 5 方法完整规格、faijs-native 同步与双运行时对拍

### 11.1 occt-wasm 5 个 `MethodSpec` 规格（全部 0 新结构体/0 新 ReturnType）

每个方法都写在 `xtask/src/codegen/config.rs` 的 `MethodSpec`（`MethodKind::CustomBody` 内联 `setup_code`，作为 `OcctKernel` 成员函数体，可调 `get`/`store`/`BatchScope`）；`occt_kernel.h` 只在 `class OcctKernel` 公开区补 5 个成员函数声明（`facade/src/kernel.cpp` 不动）；`xtask/src/codegen/types.rs` 的 `ReturnType` 枚举、`emitter.rs`、`wasi_emitter.rs`、`rust_emitter.rs`、手写 `crate/src/types.rs`/`crate/src/kernel.rs` **全部不改**（返回类型均已在既有枚举中）；`cargo xtask codegen && cargo fmt --all` 重生成 3 个跟踪文件；TS 改两处手写文件——`ts/src/index.ts` 补 5 个公开包装，`ts/src/raw-types.ts` 的 `OcctRawKernel` 接口补 5 个 raw 方法类型签名（`index.ts` 中 `this.#raw` 类型为 `OcctRawKernel`，漏补 `raw-types.ts` 会直接 tsc 报错）；本仓补 `occt-wasm` 自带测试。分类台账 5 条均为 `occt-only`。

#### 11.1.1 `curveOnSurfaceData(edgeId: ShapeId, faceId: ShapeId): CurveData`（category `curve`，槽位 2）

- 返回类型 `ReturnType::CurveData`（`cpp_return_type` 为 `CurveData`；wasi_emitter 已有 `CurveData` 分支 `g_curve_buf = kernel->name(...); g_nurbs_buf = g_curve_buf.bspline; return 0;`；Rust crate 已有 `read_curve_result`/`get_fn!` 字段生成，无需改 crate）。`occt_kernel.h` 声明：`CurveData curveOnSurfaceData(uint32_t edgeId, uint32_t faceId);`（**不带尾 `const`**：`emit_custom_body` 生成的类外定义均无尾 `const`；与既有 `curveData(uint32_t edgeId)` 声明一致）。
- `setup_code`（`emit_custom_body` 原样嵌入 `setup_code` 且不自动生成局部变量或补 return，因此必须自带 `CurveData result;` 与每个分支显式 `return result;`；以下完整 C++ 可直接写入 Rust `setup_code` 字符串，已逐项对照 OCCT 头文件核实）：
  ```cpp
  const TopoDS_Shape& sEdge = get(edgeId);
  const TopoDS_Shape& sFace = get(faceId);
  if (sEdge.IsNull() || sEdge.ShapeType() != TopAbs_EDGE || sFace.IsNull() || sFace.ShapeType() != TopAbs_FACE)
      throw Standard_DomainError("expected (edge, face)");
  // A seam edge stores two pcurves, and its orientation on the face picks one.
  const TopoDS_Edge& e = TopoDS::Edge(sEdge);
  const TopoDS_Face& f = TopoDS::Face(sFace);
  Standard_Real first = 0.0, last = 0.0;
  bool isStored = false;
  Handle(Geom2d_Curve) c2 = BRep_Tool::CurveOnSurface(e, f, first, last, &isStored);
  // On a plane without a stored pcurve, OCCT projects any edge, also one that is not on the face.
  if (!isStored) {
      TopExp_Explorer own(f, TopAbs_EDGE);
      while (own.More() && !own.Current().IsSame(e)) own.Next();
      if (!own.More()) c2.Nullify();
  }
  if (c2.IsNull())
      throw Standard_ConstructionError("edge has no stored native pcurve on face");
  Geom2dAdaptor_Curve ga(c2, first, last);
  const GeomAbs_CurveType type = ga.GetType();
  CurveData result;
  result.kind = curveKindName(type);
  result.first = first;
  result.last = last;
  auto pushFrame2D = [&result](const gp_Ax22d& ax, const gp_Pnt2d& loc) {
      const double s = (ax.XDirection().X()*ax.YDirection().Y()
                      - ax.XDirection().Y()*ax.YDirection().X()) >= 0.0 ? 1.0 : -1.0;
      result.params = {loc.X(), loc.Y(), 0.0, 0.0, 0.0, s,
                       ax.XDirection().X(), ax.XDirection().Y(), 0.0};
  };
  auto fillBspline = [&result](const Handle(Geom2d_BSplineCurve)& b) {
      NurbsCurveData& out = result.bspline;
      out.degree = b->Degree();
      out.rational = b->IsRational();
      out.periodic = b->IsPeriodic();
      out.knots.clear();
      out.multiplicities.clear();
      out.poles.clear();
      out.weights.clear();
      for (int i = 1; i <= b->NbKnots(); ++i) {
          out.knots.push_back(b->Knot(i));
          out.multiplicities.push_back(b->Multiplicity(i));
      }
      for (int i = 1; i <= b->NbPoles(); ++i) {
          out.poles.push_back(b->Pole(i).X());
          out.poles.push_back(b->Pole(i).Y());
          out.poles.push_back(0.0);
          if (out.rational) out.weights.push_back(b->Weight(i));
      }
      result.hasBSpline = true;
  };
  switch (type) {
  case GeomAbs_Line: {
      const gp_Lin2d lin = ga.Line();
      const gp_Pnt2d p = lin.Location();
      const gp_Dir2d d = lin.Direction();
      result.params = {p.X(), p.Y(), 0.0, d.X(), d.Y(), 0.0};
      return result;
  }
  case GeomAbs_Circle: {
      const gp_Circ2d c = ga.Circle();
      pushFrame2D(c.Position(), c.Location());
      result.params.push_back(c.Radius());
      return result;
  }
  case GeomAbs_Ellipse: {
      const gp_Elips2d el = ga.Ellipse();
      pushFrame2D(el.Axis(), el.Location());
      result.params.insert(result.params.end(), {el.MajorRadius(), el.MinorRadius()});
      return result;
  }
  case GeomAbs_Hyperbola: {
      const gp_Hypr2d hy = ga.Hyperbola();
      pushFrame2D(hy.Axis(), hy.Location());
      result.params.insert(result.params.end(), {hy.MajorRadius(), hy.MinorRadius()});
      return result;
  }
  case GeomAbs_Parabola: {
      const gp_Parab2d pa = ga.Parabola();
      pushFrame2D(pa.Axis(), pa.Location());
      result.params.push_back(pa.Focal());
      return result;
  }
  case GeomAbs_BSplineCurve:
      fillBspline(ga.BSpline());
      return result;
  case GeomAbs_BezierCurve:
      fillBspline(Geom2dConvert::CurveToBSplineCurve(Handle(Geom2d_Curve)(ga.Bezier())));
      return result;
  default: {
      try {
          Handle(Geom2d_Curve) trimmed = new Geom2d_TrimmedCurve(c2, first, last);
          Handle(Geom2d_BSplineCurve) conv = Geom2dConvert::CurveToBSplineCurve(trimmed);
          if (!conv.IsNull()) fillBspline(conv);
      } catch (const Standard_Failure&) {
          result.hasBSpline = false;
      }
      return result;
  }
  }
  ```
  编译级要点：① `gp_Circ2d` 用 `Position()`，`gp_Elips2d/gp_Hypr2d/gp_Parab2d` 用 `Axis()`（返回 `const gp_Ax22d&`）；`gp_Parab2d` 顶点用 `Location()`（**没有 `Position()`/`Vertex()`**）；`gp_Parab2d` 的 `Location()` 即 `t=0` 顶点（与 `P(t)=vertex+(t²/(4f))xDir+t*yDir` 的 `t=0` 对齐——`gp_Lin2d::Location()` 同理是 `t=0` 点，`curveDataTo2D` 对 line 按 `first` 平移，而 parabola 公式直接以 `t` 代 `Location()` 处点、无需再加 `first` 平移：已核对 `ElCLib::ParabolaValue` 在 `U=0` 取值即 `Location()`）；② `Geom2dConvert::CurveToBSplineCurve` 只有两参签名（第二参默认 `Convert_TgtThetaOver2`），这里省略第二参；`bezier` 分支转换后 knots 硬编码为 `[0,1]`（`first/last` 非 `[0,1]` 时 `domainAligned` 由 faijs 实算为 false，`nativeToBspline` 在 `[0,1]` 自然域内按 `trimNurbsCurve` 裁剪仍精确）；③ `b->Knot(i)`/`b->Multiplicity(i)` 是非废弃标量 getter，避开 `Knots(out)` 的 `Standard_DEPRECATED` 重载且不需要 `NCollection_Array1`；④ `curveKindName(` 出现在 `setup_code` 中会触发 emitter 自动生成 static helper（与 `curveData` 同源）；⑤ 保持输入 edge/face 的 orientation，不强制 `FORWARD`：seam edge 由该边在 face 上的 orientation 选择两条 pcurve 之一，反向边参数方向为 `last -> first`，普通边 orientation 不改变结果；⑥ 无存储 pcurve 时，仅当边属于该 face 的边界（`TopExp_Explorer own(f, TopAbs_EDGE)` + `IsSame`）才接受 OCCT 对平面的投影结果；带存储 pcurve 的边无需属于 face 边界；其他情况抛错；⑦ 不调用 `store()`，`get` 引用不释放。
- `includes`：`BRep_Tool.hxx`、`Geom2dAdaptor_Curve.hxx`、`Geom2d_Curve.hxx`、`Geom2d_BSplineCurve.hxx`、`Geom2d_BezierCurve.hxx`、`Geom2d_TrimmedCurve.hxx`、`Geom2dConvert.hxx`、`Convert_ParameterisationType.hxx`、`GeomAbs_CurveType.hxx`、`gp_Lin2d.hxx`、`gp_Dir2d.hxx`、`gp_Circ2d.hxx`、`gp_Elips2d.hxx`、`gp_Hypr2d.hxx`、`gp_Parab2d.hxx`、`gp_Ax22d.hxx`、`gp_Pnt2d.hxx`、`TopAbs.hxx`、`TopExp_Explorer.hxx`、`TopoDS.hxx`、`TopoDS_Shape.hxx`、`TopoDS_Edge.hxx`、`TopoDS_Face.hxx`、`Standard_ConstructionError.hxx`、`Standard_DomainError.hxx`、`Standard_Failure.hxx`、`vector`、`string`。
- TS 包装：`curveOnSurfaceData(edge: ShapeHandle, face: ShapeHandle): CurveData { return wrap("curveOnSurfaceData", () => this.#decodeCurveData(this.#raw.curveOnSurfaceData(edge, face))); }`（`#decodeCurveData` 内部释放 raw）；类型签名与 `curveData` 返回同一 `CurveData`；JSDoc 说明 2D 编码约定（z=0 + axis.z 手性 + bspline poles z=0）、seam 由边 orientation 选支、反向边 `last -> first`、平面边界边可投影、带存储 pcurve 的边不必属于 face 边界，不新增 TS 公共类型。
- 测试（occt-wasm，按公开 `OcctKernel` 解码后的 `CurveData` 联合类型字段断言）：plane 上直线边 pcurve `kind==='line'`、`point.z===0 && direction.z===0` 且 UV 方向正确（含平面边界边无存储 pcurve 时由 3D 曲线投影成功）；圆柱侧面母线 line pcurve、端面圆 circle pcurve（`axis.z=±1` 正反两例）、球面缝边/圆 pcurve；seam edge 通过 `wireEdgesOnFace` 得到的正反两个 use 分别调用 `curveOnSurfaceData`，验证 orientation 选中不同 pcurve 支且 seam 两次 use 方向相反；反向边参数方向 `last -> first`；B-spline 面交线 bspline pcurve `bspline.poles` z 全 0、`knots/multiplicities/poles/periodic` 与底层整条 B-spline 原对象逐项相等（整条返回，不截断；`first/last` 单独正确）；bezier pcurve 转 bspline 成功且 `bspline.periodic===false`（trimmed bezier 允许 `knots=[0,1]`）；offset/other 若可转换则 `bspline` 存在且 `knots.length===multiplicities.length`、`sum(multiplicities)===poles.length/3+degree+1`，**不断言其 knots 首尾恒等于 `first/last`**，不可转换时不抛错且 `bspline===undefined`；`interpolateUVCurveOnSurface` 生成、尚未加入 face 的边（带存储 pcurve）可直接查询成功；平面上与 face 无拓扑关系且无存储 pcurve 的游离边、以及无存储 pcurve 的非平面边抛错；非 edge/face 入参抛错；调用前后 `shapeCount` 不变。

#### 11.1.2 `interpolateUVCurveOnSurface(faceId: ShapeId, uvFlat: VectorDouble, paramsFlat: VectorDouble, periodic: Bool, tolerance: Double): ShapeId`（category `construction`，槽位 7）

- 返回 `ReturnType::ShapeId`（`cpp_return_type` 为 `uint32_t`），最后 `return store(edge);`（`store` 非 const）。`occt_kernel.h` 声明：`uint32_t interpolateUVCurveOnSurface(uint32_t faceId, std::vector<double> uvFlat, std::vector<double> paramsFlat, bool periodic, double tolerance);`（**`VectorDouble` 在 `emitter.rs` `param_to_cpp` 中映射为按值 `std::vector<double>`，不是 `const std::vector<double>&`，声明与定义必须逐字一致；不带尾 `const`**）。
- `open_try` 自动前置校验（5.33.0 实现）：本方法不在 `CHECK_THEMSELVES` 名单内，codegen 会在 `setup_code` 之前对 `uvFlat`/`paramsFlat`/`tolerance` 生成 `requireFinite` 校验，NaN/±Infinity 在入口被拒绝；`setup_code` 自身负责结构/范围/面类型/相邻点间距校验，`tolerance` 正数校验写 `!(tolerance > 0.0)`。5.33.0 最终 `setup_code`：
  ```cpp
  const TopoDS_Shape& sFace = get(faceId);
  if (sFace.IsNull() || sFace.ShapeType() != TopAbs_FACE)
      throw Standard_DomainError("expected face");
  TopoDS_Face face = TopoDS::Face(sFace);
  if (uvFlat.size() < 4 || uvFlat.size() % 2 != 0)
      throw Standard_ConstructionError("uvFlat must be n>=2 pairs");
  const size_t n = uvFlat.size() / 2;
  if (n > 1000000 || paramsFlat.size() > 1000001)
      throw Standard_DomainError("too many points (max 1000000)");
  if (periodic ? (n < 3 || paramsFlat.size() != n + 1) : (paramsFlat.size() != n))
      throw Standard_ConstructionError("params length mismatch or periodic n < 3");
  if (!(tolerance > 0.0))
      throw Standard_ConstructionError("tolerance must be positive");
  // Without the location argument, OCCT gives a moved copy of the surface, and a pcurve on a copy is not on the face.
  TopLoc_Location loc;
  Handle(Geom_Surface) surf = BRep_Tool::Surface(face, loc);
  if (surf.IsNull())
      throw Standard_ConstructionError("face has no surface");
  Handle(NCollection_HArray1<gp_Pnt2d>) pts = new NCollection_HArray1<gp_Pnt2d>(1, static_cast<int>(n));
  for (size_t k = 0; k < n; ++k)
      pts->SetValue(static_cast<int>(k) + 1, gp_Pnt2d(uvFlat[2*k], uvFlat[2*k+1]));
  // Geom2dAPI_Interpolate refuses close points without a reason, and never compares the last point with the first.
  for (size_t k = 0; k + (periodic ? 0 : 1) < n; ++k) {
      const size_t next = (k + 1) % n;
      if (pts->Value(static_cast<int>(k) + 1).Distance(pts->Value(static_cast<int>(next) + 1)) < tolerance)
          throw std::runtime_error("interpolateUVCurveOnSurface: points " + std::to_string(k) + " and " +
                                   std::to_string(next) + " are closer than the tolerance");
  }
  Handle(NCollection_HArray1<Standard_Real>) par = new NCollection_HArray1<Standard_Real>(1, static_cast<int>(paramsFlat.size()));
  for (size_t k = 0; k < paramsFlat.size(); ++k)
      par->SetValue(static_cast<int>(k) + 1, paramsFlat[k]);
  Geom2dAPI_Interpolate interp(pts, par, periodic, tolerance);
  interp.Perform();
  if (!interp.IsDone())
      throw Standard_ConstructionError("Geom2dAPI_Interpolate failed");
  Handle(Geom2d_Curve) curve = interp.Curve();
  if (curve.IsNull())
      throw Standard_ConstructionError("interpolate returned null curve");
  BRepBuilderAPI_MakeEdge mk(curve, surf);
  if (!mk.IsDone())
      throw Standard_ConstructionError("MakeEdge failed");
  TopoDS_Edge edge = mk.Edge();
  if (!BRepLib::BuildCurves3d(edge, 1e-7, GeomAbs_C1, 14, 2000))
      throw Standard_ConstructionError("BuildCurves3d failed");
  edge.Move(loc);
  return store(edge);
  ```
  说明：① 5.33.0 用 `TopLoc_Location loc; BRep_Tool::Surface(face, loc)` 取带 location 的面，并在建边后 `edge.Move(loc)`——否则对带放置的面，pcurve 所在曲面是移动副本，pcurve 不属于原 face；② `Geom2dAPI_Interpolate` 构造前显式检查相邻点最小 UV 距离（`< tolerance` 抛 `std::runtime_error` 并指出 `points k and next`；非周期查 `k=0..n-2`，周期查 `k=0..n-1` 且 `next=(k+1)%n` 含末点→首点闭合跨段）；③ `tolerance` 是相邻点最小间距，不是曲线拟合误差；曲线本身精确过每个输入点；默认值由 TS 包装给 `1e-9`；④ `n<=1,000,000`（参数数组 `<=1,000,001`）保证转 `int` 无溢出；⑤ 写 `TopoDS::Face` 前先 `ShapeType()` 检查，面非空；⑥ `BuildCurves3d(edge, 1e-7, GeomAbs_C1, 14, 2000)` 从 pcurve 反算 3D 曲线，OCCT 在单一 pcurve 时自动 `SameParameter(edge, true)` 并把边公差更新为 `max(原公差, max_deviation, 1e-7)`，无需额外 `SameParameter`/`BRep_Builder`；返回 false 必须抛错；⑦ 不写内层 try/catch（相邻点校验的 `std::runtime_error` 直接由外层异常包装为错误；`Standard_*` 由 emitter 统一包装）。
- `includes`（5.33.0 最终）：`BRep_Tool.hxx`、`BRepBuilderAPI_MakeEdge.hxx`、`BRepLib.hxx`、`Geom_Surface.hxx`、`Geom2d_Curve.hxx`、`Geom2d_BSplineCurve.hxx`、`Geom2dAPI_Interpolate.hxx`、`NCollection_HArray1.hxx`、`gp_Pnt2d.hxx`、`TopAbs.hxx`、`TopLoc_Location.hxx`、`TopoDS.hxx`、`TopoDS_Shape.hxx`、`TopoDS_Edge.hxx`、`TopoDS_Face.hxx`、`GeomAbs_Shape.hxx`、`Standard_ConstructionError.hxx`、`Standard_DomainError.hxx`、`Standard_Failure.hxx`、`stdexcept`、`string`、`vector`。
- TS 包装（5.33.0 最终）：
  `interpolateUVCurveOnSurface(face: ShapeHandle, points2d: Array<{u:number;v:number}>, options: { params?: number[]; periodic?: boolean; tolerance?: number } = {}): ShapeHandle`；主体包在 `return wrap("interpolateUVCurveOnSurface", () => { ... })` 内：
  - 校验 `points2d` 是数组、`periodic` 若给须布尔（默认 `false`）、`params` 若给须数组、`tolerance = options.tolerance ?? 1e-9`（须 `Number.isFinite(tolerance) && tolerance > 0`，否则抛可读错误）；
  - `n = points2d.length`，**在生成默认 `params` 之前**校验非周期 `n >= 2`、周期 `n >= 3`；逐点校验对象非空且 `Number.isFinite(p.u) && Number.isFinite(p.v)`，展平 `const uvFlat = points2d.flatMap(p => [p.u, p.v])`；
  - `expected = periodic ? n + 1 : n`，`params` 缺省生成 `Array.from({length: expected}, (_, i) => i / (expected - 1))`（即非周期 `i/(n-1)`、周期 `i/n`，范围 `0..1`）；显式传入时长度须等于 `expected`、每项有限且相邻严格递增（`value > params[i-1]`）；
  - 随后 `return this.#withF64(uvFlat, (uvVec) => this.#withF64(params, (parVec) => handle(this.#raw.interpolateUVCurveOnSurface(face, uvVec, parVec, periodic, tolerance))))`（两个 `EmbindVectorF64` 各自由 `#withF64` 的 `finally` `.delete()` 释放；C++ 抛错时无新 arena 边句柄残留；成功时返回的 1 个 `ShapeHandle` 归调用方释放）。
- 测试：平面上 `{u,v}` 点列/显式参数插值建边，边 `curvePointAtParam` 在 `params` 处的 3D 点与 `pointOnSurface(face, u, v)` 一致；圆柱 UV 圆周期插值 `periodic:true` 闭合（`curveIsClosed(edge)===true`）且采样边贴面距离 `<1e-6`；非周期点列建边；带 `TopLoc_Location` 的面（平移/变换后的 face）上建边，验证 `curveOnSurfaceData` 仍能从该 face 读到 pcurve 且贴面；默认 `tolerance` 为 `1e-9`，显式更小/更大 tolerance 对相邻点间距边界生效，过近相邻点（含周期末点→首点靠近）由 C++ 抛错且错误消息含两点下标；TS 层非周期 `n=1`、周期点数 `<3`、参数长度不匹配/非有限/非严格递增、非正或 NaN `tolerance`、点含 NaN/Infinity 直接抛错且 `shapeCount` 不变；raw 层直接测 C++ `uvFlat`/`paramsFlat` NaN 与点数上限；非 face 句柄抛错；raw 层调成功 `shapeCount` 增加恰 1（产物边），`release` 后恢复基线；临时 `EmbindVectorF64` 无泄漏。

#### 11.1.3 `wireEdgesOnFace(wireId: ShapeId, faceId: ShapeId): VectorShapeIds`（category `topology`，槽位 2）

- `occt_kernel.h` 声明：`std::vector<uint32_t> wireEdgesOnFace(uint32_t wireId, uint32_t faceId);`（`ReturnType::VectorShapeIds` 的 `cpp_return_type` 为 `std::vector<uint32_t>`；不带尾 `const`）。
- `setup_code`（5.33.0 最终完整语句序列）：
  ```
  const TopoDS_Shape& sWire = get(wireId);
  const TopoDS_Shape& sFace = get(faceId);
  if (sWire.IsNull() || sWire.ShapeType() != TopAbs_WIRE)
      throw Standard_DomainError("wireId is not a wire");
  if (sFace.IsNull() || sFace.ShapeType() != TopAbs_FACE)
      throw Standard_DomainError("faceId is not a face");
  TopoDS_Wire w = TopoDS::Wire(sWire);
  TopoDS_Face f = TopoDS::Face(sFace);
  size_t boundaryUses = 0;
  for (TopoDS_Iterator it(w); it.More(); it.Next()) {
      const TopAbs_Orientation side = it.Value().Orientation();
      if (side == TopAbs_FORWARD || side == TopAbs_REVERSED) ++boundaryUses;
  }
  BatchScope result(*this, boundaryUses);
  size_t walked = 0;
  for (BRepTools_WireExplorer ex(w, f); ex.More(); ex.Next(), ++walked) result.add(ex.Current());
  // The explorer stops without an error where it finds no next edge.
  if (walked != boundaryUses)
      throw Standard_DomainError("the edges of the wire do not form one chain on the face");
  return result.take();
  ```
  说明：① 先 `ShapeType()` 检查再 `TopoDS::Wire/Face`；② 先统计 wire 直接子边中方向为 `FORWARD`/`REVERSED` 的数量 `boundaryUses`，作为 `BatchScope result(*this, boundaryUses)` 预留容量（边数超过预留值会正常动态扩容，不是硬上限）；`add(const TopoDS_Shape&)` 内部自行调用 `kernel_.store(shape)` 并登记回滚 id，因此必须写 `result.add(ex.Current())` 而**不能写 `result.add(store(...))`**；`take()` 返回 `std::vector<uint32_t>` 后析构不再回滚；③ **不完整链必须抛错，不返回部分边**：`BRepTools_WireExplorer` 在找不到下一条边时会静默停止，5.33.0 用 `walked != boundaryUses` 检测并抛 `Standard_DomainError("the edges of the wire do not form one chain on the face")`；`BatchScope` 析构逐个 `arena_.erase(id)` 回滚已 store 的句柄，异常路径 `shapeCount` 也不残留；④ `wireEdgesOnFace` 只调 `BatchScope`，**不手工调 `store()`**（`BatchScope` 已调），方法本身非 const 无冲突。
- **`Current()` 方向的精确源码语义（必须按此写 JSDoc 与测试，不能想当然乘 `face` 方向）**：`BRepTools_WireExplorer.cxx` 中 `myReverse = (myFace.Orientation() == TopAbs_REVERSED)` 只被赋值、**全文从未被读取**；`Current()`（`:710-713`）直接 `return myEdge;`；内部 `TopoDS_Iterator it(W)` 默认 `cumOri=true`，把 **`w.Orientation()`** 合成进子边方向（`TopoDS_Iterator.cxx` 只合成方向，**不改变遍历顺序**），而 **`f.Orientation()` 不乘进 `Current()` 的方向**（`f` 只在 `Init`/`Next` 遇到分支/退化点时用 pcurve 角度与 UV 容差挑下一条候选边；`TopAbs_INTERNAL`/`TopAbs_EXTERNAL` 边在 `:237-240`、`:357-361` 被跳过）。因此：
  - 严禁在 C++ 中先把 `w` 改为 `TopAbs_FORWARD` 再手工给返回边覆写 `Orientation`（会毁掉缝边在 wire 中一正一反的方向对）；
  - `ex.Current()` 的方向 = 相对入参 `w` 边界遍历方向（即 `TopoDS_Iterator` 已合成 `w.Orientation()` 后的边方向），JSDoc 原文写明 `Orientation reflects the input wire's orientation; face orientation affects branch traversal only, not Current().Orientation()（直接用 getSubShapes(face,'wire') 取得的 wire 句柄时，其方向已被 getSubShapes 合成过 face 方向，此时 edgeUses 方向即为面边界使用方向）`；
  - 已实测验证前提：对 box 某面 `f` 与 `rf = reverseShape(f)`，`getSubShapes(f,'wire')[0]` 与 `getSubShapes(rf,'wire')[0]` 的 `shapeOrientation` 确实相反（面方向已合成到 wire 上），`getSubShapes(wire,'wire')` 含自身 1 项；`getSubShapes(w,'edge')` 是**按类型去重的唯一边列表**（下标不与 wire 使用序一一对应，§2.5 用 `isSame` 映射回全局 `edgeIndex` 的做法正确）。
- `includes`（5.33.0 最终）：`BRepTools_WireExplorer.hxx`、`TopAbs.hxx`、`TopAbs_Orientation.hxx`、`TopoDS.hxx`、`TopoDS_Iterator.hxx`、`TopoDS_Shape.hxx`、`TopoDS_Wire.hxx`、`TopoDS_Face.hxx`、`TopoDS_Edge.hxx`、`Standard_DomainError.hxx`（`BatchScope` 与 `std::vector` 已由 `occt_kernel.h` 提供，无需额外 include）。
- TS 包装：`wireEdgesOnFace(wire: ShapeHandle, face: ShapeHandle): ShapeHandle[] { return wrap("wireEdgesOnFace", () => this.#vecToHandles(this.#raw.wireEdgesOnFace(wire, face))); }`（`#vecToHandles` 已有，内部 drain 并 delete `EmbindVectorU32`）。JSDoc 按上面 `Current()` 方向语义写明「返回边句柄方向已含入参 `wire` 的方向；要取面边界方向请传 `getSubShapes(face,'wire')` 返回的 wire 句柄；返回数组每个元素是新 arena 句柄，由调用方负责 `release`」。occt-wasm 自带测试与 faijs 测试注意：raw `OcctKernel` 只暴露数字 id，测 `isSame`/`shapeOrientation` 用 `OcctKernel` 公开方法（或 `getRawModule()` 配合公开类实例），测完逐个释放返回句柄。
- 测试（occt-wasm）：① box 面 4 边 wire：`wireEdgesOnFace(w, f)` 返回长度 4，`getSubShapes(w,'edge')` 唯一边数 4，每个返回边都与某唯一边 `isSame` 且两两不重复（无重复边索引），`useCount` 个返回句柄逐个 `release` 后 `shapeCount` 回到调用前基线；② 圆柱侧面 wire：缝边在返回序列中出现 2 次（长度 = 该 wire `getSubShapes('edge')` 唯一边数 + 1），两次缝边 `shapeOrientation` 一 `'forward'` 一 `'reversed'`；③ 方向口径测试（钉死源码事实：`Current()` 方向只随入参 wire 方向合成）：对同一个 `w` 句柄分别配 `f` 与 `rf = reverseShape(f)`（简单流形 4 边环无分支），`wireEdgesOnFace(w, f)` 与 `wireEdgesOnFace(w, rf)` 的 `shapeOrientation` 序列**逐项完全相同**（`GOTCHA:` 注释记录源码 `myReverse` 死字段事实）；而对 `w` 与 `rw = reverseShape(w)` 分别调 `wireEdgesOnFace`，同一位置（`TopoDS_Iterator` 顺序不变）的 `shapeOrientation` 逐项 `'forward' ↔ 'reversed'` 翻转；对经 `getSubShapes(f,'wire')` 与 `getSubShapes(rf,'wire')` 各自取得的 wire 句柄再调 `wireEdgesOnFace`，方向序列随 wire 自身方向而翻转（即面方向经 `getSubShapes` 已间接进入结果）；④ 错误类型（vertex 当 wire、edge 当 face）抛错且 `shapeCount` 不变；⑤ 不完整链测试：取一个不属于目标 face 的 wire（或删去一条边的开放 wire/edge 组合），`wireEdgesOnFace` 必须抛 `the edges of the wire do not form one chain on the face`（不返回部分链），且异常后 `shapeCount` 回到调用前基线（`BatchScope` 已回滚中间句柄）。

#### 11.1.4 `shapeTolerance(id: ShapeId): Double`（category `query`，槽位 1）

- `occt_kernel.h` 声明：`double shapeTolerance(uint32_t id);`（`ReturnType::Double` 映射为 `double`，不带尾 `const`）。
- `setup_code`（5.33.0 最终）：`const TopoDS_Shape& s = get(id); switch (s.ShapeType()) { case TopAbs_VERTEX: return BRep_Tool::Tolerance(TopoDS::Vertex(s)); case TopAbs_EDGE: return BRep_Tool::Tolerance(TopoDS::Edge(s)); case TopAbs_FACE: return BRep_Tool::Tolerance(TopoDS::Face(s)); default: throw Standard_DomainError("expected vertex, edge or face"); } return 0.0;`（先 `s.ShapeType()` switch 再 `TopoDS::Vertex/Edge/Face` 下转换，不对 wire/shell/solid/compound 调用；`BRep_Tool::Tolerance` 只有这三种 `TopoDS_` 子类型重载；末尾 `return 0.0;` 仅为编译器可达性兜底，`default` 分支抛出后永不正常返回；错误消息就是 `expected vertex, edge or face`，由 `wrap("shapeTolerance")` 附加上下文）。
- `includes`：`BRep_Tool.hxx`、`TopAbs.hxx`、`TopoDS.hxx`、`TopoDS_Shape.hxx`、`TopoDS_Vertex.hxx`、`TopoDS_Edge.hxx`、`TopoDS_Face.hxx`、`Standard_DomainError.hxx`。不调 `store()`。
- TS 包装与 JSDoc：`shapeTolerance(shape: ShapeHandle): number { return wrap("shapeTolerance", () => this.#raw.shapeTolerance(shape)); }`；JSDoc 明确返回 **`BRep_Tool::Tolerance` 单个 vertex/edge/face 自身的公差**（mm），**不是** `BRep_Tool::MaxTolerance` 子树最大公差（`MaxTolerance` 需遍历子形状，本方法只读当前形状 `TShape` 上存的公差字段），返回值**不小于 `1e-7`**，且仅接受 vertex/edge/face 句柄（wire/shell/solid/compound 抛 `Standard_DomainError` 包装后的错误）。
- 测试：box 的 vertex/edge/face tolerance 均满足 `>= 1e-7`（常规为 `Precision::Confusion()`=1e-7，不硬编码死值只断言 `>=1e-7 && <=1e-3` 有限数）；与 C++ 直接读出的公差一致；wire/shell/solid/compound 调用抛错且错误消息含 `expected vertex, edge or face`，`shapeCount` 不变。

#### 11.1.5 `isDegenerate(id: ShapeId): Bool`（category `query`，槽位 1）

- `occt_kernel.h` 声明：`bool isDegenerate(uint32_t id);`（`ReturnType::Bool` 的 `cpp_return_type` 为 `bool`，不是 `int`）。
- `setup_code`（5.33.0 最终）：`const TopoDS_Shape& s = get(id); if (s.IsNull() || s.ShapeType() != TopAbs_EDGE) throw Standard_DomainError("expected edge"); return BRep_Tool::Degenerated(TopoDS::Edge(s));`（`ReturnType::Bool` 的 `cpp_return_type` 即 C++ `bool`（已核对 `emitter.rs:283` 映射），直接 `return BRep_Tool::Degenerated(...)` 布尔表达式即可，不要写成三元 `? 1 : 0` 多余转换；先 `ShapeType()` 检查再 `TopoDS::Edge`，仅接受 edge，其他类型抛 `expected edge`）。wasi_emitter `Bool` 分支由底层 `bool` 自动转 C-ABI 返回（Rust crate/TS `#raw` 侧解为 `boolean`），无需改 emitter。
- `includes`：`BRep_Tool.hxx`、`TopAbs.hxx`、`TopoDS.hxx`、`TopoDS_Shape.hxx`、`TopoDS_Edge.hxx`、`Standard_DomainError.hxx`。不调 `store()`。
- TS 包装：`isDegenerate(edge: ShapeHandle): boolean { return wrap("isDegenerate", () => this.#raw.isDegenerate(edge)); }`；JSDoc 写明参数名 `edge`、仅接受 edge、读取 `BRep_Tool::Degenerated` 存储标志而不测量几何。
- 测试：球面极点退化边（`BRepBuilderAPI_MakeFace`/球面带极点边构造）返回 true；普通圆边返回 false；vertex/face/wire 调用抛错且错误消息含 `expected edge`；`shapeCount` 不变。

### 11.2 occt-wasm 变更清单与发布

- 上游交付现状：5 个方法已由整合 PR #726 合入 `occt-wasm` 并随 `5.33.0` 发布；实际改动为 `xtask/src/codegen/config.rs`（5 个 `MethodSpec`，全部内联 `CustomBody`）、`facade/include/occt_kernel.h`（5 个公开成员函数声明，无新结构体/无新字段）、`ts/src/index.ts`（抽 `#decodeCurveData` 并补 5 个公开包装，含 worker proxy）、`ts/src/raw-types.ts`（`OcctRawKernel` 补 5 行签名：`curveOnSurfaceData(edgeId: number, faceId: number): RawCurveData;`、`interpolateUVCurveOnSurface(faceId: number, uvFlat: EmbindVectorF64, paramsFlat: EmbindVectorF64, periodic: boolean, tolerance: number): number;`、`wireEdgesOnFace(wireId: number, faceId: number): EmbindVectorU32;`、`shapeTolerance(id: number): number;`、`isDegenerate(id: number): boolean;`）、测试、README 与 `wasm.br` 重嵌；`ts/src/types.ts` 不改（公开返回复用既有 `CurveData`）；最终方法名 `isDegenerate`（不再是旧设计的 `degeneratedShape`）；`facade/generated/kernel.cpp`、`bindings.cpp`、`crate/src/kernel_generated.rs` 由 codegen 更新，`crate/src/types.rs`、`crate/src/kernel.rs`、`facade/src/kernel.cpp`、`xtask` emitter/types 未改。
- 发布节奏（已完成）：上游按 release-please 发布 `occt-wasm@5.33.0`（crate `8.12.0`）；faijs 升级走 `.agents/skills/faijs-occt-wasm-upgrade/SKILL.md`，根/各 workspace `package.json`、lockfile、CDN 元数据、分类台账与生成物同步到 `^5.33.0`，faijs 家族版本号不动（不跑 `set-version`），跑 `node scripts/check-lockstep.mjs` 验证。

### 11.3 faijs-native 同步（无结构体变更）

1. 更新 vendored `third_party/occt-wasm-facade`（`include/`、`src/`、`generated/`、`ts/` 或所需文件）与 `SOURCE-VERSION.txt` 到 `5.33.0` 对应提交（注意 `5.33.0` 还同时带入了不属于本方案 5 方法的 `closestPoints`，vendored facade 与生成链必须一并同步，不允许把它留成未实现桩）。
2. 重新运行既有 codegen 链（`parse-facade.mjs`→`gen-cabi.mjs`/`gen-koffi-bindings.mjs`/`gen-transport.mjs`/`gen-raw-shim.mjs` 等）：5 个方法全部是 `ShapeId/Double/Bool/VectorShapeIds/VectorDouble/CurveData`，既有参数类型与 `ReturnType::CurveData` 已在 `gen-cabi.mjs`/`gen-transport.mjs`/`raw-shim` 中支持（`parse-facade.mjs` 对 `curveOnSurfaceData` 返回类型 `CurveData` 已有结构体分支；`STRUCT_FIELDS`/`STRUCT_SPECS` **不需要新增任何字段**，因为 `CurveData` 结构体未变）。验收：生成的 transport/raw-shim 文本含 5 个方法名（以及 `closestPoints`）；`facade-gaps.cpp` 是生成物，重生成后核对 5 个方法均不在未实现桩清单（禁止手改生成物；若出现则修正上游生成规则/声明后重生成）。`full-kernel.ts` 注入真 `OcctKernel` 实例，5 个 TS 包装直接可用，无需 native 专用实现。
3. `build-native-all.mjs` 重编原生库 → 重建 `occt-native-host`/`faijs-runtime.js`/runner bundle → 跑既有打包守卫（`verify:host-bundle`、`check:no-duplicate-native`、`check:faijs-runtime-ready` 等）。
4. 双运行时对拍测试（`faijs` 侧注入式测试或 `faijs-native` 对拍套件）：先对 5 个薄方法原始返回做 Node(wasm) vs native 对拍（`curveOnSurfaceData` 的 `kind/first/last/params/bspline` 数值容差 `<=1e-12`、`wireEdgesOnFace` 长度与逐项 `orientation` 一致、`shapeTolerance`/`isDegenerate` 严格相等、`interpolateUVCurveOnSurface` 产物顶点取样一致），再对 `topologyGraph`/`pcurves(source:'native')`/`subShapeExtents`/`sectionProfile`/`segmentBSplineSurface`（周期）/`edgeOn`/`wireOn`/`faceOn` 公开结果对拍（整数下标/字段严格相等，浮点按容差且记录）。

## 12. faijs 本仓装配、生成物、类型门禁与测试计划

### 12.1 公开导出与 `cad` 命名空间装配清单

新增普通函数（全部非 `defineOp`，返回数据对象/数组，不会被 `defineOp` 的 `brep` 包装误收养）：

| 名称 | 文件 | 库面 `src/index.ts` 导出 | `api/api-namespace.ts` 字面量显式列出 | `QUERY_TRACE_NAMES` | `kernel` 门 |
|---|---|---|---|---|---|
| `topologyGraph` | `api/topology-graph/index.ts` | 是（含全部相关类型） | 是 | 是 | `assertKernelFor('topologyGraph','occt')` |
| `subShapeExtents` | `api/subshape-extents.ts` | 是 | 是 | 是 | `assertKernelFor('subShapeExtents','occt')` |
| `subShapeVertices` | `api/subshape-extents.ts` | 是 | 是 | 是 | `assertKernelFor('subShapeVertices','occt')` |
| `sectionProfile` | `api/section-profile.ts` | 是 | 是 | 是 | `assertKernelFor('sectionProfile','occt')` |
| `nativeToBspline` | `api/measure-query/native-to-bspline.ts` | 是 | 是 | 否（纯数学变换不读内核） | 无内核依赖（纯函数） |

既有函数原地扩展：`pcurves(shape,{source})`（`measure-query/index.ts`，已挂载无需重复加）；`edgeOn`/`wireOn`/`faceOn`（原生 pcurve、UV 点列、compound、adaptive、unmeasuredCount；`UvPoint` 经 `api/index.ts` 与根 `index.ts` 透出，不在 `api-namespace.ts` 增键；三处 `defineOp` 统一 6 键元数据）；`faceOnSurface`（`adaptivePcurve` + 白名单/argKeys/JSDoc）；`segmentBSplineSurface`（周期支持）；`compareStepFiles`/`compareStepBuffers`（`bboxPrecision`/`topologyShapeMatch` + 报告 + CLI flag；`node-host/step-compare-files.ts` 透传 `CompareOptions` 无需改签名，核对 `node-host`/`faijs` CLI 导出声明同步）；`exportStep`/`exportStepInfo`/`exportModelSync`（`allowNonSolid`，库面 `export-model.ts` 透传，`brep/export/step.ts` levels）；`SectionOtherSegment` 增量字段（`sections/contract.ts` + `sections/segments.ts` `loopSegments` 同步）；`bandProfiles` 面积口径修正（`band-profiles.ts` `ringGreenArea`/`buildIslands`）。

**不新增** `stepEntityIds` 公开函数/`withStepIds` 选项（延后）；不新增 `cad.<occt-wasm方法名>` 脚本 op。5 个 `occt-wasm` 新薄方法属引擎 `OcctKernel` 层，按 `occt-only` 全部进入 `occt` 引擎命名空间（`engine-namespaces.generated.ts`），不在 `cad` 命名空间新增同名键。

### 12.2 必须重跑与核对的生成器 / 静态门禁

1. `packages/core/scripts/gen-symbol-table.ts`（生成 tracked `packages/core/src/lang/symbol-table.generated.ts`）确认包含 `topologyGraph`、`subShapeExtents`、`subShapeVertices`、`sectionProfile`、`nativeToBspline`（普通函数在 `api-namespace.ts` 字面量中以 ShorthandPropertyAssignment 出现才能被识别）；`npm run build` 后 `scripts/check-dist-sync.mjs` 校验 dist 与 src 符号表一致。
2. 依次运行 `npm run gen:surface`（即 `npx tsx packages/core/scripts/gen-l3-surface.ts`）与 `npx tsx packages/core/scripts/gen-api-dts.ts`（已核实 `gen-l3-surface.ts` 不调用 `gen-api-dts.ts`，两条都必须执行），核对生成物 diff 含新签名。
3. 分类台账与引擎面生成物：先在 `docs/analysis/2026-12-18-occt-smlib-api-classification.json` 的 `occt` 数组为 **5** 个新方法各加 `{"name":"...","category":"occt-only"}` 条目（共新增 5 条 `occt-only`），再依次跑 `npm run gen:engine-namespaces`（重生成 `packages/core/src/api/engine-namespaces.generated.ts`，5 方法进入 `occt` 引擎命名空间）、`npm run scan:occt-ops`（重生成 `surface/occt-op-coverage.json`，5 方法未作 op 暴露 `coverage:[]`）、`node scripts/api-surface-snapshot.mjs --write`（`UvPoint` 导出与 `EdgeOnOptions`/`EdgeOnPrecision`/`FaceOnSurfaceOptions` 扩展改变公开类型面快照，提交更新后的 `scripts/api-surface-snapshot.json`，验收 `--check` 通过）、`npm run gen-ops-api-inventory`。
4. `packages/core/test-d/`：新建 `test-d/kernel-queries-and-p2.test-d.ts` 并扩展 `test-d/public-contracts.test-d.ts`；新增文件后必须运行 `node scripts/gen-type-tests.mjs --write` 重生成 `tsconfig.type-tests.json` 与 `exports-subpaths.test-d.ts`，并保证 `node scripts/gen-type-tests.mjs --check` 通过（AGENTS 规定 `tsconfig.type-tests.json` 由该脚本生成，不手改）。`expectTypeOf` 正向断言新接口字段、`topologyGraph`/`sectionProfile`/`nativeToBspline` 返回类型、`EdgePcurve` 新可选字段、`edgeOn` 第二参接受 `ReadonlyArray<UvPoint>`（`UvPoint` 显式 import）、`EdgeOnOptions` 新字段、`EdgeOnPrecision.unmeasuredCount`、`FaceOnSurfaceOptions.adaptivePcurve`、`CompareOptions` 新枚举；`@ts-expect-error` 负向断言非法 `bboxPrecision`/`topologyShapeMatch` 字符串、`subShapeExtents` 缺 `dir`、`edgeOn(host,'not-uv')`、`edgeOn(host,e,{periodic:'yes'})`、`edgeOn(host,e,{adaptive:'yes'})`、`faceOnSurface(host,face,{adaptivePcurve:1})` 等，且所有负向指令真实触发错误。
5. API 覆盖率门禁：`packages/core/test/api/api-coverage-*.test.ts` 检查公开函数/op 每个可选参数在测试调用点被覆盖——为每个新函数或扩展 op 的每个可选字段写真实调用测试（`withCurveParams`/`withSurfaceParams`/`withPcurves`/`extents.dir`/`extents.tolerance`/`kinds`/`ordinals`/`want`/`strictClosed`/`withSourceSolid`/`pcurves` 的 `source:'reconstructed'` 与 `'native'`/`edgeOn` 的 `periodic`、`adaptive`、非默认 `maxSamples`、`strictTolerance`、`faceOnSurface.adaptivePcurve`、`allowNonSolid`、`bboxPrecision`、`topologyShapeMatch`）。
6. 文档与静态守卫：更新 `docs/api-contract.md` §20.7 与 `.zh.md`/`.i18n.yaml`（改完 `npx tsx scripts/verify-translation-pairing.ts --write`），`npm run doc-sync`（inventory、脚本面 JSDoc、md links/wrap、双语、类型等价、Mermaid、导出 JSDoc、ts 编译、引用）；`npm run typecheck`、`npm run lint`（`check-lib-layering`+`lint-all`）、`node scripts/check-ghost-deps.mjs`、`node scripts/check-workspaces-order.mjs`、`npx madge --circular packages/*/src`。本方案文档在 `docs/plans/` 下豁免双语/硬换行，正文不硬换行、不链接其它 plan 文件；JSDoc 只写唯一标准写法。版本变更只动外部依赖 `occt-wasm`（npm 安装器 + overrides 同步 + lockfile），家族版本号不动，跑 `check-lockstep`。

### 12.3 测试文件清单（`packages/core/test/`）

| 测试文件 | 覆盖内容 |
|---|---|
| `packages/core/test/api/topology-graph.test.ts` | 下标与 `getSubShapes`/`EntityRef.ordinal` 逐类 `isSame` 核对；box/圆柱缝边（`isSeam=true`、两次 `edgeUses` 方向相反、`orderInWire` 连续）/双孔板 `isOuter`/`outerWireIndex`/`orientation`；混合 compound（solid+独立 open shell）与纯 open shell 面集合/`solidIndices`/`shellIndices`；`nativeUvBounds` 与 `uvBounds` 一致、`bsplineUvDomain` 与 `faceDetails` 一致；`withCurveParams`/`withSurfaceParams` 与 `edgeDetails`/`faceDetails` 同源；`adjacency` 对称不变量；`shells[].kind` 闭圆柱壳 closed、去端盖/单侧开口壳 open、无面 shell open；`extents.dir` 开启时与 `subShapeExtents` 同 dir 结果逐项一致（含 `whole.conservative` 与项级 `source` 字段相等）；无 `stepId`/`withStepIds` 字段（类型与运行时均不存在）；`facePcurves` `globalEdgeIndex` 与 `edgeIndex` 双下标正确且与 `pcurves(...,{source:'native'})` 参数一致；每次调用前后 `shapeCount` 不变。 |
| `packages/core/test/api/subshape-extents.test.ts` | 斜方向 `dir=[0.3,0.7,0.65]` 下倾斜圆柱/斜圆盘/球/圆环/圆锥与解析闭式极值差 `<=1e-7`（直线/平面/顶点 `<=1e-12`）；对比未旋转 AABB 投影错误值（`GOTCHA:`）；渲染 tessellate 前后结果不变（`useTriangulation:false`）；B-spline 面区间包含密采样真极值且宽度余量达标、`whole.conservative=true`；结果项 `source` 字段逐 kind 断言（直线/平面 `bbox`、顶点 `vertex`、退化边兜底 `sampled`）且 `source==='sampled'` 时 `bboxMin/bboxMax` 不填；`dir` 零向量/NaN/长度非 3 抛 `E_SUBSHAPE_EXTENTS_BAD_DIR`；`tolerance` 非有限/`<=0` 抛 `E_SUBSHAPE_EXTENTS_BAD_TOL`；`ordinals` 非整数/负数抛 `E_SUBSHAPE_EXTENTS_BAD_ORDINAL`、越界项忽略；`kinds`/`ordinals` 过滤与空结果 `whole=null`；`kinds:['wire']` 合法返回 wire 极值（`source==='bbox'`），默认 `kinds` 不含 wire，传 `'bogus'` 抛 `E_SUBSHAPE_EXTENTS_BAD_KIND`；退化边兜底精确取顶点投影（`source==='vertex'`）不崩；`subShapeVertices` 返回 `Vec3` 元组列表，去重数与 `getSubShapes('vertex')` 按坐标值去重一致（`-0` 归一化为 `0` 视为同点）、孤立顶点包含、与 `cad.vertices` 互不干扰。 |
| `packages/core/test/api/pcurves-native.test.ts` | `pcurves(shape)` 默认返回与基线快照一致（无 `source` 等多余字段）；`source:'native'` 时平面直线边 `point/direction` 精确（多点 `<1e-12`）、圆柱侧面母线 line、端面圆 `circle` 参数方程精确（`xDir/yDir`）、圆柱/球面交线 `bspline` `poles` 为 `[u,v]` 且原样保留整条 B-spline 系数、`domainAligned` 按 knots 与 `first/last` 真实计算（不强制为 true）；`REVERSED` 面 pcurve 与正向面一致；`source:'bogus'` 抛 `E_PCURVES_BAD_SOURCE`；临时句柄数不变（`shapeCount`）；`nativeToBspline` line/bspline `identity` 求值差 `<1e-12`（含非对齐 bspline 经 `trimNurbsCurve` 裁剪，及合成非 clamped **非全 1 weights 有理** B-spline 上 `trimNurbsCurve` 与**齐次坐标** de Boor 原曲线 `<1e-12` 对拍——`GOTCHA:` 若对欧氏极点与 weights 分别插值，非全 1 权重裁剪段会偏离正确值 >1e-6，测试同时记录该错误插值法数值与齐次插值正确值）；bezier `domainAligned` 按 `[first,last]` 与 `[0,1]` knots 实算（trimmed bezier 非 `[0,1]` 域时 `domainAligned===false`，`nativeToBspline` 经 `trimNurbsCurve` 裁剪后与 de Boor 原曲线 `<1e-12`）；`nativeToBspline` 对 `periodic:true` bspline 抛 `E_PCURVE_TO_BSPLINE_UNSUPPORTED_PERIODIC`、节点数不满足公式抛 `E_PCURVE_TO_BSPLINE_BAD_DATA`；circle/ellipse（整圆 4 段、半圆 2 段、椭圆偏心角区间）生成二次有理 NURBS（权重含 `cos(Δ/2)`、节点重数 `[3,2..,3]`），按 Möbius `t(s)` 圆/椭圆点与 NURBS 求值多点 `<1e-12`（`GOTCHA:` 记录不做映射直接同参数求值在非端点处偏离）；非法输入抛对应 `E_PCURVE_TO_BSPLINE_*` 错误码。另测 `curveDataTo2D` 守卫（z≠0/缺字段报错）与 bezier/offset 分支（offset/other 带 bspline 时读出 poles 且 `exact:false`，不带时仅类型/参数域/公差）。 |
| `packages/core/test/api/section-profile.test.ts` | 板（直线+圆孔+弧）、台阶轴、斜切圆柱/圆锥（ellipse 段带 `ellipse` 块、parabola/hyperbola 块不伪装 arc）；自由 NURBS 面块（`bspline`+`spline`+`approx:true`+`tolerance` 有限）；平面基右手系 `u×v≈n` 与逆变换误差 `<1e-12`、2D 原点 `plane.point`；大坐标远离模型 `point` 下截面非空且数值正确（回归 `sections.ts` 坑）；外环 CCW/内孔 CW 与 `makeArcSegment` 度单位；`outerSourceFaces`/`holeSourceFaces`/`sourceFaceIndices` 合法且段在源面 UV/边界上；`want:'curves'` 不建面且环段与 faces 模式一致；面积：全 line/arc 岛 `areaExact===true` 且手算差 `<1e-9`，含 `ellipse/bspline` 岛 `areaExact===false` 且 `area` 与独立 `BRepGProp` 面面积一致；共面平面样本 `SECTION_COINCIDENT_FACE` 且不崩；空截面 `SECTION_EMPTY`；开放链 `strictClosed:false` 进 `openChains`、`strictClosed:true` 抛 `E_SECTION_PROFILE_OPEN_CHAIN`；非法 `plane.point`/`normal` 抛 `E_SECTION_PROFILE_BAD_PLANE`、非法 `xAxis` 抛 `E_SECTION_PROFILE_BAD_XAXIS`、`want:'bogus'` 与非布尔 `strictClosed`/`withSourceSolid` 抛 `E_SECTION_PROFILE_BAD_OPTIONS`；归属复核距离阈值覆盖 `uvFromPoint` 的 `1e-6` 投影余量（弯曲面源面归属不误漏）；退化边不进段序列；多次调用前后 `shapeCount` 完全相等（含建面失败路径）。 |
| `packages/core/test/api/band-profiles-area-exact.test.ts` | 含 `other` 段轮廓面积与 `areaExact` 修正（`GOTCHA:` 记录旧 `areaExact` 硬编码 true 与弦线面积错误值）；line/arc 主轴 band 既有结果不回归。 |
| `packages/core/test/api/wire-on.test.ts`（扩展） | 既有 12 用例原断言全绿；原生 pcurve 建边结果边带宿主面 pcurve（`pcurves(e,{source:'native'})` 非空）且半圆贴球面/圆柱 `{samples:8,tol:1e-5}` 对结果边 200 参数采样 `distToFace<1e-6`；UV 点列输入（平面 `[[0,0],[2,0],[2,2]]` 端点 XY 一致、柱面 UV 圆 `{periodic:true}` 闭合贴面 `<1e-6`、`periodic:true` 首尾重复首点/周期 2 点/`[[0,0]]`/三元组抛 `E_EDGEON_BAD_UV_POINTS`）；`GOTCHA:` 钉住公开 op 传 NaN 抛 `E_ARGS_NOT_FINITE` 与结构非法抛 `E_EDGEON_BAD_UV_POINTS` 分工；`periodic:'yes'` 抛 `E_WIREON_BAD_PERIODIC`、UV 点列 `adaptive:true` 抛 `E_WIREON_BAD_ADAPTIVE`；`faceOn` 纯 face compound（含嵌套）展开面数正确且贴面 `<1e-6`、混入 box/solid 抛 `E_FACEON_INPUT_NOT_FACE` 不偷抽实体面；`unmeasuredCount` 修复（`GOTCHA:` 记录旧 `catch{continue}` 导致 `toleranceExceeded=false`、修复后 `unmeasuredCount>0`→`toleranceExceeded=true`）。 |
| `packages/core/test/api/wire-on-adaptive.test.ts` | 按 §7.6 诚实契约测试（**禁止写跨 `tol` 档 `effectiveSamples` 单调不降断言**，因全局三次插值与 UV 去重不保证样本数单调）：`wireOn`/`edgeOn` `adaptive:true` 在可达精度内的 `tol`（如 `[1e-2,1e-3]` 及更严档配合 `strictTolerance:true`）断言 `strictTolerance:true` 时 `max3dDeviation<=tol`（与固定 samples 超差告警/抛错对比）；所有档 `effectiveSamples` 满足 `2<=effectiveSamples<=maxSamples`（闭合周期 `3<=effectiveSamples<=maxSamples`）且 `effectiveSamples===最终候选 intervalCount`、`toleranceExceeded`/`strictTolerance` 与 `measureBuiltEdgeOnPrecision` 复核一致；`tol` 收紧时最终 `max3dDeviation` 总体下降（允许多档非单调，不断言逐档严格递减）；触顶 `maxSamples`（含 `maxSamples=3` 闭合最小档）有限步终止且采用本轮候选、候选旧句柄经 `releaseOwned` 释放不重复释放（多轮调用前后 `raw.shapeCount` 回到基线，无 arena 线性堆积）；`maxSamples` 非整数/`<1` 及 `adaptive:true` 时 `<3` 抛 `E_WIREON_BAD_SAMPLES`；`faceOnSurface` 默认行为不变（area/edges/bbox 与基线一致）；`faceOnSurface.adaptivePcurve:true` 白名单/argKeys/高曲率样本误差小于固定 64 点、独立非节点位置复核超差统一走 `faceOnSurfaceBuildFailed` 不回退 native、`fitTol` 在 adaptive true 时允许 `<1e-4` tol 生效；未知键、`adaptivePcurve` 非布尔及显式 `pcurveMode:'native'` 组合抛 `E_FACEONSURFACE_BAD_OPTIONS`。 |
| `packages/core/test/api/segment-periodic-nurbs.test.ts` | 仅 U/仅 V/双周期、高阶 degree 5/7、首尾重数 >1 周期（`[2,1,1,2]`、`[2,2,1,1,2]` 等）、有理非全 1 weights 的 NURBS 面分段成功；结果子面 `[u0,u1]×[v0,v1]` 网格点 `pointOnSurface` 与母面同 `(u,v)` 差 `<1e-9 mm`（母面用 `raw.nurbsSurface({...input, poles: input.poles.map(r=>r.map(([x,y,z])=>({x,y,z})))})` 建——**raw `NurbsSurfaceInput.poles` 必须转 `{x,y,z}` 对象，不能直接传 `[x,y,z]` 元组**；`pointOnSurface` 返回 `{x,y,z}` 对象按坐标算距离；母面与结果面句柄测完 `release`）；`surfaceData`/`faceDetails` 返回段面 `periodicU===false && periodicV===false`、`uvBounds` 与输入区间一致；合法域恒等于 `[knotsU[0],knotsU[last]]×[knotsV[0],knotsV[last]]`（含首尾重数 >1 例 `knots=[0,1,2,3],mults=[2,1,1,2]` 域为 `[0,3]` 而非 `[1,4]`，`GOTCHA:` 钉住错误值 `[1,4]` 与正确值 `[0,3]`）；越界抛 `E_SURFACE_SEGMENT_RANGE`（details 含 `axis/first/last/domainMin/domainMax`）且建面前失败 `shapeCount` 净变化 0；非法周期结构/错误极点数/非正重数抛 `E_SURFACE_SEGMENT_BAD_KNOTS`、非法 degree `BAD_DEGREE`、非法权重 `BAD_WEIGHTS`、非矩形极点 `BAD_POLES`；非周期既有测试原样通过；纯函数 `unperiodizeSurfaceOptions` 1D/2D 求值（齐次 de Boor、域取展开后 **flat** knots 的 `flat[degree]`/`flat[newNPoles]`）与母面 `pointOnSurface` `<1e-10` 对拍（`GOTCHA:` 非 clamped 端点重数可 1，不能按 degree 硬复制也不能用 distinct `newKnots[degree]`）；`shapeCount` 分层断言：`unperiodizeSurfaceOptions` 纯 TS 净变化 0，`segmentBSplineSurface` 成功产物 `Shape` 持有期净增 1 个面句柄、释放 `Shape` 后回基线，测试结束总基线完全恢复。 |
| `packages/core/test/step/step-compare-p2-options.test.ts`（按现有 step compare 测试目录命名） | `bboxPrecision` 默认/precise 一致（`compareOptions` 无该键）、loose 保守包含 precise、非法 `bboxPrecision` 抛 `E_COMPARE_BAD_BBOX_PRECISION`、非法 `topologyShapeMatch` 抛 `E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH`；`topologyShapeMatch` 三档（off 无 `topologyShape` 字段、report 下不一致仍不否决 `equivalent` 且 `failedChecks` 不含 `'topologyShape'`、gate 下 `match===false` 使 `equivalent===false` 且 `failedChecks` 含 `'topologyShape'`，`bboxBypassedByBoolean` 不覆盖 gate）；`firstMismatch` 按固定优先序取首个不等项；WL 对直方图相同邻接不同多面体区分（固化 WL 颜色多重集与 `wlDigest` 期望值），同一 STEP 复制件三模式 `match` 均 true；`formatCompareReport` off 与基线一致、report/gate 输出拓扑形状段。 |
| `packages/core/test/node-host/cli.test.ts`（扩展）与 `export-step-non-solid.test.ts` | CLI `--bbox-precision`/`--topology-shape-match` 合法/非法解析与帮助文本；`exportStep`/`exportStepInfo`/`exportModelSync` `allowNonSolid` 默认 false 对纯 wire 抛 `E_EXPORT_STEP_NO_SOLID`（`details` 与基线一致）、`allowNonSolid:true` 下空装配仍抛 `E_EXPORT_STEP_EMPTY`（库面空 `entries` 抛 `E_STEP_EXPORT_NO_GEOMETRY`）/真空 BREP compound 抛 `E_EXPORT_STEP_NO_SOLID`；纯 wire 导出非空且含 `GEOMETRIC_CURVE_SET`，`kernel.importStep(text)` 重导入得到非空 compound、边数与原 wire 边数守恒、边长总和差 `<1e-6`（`GOTCHA:` 钉住重导入 `getSubShapes(imp,'wire').length` 实际为 `0`——STEP `GEOMETRIC_CURVE_SET` 往返不保留 `TopAbs_WIRE` 类型，禁止断言重导入保留 wire 类型或对 compound 根调 `curveIsClosed`）；多 wire+孤立 edge 混合 compound 导出前边总数与重导入边数守恒；散边 compound 边数守恒；`inch` 缩放重导入边长按 25.4 比例核对；`exportStepInfo.text` 与 `exportStep` 逐字节相同、`bytes` 等于 UTF-8 长度；`allowNonSolid:true` 与 `stepFastPath:true` 同传时强制走 XCAF（在 `exportStepFromSolids` 层拦截，覆盖库面直接调用 `exportModelSync`）且不触发直写 `exportStep` 的损坏曲线集。 |

### 12.4 性能基准与执行顺序

- 性能基准放 `packages/core/bench/*.bench.ts`（`npm run bench -w @faicad/faijs` 显式运行），不进默认测试集：百面/千面模型 `topologyGraph`（分别开关 `withCurveParams`/`withPcurves`）耗时、`pcurves` 重建模式基线；`sectionProfile`（`want:'curves'` vs `'faces'`）耗时与源面归属占比；`segmentBSplineSurface` 周期 unperiodize 纯 TS 耗时。`topologyGraph` 跨桥次数应 `O(F+W+E)`（每 wire 一次 `wireEdgesOnFace`、每边一次 `isDegenerate`/必要 `curveData` 缓存、每面一次 `surfaceType/uvBounds`），不在逐边环内叠祖先查询；`subShapesIndexed` 按 wire/face 一次批量取而非逐边；`sectionProfile` 只调 1 次 `sectionPlane` 求交，源面归属先用 bbox 预筛减少 `uvFromPoint`。
- 本地测试顺序（遵守 AGENTS：先自写测试→受影响单测→static/快环 CI，严禁靠跑 CI 找 bug）：1) 先跑新增/修改测试文件；2) 再单独跑受影响既有测试（`measure-query`、`sections`、`band-profiles`、`wire-on`、`face-on-surface`/`surface-face`、`nurbs-surface`、`step-compare`、`export-step`、`entity`/`topology`、`symbol-table`、`api-dts-sync`、`api-coverage`）；3) 全绿后跑 `npm run typecheck`、`npm run lint`、`node scripts/gen-type-tests.mjs --check`、`node scripts/api-surface-snapshot.mjs --check`、`npm run doc-sync`；4) 最后按需 `node scripts/ci.mjs --profile=static` 或 `--profile=pr-fast`，如一次 CI 有失败项记录后只重跑失败项，不反复全量 CI。
- 跨仓联调顺序：
  1. `occt-wasm`：`config.rs` 写 5 个内联 `CustomBody` `MethodSpec`、`occt_kernel.h` 补 5 个非尾 `const` 声明 → `cargo xtask codegen && cargo fmt --all`（3 个跟踪生成文件更新）→ `ts/src/index.ts` 补 5 包装（抽 `#decodeCurveData`）与 `ts/src/raw-types.ts` 的 `OcctRawKernel` 补 5 签名 → `cargo xtask build` 与 `npx vitest run`（以及 `ts` 的 tsc 类型检查）跑 occt-wasm 测试 → 提 PR 由 CI 重嵌 `occt-wasm.wasm.br`；无需改 `xtask/src/codegen/types.rs`/emitter/Rust `crate/src/types.rs`/`crate/src/kernel.rs`。
  2. `faijs` 本仓：用更新后的本地 `occt-wasm`（tgz 安装或更新 dist）写全部 TS API/解码/算法与测试，先在 Node(wasm) 全绿。
  3. `faijs-native`：同步 vendored facade + `SOURCE-VERSION.txt` → 重新跑 codegen（确认 5 方法进入 C ABI/transport/raw-shim，无结构体表新增）→ 更新 `occt-wasm` 依赖 tgz → `build-native-all.mjs` 重编 → 重建 `occt-native-host`/`faijs-runtime.js`/runner → 跑 5 薄方法原始返回对拍与公开 API 双通道对拍及打包守卫。
  4. `faijs-step`：后续接入 `topologyGraph`、`subShapeExtents`/`subShapeVertices`+`sectionProfile` 与 `band_profiles.mjs` 集成；本仓只保证接口契约与 Node/native 一致性测试稳定；`stepId` 映射待后续 `stepEntityIds`（§3.6）交付再接入。

## 13. 分阶段实施计划

| 阶段 | 目标 | 包含工作项 | 交付与退出条件 |
|---|---|---|---|
| Phase 0 | 契约冻结与基线确认 | 冻结 **5 个薄方法**的精确签名、`return_type`、`category`、`includes` 与扁平槽位（§11.1 表，槽位 `<=7`）；冻结 `curveOnSurfaceData` 复用既有 `CurveData` 的 2D z=0 编码约定（§5.2 表）；确认上游 5 方法已随 `occt-wasm 5.33.0` 发布（`degeneratedShape` 最终命名 `isDegenerate`，另有 `closestPoints` 不在本设计范围）、0 新结构体/0 新 ReturnType/0 TLV/0 位掩码；冻结 faijs 公开 TS 类型骨架（含 `UvPoint`、`EdgeOnOptions` 新字段、`PcurveOptions.source`）与分类台账 **5 条** `occt-only` 条目；确认 STEP `stepId` 本期不交付（§3.6） | 5 个签名与 2D 编码无歧义、OCCT 重载签名核对无误（`BRep_Tool::Tolerance`/`Degenerated` 只传匹配子类型、`Geom2dAPI_Interpolate` 用 `NCollection_HArray1`、错误用 `throw Standard_*` / `std::runtime_error`）；本文档评审通过 |
| Phase 1 | occt-wasm 5 个薄原语（外部前置，上游已交付 5.33.0） | `curve` 1 个 `curveOnSurfaceData`（复用 `CurveData`）、`construction` 1 个 `interpolateUVCurveOnSurface`、`topology` 1 个 `wireEdgesOnFace`、`query` 2 个 `shapeTolerance`/`isDegenerate`；`occt_kernel.h` 5 声明；`ts/src/index.ts` 抽 `#decodeCurveData` + 5 包装（含 worker proxy），`ts/src/raw-types.ts` `OcctRawKernel` 补 5 签名；occt-wasm 测试与 README | 上游 `cargo xtask codegen && cargo fmt --all` 通过（3 个跟踪生成文件更新，`wasi_exports.cpp` 不入库）；occt-wasm 构建与 5 方法测试全绿（含 `curveOnSurfaceData` 输入 orientation/seam 选支/反向边/平面边界投影/带存储 pcurve 非边界边/2D 编码、`interpolateUVCurveOnSurface` `{u,v}`/默认 `tolerance=1e-9`/相邻点间距含周期末首/带 location 面/参数校验、`wireEdgesOnFace` 缝边两次出现/不完整链抛错、`shapeTolerance`/`isDegenerate` 类型守卫）；普通只读方法调用前后 `shapeCount` 不变；CI 重嵌 `occt-wasm.wasm.br` |
| Phase 2 | faijs K-01 + K-02 + WP1（拓扑图、方向极值、原生 pcurve） | K-01 `topologyGraph`（5 方法中的 `wireEdgesOnFace`/`shapeTolerance`/`isDegenerate` + `subShapesIndexed` 映射、seam/closed 推导、`withPcurves`）；K-02 `subShapeExtents`（`located`+`getBoundingBox(precise:true,useTriangulation:false)`）+ `subShapeVertices`；WP1 `pcurves(source)`/`collectNativePCurves`/`curveDataTo2D`/`nativeToBspline`；普通函数与 `api-namespace` 挂载；5 条分类台账与 `gen:engine-namespaces`/`scan:occt-ops`；`test-d`、API 覆盖测试 | Phase 2 全部新增测试（`shells[].kind`、缝边、`withPcurves` 双下标、`GOTCHA:` 极值与 Möbius 用例）与 `measure-query`/`entity` 受影响测试全绿；`test-d` typecheck 通过；Node(wasm) 句柄净增长为 0 |
| Phase 3 | faijs K-03 + WP3 + WP2 的 `wire-on` 部分 | `sectionProfile`（0 新 occt-wasm 方法，纯 TS 编排既有 `sectionPlane`+`uvFromPoint`/`pointOnSurface`/`classifyPointOnFace` 归属+`loopSegments`/`chainLoopsDetailed` 扩展；面积口径与 `bandProfiles` 修正）；周期 `segmentBSplineSurface`（纯 TS `unperiodizeSurfaceOptions` 移植 OCCT `PrepareUnperiodize`/`Unperiodize` + 既有 Böhm `segmentSurfaceData` + `nurbsSurfaceBrep`）；`wire-on.ts` 原生 pcurve 建边（`interpolateUVCurveOnSurface`）+ UV pcurve `adaptive`（`assembleEdgeUVSamples`）+ UV 点列/`periodic` + `faceOn` compound 展开 + `unmeasuredCount` 修复 + `UvPoint` 导出 | 剖面、周期分段与 `wire-on` 测试全绿（既有 12 用例与新增 `<1e-6` 贴合、UV 点列、compound、自适应收敛与超差控制——不做跨 tol 档 `effectiveSamples` 单调断言——及 `GOTCHA:` 用例全绿）；周期面合法域恒等于原周期 UV 域且 `unperiodize1D` 与 OCCT 实测误差 `<1e-10`；无悬垂/泄漏句柄；WP3/WP2 相关生成物（含 `api-surface-snapshot`）同步更新 |
| Phase 4 | faijs 不依赖新 facade 方法的独立工作项（可与 Phase 1～3 并行） | `faceOnSurface.adaptivePcurve`（纯 TS/L1 编排既有 `pointOnSurface`/`uvFromPoint`/`interpolatePoints`/`projectPointOnEdge`）；`compare` 的 `bboxPrecision`/`topologyShapeMatch` + 报告 + CLI flag（复用既有 `getBoundingBox`）；`exportStep`/`exportModelSync` 的 `allowNonSolid` 与 `'wire'` 层级 | 各自默认兼容测试与新增行为测试全绿；CLI 帮助/测试同步；无类型与 lint 错误 |
| Phase 5 | WP6 native 同步、双通道对拍与本仓收口 | `faijs-native` vendored facade 同步（到 `5.33.0`，含 `closestPoints`）与 `SOURCE-VERSION.txt` 更新、重新 codegen（无结构体表新增）、`build-native-all.mjs` 重编、`occt-native-host`/`faijs-runtime.js`/runner 重建；faijs 侧 `occt-wasm` 依赖与 lockfile/CDN/分类台账/覆盖快照升级到 `5.33.0`（走 `faijs-occt-wasm-upgrade` skill，`closestPoints` 同步登记分类）；双运行时对拍（先 5 薄方法原始返回对拍，再 `topologyGraph`/`pcurves`/`subShapeExtents`/`sectionProfile`/`segmentBSplineSurface`/`edgeOn`/`wireOn`/`faceOn` 几何对拍）；本仓 `npm run build` 后生成物、`api-surface-snapshot --check`、`doc-sync`、`typecheck`、`lint` 与分阶段 CI | 双通道 `deepStrictEqual`（整数下标/字段严格相等，浮点按容差）通过；本仓 static/pr-fast 门禁通过；`pack-smoke` 通过 |

---

各功能点完成且测试通过后按项目既有 git 流程提交推送（提交前 `git pull --rebase` 同步远端、显式路径 `git add` 涉及文件与重新生成的 tracked 文件；英文 conventional commit；本方案文档不单独提交，随代码同提交）。
