/**
 * K-03: arbitrary-plane exact section profile with analytic segments, source
 * face attribution, containment forest and optional planar face area.
 *
 * @platform occt — 本文件调用 occt-wasm 原生 sectionPlane / surfaceData 等能力。
 */

import type { OcctKernel, ShapeHandle, SurfaceData } from 'occt-wasm'
import type { BrepHandle, BrepNurbsCurveData } from '../brep/engine/types'
import { getBrepApi } from '../brep/handle-bridge'
import type { Shape } from '../shape/types'
import { brepOf } from '../shape'
import { fromOcctShapeHandle, getOcctKernel, toOcctShapeHandle } from '../occt-kernel/occtKernel'
import { mapOcctCurveData } from '../occt-kernel/occt-primitives'
import { assertKernelFor } from './internal/l3-bridge'
import { faijsError } from './faijs-error'
import {
  chainLoopsDetailed, type Loop, type LoopEdgeRun, type SectionEdge,
} from './section-face'
import {
  runsToSegments, type LoopCurveInfo, type SegmentPlaneContext,
} from './sections/segments'
import {
  reverseSegmentCycle,
  type SectionArcSegment, type SectionSegment,
} from './sections/contract'

/** 3D point or direction tuple `[x, y, z]` in mm. */
export type Vec3 = [number, number, number]

/** Section plane input. */
export interface SectionProfilePlaneInput {
  point: Vec3
  normal: Vec3
  xAxis?: Vec3
}

/** Options for `sectionProfile`. */
export interface SectionProfileOptions {
  plane: SectionProfilePlaneInput
  want?: 'curves' | 'faces'
  strictClosed?: boolean
  withSourceSolid?: boolean
}

/** One island (outer loop + direct holes). */
export interface SectionProfileIsland {
  islandIndex: number
  area: number
  areaExact: boolean
  areaMethod: 'green-analytic' | 'surface-gprop' | 'green-numeric'
  outer: SectionSegment[]
  holes: SectionSegment[][]
  outerSourceFaces: number[][]
  holeSourceFaces: number[][][]
  sourceFaceIndices: number[]
  solidIndices: number[]
}

/** One open chain. */
export interface SectionProfileOpenChain {
  segments: SectionSegment[]
  sourceFaces: number[][]
}

/** Result of `sectionProfile`. */
export interface SectionProfileResult {
  schemaVersion: 1
  units: 'mm'
  angleUnit: 'deg'
  plane: { point: Vec3; normal: Vec3; xAxis: Vec3; yAxis: Vec3 }
  want: 'curves' | 'faces'
  islands: SectionProfileIsland[]
  openChains: SectionProfileOpenChain[]
  diagnostics: { codes: string[]; coincidentFaceIndices: number[]; notes: string[] }
}

type P2 = [number, number]

function finiteTuple(v: unknown, len: number): v is number[] {
  return Array.isArray(v) && v.length === len && v.every((n) => typeof n === 'number' && Number.isFinite(n))
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2])
  return [v[0] / l, v[1] / l, v[2] / l]
}
function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function ptr(p: Vec3) { return { x: p[0], y: p[1], z: p[2] } }

function expandedKnots(knots: readonly number[], mults: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < knots.length; i++) for (let j = 0; j < Math.max(1, Math.round(mults[i] ?? 1)); j++) out.push(knots[i]!)
  return out
}

function evalNurbs2D(
  degree: number, knots: number[], mults: number[], poles: P2[], weights: number[] | undefined, t: number,
): P2 {
  const U = expandedKnots(knots, mults)
  const n = poles.length
  const w = weights ?? poles.map(() => 1)
  let span = degree
  for (let i = degree; i < n; i++) if (U[i]! <= t && t <= U[i + 1]!) { span = i; break }
  const H: number[][] = poles.map((p, i) => [p[0] * w[i]!, p[1] * w[i]!, w[i]!])
  const d: number[][] = []
  for (let j = 0; j <= degree; j++) d.push(H[span - degree + j]!.slice())
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j
      const den = U[i + degree - r + 1]! - U[i]!
      const a = den > 0 ? (t - U[i]!) / den : 0
      d[j] = d[j]!.map((c, k) => (1 - a) * d[j - 1]![k]! + a * c)
    }
  }
  const ww = d[degree]![2]!
  return [d[degree]![0]! / ww, d[degree]![1]! / ww]
}

function arcAngles(seg: SectionArcSegment): [number, number] {
  const start = (seg.startDeg * Math.PI) / 180
  let end = (seg.endDeg * Math.PI) / 180
  if (seg.ccw) {
    while (end < start) end += 2 * Math.PI
  } else {
    while (end > start) end -= 2 * Math.PI
  }
  return [start, end]
}

function evalSegment(seg: SectionSegment, u: number): P2 {
  if (seg.kind === 'line') return [seg.x1 + (seg.x2 - seg.x1) * u, seg.y1 + (seg.y2 - seg.y1) * u]
  if (seg.kind === 'arc') {
    const [a0, a1] = arcAngles(seg)
    const a = a0 + (a1 - a0) * u
    return [seg.cx + seg.r * Math.cos(a), seg.cy + seg.r * Math.sin(a)]
  }
  if (seg.spline !== undefined) {
    const sp = seg.spline
    return evalNurbs2D(sp.degree, sp.knots, sp.multiplicities, sp.poles, sp.rational ? sp.weights : undefined, sp.first + (sp.last - sp.first) * u)
  }
  if (seg.ellipse) {
    const b = seg.ellipse
    const t = b.first + (b.last - b.first) * u
    return [
      b.cx + b.majorRadius * Math.cos(t) * b.xDir[0] + b.minorRadius * Math.sin(t) * b.yDir[0],
      b.cy + b.majorRadius * Math.cos(t) * b.xDir[1] + b.minorRadius * Math.sin(t) * b.yDir[1],
    ]
  }
  if (seg.hyperbola) {
    const b = seg.hyperbola
    const t = b.first + (b.last - b.first) * u
    return [
      b.cx + b.majorRadius * Math.cosh(t) * b.xDir[0] + b.minorRadius * Math.sinh(t) * b.yDir[0],
      b.cy + b.majorRadius * Math.cosh(t) * b.xDir[1] + b.minorRadius * Math.sinh(t) * b.yDir[1],
    ]
  }
  if (seg.parabola) {
    const b = seg.parabola
    const t = b.first + (b.last - b.first) * u
    return [
      b.vx + (t * t / (4 * b.focal)) * b.xDir[0] + t * b.yDir[0],
      b.vy + (t * t / (4 * b.focal)) * b.xDir[1] + t * b.yDir[1],
    ]
  }
  return [seg.x1 + (seg.x2 - seg.x1) * u, seg.y1 + (seg.y2 - seg.y1) * u]
}

function polylineOfSegments(segs: SectionSegment[], subLine: number, subArc: number, subOther: number): P2[] {
  const pts: P2[] = []
  for (const seg of segs) {
    const n = seg.kind === 'line' ? subLine : seg.kind === 'arc' ? subArc : subOther
    for (let k = 0; k <= n; k++) {
      const q = evalSegment(seg, k / n)
      const prev = pts[pts.length - 1]
      if (prev === undefined || Math.hypot(prev[0] - q[0], prev[1] - q[1]) > 1e-12) pts.push(q)
    }
  }
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (pts.length > 1 && first && last && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-12) pts.pop()
  return pts
}

function analyticArea(segs: SectionSegment[]): number | null {
  let s = 0
  for (const seg of segs) {
    if (seg.kind === 'line') {
      s += 0.5 * (seg.x1 * seg.y2 - seg.x2 * seg.y1)
    } else if (seg.kind === 'arc') {
      const [a0, a1] = arcAngles(seg)
      s += 0.5 * (seg.cx * seg.r * (Math.sin(a1) - Math.sin(a0)) - seg.cy * seg.r * (Math.cos(a1) - Math.cos(a0)) + seg.r * seg.r * (a1 - a0))
    } else {
      return null
    }
  }
  return s
}

function sampleArea(segs: SectionSegment[], otherSub = 256): number {
  let s = 0
  let prev: P2 | null = null
  let first: P2 | null = null
  for (const seg of segs) {
    const n = seg.kind === 'line' ? 1 : seg.kind === 'arc' ? 32 : otherSub
    for (let k = 0; k <= n; k++) {
      const q = evalSegment(seg, k / n)
      if (prev !== null) s += prev[0] * q[1] - q[0] * prev[1]
      else first = q
      prev = q
    }
  }
  if (prev !== null && first !== null) s += prev[0] * first[1] - first[0] * prev[1]
  return s / 2
}

function pointOnSegmentBoundary(pt: P2, poly: P2[], tol = 1e-7): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!
    const b = poly[(i + 1) % poly.length]!
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const l2 = dx * dx + dy * dy
    let t = l2 > 0 ? ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / l2 : 0
    t = Math.max(0, Math.min(1, t))
    const d = Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy))
    if (d < tol) return true
  }
  return false
}

function pointInPoly(pt: P2, poly: P2[]): boolean {
  if (pointOnSegmentBoundary(pt, poly)) return false
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!
    const b = poly[j]!
    if ((a[1] > pt[1]) !== (b[1] > pt[1])) {
      const x = ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]
      if (pt[0] < x) inside = !inside
    }
  }
  return inside
}

function planeError(code: string, detail: string): never {
  throw faijsError(code, detail, { hint: 'Provide finite length-3 point/normal vectors; normal non-zero.' })
}

/**
 * Exact arbitrary-plane section profile with analytic segments, faces/holes
 * containment forest, source face attribution and optional face area.
 *
 * @group 测量
 * @inputs 2
 * @async false
 * @qual ok
 * @name sectionProfile
 * @note Platform op: OCCT only. Angles are degrees; lengths are mm.
 * @returns object Section profile result with islands, openChains and diagnostics.
 * @param shape - Solid/shell/compound to section. type:Shape required:true
 * @param options - `{ plane, want?, strictClosed?, withSourceSolid? }`. type:object required:true
 * @example
 * const p = cad.sectionProfile(part0, { plane: { point: [0, 0, 5], normal: [0, 0, 1] } })
 * console.log(p.islands[0]?.area)
 */
export function sectionProfile(shape: Shape, options: SectionProfileOptions): SectionProfileResult {
  assertKernelFor('sectionProfile', 'occt')
  if (options === null || typeof options !== 'object' || options.plane === null || typeof options.plane !== 'object') {
    throw faijsError('E_SECTION_PROFILE_BAD_PLANE', 'options.plane is required', {
      hint: 'Provide options.plane as { point: [x, y, z], normal: [x, y, z] }.' })
  }
  const want = options.want ?? 'faces'
  if (want !== 'faces' && want !== 'curves') {
    throw faijsError('E_SECTION_PROFILE_BAD_OPTIONS', `want must be 'faces' or 'curves', got ${JSON.stringify(want)}`, {
      hint: 'Set want to \'faces\' (default) or \'curves\'.' })
  }
  if (options.strictClosed !== undefined && typeof options.strictClosed !== 'boolean') {
    throw faijsError('E_SECTION_PROFILE_BAD_OPTIONS', 'strictClosed must be a boolean', {
      hint: 'Set strictClosed to true or false.' })
  }
  if (options.withSourceSolid !== undefined && typeof options.withSourceSolid !== 'boolean') {
    throw faijsError('E_SECTION_PROFILE_BAD_OPTIONS', 'withSourceSolid must be a boolean', {
      hint: 'Set withSourceSolid to true or false.' })
  }
  const rawPoint = options.plane.point
  const rawNormal = options.plane.normal
  if (!finiteTuple(rawPoint, 3) || !finiteTuple(rawNormal, 3)) planeError('E_SECTION_PROFILE_BAD_PLANE', 'plane.point and plane.normal must be finite [x,y,z] vectors')
  const P0: Vec3 = [rawPoint[0], rawPoint[1], rawPoint[2]]
  const nLen = Math.hypot(rawNormal[0], rawNormal[1], rawNormal[2])
  if (!(nLen >= 1e-12)) planeError('E_SECTION_PROFILE_BAD_PLANE', 'plane.normal must be non-zero')
  const n: Vec3 = [rawNormal[0] / nLen, rawNormal[1] / nLen, rawNormal[2] / nLen]
  let u: Vec3
  if (options.plane.xAxis !== undefined) {
    if (!finiteTuple(options.plane.xAxis, 3)) planeError('E_SECTION_PROFILE_BAD_XAXIS', 'plane.xAxis must be finite [x,y,z]')
    const xr: Vec3 = [options.plane.xAxis[0], options.plane.xAxis[1], options.plane.xAxis[2]]
    const dn = dot(xr, n)
    const proj: Vec3 = [xr[0] - dn * n[0], xr[1] - dn * n[1], xr[2] - dn * n[2]]
    const l = Math.hypot(proj[0], proj[1], proj[2])
    if (!(l >= 1e-12)) planeError('E_SECTION_PROFILE_BAD_XAXIS', 'plane.xAxis is parallel to normal')
    u = [proj[0] / l, proj[1] / l, proj[2] / l]
  } else {
    const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    let best = axes[0]!
    let bestAbs = Math.abs(dot(best, n))
    for (const a of axes.slice(1)) {
      const v = Math.abs(dot(a, n))
      if (v < bestAbs) { best = a; bestAbs = v }
    }
    const dn = dot(best, n)
    const proj: Vec3 = [best[0] - dn * n[0], best[1] - dn * n[1], best[2] - dn * n[2]]
    u = norm(proj)
  }
  const v = cross(n, u)

  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'sectionProfile requires a BREP handle (mesh-only shape has none)', {
      hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape。',
    })
  }
  const api = getBrepApi()
  const raw: OcctKernel = getOcctKernel()
  const root = toOcctShapeHandle(h)
  const ctx: SegmentPlaneContext = { point: P0, normal: n, u, v }
  const codes = new Set<string>()
  const notes: string[] = []
  const addCode = (c: string) => codes.add(c)

  const mark = raw.checkpoint()
  try {
    // Plane anchor near model bbox center to avoid numerical issues far from origin.
    let C: Vec3 = P0
    try {
      const bb = raw.getBoundingBox(root)
      C = [(bb.xmin + bb.xmax) / 2, (bb.ymin + bb.ymax) / 2, (bb.zmin + bb.zmax) / 2]
    } catch { /* fallback P0 */ }
    const dist = dot([C[0] - P0[0], C[1] - P0[1], C[2] - P0[2]], n)
    const anchor: Vec3 = [C[0] - n[0] * dist, C[1] - n[1] * dist, C[2] - n[2] * dist]

    const faceHandles = raw.getSubShapes(root, 'face')
    const solidAxes = raw.ancestorsIndexed(root, 'face', 'solid')
    const faceSolids: number[][] = []
    for (let f = 0; f < faceHandles.length; f++) {
      faceSolids.push(Array.from(solidAxes.values.subarray(solidAxes.offsets[f] ?? 0, solidAxes.offsets[f + 1] ?? 0)))
    }

    // Coplanar face prescan.
    const coincidentFaceIndices: number[] = []
    const candidate = new Set<number>(faceHandles.map((_, i) => i))
    for (let f = 0; f < faceHandles.length; f++) {
      let sd: SurfaceData | undefined
      try { sd = raw.surfaceData(faceHandles[f]!) } catch { continue }
      if (sd === undefined || String(sd.kind).toLowerCase() !== 'plane' || !('normal' in sd)) continue
      const sn = sd.normal
      const sl = (sd as { location?: { x: number; y: number; z: number } }).location
      if (sl === undefined) continue
      const dN = Math.abs(sn.x * n[0] + sn.y * n[1] + sn.z * n[2])
      const dP = Math.abs((sl.x - anchor[0]) * n[0] + (sl.y - anchor[1]) * n[1] + (sl.z - anchor[2]) * n[2])
      if (dN > 1 - 1e-9 && dP < Math.max(raw.shapeTolerance(faceHandles[f]!), 1e-6)) {
        coincidentFaceIndices.push(f)
        candidate.delete(f)
        addCode('SECTION_COINCIDENT_FACE')
        notes.push(`face ${f} is coplanar with the section plane`)
      }
    }

    let sec: ShapeHandle
    try {
      sec = raw.sectionPlane(root, ptr(anchor), ptr(n))
    } catch (err) {
      const kernelMessage = err instanceof Error ? err.message : String(err)
      if (coincidentFaceIndices.length > 0) {
        throw faijsError('E_SECTION_PROFILE_COINCIDENT_SECTION', `section plane is coplanar with faces [${coincidentFaceIndices.join(', ')}]: ${kernelMessage}`, {
          hint: '截面平面与模型平面共面，OCCT BRepAlgoAPI_Section 无法给出稳定有限交线；请将 plane.point 沿 normal 微小平移（如 1e-4 mm）避开共面后重试。',
          details: { coincidentFaceIndices: [...coincidentFaceIndices], kernelMessage },
        })
      }
      throw faijsError('E_SECTION_PROFILE_KERNEL_FAILED', kernelMessage, {
        hint: 'sectionPlane failed; check the plane and model geometry.',
        details: { kernelMessage },
      })
    }

    // Candidate face boxes/tolerances.
    const faceTol = faceHandles.map((fh, f) => {
      if (!candidate.has(f)) return 0
      try { return raw.shapeTolerance(fh) } catch { return 1e-6 }
    })
    const faceBox = faceHandles.map((fh, f) => {
      if (!candidate.has(f)) return null
      try { return raw.getBoundingBox(fh, { precise: false, useTriangulation: false }) } catch { return null }
    })
    const edgeHandles = raw.getSubShapes(sec, 'edge')
    const curveCache = new Map<BrepHandle, LoopCurveInfo>()
    const edgeSourceFaces = new Map<BrepHandle, number[]>()
    const sectionEdges: SectionEdge[] = []
    let filteredCoincidentEdge = false
    for (const eh of edgeHandles) {
      if (raw.isDegenerate(eh)) {
        addCode('SECTION_DEGENERATED_EDGE')
        continue
      }
      let range: { first: number; last: number }
      try { range = raw.curveParameters(eh) } catch (err) {
        throw faijsError('E_SECTION_PROFILE_CURVE_DATA', err instanceof Error ? err.message : String(err), {
          hint: 'Ensure the section edge has a valid curve parameter range.' })
      }
      let snap
      try {
        const cd = raw.curveData(eh)
        range = raw.curveParameters(eh)
        snap = mapOcctCurveData(cd)
        if ('bspline' in snap && snap.bspline !== undefined) {
          const bs: BrepNurbsCurveData = snap.bspline
          if (bs.periodic) {
            throw faijsError('E_SECTION_PROFILE_CURVE_DATA', 'periodic B-spline section edge is not supported by this implementation', {
              hint: 'Avoid periodic B-spline section edges, or shift/rotate the section plane so section edges are non-periodic.',
              details: { first: range.first, last: range.last },
            })
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('E_SECTION_PROFILE_CURVE_DATA')) throw err
        throw faijsError('E_SECTION_PROFILE_CURVE_DATA', err instanceof Error ? err.message : String(err), {
          hint: 'Ensure the kernel returns valid curve data for the section edges.' })
      }
      const pFirst = raw.curvePointAtParam(eh, range.first)
      const pLast = raw.curvePointAtParam(eh, range.last)
      const approx = !['line', 'circle', 'ellipse', 'parabola', 'hyperbola'].includes(String(snap.kind))
      const eHandle = fromOcctShapeHandle(eh)
      curveCache.set(eHandle, {
        snap, range, pFirst, pLast, approx,
        tolerance: raw.shapeTolerance(eh),
      })

      // Source face attribution with 5 parameter samples.
      const src: number[] = []
      const samples: Array<Vec3 | null> = []
      for (let k = 0; k <= 4; k++) {
        const t = range.first + (range.last - range.first) * (k / 4)
        try {
          const p = raw.curvePointAtParam(eh, t)
          samples.push([p.x, p.y, p.z])
        } catch { samples.push(null) }
      }
      for (let f = 0; f < faceHandles.length; f++) {
        if (!candidate.has(f)) continue
        const tol = Math.max(2 * faceTol[f]!, 1e-5)
        const pad = Math.max(faceTol[f]!, 1e-6)
        const box = faceBox[f]
        if (box !== null && samples.every((p) => p === null || p[0] < box.xmin - pad || p[0] > box.xmax + pad || p[1] < box.ymin - pad || p[1] > box.ymax + pad || p[2] < box.zmin - pad || p[2] > box.zmax + pad)) continue
        let ok = true
        for (const p of samples) {
          if (p === null) { ok = false; break }
          try {
            const uv = raw.uvFromPoint(faceHandles[f]!, ptr(p))
            const q = raw.pointOnSurface(faceHandles[f]!, uv.u, uv.v)
            const d3 = Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2])
            const cls = String(raw.classifyPointOnFace(faceHandles[f]!, uv.u, uv.v))
            if (!(d3 <= tol) || (cls !== 'in' && cls !== 'on')) { ok = false; break }
          } catch { ok = false; break }
        }
        if (ok) src.push(f)
      }
      if (src.length === 0) {
        filteredCoincidentEdge = true
        continue
      }
      edgeSourceFaces.set(eHandle, src)
      sectionEdges.push({
        handle: eHandle,
        points: [pFirst.x, pFirst.y, pFirst.z, pLast.x, pLast.y, pLast.z],
        start: [pFirst.x, pFirst.y, pFirst.z],
        end: [pLast.x, pLast.y, pLast.z],
      })
    }
    if (filteredCoincidentEdge) addCode('SECTION_COINCIDENT_EDGE_FILTERED')

    const planeOut = { point: P0, normal: n, xAxis: u, yAxis: v }
    if (sectionEdges.length === 0) {
      addCode('SECTION_EMPTY')
      return {
        schemaVersion: 1, units: 'mm', angleUnit: 'deg', plane: planeOut, want,
        islands: [], openChains: [], diagnostics: { codes: [...codes], coincidentFaceIndices, notes },
      }
    }

    const { loops, openChains } = chainLoopsDetailed(api, sectionEdges)
    if (openChains.length > 0) {
      if (options.strictClosed === true) {
        throw faijsError('E_SECTION_PROFILE_OPEN_CHAIN', `${openChains.length} open section chain(s) found`, {
          hint: 'Set strictClosed:false to receive openChains, or adjust the plane.',
          details: { openChainCount: openChains.length },
        })
      }
      addCode('OPEN_SECTION_CHAIN')
    }
    const openOut: SectionProfileOpenChain[] = openChains.map((oc) => {
      const runs = oc.edgeRuns ?? []
      const segments = runs.length > 0 ? runsToSegments(api, runs, ctx, curveCache) : []
      return { segments, sourceFaces: runs.map((r) => edgeSourceFaces.get(r.handle) ?? []) }
    })

    interface LoopData {
      loop: Loop
      runs: LoopEdgeRun[]
      segs: SectionSegment[]
      srcFaces: number[][]
      poly: P2[]
      area: number
      exactArea: boolean
      parent: number
      depth: number
    }
    const loopData: LoopData[] = []
    for (const lp of loops) {
      const runs = lp.edgeRuns ?? []
      const segs = runs.length > 0 ? runsToSegments(api, runs, ctx, curveCache) : []
      const srcFaces = runs.map((r) => edgeSourceFaces.get(r.handle) ?? [])
      const analytic = analyticArea(segs)
      const area = analytic !== null ? analytic : sampleArea(segs, 64)
      const poly = polylineOfSegments(segs, 1, 32, 64)
      loopData.push({ loop: lp, runs, segs, srcFaces, poly, area, exactArea: analytic !== null, parent: -1, depth: 0 })
    }
    const order = loopData.map((_, i) => i).sort((a, b) => Math.abs(loopData[b]!.area) - Math.abs(loopData[a]!.area) || a - b)
    for (const i of order) {
      const cur = loopData[i]!
      const candidates = order.filter((j) => j !== i && Math.abs(loopData[j]!.area) > Math.abs(cur.area))
      let chosen = -1
      let bestMag = Infinity
      for (const j of candidates) {
        const par = loopData[j]!
        const seg = cur.segs[0]
        if (seg === undefined) continue
        const q = evalSegment(seg, 0.5)
        if (pointInPoly(q, par.poly) && Math.abs(par.area) < bestMag) {
          bestMag = Math.abs(par.area)
          chosen = j
        }
      }
      cur.parent = chosen
      cur.depth = chosen < 0 ? 0 : loopData[chosen]!.depth + 1
    }

    const islands: SectionProfileIsland[] = []
    let islandCounter = 0
    for (const i of order) {
      const outer = loopData[i]!
      if (outer.depth % 2 !== 0) continue
      const holeIdxs = loopData
        .map((_, idx) => idx)
        .filter((idx) => loopData[idx]!.parent === i && loopData[idx]!.depth % 2 === 1)

      const canonFor = (ld: LoopData, wantCcw: boolean): { segs: SectionSegment[]; src: number[][]; buildRuns: Array<{ handle: BrepHandle; useRev: boolean }>; flipped: boolean } => {
        const mag = Math.abs(ld.area)
        const flip = mag > 1e-14 && (wantCcw ? ld.area < 0 : ld.area > 0)
        if (!flip) {
          return {
            segs: ld.segs,
            src: ld.srcFaces,
            buildRuns: ld.runs.map((r) => ({ handle: r.handle, useRev: r.reversed })),
            flipped: false,
          }
        }
        return {
          segs: reverseSegmentCycle(ld.segs),
          src: ld.srcFaces.slice().reverse(),
          buildRuns: ld.runs.slice().reverse().map((r) => ({ handle: r.handle, useRev: !r.reversed })),
          flipped: true,
        }
      }

      const outerCanon = canonFor(outer, true)
      const holeCanons = holeIdxs.map((hi) => ({ ld: loopData[hi]!, canon: canonFor(loopData[hi]!, false) }))
      const srcAll = [...outerCanon.src, ...holeCanons.flatMap((h) => h.canon.src)]
      const sourceFaceIndices = [...new Set(srcAll.flat())].sort((a, b) => a - b)
      const solidSet = new Set<number>()
      if (options.withSourceSolid !== false) {
        for (const f of sourceFaceIndices) for (const s of faceSolids[f] ?? []) solidSet.add(s)
      }

      const allSegs = [...outerCanon.segs, ...holeCanons.flatMap((h) => h.canon.segs)]
      const analyticOuter = analyticArea(outerCanon.segs)
      const analyticHoles = holeCanons.map((h) => analyticArea(h.canon.segs))
      const allAnalytic = analyticOuter !== null && analyticHoles.every((a) => a !== null)
      let area: number
      let areaMethod: SectionProfileIsland['areaMethod']
      let areaExact: boolean

      if (want === 'curves') {
        if (allAnalytic) {
          area = Math.max(0, Math.abs(analyticOuter!) - analyticHoles.reduce((s, a) => s + Math.abs(a!), 0))
          areaMethod = 'green-analytic'
          areaExact = true
        } else {
          area = Math.max(0, Math.abs(sampleArea(outerCanon.segs, 256)) - holeCanons.reduce((s, h) => s + Math.abs(sampleArea(h.canon.segs, 256)), 0))
          areaMethod = 'green-numeric'
          areaExact = false
        }
      } else {
        try {
          const mkEdges = (buildRuns: Array<{ handle: BrepHandle; useRev: boolean }>) =>
            buildRuns.map((b) => (b.useRev ? api.reverseShape(b.handle) : b.handle))
          const outerWire = api.makeWire(mkEdges(outerCanon.buildRuns))
          let faceH = api.makeFace(outerWire)
          if (holeCanons.length > 0) {
            const holeWires = holeCanons.map((h) => api.makeWire(mkEdges(h.canon.buildRuns)))
            faceH = api.addHolesInFace(faceH, holeWires)
          }
          area = Math.max(0, api.getSurfaceArea(faceH))
          areaMethod = 'surface-gprop'
          areaExact = false
        } catch (err) {
          addCode('SECTION_FACE_BUILD_FAILED')
          notes.push(`island ${islandCounter}: face build failed: ${err instanceof Error ? err.message : String(err)}`)
          if (allAnalytic) {
            area = Math.max(0, Math.abs(analyticOuter!) - analyticHoles.reduce((s, a) => s + Math.abs(a!), 0))
            areaMethod = 'green-analytic'
            areaExact = true
          } else {
            addCode('SECTION_AREA_NUMERIC_FALLBACK')
            area = Math.max(0, Math.abs(sampleArea(outerCanon.segs, 256)) - holeCanons.reduce((s, h) => s + Math.abs(sampleArea(h.canon.segs, 256)), 0))
            areaMethod = 'green-numeric'
            areaExact = false
          }
        }
      }
      void allSegs
      islands.push({
        islandIndex: islandCounter++,
        area,
        areaExact,
        areaMethod,
        outer: outerCanon.segs,
        holes: holeCanons.map((h) => h.canon.segs),
        outerSourceFaces: outerCanon.src,
        holeSourceFaces: holeCanons.map((h) => h.canon.src),
        sourceFaceIndices,
        solidIndices: [...solidSet].sort((a, b) => a - b),
      })
    }

    return {
      schemaVersion: 1, units: 'mm', angleUnit: 'deg', plane: planeOut, want,
      islands, openChains: openOut,
      diagnostics: { codes: [...codes], coincidentFaceIndices, notes },
    }
  } finally {
    raw.releaseSince(mark)
  }
}
