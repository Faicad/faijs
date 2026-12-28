/**
 * api sectionByPlane — 平面截面：solid 与无限平面的精确截面（手写中立 op，Phase 6.2）
 *
 * 中立 op：L1 `sectionByPlane(shape, point, normal)` 在 occt 与 brepkit 两侧均有
 * 真实现 ⇒ 走 `getBrepApi()`（D12），不声明 kernel。
 *
 * 产物档位（`as`，2026-12-14 F5）：
 * - `'curves'`（缺省）→ L1 返回交线句柄**数组**（occt 适配器把 compound 逐条
 *   downcast 成 edge/wire），数组过不了单产物边界 —— 收拢为 **1D compound**
 *   （`makeCompound(edges)`）经 `fromBrepCurve` 登记，运行期 kind 由句柄解析为
 *   `'wire'` / `'edge'`（见 `shape-kind.ts`；wire/edge 载荷为空，显示走 L1 `wireframe`）。
 * - `'faces'` → 把同一批交线穿环、分内外、挖孔，缝成**平面面**，`cad.area` 直接
 *   给截面面积。这是「算截面积」这一档的缺口补丁：过去调用方只能自己搭薄板做布尔
 *   求面积（faijs-step `slice_slab.mjs` 就是这么绕的）。装配逻辑见 `section-face.ts`。
 *
 * 无交线（平面不与体相交）显式报错 —— 不返回假空产物（原则 9）。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrepCurve, fromBrepFace } from '../shape'
import { defineOp } from '../sdk'
import { faijsError } from './faijs-error'
import type { Provenance } from '../topology/naming/part-lineage'
import { COORD_NORMALIZATION_THRESHOLD as SECTION_CURVES_COORD_NORMALIZATION_THRESHOLD } from '../step/section-curves'
import { buildSectionFace } from './section-face'

/**
 * 共面判定容差（mm）与断言（实现见 `section-face.ts`）——这里再导出一次，测试与
 * 第三方适配器读同一个常量，不另立第二份口径。
 */
export { SECTION_PLANE_COPLANAR_TOL, assertSectionPointsOnPlane } from './section-face'

type Vec3 = [number, number, number]

/** `cad.sectionByPlane` 参数。 */
export interface SectionByPlaneParams {
  /** 平面上一点（mm）。 */
  point: Vec3
  /** 平面法向（不必单位化）。 */
  normal: Vec3
  /**
   * 产物档位：`'curves'`（缺省）给 1D 交线；`'faces'` 把交线缝成平面面
   * （可 `cad.area` 求截面面积）。
   */
  as?: 'curves' | 'faces'
}

/** 元组 → BrepVec3 对象（同 split-by-plane：L1 向量形参是 {x,y,z} 对象）。 */
function toVec3(v: Vec3): BrepVec3 {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw faijsError('E_SECTION_BY_PLANE_BAD_VEC', 'point/normal must be [x,y,z] finite numbers', { hint: '剖切平面参数 point/normal 必须是三个有限数字，且 normal 非零。' })
  }
  return { x: v[0], y: v[1], z: v[2] }
}

/**
 * Coordinate magnitude threshold above which we normalize before sectioning.
 *
 * The constant lives in `../step/section-curves.ts` so the STEP inspection
 * toolchain (raw OCCT kernel) and this op (engine-neutral `BrepEngineApi`)
 * cannot drift apart; both fix the same A1 large-coordinate failure.
 */
const COORD_NORMALIZATION_THRESHOLD = SECTION_CURVES_COORD_NORMALIZATION_THRESHOLD

/**
 * BREP 路径：L1 sectionByPlane → 交线（1D compound / 平面面）登记。
 *
 * A1 (建模实测问题整改): when the shape's bounding box center is far from
 * the origin (|center| > 1000), the OCCT section operation can silently fail
 * due to floating-point precision degradation. To fix this, we translate the
 * shape and plane point to a local coordinate system centered on the shape's
 * bbox center, perform the section, then translate the result back.
 */
function sectionByPlaneBrep(input: Shape, params: SectionByPlaneParams): Shape {
  const { point, normal } = params ?? ({} as SectionByPlaneParams)
  const kernel = getBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined)
    throw faijsError('E_SECTION_BY_PLANE_NO_BREP', 'sectionByPlane input is not BREP', { hint: 'sectionByPlane 需要带 BREP 实体的形状：请传入 BREP 实体，而不是纯网格或空值。' })
  const pt = toVec3(point)
  const nrm = toVec3(normal)
  const as = params.as
  if (as !== undefined && as !== 'curves' && as !== 'faces') {
    throw faijsError(
      'E_ARGS_FORM',
      `sectionByPlane: \`as\` must be 'curves' or 'faces', got ${JSON.stringify(as)}`,
      {
        hint: "as:'curves'（缺省）给 1D 交线；as:'faces' 缝成平面面（可 cad.area 求面积）。",
        docsRef: '#sectionbyplane',
      },
    )
  }

  // A1: Coordinate normalization for large-coordinate shapes.
  // Compute the bbox center; if it's far from origin, translate everything
  // to a local frame to avoid OCCT float-precision degradation.
  const bb = kernel.getBoundingBox(solid)
  const cx = (bb.xmin + bb.xmax) / 2
  const cy = (bb.ymin + bb.ymax) / 2
  const cz = (bb.zmin + bb.zmax) / 2
  const centerMag = Math.hypot(cx, cy, cz)

  let curves: BrepHandle[]
  // 平面代表点改用「包围盒中心在平面上的投影」，而不是用户给的 `point`。
  //
  // 实测（OCCT，2026-12-16）：`sectionByPlane` 在**平面点远离几何**时会静默返回空集——
  // 10 mm 盒子放在 (5000,3000,2000)、平面点仍写 (0,0,2005) 时返回 0 条交线；同一平面
  // 改用贴着几何的点 (5005,3005,2005) 立刻给出 4 条边。A1 的平移归一化只压住了浮点
  // 精度，没有解决"点离几何太远"这件事（归一化后的局部点仍可能远在 5005 mm 外）。
  // 投影点落在同一平面上、且永远贴着当前几何，两种失效都不触发。
  const nlen = Math.hypot(nrm.x, nrm.y, nrm.z) || 1
  const un = { x: nrm.x / nlen, y: nrm.y / nlen, z: nrm.z / nlen }
  const rel = (cx - pt.x) * un.x + (cy - pt.y) * un.y + (cz - pt.z) * un.z
  const refPt: BrepVec3 = { x: cx - rel * un.x, y: cy - rel * un.y, z: cz - rel * un.z }

  if (centerMag > COORD_NORMALIZATION_THRESHOLD) {
    // Translate shape to local frame (near origin)
    const localSolid = kernel.translate(solid, -cx, -cy, -cz)
    const localPoint: BrepVec3 = { x: refPt.x - cx, y: refPt.y - cy, z: refPt.z - cz }
    try {
      curves = kernel.sectionByPlane(localSolid, localPoint, nrm)
    } finally {
      kernel.release(localSolid)
    }
    // Translate result curves back to world frame
    if (curves && curves.length > 0) {
      curves = curves.map((c) => kernel.translate(c, cx, cy, cz))
    }
  } else {
    curves = kernel.sectionByPlane(solid, refPt, nrm)
  }

  if (!curves || curves.length === 0) {
    const ptMag = Math.hypot(pt.x, pt.y, pt.z)
    throw faijsError(
      'E_SECTION_BY_PLANE_NO_INTERSECTION',
      `plane does not intersect the shape (|point| ≈ ${ptMag.toExponential(1)}; ` +
        `coordinate magnitude ≈ ${centerMag.toExponential(1)} may exceed tolerance; ` +
        `try translating the solid near the origin first)`,
      {
        hint: 'The plane may genuinely miss the shape, OR large coordinates may have degraded precision. Try cad.translate(shape, -cx, -cy, -cz) to move near origin before sectioning.',
        docsRef: '#sectionbyplane',
      },
    )
  }

  if (as === 'faces') {
    const face = buildSectionFace(kernel, curves, pt, nrm)
    // 面产物 kind 由句柄解析为 'face'（不承载体积）：`cad.area` 走内核
    // getSurfaceArea（occt/brepkit 两侧都吃 face），而它作为实体 op 的输入时
    // 不会被消费（R6）——截面不"吃掉"它切的那个实体。
    return fromBrepFace(solidToShape(kernel, face), { solid: face })
  }
  const compound = kernel.makeCompound(curves)
  return fromBrepCurve(solidToShape(kernel, compound), { solid: compound })
}

/**
 * 求实体与无限平面的精确截面（缺省 1D 交线；`as:'faces'` 给平面面可求面积）。
 *
 * **产物与消费**：缺省产物是 `compound`（内含 `edge` 交线，运行期 kind 由内核解析），
 * `as:'faces'` 是 `face`。实体输入**不被消费**——求截面不动实体（R6 产物位：产物全是非体积
 * 就不消费输入），`p` 仍是可继续用的实体终端；要那张截面面留在画布上就写 `sec.keep()`。
 * `as:'faces'` 的面若随后喂给体积型语句，会按 R7 隐式隐藏。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name sectionByPlane
 * @note 中立 op：L1 sectionByPlane 两引擎同实现。缺省产物是 1D 交线（运行期 kind 由内核
 *       解析为 `wire` / `edge`，全部交线收拢为一个 compound）；`as:'faces'` 把同一批交线穿环成一张平面面
 *       （外环 + 内环作孔），`cad.area(sec)` 即截面面积——不必再自己搭薄板做布尔。
 *       缝面前先判共面，交线离开给定平面超过 1e-6 mm 抛 `E_SECTION_NOT_PLANAR`；
 *       交线不闭合/缝面失败抛 `E_SECTION_FACE_FAILED`。平面不与体相交时显式报错。
 *       A1: 当形状包围盒中心距原点超过 1000 mm 时，自动做坐标归一化（平移到
 *       原点附近计算再平移回去），消除大坐标浮点误差导致的静默失败。
 * @returns Shape 1D 截面曲线；`as:'faces'` 时为平面面。
 * @param input - 目标实体。type:Shape required:true
 * @param params.point - 平面上一点 [x,y,z]（mm）。type:Vec3 required:true
 * @param params.normal - 平面法向 [x,y,z]。type:Vec3 required:true
 * @param params.as - 产物档位：'curves'（缺省，1D 交线）| 'faces'（平面面）。type:string required:false
 * @example
 * const sec = cad.sectionByPlane(part0, { point: [0,0,5], normal: [0,0,1] })
 * const area = await cad.area(cad.sectionByPlane(part0, { point: [0,0,5], normal: [0,0,1], as: 'faces' }))
 */
export const sectionByPlane = defineOp({
  paramDims: { 'params.point': 'length', 'params.normal': 'length' },
  brep(input: Shape, params: SectionByPlaneParams) {
    return sectionByPlaneBrep(input, params)
  },
  naming: { kind: 'unmodeled', reason: 'section output (curves or a planar face) has no face role vocabulary' } as Provenance,
})
