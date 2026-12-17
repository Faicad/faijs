/**
 * section-curves — 平面截线的内核级取用面（含 A1 大坐标归一化）
 *
 * @platform occt
 *
 * 两个消费者，刻意分开实现、共用同一个阈值常量：
 * - `cad.sectionByPlane`（`api/section-by-plane.ts`）走 `BrepEngineApi`，保持
 *   引擎中立（occt / brepkit 都能用）；
 * - STEP 验收工具链（`step/section-wireframe-diff.ts`）走 OCCT 内核，与
 *   `step-compare.ts` 一样自装配内核，不要求宿主注册引擎。
 *
 * A1（2026-12-13）：形状包围盒中心距原点超过 `COORD_NORMALIZATION_THRESHOLD`
 * 时，OCCT 的截面算法会因浮点精度退化而**静默失败**（返回空结果而不是报错）。
 * 做法是先把形状与平面点平移到局部系（中心在原点），截完再平移回世界系。
 * 改了阈值必须两个消费者一起改——它们处理的是同一类大坐标 STEP。
 */

import type { OcctKernel, ShapeHandle, Vec3 } from '../occt-kernel/occtKernel'

/**
 * Coordinate magnitude threshold above which we normalize before sectioning.
 * Keep in sync with `api/section-by-plane.ts` (same A1 fix, different kernel face).
 */
export const COORD_NORMALIZATION_THRESHOLD = 1000

/**
 * 形状的包围盒中心（世界坐标）。
 *
 * @param kernel - 已初始化的 OCCT 内核。
 * @param shape - 目标形状句柄。
 * @returns 包围盒三轴中点 `{x, y, z}`。
 */
export function shapeBboxCenter(kernel: OcctKernel, shape: ShapeHandle): Vec3 {
  const bb = kernel.getBoundingBox(shape)
  return { x: (bb.xmin + bb.xmax) / 2, y: (bb.ymin + bb.ymax) / 2, z: (bb.zmin + bb.zmax) / 2 }
}

/** 把截面 compound 拆成边句柄并释放 compound 本身（子句柄是独立副本，见 occt-primitives）。 */
function sectionEdgesOf(kernel: OcctKernel, compound: ShapeHandle): ShapeHandle[] {
  const edges = kernel.getSubShapes(compound, 'edge')
  kernel.release(compound)
  return edges
}

/**
 * 求实体与无限平面的精确交线（边句柄数组，调用方拥有并负责 release）。
 *
 * @param kernel - 已初始化的 OCCT 内核。
 * @param solid - 被截实体。
 * @param point - 平面上一点（世界坐标，mm）。
 * @param normal - 平面法向（不必单位化）。
 * @returns 交线边句柄与形状中心距原点的量级（供调用方在无交集时给出诊断）。
 */
export function sectionPlaneEdges(
  kernel: OcctKernel,
  solid: ShapeHandle,
  point: Vec3,
  normal: Vec3,
): { edges: ShapeHandle[]; centerMag: number } {
  const c = shapeBboxCenter(kernel, solid)
  const centerMag = Math.hypot(c.x, c.y, c.z)

  if (centerMag > COORD_NORMALIZATION_THRESHOLD) {
    const localSolid = kernel.translate(solid, -c.x, -c.y, -c.z)
    try {
      const compound = kernel.sectionPlane(
        localSolid,
        { x: point.x - c.x, y: point.y - c.y, z: point.z - c.z },
        normal,
      )
      const local = sectionEdgesOf(kernel, compound)
      // 把交线平移回世界系；原始局部句柄必须逐条释放，否则句柄表泄漏。
      const edges: ShapeHandle[] = []
      try {
        for (const e of local) edges.push(kernel.translate(e, c.x, c.y, c.z))
      } finally {
        for (const e of local) kernel.release(e)
      }
      return { edges, centerMag }
    } finally {
      kernel.release(localSolid)
    }
  }

  const compound = kernel.sectionPlane(solid, point, normal)
  return { edges: sectionEdgesOf(kernel, compound), centerMag }
}
