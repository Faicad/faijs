/**
 * WP-08: read-only symmetry check (`cad.checkSymmetry`).
 * Mirrors the shape across a named or explicit plane and computes the
 * symmetric-difference residual, pairing solids by COM for multi-solid shapes.
 */
import type { Shape, Vec3 } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf } from '../shape'
import { mirror } from './replicate'
import { faijsError } from './faijs-error'
import { getActiveExecutionContext, withExecutionContext } from '../runtime-state'

/** Options for checkSymmetry. */
export interface CheckSymmetryOptions {
  plane: 'XY' | 'XZ' | 'YZ' | { origin: Vec3; normal: Vec3 }
  tolerance?: number
}

/** One residual part from a mirror symmetric difference. */
export interface SymmetryResidualPart {
  volume: number
  bbox?: { min: Vec3; max: Vec3 }
  center?: Vec3
}

/** Result of a symmetry check. */
export interface CheckSymmetryResult {
  symmetric: boolean
  residualVolume: number
  residualParts: SymmetryResidualPart[]
  message: string
}

function planeSpec(plane: CheckSymmetryOptions['plane']): { normal: Vec3; at: Vec3 } {
  if (plane === 'XY') return { normal: [0, 0, 1], at: [0, 0, 0] }
  if (plane === 'XZ') return { normal: [0, 1, 0], at: [0, 0, 0] }
  if (plane === 'YZ') return { normal: [1, 0, 0], at: [0, 0, 0] }
  return { normal: plane.normal, at: plane.origin }
}

/**
 * Check mirror symmetry across a named or explicit plane.
 * @param shape - shape to test.
 * @param opts - mirror plane and tolerance.
 * @returns symmetry verdict, residual volume and residual parts.
 */
export async function checkSymmetry(shape: Shape, opts: CheckSymmetryOptions): Promise<CheckSymmetryResult> {
  // P1-4：mirror 是 async op；await 后的内核比较续体回到进入时的执行上下文
  // （getBrepApi 取的是发起本次调用的 runtime 的 BREP 内核）。
  const entryCtx = getActiveExecutionContext()
  const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) throw faijsError('E_SHAPE_TYPE_NO_BREP', 'checkSymmetry requires a BREP shape', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  const tol = opts.tolerance ?? 1e-3
  const { normal, at } = planeSpec(opts.plane)
  const mirrored = await (mirror(shape, { normal, at }))
  return inEntryCtx(() => {
  const mh = brepOf(mirrored) as BrepHandle | undefined
  if (mh === undefined) throw faijsError('E_SYMMETRY_NO_BREP', 'mirrored shape has no BREP handle', { hint: '镜像结果没有 BREP 句柄：请确认 symmetryCheck 的输入是有效 BREP 实体。' })
  const k = getBrepApi()
  const sa = k.getSubShapes(h, 'solid')
  const sb = k.getSubShapes(mh, 'solid')
  const residualParts: SymmetryResidualPart[] = []
  let total = 0
  const cutPart = (from: BrepHandle, tool: BrepHandle) => {
    try {
      const d = k.cut(from, tool)
      const vol = k.isValid(d) ? k.getVolume(d) : NaN
      if (!Number.isFinite(vol) || vol <= tol) return
      let bbox: { min: Vec3; max: Vec3 } | undefined
      let center: Vec3 | undefined
      try {
        const b = k.getBoundingBox(d)
        bbox = { min: [b.xmin, b.ymin, b.zmin], max: [b.xmax, b.ymax, b.zmax] }
      } catch { /* optional */ }
      try {
        const c = k.getCenterOfMass(d)
        center = [c.x, c.y, c.z]
      } catch { /* optional */ }
      total += vol
      residualParts.push({ volume: vol, bbox, center })
    } catch { /* skip degenerate cut */ }
  }
  if (sa.length <= 1 && sb.length <= 1) {
    cutPart(h, mh)
    cutPart(mh, h)
  } else {
    // Pair solids by nearest COM to avoid compound-cut pathologies.
    for (const a of sa) {
      const ca = k.getCenterOfMass(a)
      let best = sb[0]!
      let bd = Infinity
      for (const b of sb) {
        const cb = k.getCenterOfMass(b)
        const d = Math.hypot(ca.x - cb.x, ca.y - cb.y, ca.z - cb.z)
        if (d < bd) { bd = d; best = b }
      }
      cutPart(a, best)
    }
    // Reverse direction: each mirrored solid minus its nearest original solid.
    for (const b of sb) {
      const cb = k.getCenterOfMass(b)
      let best = sa[0]!
      let bd = Infinity
      for (const a of sa) {
        const ca = k.getCenterOfMass(a)
        const d = Math.hypot(ca.x - cb.x, ca.y - cb.y, ca.z - cb.z)
        if (d < bd) { bd = d; best = a }
      }
      cutPart(b, best)
    }
  }
  for (const s of sa) { try { k.release(s) } catch { /* ignore */ } }
  for (const s of sb) { try { k.release(s) } catch { /* ignore */ } }
  const symmetric = total <= tol
  return {
    symmetric,
    residualVolume: total,
    residualParts,
    message: symmetric
      ? `shape is symmetric across ${typeof opts.plane === 'string' ? opts.plane : 'the given plane'} (residual ${total.toExponential(3)} mm³)`
      : `shape is NOT symmetric: residual ${total.toExponential(3)} mm³ in ${residualParts.length} part(s)`,
  }
  })
}