/**
 * Element naming for sketch internal shapes (FreeCAD `InternalShape.ElementReverseMap` port).
 *
 * Every BREP edge / face of a sketch face product gets a deterministic mapped
 * name derived from the source sketch geometry IDs:
 * - an unsplit edge of geometry g1 → `g1;SKT`
 * - additional split fragments → `g1;SKT.2`, `g1;SKT.3`, …
 * - a face → `<boundary source bases joined by +>;FAC:<faceIndex>`
 *   e.g. `g1;SKT;FAC:1`, `g1;SKT+g2;SKT;FAC:3`
 *
 * The reverse map uses the kernel's indexed sub-shape names as keys
 * (`Edge1`, `Face1`, …) so a caller can translate an indexed reference into a
 * sketch-meaningful mapped name and back. Construction targets are ignored
 * (they never contribute to internal faces), matching FreeCAD.
 *
 * @module
 */
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'
import type { Plane } from '../geometry2d/bridge/plane'
import { brepOf, ensureSlot } from '../shape'
import type { Shape } from '../shape/types'
import type { Contour, ContourSeg } from './contour.js'
import type { FcstdSketchGeom } from './fcstd-types.js'
import { sampleBSpline, evalBSpline, type BSplineCurveData } from './bspline.js'

interface Pt2 {
  x: number
  y: number
}

const TOL = 1e-5
const TWO_PI = Math.PI * 2

function roundKey(v: number): string {
  return String(Math.round(v * 1e6) / 1e6)
}

function dist(a: Pt2, b: Pt2): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function pointSegDist(p: Pt2, a: Pt2, b: Pt2): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-18) return dist(p, a)
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

function pointPolylineDist(p: Pt2, pts: readonly Pt2[]): number {
  let best = Infinity
  for (let i = 1; i < pts.length; i++) best = Math.min(best, pointSegDist(p, pts[i - 1]!, pts[i]!))
  if (pts.length === 1) best = dist(p, pts[0]!)
  return best
}

function normalizeAngle(a: number): number {
  let r = a % TWO_PI
  if (r < 0) r += TWO_PI
  return r
}

function angleInSweep(angle: number, start: number, end: number): boolean {
  const sweep = end - start
  if (sweep >= TWO_PI - 1e-9) return true
  const rel = normalizeAngle(angle - start)
  return rel <= sweep + 1e-7 || rel >= TWO_PI - 1e-7
}

/** Sample one contour segment into a 2D polyline. */
function sampleSeg(seg: ContourSeg, count = 9): Pt2[] {
  const pts: Pt2[] = []
  switch (seg.kind) {
    case 'line':
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1)
        pts.push({ x: seg.x1 + (seg.x2 - seg.x1) * t, y: seg.y1 + (seg.y2 - seg.y1) * t })
      }
      return pts
    case 'centerAngleArc': {
      const a0 = seg.ccw ? seg.startAngle : seg.endAngle
      const a1 = seg.ccw ? seg.endAngle : seg.startAngle
      let delta = a1 - a0
      if (Math.abs(delta) < 1e-12) delta = TWO_PI
      if (delta < 0) delta += TWO_PI
      for (let i = 0; i < count; i++) {
        const ang = a0 + delta * (i / (count - 1))
        pts.push({ x: seg.cx + seg.radius * Math.cos(ang), y: seg.cy + seg.radius * Math.sin(ang) })
      }
      return pts
    }
    case 'spline': {
      const knots: number[] = []
      for (let i = 0; i < seg.knots.length; i++) {
        const k = seg.knots[i]!
        const mult = seg.multiplicities[i] ?? 1
        for (let j = 0; j < mult; j++) knots.push(k)
      }
      const poles: Pt2[] = []
      for (let i = 0; i + 1 < seg.poles.length; i += 2) poles.push({ x: seg.poles[i]!, y: seg.poles[i + 1]! })
      const d: BSplineCurveData = { poles, knots, degree: seg.degree, periodic: seg.periodic ?? false }
      if (seg.weights !== undefined) d.weights = seg.weights
      const lo = seg.first ?? knots[seg.degree] ?? 0
      const hi = seg.last ?? knots[knots.length - seg.degree - 1] ?? lo
      for (let i = 0; i < count; i++) {
        const t = lo + (hi - lo) * (i / (count - 1))
        const p = evalBSpline(d, t)
        pts.push({ x: p.x, y: p.y })
      }
      return pts
    }
    case 'ellipse': {
      const a0 = seg.startAngle
      const a1 = seg.endAngle
      let delta = a1 - a0
      if (Math.abs(delta) < 1e-12) delta = TWO_PI
      const ca = Math.cos(seg.angleXU)
      const sa = Math.sin(seg.angleXU)
      for (let i = 0; i < count; i++) {
        const t = a0 + delta * (i / (count - 1))
        const px = seg.majorRadius * Math.cos(t)
        const py = seg.minorRadius * Math.sin(t)
        pts.push({ x: seg.cx + px * ca - py * sa, y: seg.cy + px * sa + py * ca })
      }
      return pts
    }
    case 'hyperbola': {
      const ca = Math.cos(seg.angleXU)
      const sa = Math.sin(seg.angleXU)
      for (let i = 0; i < count; i++) {
        const u = seg.startParam + (seg.endParam - seg.startParam) * (i / (count - 1))
        const px = seg.majorRadius * Math.cosh(u)
        const py = seg.minorRadius * Math.sinh(u)
        pts.push({ x: seg.cx + px * ca - py * sa, y: seg.cy + px * sa + py * ca })
      }
      return pts
    }
    case 'parabola': {
      const ca = Math.cos(seg.angleXU)
      const sa = Math.sin(seg.angleXU)
      for (let i = 0; i < count; i++) {
        const u = seg.startParam + (seg.endParam - seg.startParam) * (i / (count - 1))
        const along = (u * u) / (4 * seg.focal)
        pts.push({ x: seg.vx + along * ca - u * sa, y: seg.vy + along * sa + u * ca })
      }
      return pts
    }
  }
}

/** Candidate source geometry with its mapped base name and matching cache. */
interface Source {
  base: string
  geom: FcstdSketchGeom
  poly?: Pt2[]
}

function sourceBaseName(geoms: readonly { tag?: string }[], index: number): string {
  const tag = geoms[index]?.tag
  return tag !== undefined && tag.length > 0 ? tag : `g${index + 1}`
}

function geomPolyline(g: FcstdSketchGeom): Pt2[] | undefined {
  switch (g.kind) {
    case 'bspline': {
      const d: BSplineCurveData = {
        poles: g.poles,
        knots: g.knots,
        degree: g.degree,
        periodic: g.periodic ?? false,
      }
      if (g.weights !== undefined) d.weights = g.weights
      return sampleBSpline(d, 6).map((p) => ({ x: p.x, y: p.y }))
    }
    case 'ellipse': {
      const full = g.startAngle === undefined || g.endAngle === undefined
      const a0 = full ? 0 : g.startAngle!
      const a1 = full ? TWO_PI : g.endAngle!
      const n = 64
      const ca = Math.cos(g.angleXU)
      const sa = Math.sin(g.angleXU)
      const pts: Pt2[] = []
      for (let i = 0; i <= n; i++) {
        const t = a0 + (a1 - a0) * (i / n)
        const px = g.majorRadius * Math.cos(t)
        const py = g.minorRadius * Math.sin(t)
        pts.push({ x: g.cx + px * ca - py * sa, y: g.cy + px * sa + py * ca })
      }
      return pts
    }
    case 'hyperbola': {
      const n = 64
      const ca = Math.cos(g.angleXU)
      const sa = Math.sin(g.angleXU)
      const pts: Pt2[] = []
      for (let i = 0; i <= n; i++) {
        const u = g.startParam + (g.endParam - g.startParam) * (i / n)
        const px = g.majorRadius * Math.cosh(u)
        const py = g.minorRadius * Math.sinh(u)
        pts.push({ x: g.cx + px * ca - py * sa, y: g.cy + px * sa + py * ca })
      }
      return pts
    }
    case 'parabola': {
      const n = 64
      const ca = Math.cos(g.angleXU)
      const sa = Math.sin(g.angleXU)
      const pts: Pt2[] = []
      for (let i = 0; i <= n; i++) {
        const u = g.startParam + (g.endParam - g.startParam) * (i / n)
        const along = (u * u) / (4 * g.focal)
        pts.push({ x: g.vx + along * ca - u * sa, y: g.vy + along * sa + u * ca })
      }
      return pts
    }
    default:
      return undefined
  }
}

function sourceMatches(seg: ContourSeg, probes: readonly Pt2[], src: Source): boolean {
  const g = src.geom
  switch (g.kind) {
    case 'line':
      for (const p of probes) {
        if (pointSegDist(p, { x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }) > TOL) return false
      }
      return true
    case 'circle':
      return probes.every((p) => Math.abs(Math.hypot(p.x - g.cx, p.y - g.cy) - g.radius) <= TOL)
    case 'arc': {
      const ccw = g.endAngle >= g.startAngle
      const start = ccw ? g.startAngle : g.endAngle
      const end = ccw ? g.endAngle : g.startAngle
      return probes.every((p) => {
        const d = Math.hypot(p.x - g.cx, p.y - g.cy)
        if (Math.abs(d - g.radius) > TOL) return false
        const ang = Math.atan2(p.y - g.cy, p.x - g.cx)
        return angleInSweep(ang, start, end + (end < start ? TWO_PI : 0))
      })
    }
    case 'bspline':
    case 'ellipse':
    case 'hyperbola':
    case 'parabola': {
      // Arrangement flattens these into line chords; exact curve segments compare
      // by their own sampled polyline. Use the original's sample polyline cache.
      if (seg.kind === g.kind) {
        const segPoly = sampleSeg(seg, 17)
        const origPoly = src.poly ??= geomPolyline(g)
        if (origPoly) {
          return segPoly.every((p) => pointPolylineDist(p, origPoly) <= 1e-3)
        }
      }
      const origPoly = src.poly ??= geomPolyline(g)
      return origPoly !== undefined && probes.every((p) => pointPolylineDist(p, origPoly) <= TOL)
    }
    default:
      return false
  }
}

/** Find the source geometry whose curve contains this contour segment. */
function matchSource(seg: ContourSeg, probes: readonly Pt2[], sources: readonly Source[]): Source | undefined {
  for (const src of sources) if (sourceMatches(seg, probes, src)) return src
  return undefined
}

function projectToPlane(plane: Plane, p: { x: number; y: number; z: number }): Pt2 {
  const dx = p.x - plane.origin.x
  const dy = p.y - plane.origin.y
  const dz = p.z - plane.origin.z
  return {
    x: dx * plane.xDir.x + dy * plane.xDir.y + dz * plane.xDir.z,
    y: dx * plane.yDir.x + dy * plane.yDir.y + dz * plane.yDir.z,
  }
}

function sampleBrepEdge(kernel: BrepEngineApi, edge: BrepHandle, plane: Plane, count = 9): Pt2[] {
  const range = kernel.curveParameters(edge)
  const pts: Pt2[] = []
  for (let i = 0; i < count; i++) {
    const t = range.first + (range.last - range.first) * (i / (count - 1))
    pts.push(projectToPlane(plane, kernel.curvePointAtParam(edge, t)))
  }
  return pts
}

function polylineDistance(a: readonly Pt2[], b: readonly Pt2[]): number {
  let max = 0
  for (const p of a) max = Math.max(max, pointPolylineDist(p, b))
  for (const p of b) max = Math.max(max, pointPolylineDist(p, a))
  return max
}

interface Piece {
  seg: ContourSeg
  base: string
  mapped: string
  poly: Pt2[]
  mid: Pt2
}

/**
 * Compute and attach the element reverse map to a sketch face Shape.
 * Purely derived from the built BREP + the contour/source data; deterministic
 * across rebuilds (no counter/random state).
 *
 * @param kernel - active BREP engine (sub-shape enumeration + curve sampling).
 * @param shape - sketch face product to tag in its runtime slot.
 * @param contours - extraction/arrangement contours that produced the shape.
 * @param freeGeoms - FCStd geometry records matching `contours` sources.
 * @param canonicalGeoms - canonical sketch geometry (tag names for mapped edges).
 * @param plane - target plane frame used to project BREP edges back to 2D.
 */
export function attachSketchElementNames(
  kernel: BrepEngineApi,
  shape: Shape,
  contours: readonly Contour[],
  freeGeoms: readonly FcstdSketchGeom[],
  canonicalGeoms: readonly { tag?: string; construction?: boolean }[],
  plane: Plane,
): void {
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) return
  const sources: Source[] = []
  for (let i = 0; i < freeGeoms.length; i++) {
    const g = freeGeoms[i]!
    if (g.construction) continue
    sources.push({ base: sourceBaseName(canonicalGeoms, i), geom: g })
  }
  if (sources.length === 0) return

  // 1. Match every contour segment to a source and render its mapped name.
  //    Fragments of the same source are ordered geometrically (midpoint key)
  //    so the numbering is independent of kernel edge ordering.
  const rawPieces: Array<{ seg: ContourSeg; base: string; poly: Pt2[]; mid: Pt2; sortKey: string }> = []
  for (const contour of contours) {
    for (const seg of contour.segments) {
      const poly = sampleSeg(seg, 9)
      const probes = [poly[0]!, poly[4]!, poly[poly.length - 1]!]
      const src = matchSource(seg, probes, sources)
      const base = src ? src.base : 'sketch'
      const mid = poly[Math.floor(poly.length / 2)]!
      const sortKey = `${roundKey(mid.x)},${roundKey(mid.y)},${roundKey(poly[0]!.x)},${roundKey(poly[0]!.y)}`
      rawPieces.push({ seg, base, poly, mid, sortKey })
    }
  }
  const byBase = new Map<string, typeof rawPieces>()
  for (const p of rawPieces) {
    const list = byBase.get(p.base) ?? []
    list.push(p)
    byBase.set(p.base, list)
  }
  const pieces: Piece[] = []
  for (const [base, list] of byBase) {
    list.sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    for (let i = 0; i < list.length; i++) {
      const mapped = i === 0 ? `${base};SKT` : `${base};SKT.${i + 1}`
      pieces.push({ seg: list[i]!.seg, base, mapped, poly: list[i]!.poly, mid: list[i]!.mid })
    }
  }

  // 2. Match BREP edges to contour pieces by projected geometry.
  const brepEdges = kernel.getSubShapes(handle, 'edge')
  const edgePolys = brepEdges.map((e) => sampleBrepEdge(kernel, e, plane))
  const edgePiece: Array<Piece | undefined> = edgePolys.map((poly) => {
    let best: Piece | undefined
    let bestScore = Infinity
    for (const piece of pieces) {
      const score = polylineDistance(poly, piece.poly)
      if (score < bestScore) {
        bestScore = score
        best = piece
      }
    }
    return best !== undefined && bestScore <= 1e-3 ? best : undefined
  })
  const reverse: Record<string, string> = {}
  for (let i = 0; i < brepEdges.length; i++) {
    reverse[`Edge${i + 1}`] = edgePiece[i]?.mapped ?? `sketch;SKT.${i + 1}`
  }

  // 3. Faces reference the mapped bases of their boundary edges.
  const faces = kernel.getSubShapes(handle, 'face')
  for (let fi = 0; fi < faces.length; fi++) {
    const face = faces[fi]!
    const faceEdges = kernel.getSubShapes(face, 'edge')
    const bases = new Set<string>()
    for (const fe of faceEdges) {
      const fpoly = sampleBrepEdge(kernel, fe, plane)
      let best: Piece | undefined
      let bestScore = Infinity
      for (const piece of pieces) {
        const score = polylineDistance(fpoly, piece.poly)
        if (score < bestScore) {
          bestScore = score
          best = piece
        }
      }
      if (best !== undefined && bestScore <= 1e-3) bases.add(best.base)
    }
    const baseList = bases.size > 0 ? [...bases].sort() : ['sketch']
    reverse[`Face${fi + 1}`] = `${baseList.map((b) => `${b};SKT`).join('+')};FAC:${fi + 1}`
  }

  ensureSlot(shape).elementNames = reverse
}