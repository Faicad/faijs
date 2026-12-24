/**
 * G1-7 planar arrangement — split overlapping / subdivided sketch geometry into
 * minimal bounded faces (pure 2D data, zero kernel dependency).
 *
 * FreeCAD Sketcher's `Shape` / `makeInternals` computes the planar arrangement of
 * all sketch edges: overlapping closed shapes and internal dividing lines are
 * split at their intersections so each bounded region becomes its own face.
 * `extractContours` (contour.ts) chains endpoints only — it cannot split at
 * crossings, so overlapping circles/rectangles produced wrong face counts and
 * areas (two overlapping circles yielded area 0).
 *
 * Algorithm:
 * 1. Collect primitives (exact `line` / `arc`; other curve kinds are flattened
 *    at the same resolution as the contour contract: 64 chords for conics,
 *    6 samples per span for B-splines).
 * 2. Analytic pairwise intersections (line×line, line×arc, arc×arc), including
 *    self-intersections of a single curve; collect split parameters per primitive.
 * 3. Split into atomic edges, merge vertices within JOIN_TOL, build a half-edge
 *    planar graph, and enumerate minimal bounded faces by the DCEL left-face
 *    rotation rule. Nested non-crossing loops stay on the existing
 *    `extractContours` + `organiseBlueprints` path (which already handles holes).
 *
 * @module
 */
import type { Contour, ContourSeg } from './contour.js'
import { extractContours } from './contour.js'
import type { FcstdSketchGeom } from './fcstd-types.js'
import { sampleBSpline, type BSplineCurveData } from './bspline.js'

interface Pt { x: number; y: number }

/** Analytic 2D primitive; `arc` always runs counter-clockwise from t0 to t1 (t1 >= t0). */
type Prim =
  | { kind: 'line'; a: Pt; b: Pt }
  | { kind: 'arc'; cx: number; cy: number; r: number; t0: number; t1: number }

const JOIN_TOL = 1e-7
const PARAM_TOL = 1e-9
const AREA_TOL = 1e-8
const TWO_PI = Math.PI * 2

function ptFromArc(p: Extract<Prim, { kind: 'arc' }>, angle: number): Pt {
  return { x: p.cx + p.r * Math.cos(angle), y: p.cy + p.r * Math.sin(angle) }
}

function pointAt(p: Prim, t: number): Pt {
  if (p.kind === 'line') {
    return { x: p.a.x + t * (p.b.x - p.a.x), y: p.a.y + t * (p.b.y - p.a.y) }
  }
  return ptFromArc(p, p.t0 + t * (p.t1 - p.t0))
}

function subPrim(p: Prim, ta: number, tb: number): Prim {
  if (p.kind === 'line') return { kind: 'line', a: pointAt(p, ta), b: pointAt(p, tb) }
  return { kind: 'arc', cx: p.cx, cy: p.cy, r: p.r, t0: p.t0 + ta * (p.t1 - p.t0), t1: p.t0 + tb * (p.t1 - p.t0) }
}

function normalizeAngle(a: number): number {
  let r = a % TWO_PI
  if (r < 0) r += TWO_PI
  return r
}

/** True when `angle` lies inside the ccw arc [t0, t1] (within angular tolerance). */
function angleInArc(angle: number, t0: number, t1: number): boolean {
  const sweep = t1 - t0
  if (sweep >= TWO_PI - 1e-12) return true
  const rel = normalizeAngle(angle - t0)
  return rel <= sweep + 1e-9 || rel >= TWO_PI - 1e-9
}

function addLinePoints(prims: Prim[], pts: Pt[]): void {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!
    const b = pts[i]!
    if (Math.hypot(b.x - a.x, b.y - a.y) > JOIN_TOL) prims.push({ kind: 'line', a, b })
  }
}

function polyPoints(cx: number, cy: number, rx: number, ry: number, angleXU: number, t0: number, t1: number, chords: number): Pt[] {
  const ca = Math.cos(angleXU)
  const sa = Math.sin(angleXU)
  const pts: Pt[] = []
  for (let i = 0; i <= chords; i++) {
    const t = t0 + (t1 - t0) * (i / chords)
    const px = rx * Math.cos(t)
    const py = ry * Math.sin(t)
    pts.push({ x: cx + px * ca - py * sa, y: cy + px * sa + py * ca })
  }
  return pts
}

/** Convert non-construction sketch geometry to analytic / flattened primitives. */
function collectPrims(geoms: FcstdSketchGeom[]): Prim[] {
  const prims: Prim[] = []
  for (const g of geoms) {
    if (g.construction) continue
    switch (g.kind) {
      case 'line':
        addLinePoints(prims, [{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }])
        break
      case 'arc': {
        const r = g.radius ?? (g as { r?: number }).r
        const a0 = g.startAngle ?? (g as { a0?: number }).a0
        const a1 = g.endAngle ?? (g as { a1?: number }).a1
        if (r === undefined || r <= 0 || a0 === undefined || a1 === undefined) break
        const ccw = (g as { ccw?: boolean }).ccw ?? true
        const t0 = ccw ? a0 : a1
        const t1 = ccw ? a1 : a0
        prims.push({ kind: 'arc', cx: g.cx, cy: g.cy, r, t0, t1: t0 + (t1 - t0 < 0 ? t1 - t0 + TWO_PI : t1 - t0) })
        break
      }
      case 'circle': {
        const r = g.radius ?? (g as { r?: number }).r
        if (r !== undefined && r > 0) prims.push({ kind: 'arc', cx: g.cx, cy: g.cy, r, t0: 0, t1: TWO_PI })
        break
      }
      case 'ellipse': {
        if (g.majorRadius <= 0 || g.minorRadius <= 0) break
        if (g.startAngle !== undefined && g.endAngle !== undefined) {
          addLinePoints(prims, polyPoints(g.cx, g.cy, g.majorRadius, g.minorRadius, g.angleXU, g.startAngle, g.endAngle, 64))
        } else {
          addLinePoints(prims, polyPoints(g.cx, g.cy, g.majorRadius, g.minorRadius, g.angleXU, 0, TWO_PI, 64))
        }
        break
      }
      case 'bspline': {
        const d: BSplineCurveData = {
          poles: g.poles, knots: g.knots, degree: g.degree,
          periodic: g.periodic ?? false,
          ...(g.weights !== undefined ? { weights: g.weights } : {}),
        }
        addLinePoints(prims, sampleBSpline(d, 6).map((p) => ({ x: p.x, y: p.y })))
        break
      }
      case 'hyperbola': {
        const ca = Math.cos(g.angleXU)
        const sa = Math.sin(g.angleXU)
        const pts: Pt[] = []
        for (let i = 0; i <= 64; i++) {
          const u = g.startParam + (g.endParam - g.startParam) * (i / 64)
          const px = g.majorRadius * Math.cosh(u)
          const py = g.minorRadius * Math.sinh(u)
          pts.push({ x: g.cx + px * ca - py * sa, y: g.cy + px * sa + py * ca })
        }
        addLinePoints(prims, pts)
        break
      }
      case 'parabola': {
        const ca = Math.cos(g.angleXU)
        const sa = Math.sin(g.angleXU)
        const pts: Pt[] = []
        for (let i = 0; i <= 64; i++) {
          const u = g.startParam + (g.endParam - g.startParam) * (i / 64)
          const along = (u * u) / (4 * g.focal)
          const perp = u
          pts.push({ x: g.vx + along * ca - perp * sa, y: g.vy + along * sa + perp * ca })
        }
        addLinePoints(prims, pts)
        break
      }
      default:
        break
    }
  }
  return prims
}

interface Hit { tp: number; tq: number }

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx
}

function lineLine(l1: Extract<Prim, { kind: 'line' }>, l2: Extract<Prim, { kind: 'line' }>): Hit[] {
  const rx = l1.b.x - l1.a.x
  const ry = l1.b.y - l1.a.y
  const sx = l2.b.x - l2.a.x
  const sy = l2.b.y - l2.a.y
  const den = cross(rx, ry, sx, sy)
  if (Math.abs(den) < 1e-12) return []
  const qpx = l2.a.x - l1.a.x
  const qpy = l2.a.y - l1.a.y
  const t = cross(qpx, qpy, sx, sy) / den
  const u = cross(qpx, qpy, rx, ry) / den
  if (t < -PARAM_TOL || t > 1 + PARAM_TOL || u < -PARAM_TOL || u > 1 + PARAM_TOL) return []
  return [{ tp: Math.min(1, Math.max(0, t)), tq: Math.min(1, Math.max(0, u)) }]
}

function lineCircle(l: Extract<Prim, { kind: 'line' }>, c: Extract<Prim, { kind: 'arc' }>): Hit[] {
  const rx = l.b.x - l.a.x
  const ry = l.b.y - l.a.y
  const dx = l.a.x - c.cx
  const dy = l.a.y - c.cy
  const A = rx * rx + ry * ry
  if (A < 1e-18) return []
  const B = 2 * (rx * dx + ry * dy)
  const C = dx * dx + dy * dy - c.r * c.r
  const disc = B * B - 4 * A * C
  // Tangency is not a crossing: splitting at a touch point would break the
  // existing nested-hole organisation (e.g. a hole circle tangent to its outer).
  if (disc < 1e-8) return []
  const sqrtD = Math.sqrt(disc)
  const hits: Hit[] = []
  for (const t of [(-B - sqrtD) / (2 * A), (-B + sqrtD) / (2 * A)]) {
    if (t < -PARAM_TOL || t > 1 + PARAM_TOL) continue
    const tc = Math.min(1, Math.max(0, t))
    const x = l.a.x + tc * rx
    const y = l.a.y + tc * ry
    const ang = Math.atan2(y - c.cy, x - c.cx)
    if (!angleInArc(ang, c.t0, c.t1)) continue
    const tq = (normalizeAngle(ang - c.t0)) / (c.t1 - c.t0)
    hits.push({ tp: tc, tq: Math.min(1, Math.max(0, tq)) })
  }
  return hits
}

function circleCircle(c1: Extract<Prim, { kind: 'arc' }>, c2: Extract<Prim, { kind: 'arc' }>): Hit[] {
  const dx = c2.cx - c1.cx
  const dy = c2.cy - c1.cy
  const d = Math.hypot(dx, dy)
  if (d < 1e-12 || d > c1.r + c2.r + 1e-9 || d < Math.abs(c1.r - c2.r) - 1e-9) return []
  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d)
  const h2 = c1.r * c1.r - a * a
  // Same tangency rule as line×arc: two touching circles do not split faces.
  if (h2 < 1e-8) return []
  const h = Math.sqrt(h2)
  const bx = c1.cx + (a * dx) / d
  const by = c1.cy + (a * dy) / d
  const hits: Hit[] = []
  for (const sign of [1, -1]) {
    const px = bx + (sign * h * -dy) / d
    const py = by + (sign * h * dx) / d
    const ang1 = Math.atan2(py - c1.cy, px - c1.cx)
    const ang2 = Math.atan2(py - c2.cy, px - c2.cx)
    if (!angleInArc(ang1, c1.t0, c1.t1) || !angleInArc(ang2, c2.t0, c2.t1)) continue
    hits.push({
      tp: Math.min(1, Math.max(0, normalizeAngle(ang1 - c1.t0) / (c1.t1 - c1.t0))),
      tq: Math.min(1, Math.max(0, normalizeAngle(ang2 - c2.t0) / (c2.t1 - c2.t0))),
    })
  }
  return hits
}

function intersectPrims(p: Prim, q: Prim): Hit[] {
  if (p.kind === 'line' && q.kind === 'line') return lineLine(p, q)
  if (p.kind === 'line' && q.kind === 'arc') return lineCircle(p, q)
  if (p.kind === 'arc' && q.kind === 'line') return lineCircle(q, p).map((h) => ({ tp: h.tq, tq: h.tp }))
  return circleCircle(p as Extract<Prim, { kind: 'arc' }>, q as Extract<Prim, { kind: 'arc' }>)
}

interface AtomicEdge {
  /** The (possibly trimmed) analytic primitive for this atomic edge, from `a` to `b`. */
  prim: Prim
  a: Pt
  b: Pt
}

interface HalfEdge {
  u: number
  v: number
  atomic: AtomicEdge
  forward: boolean
  /** Outgoing tangent angle at `u` (orders half-edges around a vertex). */
  outAngle: number
  /** Incoming tangent angle at `v` (equals `twin.outAngle + π`). */
  inAngle: number
  twin: number
}

function toContourSeg(e: AtomicEdge, forward: boolean): ContourSeg {
  if (e.prim.kind === 'line') {
    return forward
      ? { kind: 'line', x1: e.a.x, y1: e.a.y, x2: e.b.x, y2: e.b.y }
      : { kind: 'line', x1: e.b.x, y1: e.b.y, x2: e.a.x, y2: e.a.y }
  }
  const p = e.prim
  if (forward) {
    return {
      kind: 'arc', cx: p.cx, cy: p.cy, radius: p.r,
      startAngle: p.t0, endAngle: p.t1, ccw: true,
      x1: e.a.x, y1: e.a.y, x2: e.b.x, y2: e.b.y,
    }
  }
  return {
    kind: 'arc', cx: p.cx, cy: p.cy, radius: p.r,
    startAngle: p.t1, endAngle: p.t0, ccw: false,
    x1: e.b.x, y1: e.b.y, x2: e.a.x, y2: e.a.y,
  }
}

/**
 * Exact signed area of a segment loop via Green's theorem (`½∮(x dy − y dx)`).
 * Chord-based shoelace degenerates to 0 for a lune bounded by two arcs sharing
 * the same endpoints, so analytic arc contributions are required.
 */
function contourSignedArea(segs: ContourSeg[]): number {
  let area = 0
  for (const s of segs) {
    if (s.kind === 'line') {
      area += 0.5 * (s.x1 * s.y2 - s.x2 * s.y1)
    } else if (s.kind === 'arc') {
      const a0 = s.ccw ? s.startAngle : s.endAngle
      const a1 = s.ccw ? s.endAngle : s.startAngle
      const delta = a1 - a0
      const sign = s.ccw ? 1 : -1
      const r = s.radius
      area += sign * 0.5 * (
        r * r * delta +
        r * s.cx * (Math.sin(a1) - Math.sin(a0)) -
        r * s.cy * (Math.cos(a1) - Math.cos(a0))
      )
    } else {
      // Fallback for sampled curve loops (polygonized conics / B-splines).
      area += 0.5 * (s.x1 * s.y2 - s.x2 * s.y1)
    }
  }
  return area
}

/**
 * Compute the minimal bounded faces of a planar sketch.
 * @param geoms - solved sketch geometry to arrange (non-construction segments only).
 * @returns `undefined` when the existing endpoint-chaining path already yields
 *   the same face topology (no crossings / extra dividing edges); otherwise the
 *   minimal bounded face loops in traversal order.
 */
export function extractArrangementContours(geoms: FcstdSketchGeom[]): Contour[] | undefined {
  const prims = collectPrims(geoms)
  if (prims.length === 0) return undefined
  const cuts: number[][] = prims.map(() => [0, 1])
  let hasInteriorCut = false
  for (let i = 0; i < prims.length; i++) {
    for (let j = i; j < prims.length; j++) {
      // A single line or circular arc is simple (no self-crossing); only distinct primitives cross.
      if (i === j) continue
      const p = prims[i]!
      const q = prims[j]!
      for (const h of intersectPrims(p, q)) {
        if (h.tp > PARAM_TOL && h.tp < 1 - PARAM_TOL) hasInteriorCut = true
        if (h.tq > PARAM_TOL && h.tq < 1 - PARAM_TOL) hasInteriorCut = true
        cuts[i]!.push(h.tp)
        if (i !== j) cuts[j]!.push(h.tq)
      }
    }
  }

  const atomic: AtomicEdge[] = []
  const standaloneLoops: ContourSeg[][] = []
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i]!
    const ts = [...new Set(cuts[i]!.map((t) => Number(t.toFixed(10))))]
      .filter((t) => t >= -PARAM_TOL && t <= 1 + PARAM_TOL)
      .sort((a, b) => a - b)
    // Untouched self-closed circle: keep as its own face loop (no half-edge self-loop).
    if (p.kind === 'arc' && ts.length <= 2 && p.t1 - p.t0 >= TWO_PI - 1e-12 &&
        Math.hypot(pointAt(p, 0).x - pointAt(p, 1).x, pointAt(p, 0).y - pointAt(p, 1).y) < JOIN_TOL) {
      standaloneLoops.push([toContourSeg({ prim: p, a: pointAt(p, 0), b: pointAt(p, 1) }, true)])
      continue
    }
    for (let k = 1; k < ts.length; k++) {
      const ta = ts[k - 1]!
      const tb = ts[k]!
      if (tb - ta < PARAM_TOL) continue
      const a = pointAt(p, ta)
      const b = pointAt(p, tb)
      if (Math.hypot(b.x - a.x, b.y - a.y) < JOIN_TOL) continue
      atomic.push({ prim: subPrim(p, ta, tb), a, b })
    }
  }

  const nodes: Pt[] = []
  const nodeOf = (p: Pt): number => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!
      if (Math.hypot(n.x - p.x, n.y - p.y) <= JOIN_TOL) return i
    }
    nodes.push(p)
    return nodes.length - 1
  }

  const he: HalfEdge[] = []
  const seenEdges = new Set<string>()
  for (const e of atomic) {
    const u = nodeOf(e.a)
    const v = nodeOf(e.b)
    if (u === v) continue
    // Two distinct arcs can share the same pair of intersection nodes (e.g. the
    // two arcs of each circle in a Venn diagram), so the vertex pair alone is
    // NOT a valid edge identity.
    const p = e.prim
    const sig = p.kind === 'line' ? 'L'
      : `A:${p.cx.toFixed(6)},${p.cy.toFixed(6)},${p.r.toFixed(6)},${p.t0.toFixed(6)},${p.t1.toFixed(6)}`
    const key = `${u}:${v}:${sig}`
    if (seenEdges.has(key)) continue
    seenEdges.add(key)
    const fwd = he.length
    const rev = fwd + 1
    // Tangent angles at both ends: for arcs the chord direction is degenerate
    // (two arcs between the same pair of intersections share one chord), so the
    // tangent — not the chord — orders half-edges around a vertex correctly.
    const tangentAngles = (forward: boolean): { outAngle: number; inAngle: number } => {
      if (e.prim.kind === 'line') {
        const a = forward ? e.a : e.b
        const b = forward ? e.b : e.a
        const ang = normalizeAngle(Math.atan2(b.y - a.y, b.x - a.x))
        return { outAngle: ang, inAngle: ang }
      }
      const p = e.prim
      return forward
        ? { outAngle: normalizeAngle(p.t0 + Math.PI / 2), inAngle: normalizeAngle(p.t1 + Math.PI / 2) }
        : { outAngle: normalizeAngle(p.t1 - Math.PI / 2), inAngle: normalizeAngle(p.t0 - Math.PI / 2) }
    }
    const fwdAng = tangentAngles(true)
    const revAng = tangentAngles(false)
    he.push({ u, v, atomic: e, forward: true, outAngle: fwdAng.outAngle, inAngle: fwdAng.inAngle, twin: rev })
    he.push({ u: v, v: u, atomic: e, forward: false, outAngle: revAng.outAngle, inAngle: revAng.inAngle, twin: fwd })
  }

  const out: number[][] = nodes.map(() => [])
  for (let i = 0; i < he.length; i++) out[he[i]!.u]!.push(i)
  for (const list of out) list.sort((a, b) => he[a]!.outAngle - he[b]!.outAngle)

  const nextOf = (h: number): number => {
    const cur = he[h]!
    const list = out[cur.v]!
    const revAngle = he[cur.twin]!.outAngle
    let best = -1
    let bestDelta = Infinity
    for (const cand of list) {
      // GOTCHA (G1-7 cusp, 2026-12-24): never reverse along the edge we just
      // arrived on. At a self-tangent vertex (a crescent tip, where the arc's
      // tangent is antiparallel to the adjacent segment) the twin and the correct
      // continuation can share the same outgoing angle, so the bare `|| TWO_PI`
      // tie-break picks whichever half-edge was registered first — the twin —
      // and the walk retraces itself into a zero-area figure-eight that the face
      // filter then drops, leaving `faces = []` and (worse) suppressing the
      // endpoint-chaining fallback. Reversing is never part of a minimal face,
      // so exclude the twin unless it is the only way out (degree-1 stub).
      if (cand === cur.twin) continue
      // Clockwise nearest from the reverse direction → left-side minimal face.
      const delta = normalizeAngle(revAngle - he[cand]!.outAngle) || TWO_PI
      if (delta < bestDelta) { bestDelta = delta; best = cand }
    }
    return best < 0 ? cur.twin : best
  }

  const visited = new Set<number>()
  const faces: ContourSeg[][] = [...standaloneLoops]
  for (let start = 0; start < he.length; start++) {
    if (visited.has(start)) continue
    const loop: number[] = []
    let cur = start
    let valid = true
    while (!visited.has(cur)) {
      visited.add(cur)
      loop.push(cur)
      cur = nextOf(cur)
      if (cur < 0) { valid = false; break }
      if (cur === start) break
    }
    if (!valid || cur !== start || loop.length < 2) continue
    const segments = loop.map((h) => toContourSeg(he[h]!.atomic, he[h]!.forward))
    if (contourSignedArea(segments) <= AREA_TOL) continue
    faces.push(segments)
  }

  // When no crossing exists and the face count matches the endpoint-chained
  // contours, keep the existing path (exact holes / naming / curve fidelity).
  const baselineCount = extractContours(geoms).length
  if (!hasInteriorCut && faces.length === baselineCount) return undefined
  return faces.map((segments) => ({ segments, closed: true }))
}
