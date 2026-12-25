/**
 * WP-06: read-only profile closure diagnostics (`cad.checkProfile`).
 *
 * Reports whether the edges of a wire/profile form a closed loop, the largest
 * endpoint mismatch (gap) and its two end points. Multi-edge gaps come from
 * tiny arc endpoint drift (e.g. 6e-7 mm), which used to surface much later as
 * an opaque "invalid solid" during fillet.
 */
import type { Shape, Vec3 } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf } from '../shape'
import { faijsError } from './faijs-error'

/** Options for checkProfile. */
export interface CheckProfileOptions {
  /** Maximum endpoint distance treated as connected (mm). Default 1e-5. */
  tolerance?: number
}

/** One unmatched profile endpoint. */
export interface ProfileGapEndpoint {
  index: number
  point: Vec3
}

/** Result of profile closure diagnostics. */
export interface CheckProfileResult {
  closed: boolean
  edgeCount: number
  gap: number
  gapStart: Vec3 | null
  gapEnd: Vec3 | null
  nearVertices: { from: number; to: number; distance: number; point: Vec3 }[]
}

/**
 * Check whether a wire/profile's edges form a closed loop.
 * @param shape - wire, face or shape whose edges are inspected.
 * @param opts - tolerance options.
 * @returns closure status, gap size and endpoint coordinates.
 */
export function checkProfile(shape: Shape, opts?: CheckProfileOptions): CheckProfileResult {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) throw faijsError('E_SHAPE_TYPE_NO_BREP', 'checkProfile requires a BREP shape', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  const tol = opts?.tolerance ?? 1e-5
  const kernel = getBrepApi()
  let edges = kernel.getSubShapes(h, 'edge')
  // For face/solid inputs, inspect the outer wire if available.
  if (edges.length === 0) {
    const wires = kernel.getSubShapes(h, 'wire')
    if (wires.length > 0) edges = kernel.getSubShapes(wires[0]!, 'edge')
    for (const w of wires) { try { kernel.release(w) } catch { /* ignore */ } }
  }
  const ends: { index: number; end: 'start' | 'end'; p: Vec3 }[] = []
  edges.forEach((e, index) => {
    const pr = kernel.curveParameters(e)
    const a = kernel.curvePointAtParam(e, pr.first)
    const b = kernel.curvePointAtParam(e, pr.last)
    ends.push({ index, end: 'start', p: [a.x, a.y, a.z] })
    ends.push({ index, end: 'end', p: [b.x, b.y, b.z] })
  })
  const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  let worst = 0
  let gapStart: Vec3 | null = null
  let gapEnd: Vec3 | null = null
  const nearVertices: CheckProfileResult['nearVertices'] = []
  // A closed loop has each endpoint matched by another edge's endpoint within tol.
  for (let i = 0; i < ends.length; i++) {
    let best = Infinity
    let bestJ = -1
    for (let j = 0; j < ends.length; j++) {
      if (i === j || ends[j]!.index === ends[i]!.index) continue
      const d = dist(ends[i]!.p, ends[j]!.p)
      if (d < best) { best = d; bestJ = j }
    }
    if (bestJ >= 0 && best <= tol * 20) {
      nearVertices.push({ from: ends[i]!.index, to: ends[bestJ]!.index, distance: best, point: ends[i]!.p })
    }
    if (best > worst) { worst = best; gapStart = ends[i]!.p; gapEnd = ends[bestJ]?.p ?? null }
  }
  for (const e of edges) { try { kernel.release(e) } catch { /* ignore */ } }
  // Single closed edge (full circle) has start==end on the same edge.
  if (edges.length === 1 && ends.length === 2) {
    worst = dist(ends[0]!.p, ends[1]!.p)
    gapStart = ends[0]!.p
    gapEnd = ends[1]!.p
  }
  const closed = edges.length > 0 && worst <= tol
  return {
    closed,
    edgeCount: edges.length,
    gap: Number.isFinite(worst) ? worst : 0,
    gapStart,
    gapEnd,
    nearVertices: nearVertices.slice(0, 12),
  }
}