/**
 * api sectionByPlane — 平面截面：solid 与无限平面的精确交线（手写中立 op，Phase 6.2）
 *
 * 中立 op：L1 `sectionByPlane(shape, point, normal)` 在 occt 与 brepkit 两侧均有
 * 真实现 ⇒ 走 `getBrepApi()`（D12），不声明 engines。
 *
 * 产物形态（设计原则 5 + §2.4①）：L1 返回交线句柄**数组**（occt 适配器把
 * compound 逐条 downcast 成 edge/wire），数组过不了单产物边界 —— 收拢为
 * **1D compound**（`makeCompound(edges)`）经 `fromBrepCurve` 登记为
 * `kind:'curve'`（Phase 3 判别位；wire/edge 载荷为空，显示走 L1 `wireframe`）。
 * 无交线（平面不与体相交）显式报错 —— 不返回假空产物（原则 9）。
 */

import type { Shape } from '../mesh/types'
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrepCurve } from '../shape'
import { defineOp } from '../sdk'
import { faijsError } from './faijs-error'
import type { Provenance } from '../topology/naming/lineage'
import { COORD_NORMALIZATION_THRESHOLD as SECTION_CURVES_COORD_NORMALIZATION_THRESHOLD } from '../step/section-curves'

type Vec3 = [number, number, number]

/** `cad.sectionByPlane` 参数。 */
export interface SectionByPlaneParams {
  /** 平面上一点（mm）。 */
  point: Vec3
  /** 平面法向（不必单位化）。 */
  normal: Vec3
}

/** 元组 → BrepVec3 对象（同 split-by-plane：L1 向量形参是 {x,y,z} 对象）。 */
function toVec3(v: Vec3): BrepVec3 {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw faijsError('E_SECTION_BY_PLANE_BAD_VEC', 'point/normal must be [x,y,z] finite numbers')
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
 * BREP 路径：L1 sectionByPlane → 交线收拢为 1D compound → fromBrepCurve 登记。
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
    throw faijsError('E_SECTION_BY_PLANE_NO_BREP', 'sectionByPlane input is not BREP')

  const pt = toVec3(point)
  const nrm = toVec3(normal)

  // A1: Coordinate normalization for large-coordinate shapes.
  // Compute the bbox center; if it's far from origin, translate everything
  // to a local frame to avoid OCCT float-precision degradation.
  const bb = kernel.getBoundingBox(solid)
  const cx = (bb.xmin + bb.xmax) / 2
  const cy = (bb.ymin + bb.ymax) / 2
  const cz = (bb.zmin + bb.zmax) / 2
  const centerMag = Math.hypot(cx, cy, cz)

  let curves: BrepHandle[]
  if (centerMag > COORD_NORMALIZATION_THRESHOLD) {
    // Translate shape to local frame (near origin)
    const localSolid = kernel.translate(solid, -cx, -cy, -cz)
    const localPoint: BrepVec3 = { x: pt.x - cx, y: pt.y - cy, z: pt.z - cz }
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
    curves = kernel.sectionByPlane(solid, pt, nrm)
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
  const compound = kernel.makeCompound(curves)
  return fromBrepCurve(solidToShape(kernel, compound), { solid: compound })
}

/**
 * 求实体与无限平面的精确截面线（1D 曲线，可继续建模/导出 STEP）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name sectionByPlane
 * @note 中立 op：L1 sectionByPlane 两引擎同实现。产物是 1D 曲线（kind:'curve'，
 *       全部交线收拢为一个 compound）；平面不与体相交时显式报错。
 *       A1: 当形状包围盒中心距原点超过 1000 mm 时，自动做坐标归一化（平移到
 *       原点附近计算再平移回去），消除大坐标浮点误差导致的静默失败。
 * @returns Shape 1D 截面曲线。
 * @param input - 目标实体。type:Shape required:true
 * @param params.point - 平面上一点 [x,y,z]（mm）。type:Vec3 required:true
 * @param params.normal - 平面法向 [x,y,z]。type:Vec3 required:true
 * @example
 * const sec = cad.sectionByPlane(part0, { point: [0,0,5], normal: [0,0,1] })
 */
export const sectionByPlane = defineOp({
  paramDims: { 'params.point': 'length', 'params.normal': 'length' },
  brep(input: Shape, params: SectionByPlaneParams) {
    return sectionByPlaneBrep(input, params)
  },
  naming: { kind: 'unmodeled', reason: '1D section curves have no face role vocabulary' } as Provenance,
})
