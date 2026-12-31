/**
 * engine/primitives — BREP 引擎契约面（port 面，L1 核心面）
 *
 * ⚠️ 命名澄清：本文件的 `primitives` 指**引擎方法表**（`BrepEngineApi`，含布尔/圆角/
 * IO/序列化，116 个成员），**不是**「基本形状」。基本体 op（`cad.box/sphere/cylinder/
 * cone`）在 `api/primitives.ts`。这里的方法由 `createOcctPrimitives()` 装配，运行时
 * 经 `brepChain.kernel` 访问。
 *
 * ⚠️ 2026-09-24 契约面收窄（Phase 2 / D1 / D9 / D10）：`BrepEngineApi` 的语义 = **所有已注册 BREP 引擎都真实现的
 * 方法**（occt 与 smlib 双方语义可对齐的交集面，最大化口径）。判据唯一真源：
 * 引擎适配器声明的 L1 方法交集。
 *
 * - 移出 L1 的方法（occt-only 语义）不再有中立名，平台代码直接走原生面：
 *   `getOcctKernel()` / `getSmlibKernel()`（D3），op 侧用 `kernel: 'occt'` 声明（D11）。
 * - 禁止任何 `as BrepEngineApi` 跨层断言（守卫见 §5 守卫清单）。
 * - 三个适配器的编译期断言 `_Assert*Api` 由此全部获得真校验力。
 */

import type {
  BrepBoundingBox,
  BrepCurveParameters,
  BrepCurveSnapshot,
  BrepEdgeData,
  BrepEvolutionData,
  BrepHandle,
  BrepMeshResult,
  BrepNurbsCurveData,
  BrepPointClassification,
  BrepRay,
  BrepRayHit,
  BrepSubShapeType,
  BrepSurfaceSnapshot,
  BrepTessellateOptions,
  BrepUvBounds,
  BrepVec3,
  ShapeType,
} from './types'
import type { ProjectedViewCurves, ProjectionFrame } from '../projection/types'

// 契约面重导出：BrepHandle / BrepVec3 是 L1 引擎契约的核心不透明句柄类型，
// 3324d179 将定义迁入 ./types 后未在此面重导出，导致消费方（engine-compat 测试）
// 无法从契约面取到。此处恢复公开面（定义仍在 ./types）。
export type { BrepHandle, BrepPointClassification, BrepVec3, ShapeType } from './types'

/**
 * BREP 引擎原语契约（L1 核心面）。所有句柄参数/返回值均为 BrepHandle（不透明值，§6.3）。
 * 引擎实现（occt/smlib 适配器）负责内部句柄形态与 BrepHandle 的转换，以及方言消化
 * （如 smlib surfaceArea → getSurfaceArea，与 matrix 方言的 toKernelMatrix 同构）。
 */
export interface BrepEngineApi {
  // ── 生命周期 ──
  /** 手工释放句柄（GC 型引擎实现为 no-op）。 */
  release(shape: BrepHandle): void
  /**
   * 受控真释放：runtime 明确「该句柄不再被任何持有者引用」时调用，真删内核对象。
   * 仅 GC-less 引擎（smlib）实现；GC 型引擎不实现 → runtime 回退到 `release`。
   */
  disposeHandle?(shape: BrepHandle): void
  /**
   * 轮末清扫（2026-10-27，方案 E）：释放登记表中**不属于 `keep`** 的全部内核对象。
   * 仅 GC-less 引擎（smlib）实现——runtime 在每轮执行（全量 execute / 增量 append /
   * update）结果收集完成后调用，`keep` = 跨轮存续句柄（solidCache 全部句柄 +
   * 网格实体句柄）；未实现该可选面的引擎（如 occt）→ runtime 跳过。
   * 语义：登记表里除 keep 外的句柄都是"本轮 op 内中间体"，不再被任何持有者引用。
   */
  releaseAllExcept?(keep: ReadonlySet<number>): void
  /** 释放内核/句柄（引擎级释放语义）。 */
  dispose(shape?: BrepHandle): void
  /** Optional static capability flags for model import and geometry authoring. */
  readonly capabilities?: {
    /** XCAF/model import keeps representable non-solid leaves (solidCount === 0). */
    nonSolidImport?: boolean
  }

  // ── per-statement 作用域（仅 GC-less 引擎 smlib 实现；GC 型不实现 → runtime 跳过）──
  /** 进入一条 faijs 语句：压一个空作用帧。op 内 owned 句柄自动 track 进本帧。 */
  __pushStatementScope?(statementId: string): void
  /** 结束一条语句：释放本帧内未逃逸的 owned 句柄。escapePtrs = 产物句柄集（solidCache + meshRegistry）。 */
  __popStatementScope?(escapePtrs: ReadonlySet<number>): void
  /** 排空所有残留帧（失败/异常路径兜底）。 */
  __drainStatementScope?(escapePtrs: ReadonlySet<number>): void
  /**
   * Called under GC-driven handle lifetime (`nativeLifetime: 'gc'`) once a wrapped handle has
   * been collected by the JS GC. If `container` is one of this engine's synthetic containers
   * (wire / compound — not a kernel object itself), release those of its members that have
   * **no wrapper** (`wrapped` = the numeric handles currently held by a wrapper; wrapped
   * members are released by their own RefBox). No-op for non-container handles.
   * When not implemented, wrapper-less members of synthetic containers stay alive until the
   * end-of-round sweep or teardown.
   */
  __disposeUnwrappedMembers?(container: BrepHandle, wrapped: ReadonlySet<number>): void
  /**
   * Returns the member handles of a synthetic container (wire / compound), or undefined for a
   * non-container. Under GC-driven handle lifetime this establishes the "container alive =>
   * members alive" holding edge. Engines whose kernel-side container does not own its members'
   * kernel objects (smlib: a compound is just a JS-side member table) must implement it,
   * otherwise a member's wrapper being collected before the container releases the member and
   * leaves a dangling container. Engines whose kernel object owns its members (an OCCT
   * compound) do not need it.
   */
  __ownedMembers?(container: BrepHandle): BrepHandle[] | undefined

  // ── 实体图元 ──
  makeBox(dx: number, dy: number, dz: number): BrepHandle
  makeBoxFromCorners(corner1: BrepVec3, corner2: BrepVec3): BrepHandle
  makeCylinder(radius: number, height: number): BrepHandle
  makeSphere(radius: number): BrepHandle
  makeCone(r1: number, r2: number, height: number): BrepHandle
  makeRectangle(width: number, height: number): BrepHandle
  makeTorus(majorRadius: number, minorRadius: number): BrepHandle

  // ── 造型运算 ──
  /**
   * 挤出：`{dx,dy,dz}` 为挤出向量（occt 方言）。
   * smlib 方言（方向+距离、只吃 face）由适配器归一：`len = |v|`、`dir = v/len`；
   * `len === 0` 抛错；输入不是 face → 报错（显式失败，不静默降级，§3.6-1）。
   */
  extrude(shape: BrepHandle, dx: number, dy: number, dz: number): BrepHandle
  /** 旋转挤出（绕过 center、方向 direction 的轴，angleRad 为**弧度**；输入需 face，smlib 方言断言同 extrude）。 */
  revolveVec(shape: BrepHandle, center: BrepVec3, direction: BrepVec3, angleRad: number): BrepHandle
  /**
   * 扫掠（基础）：闭合截面沿路径脊柱蒙皮成体。
   *
   * 中立语义 = 两内核交集：`profile` 是**闭合**截面（face；wire 由适配器升 face），
   * `spine` 是路径（wire）。无过渡模式 / 引导线 / 缩放律 / 参考系选择 —— 那些
   * 只有 occt 能做，归 `cad.sweepAdvanced`；基础 op 静默分叉比报错更危险。
   *
   * - occt 适配器映射原生 `sweepPipeShell`（补两个默认开关 false；**不用**
   *   `simplePipe`：实测那条约 8×8 方截面沿 +Z 扫 50 的用例，`simplePipe` 产出
   *   体积 2133.33，`sweepPipeShell` 为解析值 3200 —— 真值断言在
   *   `test/api/sweep-loft.test.ts`）；
   * - smlib 适配器把 spine 折线采样 → `interpolatePoints` 拟合 NURBS →
   *   `getEdgeNurbsData` 拆 `(degree, knots, controlPoints, weights)` → `kernel.sweep`。
   *
   * ⚠️ 两内核在非平面路径上的截面参考系算法不同（RMF 细节），产物可能有细微差别；
   * 需要确定性行为时用 `cad.sweepAdvanced`（occt）。
   */
  sweep(profile: BrepHandle, spine: BrepHandle): BrepHandle
  /**
   * 放样（基础）：多截面按序蒙皮成体。
   *
   * `sections` 是面或闭合 wire（面取外环）；`ruled` 直线插值；`endPoint` 终点退化收口。
   *
   * - occt 适配器映射原生 `loft`（`endPoint` 经 `loftWithVertices` 退化段）；
   * - smlib 适配器 `wire → face` 后用 `loft` / `loftSmooth`（`endPoint` 走 `loftWithOptions`）；
   *   顶点数不一致的截面（如圆 → 方）由内核重采样兜底，直接可达
   *   （2026-10-14 移除原 `E_LOFT_SECTION_MISMATCH` 执行前门禁）。
   *
   * `startPoint`（起点退化）与 `tolerance` 只有 occt 有 → 归 `cad.loftAdvanced`。
   */
  loft(sections: BrepHandle[], ruled: boolean, endPoint?: BrepVec3): BrepHandle
  /**
   * 放样为**壳**（无端盖）：`cad.loft({closed:true})` 的第一步。
   *
   * occt 映射原生 `loft(wires, isSolid=false, ruled)`；smlib 没有壳放样，
   * 必须显式失败（closed loft 是 occt-only 能力）。
   */
  /**
   * 点在面上的最近投影点（occt-only）。`snap` 需要真实最近点而不是面中心；
   * smlib 显式失败。
   */
  /** 缝合（tolerance 可选）。 */
  /** 缝合并固化成实体。 */
  /** 抽壳（facesToRemove 移除面、thickness 壁厚、tolerance 容差）。 */
  shell(solid: BrepHandle, facesToRemove: BrepHandle[], thickness: number, tolerance: number): BrepHandle
  /** 点集凸包（tolerance 为容差）。 */
  /**
   * 点阵 (rows×cols) → B 样条曲面 → Face。语义锚 = occt `GeomAPI_PointsToBSplineSurface`
   * （**过点**插值，非逼近）。
   *
   * - occt 侧直连原生 `bsplineSurface`（吃 `Vec3[]`，内核自定阶）；
   * - smlib 侧走 `interpolateSurface`（同为过点插值），阶数由适配器给缺省 3/3
   *   —— 不用 `approximateSurfaceLspia`：那是可控逼近，语义不同（§7 决策点 1 选插值）。
   *
   * `points` 是按行主序铺平的点阵（rows 行、cols 列）。
   */
  bsplineSurface(points: BrepVec3[], rows: number, cols: number): BrepHandle
  /** shell → solid。语义锚 = occt `BRepBuilderAPI_MakeSolid`；smlib 走 `solidFromShell`。 */
  makeSolid(shell: BrepHandle): BrepHandle
  /**
   * 面加厚（tolerance 仅 occt 消费）。
   *
   * ⚠️ smlib 原生 `thicken(face, thickness)` **无 tolerance 参数**：适配器对非零
   * tolerance 显式抛错（不静默丢弃，§3.6-1 同纪律）。
   */

  // ── 布尔与分割 ──
  fuse(a: BrepHandle, b: BrepHandle): BrepHandle
  cut(a: BrepHandle, b: BrepHandle): BrepHandle
  common(a: BrepHandle, b: BrepHandle): BrepHandle
  intersect(a: BrepHandle, b: BrepHandle): BrepHandle
  fuseAll(shapes: BrepHandle[]): BrepHandle
  /**
   * 平面求交线：solid 与「过 point、法向 normal 的无限平面」的交线（§3.6-2 新中立名）。
   * occt 适配器：大平面 face 作 tool 经原生 section 达成（Phase 1 探针 A 实测可达）。
   * 返回交线/顶点句柄数组（smlib 返回 Uint32Array 句柄组，occt compound downcast 展开）。
   */
  sectionByPlane(shape: BrepHandle, point: BrepVec3, normal: BrepVec3): BrepHandle[]
  /**
   * 平面二分：把 solid 沿「过 point、法向 normal 的无限平面」切成两半（§3.6-2 新中立名）。
   * occt 适配器：大平面 face 作 tool 经原生 splitter 达成（Phase 1 探针 A 实测，solidCount=2）。
   * 法向正侧 = `positive`（§3.7 返回口径）。
   */
  splitByPlane(
    shape: BrepHandle,
    point: BrepVec3,
    normal: BrepVec3,
  ): { positive: BrepHandle; negative: BrepHandle }

  // ── 倒角与圆角（Q7：只对齐等距 + 距角两种粒度）──
  /** 等距倒角：逐边 `BRepFilletAPI_MakeChamfer::Add(distance, E)`。 */
  chamfer(solid: BrepHandle, edges: BrepHandle[], distance: number): BrepHandle
  /** 等半径圆角：`BRepFilletAPI_MakeFillet::Add(radius, E)`。 */
  fillet(solid: BrepHandle, edges: BrepHandle[], radius: number): BrepHandle
  /** 变半径圆角：单边 `Add(startRadius, endRadius, E)`（smlib 吃 json 描述，适配器消化）。 */
  /**
   * 等半径圆角（带面演化）：modified/generated/deleted 用面 hash 编码（§7.5）。
   * smlib 原生 filletWithEvolution，适配器映射。
   */
  filletWithHistory(
    solid: BrepHandle,
    edges: BrepHandle[],
    radius: number,
    inputFaceHashes: number[],
    hashUpperBound: number,
  ): BrepEvolutionData

  // ── 变换 ──
  // 矩阵口径（唯一权威）：matrix 参数是 **3×4 行主序、12 个 double**——
  // [r00,r01,r02,tx, r10,r11,r12,ty, r20,r21,r22,tz]，与 brep/brep-ops.ts 的
  // matrixToArray()（THREE.Matrix4 column-major → 行主序 3×4）产出同构。
  // 各引擎方言不同（如 smlib transformSolid 吃 4×4 行主序 16 元素）时，
  // 由该引擎适配层内部转换（smlib-kernel/smlibKernel.ts 的 toKernelMatrix
  // 唯一转换点），禁止要求调用方适配引擎方言。
  translate(shape: BrepHandle, dx: number, dy: number, dz: number): BrepHandle
  scale(shape: BrepHandle, center: BrepVec3, factor: number): BrepHandle
  /** 3×4 行主序 12 元素矩阵（口径见上方"变换"节注释）。 */
  transform(shape: BrepHandle, matrix: number[]): BrepHandle
  /** 带位置矩阵放置（3×4 行主序 12 元素，口径见变换族注释）。 */
  located(shape: BrepHandle, matrix: number[]): BrepHandle
  locate(shape: BrepHandle, matrix: number[]): BrepHandle
  /** 一般变换（3×4 行主序 12 元素）。 */
  generalTransform(shape: BrepHandle, matrix: number[]): BrepHandle
  copy(shape: BrepHandle): BrepHandle
  /** 复制句柄（独立引用计数）。 */
  copyShape(shape: BrepHandle): BrepHandle
  /** 组合两个 3×4 行主序变换矩阵（12 元素）。 */
  composeTransform(m1: number[], m2: number[]): number[]
  /** 镜像（过 point、法向 normal 的平面）。 */
  mirror(shape: BrepHandle, point: BrepVec3, normal: BrepVec3): BrepHandle
  /**
   * 绕任意轴旋转（右手，弧度）。语义锚 = occt `rotate`。
   *
   * smlib 侧无 rotate 原语 → 适配器组 Rodrigues 3×4 矩阵后走既有 `transform`
   * （`toKernelMatrix` 仍是唯一方言转换点）。
   */
  rotate(shape: BrepHandle, axis: { point: BrepVec3; direction: BrepVec3 }, angleRad: number): BrepHandle

  // ── 阵列 ──
  // 口径：两内核的 pattern 内核函数都返回 compound（含全部副本），适配器负责拆成数组。
  /** 线性阵列：沿 direction 复制 count 份（含原位置），返回各份副本句柄数组。 */
  linearPattern(shape: BrepHandle, direction: BrepVec3, spacing: number, count: number): BrepHandle[]
  /** 环形阵列：绕 axis 每份步距 angleStep（**弧度**），返回各份副本句柄数组。 */
  circularPattern(
    shape: BrepHandle,
    center: BrepVec3,
    axis: BrepVec3,
    angleStep: number,
    count: number,
  ): BrepHandle[]
  /** 二维栅格阵列：沿两方向复制 countX×countY 份，返回 compound 单句柄。 */
  gridPattern(
    shape: BrepHandle,
    directionX: BrepVec3,
    directionY: BrepVec3,
    spacingX: number,
    spacingY: number,
    countX: number,
    countY: number,
  ): BrepHandle

  // ── 曲线构造 ──
  makeLineEdge(start: BrepVec3, end: BrepVec3): BrepHandle
  makeArcEdge(start: BrepVec3, mid: BrepVec3, end: BrepVec3): BrepHandle
  makeBezierEdge(controlPoints: BrepVec3[]): BrepHandle
  /**
   * Exact NURBS edge from raw control data — the write-side counterpart of
   * `getNurbsCurveData`, so a rational / multi-span curve survives a round trip
   * instead of being tessellated.
   *
   * `poles` is flat `[x,y,z, …]`; `knots`/`multiplicities` are parallel (the
   * expanded knot vector is `knots[i]` repeated `multiplicities[i]` times). The
   * built edge spans the WHOLE curve — to reproduce an edge that is a sub-range
   * of its basis curve, trim it with `curveSplit`.
   */
  makeBSplineEdge(
    poles: number[],
    weights: number[],
    knots: number[],
    multiplicities: number[],
    degree: number,
    periodic?: boolean,
  ): BrepHandle
  makeCircleEdge(center: BrepVec3, normal: BrepVec3, radius: number): BrepHandle
  /**
   * 圆心 + 法向 + 半径 + 起止角（弧度）→ 圆弧 edge。语义锚 = occt `makeCircleArc`。
   *
   * smlib 方言：`makeCircleArc3d(start, end, center, axis)` 吃起止点与绕轴方向，
   * 由 (center, normal, radius, a0, a1) 换算（与 `makeArcEdge` 的 3 点换算同一族）。
   */
  makeCircleArc(
    center: BrepVec3,
    normal: BrepVec3,
    radius: number,
    startAngle: number,
    endAngle: number,
  ): BrepHandle
  /**
   * 椭圆边（整椭圆，闭合）。`center` + `normal` 定椭圆所在的平面，`majorRadius` 沿 `u`、
   * `minorRadius` 沿 `v`。
   *
   * 唯一契约帧（与 `makeCircleArc` / `cad.circleArc` 同一规则）：`n̂` 单位化后
   * `ref = |n̂.x| < 0.999 ? (1,0,0) : (0,1,0)`、`u = unit(ref − (ref·n̂)n̂)`、`v = n̂ × u`；
   * 椭圆点 `E(θ) = c + a·cosθ·u + b·sinθ·v`（`a = majorRadius` 沿 `u`）。θ 弧度、0 = `u`。
   *
   * 引擎差异（**语义如实，不抹平**）：
   * - occt 适配器：原生 `gp_Elips` 直连 ⇒ `curveType` = `'ellipse'`（解析椭圆、解析面），
   *   弧长积分精确。闭合椭圆的参数零点 = occt 自选的 XDirection（`n̂ = +Z` 时恰为 `u`，
   *   倾斜法向时**未必**）—— 闭合曲线的零点本就不承载几何，消费方按几何采样，不要按
   *   参数零点对齐。
   * - smlib 适配器：**精确有理二次 NURBS**（4×90°、权重 `cos(π/4)`、degree 2、闭合）
   *   ⇒ `curveType` = `'bspline'`，侧面是 NURBS 面；点几何与解析椭圆同值
   *   （`(x/a)²+(y/b)² = 1` 残差 ~1e-16），长度积分 ~1e-6 相对。
   * - 跨引擎对拍：**比采样几何，不比 `curveType` 标签**。
   */
  makeEllipseEdge(
    center: BrepVec3,
    normal: BrepVec3,
    majorRadius: number,
    minorRadius: number,
  ): BrepHandle
  /**
   * 椭圆弧：帧与 `makeEllipseEdge` 完全相同（`majorRadius` 沿 `u`）。
   *
   * `startAngle` / `endAngle` **弧度**，绕 `n̂` 逆时针为正；跨度 = `endAngle − startAngle`，
   * **负跨度 = 顺时针（CW）**。`|跨度| > 2π` 与跨度 = 0 由 op 层先拒（这里也防御性拒绝）。
   *
   * **走向怎么读**：不要只看参数大小，要看 `shapeOrientation`（cw 在 occt 上是 REVERSED 边，
   * 内核只沿参数递增扫，方向靠边朝向表达；smlib 的 CW 弧则是真实的反向参数化、参数 `first`
   * 侧就是起点）。
   *
   * 参数域**不保证等于角度**：
   * - occt：`curveParameters` = [起角, 止角]，但内核的轴基/半径选择未必等于契约帧 —— 适配器
   *   量出内核 XDirection 的旋转 ρ，建弧后绕 `(center, n̂)` 转回 `ρ`（刚性运动，仍是解析
   *   `ellipse`、不降级），所以端点落在契约帧的起止角点上；
   * - smlib：`[0, nSeg]`，`nSeg = ceil(|跨度| / 90°)`，有理二次拼段。
   * ⇒ 消费方要按角度取样，用 `curvePointAtParam` 采样后按帧反算角度，**不要**把参数值
   * 当角度用。
   */
  makeEllipseArc(
    center: BrepVec3,
    normal: BrepVec3,
    majorRadius: number,
    minorRadius: number,
    startAngle: number,
    endAngle: number,
  ): BrepHandle
  /**
   * 双曲线弧边。中心在 `center`，法向 `normal`，主/副半径 `majorRadius`/`minorRadius`。
   * `startParam`/`endParam` 是双曲参数（cosh/sinh 参数，**不是角度**）。
   *
   * - occt 适配器：直连 `makeHyperbolaArc`（occt-wasm 5.28+），解析双曲线边。
   * - smlib 适配器：暂不支持，抛 `BrepUnsupportedError`。
   */
  makeHyperbolaArc(
    center: BrepVec3,
    normal: BrepVec3,
    majorRadius: number,
    minorRadius: number,
    startParam: number,
    endParam: number,
  ): BrepHandle
  /**
   * 抛物线弧边。顶点在 `vertex`，法向 `normal`，焦距 `focal`。
   * `startParam`/`endParam` 是抛物参数（**不是角度**）。
   *
   * - occt 适配器：直连 `makeParabolaArc`（occt-wasm 5.28+），解析抛物线边。
   * - smlib 适配器：暂不支持，抛 `BrepUnsupportedError`。
   */
  makeParabolaArc(
    vertex: BrepVec3,
    normal: BrepVec3,
    focal: number,
    startParam: number,
    endParam: number,
  ): BrepHandle
  /**
   * 圆柱螺旋线（1D wire）。origin/axis 定轴，pitch 每圈推进、height 总高、radius 半径。
   * 手性由 `leftHanded` 选（缺省 `false` = 右手）；同 pitch/height/radius 下左右旋
   * 互为镜像（关于轴平面）。
   *
   * - occt 适配器：右手直连原生 `makeHelixWire`（解析螺旋，几何路径与 `leftHanded`
   *   形参引入前完全一致）；左手走原生 `makeHelixWireHanded(..., true)` —— 上游
   *   occt-wasm d.ts 明示该入口是 "Prefer this for new code" 的带手性入口，
   *   `makeHelixWire` 保留给绑定旧元数的调用方且恒为右手。
   * - smlib 适配器：无 1D 螺旋原语（`helicalSweep` 是**扫掠成体**，不可用于 1D），
   *   右手走「解析螺旋采样 → `interpolatePoints` 造 NURBS edge → `makeWire`」——
   *   **近似**，偏差 = 采样弦高，实测后钉 band（§7 决策点 2 选 (a)）；
   *   **左手只支持右手**：smlib 无带手性原语，`leftHanded: true` 在实现体内
   *   显式失败（不镜像兜底 —— 静默换算法比报错更危险）。
   *
   * ⚠️ 这是**形参级**能力缺口，不是 op 级：右手在 smlib 上可用，故调用方 op
   * （`cad.helix`）不声明 `kernel: 'occt'`（那会把右手一并拒掉）。缺口在实现体
   * 内显式报错，与 `extrude` 拒绝非 face 输入同口径。
   */
  makeHelixWire(
    origin: BrepVec3,
    axis: BrepVec3,
    pitch: number,
    height: number,
    radius: number,
    leftHanded?: boolean,
  ): BrepHandle
  /**
   * 点列 → 逼近 B 样条曲线（tolerance 为逼近容差）。语义锚 = occt `GeomAPI_PointsToBSpline`。
   *
   * smlib 侧走 `approximateCurveLspia`（degree/numCps 由适配器给缺省：degree=3、
   * numCps=points.length），tolerance 直接落 Lspia 的 tolerance 参数。
   */
  approximatePoints(points: BrepVec3[], tolerance?: number): BrepHandle
  /**
   * 点列 + 两端切向 → 插值三次 B 样条曲线。
   * 语义锚 = occt `GeomAPI_Interpolate(scale=True)`（切向量按弦长缩放）。
   *
   * ⚠️ **smlib 侧是退化实现**：smlib 无带切向约束的插值原语，适配器退化为
   * `interpolatePoints`（丢两端切向），端点斜率与 occt 不同 —— 这是**有记录的近似**
   * （HAND_MAP note + 偏差 band 双钉），不是静默降级（§7 决策点 3 选 (a)）。
   */
  interpolatePointsWithTangents(
    points: BrepVec3[],
    startTangent: BrepVec3,
    endTangent: BrepVec3,
  ): BrepHandle
  /**
   * Split an edge at an interior parameter into its two sub-edges, in order.
   * The parameter must be STRICTLY inside the edge's domain — splitting at an
   * end is rejected by the kernel rather than returning a degenerate pair.
   */

  // ── 拓扑构造 ──
  makeWire(edges: BrepHandle[]): BrepHandle
  makeFace(wire: BrepHandle): BrepHandle
  makeCompound(shapes: BrepHandle[]): BrepHandle
  addHolesInFace(face: BrepHandle, holeWires: BrepHandle[]): BrepHandle
  /** 三角面（三顶点）。 */
  buildTriFace(a: BrepVec3, b: BrepVec3, c: BrepVec3): BrepHandle
  /**
   * 任意 wire → face（含**非平面** wire）。语义锚 = occt `makeNonPlanarFace`。
   *
   * smlib 侧走 `makeFaceFromWire`（与 `makeFace` 同一原生，但保留独立中立名：
   * `makeFace` 在 occt 侧是 `BRepBuilderAPI_MakeFace` 的平面路径，语义不同）。
   */

  // ── 三角化（BREP→mesh 唯一出口，断链物化依赖，硬必需） ──
  meshShape(shape: BrepHandle, options?: BrepTessellateOptions): BrepMeshResult
  wireframe(shape: BrepHandle, deflection?: number): BrepEdgeData

  // ── BREP 序列化（**可选面**：仅 occt 实现；三端实体缓存用，见 2026-12-03 方案） ──
  /**
   * 实体 → 二进制 BREP（OCCT BinTools，**含形状自带的三角化**）。
   *
   * 语义锚 = occt-wasm `toBREPBinary`。未实现的引擎（smlib 与 mock）不挂本方法，
   * 调用方据 `undefined` 判「该引擎不支持实体缓存」，不做跨内核格式猜测。
   * 想在回灌后零成本出显示网格，就必须用同一引擎回灌（`fromBREPBinary`）。
   */
  toBREPBinary?(shape: BrepHandle): Uint8Array
  /** 二进制 BREP → 实体句柄（`toBREPBinary` 的逆；字节损坏由内核抛错）。 */
  fromBREPBinary?(data: Uint8Array): BrepHandle
  /** 实体 → 文本 BREP（调试/兜底；体积约为二进制的 1.8 倍）。 */
  toBREP?(shape: BrepHandle): string

  // ── 拓扑查询 ──
  getSubShapes(shape: BrepHandle, type: BrepSubShapeType): BrepHandle[]
  subShapeHashes(shape: BrepHandle, type: BrepSubShapeType, hashUpperBound: number): number[]
  hashCode(shape: BrepHandle, upperBound: number): number
  isSame(a: BrepHandle, b: BrepHandle): boolean
  isSolid(shape: BrepHandle): boolean
  /** 指定类型子形状数量（组合实现：`getSubShapes(shape, type).length`）。 */
  subShapeCount(shape: BrepHandle, type: BrepSubShapeType): number
  /**
   * 形状类型名（`ShapeType`，**一律小写**：'solid' / 'face' / 'edge' / 'wire' /
   * 'compound' 等）。引擎方言在适配器边界归一；调用方直接比较小写字面量即可，
   * 不需要 `toUpperCase`/`toLowerCase` 防御。库桥（l3-bridge）收编产物时判类型读。
   */
  shapeType(shape: BrepHandle): ShapeType
  /** 方向标识（与内核 ShapeOrientation 同构：'forward'|'reversed'|'internal'|'external'）。 */
  /** 边→面关联（smlib 原生同名）。 */
  edgeToFaceMap(shape: BrepHandle): unknown
  /** 面的相邻面（同一 solid 内与 face 共享边的面；两内核原生都吃 (shape, face)）。 */
  adjacentFaces(shape: BrepHandle, face: BrepHandle): BrepHandle[]
  /** 两面共享的边。 */
  sharedEdges(a: BrepHandle, b: BrepHandle): BrepHandle[]

  // ── 几何求值 ──
  /** 曲线类型标识（与内核 CurveKind 同构的中立字符串形态）。 */
  curveType(edge: BrepHandle): string
  curvePointAtParam(edge: BrepHandle, param: number): BrepVec3
  curveTangent(edge: BrepHandle, param: number): BrepVec3
  curveParameters(edge: BrepHandle): BrepCurveParameters
  curveIsClosed(edge: BrepHandle): boolean
  curveLength(edge: BrepHandle): number
  /** 曲面类型标识（与内核 SurfaceKind 同构的中立字符串形态）。 */
  surfaceType(face: BrepHandle): string
  surfaceNormal(face: BrepHandle, u: number, v: number): BrepVec3
  pointOnSurface(face: BrepHandle, u: number, v: number): BrepVec3
  uvBounds(face: BrepHandle): BrepUvBounds
  /** 曲面质心。 */
  surfaceCenterOfMass(face: BrepHandle): BrepVec3
  /**
   * 顶点坐标（顶点句柄 → 世界坐标）。
   *
   * 2026-10-12 加入 L1（选择器引擎内核无关化的依赖）：CadQuery 顶点投影
   * （`Vertex.Center()`）需要它；occt 原生 `vertexPosition`、smlib 原生
   * `getVertexPosition` 均有（d.ts 实测），进 L1 后 occt/smlib 选择器
   * 语义才可等价。
   */
  vertexPosition(vertex: BrepHandle): BrepVec3
  /**
   * 点相对形状的包含判定（含边界视为包含；容差为内核接受的点分类容差）。
   *
   * 2026-10-12 加入 L1（选择器引擎内核无关化的依赖）：CadQuery 面法线定向
   * （`Face.normalAt()` 的 outward 探针）需要它；occt 原生 `containsPoint`、
   * smlib 原生 `classifyPoint`（"inside"/"outside"/"boundary"）均可映射。
   */
  containsPoint(shape: BrepHandle, point: BrepVec3, tolerance: number): boolean
  /**
   * 三态点分类（严格内部 / 边界 / 外部）。
   *
   * 可选能力：当前由 occt 适配器映射原生 `classifyPoint`
   * （`BRepClass3d_SolidClassifier`，occt-wasm 5.29.0 起）。与
   * `containsPoint` 不同，它把 `in` 和 `on` 分开，零体积 cut 判定可以据此
   * 区分「实体内部真实交叠」与「仅边界贴齐接触」；不实现的引擎由调用方
   * 回退到既有路径。
   *
   * @param tolerance - 边界容差带（mm）；≤0 时使用形状自身容差。
   */
  classifyPoint?(
    shape: BrepHandle,
    point: BrepVec3,
    tolerance: number,
  ): BrepPointClassification
  /**
   * 每条射线与形状各面的**首个**交点（原生 `castRays`，曲线-曲面求交）。
   *
   * 可选能力：目前只有 occt 引擎实现（`BRepIntCurveSurface_Inter` 族），
   * smlib 不实现 → 调用方必须 feature-detect 并准备回退路径。
   * 语义与 CadQuery `facesIntersectedByLine` 的「沿方向首穿」一致，用于
   * `upTo:"next"` 判定travel方向上真实可达的终止面（避免把扫掠体中心投影
   * 落在空腔里的面误选为下一面）。
   *
   * @param rays - 射线集；`direction` 长度即射线长度（有界线段求交）。
   * @param tolerance - 交点容差；起点恰在面上时命中距离可能为 ~0。
   * @returns 与 `rays` 一一对应；未命中为 `null`。
   */
  castRays?(shape: BrepHandle, rays: readonly BrepRay[], tolerance?: number): (BrepRayHit | null)[]
  /** Phase 1 钉死返回形态（topologyExt 仅读 radius）。 */
  getFaceCylinderData(face: BrepHandle): { radius: number } | null
  /**
   * NURBS control data of the edge's basis curve, or `null` for the analytic
   * kinds (line / circle / ellipse / hyperbola / parabola).
   *
   * ⚠️ Two measured behaviours (2026-09-29) that the name does not imply:
   *  · it THROWS — it is not a nullable getter — when the edge is not a B-spline
   *    or Bézier, so callers must guard, not just null-check;
   *  · it returns the WHOLE basis curve, while `curveParameters` returns the
   *    EDGE's trim range on it; rebuilding without the trim is not faithful.
   */
  interpolatePoints(points: BrepVec3[], degree: number): BrepHandle

  /**
   * Exact analytic parameters of an edge's curve (line point/direction, circle
   * center/axis/xDirection/radius, parameter domain `first..last`; angles in
   * radians). Optional capability: callers must treat a missing method or an
   * `undefined` result as "this engine cannot report exact curve parameters"
   * and say so instead of fitting a curve from samples.
   */
  curveData?(edge: BrepHandle): BrepCurveSnapshot | undefined
  /**
   * 2D view projection keeping the kernel's native curve types (exact 2D curves
   * in view-plane coordinates). Optional capability: `occt` (HLRBRep exact HLR,
   * visibility + sharp/smooth/outline category) and `smlib` (SmHCR, visibility
   * only) implement it; callers feature-detect and report `E_ENGINE_UNSUPPORTED`
   * when absent — there is no cross-kernel fallback.
   */
  projectCurves?(shape: BrepHandle, frame: ProjectionFrame): ProjectedViewCurves
  /**
   * Exact analytic parameters of a face's surface (plane normal/location,
   * cylinder radius/axis, cone semiAngle, sphere radius, torus radii; angles
   * in radians). Same optional rule as `curveData`.
   */
  surfaceData?(face: BrepHandle): BrepSurfaceSnapshot | undefined

  /**
   * Raise the degree of a B-spline edge's basis curve by `elevateBy` (exact:
   * the geometry does not move, only the representation grows).
   *
   * Optional capability: occt-wasm exposes the native editor today and smlib
   * does not, so callers must treat a missing method as "this engine cannot
   * edit NURBS" and report it instead of degrading silently.
   */
  curveDegreeElevate?(edge: BrepHandle, elevateBy: number): BrepHandle
  /** Insert knot `knot` `times` times (exact; an existing knot only gains multiplicity). Same optional rule as `curveDegreeElevate`. */
  curveKnotInsert?(edge: BrepHandle, knot: number, times: number): BrepHandle
  /** Remove knot `knot` within `tolerance` (may only reduce its multiplicity). Same optional rule as `curveDegreeElevate`. */
  curveKnotRemove?(edge: BrepHandle, knot: number, tolerance: number): BrepHandle
  /**
   * Set the multiplicity of one interior knot directly (occt-wasm 5.28+).
   * A higher multiplicity keeps the curve shape; a lower one is applied only
   * when the shape stays the same, otherwise the call throws.
   * Same optional rule as `curveDegreeElevate`.
   */
  curveKnotSetMultiplicity?(edge: BrepHandle, knotIndex: number, multiplicity: number): BrepHandle
  /**
   * Reduce the degree of a bspline to `targetDegree` using approximation (occt-wasm 5.28+).
   * The result's deviation stays within `tolerance`, or the call throws.
   * Same optional rule as `curveDegreeElevate`.
   */
  curveDegreeReduce?(edge: BrepHandle, targetDegree: number, tolerance: number): BrepHandle

  /** 去特征（移除面集合）。 */
  /** 拔模（angleRad 弧度）。 */
  /** 边投影（方言参数由适配器消化）。 */

  // ── 测量（D5/D6：核心面只进双方都有的；linearCenterOfMass/inertia/distance 是 L2 平台面）──
  getBoundingBox(shape: BrepHandle, useTriangulation?: boolean): BrepBoundingBox
  getVolume(shape: BrepHandle): number
  getCenterOfMass(shape: BrepHandle): BrepVec3
  /** 表面积（D6：面积进 L1；smlib 原生 surfaceArea/faceArea，适配器映射）。 */
  getSurfaceArea(shape: BrepHandle): number
  /** 长度（D6：进 L1；smlib 原生 length/wireLength，wire 与 edge 入参差异由适配器判别）。 */
  getLength(shape: BrepHandle): number

  // ── 校验与修复 ──
  isValid(shape: BrepHandle): boolean
  healSolid(shape: BrepHandle, tolerance?: number): BrepHandle
  fixShape(shape: BrepHandle): BrepHandle
  fixFaceOrientations(shape: BrepHandle): BrepHandle

  // ── IO ──
  importStep(data: string | ArrayBuffer): BrepHandle
  exportStep(shape: BrepHandle): string
  importStl(data: string | ArrayBuffer): BrepHandle

  // ── 面演化（仅双方都有原生/可对齐实现的三员，D1）──
  cutWithHistory(
    a: BrepHandle,
    b: BrepHandle,
    inputFaceHashes: number[],
    hashUpperBound: number,
  ): BrepEvolutionData
  fuseWithHistory(
    a: BrepHandle,
    b: BrepHandle,
    inputFaceHashes: number[],
    hashUpperBound: number,
  ): BrepEvolutionData
  intersectWithHistory(
    a: BrepHandle,
    b: BrepHandle,
    inputFaceHashes: number[],
    hashUpperBound: number,
  ): BrepEvolutionData
}

/**
 * OcctBrepEngineApi — 仅 OCCT 引擎实现的原生扩展面（从 BrepEngineApi 抽出，去除 smlib 桩）。
 * smlib 不实现这些方法；调用方必须确保当前 BREP 引擎为 occt（或经 cad op 的 kernel 门禁）。
 */
export interface OcctBrepEngineApi extends BrepEngineApi {
  makeEllipsoid(rx: number, ry: number, rz: number): BrepHandle
  makeVertex(x: number, y: number, z: number): BrepHandle
  loftShell(sections: BrepHandle[], ruled: boolean): BrepHandle
  projectPointOnFace(face: BrepHandle, point: BrepVec3): BrepVec3
  sew(shapes: BrepHandle[], tolerance?: number): BrepHandle
  sewAndSolidify(faces: BrepHandle[], tolerance?: number): BrepHandle
  hullFromPoints(points: BrepVec3[], tolerance: number): BrepHandle
  thicken(shape: BrepHandle, thickness: number, tolerance?: number): BrepHandle
  chamferDistAngle(
    solid: BrepHandle, edges: BrepHandle[], distance: number, angleRad: number,
  ): BrepHandle
  filletVariable(solid: BrepHandle, edge: BrepHandle, startRadius: number, endRadius: number): BrepHandle
  curveSplit(edge: BrepHandle, param: number): [BrepHandle, BrepHandle]
  makeNonPlanarFace(wire: BrepHandle): BrepHandle
  shapeOrientation(shape: BrepHandle): string
  getNurbsCurveData(edge: BrepHandle): BrepNurbsCurveData | null
  defeature(shape: BrepHandle, faces: BrepHandle[]): BrepHandle
  draft(shape: BrepHandle, faces: BrepHandle[], pull: BrepVec3, neutralPlane: import('./types').BrepNeutralPlane | null, angleRad: number | number[]): BrepHandle
  removeHolesFromFace(face: BrepHandle): BrepHandle
  reverseShape(shape: BrepHandle): BrepHandle
  projectEdges(shape: BrepHandle, origin: BrepVec3, direction: BrepVec3, xAxis: BrepVec3, hiddenLines: boolean, deflection: number): unknown
  unifySameDomain(shape: BrepHandle): BrepHandle
  removeDegenerateEdges(shape: BrepHandle, tolerance?: number): BrepHandle
  fromBREP(data: string): BrepHandle
}

/**
 * 编译期完整性断言（D1）：实现类型必须逐成员满足 L1 核心面。
 * 三处守卫 `_AssertOcctApi` / `_AssertSmlibApi` / `_AssertBrepMockApi` 同时生效。
 */
export type AssertSatisfiesBrepEngineApi<Impl extends BrepEngineApi> = Impl
