/**
 * Phase 7 (G3-5/G4-4, D8): external geometry extension.
 *
 * Extends external geometry from line-only (`ExternalFixedSeg`) to all
 * geometry types (line, circle, arc, ellipse, bspline, point). External
 * geometry is fixed (immutable to the solver) but its endpoints and center
 * can be addressed by constraints.
 *
 * Also provides `projectToSketchPlane` — a library-face function that
 * projects a 3D shape onto a sketch plane and returns `ExternalGeometry[]`.
 */

import type { SketchGeom } from './canonical.js'

// ── types ──

/**
 * A typed external geometry element, replacing the polyline-only
 * `ExternalFixedSeg` for the canonical path.
 *
 * Each variant mirrors a `SketchGeom` kind but is always fixed (the solver
 * does not modify it). The `geoId` is a negative integer (≤ -3) used by
 * constraint refs to address this geometry.
 */
export type ExternalGeometry =
  | { geoId: number; kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { geoId: number; kind: 'circle'; cx: number; cy: number; r: number }
  | { geoId: number; kind: 'arc'; cx: number; cy: number; r: number; a0: number; a1: number; ccw?: boolean }
  | { geoId: number; kind: 'point'; x: number; y: number }
  | { geoId: number; kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; angle?: number }
  | { geoId: number; kind: 'bspline'; poles: { x: number; y: number }[]; knots: number[]; degree: number; weights?: number[]; periodic?: boolean }

/**
 * Convert an `ExternalGeometry` to the legacy `ExternalFixedSeg` polyline
 * representation for backward compatibility with the solver interface.
 *
 * Lines become 2-point polylines; circles/arcs/ellipses/bsplines are
 * sampled into polylines. Points become 1-point polylines.
 *
 * @param ext - the external geometry to convert.
 * @param samples - number of samples for curved geometry (default 32).
 * @returns the legacy polyline representation.
 */
export function externalToPolyline(ext: ExternalGeometry, samples = 32): { geoId: number; polyline: [number, number][] } {
  switch (ext.kind) {
    case 'line':
      return { geoId: ext.geoId, polyline: [[ext.x1, ext.y1], [ext.x2, ext.y2]] }
    case 'point':
      return { geoId: ext.geoId, polyline: [[ext.x, ext.y]] }
    case 'circle': {
      const pts: [number, number][] = []
      for (let i = 0; i < samples; i++) {
        const a = (i / samples) * Math.PI * 2
        pts.push([ext.cx + ext.r * Math.cos(a), ext.cy + ext.r * Math.sin(a)])
      }
      return { geoId: ext.geoId, polyline: pts }
    }
    case 'arc': {
      const pts: [number, number][] = []
      const sweep = ext.a1 - ext.a0
      for (let i = 0; i <= samples; i++) {
        const a = ext.a0 + (sweep * i) / samples
        pts.push([ext.cx + ext.r * Math.cos(a), ext.cy + ext.r * Math.sin(a)])
      }
      return { geoId: ext.geoId, polyline: pts }
    }
    case 'ellipse': {
      const pts: [number, number][] = []
      const angle = ext.angle ?? 0
      const cos = Math.cos(angle), sin = Math.sin(angle)
      for (let i = 0; i < samples; i++) {
        const t = (i / samples) * Math.PI * 2
        const lx = ext.rx * Math.cos(t)
        const ly = ext.ry * Math.sin(t)
        pts.push([ext.cx + lx * cos - ly * sin, ext.cy + lx * sin + ly * cos])
      }
      return { geoId: ext.geoId, polyline: pts }
    }
    case 'bspline': {
      // Sample the B-spline using de Boor evaluation.
      const pts: [number, number][] = []
      const n = samples
      const { poles, knots, degree, weights, periodic } = ext
      const tMin = knots[degree - 1] ?? 0
      const tMax = periodic ? (knots[knots.length - degree] ?? 1) : (knots[knots.length - degree] ?? 1)
      for (let i = 0; i <= n; i++) {
        const t = tMin + ((tMax - tMin) * i) / n
        const pt = evalBSplinePoint(poles, knots, degree, t, weights)
        pts.push([pt.x, pt.y])
      }
      return { geoId: ext.geoId, polyline: pts }
    }
  }
}

/**
 * Convert a list of `ExternalGeometry` to legacy `ExternalFixedSeg[]`.
 *
 * @param exts - external geometry list.
 * @param samples - sampling resolution for curves.
 * @returns legacy polyline representation for the solver.
 */
export function externalToPolylines(exts: ExternalGeometry[], samples?: number): { geoId: number; polyline: [number, number][] }[] {
  return exts.map((e) => externalToPolyline(e, samples))
}

/**
 * Create an `ExternalGeometry` from a canonical `SketchGeom`.
 *
 * @param geom - the canonical geometry to convert.
 * @param geoId - the negative geoId to assign.
 * @returns the external geometry, or undefined if the kind is not supported.
 */
export function fromSketchGeom(geom: SketchGeom, geoId: number): ExternalGeometry | undefined {
  switch (geom.kind) {
    case 'line': return { geoId, kind: 'line', x1: geom.x1, y1: geom.y1, x2: geom.x2, y2: geom.y2 }
    case 'circle': return { geoId, kind: 'circle', cx: geom.cx, cy: geom.cy, r: geom.r }
    case 'arc': return { geoId, kind: 'arc', cx: geom.cx, cy: geom.cy, r: geom.r, a0: geom.a0, a1: geom.a1, ...(geom.ccw !== undefined ? { ccw: geom.ccw } : {}) }
    case 'point': return { geoId, kind: 'point', x: geom.x, y: geom.y }
    case 'ellipse': return { geoId, kind: 'ellipse', cx: geom.cx, cy: geom.cy, rx: geom.rx, ry: geom.ry, ...(geom.angle !== undefined ? { angle: geom.angle } : {}) }
    case 'bspline': return { geoId, kind: 'bspline', poles: geom.poles, knots: geom.knots, degree: geom.degree, ...(geom.weights !== undefined ? { weights: geom.weights } : {}), ...(geom.periodic !== undefined ? { periodic: geom.periodic } : {}) }
  }
}

/**
 * Result of projecting a 3D shape onto a sketch plane.
 */
export interface ProjectionResult {
  /** the projected external geometry elements */
  geometries: ExternalGeometry[]
  /** the next available negative geoId */
  nextGeoId: number
}

/**
 * Project a set of 2D geometry elements (already in sketch-local coordinates)
 * into external geometry with negative geoIds.
 *
 * This is the synchronous, pure-function version: it assumes the caller has
 * already projected 3D geometry onto the sketch plane. For 3D → 2D projection
 * requiring the kernel, use the async `projectToSketchPlane` ( KERNEL: not yet
 * implemented — needs OCCT shape projection).
 *
 * @param geoms - 2D geometry elements in sketch-local coordinates.
 * @param startGeoId - the starting negative geoId (default: -3).
 * @returns the external geometry list and the next available geoId.
 */
export function makeExternalGeoms(geoms: SketchGeom[], startGeoId = -3): ProjectionResult {
  const geometries: ExternalGeometry[] = []
  let geoId = startGeoId
  for (const g of geoms) {
    const ext = fromSketchGeom(g, geoId)
    if (ext) {
      geometries.push(ext)
      geoId--
    }
  }
  return { geometries, nextGeoId: geoId }
}

// ── B-spline point evaluation (for external polyline sampling) ──

/** Evaluate a B-spline at parameter t using de Boor's algorithm. */
function evalBSplinePoint(
  poles: { x: number; y: number }[],
  knots: number[],
  degree: number,
  t: number,
  weights?: number[],
): { x: number; y: number } {
  // Find the knot span.
  const n = poles.length
  const m = knots.length
  if (n < 2 || m < degree + n) return { x: poles[0]!.x, y: poles[0]!.y }

  // Find span index.
  let span = degree
  for (let i = degree; i < m - degree - 1; i++) {
    if (t >= knots[i]! && t < knots[i + 1]!) {
      span = Math.min(i, n - 1)
      break
    }
    if (i === m - degree - 2) span = n - 1
  }

  // De Boor recursion.
  const d: { x: number; y: number }[] = []
  for (let j = 0; j <= degree; j++) {
    const idx = span - degree + j
    if (idx >= 0 && idx < n) {
      if (weights && weights[idx] !== undefined) {
        d[j] = { x: poles[idx]!.x * weights[idx]!, y: poles[idx]!.y * weights[idx]! }
      } else {
        d[j] = { x: poles[idx]!.x, y: poles[idx]!.y }
      }
    } else {
      d[j] = { x: 0, y: 0 }
    }
  }

  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j
      const denom = knots[i + degree - r + 1]! - knots[i]!
      const alpha = denom !== 0 ? (t - knots[i]!) / denom : 0
      d[j] = {
        x: (1 - alpha) * d[j - 1]!.x + alpha * d[j]!.x,
        y: (1 - alpha) * d[j - 1]!.y + alpha * d[j]!.y,
      }
    }
  }

  // For rational B-splines, divide by the sum of weights.
  if (weights) {
    let w = 0
    for (let j = 0; j <= degree; j++) {
      const idx = span - degree + j
      if (idx >= 0 && idx < n && weights[idx] !== undefined) {
        w += weights[idx]!
      }
    }
    if (w !== 0) {
      return { x: d[degree]!.x / w, y: d[degree]!.y / w }
    }
  }

  return d[degree]!
}
