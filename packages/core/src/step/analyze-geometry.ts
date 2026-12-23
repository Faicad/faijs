/**
 * Per-face / per-loop / per-edge geometry report over STEP text (P layer, pure text).
 *
 * TypeScript port of the faijs-step `analyze_geom.py` extractor: every face with its
 * analytic surface parameters, every bound loop and every edge curve (LINE / CIRCLE
 * exact parameters, angles in degrees), plus cylinder / circle entity tables and the
 * 2D trimmed curves of a section STEP.
 *
 * Output field names match the Python JSON so existing reverse-engineering scripts
 * keep working unchanged. Angles are degrees everywhere. Coordinates are local =
 * world + `origin`.
 *
 * Known intentional difference: for CONICAL_SURFACE the Python helper stored the
 * radius under `semi_angle`; this port reports both `radius` and the true
 * `semi_angle` (STEP parameter order: radius, semi_angle).
 */

import type { StepVec3 } from './step-geom'
import {
  buildStepGeomIndex,
  stepBasisInPlane,
  stepFaceSign,
  stepModelOf,
  stepNumbersOf,
  stepRefsOf,
  stepSurfaceInfo,
} from './step-geom'
import type { StepGeometryInput, StepGeomIndex, StepSurfaceReport } from './step-geom'
import { extractStepTrimmedCurves } from './trimmed-curves'
import type { TrimmedCurveEntry } from './trimmed-curves'
import { applyStepWorldTransforms } from './step-world-transform'

/** Options for `analyzeStepGeometry`. */
export interface AnalyzeStepGeometryOptions {
  /** Only include these `ADVANCED_FACE` ids (all faces when omitted). */
  faces?: number[]
  /** Local origin offset `local = world + origin` (default `[0, 0, 0]`). */
  origin?: StepVec3
  /** Source file label echoed in the report (and its text form). */
  file?: string
  /** Apply STEP `ITEM_DEFINED_TRANSFORMATION` placements so `faces` (and their loops/edges) are in world coordinates. */
  world?: boolean
}

/** One edge curve inside a loop (`edge_curve`). */
export interface StepGeomEdgeCurveReport {
  edge: number
  curve: number | null
  /** `LINE`, `CIRCLE`, or `null` for unsupported curve types. */
  type: 'LINE' | 'CIRCLE' | null
  v1: number | null
  v2: number | null
  p1: StepVec3 | null
  p2: StepVec3 | null
  /** Loop traversal direction (`.T.` forward / `.F.` reversed). */
  oriented?: 'T' | 'F'
  /** LINE only: start point (same as `p1`). */
  point?: StepVec3 | null
  /** LINE only: unit direction rounded to 9 decimals. */
  direction?: StepVec3 | null
  /** CIRCLE only. */
  center?: StepVec3 | null
  axis?: StepVec3 | null
  u?: StepVec3 | null
  v?: StepVec3 | null
  radius?: number | null
  start_angle_deg?: number | null
  end_angle_deg?: number | null
  ccw_sweep_deg?: number | null
  /** Radians equivalents alongside the *_deg output fields. */
  start_angle_rad?: number | null
  end_angle_rad?: number | null
  ccw_sweep_rad?: number | null
}

/** One bound loop of a face. */
export interface StepGeomLoopReport {
  id: number
  edges: StepGeomEdgeCurveReport[]
  /** Edges chained start→end into traversal order (original `edges` array untouched). */
  orderedEdges?: StepGeomEdgeCurveReport[]
  /** Ordered vertex chain along the loop. */
  points?: StepVec3[]
  /** Whether the ordered chain closes (last endpoint meets first start). */
  closed?: boolean
}

/** Chain loop edges by endpoint proximity (orientation-aware) without mutating `edges`. */
function orderLoopEdges(edges: StepGeomEdgeCurveReport[]): { orderedEdges: StepGeomEdgeCurveReport[]; points: StepVec3[]; closed: boolean } {
  const tol = 1e-6
  const same = (a: StepVec3 | null | undefined, b: StepVec3 | null | undefined): boolean =>
    !!a && !!b && Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol
  const ends = (e: StepGeomEdgeCurveReport): [StepVec3 | null, StepVec3 | null] =>
    e.oriented === 'F' ? [e.p2, e.p1] : [e.p1, e.p2]
  if (edges.length === 0) return { orderedEdges: [], points: [], closed: false }
  const remaining = edges.slice()
  const ordered: StepGeomEdgeCurveReport[] = []
  const points: StepVec3[] = []
  const cur = remaining.shift()!
  const [s0, e0] = ends(cur)
  if (s0) points.push(s0)
  ordered.push(cur)
  let tail = e0
  let closed = false
  while (remaining.length > 0) {
    if (tail) {
      const idx = remaining.findIndex((e) => {
        const [s, en] = ends(e)
        return same(s, tail) || same(en, tail)
      })
      if (idx >= 0) {
        const next = remaining.splice(idx, 1)[0]!
        const [s, en] = ends(next)
        if (same(s, tail)) { ordered.push(next); if (en && !points.some((p) => same(p, en))) points.push(en); tail = en }
        else {
          // reversed edge: flip traversal orientation copy
          const flipped: StepGeomEdgeCurveReport = { ...next, oriented: next.oriented === 'F' ? 'T' : 'F' }
          const [fs, fe] = ends(flipped)
          void fs
          ordered.push(flipped)
          if (fe && !points.some((p) => same(p, fe))) points.push(fe)
          tail = fe
        }
        continue
      }
    }
    const next = remaining.shift()!
    ordered.push(next)
    const [s, en] = ends(next)
    if (s && !points.some((p) => same(p, s))) points.push(s)
    if (en && !points.some((p) => same(p, en))) points.push(en)
    tail = en
  }
  if (tail && s0) closed = same(tail, s0)
  return { orderedEdges: ordered, points, closed }
}

/** One face with its surface parameters and loops. */
export interface StepGeomFaceReport {
  id: number
  orient: 'T' | 'F'
  surface: StepSurfaceReport
  loops: StepGeomLoopReport[]
}

/** Cylinder entity table entry. */
export interface StepGeomCylinderReport extends StepSurfaceReport {
  id: number
}

/** Circle entity table entry (raw placement axis / ref direction, not normalized). */
export interface StepGeomCircleEntry {
  id: number
  radius: number | null
  center: StepVec3 | null
  axis: StepVec3 | null
  uref: StepVec3 | null
}

/** Full per-face geometry report. */
export interface StepGeomReport {
  file?: string
  point_count_3d: number
  bbox: { x: [number, number]; y: [number, number]; z: [number, number] }
  /** Text/vertex based bounding box (same values as `bbox`); explicit name when comparing with kernel bbox. */
  bboxTextApprox?: { x: [number, number]; y: [number, number]; z: [number, number] }
  /** Kernel B-rep exact bounding box, filled by callers with a BREP kernel available. */
  bboxExact?: { x: [number, number]; y: [number, number]; z: [number, number] }
  faces: StepGeomFaceReport[]
  cylinders: StepGeomCylinderReport[]
  circles: StepGeomCircleEntry[]
  trimmed_curves: TrimmedCurveEntry[]
}

function addOrigin(p: StepVec3 | undefined, origin: StepVec3): StepVec3 | null {
  if (!p) return null
  return [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]]
}

function unitVec(v: StepVec3): StepVec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / len, v[1] / len, v[2] / len]
}

function dotVec(a: StepVec3, b: StepVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function round9(v: number): number {
  const r = Math.round(v * 1e9) / 1e9
  return Object.is(r, -0) ? 0 : r
}

function circleCenterAndAngles(
  index: StepGeomIndex,
  placementRef: number | undefined,
  origin: StepVec3,
): {
  center: StepVec3 | null
  normal: StepVec3
  u: StepVec3
  v: StepVec3
} {
  const placement = placementRef === undefined ? undefined : index.placements.get(placementRef)
  const originPoint = placement?.originRef === undefined ? undefined : index.points.get(placement.originRef)
  const center = addOrigin(originPoint, origin)
  const axis = (placement?.axisRef === undefined ? undefined : index.dirs.get(placement.axisRef)) ?? [0, 0, 1]
  const refDir = placement?.refDirectionRef === undefined ? undefined : index.dirs.get(placement.refDirectionRef)
  const basis = stepBasisInPlane(axis, refDir)
  return { center, normal: basis.n, u: basis.u, v: basis.v }
}

function edgeCurveReport(
  index: StepGeomIndex,
  edgeId: number,
  origin: StepVec3,
): StepGeomEdgeCurveReport | null {
  const edge = index.edges.get(edgeId)
  if (!edge) return null
  const curve = edge.curveRef === undefined ? undefined : index.curves.get(edge.curveRef)
  const type: 'LINE' | 'CIRCLE' | null = curve?.kind === 'line' ? 'LINE' : curve?.kind === 'circle' ? 'CIRCLE' : null
  const p1 = addOrigin(
    edge.v1 === undefined ? undefined : index.points.get(index.vertexPoint.get(edge.v1) ?? -1),
    origin,
  )
  const p2 = addOrigin(
    edge.v2 === undefined ? undefined : index.points.get(index.vertexPoint.get(edge.v2) ?? -1),
    origin,
  )
  const out: StepGeomEdgeCurveReport = {
    edge: edgeId,
    curve: edge.curveRef ?? null,
    type,
    v1: edge.v1 ?? null,
    v2: edge.v2 ?? null,
    p1,
    p2,
  }
  if (curve?.kind === 'line') {
    let d: StepVec3 | null = null
    if (curve.directionRef !== undefined) {
      const dirEntity = index.model.entities.get(curve.directionRef)
      if (dirEntity?.type === 'VECTOR') {
        const vector = index.vectors.get(curve.directionRef)
        const dir = vector?.directionRef === undefined ? undefined : index.dirs.get(vector.directionRef)
        if (dir) d = dir
      } else {
        const dir = index.dirs.get(curve.directionRef)
        if (dir) d = dir
      }
    }
    if (!d && p1 && p2) d = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]]
    out.point = p1
    out.direction = d
      ? (unitVec(d).map(round9) as StepVec3)
      : null
  } else if (curve?.kind === 'circle') {
    const frame = circleCenterAndAngles(index, curve.placementRef, origin)
    const angleOf = (p: StepVec3 | null): number | null => {
      if (!p || !frame.center) return null
      const d: StepVec3 = [p[0] - frame.center[0], p[1] - frame.center[1], p[2] - frame.center[2]]
      return Math.atan2(dotVec(d, frame.v), dotVec(d, frame.u)) * (180 / Math.PI)
    }
    const a1 = angleOf(p1)
    const a2 = angleOf(p2)
    out.center = frame.center
    out.axis = frame.normal
    out.u = frame.u
    out.v = frame.v
    out.radius = curve.radius ?? null
    out.start_angle_deg = a1
    out.end_angle_deg = a2
    const sweep = a1 !== null && a2 !== null ? (((a2 - a1) % 360) + 360) % 360 : null
    out.ccw_sweep_deg = sweep
    out.start_angle_rad = a1 !== null ? (a1 * Math.PI) / 180 : null
    out.end_angle_rad = a2 !== null ? (a2 * Math.PI) / 180 : null
    out.ccw_sweep_rad = sweep !== null ? (sweep * Math.PI) / 180 : null
  }
  return out
}

/**
 * Extract the per-face geometry report (`analyze_geom.extract`).
 * @param input - STEP text, bytes or a parsed model.
 * @param opts - Face filter, explicit local origin, file label, and `world` placement transform.
 * @returns Faces with surface parameters, loops, edges, cylinders, circles and 2D curves.
 */
export function analyzeStepGeometry(
  input: StepGeometryInput,
  opts: AnalyzeStepGeometryOptions = {},
): StepGeomReport {
  const model = stepModelOf(input)
  const index = buildStepGeomIndex(model)
  const origin = opts.origin ?? [0, 0, 0]
  const pointValues = [...index.points.values()].map((p) => addOrigin(p, origin) as StepVec3)
  const xs = pointValues.map((p) => p[0])
  const ys = pointValues.map((p) => p[1])
  const zs = pointValues.map((p) => p[2])
  const empty: [number, number] = [0, 0]
  const bbox = {
    x: (xs.length ? [Math.min(...xs), Math.max(...xs)] : empty) as [number, number],
    y: (ys.length ? [Math.min(...ys), Math.max(...ys)] : empty) as [number, number],
    z: (zs.length ? [Math.min(...zs), Math.max(...zs)] : empty) as [number, number],
  }
  const facesFilter = opts.faces ? new Set(opts.faces) : null

  const faces: StepGeomFaceReport[] = []
  for (const face of index.faces) {
    if (facesFilter && !facesFilter.has(face.id)) continue
    const loops: StepGeomLoopReport[] = []
    for (const boundRef of face.boundRefs) {
      const bound = index.bounds.get(boundRef)
      if (bound?.loopRef === undefined) continue
      const edges: StepGeomEdgeCurveReport[] = []
      for (const oeId of index.loops.get(bound.loopRef) ?? []) {
        const oe = index.orientedEdges.get(oeId)
        const edgeId = oe?.edgeRef
        if (edgeId === undefined || !index.edges.has(edgeId)) continue
        const report = edgeCurveReport(index, edgeId, origin)
        if (!report) continue
        report.oriented = (oe?.orientation ?? true) ? 'T' : 'F'
        edges.push(report)
      }
      const ordered = orderLoopEdges(edges)
      loops.push({ id: bound.loopRef, edges, ...ordered })
    }
    faces.push({
      id: face.id,
      orient: stepFaceSign(index, face.id) ? 'T' : 'F',
      surface: stepSurfaceInfo(index, face.surfaceRef, origin),
      loops,
    })
  }

  const cylinders: StepGeomCylinderReport[] = []
  for (const entity of model.entities.values()) {
    if (entity.type !== 'CYLINDRICAL_SURFACE') continue
    cylinders.push({ id: entity.id, ...stepSurfaceInfo(index, entity.id, origin) })
  }

  const circles: StepGeomCircleEntry[] = []
  for (const entity of model.entities.values()) {
    if (entity.type !== 'CIRCLE') continue
    const refs = stepRefsOf({ kind: 'list', items: entity.params.slice(1) })
    const placement = refs[0] === undefined ? undefined : index.placements.get(refs[0])
    const nums = stepNumbersOf({ kind: 'list', items: entity.params })
    const center = addOrigin(
      placement?.originRef === undefined ? undefined : index.points.get(placement.originRef),
      origin,
    )
    const axis = placement?.axisRef === undefined ? null : (index.dirs.get(placement.axisRef) ?? null)
    const uref = placement?.refDirectionRef === undefined ? null : (index.dirs.get(placement.refDirectionRef) ?? null)
    circles.push({
      id: entity.id,
      radius: nums[0] ?? null,
      center,
      axis: axis ? [axis[0], axis[1], axis[2]] : null,
      uref: uref ? [uref[0], uref[1], uref[2]] : null,
    })
  }

  const report: StepGeomReport = {
    ...(opts.file === undefined ? {} : { file: opts.file }),
    point_count_3d: index.points.size,
    bbox,
    bboxTextApprox: bbox,
    faces,
    cylinders,
    circles,
    trimmed_curves: extractStepTrimmedCurves(model, { origin }).curves,
  }
  if (opts.world) applyStepWorldTransforms(model, report)
  return report
}

function fmtNumber(v: number | null | undefined): string {
  if (v === null || v === undefined) return '-'
  if (typeof v !== 'number') return String(v)
  // Python formats -0.0 as "-0.000000"; JS toFixed drops the sign of negative zero.
  if (Object.is(v, -0)) return '-0.000000'
  return v.toFixed(6)
}

function fmtValue(v: unknown): string {
  if (v === null || v === undefined) return '-'
  if (typeof v === 'number') return fmtNumber(v)
  if (Array.isArray(v)) return `(${v.map((x) => fmtValue(x)).join(', ')})`
  return String(v)
}

function pyListRepr(list: [number, number]): string {
  const item = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v))
  return `[${list.map(item).join(', ')}]`
}

/**
 * Human-readable report matching `analyze_geom.py`'s `print_report` line layout.
 * @param report - Report produced by `analyzeStepGeometry`.
 * @returns Formatted multi-line text ending with a newline.
 */
export function formatAnalyzeGeometryReport(report: StepGeomReport): string {
  const lines: string[] = []
  const bb = report.bbox
  lines.push(`file: ${report.file ?? '-'}`)
  lines.push(`3D points: ${report.point_count_3d}`)
  lines.push(`bbox (text approx): X${pyListRepr(bb.x)} Y${pyListRepr(bb.y)} Z${pyListRepr(bb.z)}`)
  if (report.bboxExact) {
    const be = report.bboxExact
    lines.push(`bboxExact (kernel): X${pyListRepr(be.x)} Y${pyListRepr(be.y)} Z${pyListRepr(be.z)}`)
  }
  lines.push('')
  lines.push('=== FACES ===')
  for (const face of report.faces) {
    const s = face.surface
    lines.push('')
    lines.push(
      `FACE #${face.id} orient=${face.orient} surf#${s.surface ?? 'None'} ${s.type} r=${fmtValue(s.radius)} org=${fmtValue(s.origin)} axis=${fmtValue(s.axis)}`,
    )
    for (const loop of face.loops) {
      lines.push(`  loop #${loop.id} edges=${loop.edges.length}`)
      for (const ec of loop.edges) {
        if (ec.type === 'LINE') {
          lines.push(
            `    ${ec.oriented ?? '-'} edge#${ec.edge} LINE ${fmtValue(ec.p1)}->${fmtValue(ec.p2)} dir=${fmtValue(ec.direction)}`,
          )
        } else if (ec.type === 'CIRCLE') {
          lines.push(
            `    ${ec.oriented ?? '-'} edge#${ec.edge} CIRCLE r=${fmtValue(ec.radius)} ctr=${fmtValue(ec.center)} axis=${fmtValue(ec.axis)} ang=${fmtValue(ec.start_angle_deg)}->${fmtValue(ec.end_angle_deg)} ccw=${fmtValue(ec.ccw_sweep_deg)}deg`,
          )
        } else {
          lines.push(
            `    ${ec.oriented ?? '-'} edge#${ec.edge} ${ec.type ?? 'None'} ${fmtValue(ec.p1)}->${fmtValue(ec.p2)}`,
          )
        }
      }
    }
  }
  lines.push('')
  lines.push('=== CYLINDERS ===')
  for (const c of report.cylinders) {
    lines.push(`  CYL #${c.id} r=${fmtValue(c.radius)} ctr=${fmtValue(c.origin)} axis=${fmtValue(c.axis)}`)
  }
  lines.push('')
  lines.push('=== CIRCLES ===')
  for (const c of report.circles) {
    lines.push(`  CIRCLE #${c.id} r=${fmtValue(c.radius)} ctr=${fmtValue(c.center)} axis=${fmtValue(c.axis)} uref=${fmtValue(c.uref)}`)
  }
  return `${lines.join('\n')}\n`
}
