/**
 * api measure-query — 测量与查询族（S4 剩余，平台 op kernel: 'occt'）
 *
 * @platform occt — 13 个原生方法直调 occt-wasm（occt-wasm 5.6.0 有，见
 * `dist/index.d.ts` 的 `OcctKernel`）：
 *   containsPoint / distanceBetween / getInertia / getLinearCenterOfMass /
 *   projectPointOnEdge / projectPointOnFace / classifyPointOnFace / uvFromPoint /
 *   vertexPosition / subShapeCount / iterShapes / liftCurve2dToPlane / intersectionCells
 * 它们**不在** L1 契约 `BrepEngineApi` 里（L1 只有 getCenterOfMass / getVolume /
 * getSurfaceArea / getBoundingBox 等子集，见 brep/engine/primitives.ts）⇒ 全族平台 op。
 *
 * 方案落点：docs/plans/2026-10-07-occt-wasm-op-enablement-plan.md §3.4.6。
 *
 * **形态二分**（沿用 shape-type / view-export / curve-sketch 的既定口径）：
 * - 返回 Shape 的两项（`liftCurve2d` / `commonCells`）走 `defineOp` + `kernel: 'occt'`，
 *   由 dispatchPath 门控（D11-4，brep_mock 豁免走 D11-3）；
 * - 其余返回标量 / Vec3 / 对象 / Shape[] 的 11 项走**普通函数** +
 *   `assertKernelFor('<name>', 'occt')`：defineOp 的 brep 包装
 *   （define-op.ts#wrapBrepOne）把返回值一律收养为 Shape，装不下这些形态。普通函数
 *   形态的 op 由覆盖率扫描器 `scan-occt-op-coverage.ts` 的 PLAN_C2_EXTRA 计入 C2。
 *
 * **GOTCHA（上游载体差异，务必读）**：occt-wasm 的 `Vec3` 是 **`{x, y, z}` 对象接口**
 * （dist/types.d.ts:52-56），而 faijs 脚本面的 `Vec3` 是 **`[x, y, z]` 数组**
 * （mesh/types，见 api/geom.ts 里 `normal = [n.x, n.y, n.z]` 的同款转接）。因此本文件
 * 在**边界处做双向转换**，不外泄载体差异：入参 `[x,y,z]` → `{x,y,z}`，返回值
 * `{x,y,z}` → `[x,y,z]`。漏掉这层转换时症状是原生方法读到 `undefined` 坐标
 * （`{}.x` 静默取不到 → 落在原点）而非显式报错，故每条都配了返回值数组的测试。
 *
 * `iterShapes` 返回的子形状既有实体/面也有边/wire ⇒ 按 `getShapeType` 判定收养形态
 * （vertex/edge/wire → `fromBrepCurve`，其余 → `fromBrep`），避免把 1D 产物谎报成实体。
 *
 * §9.5 降级路径（记录在案）：一旦 smlib 把这些测量/查询接进 L1 契约且两侧适配器
 * 同时落地，普通函数删掉 assertEngineFor 改走 getBrepApi()、defineOp 删掉 engines
 * 字段（改用 `kernel: 'occt'`），对应方法即从 C2 转入 C1。
 */

import type { Shape, Vec3 } from '../../shape/types'
import type {
  BrepCurveSnapshot,
  BrepHandle,
  BrepNurbsCurveData,
  BrepSurfaceSnapshot,
  BrepUvBounds,
  BrepVec3,
} from '../../brep/engine/types'
import type { PointClassification } from 'occt-wasm'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { occurrenceMetricsOf } from '../../measurement/occurrence-metrics'
import { brepOf, fromBrep, fromBrepCurve } from '../../shape'
import { lineageOfShape } from '../../topology/evolution/lineage'
import { defineOp } from '../../sdk'
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import { assertKernelFor } from '../internal/l3-bridge'
import { FaijsError, faijsError } from '../faijs-error'
import { interpolateBSpline, toDistinctKnots } from '../../sketch/bspline'
import { collectNativePCurves } from './native-pcurves'
export { nativeToBspline } from './native-to-bspline'
export type {
  TrimNurbsInput, TrimNurbsResult, RationalArcSpan, Bspline2DResult,
} from './native-to-bspline'

/** 子形状类型（与 occt 原生同名形参的字面量联合一致）。 */
export type SubShapeType = 'vertex' | 'edge' | 'wire' | 'face' | 'shell' | 'solid'

const SUB_SHAPE_TYPES: readonly SubShapeType[] = ['vertex', 'edge', 'wire', 'face', 'shell', 'solid']

/** 输入 Shape → 内核句柄（无 BREP 槽报错）。判空用 undefined 比较：句柄可为 0。 */
function occtHandleOf(shape: Shape, op: string): BrepHandle {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', `${op} requires a BREP handle (mesh-only shape has none)`, { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  return h
}

/** 脚本面 `[x,y,z]` → 原生 `{x,y,z}`（见头注 GOTCHA）。 */
function toNativeVec3(v: Vec3, op: string, which: string): { x: number; y: number; z: number } {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new FaijsError(`E_${op.toUpperCase()}_BAD_${which.toUpperCase()}`, `E_${op.toUpperCase()}_BAD_${which.toUpperCase()}: ${which} must be a finite [x,y,z]`, { hint: '该参数必须是有限三维向量 [x,y,z]。' })
  }
  return { x: v[0], y: v[1], z: v[2] }
}

/** 原生 `{x,y,z}` → 脚本面 `[x,y,z]`（同上）。 */
function fromNativeVec3(v: { x: number; y: number; z: number }): Vec3 {
  return [v.x, v.y, v.z]
}

/** 句柄 → Shape：1D（vertex/edge/wire）登记为 kind:'curve'，其余为实体/面。 */
function adopt(handle: BrepHandle): Shape {
  const mesh = solidToShape(getBrepApi(), handle)
  const t = getOcctKernel().getShapeType(handle as never)
  if (t === 'vertex' || t === 'edge' || t === 'wire') {
    return fromBrepCurve(mesh, { solid: handle })
  }
  return fromBrep(mesh, { solid: handle })
}

// ─────────────────────────────────────────────────────────────────────────────
// 标量/数据型查询（普通函数形态 + kernel 断言）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 点是否在实体内（含边界，带容差）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name containsPoint
 * @note 平台 op：仅 occt 引擎（原生 containsPoint，L1 契约无对应成员）。
 *       非 occt 引擎执行前报 E_BREP_UNSUPPORTED。坐标收脚本面的 [x,y,z]。
 * @returns boolean 点是否在形状内。
 * @param shape - 被检测的形状（语义上是实体/壳）。type:Shape required:true
 * @param point - 待判定点 [x,y,z]。type:Vec3 required:true
 * @param tolerance - 判定容差（模型单位）。type:number required:false
 * @example
 * const inside = cad.containsPoint(box, [1, 1, 1])
 */
export function containsPoint(shape: Shape, point: Vec3, tolerance?: number): boolean {
  assertKernelFor('containsPoint', 'occt')
  const p = toNativeVec3(point, 'containsPoint', 'point')
  return getOcctKernel().containsPoint(occtHandleOf(shape, 'containsPoint') as never, p, tolerance)
}

/**
 * 两形状之间的最短距离。
 * @group 查询
 * @inputs 2
 * @async false
 * @qual ok
 * @name distanceBetween
 * @note 平台 op：仅 occt 引擎（原生 distanceBetween，BRepExtrema_DistShapeShape）。
 *       非 occt 引擎执行前报 E_BREP_UNSUPPORTED。
 * @returns number 最短距离（模型单位；相交为 0）。
 * @param a - 第一个形状。type:Shape required:true
 * @param b - 第二个形状。type:Shape required:true
 * @example
 * const gap = cad.distanceBetween(box1, box2)
 */
export function distanceBetween(a: Shape, b: Shape): number {
  assertKernelFor('distanceBetween', 'occt')
  const ha = occtHandleOf(a, 'distanceBetween')
  const hb = occtHandleOf(b, 'distanceBetween')
  return getOcctKernel().distanceBetween(ha as never, hb as never)
}

/**
 * 绕质心的惯性矩阵（row-major 3×3，长度 9；对称：[1]==[3]、[2]==[6]、[5]==[7]）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name inertia
 * @note 平台 op：仅 occt 引擎（原生 getInertia）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。
 * @returns number[] row-major 3×3 惯性矩阵。
 * @param shape - 被测量的形状。type:Shape required:true
 * @example
 * const m = cad.inertia(box)
 */
export function inertia(shape: Shape): number[] {
  assertKernelFor('inertia', 'occt')
  return getOcctKernel().getInertia(occtHandleOf(shape, 'inertia') as never)
}

/**
 * 线性质心（按边长加权的质心；wire/edge 用它与体积质心区分）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name linearCenterOfMass
 * @note 平台 op：仅 occt 引擎（原生 getLinearCenterOfMass）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。返回脚本面的 [x,y,z]（非 occt 的 {x,y,z} 对象）。
 *       **仅用于 wire/edge**：这是线框质心（按边长加权），实体上误差巨大；
 *       实体请用 `cad.volumeCenterOfMass`。
 * @returns Vec3 线性质心坐标 [x,y,z]。
 * @param shape - 被测量的形状。type:Shape required:true
 * @example
 * const c = cad.linearCenterOfMass(wire)
 */
export function linearCenterOfMass(shape: Shape): Vec3 {
  assertKernelFor('linearCenterOfMass', 'occt')
  return fromNativeVec3(getOcctKernel().getLinearCenterOfMass(occtHandleOf(shape, 'linearCenterOfMass') as never))
}

/**
 * 体积质心（实体/面集合的体积加权质心）。
 *
 * 与 `linearCenterOfMass`（线框质心，仅 occt）的区别：
 * - 本函数走 L1 契约 `getCenterOfMass`，**所有 BREP 引擎可用**（非平台 op）。
 * - 实体请用本函数；`linearCenterOfMass` 仅用于 wire/edge，实体上误差巨大。
 *
 * 返回脚本面统一数组惯例 `[x, y, z]`（与 `linearCenterOfMass` / 包围盒一致）；
 * TS/库面如需 `{x, y, z}` 对象形态，用 `measureVolumeProps`（`api/generated/measurement.ts`）。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name volumeCenterOfMass
 * @note 中立 op：直连 L1 测量面 `getCenterOfMass`，无引擎绑定，occt / smlib 上同一份
 *       `.faijs` 都跑。返回纯数据 `[x,y,z]`，不产 Shape。
 *       **请勿与 `linearCenterOfMass` 混淆**：后者是线框（wire/edge）质心，
 *       仅 occt 引擎可用，实体上结果不正确。
 * @returns Vec3 体积质心坐标 [x,y,z]。
 * @param shape - 目标实体（体积质心）。type:Shape required:true
 * @example
 * const c = cad.volumeCenterOfMass(part0)
 */
export function volumeCenterOfMass(shape: Shape): Vec3 {
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'volumeCenterOfMass requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  return fromNativeVec3(getBrepApi().getCenterOfMass(h0))
}

/**
 * 点到边的最近点（含该处切向与参数）。
 * @group 查询
 * @inputs 2
 * @async false
 * @qual ok
 * @name projectPointOnEdge
 * @note 平台 op：仅 occt 引擎（原生 projectPointOnEdge）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。返回体里的 point/tangent 是脚本面的 [x,y,z]。
 * @returns object { point: Vec3; tangent: Vec3; parameter: number }。
 * @param edge - 被投影的边。type:Shape required:true
 * @param point - 待投影点 [x,y,z]。type:Vec3 required:true
 * @example
 * const hit = cad.projectPointOnEdge(e, [3, 4, 0])
 */
export function projectPointOnEdge(
  edge: Shape,
  point: Vec3,
): { point: Vec3; tangent: Vec3; parameter: number } {
  assertKernelFor('projectPointOnEdge', 'occt')
  const p = toNativeVec3(point, 'projectPointOnEdge', 'point')
  const r = getOcctKernel().projectPointOnEdge(occtHandleOf(edge, 'projectPointOnEdge') as never, p)
  return { point: fromNativeVec3(r.point), tangent: fromNativeVec3(r.tangent), parameter: r.parameter }
}

/**
 * 点到面的最近点（三维坐标）。
 * @group 查询
 * @inputs 2
 * @async false
 * @qual ok
 * @name projectPointOnFace
 * @note 平台 op：仅 occt 引擎（原生 projectPointOnFace）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。要 UV 参数用 `uvFromPoint`。
 * @returns Vec3 面上的最近点 [x,y,z]。
 * @param face - 被投影的面。type:Shape required:true
 * @param point - 待投影点 [x,y,z]。type:Vec3 required:true
 * @example
 * const p = cad.projectPointOnFace(f, [3, 4, 5])
 */
export function projectPointOnFace(face: Shape, point: Vec3): Vec3 {
  assertKernelFor('projectPointOnFace', 'occt')
  const p = toNativeVec3(point, 'projectPointOnFace', 'point')
  return fromNativeVec3(getOcctKernel().projectPointOnFace(occtHandleOf(face, 'projectPointOnFace') as never, p))
}

/**
 * UV 点相对面边界的分类（BRepClass_FaceClassifier）。
 * @group 查询
 * @inputs 3
 * @async false
 * @qual ok
 * @name classifyPointOnFace
 * @note 平台 op：仅 occt 引擎（原生 classifyPointOnFace）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。
 * @returns string 'in' | 'on' | 'out'。
 * @param face - 被判定的面。type:Shape required:true
 * @param u - U 参数。type:number required:true
 * @param v - V 参数。type:number required:true
 * @example
 * const cls = cad.classifyPointOnFace(f, 0.5, 0.5)
 */
export function classifyPointOnFace(face: Shape, u: number, v: number): PointClassification {
  assertKernelFor('classifyPointOnFace', 'occt')
  if (typeof u !== 'number' || !Number.isFinite(u) || typeof v !== 'number' || !Number.isFinite(v)) {
    throw faijsError('E_CLASSIFYPOINTONFACE_BAD_UV', 'u and v must be finite numbers', { hint: 'classifyPointOnFace 的 u/v 必须是有限数（面参数域参数）。' })
  }
  return getOcctKernel().classifyPointOnFace(occtHandleOf(face, 'classifyPointOnFace') as never, u, v)
}

/**
 * 三维点 → 面的 UV 参数。
 * @group 查询
 * @inputs 2
 * @async false
 * @qual ok
 * @name uvFromPoint
 * @note 平台 op：仅 occt 引擎（原生 uvFromPoint）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。
 * @returns object { u: number; v: number }。
 * @param face - 目标面。type:Shape required:true
 * @param point - 三维点 [x,y,z]。type:Vec3 required:true
 * @example
 * const { u, v } = cad.uvFromPoint(f, [1, 2, 0])
 */
export function uvFromPoint(face: Shape, point: Vec3): { u: number; v: number } {
  assertKernelFor('uvFromPoint', 'occt')
  const p = toNativeVec3(point, 'uvFromPoint', 'point')
  return getOcctKernel().uvFromPoint(occtHandleOf(face, 'uvFromPoint') as never, p)
}

/**
 * 顶点坐标。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name vertexPosition
 * @note 平台 op：仅 occt 引擎（原生 vertexPosition）。非 occt 引擎执行前报
 *       E_BREP_UNSUPPORTED。返回脚本面的 [x,y,z]。
 * @returns Vec3 顶点坐标 [x,y,z]。
 * @param vertex - 顶点形状。type:Shape required:true
 * @example
 * const p = cad.vertexPosition(v)
 */
export function vertexPosition(vertex: Shape): Vec3 {
  assertKernelFor('vertexPosition', 'occt')
  const handle = occtHandleOf(vertex, 'vertexPosition') as never
  const kernel = getOcctKernel()
  const t = String(kernel.getShapeType(handle)).toLowerCase()
  if (t !== 'vertex') {
    throw faijsError('E_VERTEXPOSITION_NOT_VERTEX', `vertexPosition expects a vertex shape (got ${t})`, { hint: 'vertexPosition 需要顶点形状：从 cad.vertices(shape) 或拓扑顶点列表取得 vertex 后再传入。' })
  }
  return fromNativeVec3(kernel.vertexPosition(handle))
}

/**
 * 子形状计数（不物化逐个子形状句柄）。
 * @group 查询
 * @inputs 2
 * @async false
 * @qual ok
 * @name subShapeCount
 * @note 平台 op：仅 occt 引擎（原生 subShapeCount；L1 契约只有 getSubShapes，
 *       计数能力是 occt 独有）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。
 * @returns number 该类子形状的个数。
 * @param shape - 被统计的形状。type:Shape required:true
 * @param type - 子形状类型（vertex/edge/wire/face/shell/solid）。type:string required:true
 * @example
 * const n = cad.subShapeCount(box, 'face')
 */
export function subShapeCount(shape: Shape, type: SubShapeType): number {
  assertKernelFor('subShapeCount', 'occt')
  if (!SUB_SHAPE_TYPES.includes(type)) {
    throw faijsError('E_SUBSHAPECOUNT_BAD_TYPE', `type must be one of ${SUB_SHAPE_TYPES.join('/')} (got ${String(type)})`, { hint: 'subShapeCount 的 type 必须是 face/edge/vertex/solid 等受支持拓扑类型。' })
  }
  return getOcctKernel().subShapeCount(occtHandleOf(shape, 'subShapeCount') as never, type)
}

/**
 * 遍历全部子形状（递归展平，返回 Shape[]）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name iterShapes
 * @note 平台 op：仅 occt 引擎（原生 iterShapes；L1 契约的 getSubShapes 只按类型单层取）。
 *       非 occt 引擎执行前报 E_BREP_UNSUPPORTED。
 *       返回 Shape 数组（非单个 Shape）⇒ 普通函数形态，与 shape-type 同口径。
 * @returns Shape[] 子形状列表（vertex/edge/wire 形态为 curve）。
 * @param shape - 被遍历的形状。type:Shape required:true
 * @example
 * const subs = cad.iterShapes(box)
 */
export function iterShapes(shape: Shape): Shape[] {
  assertKernelFor('iterShapes', 'occt')
  const kernel = getOcctKernel()
  const root = occtHandleOf(shape, 'iterShapes') as never
  // occt-wasm `iterShapes` 只返回**直接子形状**（一层）。faijs 契约是递归展平
  // 全部子形状（TopExp_Explorer 语义，前序：solid → shell → face → wire → edge →
  // vertex），子形状共享时按 isSame 去重（hashCode 分桶降低 O(n²) 开销）。
  const handles: BrepHandle[] = []
  const buckets = new Map<number, BrepHandle[]>()
  const seen = (h: BrepHandle): boolean => {
    const hash = kernel.hashCode(h as never, 0x7fffffff)
    const bucket = buckets.get(hash)
    if (bucket) {
      for (const s of bucket) {
        if (kernel.isSame(s as never, h as never)) return true
      }
      bucket.push(h)
    } else {
      buckets.set(hash, [h])
    }
    return false
  }
  const visit = (h: BrepHandle): void => {
    const children = (kernel.iterShapes(h as never) as unknown as BrepHandle[] | undefined) ?? []
    for (const child of children) {
      if (seen(child)) continue
      handles.push(child)
      visit(child)
    }
  }
  visit(root as BrepHandle)
  return handles.map(adopt)
}

// ─────────────────────────────────────────────────────────────────────────────
// liftCurve2d — 2D 点集 → 平面 wire（返回 Shape ⇒ defineOp）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 liftCurve2dToPlane（脚本面收 [x,y]，此处转成 {x,y}）。 */
function liftCurve2dBrep(
  points2d: Array<[number, number]>,
  planeOrigin: Vec3,
  planeZ: Vec3,
  planeX: Vec3,
): Shape {
  if (!Array.isArray(points2d) || points2d.length < 2) {
    throw faijsError('E_LIFTCURVE2D_TOO_FEW_POINTS', 'liftCurve2d requires at least 2 points', { hint: 'liftCurve2d 至少需要 2 个二维点。' })
  }
  const pts = points2d.map((p, i) => {
    if (!Array.isArray(p) || p.length !== 2 || p.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      throw faijsError('E_LIFTCURVE2D_BAD_POINT', `points2d[${i}] must be a finite [x,y]`, { hint: 'liftCurve2d 的每个点必须是有限二维坐标 [x, y]。' })
    }
    return { x: p[0], y: p[1] }
  })
  const o = toNativeVec3(planeOrigin, 'liftCurve2d', 'planeOrigin')
  const z = toNativeVec3(planeZ, 'liftCurve2d', 'planeZ')
  const x = toNativeVec3(planeX, 'liftCurve2d', 'planeX')
  const handle = getOcctKernel().liftCurve2dToPlane(pts, o, z, x) as unknown as BrepHandle
  return fromBrepCurve(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 把 2D 点集抬升到指定平面上，构造平面 wire。
 * @group 创建
 * @inputs 4
 * @async false
 * @qual ok
 * @name liftCurve2d
 * @note 平台 op：仅 occt 引擎（原生 liftCurve2dToPlane，L1 契约无对应成员）。
 *       非 occt 引擎执行前报错；brep_mock 不拦截。
 *       坐标收 `[x,y]` 数对（脚本面习惯），内部转成上游的 `{x,y}` 对象；
 *       planeZ/planeX 须非零且互不平行。
 * @returns Shape 平面上的 wire（登记为 kind:'curve'）。
 * @param points2d - 2D 点集 [[x,y], …]（≥2 点）。type:Array required:true
 * @param planeOrigin - 平面原点 [x,y,z]。type:Vec3 required:true
 * @param planeZ - 平面法向 [x,y,z]（非零）。type:Vec3 required:true
 * @param planeX - 平面内 X 轴方向 [x,y,z]（非零）。type:Vec3 required:true
 * @example
 * const w = cad.liftCurve2d([[0,0],[10,0],[10,5]], [0,0,0], [0,0,1], [1,0,0])
 */
export const liftCurve2d = defineOp({
  name: 'liftCurve2d',
  brep(points2d: Array<[number, number]>, planeOrigin: Vec3, planeZ: Vec3, planeX: Vec3) {
    return liftCurve2dBrep(points2d, planeOrigin, planeZ, planeX)
  },
  kernel: 'occt',

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// commonCells — ≥2 输入的重叠区域（干涉/通用熔合胞元，返回 Shape ⇒ defineOp）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 intersectionCells（≥2 输入，不足则报错）。 */
function commonCellsBrep(shapes: Shape[]): Shape {
  if (!Array.isArray(shapes) || shapes.length < 2) {
    throw faijsError('E_COMMONCELLS_TOO_FEW', 'commonCells requires at least 2 shapes', { hint: 'commonCells 至少需要两个形状。' })
  }
  const handles = shapes.map((s, i) => {
    if (!s) throw faijsError('E_COMMONCELLS_MISSING_ARG', `shapes[${i}] is empty`, { hint: 'commonCells 的形状数组里不能有空元素，检查每个输入。' })
    return occtHandleOf(s, 'commonCells')
  })
  const handle = getOcctKernel().intersectionCells(handles as never[]) as unknown as BrepHandle
  return fromBrep(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 求多个形状的重叠区域（通用熔合胞元，常用于干涉检查）。
 * @group 布尔
 * @inputs 1
 * @async false
 * @qual ok
 * @name commonCells
 * @note 平台 op：仅 occt 引擎（原生 intersectionCells；与 `intersect` 的区别：
 *       后者是两形状求交，本 op 支持 ≥2 输入并返回全部重叠胞元）。
 *       非 occt 引擎执行前报错；brep_mock 不拦截。
 * @returns Shape 重叠区域（无重叠时为空复合体）。
 * @param shapes - 输入形状数组（≥2）。type:Shape[] required:true
 * @example
 * const overlap = cad.commonCells([boxA, boxB, boxC])
 */
export const commonCells = defineOp({
  name: 'commonCells',
  brep(shapes: Shape[]) {
    return commonCellsBrep(shapes)
  },
  kernel: 'occt',

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// BREP introspection — shapeInfo / faceDetails (I-7, L1 contract, all engines)
// ─────────────────────────────────────────────────────────────────────────────

/** Surface type counts returned by `shapeInfo`. */
export interface SurfaceTypeCounts {
  plane?: number
  cylinder?: number
  cone?: number
  sphere?: number
  torus?: number
  bspline?: number
  other?: number
}

/** Result of `shapeInfo` — aggregate shape statistics. */
export interface ShapeInfoResult {
  faces: number
  edges: number
  vertices: number
  solids: number
  watertight: boolean
  valid: boolean
  roleTableStatus: 'present' | 'empty' | 'absent'
  lineageStatus: 'present' | 'empty' | 'absent'
  surfaceTypes: SurfaceTypeCounts
}

/**
 * Exact analytic surface parameters carried by `FaceDetail.params` (JSON-friendly
 * mirror of the kernel's `surfaceData` snapshot: vectors are `[x,y,z]` tuples;
 * `semiAngle` stays in the kernel's native radians — multiply by `RADIAN` for degrees).
 */
export interface FaceParams {
  kind: string
  location?: Vec3
  axis?: Vec3
  xDirection?: Vec3
  isDirect?: boolean
  normal?: Vec3
  radius?: number
  refRadius?: number
  semiAngle?: number
  majorRadius?: number
  minorRadius?: number
  bspline?: {
    degreeU: number
    degreeV: number
    poles: Vec3[][]
    weights?: number[][]
    knotsU: number[]
    knotsV: number[]
    multiplicitiesU: number[]
    multiplicitiesV: number[]
    periodicU: boolean
    periodicV: boolean
  }
}

/** `faceDetails` 可选采样参数：UV 参数域每方向均匀取 countU/countV 个点（缺省 5，≥2）。 */
export interface FaceDetailOptions {
  sample?: { countU?: number; countV?: number }
}

/** 2D UV 参数域矩形（原生宿主面参数空间或 NURBS 节点定义域）。 */
export interface FaceUvDomain {
  uMin: number
  uMax: number
  vMin: number
  vMax: number
}

/** Options for `cad.pcurves`. */
export interface PcurveOptions {
  /** `'reconstructed'` (default) samples host UV; `'native'` reads kernel stored pcurves via `curveOnSurfaceData`. */
  source?: 'reconstructed' | 'native'
}

/** One 2D parameter-space curve (p-curve) of an edge on its host face. */
export interface PcurveData {
  /** Curve kind: reconstructed gives `'line'|'circle'|'bspline'`; native gives `'line'|'circle'|'ellipse'|'hyperbola'|'parabola'|'bspline'|'bezier'|'offset'|'other'`. */
  kind: string
  /** Line: point at `first` in host UV. */
  point?: [number, number]
  /** Line: direction per unit edge parameter in host UV. */
  direction?: [number, number]
  /** Circle: centre in host UV. */
  center?: [number, number]
  /** Circle: radius in host UV. */
  radius?: number
  /** B-spline degree. */
  degree?: number
  /** B-spline distinct knots. */
  knots?: number[]
  /** B-spline knot multiplicities (same order as `knots`). */
  multiplicities?: number[]
  /** B-spline 2D poles `[u, v]`. */
  poles?: Array<[number, number]>
  /** B-spline weights (all 1 for non-rational). */
  weights?: number[]
  /** P-curve parameter domain start. */
  first: number
  /** P-curve parameter domain end. */
  last: number
  /** Max residual (UV units) of the reconstructed curve against projected edge samples. */
  fitError?: number
  /** Origin of the p-curve: native mode writes `'native'`; reconstructed mode omits this field. */
  source?: 'reconstructed' | 'native'
  /** Native mode: `first`/`last` are the p-curve parameter domain; edge parameter domain is in `edgeFirst`/`edgeLast`. */
  parameterDomain?: 'native'
  /** Coefficient-bearing outputs: whether distinct `knots` endpoints match `[first, last]` within 1e-9. */
  domainAligned?: boolean
  /** Conic 2D X basis (circle/parabola use xDirection; ellipse/hyperbola use majorDirection). */
  xDir?: [number, number]
  /** Conic 2D Y basis `s * (-xDir[1], xDir[0])`, with `s = axis.z >= 0 ? 1 : -1`. */
  yDir?: [number, number]
  /** Ellipse/hyperbola major radius. */
  majorRadius?: number
  /** Ellipse/hyperbola minor radius. */
  minorRadius?: number
  /** Parabola vertex at `t = 0` (distinct from line `point` at `first`). */
  vertex?: [number, number]
  /** Parabola focal length `f` in `P(t) = vertex + (t^2/(4f)) xDir + t yDir`. */
  focal?: number
  /** Whether coefficient-bearing bspline/bezier/offset/other output is rational. */
  rational?: boolean
  /** Native underlying bspline periodicity (coefficients are not trimmed here). */
  periodic?: boolean
  /** 3D model-space reference tolerance `max(shapeTolerance(edge), shapeTolerance(face))`, not a UV distance bound. */
  tolerance?: number
  /** True for analytic closed forms or native bspline/bezier coefficients; false for offset/other conversions. */
  exact?: boolean
}

/** One edge's p-curve on a host face. */
export interface EdgePcurve extends PcurveData {
  /** Edge index within the face (`getSubShapes(face, 'edge')`). */
  edgeIndex: number
  /** Original edge parameter domain start. */
  edgeFirst?: number
  /** Original edge parameter domain end. */
  edgeLast?: number
}

/** Per-face p-curve set returned by `cad.pcurves`. */
export interface FacePcurves {
  /** Face index within the input shape (`getSubShapes(shape, 'face')`). */
  faceIndex: number
  /** Host face surface type. */
  surfaceType: string
  /** Exact native UV bounds (`BRepTools::UVBounds`) of the host face. */
  nativeUvBounds?: FaceUvDomain
  /** Reconstructed 2D p-curves, one per boundary edge on this face. */
  pcurves: EdgePcurve[]
}

/** `faceDetails` 返回的按参数采样点（角度/参数均为内核原生单位）。 */
export interface SurfaceSamples {
  /** U 参数序列。 */
  paramsU: number[]
  /** V 参数序列。 */
  paramsV: number[]
  /** 点阵：`points[i][j]` 对应 `(paramsU[i], paramsV[j])` 的 3D 点。 */
  points: Vec3[][]
}

/** Per-face detail returned by `faceDetails`. */
export interface FaceDetail {
  index: number
  surfaceType: string
  /** Cylinder/sphere radius when the engine reports exact surface parameters. */
  radius?: number
  /** Axis of revolution (cylinder/cone/sphere/torus) when reported. */
  axis?: Vec3
  /** A point on the surface (plane location / cylinder origin / sphere center / cone apex). */
  location?: Vec3
  area: number
  /** Outward unit normal at the centre of the face's UV bounds (orientation applied). */
  normal?: Vec3
  /** Exact analytic surface parameters (absent when the engine has no `surfaceData`). */
  params?: FaceParams
  /**
   * 宿主面**原生参数空间**上的精确 UV 包围盒（`BRepTools::UVBounds(face)`，不是采样数组首尾近似）。
   * 周期面跨缝时 `uMax - uMin` 可以大于/等于周期；用于 pcurve 与 `pointOnSurface` 求值。
   */
  nativeUvBounds?: FaceUvDomain
  /**
   * 当返回 `params.bspline` 时，该 NURBS 面自身的参数定义域
   * `[knotsU[degreeU], knotsU[last-degreeU]] × [knotsV[degreeV], knotsV[last-degreeV]]`。
   * 与 `nativeUvBounds` 可能相差平移/缩放（例如 revolution 面转 NURBS 后 U 平移 2π）。
   */
  bsplineUvDomain?: FaceUvDomain
  /** 按参数采样点（仅在调用 `faceDetails(shape, { sample })` 时给出）。 */
  samples?: SurfaceSamples
}

/** JSON-friendly mirror of `BrepCurveSnapshot` returned by `edgeDetails` (`first`/`last` in kernel radians). */
export interface EdgeCurveParams {
  kind: string
  point?: Vec3
  direction?: Vec3
  center?: Vec3
  axis?: Vec3
  xDirection?: Vec3
  majorDirection?: Vec3
  vertex?: Vec3
  radius?: number
  majorRadius?: number
  minorRadius?: number
  focal?: number
  bspline?: {
    degree: number
    rational: boolean
    periodic: boolean
    knots: number[]
    multiplicities: number[]
    poles: number[]
    weights: number[]
  }
  first: number
  last: number
}

/** `edgeDetails` 可选采样参数：均匀取 `count` 个参数点（缺省 17，≥2）或显式 `params` 数组。 */
export interface EdgeDetailOptions {
  sample?: { count?: number; params?: number[] }
}

/** `edgeDetails` 返回的按参数采样点。 */
export interface EdgeSamples {
  /** 采样参数（内核原生参数单位，与 `a`/`b` 同）。 */
  params: number[]
  /** 与 `params` 一一对应的 3D 点。 */
  points: Vec3[]
}

/** Per-edge detail returned by `edgeDetails`. */
export interface EdgeDetail {
  index: number
  /** Kernel curve-type tag (line / circle / ellipse / hyperbola / parabola / bspline / …). */
  curveKind: string
  /** Point at curve parameter `a` (kernel `curvePointAtParam(edge, a)`). */
  p1: Vec3
  /** Point at curve parameter `b`. */
  p2: Vec3
  /** First parameter of the edge on its basis curve (kernel native units, radians for conics). */
  a: number
  /** Last parameter of the edge on its basis curve. */
  b: number
  /** Exact analytic curve parameters (absent when the engine has no `curveData`). */
  curve?: EdgeCurveParams
  /** 按参数采样点（仅在调用 `edgeDetails(shape, { sample })` 时给出）。 */
  samples?: EdgeSamples
}

/**
 * 形状内省：返回面/边/顶点/实体计数、水密性判定与曲面类型分布。
 *
 * 只读操作：不改形状、不进布尔。所有 BREP 引擎可用（L1 契约 `getSubShapes` +
 * `surfaceType` + `getSurfaceArea`）。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name shapeInfo
 * @note 中立 op：直连 L1 契约，无引擎绑定。`watertight` 判定基于：
 *       solid 存在且面/边计数 > 0。曲面类型经 `surfaceType` 枚举。
 * @returns object { faces, edges, vertices, solids, watertight, surfaceTypes }。
 * @param shape - 被内省的形状。type:Shape required:true
 * @example
 * const info = cad.shapeInfo(part0)
 * console.log(info.faces, info.surfaceTypes.cylinder)
 */
export function shapeInfo(shape: Shape): ShapeInfoResult {
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'shapeInfo requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  const api = getBrepApi()
  const occ = occurrenceMetricsOf(shape, api, h0)
  const faces = occ ? [] : api.getSubShapes(h0, 'face' as never)
  const edges = occ ? [] : api.getSubShapes(h0, 'edge' as never)
  const vertices = occ ? [] : api.getSubShapes(h0, 'vertex' as never)
  const solids = occ ? [] : api.getSubShapes(h0, 'solid' as never)
  const faceCount = occ ? occ.faceCount : faces.length
  const edgeCount = occ ? occ.edgeCount : edges.length
  const vertexCount = occ ? occ.vertexCount : vertices.length
  const solidCount = occ ? occ.solidCount : solids.length

  // Surface type distribution
  const surfaceTypes: SurfaceTypeCounts = occ ? { ...occ.surfaceTypes } : {}
  for (const f of faces) {
    const st = api.surfaceType(f)
    const key = st === 'plane' || st === 'cylinder' || st === 'cone' ||
      st === 'sphere' || st === 'torus' || st === 'bspline' ? st : 'other'
    surfaceTypes[key] = (surfaceTypes[key] ?? 0) + 1
  }

  const watertight = solidCount > 0 && edgeCount > 0 && faceCount > 0

  // Release sub-shape handles
  for (const h of [...faces, ...edges, ...vertices, ...solids]) {
    try { api.release(h) } catch { /* best-effort */ }
  }

  const lineage = lineageOfShape(shape)
  let roleTableStatus: 'present' | 'empty' | 'absent'
  if (lineage === undefined) roleTableStatus = 'absent'
  else if (lineage.generated.face !== undefined || lineage.incoming.length > 0) roleTableStatus = 'present'
  else roleTableStatus = 'empty'
  const valid = (() => {
    try { return api.isValid(h0) } catch { return false }
  })()
  return {
    faces: faceCount,
    edges: edgeCount,
    vertices: vertexCount,
    solids: solidCount,
    watertight,
    valid,
    roleTableStatus,
    lineageStatus: roleTableStatus,
    surfaceTypes,
  }
}

/** BrepVec3 → script-face tuple. */
function bpToVec3(v: BrepVec3): Vec3 {
  return [v.x, v.y, v.z]
}

/** BrepCurveSnapshot → JSON-friendly EdgeCurveParams. */
function curveSnapshotToParams(c: BrepCurveSnapshot): EdgeCurveParams {
  const bsplineOf = (d: BrepNurbsCurveData): EdgeCurveParams['bspline'] => ({
    degree: d.degree,
    rational: d.rational,
    periodic: d.periodic,
    knots: Array.from(d.knots),
    multiplicities: Array.from(d.multiplicities),
    poles: Array.from(d.poles),
    weights: Array.from(d.weights),
  })
  switch (c.kind) {
    case 'line':
      return { kind: 'line', point: bpToVec3(c.point), direction: bpToVec3(c.direction), first: c.first, last: c.last }
    case 'circle':
      return {
        kind: 'circle',
        center: bpToVec3(c.center),
        axis: bpToVec3(c.axis),
        xDirection: bpToVec3(c.xDirection),
        radius: c.radius,
        first: c.first,
        last: c.last,
      }
    case 'ellipse':
    case 'hyperbola':
      return {
        kind: c.kind,
        center: bpToVec3(c.center),
        axis: bpToVec3(c.axis),
        majorDirection: bpToVec3(c.majorDirection),
        majorRadius: c.majorRadius,
        minorRadius: c.minorRadius,
        first: c.first,
        last: c.last,
      }
    case 'parabola':
      return {
        kind: 'parabola',
        vertex: bpToVec3(c.vertex),
        axis: bpToVec3(c.axis),
        xDirection: bpToVec3(c.xDirection),
        focal: c.focal,
        first: c.first,
        last: c.last,
      }
    case 'bspline':
      return { kind: 'bspline', bspline: bsplineOf(c.bspline), first: c.first, last: c.last }
    default:
      return {
        kind: c.kind,
        ...(c.bspline !== undefined ? { bspline: bsplineOf(c.bspline) } : {}),
        first: c.first,
        last: c.last,
      }
  }
}

/** BrepSurfaceSnapshot → JSON-friendly FaceParams. */
function surfaceSnapshotToParams(s: BrepSurfaceSnapshot): FaceParams {
  const out: FaceParams = { kind: s.kind }
  switch (s.kind) {
    case 'plane':
      out.normal = bpToVec3(s.normal)
      out.location = bpToVec3(s.location)
      if (s.xDirection !== undefined) out.xDirection = bpToVec3(s.xDirection)
      if (s.isDirect !== undefined) out.isDirect = s.isDirect
      return out
    case 'cylinder':
      out.radius = s.radius
      out.location = bpToVec3(s.location)
      out.axis = bpToVec3(s.axis)
      if (s.xDirection !== undefined) out.xDirection = bpToVec3(s.xDirection)
      if (s.isDirect !== undefined) out.isDirect = s.isDirect
      return out
    case 'cone':
      out.refRadius = s.refRadius
      out.semiAngle = s.semiAngle
      out.location = bpToVec3(s.location)
      out.axis = bpToVec3(s.axis)
      if (s.xDirection !== undefined) out.xDirection = bpToVec3(s.xDirection)
      if (s.isDirect !== undefined) out.isDirect = s.isDirect
      return out
    case 'sphere':
      out.radius = s.radius
      out.location = bpToVec3(s.location)
      if (s.axis !== undefined) out.axis = bpToVec3(s.axis)
      if (s.xDirection !== undefined) out.xDirection = bpToVec3(s.xDirection)
      if (s.isDirect !== undefined) out.isDirect = s.isDirect
      return out
    case 'torus':
      out.majorRadius = s.majorRadius
      out.minorRadius = s.minorRadius
      out.location = bpToVec3(s.location)
      if (s.axis !== undefined) out.axis = bpToVec3(s.axis)
      if (s.xDirection !== undefined) out.xDirection = bpToVec3(s.xDirection)
      if (s.isDirect !== undefined) out.isDirect = s.isDirect
      return out
    default: {
      if (s.bspline !== undefined) {
        const b = s.bspline
        out.bspline = {
          degreeU: b.degreeU,
          degreeV: b.degreeV,
          poles: b.poles.map((row) => row.map(bpToVec3)),
          ...(b.weights !== undefined ? { weights: b.weights.map((row) => Array.from(row)) } : {}),
          knotsU: Array.from(b.knotsU),
          knotsV: Array.from(b.knotsV),
          multiplicitiesU: Array.from(b.multiplicitiesU),
          multiplicitiesV: Array.from(b.multiplicitiesV),
          periodicU: b.periodicU,
          periodicV: b.periodicV,
        }
      }
      return out
    }
  }
}

/**
 * 逐面内省：返回每个面的曲面类型、面积与解析参数等明细。
 *
 * 按需调用（大件全量遍历有开销）。只读操作，不改形状。所有 BREP 引擎可用。
 * 引擎不支持精确曲面参数（无 L1 `surfaceData`）时 radius/axis/location/normal/params
 * 为 undefined（降级而非抛错）。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name faceDetails
 * @note 中立 op：直连 L1 契约 `getSubShapes('face')` + `surfaceType` +
 *       `getSurfaceArea`，并尽力读取可选 `surfaceData` 与 `surfaceNormal`
 *       （uvBounds 中心处的朝外单位法向，已含面 orientation）。无 `surfaceData`
 *       的引擎（smlib）只给 index/surfaceType/area/normal。
 * @note GOTCHA: compound 输入按 OCCT `getSubShapes('face')` 枚举——共享 TShape 的重复成员只出现一次（唯一 TShape 视图），与 `validateSolid` / 测量名册 / `shapeInfo` 的逐成员出现次数口径不同；重复成员请用 `cad.compound({ members, dedupe: true })` 或看高层统计。
 * @returns object[] 每个面的明细 `Array<{ index, surfaceType, radius?, axis?, location?, area, normal?, params?, samples? }>`。
 * @param shape - 被内省的形状。type:Shape required:true
 * @param opts - 可选 `{ sample: { countU?, countV? } }`：启用后每面附 `samples` 参数点阵（点阵 `points[i][j]` 对应 `(paramsU[i], paramsV[j])`），用于 B 样条按参数采样。type:object required:false
 * @example
 * const details = cad.faceDetails(part0)
 * details.forEach(d => console.log(d.index, d.surfaceType, d.radius, d.normal))
 * const sampled = cad.faceDetails(part0, { sample: { countU: 9, countV: 9 } })
 */
export function faceDetails(shape: Shape, opts?: FaceDetailOptions): FaceDetail[] {
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'faceDetails requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  const sampleCfg = opts?.sample
  if (sampleCfg !== undefined) {
    const cu = sampleCfg.countU ?? 5
    const cv = sampleCfg.countV ?? 5
    if (!Number.isInteger(cu) || cu < 2 || !Number.isInteger(cv) || cv < 2) {
      throw faijsError('E_FACE_DETAILS_BAD_INPUT', `faceDetails sample countU/countV must be integers >= 2, got ${JSON.stringify({ countU: cu, countV: cv })}`, { hint: 'faceDetails 的采样参数 countU/countV 必须是 >=2 的整数。' })
    }
  }
  const api = getBrepApi()
  const faces = api.getSubShapes(h0, 'face' as never)
  const result: FaceDetail[] = []
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]!
    const surfaceType = api.surfaceType(f)
    const area = api.getSurfaceArea(f)
    const detail: FaceDetail = { index: i, surfaceType, area }
    if (api.surfaceData !== undefined) {
      let snap: BrepSurfaceSnapshot | undefined
      try {
        snap = api.surfaceData(f)
      } catch {
        snap = undefined
      }
      if (snap !== undefined) {
        detail.params = surfaceSnapshotToParams(snap)
        if (snap.kind === 'cylinder' || snap.kind === 'sphere') detail.radius = snap.radius
        if (snap.kind === 'cylinder' || snap.kind === 'cone' || snap.kind === 'sphere' || snap.kind === 'torus') {
          detail.location = bpToVec3(snap.location)
          if (snap.axis !== undefined) detail.axis = bpToVec3(snap.axis)
        } else if (snap.kind === 'plane') {
          detail.location = bpToVec3(snap.location)
        }
      }
    }
    let ub: BrepUvBounds | undefined
    try {
      ub = api.uvBounds(f)
      detail.nativeUvBounds = { uMin: ub.uMin, uMax: ub.uMax, vMin: ub.vMin, vMax: ub.vMax }
    } catch {
      /* best-effort */
    }
    if (detail.params?.bspline !== undefined) {
      const dom = bsplineDomainOf(detail.params.bspline)
      if (dom !== undefined) detail.bsplineUvDomain = dom
    }
    // Outward unit normal at the centre of the UV bounds (kernel applies face orientation).
    try {
      if (ub !== undefined) {
        const n = api.surfaceNormal(f, (ub.uMin + ub.uMax) / 2, (ub.vMin + ub.vMax) / 2)
        detail.normal = bpToVec3(n)
      }
    } catch {
      /* best-effort */
    }
    if (sampleCfg !== undefined && ub !== undefined) {
      const cu = sampleCfg.countU ?? 5
      const cv = sampleCfg.countV ?? 5
      const paramsU: number[] = []
      const paramsV: number[] = []
      for (let iu = 0; iu < cu; iu++) paramsU.push(ub.uMin + ((ub.uMax - ub.uMin) * iu) / (cu - 1))
      for (let iv = 0; iv < cv; iv++) paramsV.push(ub.vMin + ((ub.vMax - ub.vMin) * iv) / (cv - 1))
      const points: Vec3[][] = paramsU.map((u) =>
        paramsV.map((v) => bpToVec3(api.pointOnSurface(f, u, v))),
      )
      detail.samples = { paramsU, paramsV, points }
    }
    result.push(detail)
    try { api.release(f) } catch { /* best-effort */ }
  }
  return result
}

function expandedKnots(knots: readonly number[], mults: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < knots.length; i++) {
    const m = Math.max(1, Math.round(mults[i] ?? 1))
    for (let j = 0; j < m; j++) out.push(knots[i]!)
  }
  return out
}

function bsplineDomainOf(b: NonNullable<FaceParams['bspline']>): FaceUvDomain | undefined {
  const ku = expandedKnots(b.knotsU, b.multiplicitiesU)
  const kv = expandedKnots(b.knotsV, b.multiplicitiesV)
  if (ku.length < b.degreeU + 1 || kv.length < b.degreeV + 1) return undefined
  const uMin = ku[b.degreeU]!
  const uMax = ku[ku.length - 1 - b.degreeU]!
  const vMin = kv[b.degreeV]!
  const vMax = kv[kv.length - 1 - b.degreeV]!
  if (![uMin, uMax, vMin, vMax].every((x) => Number.isFinite(x))) return undefined
  return { uMin, uMax, vMin, vMax }
}

function isUPeriodicSurface(t: string): boolean {
  const s = t.toLowerCase()
  return s === 'cylinder' || s === 'sphere' || s === 'cone' || s === 'torus' || s === 'revolution'
}

function reconstructEdgePcurve(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  face: BrepHandle,
  edge: BrepHandle,
  edgeIndex: number,
  periodU: number | undefined,
): EdgePcurve {
  let pr: { first: number; last: number }
  try {
    pr = api.curveParameters(edge)
  } catch {
    return { edgeIndex, kind: 'unknown', first: 0, last: 1 }
  }
  const n = 32
  const uvPts: Array<[number, number]> = []
  let prevU: number | undefined
  for (let i = 0; i <= n; i++) {
    const t = pr.first + ((pr.last - pr.first) * i) / n
    let p: { x: number; y: number; z: number }
    try { p = api.curvePointAtParam(edge, t) } catch { continue }
    let uv: { u: number; v: number }
    try { uv = raw.uvFromPoint(face as never, p as never) } catch { continue }
    let u = uv.u
    if (periodU !== undefined && prevU !== undefined) {
      let du = u - prevU
      while (du > periodU / 2) { u -= periodU; du = u - prevU }
      while (du < -periodU / 2) { u += periodU; du = u - prevU }
    }
    prevU = u
    uvPts.push([u, uv.v])
  }
  if (uvPts.length < 2) {
    return { edgeIndex, edgeFirst: pr.first, edgeLast: pr.last, kind: 'unknown', first: pr.first, last: pr.last }
  }
  // Closed edge: drop repeated end point for circle / periodic fit.
  let closed: boolean
  try { closed = raw.curveIsClosed(edge as never) } catch { closed = false }
  const firstPt = uvPts[0]!
  const lastPt = uvPts[uvPts.length - 1]!
  if (closed && uvPts.length > 2 && Math.hypot(firstPt[0] - lastPt[0], firstPt[1] - lastPt[1]) < 1e-9 * Math.max(1, Math.abs(firstPt[0]), Math.abs(firstPt[1]))) {
    uvPts.pop()
  }
  const span = pr.last - pr.first

  // Line check.
  if (!closed && span > 0) {
    const a = uvPts[0]!
    const b = uvPts[uvPts.length - 1]!
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    if (len > 1e-12) {
      let maxPerp = 0
      for (const q of uvPts) {
        const perp = Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / len
        if (perp > maxPerp) maxPerp = perp
      }
      if (maxPerp <= Math.max(1e-9, 1e-6 * len)) {
        return {
          edgeIndex,
          edgeFirst: pr.first,
          edgeLast: pr.last,
          kind: 'line',
          point: [a[0], a[1]],
          direction: [dx / span, dy / span],
          first: pr.first,
          last: pr.last,
          fitError: maxPerp,
        }
      }
    }
  }

  // Circle check for closed UV loops.
  if (closed && uvPts.length >= 6) {
    let cu = 0
    let cv = 0
    for (const q of uvPts) { cu += q[0]; cv += q[1] }
    cu /= uvPts.length
    cv /= uvPts.length
    let rMin = Infinity
    let rMax = 0
    for (const q of uvPts) {
      const r = Math.hypot(q[0] - cu, q[1] - cv)
      if (r < rMin) rMin = r
      if (r > rMax) rMax = r
    }
    const rAvg = (rMin + rMax) / 2
    if (rAvg > 1e-12 && rMax - rMin <= Math.max(1e-7, 1e-4 * rAvg)) {
      return {
        edgeIndex,
        edgeFirst: pr.first,
        edgeLast: pr.last,
        kind: 'circle',
        center: [cu, cv],
        radius: rAvg,
        first: 0,
        last: 2 * Math.PI,
        fitError: rMax - rAvg,
      }
    }
  }

  // Fallback: cubic interpolation of the sampled UV points as a 2D B-spline.
  const fitPoints = uvPts.map(([x, y]) => ({ x, y }))
  const deg = Math.min(3, fitPoints.length - 1)
  const curve = interpolateBSpline(fitPoints, deg, closed)
  const distinct = toDistinctKnots(curve.knots)
  const weights = curve.weights ?? curve.poles.map(() => 1)
  return {
    edgeIndex,
    edgeFirst: pr.first,
    edgeLast: pr.last,
    kind: 'bspline',
    degree: curve.degree,
    knots: distinct.knots,
    multiplicities: distinct.multiplicities,
    poles: curve.poles.map((p) => [p.x, p.y] as [number, number]),
    weights: Array.from(weights),
    first: curve.knots[curve.degree] ?? 0,
    last: curve.knots[curve.knots.length - 1 - curve.degree] ?? 1,
  }
}

/**
 * 查询每条边界边在其宿主面上的二维 p-curve 参数（UV 参数空间）。
 *
 * 默认 `source:'reconstructed'` 走 `uvFromPoint(face, edgePoint)` 的宿主 UV
 * 采样重建（直线/圆周边界给出解析 `kind:'line'|'circle'`，其余给出三次 B 样条
 * `kind:'bspline'`，并附 `fitError`），返回对象不含新增 native 字段。
 * `source:'native'` 读取 occt-wasm `curveOnSurfaceData` 的存储 p-curve（平面边界
 * 无存储时由内核投影），返回真实 2D 曲线类型与参数域；缝边按唯一边只返回面方向
 * 选中的一支，如需 seam 双向使用序列请用 `topologyGraph` 的 `wires[i].edgeUses`。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name pcurves
 * @note 平台 op：仅 occt 引擎。
 * @returns object[] 每张面一组 `{ faceIndex, surfaceType, nativeUvBounds?, pcurves: EdgePcurve[] }`。
 * @param shape - 面或包含面的形状（实体/壳/compound）。type:Shape required:true
 * @param options - 可选 `{ source?: 'reconstructed' | 'native' }`，默认 `'reconstructed'`。type:object required:false
 * @example
 * const sets = cad.pcurves(part0)
 * const nativeSets = cad.pcurves(part0, { source: 'native' })
 */
export function pcurves(shape: Shape, options?: PcurveOptions): FacePcurves[] {
  const source = options?.source
  if (source !== undefined && source !== 'reconstructed' && source !== 'native') {
    throw faijsError('E_PCURVES_BAD_SOURCE', `unknown pcurves source ${JSON.stringify(source)}`, {
      hint: "Use 'reconstructed' (default) or 'native'.",
    })
  }
  if (source === 'native') return pcurvesNative(shape)
  return pcurvesReconstructed(shape)
}

/** Native pcurve collection (`curveOnSurfaceData`) with checkpoint cleanup. */
function pcurvesNative(shape: Shape): FacePcurves[] {
  assertKernelFor('pcurves', 'occt')
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'pcurves requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape。' })
  }
  const raw = getOcctKernel()
  const mark = raw.checkpoint()
  try {
    const rootH = h0 as unknown as import('occt-wasm').ShapeHandle
    let faces: import('occt-wasm').ShapeHandle[]
    if (String(raw.getShapeType(rootH)).toLowerCase() === 'face') {
      faces = [rootH]
    } else {
      faces = raw.getSubShapes(rootH, 'face')
    }
    const collected = collectNativePCurves(raw, rootH, faces)
    return collected.map(({ faceLocalEdgeHandles: _drop, ...rest }) => rest)
  } finally {
    raw.releaseSince(mark)
  }
}

/** Reconstructed pcurves body (original implementation, byte-compatible output shape). */
function pcurvesReconstructed(shape: Shape): FacePcurves[] {
  assertKernelFor('pcurves', 'occt')
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'pcurves requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape。' })
  }
  const api = getBrepApi()
  const raw = getOcctKernel()
  let faces: BrepHandle[]
  if (String(api.shapeType(h0)).toLowerCase() === 'face') {
    faces = [h0]
  } else {
    faces = api.getSubShapes(h0, 'face' as never)
  }
  const out: FacePcurves[] = []
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]!
    const surfaceType = String(api.surfaceType(f))
    let nativeUvBounds: FaceUvDomain | undefined
    try {
      const ub = api.uvBounds(f)
      nativeUvBounds = { uMin: ub.uMin, uMax: ub.uMax, vMin: ub.vMin, vMax: ub.vMax }
    } catch { /* best-effort */ }
    const periodU = isUPeriodicSurface(surfaceType) ? 2 * Math.PI : undefined
    let edges: BrepHandle[]
    try { edges = api.getSubShapes(f, 'edge' as never) } catch { edges = [] }
    const list: EdgePcurve[] = edges.map((e, j) => reconstructEdgePcurve(api, raw, f, e, j, periodU))
    out.push({ faceIndex: i, surfaceType, ...(nativeUvBounds !== undefined ? { nativeUvBounds } : {}), pcurves: list })
    if (faces.length > 1) {
      try { api.release(f) } catch { /* best-effort */ }
    }
  }
  return out
}

/**
 * 逐边内省：返回每条边的曲线类型、参数域与解析曲线参数等明细。
 *
 * 按需调用（大件全量遍历有开销）。只读操作，不改形状。所有 BREP 引擎可用。
 * 引擎不支持精确曲线参数（无 L1 `curveData`）时 `curve` 为 undefined（降级而非抛错）。
 * `p1`/`p2` 是曲线参数 `a`/`b` 处的点（与内核 `curvePointAtParam` 一致），`a`/`b`
 * 及 `curve.first`/`curve.last` 为内核原生参数（圆锥曲线为弧度；乘 `RADIAN` 得度）。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name edgeDetails
 * @note 中立 op：直连 L1 契约 `getSubShapes('edge')` + `curveType` +
 *       `curveParameters` + `curvePointAtParam`，并尽力读取可选 `curveData`。
 * @note GOTCHA: 与 `faceDetails` 相同，compound 输入按 OCCT `getSubShapes('edge')` 枚举——共享 TShape 的重复成员只出现一次（唯一 TShape 视图），与高层出现次数口径不同。
 * @returns object[] 每条边的明细 `Array<{ index, curveKind, p1, p2, a, b, curve?, samples? }>`。
 * @param shape - 被内省的形状。type:Shape required:true
 * @param opts - 可选 `{ sample: { count?, params? } }`：启用后每条边附 `samples`（沿 [a,b] 均匀采样或缺省 17 点；`params` 显式给参数序列），用于 B 样条按参数采样。type:object required:false
 * @example
 * const edges = cad.edgeDetails(part0)
 * edges.filter(e => e.curveKind === 'circle').forEach(e => console.log(e.curve?.radius, e.a, e.b))
 * const sampled = cad.edgeDetails(part0, { sample: { count: 33 } })
 */
export function edgeDetails(shape: Shape, opts?: EdgeDetailOptions): EdgeDetail[] {
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'edgeDetails requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  const sampleCfg = opts?.sample
  if (sampleCfg !== undefined) {
    if (sampleCfg.params !== undefined) {
      if (!Array.isArray(sampleCfg.params) || sampleCfg.params.length === 0 ||
        sampleCfg.params.some((p) => !Number.isFinite(p))) {
        throw faijsError('E_EDGE_DETAILS_BAD_INPUT', 'edgeDetails sample.params must be a non-empty array of finite numbers', { hint: 'edgeDetails 采样参数无效：sample.params 必须是非空有限数字数组，sample.count 必须是 >=2 的整数。' })
      }
    } else {
      const count = sampleCfg.count ?? 17
      if (!Number.isInteger(count) || count < 2) {
        throw faijsError('E_EDGE_DETAILS_BAD_INPUT', `edgeDetails sample.count must be an integer >= 2, got ${JSON.stringify(count)}`, { hint: 'edgeDetails 采样参数无效：sample.params 必须是非空有限数字数组，sample.count 必须是 >=2 的整数。' })
      }
    }
  }
  const api = getBrepApi()
  const edges = api.getSubShapes(h0, 'edge' as never)
  const result: EdgeDetail[] = []
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const curveKind = api.curveType(e)
    const { first: a, last: b } = api.curveParameters(e)
    const detail: EdgeDetail = {
      index: i,
      curveKind,
      p1: bpToVec3(api.curvePointAtParam(e, a)),
      p2: bpToVec3(api.curvePointAtParam(e, b)),
      a,
      b,
    }
    if (api.curveData !== undefined) {
      let snap: BrepCurveSnapshot | undefined
      try {
        snap = api.curveData(e)
      } catch {
        snap = undefined
      }
      if (snap !== undefined) detail.curve = curveSnapshotToParams(snap)
    }
    if (sampleCfg !== undefined) {
      let params: number[]
      if (sampleCfg.params !== undefined) {
        params = sampleCfg.params.slice()
      } else {
        const count = sampleCfg.count ?? 17
        params = []
        for (let k = 0; k < count; k++) params.push(a + ((b - a) * k) / (count - 1))
      }
      const points = params.map((t) => bpToVec3(api.curvePointAtParam(e, t)))
      detail.samples = { params, points }
    }
    result.push(detail)
    try { api.release(e) } catch { /* best-effort */ }
  }
  return result
}
