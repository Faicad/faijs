/**
 * Self-hosted compat-op implementation — convexHull
 * (core-decouple Phase 3, §5.4).
 *
 * @platform occt
 *
 * Semantics mirror brepjs `operations/convexHullFns.ts` (HULL_EMPTY_INPUT /
 * HULL_NOT_3D / HULL_DEGENERATE guards) on the L1 `hullFromPoints` (core's own
 * hull closure, §5.1) with tolerance 0.1 (brepjs default).
 */

import type { BrepHandle } from '../../brep/engine/types'
import { getOcctBrepApi } from '../../brep/handle-bridge'
import { ok, err, type Result } from '../../result/result'
import { kernelError, validationError } from '../../result/errors'
import type { FormClass } from '../internal/dual-form-args'
import { resolveArgs } from '../internal/dual-form-args'
import type { Vec3 } from '../geom-types/types'

const CONVEX_HULL_PARAMS = { name: 'convexHull', params: ['points'], formClass: 'A' as FormClass }

/**
 * Compute the convex hull of a point set.
 *
 * @param args - Resolved arguments (point list).
 * @returns The hull solid as a `BrepHandle`.
 */
export function convexHullBrep(...args: unknown[]): Result<BrepHandle> {
  const [pointsRaw] = resolveArgs(args, CONVEX_HULL_PARAMS)
  if (!Array.isArray(pointsRaw)) {
    return err(validationError('E_HULL_BAD_INPUT', 'convexHull: points must be an array of [x, y, z]', undefined, undefined, 'convexHull 的 points 必须是 [x,y,z] 点数组。'))
  }
  const kernel = getOcctBrepApi()
  const points = (pointsRaw ?? []) as Vec3[]

  if (points.length < 4) {
    return err(
      validationError(
        'HULL_EMPTY_INPUT',
        `convexHull: at least 4 points required, got ${points.length}`,
      undefined, undefined, 'convexHull 至少需要 4 个不共面的三维点。'),
    )
  }

  try {
    const objPoints = points.map((p) => ({ x: p[0], y: p[1], z: p[2] }))
    const h = kernel.hullFromPoints(objPoints, 0.1)
    if (!kernel.isSolid(h)) {
      kernel.release(h)
      return err(kernelError('HULL_NOT_3D', 'convexHull result is not a solid; points may be coplanar', undefined, undefined, '凸包结果不是实体：点集可能共面，请提供不共面的三维点。'))
    }
    return ok(h)
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    if (raw.includes('coplanar') || raw.includes('fewer than') || raw.includes('degenerate')) {
      return err(kernelError('HULL_DEGENERATE', `convexHull degenerate: ${raw}`, e, undefined, '凸包退化：点集共线/共面或过于接近，换用非退化点集。'))
    }
    return err(kernelError('HULL_FAILED', `convexHull failed: ${raw}`, e, undefined, '凸包计算失败：检查点集有效性与内核状态。'))
  }
}
