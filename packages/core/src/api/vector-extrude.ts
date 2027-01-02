/**
 * Shared vector-to-solid adapter: closed 2D Blueprints → `buildProfileShape` →
 * `buildExtrudeShape` → optional fuse / unify / centering.
 *
 * Internal module used by the deprecated DXF/SVG solid creators. It owns no
 * face, hole, extrusion or boolean algorithm of its own: those stay in
 * `cad.profile` + `cad.extrude`.
 */
import type { BrepEngineApi, BrepHandle } from '../brep/engine/primitives'
import type { Blueprint } from '../geometry2d/blueprint'
import { buildProfileShapeWithKernel } from './profile'
import { buildExtrudeShapeWithKernel } from './extrude'
import { brepOf } from '../shape'
import { getSolidBoundingBox } from '../brep/brep-utils'
import { FaijsError } from './faijs-error'

/** Options for {@link extrudeBlueprintsToSolid}. */
export interface VectorExtrudeOptions {
  /** Signed extrusion depth along +Z (mm). */
  depth: number
  /** Uniform 2D scale factor applied about the origin before face construction. */
  scale?: number
  /** Merge multiple island solids into one with fuseAll (default true). */
  fuse?: boolean
  /** Run `unifySameDomain` after fusing (default false). */
  unifySameDomain?: boolean
  /** Center the result in XY (default true). */
  centerXY?: boolean
  /** Translate the result so its minimum Z is 0 (default true). */
  alignZBottom?: boolean
}

function shapeTypeOf(kernel: BrepEngineApi, handle: BrepHandle): string | undefined {
  const k = kernel as unknown as { getShapeType?: (h: BrepHandle) => string }
  try {
    return typeof k.getShapeType === 'function' ? k.getShapeType(handle) : undefined
  } catch {
    return undefined
  }
}

/**
 * Build one solid from closed 2D blueprints using the shared CAD profile /
 * extrusion pipeline.
 *
 * @param kernel - active BREP engine (must match the registered `getBrepApi()`).
 * @param blueprints - closed contour blueprints in XY.
 * @param opts - scale, depth, fuse/unify and centering options.
 * @returns the resulting solid handle (centered and Z-aligned by default).
 */
export function extrudeBlueprintsToSolid(
  kernel: BrepEngineApi,
  blueprints: Blueprint[],
  opts: VectorExtrudeOptions,
): BrepHandle {
  if (blueprints.length === 0) {
    throw new FaijsError('E_VECTOR_EXTRUDE_NO_CONTOURS', '[vector-extrude] no closed contours', { hint: '输入轮廓为空：确认 DXF/SVG 中存在闭合轮廓。' })
  }
  if (!Number.isFinite(opts.depth) || opts.depth === 0) {
    throw new FaijsError('E_VECTOR_EXTRUDE_BAD_DEPTH', `[vector-extrude] depth must be a non-zero finite number, got ${String(opts.depth)}`, { hint: '挤出深度必须是非零有限数。' })
  }
  const scale = opts.scale ?? 1
  const scaled = Math.abs(scale - 1) > 1e-15
    ? blueprints.map((bp) => bp.scale(scale, [0, 0]))
    : blueprints

  let faceShape: ReturnType<typeof buildProfileShapeWithKernel>
  let extrudedShape: ReturnType<typeof buildExtrudeShapeWithKernel>
  try {
    faceShape = buildProfileShapeWithKernel({ contours: scaled, plane: 'XY' }, kernel)
    extrudedShape = buildExtrudeShapeWithKernel(faceShape, { length: opts.depth }, kernel)
  } catch (e) {
    // Preserve profile self-intersection errors so callers can keep the new code.
    if (e instanceof FaijsError && e.code === 'E_PROFILE_SELF_INTERSECT') throw e
    throw e
  }
  const faceHandle = brepOf(faceShape) as BrepHandle | undefined
  const rawHandle = brepOf(extrudedShape) as BrepHandle | undefined
  if (faceHandle === undefined || rawHandle === undefined) {
    throw new FaijsError('E_VECTOR_EXTRUDE_FAILED', '[vector-extrude] profile or extrusion produced no BREP handle', { hint: '轮廓面化或拉伸未产生 BREP 句柄：检查内核是否已初始化。' })
  }

  // A multi-island profile produces a compound of solids; split and fuse when
  // the legacy creators asked for one solid.
  let result = rawHandle
  const type = shapeTypeOf(kernel, rawHandle)
  const solids = type === 'solid' || type === 'compSolid'
    ? [rawHandle]
    : kernel.getSubShapes(rawHandle, 'solid')
  if ((opts.fuse ?? true) && solids.length > 1) {
    try {
      const fused = kernel.fuseAll(solids)
      for (const s of solids) {
        try { kernel.release(s) } catch { /* fuseAll may consume */ }
      }
      result = fused
    } catch {
      let acc = solids[0]!
      for (let i = 1; i < solids.length; i++) {
        const prev = acc
        const next = kernel.fuse(prev, solids[i]!)
        if (i > 1) {
          try { kernel.release(prev) } catch { /* ignore */ }
        }
        kernel.release(solids[i]!)
        acc = next
      }
      result = acc
    }
  }

  if (opts.unifySameDomain === true) {
    try {
      const k = kernel as unknown as { unifySameDomain?: (h: BrepHandle) => BrepHandle }
      if (typeof k.unifySameDomain === 'function') {
        const unified = k.unifySameDomain(result)
        kernel.release(result)
        result = unified
      }
    } catch {
      // Engine without unify support: keep the valid fused result.
    }
  }

  const bb = getSolidBoundingBox(kernel, result)
  const cx = opts.centerXY === false ? 0 : (bb.min[0] + bb.max[0]) / 2
  const cy = opts.centerXY === false ? 0 : (bb.min[1] + bb.max[1]) / 2
  const cz = opts.alignZBottom === false ? 0 : bb.min[2]
  if (Math.abs(cx) > 1e-12 || Math.abs(cy) > 1e-12 || Math.abs(cz) > 1e-12) {
    const moved = kernel.translate(result, -cx, -cy, -cz)
    kernel.release(result)
    result = moved
  }
  return result
}
