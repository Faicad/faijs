# cad 曲面与曲线 API 设计（interpolate / approximate / nurbs，旧名 deprecated）

> 2026-12-20｜状态：已按本方案实施并通过新增/相关回归测试（`kernel: 'occt'`；旧 `surface` / `approximatePoints` / `interpolateWithTangents` 保留 `engines: ['occt']` 兼容壳）
> 基线：`@faicad/faijs 0.51.0`、`occt-wasm 5.28.0`；架构口径见 `docs/plans/2026-12-18-faijs-architecture-adjustment-plan.md`。
> 决策：`cad` 同时提供点阵/点集生成曲面、曲线 API 与极点+节点精确 NURBS API；`cad.surface`、`cad.approximatePoints`、`cad.interpolateWithTangents` 标记 deprecated 并保留兼容。

---

## §1 总体方案

| API | 语义 | 状态 | 引擎标记 |
| --- | --- | --- | --- |
| `cad.interpolateSurface({ points, rows, cols })` | 行优先点阵生成 B 样条曲面 | 新增，取代 `cad.surface` | `kernel: 'occt'` |
| `cad.nurbsSurface({ degreeU, degreeV, poles, weights?, knotsU, knotsV, multiplicitiesU, multiplicitiesV, periodicU?, periodicV? })` | 极点+节点精确构造 NURBS/BSpline 曲面 | 新增 | `kernel: 'occt'` |
| `cad.surface({ points, rows, cols })` | 旧曲面入口，转调 `interpolateSurface` | **deprecated** | `engines: ['occt']`（旧标记保留） |
| `cad.interpolateCurve(points, options?)` | 过全部点插值 B 样条曲线，可选周期/两端切向 | 新增，取代 `interpolateWithTangents` | `kernel: 'occt'` |
| `cad.approximateCurve(points, tolerance?)` | 容差内逼近点集生成 B 样条曲线 | 新增，取代 `approximatePoints` | `kernel: 'occt'` |
| `cad.nurbsCurve({ degree, poles, weights?, knots, multiplicities, periodic? })` | 极点+节点精确构造 NURBS/BSpline 曲线 | 新增 | `kernel: 'occt'` |
| `cad.approximatePoints(points, tolerance?)` | 旧逼近入口，保留行为 | **deprecated** | `engines: ['occt']`（旧标记保留） |
| `cad.interpolateWithTangents(points, startTangent, endTangent)` | 旧带切向插值入口，保留行为 | **deprecated** | `engines: ['occt']`（旧标记保留） |

通用规则：

- 新 op 一律标 `kernel: 'occt'`，不使用遗留 `engines`；同步 `cad` kernel 台账/生成物，smlib 目标静态预检为 `unsupported`，运行时执行前抛 `E_BREP_UNSUPPORTED`。
- 精确 NURBS 构造（`nurbsSurface` / `nurbsCurve`）与点阵/点集生成的 `interpolate*` / `approximate*` 语义分开，不根据入参猜语义。
- 被替换的旧名只做 deprecated 兼容壳，签名、产物形态、既有错误码保持可用，不再作为推荐入口。

---

## §2 曲面 API 契约

### 2.1 `cad.interpolateSurface`

```ts
export interface InterpolateSurfaceOptions {
  /** 行优先点阵：rows * cols 个 [x, y, z] 三元组（不是控制极点）。 */
  points: readonly (readonly [number, number, number])[]
  rows: number
  cols: number
}
```

- 返回 `Shape`（面产物，`fromBrepFace`）。
- 调用 occt-wasm 原生 `bsplineSurface(points, rows, cols)`；语义与旧 `cad.surface` 一致。
- 校验：points 非空且每项为有限 `[x,y,z]`；rows/cols 为整数 >=2；`points.length === rows * cols`。
- 错误码 `E_INTERPOLATE_SURFACE_*`；`paramDims`: `points: 'length'`、`rows/cols: 'plain'`。

### 2.2 `cad.nurbsSurface`

```ts
export interface NurbsSurfaceOptions {
  degreeU: number
  degreeV: number
  /** poles[i][j]：i 沿 u，j 沿 v；每项为 [x, y, z]。 */
  poles: readonly (readonly (readonly [number, number, number])[])[]
  knotsU: readonly number[]
  knotsV: readonly number[]
  multiplicitiesU: readonly number[]
  multiplicitiesV: readonly number[]
  weights?: readonly (readonly number[])[]
  periodicU?: boolean
  periodicV?: boolean
}
```

- 返回 `Shape`（完整参数域面产物）。
- 输入与 `faceDetails().params.bspline` 对齐，支持读侧直传；内部转换 `[x,y,z]` 网格为 `{x,y,z}` 网格后调用 occt `nurbsSurface`。
- 校验：degree 整数 >=1；poles 非空矩形且有限；knots 与 multiplicities 等长/严格递增/正整数；weights 与 poles 同形且正值；periodic 布尔默认 false；失败统一 `E_NURBS_SURFACE_*`。
- `paramDims`: `poles: 'length'`，其余 `'plain'`。
- 非矩形边界/开孔用 `cad.faceOnSurface` 裁剪。

### 2.3 `cad.surface`（deprecated）

- 保留原签名和 `E_SURFACE_*` 错误码；共享 `interpolateSurface` 的内部实现。
- `defineOp.deprecated = 'cad.surface is deprecated; use cad.interpolateSurface({ points, rows, cols })'`，JSDoc 加 `@deprecated`。
- 符号表/命名空间继续保留，文档生成不再推荐。

---

## §3 曲线 API 设计

### 3.1 当前 faijs 已有的样条曲线相关 API

| 层级 | 名称 | 现状 |
| --- | --- | --- |
| cad 高层 | `cad.wire(points, { closed?, smooth?, degree? })` | `smooth:true` 走 L1 `interpolatePoints` 生成过点 B 样条；OCCT 包装只允许 degree=3（非 3 报错），无 periodic/切向选项；否则生成折线 |
| cad 高层 | `cad.approximatePoints(points, tolerance?)` | OCCT 原生 `approximatePoints`，点集**逼近**（非严格过点），tolerance 默认 1e-3；名字叫 points 不是 curve |
| cad 高层 | `cad.interpolateWithTangents(points, startTangent, endTangent)` | OCCT 原生 `interpolatePointsWithTangents`，过全部点的三次 B 样条 + 两端切向约束；无 periodic |
| cad 高层 | `cad.curveDegreeElevate` / `curveKnotInsert` / `curveKnotRemove` / `curveIsPeriodic` | NURBS 曲线升阶、插节点、去节点、周期性查询（OCCT） |
| cad 高层 | `cad.edge` / `circleArc` / `ellipseEdge` / `ellipseArc` / `tangentArc` | 直线/解析圆锥曲线，不是样条构造入口 |
| 读侧 | `cad.edgeDetails(edge)[].curve.bspline` | 返回 `{ degree, rational, periodic, knots, multiplicities, poles(flat), weights }`，是精确重建的唯一读侧数据 |
| occt 原生 | `occt.makeBSplineEdge` | 极点/权重/节点/重数/次数/periodic → 边，精确往返 #25 参考曲线已验证 |
| occt 原生 | `occt.interpolatePoints` / `interpolatePointsWithTangents` / `approximatePoints` | 点集插值/带切向插值/逼近 |
| occt 原生 | `occt.makeBezierEdge` / `curveDegreeElevate` / `curveKnotInsert` / `curveKnotRemove` / `curveKnotSetMultiplicity` / `curveDegreeReduce` / `curveSplit` / `curveData` / `getNurbsCurveData` | 其它 OCCT 原生曲线构造/编辑/读取能力 |

缺口：`cad` 没有“极点+节点精确建曲线”入口（`cad.nurbsCurve` 缺失）；点集插值没有独立的 `cad.interpolateCurve`，只藏在 `wire({smooth:true})` 和 `interpolateWithTangents` 里；逼近名称 `approximatePoints` 不符合“曲线”产物语义。

### 3.2 成熟 CAD 软件如何设计曲线 API

| 软件 | 极点+节点精确构造 | 过点插值 | 近似/拟合 |
| --- | --- | --- | --- |
| OpenCASCADE | `Geom_BSplineCurve(poles, weights?, knots, mults, degree, periodic)` | `GeomAPI_Interpolate(points, periodic, tolerance)` + `Load(tangents)` | `GeomAPI_PointsToBSpline(points, DegMin, DegMax, Continuity, Tol)` |
| FreeCAD Part | `BSplineCurve().buildFromPolesMultsKnots(poles, mults, knots, periodic, degree, weights?)` | `BSplineCurve.interpolate(points, PeriodicFlag, Tolerance, Parameters, ...)` | `BSplineCurve.approximate(points, ..., tol3d)` |
| RhinoCommon | `Curve.CreateControlPointCurve(points, degree)` / `NurbsCurve.Create(...)` 后设控制点、knots、weights | `Curve.CreateInterpolatedCurve(points, degree, knotStyle)` | `NurbsCurve.CreateFromFitPoints(points, tolerance, degree, periodic, startTangent, endTangent)` |
| CadQuery | 高层不包装裸 poles/knots，需要时用 OCP `Geom_BSplineCurve` | `Edge.makeSpline(points, tangents=None, periodic=False, parameters=None, scale=True, tol=1e-6)` | 同样由低层/拟合接口承担 |

共同规律：

1. 精确 NURBS 构造是低层几何对象的构造/设置数据接口（`BSplineCurve` / `NurbsCurve`），参数是 degree、poles、knots、mults、periodic、weights。
2. 过点插值叫 `interpolate` / `CreateInterpolatedCurve` / `makeSpline`，保证曲线经过全部输入点；periodic 与端点切向是它的选项。
3. 近似/拟合叫 `approximate` / `CreateFromFitPoints` / `PointsToBSpline`，带 tolerance（以及连续性/次数范围），不保证经过全部点。
4. 三者不合并成一个“猜语义”的函数。

### 3.3 新增/调整的 cad 曲线 API

#### `cad.interpolateCurve`

```ts
export interface InterpolateCurveOptions {
  /** 是否周期闭合，默认 false。 */
  periodic?: boolean
  /** 起点切向（非零），必须与 endTangent 同时提供。 */
  startTangent?: readonly [number, number, number]
  /** 终点切向（非零），必须与 startTangent 同时提供。 */
  endTangent?: readonly [number, number, number]
}
```

- 签名：`cad.interpolateCurve(points, options?)`；`points` 为至少 2 个有限 `[x,y,z]`。
- 语义：过全部点的 B 样条插值曲线（`kind:'curve'`，`fromBrepCurve` 收养）；实际次数由点数/内核插值决定（如 3 点 degree=2、4 点 degree=3），不强行固定为三次。
- 实现选择：
  - 未提供切向：调用 `occt.interpolatePoints(points, periodic)`（periodic 默认 false）；
  - 同时提供两端切向：调用 `occt.interpolatePointsWithTangents(points, startTangent, endTangent)`；
  - 仅一端切向 → `E_INTERPOLATECURVE_BAD_TANGENTS`；
  - 同时提供切向与 `periodic:true` → `E_INTERPOLATECURVE_UNSUPPORTED_COMBO`（occt-wasm 不支持该组合，不静默忽略）。
- 不暴露 `degree` 选项：由 native 插值接口决定，避免假参数。
- `paramDims`: `points/startTangent/endTangent: 'length'`，`periodic: 'plain'`。
- 兼容：`cad.interpolateWithTangents(points,start,end)` 标记 deprecated，转为 `cad.interpolateCurve(points,{startTangent,endTangent})` 的兼容壳；保留原位置参数、产物与 `E_INTERPOLATEWITHTANGENTS_*` 错误码。

#### `cad.approximateCurve`

- 签名：`cad.approximateCurve(points, tolerance?)`，`points` >=2 个有限点，`tolerance` 正数（缺省 1e-3，单位 mm）。
- 语义：点集**逼近** B 样条曲线（不保证逐点通过）；调用 occt `approximatePoints`。
- 错误码 `E_APPROXIMATECURVE_*`；`paramDims`: `points/tolerance: 'length'`。
- 兼容：`cad.approximatePoints(points, tolerance?)` 标记 deprecated，行为/错误码 `E_APPROXIMATEPOINTS_*` 不变。

#### `cad.nurbsCurve`

```ts
export interface NurbsCurveOptions {
  degree: number
  /** 推荐 Vec3[]；也接受与 edgeDetails().curve.bspline.poles 一致的扁平 number[]，便于读侧直传；不得混用。 */
  poles: readonly (readonly [number, number, number])[] | readonly number[]
  knots: readonly number[]
  multiplicities: readonly number[]
  weights?: readonly number[]
  periodic?: boolean
}
```

- 签名：`cad.nurbsCurve(options)`；返回 `Shape`（1D 曲线，整条 basis curve）。
- 语义：精确极点+节点构造，不拟合、不重采样、不改 degree/knots；输入与 `edgeDetails().curve.bspline` 对齐（`weights: []` 按非有理，`rational` 字段忽略）。
- 实现：校验并归一化 poles 为扁平数组，复用 L1 `makeBSplineEdge(poles, weights, knots, multiplicities, degree, periodic)`（OCCT 包装完整保留 periodic/rational），`fromBrepCurve` 收养；`kernel: 'occt'`。
- 校验：degree 整数 >=1；poles 非空、有限、格式不混用；knots/multiplicities 等长、严格递增、正整数；weights 与极点数一致且全为正；节点/重数与极点数不匹配或创建失败统一 `E_NURBS_CURVE_*`。
- 说明：只生成整条 basis curve；参考 `curveData` 中 `first..last` 为子区间时，用现有 `curveSplit` 裁剪（与 L1 注释一致，不隐式裁剪）。
- `paramDims`: `poles: 'length'`，其余 `'plain'`。

#### 保留项

- `cad.wire` 保留折线/闭合轮廓与 `smooth` 便捷路径；文档注明 `smooth` 是三次过点插值、当前 OCCT 只支持 degree=3，独立曲线对象请用 `cad.interpolateCurve`。不新增 `cad.spline` 之类的第三个重复入口。
- `cad.curveDegreeElevate` / `curveKnotInsert` / `curveKnotRemove` / `curveIsPeriodic` 保留；不改变其签名。
- `occt.makeBSplineEdge` / `occt.interpolatePoints` 等原生入口保持现状；`cad.nurbsCurve` 是高层封装，不取代原生入口。

---

## §4 实现落点与测试

1. `packages/core/src/api/surface.ts`：抽出共享点阵实现；新增 `interpolateSurface`；`surface` 加 `deprecated` 并转调共享实现（保留 `E_SURFACE_*`）。
2. 新增 `packages/core/src/api/nurbs-surface.ts`：`nurbsSurface`（`kernel: 'occt'`，tuple→Vec3 对象转换，`fromBrepFace`）。
3. 修改/新增曲线实现（`api/curve-sketch/index.ts` 或 `api/nurbs-curve.ts`）：
   - 新增 `interpolateCurve`、`approximateCurve`、`nurbsCurve`，均 `kernel: 'occt'`；
   - `interpolateWithTangents`、`approximatePoints` 标记 `deprecated` 并转调共享实现，保留旧错误码；
   - 保留 `wire` 与 NURBS 精修族。
4. `api/api-namespace.ts` 显式注册新 op（保留旧名）；同步 `cad` kernel 台账/OCCT-only override，重生成 symbol-table / engine-namespaces / api.d.ts / inventory，运行 `doc-sync`。
5. 测试：
   - 曲面：`interpolateSurface` 与旧 `surface` 结果一致，`surface` 保持 `E_SURFACE_*` 且 `meta.deprecated` 指向新名；`nurbsSurface` #25 参考面直传往返 degree 8×10、knots/mults/poles 逐项相等；
   - 曲线：`interpolateCurve` 过点/周期/两端切向及错误组合；`approximateCurve` 容差与旧 `approximatePoints` 兼容；`nurbsCurve` 用 #25 参考 `curve.bspline` 直传，重建后 degree/periodic/knots/multiplicities/poles 最大差 0；旧 `interpolateWithTangents` / `approximatePoints` 行为不回归；
   - `wire({smooth:true})` 既有行为保持；
   - 两个新精确 op 与 interpolate/approximate 在 smlib 目标静态预检为 `unsupported`（`kernel:'occt'`）。

---

## §5 迁移表

| 旧入口（deprecated） | 新入口 |
| --- | --- |
| `cad.surface({points, rows, cols})` | `cad.interpolateSurface({points, rows, cols})` |
| `cad.approximatePoints(points, tolerance?)` | `cad.approximateCurve(points, tolerance?)` |
| `cad.interpolateWithTangents(points, start, end)` | `cad.interpolateCurve(points, { startTangent: start, endTangent: end })` |
| 无 | `cad.nurbsSurface(options)`（精确 NURBS 曲面） |
| 无 | `cad.nurbsCurve(options)`（精确 NURBS 曲线） |

本次不删除任何旧入口，不改变旧入口成功路径的几何行为；是否在下一大版本移除另行决定。

---

## §6 实施记录

- 已落地：`api/surface.ts`、新增 `api/nurbs-surface.ts`、`api/curve-sketch/index.ts`、`api/api-namespace.ts`、`api/index.ts`；同步 `gen-engine-namespaces.ts` / `engine-namespaces.generated.ts`、`gen-symbol-table.ts` / `symbol-table.generated.ts`、`gen-ops-api-inventory.ts` 及双语文档。
- 为保持旧 `surface` 在 strict brepkit 目标下的既有 `E_BREP_UNSUPPORTED` 行为，旧三个兼容入口保留 `engines: ['occt']`；新增入口全部使用 `kernel: 'occt'`。
- 新增测试 `packages/core/test/api/spline-constructors.test.ts`，覆盖曲面/曲线精确往返、权重、周期、切向、错误码、deprecated 元数据与 smlib 静态预检。