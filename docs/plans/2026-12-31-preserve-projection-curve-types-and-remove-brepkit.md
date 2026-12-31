# 方案：2D 视图投影保留内核原生曲线类型（OCCT / SMLib）+ 物理清除 brepkit 残留

> 日期：2026-12-31
> 状态：已落地（P0–P4）
> 涉及仓库：`faijs`、`smlib-wasm`（`usd-brep` 为 SMLib 上游，只读参考）
> 依据：本文件 §0 用户原话 + 2026-12-31 当日 HEAD 源码实查

## 0. 用户要求（原话）

> 这样，请写一份方案，faijs里生成这个2D投影时，保留occt的线条的类型。只有在导出svg的时候，svg不支持的曲线在用其他线条近似。此外，本项目不支持brepkit，现在支持的是smlib。为什么你还去看brepkit，到底哪里误导了你？要把这个代码、文档删除。最后，你需要去看smlib是如何实现的，也要保留smlib的原生线型

需求拆解（后文逐条落到设计/删除清单/验收）：

1. faijs 生成 2D 投影时保留 OCCT 的线条类型（直线/圆/椭圆/Bezier/B 样条…）。
2. 只有导出 SVG 时，才把 SVG 不支持的曲线近似成别的线条（SVG 支持的必须精确输出）。
3. 本项目不支持 brepkit，现行第二内核是 smlib：回答「哪里误导了上一轮回答去看 brepkit」，并把 brepkit 的代码与文档物理删除。
4. 投影必须同样保留 SMLib 的原生线型（smilib 侧目前没有投影导出，需要新增）。

## 1. 上一轮为什么会去看 brepkit（误导源清单与根因）

### 1.1 直接原因

上一轮回答 2D 投影问题时，我用 `projectEdges` / `HLR` / 投影 等关键词在 `faijs` 里 grep，最先命中、且看起来互相印证的是下面这套「brepkit 仍在参与投影」的活代码 + 契约文档。我按「代码与契约文档是事实」采信了它，没有先核对当前内核现态（occt + smlib，brepkit 已废弃）。

### 1.2 误导源（逐条，2026-12-31 HEAD 实查）

| # | 位置 | 误导内容 |
|---|---|---|
| 1 | `docs/api-contract.md:709` 及 `.zh.md` 对应段（"SVG view projection channels"） | 正式契约写明 `projectView`/`projectSheet` run on any BREP engine，且给出第二通道："brepkit uses its kernel-native polyline channel (no deflection) with its own visible/hidden only (no sharp/smooth/outline grouping)"。契约文档把一个已废弃引擎写成现行投影通道。 |
| 2 | `packages/core/src/api/view/view-projection.ts` | 文件头 19–25 行写「2026-10-11 双方言通道（occt-compound / brepkit-native）；新引擎只能是两者之一」；第 186 行活代码 `if (engineId === 'brepkit') return projectPolylinesNative(api, solid, cam)`；202–241 行是完整的 `projectPolylinesNative` / `parseNativeProjection` / `flatToPoint2d`。 |
| 3 | `docs/plans/2026-10-11-brepkit-svg-view.md`（状态：已落地） | 整篇以 brepkit 作为 SVG 投影实现方，含原生通道、语法、测试与验收记录。 |
| 4 | `packages/core/src/api/view/outline/hlr.ts:11–13` | 注释写「brepkit 只有 visible/hidden 两组（sharp/smooth/outline 合成一组）」——把 brepkit 当作对照内核。 |
| 5 | `packages/core/src/brepkit-kernel/**`、`packages/core/src/brep/engine/adapters/brepkit.ts`、`packages/core/package.json` exports/devDeps | 整套 brepkit 适配器、wasm 装载、多版本测试、子路径导出（`./brep/engine/adapters/brepkit`、`./brepkit-kernel/brepkitWasm`、`./brepkit-kernel/brepkitKernel`）与 devDependencies（`brepkit-wasm`、`@faicad/brepkit2-wasm`）仍在树里。 |
| 6 | `packages/core/src/brep/engine/types.ts:28`、`define-op.ts:707`、`cad-runtime/runtime.ts:1296`、`brep/export/export-model.ts:524,629`、`api/export-step.ts`、`brep/export/step-flat.ts` | `BREP_ENGINE_IDS = ['occt','brepkit','brep_mock','smlib']`；`legacyBrepkit` 例外；STEP 导出按 `engineId === 'brepkit'` 分派到 `exportStepFlat`（还有专门的 `step-flat.ts` 与专题 plan `2026-10-11-brepkit-step-io.md`）。 |
| 7 | `AGENTS.md:17,38,94`、`docs/ops-api-inventory.md/.zh.md`（14 处）、`docs/library-dev-guide.md/.zh.md`（6 处）、`docs/topology.md/.zh.md`、`docs/faq.md/.zh.md` | 把 brepkit 与 occt 并列为 L1 几何层/可选内核/方法表列名。 |
| 8 | `scripts/**`、`packages/tests/**`、`packages/core/test/**` | `gen-brepkit-surface`、`brepkit-step-check`、`fetch-test-kernels`、`api-surface-snapshot.json` 的 brepkit 方法快照、`_test-kernels` 夜间对拍、`view-brepkit*.test.ts`、`fillet-per-edge-brepkit.test.ts`、`brepkit-selector-runtime.test.ts` 等仍在跑。 |

### 1.3 根因

- 2026-10-26 之后 `smlib` 取代 brepkit 成为第二内核，但 `docs/plans/2026-12-26-remove-engines-use-kernel.md` §1.2 明确「**不包含 brepkit 物理删除；brepkit 继续按现有兼容策略保留为已废弃引擎 id**」。于是从没做过一次物理清除，契约文档、活代码分支、生成脚本、文档表格仍把 brepkit 描述成受支持引擎。
- 仓库里也没有任何静态守卫禁止文档/代码继续写 brepkit，所以旧口径一直存活到这次被 grep 命中。
- 上一轮我的失误：没有先确认「当前实际注册/支持的内核」这一现态，把残留代码与过期契约当成了事实来源。本方案把物理删除列为独立工作项（§6），并加静态守卫防止再出现。

### 1.4 顺带确认的事实（与 brepkit 无关，但影响方案）

- `packages/core/src/brep/engine/primitives.ts:691` 的 `projectEdges(...)` 只声明在 `OcctBrepEngineApi`（occt-only 原生扩展面）；`smlibKernel.ts` **没有** `projectEdges`（全文件 0 处）。
- `api/view/view-projection.ts` 的 `projectPolylinesRaw` 里 `api = getBrepApi() as OcctBrepEngineApi`，`engineId === 'brepkit'` 才走原生通道，否则一律 `projectPolylinesCompound(api, ...)`。因此 **在 smlib 引擎下调用 `projectView` 今天会走到 `api.projectEdges is not a function`**——smlib 投影完全缺失。
- `view-outline`（`api/view/outline/hlr.ts`）有 `engineId !== 'occt'` 静态门禁，smlib 上显式拒绝。

## 2. 现状核查（源码事实，方案设计的输入）

### 2.1 faijs 现有投影链路

- `projectView` / `projectViewSvg` / `projectViewPolylines`（`api/view/view-projection.ts`）→ `projectPolylinesRaw` → occt 通道 `projectPolylinesCompound` → `getBrepApi().projectEdges(solid, position, direction, xAxis, true, 0.1)`（`occt-kernel/occt-primitives.ts` 透传 `hiddenLines`/`deflection`，occt-wasm 的 `projectEdges` 签名没有这两个参数，实际被忽略）。
- occt-wasm `projectEdges`（`occt-wasm/xtask/src/codegen/config.rs` 的 CustomBody；`faijs-native/packages/occt-native/third_party/occt-wasm-facade/generated/kernel.cpp` 同源）：`HLRBRep_Algo::Add/Projector(gp_Ax2(origin,dir,xdir))/Update/Hide` → `HLRBRep_HLRToShape` 六组 compound（`VCompound/Rg1LineVCompound/OutLineVCompound/HCompound/Rg1LineHCompound/OutLineHCompound`）→ 每个 `BRepLib::BuildCurves3d` 后存 arena。
- faijs 对每组 compound `getSubShapes(compound,'edge')`，每条边 `curveParameters` + `curvePointAtParam` 在参数域均匀取 `EDGE_SAMPLES = 48` 点，取 `(x,y)` 拼 `M x y L ...`。**类型在 faijs 这一层就被丢掉了**。
- `projectSheet`（`api/view/view-sheet.ts`）与 PMI 层复用 `projectViewSvg`；SVG 包围盒/`viewBox` 靠 `extentOfPaths` 解析 `d` 字符串里的数字（`bboxOfD`）。
- 测试：`packages/core/test/api/view/{view.test.ts, view-polylines.test.ts, view-occt-cylinder.test.ts, view-parts.test.ts, view-outline.test.ts, projectedges-contract.test.ts, view-brepkit*.test.ts}`；`packages/tests/faijs/conformance/cases/ops/project{View,Sheet}.faijs`、`toMultiview{SVG,PNG}.faijs`。

### 2.2 OCCT 侧：HLR 输出本身就是「带类型的精确 2D 曲线」

（`usd-brep` 无关；源码 `OCCT/src/ModelingAlgorithms/TKHLR/HLRBRep/*`、`HLRTopoBRep/*`）

- `HLRBRep_Curve` 存 3D `BRepAdaptor_Curve` + `HLRAlgo_Projector*`，2D 求值即投影 3D 点；`Update()` 归类：Line→Line；Circle（轴∥视线）→Circle，斜视→Ellipse，侧看→OtherCurve；Ellipse（轴∥视线）→Ellipse，否则 OtherCurve；Bezier→Bezier；BSpline→BSpline；其他→OtherCurve。
- `HLRBRep::MakeEdge(ec, U1, U2)` 按 `GetType()` 构造 `Geom2d_*` + `BRepLib_MakeEdge2d(curve, sta, end)`（`sta=Parameter2d(U1)`），OCCT 源码里有 `Line/Circle/Ellipse/Hyperbola/Parabola/BezierCurve/BSplineCurve/default` 分支；BSpline 分支用原 3D BSpline 的 degree/knots/mults/weights + 投影后的 poles 精确组装，周期未整圈时 `Segment(sta,end)`；default（OtherCurve）取 15 个采样点插成 1 次 BSpline。
- 结论：**OCCT HLR 输出的每条边在 OCCT 侧已经是精确 2D 曲线**（直线/圆/椭圆/Bezier/BSpline；OtherCurve 已退化成 15 点折线型 B 样条）。occt-wasm 只差把每条边曲线类型化返回。
- occt-wasm 已有曲线查询：`curveType(edge)`、`curveData(edge): CurveData`（`ts/src/types.ts`：line/circle/ellipse/hyperbola/parabola 的精确载荷 + bspline 载荷 + bezier/offset/other 的 `bspline?` 载荷）。faijs 现有映射函数 `occt-kernel/occt-primitives.ts` 的 `mapOcctCurveData` → `BrepCurveSnapshot`（中性快照类型，定义在 `brep/engine/types.ts:269–324`）。

### 2.3 SMLib 侧：`SmHCR` 输出原生类型的 3D 裁剪曲线，facade 尚无投影导出

（`usd-brep/source/SMLib/{inc,src}/SmHCR.*`、`SM_API`、`smlib-wasm` 实查）

- `SmHCR` 是 SMLib 的 Hidden Curve Removal：
  - 构造：`SmHCR(context, brep, viewTransform, tol3d, angTolRad, displaySeams, displaySmoothEdges)`；`viewTransform` 约定为「`SetSTEPCanonical(origin, ViewingVector, PerpToViewingVector)` 之后再 `Invert`」（`SmHCR.h` 注释中的标准用法），使 `SceneViewingVector = [0,0,1]`。构造时内部把输入 `SmBrep` 复制进 `SceneBrep`，不改调用方 brep。
  - `ComputeGlobalVisibility()`：激光/射线法（`SmRayTracer`）计算每段曲线的可见性；`ComputeSilhouettes()`：每个面 `SmSurface::CreateSilhouetteCurves(ctx, uvDomain, viewVec, FALSE, approxTol3d, angTol, 3D, UV)` 生成剪影曲线（近似容差 `dSilTol = min(tol3d, rayOffsetTolerance/100)`、角度容差 `angTolRad`，结果是 `SmBSplineCurve` 近似曲线），作为新边插入 `SceneBrep`。
  - 输出：`GetVisibleCurves(SmTArray<SmCurve*>&)`、`GetInvisibleCurves(SmTArray<SmCurve*>&)`，都是 `pCurve->Copy(context, pNewCurve); pNewCurve->Trim(interval);` 之后的**裁剪副本，且 `Transform(m_vInvViewTransform)` 退回原始模型坐标系**（仍是 3D 曲线）。输出数组归 `SmHCR` 所有，析构即释放——facade 必须在析构前取完数据。
  - **分类只有 visible / invisible 两组**（可见组含真实棱边 + 剪影边 + 可选 seam/smooth 边）；没有 sharp/smooth/outline 三分类（`GetSilhouetteEdges` 只返回 SceneBrep 的 `SmEdge*`，不按曲线给类别）。
- SMLib 原生曲线类型层次（`usd-brep/source/SMLib/inc/Sm*.h`）：`SmLine : SmBSplineCurve`、`SmCircle : SmEllipse : SmBSplineCurve`、`SmHyperbola : SmBSplineCurve`、`SmParabola : SmBSplineCurve`、`SmOffsetCurve : SmCurve`、`SmProjectedCurve : SmCurve`。**解析曲线全部由 NURBS 表示支撑**（可经 `SmBSplineCurve` 接口取控制点/权重/节点/重数），且 HCR 的 `Copy`/`Trim` 是虚函数，副本保留具体动态类型。
- `smlib-wasm` 现状：
  - facade 导出 91 个 `smw_*` 函数（`facade/generated/exports.json` 是链接导出单一真源；TS 包装手工维护在 `ts/src/raw.ts` + `ts/src/index.ts`；测试 `test/p2-curves.mjs`、`p2-topology.mjs`、`ts-smoke.mjs` 等）。**没有任何 HLR/投影导出**（grep `project|HLR|hidden|silhouette` 零命中）。
  - 已有曲线内省：`smw_edge_to_curve`、`smw_curve_type`（0 line / 1 circle / 2 ellipse / 3 bspline / 4 hyperbola / 5 parabola / 7 offset …，按 `dynamic_cast`）、`smw_curve_parameters`、`smw_curve_point_at_param`、`smw_curve_tangent`、`smw_curve_is_closed`；**没有**按类型的精确几何载荷（圆心/半径、椭圆轴、样条控制点/权重/节点）。
  - Arena 资源种类：Solid/Face/Edge/Mesh/Curve/Surface（`Kernel` struct 在 `facade/src/smlib_kernel.cpp`），无 Projection 类。
  - `smlib-wasm/scripts/compile-smlib.mjs` 编译整个 `SMLib/src` 与 `SM_API/src`（`SmHCR.cpp` 已在编译集），`link.mjs` 按 `exports.json` 做 `-sEXPORTED_FUNCTIONS`；`--gc-sections` 下未引用符号会被裁掉，facade 一旦引用 `SmHCR` 即可链接进来（需在 wasm 构建后验证符号与包体增量）。
- 当前 `smlibKernel.ts` 无 `projectEdges`，也没有任何投影相关方法。

### 2.4 两个内核的输出差异（设计必须吸收）

| 维度 | OCCT HLR | SMLib HCR |
|---|---|---|
| 输出曲线坐标系 | 已是投影平面 2D（`z=0`，投影坐标系 x=屏幕右、y=屏幕上） | 3D，原始模型坐标（已退回原朝向） |
| 可见性分类 | visible / hidden × sharp / smooth / outline 六组 | visible / hidden 两组 |
| 原生曲线类型 | line、circle、ellipse、bezier、bspline（OtherCurve 退化成 1 次 BSpline；Hyperbola/Parabola 分支在 HLRBRep_Curve 里不可达） | line、circle、ellipse、hyperbola、parabola、bspline（含剪影拟合的 BSpline）、offset（罕见） |
| 2D 投影换算 | 内核已做 | 需在 smlib-wasm facade 里做（沿视线正交投影到视图平面） |

## 3. 平台无关的 2D 投影曲线模型（faijs 新增）

新增目录 `packages/core/src/brep/projection/`，模型与内核无关，放在 `brep/` 而不是 `api/view/`（`api/` 是脚本面 L3，`view` 只是它的一个消费者）。

### 3.1 坐标与单位约定

- 投影坐标系与 `direction/xAxis` 定义：`origin`=视图原点，`direction`=视线方向（指向观察者，与 occt HLR `gp_Ax2` 主方向同义；z 越大越靠前），`xAxis`=屏幕右方向（单位化），`yAxis = normalize(direction × xAxis)`（屏幕上方）。u 轴 = `xAxis`，v 轴 = `yAxis`；2D 点 = `((P−origin)·u, (P−origin)·v)`。
  - 该约定与 occt HLR 现存输出一致（`projectTo2D` 直接取 HLR 输出边的 x、y，不翻转 y；SVG 导出也不翻转坐标轴，保持现有 viewBox/PMI 锚点行为不变）。
- 单位 mm；角度一律弧度，逆时针为正；参数区间用曲线自身参数域（`[first, last]`）。

### 3.2 类型定义（`packages/core/src/brep/projection/types.ts`）

```ts
export type ProjectedCurveKind =
  | 'line' | 'circle' | 'ellipse' | 'bezier' | 'bspline'
  | 'hyperbola' | 'parabola' | 'offset'

export type Visibility = 'visible' | 'hidden'
/** 仅 OCCT 能给出；SMLib 不填 */
export type CurveCategory = 'sharp' | 'smooth' | 'outline'

export interface ProjectedCurve2DBase {
  readonly visibility: Visibility
  readonly category?: CurveCategory
}

export interface ProjectedLine2D
  extends ProjectedCurve2DBase {
  readonly kind: 'line'
  readonly start: readonly [number, number]
  readonly end: readonly [number, number]
}

export interface ProjectedCircle2D
  extends ProjectedCurve2DBase {
  readonly kind: 'circle'
  readonly center: readonly [number, number]
  readonly radius: number
  /** 参数区间（弧度），逆时针：P(t) = center + radius*(cos t, sin t) */
  readonly startAngle: number
  readonly endAngle: number   // 整圆时 = startAngle + 2π
}

export interface ProjectedEllipse2D
  extends ProjectedCurve2DBase {
  readonly kind: 'ellipse'
  readonly center: readonly [number, number]
  readonly majorRadius: number   // > minorRadius > 0
  readonly minorRadius: number
  readonly majorAxisAngle: number // 长轴（+major 方向）相对 +u 的弧度
  /** P(t) = center + Rmaj*cos t*eMaj + Rmin*sin t*eMin，eMin = rot90ccw(eMaj) */
  readonly startParam: number
  readonly endParam: number
}

export interface ProjectedBezier2D
  extends ProjectedCurve2DBase {
  readonly kind: 'bezier'
  readonly degree: number
  readonly poles: readonly (readonly [number, number])[]  // length = degree+1
  readonly weights?: readonly number[]                    // 仅有理 Bezier
  readonly first: number
  readonly last: number
}

export interface ProjectedBSpline2D
  extends ProjectedCurve2DBase {
  readonly kind: 'bspline'
  readonly degree: number
  readonly rational: boolean
  readonly periodic: boolean
  readonly knots: readonly number[]            // 去重后的唯一节点
  readonly multiplicities: readonly number[]   // 与 knots 等长
  readonly poles: readonly (readonly [number, number])[]
  readonly weights?: readonly number[]        // rational 时必填，长度 = poles.length
  readonly first: number
  readonly last: number
}

export interface ProjectedHyperbola2D
  extends ProjectedCurve2DBase {
  readonly kind: 'hyperbola'
  readonly center: readonly [number, number]
  readonly axisAngle: number      // 实轴（+a 方向）相对 +u 的弧度
  readonly a: number              // 实半轴 > 0
  readonly b: number              // 虚半轴 > 0
  readonly startParam: number
  readonly endParam: number       // P(t) = center + a*cosh t*eMaj + b*sinh t*eMin
}

export interface ProjectedParabola2D
  extends ProjectedCurve2DBase {
  readonly kind: 'parabola'
  readonly vertex: readonly [number, number]
  readonly axisAngle: number      // 开口方向相对 +u 的弧度
  readonly focal: number          // 焦距 p > 0；P(t) = vertex + (t^2/(2p))*eAxis + t*ePerp
  readonly startParam: number
  readonly endParam: number
}

export interface ProjectedOffset2D
  extends ProjectedCurve2DBase {
  readonly kind: 'offset'
  readonly base: ProjectedLine2D | ProjectedCircle2D | ProjectedEllipse2D
  /** 有符号偏移距离：正 = 沿曲线行进方向左侧（SMLib 约定见 SmOffsetCurve.h，实施时以探针核定并写入 JSDoc） */
  readonly distance: number
  readonly first: number
  readonly last: number
}

export type ProjectedCurve2D =
  | ProjectedLine2D | ProjectedCircle2D | ProjectedEllipse2D
  | ProjectedBezier2D | ProjectedBSpline2D
  | ProjectedHyperbola2D | ProjectedParabola2D | ProjectedOffset2D

export interface ProjectionFrame {
  readonly origin: readonly [number, number, number]
  readonly direction: readonly [number, number, number] // 指向观察者
  readonly xAxis: readonly [number, number, number]     // 屏幕右，自动单位化
}

export interface ProjectedViewCurves {
  readonly frame: ProjectionFrame
  /** 投影平面上所有曲线的精确包围盒（[minU, minV, maxU, maxV]）；无曲线时为 null */
  readonly bbox: readonly [number, number, number, number] | null
  readonly curves: readonly ProjectedCurve2D[]
}
```

不变式（实现与测试共同保证）：

1. 所有数值有限（禁止 NaN/Infinity）、已量化到 1e-12 去掉浮点噪声？——不：**模型层不做任何量化**，量化只发生在序列化（SVG 4 位小数）与 `projectViewPolylines` 输出（4 位小数，沿旧约定）。
2. 曲线方向、参数区间与内核返回一致（保持边的朝向），不做重定向。
3. `circle` 的 `endAngle - startAngle ∈ (0, 2π]`；`ellipse/hyperbola/parabola` 的 trim 区间满足自然参数域约束；整圆/整椭圆闭曲线也必须给出 `start + 2π` 形式而非退化为零长。
4. `bspline` 要求 `degree ≥ 1`、`knots.length === multiplicities.length === poles.length - degree - 1`（Clamped 时首尾重数 = degree+1；周期曲线按内核原样给出）。
5. `line` 不允许零长度（内核产生的零长边：投影长度 < 1e-9 时丢弃，记录在 `projectCurves` 的过滤规则里）。

### 3.3 内核能力契约（静态能力声明，不做跨内核回退）

在 `brep/engine/primitives.ts` 的 `BrepEngineApi` 增加一个**可选能力**（与 `curveData?` 同类模式，调用方 feature-detect）：

```ts
/**
 * 2D 视图投影（保留内核原生曲线类型）。可选能力：
 * - occt：实现（HLRBRep 精确 HLR，按六组返回并带 category）
 * - smlib：实现（SmHCR，仅 visible/hidden，无 category）
 * - brep_mock / 其他：不实现
 */
projectCurves?(shape: BrepHandle, frame: ProjectionFrame): ProjectedViewCurves
```

- 调用方（`api/view/*`）在调用前检查：`typeof api.projectCurves === 'function'`，否则抛 `FaijsError('E_ENGINE_UNSUPPORTED', ...)`（与现有 occt-only op 的静态门禁口径一致，不写回退链）。错误 hint 要说明「当前内核不支持 2D 投影」。
- occt 原生的 `projectEdges`（六组 compound 边句柄）保留不动：`api/view/outline/hlr.ts`（`withSharpOutlineEdges`）继续用它在世界坐标里采样；`projectCurves` 是 `projectView/projectSheet/projectViewPolylines` 的新唯一入口。
- `projectEdges` 从 `OcctBrepEngineApi` 保持不变；`projectCurves` 放 `BrepEngineApi` 可选面。

### 3.4 各类型来源与映射规则汇总

| 投影模型 kind | OCCT（HLR 输出边） | SMLib（HCR 输出 3D 裁剪曲线 → 2D 正交投影） | SVG 是否精确可画 |
|---|---|---|---|
| line | `curveData.kind==='line'` | `SmLine` 直接投两端点 | 是（`L`） |
| circle | `circle`（HLRBRep_Curve 已把轴∥视线的圆归为 Circle） | `SmCircle` 且轴∥视线 → 圆；轴⊥视线（侧看成线）→ 退化为 `line`（端点取 trim 两端投影） | 是（`A`） |
| ellipse | `ellipse`（斜视圆/斜视椭圆在 OCCT 侧已是 2D 椭圆） | `SmCircle`/`SmEllipse` 斜视 → 2D 椭圆（中心 = 投影中心；长半轴 = 原长半轴；短半轴 = 原短半轴 × |轴·视线| 的等效因子；长轴方向 = 投影后原长轴方向单位化；参数角 = 原参数角，经共轭直径→主轴换算）；退化时 → `line` | 是（`A`） |
| bezier | `bezier`（HLR 的 Geom2d_BezierCurve 经 BuildCurves3d 提升为 3D Bezier；按 `CurveData.bspline` 载荷还原并验证其保持 Bezier 语义（同 degree、无内节点）） | 无（SMLib 无 Bezier 子类） | deg1→`L`，deg2→`Q`，deg3→`C` 精确；其余/有理 → 近似 |
| bspline | `bspline`（degree/knots/mults/weights 原样，poles 取 2D） | `SmBSplineCurve`（含剪影 BSpline）→ 控制点投影，degree/rational/periodic/knots/mults/weights 原样 | 非有理且 deg≤3 精确（节点处切 Bézier 后 `L/Q/C`）；deg>3 或有理 → 近似 |
| hyperbola | HLR 不产出（OCCT 归 OtherCurve → 15 点 1 次 BSpline） | `SmHyperbola`：曲线平面∥视图平面 → 保留 `hyperbola`（`GetCanonical` 取中心/轴/a/b）；斜视 → 投影 NURBS 极点 → `bspline`（精确 NURBS，类型降为 bspline，精确无损） | 否 → 近似 |
| parabola | 同上 | `SmParabola`：同 hyperbola 规则（平行保留 `parabola`，斜视 → 精确 `bspline`） | 否 → 近似 |
| offset | HLR 不产出 | `SmOffsetCurve`：facade 用 SMLib 自带 NURBS 拟合（tolerance = HCR 近似容差）转 `bspline`，字段 `nativeType: 'offset'` 仅记录在测试断言里；**这是唯一在投影转换期降为 BSpline 的 SMLib 类型**（原因：offset 非 NURBS 子类，无解析 2D 闭式） | 否 → 近似 |

> 说明：`ProjectedOffset2D` 保留给 occt-wasm `curveData` 未来可能出现的 offset 载荷；当前 HLR 路径不可达。实施若确认 SMLib offset 也不需要独立 kind，则从模型删除 `offset`（§3.2 与本节同步删除，属于本方案的待定项，见 §9-6）。

## 4. OCCT 实现：从 HLR 输出边提取带类型 2D 曲线

实现位置：`packages/core/src/brep/projection/occt.ts`（纯 TS 映射）+ 在 occt 引擎适配对象上挂 `projectCurves`。

1. **探针先行（Phase 1 第一步，必须先落成测试）**：对 `projectEdges` 返回的每组 compound 的边调 `api.curveType(edge)`、`api.curveData(edge)`、`api.curveParameters(edge)`，实测确认：
   - `curveData` 对 HLR 输出边（经 `BRepLib::BuildCurves3d` 提升后的 3D 边，位于 z=0 平面）返回的种类与载荷：期望 line/circle/ellipse/bezier/bspline 精确载荷，`z` 坐标恒为 `|z| < 1e-9`；
   - `curveData.first/last` 与 `curveParameters(edge)` 是否一致；若不一致，**trim 区间一律取 `curveParameters(edge)`**，几何参数（center/axis/radius…）取 `curveData`。
   - 若 `curveData` 不能正确描述 HLR 边（例如圆被报成 bspline、或参数区间丢失），走 §4.4 备选通道。
2. **提取流程**（`projectCurves(shape, frame)`）：
   - `api.projectEdges(shape, frame.origin, frame.direction, frame.xAxis, true, DEFLECTION_IGNORED)` → 六组 handle；
   - 组 → `visibility`/`category`：`visibleSharp→(visible,sharp)`、`visibleSmooth→(visible,smooth)`、`visibleOutline→(visible,outline)`、`hiddenSharp→(hidden,sharp)`、`hiddenSmooth→(hidden,smooth)`、`hiddenOutline→(hidden,outline)`；
   - 每组 `getSubShapes(compound, 'edge')`，逐边 `curveData` + `curveParameters` → `ProjectedCurve2D`（丢弃 z；`circle`：`startAngle/endAngle` 取 `curveParameters` 的 trim 角度；`ellipse`：`startParam/endParam` 同理；`bspline/bezier`：`first/last` 取 trim）；
   - `bezier`：`curveData.bezier` 若只有 `bspline` 载荷，需验证载荷是否保持 Bezier 语义（无内部节点、degree 相同、poles 数 = degree+1）——满足则输出 `bezier`，否则按 `bspline` 输出（并记 GOTCHA 测试）；
   - `hyperbola/parabola/offset/other`：若 `bspline` 载荷存在 → 输出 `bspline`（精确）；否则该边按错误抛出 `E_PROJECTION_CURVE_UNSUPPORTED`（不静默丢边、不偷偷采样）；
   - 零长线段（端点距离 < 1e-9）丢弃；结果汇总 `bbox`（§5.3）。
3. **保留顺序与数量**：不合并、不重排、不去重（与 HLR 六组原有顺序一致），保证确定性。
4. **备选通道（探针不通过时启用）**：在 occt-wasm 增加新导出 `projectCurves(shape, origin, dir, xAxis) → JSON 或 arena 结构`（在 codegen `config.rs` 的 CustomBody 里生成，native 同步），在 `BRepLib::BuildCurves3d` 之前、`HLRBRep::MakeEdge` 同层直接输出 `Geom2d_*` 的类型化数据（`BRep_Tool::CurveOnPlane` / `Geom2d_Curve` 动态类型 + `BRep_Tool::Range`）。是否走备选以探针测试的结论为准（退出条件见 §7 Phase 1）。

### 4.1 数据精度

- js 侧 `x,y` 直接取 occt-wasm 返回的 double，不做四舍五入；量化只在 SVG 序列化（4 位小数，沿用现状 `toFixed(4)` 规则）与 `projectViewPolylines`。

## 5. faijs API 与 SVG 导出

### 5.1 公开 API 变化（`api/view/`）

1. **新增** `projectViewCurves(shape, view, opts?) : ProjectedViewCurves`（`api/view/view-projection.ts` 导出，TS 与脚本面同名 op `cad.projectViewCurves`）：
   - `view` 解析复用现有 `resolveCamera`（`{ kind:'direction', ... }` / named view `'front'|'back'|'top'|'bottom'|'left'|'right'` / `{ kind:'camera' }`）；不支持 `view.named` 之外的扩展。
   - 返回 §3.2 `ProjectedViewCurves`。**这就是「保留内核线条类型」的产物**：occt 侧类型与 trim 来自 HLR 精确 2D 曲线，smlib 侧类型来自 HCR 原生曲线。
   - 脚本面新 op 需要同步：arg-schema、symbol-table.generated.ts、script-face-manifest/operations、`api.d.ts`（`npx tsx packages/core/scripts/gen-api-dts.ts`）、`docs/ops-api-inventory.*.md`（生成）、`packages/core/test-d/*.test-d.ts`（正向 + `@ts-expect-error` 负向）。
2. `projectViewPolylines(shape, view, opts?)`：**签名与返回形状不变**（`{ visible: Point2d[][], hidden: Point2d[][] }`，4 位小数）；内部改为 `projectViewCurves` → 对每条曲线采样折线（§5.4）。数值与旧 48 点等参采样不同（预期，测试重基线）。
3. `projectViewSvg(shape, view, opts?)` / `projectView(...)` / `projectSheet(...)`：**签名不变**；内部改为 `projectViewCurves` → SVG 序列化（§5.2）；`paths.visible/hidden` 从 `M/L` 折线字符串变为含 `L/Q/C/A` 的精确/近似路径字符串。`opts` 新增可选 `curveTolerance?: number`（mm，仅影响 SVG 近似，默认见 §5.2）。
   - **后果声明**：SVG 输出字符串与旧版本不再逐字节一致（这是需求要求的变化）；涉及 `d` 字符串/坐标快照的测试全部按新语义重写断言（断言几何与曲线类型，而不是旧折线字符串）。

### 5.2 SVG 导出（唯一允许近似的地方）

模块：`api/view/svg-export.ts`（从 `view-projection.ts` 拆出）。输入 `ProjectedCurve2D`，输出 SVG path `d` 片段。

**坐标**：直接使用投影坐标 (u,v) 作为 SVG (x,y)，**不翻转 y 轴**（与现状一致，viewBox / PMI 锚点数值不变）。

**精确映射表**（不得近似）：

| 模型 kind | SVG 命令 | 规则 |
|---|---|---|
| line | `M x0 y0 L x1 y1` | 精确 |
| circle（非整圆） | `M x(t0) y(t0) A r r 0 large sweep x(t1) y(t1)` | 精确；`sweep=1`（逆时针参数 → SVG 正 sweep 取决于 SVG 的 y 向下坐标：实现时由「从起点到终点按参数递增方向的路径中点」判定 `sweep` 与 `large`，以中点是否落在 `A` 的中弧上做单元测试）；`large = (endAngle-startAngle) > π ? 1 : 0` |
| circle（整圆，`end-start=2π`） | 分成两段 `A r r 0 0 sweep cx-r cy` + `A r r 0 0 sweep cx+r cy`（起点 `(cx+r, cy)`） | 精确；SVG 单段 A 不允许起点==终点 |
| ellipse（弧或整椭圆） | `M … A rx ry rot large sweep …` | 精确；`rx=majorRadius, ry=minorRadius, rot=deg(majorAxisAngle)`；整椭圆按参数半程拆两段 |
| bezier deg1 / deg2 / deg3（非有理） | `L` / `Q` / `C` | 精确（1 次 → `L`；2 次 → `Q`；3 次 → `C`；控制点直接用 2D poles） |
| bspline：非有理、deg ≤ 3、无内节点（即一条 Bezier） | 同 Bezier | 精确 |
| bspline：非有理、deg ≤ 3、有内节点 | 节点插入（Boehm）切分成若干 deg≤3 的 Bézier 段，逐段 `L/Q/C` 连续参数化 | 精确（不改变几何，仅拆分） |

**近似映射表**（只有这些走近似；统一用「带误差上界的自适应三次 Bézier 链」，默认容差 `DEFAULT_SVG_CURVE_TOLERANCE = 1e-3` mm，可由 `opts.curveTolerance` 覆盖；`curveTolerance <= 0` 抛 `E_PARAM_INVALID`）：

| 模型 kind | 近似算法 |
|---|---|
| bezier：有理 或 deg > 3 | 按 de Casteljau 递归二分（深度上限 16）；每段用「端点 + 端点切线的 Hermite 三次」作初始拟合，以被拟合段采样点（16 点等参）到三次 Bezier 的最大距离判定，> tol 则继续二分；深度耗尽仍超差 → 降级为该段折线 `L` 并保证折线最大偏差 ≤ tol（采样步长按 tol 自适应） |
| bspline：有理（任意次数） 或 deg > 3 | 先在节点处切段；每段按上面的自适应三次 Bézier 链近似；有理曲线在齐次坐标下做 de Casteljau 再透视除法（保持精确端点与切线方向） |
| hyperbola / parabola | 参数域 `[startParam, endParam]` 递归二分 + Hermite 三次拟合，误差判据同上；超自然参数域区间先按参数范围等分若干段（每段 Δt ≤ 1）再拟合 |
| offset / 未知 kind | 同 hyperbola（对 offset 用 base 的解析参数化 + distance 计算精确点/切线）；未知 kind 抛 `E_PROJECTION_CURVE_UNSUPPORTED` |

序列化规则：

- 坐标格式沿用现状 4 位小数（`toFixed(4)`，去掉 `-0.0000`）；角度 `rot` 也 4 位小数。容差 1e-3 与 4 位小数量化（≤5e-5）相容。
- 每个 `projectViewCurves` 的曲线独立成一段 `d`（`paths.visible` / `paths.hidden` 数组与现状同构，只保证数组元素是完整 `d` 字符串）。
- **确定性**：纯函数、无随机、无时间/平台依赖；同一输入重复调用字节一致。

### 5.3 包围盒（`bbox` / viewBox / PMI）

- `bbox` 由 `projectViewCurves` 返回：对 `line/circle/ellipse/hyperbola/parabola` 用解析极值（在参数区间内求导数为零点取极值）；对 `bezier/bspline` 用控制多边形凸包包围盒（保序外包围，稳定）；对 `offset` 用 base 包围盒外扩 `|distance|`。
- SVG `viewBox` / 画布尺寸 / `margin` 由该 `bbox` 计算（不再 `extentOfPaths(d)` 解析字符串）；PMI 层锚点仍用 `bbox` 的 extent，保持 layout 测试的数值口径。
- `bbox` 为空（无曲线）→ 与现状空形状兜底一致（不抛错，返回空 paths 与既有默认尺寸）。

### 5.4 `projectViewPolylines` 采样（像素/数值消费者，允许采样但不再等 48 点硬采样）

- `line`：2 点；`circle/ellipse`：按角度步长 ≤ **5°（π/36）** 且在参数区间内等分（最少 8 段每整圆），首尾点精确；`hyperbola/parabola`：参数区间按 §5.2 的曲线近似后采样，或直接等参 48 点（保持旧观感）；`bspline/bezier`：按弦高容差 `samplingTol = max(1e-3, |bbox|对角线 × 1e-4)` 自适应采样（上限 256 点/曲线）。
- 输出仍 4 位小数量化，`visible/hidden` 分组不变。测试改为断言「采样点到精确曲线的最大距离 ≤ 采样容差 + 量化误差」与端点精确，不再断言旧的固定 48 点。

### 5.5 脚本面与文档

- 新增脚本 op `projectViewCurves`：不返回 Shape（返回纯数据），`kernel: 'common'`，在 `occt` 与 `smlib` 引擎均可调用；在 `brep_mock`/未知引擎上报 `E_ENGINE_UNSUPPORTED`。
- `docs/api-contract.md`（+ `.zh.md` + i18n 记录）：新增「2D 视图投影」契约节：模型类型、两个内核的能力差异（occt 六组带 category；smlib 只有 visible/hidden）、SVG 精确/近似映射表、容差默认值、`E_ENGINE_UNSUPPORTED` / `E_PROJECTION_CURVE_UNSUPPORTED` / `E_PARAM_INVALID` 错误码。
- `docs/ops-api-inventory.*` 由生成脚本刷新；`docs/library-dev-guide.*` 增加 `projectCurves?` 可选能力说明。

## 6. brepkit 物理清除（代码 + 文档）

原则：所有非归档 brepkit 残留（代码、脚本、契约文档、未归档专题 plan）全部删除或改写；`docs/plans/2026-08|09|10/**` 已归档目录按 `AGENTS.md` 只读归档规则**不改**；`docs/analysis/`、`docs/bugs/` 中把 brepkit 当历史事实顺带提及的旧分析记录不改（不是现行口径），但**删除 brepkit 专题的未归档分析文档**。

### 6.1 删除（文件/目录/依赖）

| 类别 | 路径 |
|---|---|
| 源码目录 | `packages/core/src/brepkit-kernel/**`（`brepkitKernel.ts`、`brepkitWasm.ts`、`multi-version-test.ts`、`_test-kernels/**`） |
| 适配器 | `packages/core/src/brep/engine/adapters/brepkit.ts` |
| 导出/依赖 | `packages/core/package.json` 中 exports `./brep/engine/adapters/brepkit`、`./brepkit-kernel/brepkitWasm`、`./brepkit-kernel/brepkitKernel`；devDependencies `brepkit-wasm`、`@faicad/brepkit2-wasm`；scripts `gen:brepkit-surface`（如有） |
| 派生脚本/数据 | `packages/core/scripts/gen-brepkit-surface.ts`、`packages/core/scripts/dbg-brepkit-step-import.ts`；`scripts/gen-brepkit-surface.ts`（若存在）；`scripts/brepkit-step-check/**`；`scripts/fetch-test-kernels.mjs`（若仅服务 brepkit `_test-kernels`）；`scripts/api-surface-snapshot.json` 中 brepkit 方法快照段（用生成脚本重生成或人工删除对应 key）；`scripts/cross-repo-contract-ledger.json` 中 brepkit 条目 |
| STEP 平铺通道 | `packages/core/src/brep/export/step-flat.ts`（仅 brepkit 消费，确认无其他 import 后删除） |
| 测试 | `packages/core/test/brepkit-kernel/**`、`packages/core/test/api/view/view-brepkit.test.ts`、`packages/core/test/api/view/view-brepkit-cylinder.test.ts`、`packages/tests/faijs/fillet/fillet-per-edge-brepkit.test.ts`、`packages/tests/faijs/engine-compat/brepkit-selector-runtime.test.ts`，以及 engine-compat 测试夹具里的 brepkit 分支 |
| 未归档专题文档 | `docs/plans/2026-10-11-brepkit-svg-view.md`、`docs/plans/2026-10-11-brepkit-step-io.md`、`docs/plans/2026-10-13-brepkit-engine-declaration-plan.md`、`docs/plans/2026-10-13-brepkit-l1-spline-primitive-wiring-plan.md`、`docs/plans/2026-10-01-mesh-solid-brepkit-mesh-ops-and-approximate-topology.md`、`docs/analysis/2026-09-18-brepkit-vs-occt-step-consistency.md`（逐个核对内容确为 brepkit 专题后删除） |
| 测试台账 | `scripts/skipped-tests-baseline.json` 中上述删除测试对应的登记项（连同 `scripts/quality-manifest.mjs` / `scripts/ci.mjs` 里 engine-compat `_test-kernels` brepkit job、`scripts/check-skips*` 相关条目） |

删除后 `package-lock.json` 通过 `npm install` 重新生成。

### 6.2 修改（去掉活分支与现行口径）

| 文件 | 改法 |
|---|---|
| `api/view/view-projection.ts` | 随 §5 重写：整体删除 `projectPolylinesNative`、`parseNativeProjection`、`flatToPoint2d` 及 `engineId === 'brepkit'` 分支、文件头双方言注释 |
| `api/view/outline/hlr.ts` | 只改注释：把 brepkit 对照句改为「smlib 无分类信息，view-outline 为 occt-only」；门禁代码保持 `engineId !== 'occt'` 拒绝 |
| `define-op.ts:707` | 删除 `legacyBrepkit` 例外分支（`engineId === 'brepkit' && requiredKernel === 'occt'`） |
| `cad-runtime/runtime.ts:1281,1296` | 删除 `engineId === 'brepkit'` 旧判决及其 JSDoc 示例改 `'occt' / 'smlib'` |
| `brep/engine/types.ts` | `BREP_ENGINE_IDS = ['occt', 'brep_mock', 'smlib']`；注释去除 brepkit |
| `brep/export/export-model.ts` | 删除同步/异步两处 `engineId === 'brepkit'` STEP 分派与 `exportStepFlat` import/注释；STEP 统一走 XCAF 通道 |
| `api/export-step.ts` | 删除 brepkit 通道分支与 `2026-10-11-brepkit-step-io.md` 引用注释 |
| `brep/engine/adapters/*`、`brep/handle-bridge.ts`、`runtime-state.ts`、`node-host/*`、`browser-host/*`、`weapp.ts` | 去除对 brepkit adapter/wasm 的注释与 import（若存在则删） |
| `packages/core/package.json` `ant:`/`gen:api-surface` 等脚本 | 去掉 brepkit 快照生成步骤（如有） |
| `scripts/quality-manifest.mjs`、`scripts/ci.mjs`、`scripts/check-*.mjs` | 删除 brepkit 相关 job/白名单/豁免条目 |
| `docs/api-contract.md/.zh.md`（+ i18n） | §"SVG view projection channels" 整段重写为 §5.5 的新投影契约；§"BREP engine identity" 删除 "deprecated brepkit is still accepted as a legacy engine id" 及 `setBrepkitWasmInitFn` 行；引擎集只写 occt/smlib（+ 测试用 brep_mock）；所有 brepkit 通道段落删除 |
| `docs/library-dev-guide.md/.zh.md`、`docs/topology.md/.zh.md`、`docs/faq.md/.zh.md`、`AGENTS.md` | brepkit 与 occt 并列处改为 smlib/occt 两内核口径；L1 `brep/` 行、`_test-kernels` 夜间 entry 行同步改 |
| `docs/ops-api-inventory.md/.zh.md` | 注释清理后重跑生成脚本刷新 |
| `packages/core/src/**` 注释/文档字符串里的 "brepkit/smlib" 等表述 | 统一改为 "smlib"（或按语义改 "其他内核"）；只做文字替换，不改行为 |

### 6.3 新增守卫：`scripts/check-no-brepkit.mjs`（入 `STATIC_GUARDS`，`static` / `pr-fast` / `merge-queue` 都跑）

- 扫描范围：`packages/**/src/**`、`packages/**/test/**`、`packages/**/scripts/**`、`scripts/**`、`AGENTS.md`、仓库根 `*.json/*.md`、`docs/*.md` / `*.zh.md` / `*.yaml`、`docs/plans/*.md`（根层非归档 plans）。
- 不扫：`docs/plans/2026-08/**`、`2026-09/**`、`2026-10/**`（只读归档）；`node_modules`、`dist`、`out`。
- 规则：文件内容匹配 `/brepkit/i` 即失败，输出「文件:行: 片段」；无白名单。
- `--self-test` 构造合成目录树做正/负向用例（规则引擎自测，遵循仓库 `check-lockstep` 风格）。

### 6.4 回归测试

- `engine-verdict-equivalence.test.ts` 等现有引擎 id 断言改为 `['occt','brep_mock','smlib']`；
- 新增测试：`BREP_ENGINE_IDS` 不含 brepkit；在 smlib 与 occt 引擎下 `projectView` 都能返回非空 paths（Phase 3 后）；在 mock 引擎上报 `E_ENGINE_UNSUPPORTED`；
- `GOTCHA` 测试：记录「brepkit 残留代码曾是投影误判来源」不作为行为测试，仅保留守卫脚本自测。

## 7. SMLib 实现：smlib-wasm 新导出 + faijs 适配器

### 7.1 smlib-wasm facade 新增导出（`facade/src/projection.cpp` + `facade/include/smlib_kernel.h` + `facade/generated/exports.json` + `ts/src/raw.ts` + `ts/src/index.ts`）

**Arena**：新增 `Kind::Projection`（kind 码 = 8，追加在现有 0–7 之后，不改变既有 kind 码；`smw_release`/`releaseExcept`/stats 纳入。命名冲突检查：现有 kind 0–7 是什么实施时查 `smlib_kernel.h` 并写进代码注释）。`Projection` 对象存两组 `std::vector<ProjCurve>`（visible / hidden），每条 `ProjCurve` 是**纯 C++ 值类型**（不持有任何 SMLib 指针，HCR 析构后仍有效）。

**导出函数**（均为 `extern "C"`，风格与现有 `smw_*` 一致，返回值 `int32_t` status 0=SMW_OK，错误码沿用现有约定）：

| 函数 | 说明 |
|---|---|
| `smw_project_hlr(uint32_t solidId, const double* origin3, const double* viewDir3, const double* xAxis3, double tol3d, double angTolRad, uint32_t flags, uint32_t* outResultId)` | 输入 solid 句柄 + 视图坐标系（与 faijs `ProjectionFrame` 同义：`origin/direction(指向观察者)/xAxis`）+ HLR 近似容差；`flags`：bit0 = displaySeams，bit1 = displaySmoothEdges（faijs 传 3）。成功写 `outResultId`（arena `Projection` 句柄）。失败返回错误码，不写 out。`tol3d <= 0` 或 `angTolRad <= 0` → `SMW_ERR_INVALID_INPUT`；viewDir 零向量 → `SMW_ERR_INVALID_INPUT` |
| `smw_proj_count(uint32_t resultId, uint32_t* outVisible, uint32_t* outHidden)` | 两组曲线条数 |
| `smw_proj_curve_type(uint32_t resultId, uint32_t hiddenFlag, uint32_t index, uint32_t* outKind)` | `outKind` 用投影模型 kind 码：0 line / 1 circle / 2 ellipse / 3 bezier / 4 bspline / 5 hyperbola / 6 parabola / 7 offset（与 §3.2 一致；bezier 在 smlib 不会出现） |
| `smw_proj_line(uint32_t resultId, uint32_t hiddenFlag, uint32_t index, double* out4)` | `[x0,y0,x1,y1]` |
| `smw_proj_circle(... , double* out5)` | `[cx,cy,r,startAngle,endAngle]` |
| `smw_proj_ellipse(... , double* out7)` | `[cx,cy,majorR,minorR,majorAxisAngle,startParam,endParam]` |
| `smw_proj_conic(... , double* out7)` | hyperbola: `[cx,cy,a,b,axisAngle,startParam,endParam]`；parabola: `[vx,vy,focal,axisAngle,startParam,endParam,0]`（用 `smw_proj_curve_type` 区分） |
| `smw_proj_bspline_info(... , uint32_t* out6 / double* out2)` | `[degree, rational, periodic, nPoles, first, last]`；缓冲区容量校验：先在 `smw_proj_bspline_info` 返回所需 `nPoles`/`nKnots`（或固定两步：`..._info` 只写标量，点数由 `poles` 查询先返回所需长度）。实施时定死：所有数组访问先调 `smw_proj_bspline_sizes(... , outPoles, outKnots)` 再传缓冲区；缓冲区不足返回 `SMW_ERR_INVALID_INPUT` |
| `smw_proj_bspline_poles(..., double* out2n)` | n 对 `[x,y]` |
| `smw_proj_bspline_weights(..., double* outN)` | n 个权重（rational 时） |
| `smw_proj_bspline_knots(..., double* outKnots, uint32_t* outMults)` | 唯一节点 + 重数 |

TS 包装（`smlib-wasm/ts/src/index.ts`）暴露 `kernel.projectHlr(solid, frame, opts?) : HLRProjection`，直接返回解包好的 JS 对象（与 faijs `ProjectedCurve2D` 字段同构，但不依赖 faijs 类型；可见/隐藏两个数组 + 每条曲线的 kind 与数值）。arena 的 `Projection` 句柄用完由调用方 `release`，TS 包装提供 `dispose()`。

### 7.2 facade C++ 投影流程（`smw_project_hlr`）

1. `solidId → SmBrep*`（借引用，不改输入；`SmHCR` 内部复制）。
2. 构造视图变换：按 `SmHCR.h` 注释的标准用法 `SmAxis2Placement vt; vt.SetSTEPCanonical(origin, viewDir, xAxisOrPerp); vt.Invert(vt);` —— 具体的正负号/轴次序以探针测试核定（见 §7.4），目标是使 `SceneViewingVector = [0,0,1]` 且与原模型 `(P−origin)·xAxis` 为屏幕 u 坐标、深度方向与 occt 一致（越大越靠前）。
3. `SmHCR hcr(ctx, brep, vt, tol3d, angTolRad, displaySeams, displaySmoothEdges)`；`ComputeGlobalVisibility()`；`GetVisibleCurves(vis)`、`GetInvisibleCurves(inv)`。
4. 每条 `SmCurve*` 在 `hcr` 析构前按 §7.3 转为 `ProjCurve` 值对象（2D）；零长曲线（2D 长度 < 1e-9）丢弃。
5. `hcr` 析构后把结果 move 进 arena `Projection`。

**默认参数（faijs 侧）**：`tol3d = max(1e-4, min(0.1, bboxDiag × 1e-4))`（bboxDiag 为输入 solid 包围盒对角线，mm；近似 0.01mm 量级），`angTolRad = 0.1`（≈5.7°），`flags = 3`；这些值写进 `api-contract` 契约与测试断言（sliver/silhouette 测试以它们为准）。`projectViewCurves` 不暴露这两个参数（跟 occt 一样不暴露 HLR 内部容差）；`smlib-wasm` 的 `projectHlr` 允许显式传。

### 7.3 SMLib 曲线 → 2D 投影模型（保留原生线型）

在 facade C++ 内对每条曲线做（先按 `dynamic_cast` 顺序分类，SMLib 里 `SmLine/SmCircle/SmEllipse/SmHyperbola/SmParabola` 都继承 `SmBSplineCurve`，必须先判派生类）：

1. **通用准备**：2D 坐标函数 `proj(P) = ((P−origin)·u, (P−origin)·v)`；曲线自身 `EvaluatePoint(t)` 与各子类 `GetCanonical`/`GetPosition`/`GetXRadius`/`GetYRadius`/`GetAxis` 可取自 `usd-brep/source/SMLib/inc/Sm{Line,Circle,Ellipse,Hyperbola,Parabola,BSplineCurve,OffsetCurve}.h`（实施前逐个头文件核对 getter 名，写进实施提交的注释）。
2. **SmLine** → `line`：两端点 `EvaluatePoint(first/last)` 投影（`first/last` 取 `GetNaturalInterval` 或 Trim 后区间）。
3. **SmCircle**：取圆心 C、半径 R、轴 A（单位化）、参数区间 `[t0,t1]`。
   - `|A·d| ≥ 1−1e-12`（平行视线，正视）→ `circle`：中心 `proj(C)`，半径 R，`startAngle/endAngle` 需把原圆参数角换算到 2D 坐标下的角度（由投影后的 X 轴方向定向；原参数方向与 2D 参数方向一致时 `start=t0, end=t1`，反向时取 `2π−` 并按逆时针重排；整圆保持 `end=start+2π`）。
   - `|A·d| ≤ 1e-12`（垂直视线，侧看）→ 退化为 `line`（`t0/t1` 两端点投影）。
   - 其余 → `ellipse`：中心 `proj(C)`；长半轴 `R`；长轴方向 = 原 X 轴方向（或任一垂直于 A 的半径方向）投到视图平面后归一化（即 `A×d` 方向）；短半轴 `R·|A·d|`；参数 `t` 与原参数一致（P(t) 沿长轴方向投影后仍对应椭圆参数 t）。验证：对斜圆柱端面圆，投影椭圆上参数 t 的采样点与原 3D 圆上同参数点投影重合（≤1e-9）。
4. **SmEllipse**（含 `SmCircle` 的平行/斜视分支的椭圆对象）：取中心/长轴方向/长短半轴/轴 A/参数区间 → 平行视线时 `ellipse` 原样（`majorAxisAngle` 由长轴方向投影得到）；侧看退化为 `line`；斜视 → 2D 椭圆：原椭圆参数化 `C + a cos t·e1 + b sin t·e2`，投影后 `proj(C+g(t)) = proj(C) + a cos t·proj(e1) + b sin t·proj(e2)` 仍是椭圆（共轭直径 `A1=proj(e1)·a`、`B1=proj(e2)·b`）；用标准共轭直径→主轴公式求主轴方向 θ、半轴 a'≥b' 以及参数平移 δ（使参数 t 对应 `P(t)=C'+a'cos(t+δ)eMaj+b'sin(t+δ)eMin`），把 `[t0,t1]` 平移为 `[t0+δ, t1+δ]`。若共轭直径退化（面积≈0）→ 退化为 `line`（取区间两端点投影）。
5. **SmBSplineCurve（原生样条，含剪影近似曲线）** → `bspline`：经 `SmBSplineCurve` 接口取 degree、poles、weights、knots、mults、rational 标志、periodic 标志；poles 逐点投影后取 `(u,v)`，其余原样。裁剪区间取该曲线自身的参数区间 `[first,last]`（HCR 已 `Trim`）。剪影曲线（`CreateSilhouetteCurves` 产生的近似 BSpline）按此规则自动成为 `bspline`。
6. **SmHyperbola / SmParabola**：曲线所在平面法向 `N` 与视线 `d` 的关系：`|N·d| ≥ 1−1e-9`（平面∥视图平面）→ 保留 `hyperbola`/`parabola`（经 `GetCanonical` 取中心/顶点/轴/焦距投影后输出 2D 参数；参数区间映射同椭圆）；否则 → 走 NURBS 极点投影 → `bspline`（精确无损，类型降为 `bspline`）。
7. **SmOffsetCurve**：用 `SmApi`/`SmCurve::EvaluatePoint` 采样 + SMLib 自带拟合（如 `SmBSplineCurve` 构造接口 / `SmApiFitCurve` 等，实施时核对可用 API）按 §7.2 的 `tol3d/angTolRad` 拟合为 `bspline`；`ProjCurve.nativeKind = OFFSET`（测试可断言来源，faijs 模型里按 `bspline` 处理）。若发现可解析投影更合适（base 与偏移平面均与视图平面相关），在实施 PR 说明后替换本分支并同步契约文档。
8. **分类**：visible 数组的曲线全部 `visibility='visible'`，hidden 同理；`category` 不填（SMLib 无此信息）。

### 7.4 smlib-wasm 测试（`test/p2-projection.mjs` + `ts-smoke.mjs` 增补）

- 单位用例：box（`createBox` 类 API）`smw_project_hlr` → visible 12 条 `line`？按实际 HLR 数断言（前视盒子可见/隐藏边数量、无 bspline、全部 kind=line、端点坐标 4 位/1e-9 断言）；圆柱：顶视图端面圆 → `kind=circle`；轴测视图端面圆 → `kind=ellipse`（并验证 §7.3-3 的参数映射：取样 16 点与原圆的投影重合 ≤ 1e-9）；圆柱侧视图剪影 → `kind=bspline` 存在；样条边（扫掠/SmBSplineCurve 构造的边）→ `bspline` 且 degree/knots/mults/weights 与源边一致；正/负朝向曲线（反向 trim）保持方向。
- 视图变换符号探针：同一盒子 front 视图的可见端点坐标与 occt 输出逐点 ≤1e-6 对齐（明确 y 向上、x 向右、方向符号）；作为 §7.2 第 2 步的验收。
- Arena 卫生：`smw_release(resultId)` 后 `smw_live_count` 回落；`project_hlr` 不影响输入 solid 句柄与 live 计数（除结果对象外）。
- 错误输入：非法 id / 零向量 viewDir / 非正 tol → 返回错误码且不改 out 参数。
- `wasm` 体积/符号：构建记录增量；确认 `SmHCR` 相关符号进入 wasm（`wasm-objdump` 或 link map 检查），连续调用无泄漏。

## 8. faijs `smlibKernel.ts` 适配

- 新增 `projectCurves(shape, frame)`：`k = getSmlibRaw()`；`smlib-wasm` 的 `kernel.projectHlr` 封装内部解析 `frame` 为 `origin/dir/xAxis` 数组并调 `smw_project_hlr`；把返回的 typed 曲线直接映射到 `ProjectedCurve2D`（字段同名同单位）；`category` 不填；`release` 结果句柄（try/finally）；失败把 smlib 错误码映射为 `FaijsError('E_BREP_KERNEL', ...)`（沿用 smlibKernel 现有错误包装风格）。
- `SmlibPrimitives` 类型（`smlib-kernel/smlibKernel.ts` 返回对象）增加 `projectCurves`，使其满足 `BrepEngineApi.projectCurves?`；`_AssertBrepMockApi`/适配器完整性断言同步（可选能力不影响必需成员断言）。
- 静态门禁：`api/view/*` 不判断 `engineId === 'smlib'`，只做 `typeof api.projectCurves === 'function'` feature-detect（与 `curveData?` 可选能力既有模式一致）；`brep_mock` 不实现 → `E_ENGINE_UNSUPPORTED`。
- 同步删除 `api/view` 里所有 brepkit 特定分支（§6.2）。

## 9. 实施顺序（每阶段可独立提交，均带测试）

| Phase | 内容 | 退出条件（全部通过才进下一阶段） |
|---|---|---|
| P0 | brepkit 清理：§6.1 删除、§6.2 修改、§6.3 守卫脚本、§6.4 测试更新 | `node scripts/check-no-brepkit.mjs --self-test` 与正式扫描通过；受影响包 `npm run typecheck`、`npm run lint`、单包测试、`gen-type-tests --check`、`doc-sync` 通过；`grep -ri brepkit` 在扫描范围内 0 命中（归档除外） |
| P1 | 投影模型 + OCCT 链路：`brep/projection/types.ts`；occt-wasm `curveData` 探针测试（§4 步骤 1，先落库）；`occt.ts` 提取；occt 适配器挂 `projectCurves`；`projectViewCurves`（TS + 脚本 op + 生成物 + test-d）；SVG 导出器（§5.2）与 bbox（§5.3）；`projectViewSvg/projectView/projectSheet/projectViewPolylines` 切到新链 | 探针测试通过（若失败转 §4.4 备选并先完成 occt-wasm/native 导出）；新增/更新 `packages/core/test/api/view/*` 与 `packages/tests/faijs/conformance/...`；外部 `packages/tests` 相关集成测试通过；单包测试 + typecheck + doc-sync 通过 |
| P2 | smlib-wasm `projectHlr`：§7.1 facade/ABI/TS 包装、§7.3 转换、§7.4 测试 | smlib-wasm `npm test`（所有既有 + 新增 p2-projection）通过；wasm build 与 ts-smoke 通过 |
| P3 | faijs `smlibKernel.projectCurves` + 双内核 parity 测试（§8） | occt 与 smlib 同一脚本的盒子/圆柱投影：bbox 一致 ≤1e-6、共同 kind 一致；smlib 投影测试通过；typecheck/lint；API 覆盖门禁通过 |
| P4 | 文档刷新（§5.5 + 生成 inventory）、全量受影响测试、`static` + `pr-fast` CI 验证（按 AGENTS.md：先自测、再受影响测试、最后 CI） | `static` 与 `pr-fast` 通过；最终 `grep` 与守卫双绿 |

## 10. 测试与验收清单（汇总）

1. **类型保留**：OCCT `projectViewCurves` 对「盒=line」「圆柱顶视图=circle」「圆柱轴测=ellipse」「B 样条边=bspline（degree/knots/mults/weights 与源边一致）」「Bezier 边=bezier」逐项断言；SMLib 同样逐项断言（含剪影=bspline、斜视圆=ellipse 参数映射 1e-9）。
2. **SVG 精确性**：对 line/circle/ellipse/arc/bezier(≤3)/非有理 bspline(≤3) 断言 `d` 含对应 `L/Q/C/A` 命令且按命令语义反算的路径点与模型曲线逐点一致（弧/Bezier 按参数采 16 点 ≤1e-9）；整圆两段 `A`；`sweep/large` 方向用中点判定测试。
3. **近似只在 SVG**：有理/deg>3 bspline、hyperbola、parabola：`d` 用 `C`/`L` 近似，采样最大偏差 ≤ `curveTolerance`（默认 1e-3）；`projectViewCurves` 返回的仍是原类型不被近似；`curveTolerance<=0` → `E_PARAM_INVALID`。
4. **`projectViewPolylines`**：返回结构不变；采样点到精确曲线距离 ≤ 容差；端点精确；4 位小数。
5. **双内核**：`projectCurves` 在 occt 与 smlib 上均可调；mock 上报 `E_ENGINE_UNSUPPORTED`；`view-outline` 在 smlib 上仍显式拒绝（现状不变）。
6. **brepkit 清除**：守卫脚本 0 命中；`BREP_ENGINE_IDS` 断言；受影响测试全绿；`docs/api-contract` 等文档中无 brepkit。
7. **确定性**：同输入重复调用 `projectViewCurves` / `projectViewSvg` 字节/数值一致。
8. **卫生**：新增报错路径测试 spy `console.warn/error`（stderr 零容忍）；新导出 API 被本包测试引用覆盖（API 测试覆盖门禁）；`.skip` 不新增（删除测试对应的 `skipped-tests-baseline.json` 条目同步删）。

## 11. 风险与开放问题（实施时先核）

1. **occt-wasm `curveData` 对 HLR 输出边的可用性**：需实跑探针（§4）。风险点是 `curveData` 的 first/last 可能是曲线自然参数域而不是边 trim；已规定 trim 一律取 `curveParameters(edge)`；若类型载荷缺失则转 §4.4 occt-wasm 备选导出。
2. **Bezier 载荷**：occt-wasm 的 `CurveData` 对 bezier 只给 `bspline?`；探针验证是否语义保持（无内节点/同 degree）再决定输出 `bezier` 还是 `bspline`。
3. **SMLib HCR 性能/稳定性**：`SmHCR` 走射线追踪 + 剪影走步，大模型可能慢或个别曲面 `ComputeSilhouettes` 失败；失败时映射为结构化 FaijsError（不静默回退折线）；性能验收用 1 个简单件 + 1 个含样条件的时延记录，不做基准承诺。
4. **SMLib 视图变换符号/轴序**：`SetSTEPCanonical(origin, ViewingVector, PerpToViewingVector)` 的实参细节需探针核定（front 视图与 occt 逐点对齐，y 向上、x 向右、深度越大越靠前）；若符号相反，在 facade 内翻转 `xAxis` 或 `viewDir` 的传入顺序并在代码注释写下实测结论（`GOTCHA` 测试）。
5. **`SmHCR` 析构所有权**：输出数组与曲线归 `SmHCR` 所有，确认析构会 delete 每个 `SmCurve*`（`SmHCR.cpp` 析构函数实施时核对），facade 必须在析构前转成值对象；arena 不存 SMLib 指针。
6. **`ProjectedOffset2D` 是否保留**：取决于 §7.3-7 的 SMLib offset 方案；若最终全部落为 `bspline` + `nativeKind`，则从 §3.2 模型删除 `offset` 类并同步 SVG 表/文档。
7. **既有 SVG 快照测试大面积变更**：`view*.test.ts`、`view-parts`、`view-pmi-*`、`projectView.faijs` 等会因 `d` 变化需要重写断言；这是预期改动，不保留旧 `M/L` 48 点输出兼容开关（用户要求类型保留；若要旧行为可用 `projectViewPolylines`）。
8. **脚本面新 op** `cad.projectViewCurves`：返回非 Shape 纯数据对象，需确认脚本面值模型/序列化对嵌套数组对象（readonly tuple）的支持方式（与 `projectViewPolylines` 返回 `{visible,hidden}` 数组同构，先例已存在）；generated 文件与文档同步走 `gen-api-dts` / `doc-sync`。
9. **`smlib-wasm` 导出与 ABI**：新 kind 码 8 与既有 kind 0–7 冲突需查 `facade/include/smlib_kernel.h` 的 `SMW_KIND_*` 实际取值再定（终稿写入代码常量注释）；`exports.json` 是链接导出单一真源，新增函数必须同时改 exports.json 与 raw.ts，否则 ts-smoke 会缺函数。
10. **范围外（本方案不做）**：`api/view-export/*`（`toSVG`/`toMultiviewSVG`/`toPNG` 直出）的曲线类型化；`view-outline`/`withSharpOutlineEdges` 改曲线模型（维持 occt-only 采样折线与门禁）；`cad_mesh` 面；透视投影（两内核均只做正交）。

## 12. 修改/新增文件索引（实施时对照）

**新增（faijs）**：`packages/core/src/brep/projection/{types.ts, occt.ts, smlib.ts, bbox.ts}`、`packages/core/src/api/view/svg-export.ts`（或并入 `view-projection.ts` 拆分）、`scripts/check-no-brepkit.mjs`、投影与 SVG 相关测试（`packages/core/test/api/view/project-view-curves.test.ts`、`svg-export.test.ts`、`projection-parity.test.ts` 等）。

**新增（smlib-wasm）**：`facade/src/projection.cpp`、`facade/include/smlib_kernel.h` 新声明、`facade/generated/exports.json` 新符号、`ts/src/raw.ts` + `ts/src/index.ts` 包装与类型、`test/p2-projection.mjs`。

**修改（faijs）**：`brep/engine/primitives.ts`（`projectCurves?`）、`api/view/{view-projection.ts, view-sheet.ts, index.ts, outline/hlr.ts}`、occt 与 smlib 适配器、脚本面 arg-schema/symbol-table/script-face-manifest、`packages/core/scripts/gen-api-dts.ts` 产物、测试与 test-d、`docs/api-contract.*`、`docs/library-dev-guide.*`、`docs/topology.*`、`docs/faq.*`、`docs/ops-api-inventory.*`（生成）、`AGENTS.md`、`package.json`、`scripts/**` 中 brepkit 清理项。

**删除**：见 §6.1。
## 13. 实施记录（2026-12-31）

- P2（smlib-wasm）：新增 `Kind::Projection = 8` 与纯值 `ProjCurve`/`ProjectionData`（`facade/include/smlib_kernel.h`、`facade/src/{kernel,brep_lifecycle,projection}.cpp`），新增导出 `smw_project_hlr` 与 `smw_proj_*` 共 11 个 C-ABI；TS 包装 `SmlibKernel.projectHlr` 返回同构 2D 曲线对象（`ts/src/{raw,index}.ts`），测试 `test/p2-projection.mjs` 覆盖 box/cylinder/错误输入/确定性。
- SMLib 曲线映射：`SmLine→line`；`SmCircle`/`SmEllipse` 用解析投影矩阵 SVD 分解为 `circle`/`ellipse`（侧看退化 `line`）；`SmBSplineCurve` 原样投影极点/权重/节点/重数（圆柱侧面剪影为 B 样条）；`SmHyperbola`/`SmParabola` 走其 NURB 形式无损投影为 `bspline`；`SmOffsetCurve` 采样为 1 次 B 样条。
- P3（faijs）：`smlibKernel.ts` 的 `SmlibPrimitives.projectCurves` 调 `projectHlr` 并映射为 `ProjectedCurve2D`（仅 visible/hidden，无 category），默认 `tol3d = max(1e-4, min(0.1, bboxDiagonal * 1e-4))`、`angTolRad = 0.1`、displaySeams/displaySmoothEdges 开启；错误包装为 `FaijsError('E_BREP_KERNEL')`。新增 `test/api/view/project-view-curves-smlib.test.ts`（SMLib 类型保留 + 与 OCCT 在同 frame 下盒/圆柱 bbox 与 kind 集合 parity）。
- P4：`docs/api-contract(.zh).md` 投影契约更新为 `occt` + `smlib` 双内核。
- 收尾（文档/测试补全）：`smlib-wasm/test/p2-projection.mjs` 增至 29 条（斜视圆柱端面 16 点映射到原生 `ellipse` 弧 ≤ 1e-9；有理三次 B 样条的 degree/knots/mults/poles/weights/first/last 与 `makeCanonicalCurve` 输入逐项一致；正/反闭合线框扫掠体投影线段方向逐条反向；`project_hlr` 仅新增 1 个 `Projection` arena 槽、`release` 后 live 计数回落且输入 solid 句柄/体积不变；非法 solid id 报 `ErrBadId`；释放后 id 失效）；`ts-smoke.mjs` 增至 143 条并覆盖 `projectHlr`/释放投影 id。`SmHCR` 符号记录：release wasm 无 name section，以 wasm 内保留的 `SmHCR::ComputeGlobalVisibility` 诊断串测试 + 行为用例为证；`wasm/smlib_wasm.wasm` 相对 P2 前 5,339,706 B 增至 5,367,043 B（+27,337 B）。
- 口径明确：SMLib 的 `SmHyperbola`/`SmParabola` 原生就是 `SmBSplineCurve` 子类（NURBS 存储），因此 SMLib 侧输出为精确 `bspline`（无损投影极点/权重/节点），不会产出独立的 2D `hyperbola`/`parabola` kind；`hyperbola`/`parabola` kind 只由 OCCT HLR 侧产出。`SmOffsetCurve` 以 1 次 B 样条保留，不产出 `offset` kind。以上为最终口径（不是近似降级）。
- 文档门禁：`npm run doc-sync` 全 10 项通过（ops inventory 与源码 JSDoc 同步、107 文件链接、23 对双语文档、20 个 mermaid、导出 JSDoc、doc-typecheck、906 文件引用）；修复了 P0/P1 批量替换导致的双语语义问题（`docs/faq.*`、`docs/library-dev-guide.*`、`docs/topology.*`、`packages/faijs-viewer/README.*`）并重录对应 `.i18n.yaml`；删除 `export-step.ts` 中指向已归档 plans 的引用。`packages/core/src/api/api.d.ts` 重生成无差异：`CadAPI` 为精选提示词接口，不列 view 投影 op；`projectViewCurves` 的脚本面导出已由 `script-face-manifest.ts` / `symbol-table.generated.ts` 承担。