/**
 * Pure 2D contour extraction, sampling and nested grouping.
 *
 * This module is kernel-free (no BREP, no wasm): it converts ordered 2D curves
 * into closed `ContourLoop`s, groups them with `classifyNested` (outer loops,
 * holes, islands inside holes) and converts loops to `Blueprint`s. Both DXF and
 * SVG paths share this layer.
 *
 * @module
 */
import type { Curve2dObj, BSpline2d } from './curve2d'
import {
  addCurveToBBox,
  curveBounds,
  evaluateCurve2d,
  makeLine2d,
} from './curve2d'
import { Blueprint } from './blueprint'
import { classifyNested, computeSignedArea, type NestPoint } from './nesting'
import type { CurveBBox2d } from './curve2d'

/** Exact 2D closure metadata for one closed loop. */
export interface ContourLoop {
  /** Ordered, closed exact 2D curves. */
  curves: Curve2dObj[]
  /** Uniformly sampled points used for bbox / signed area / containment tests. */
  points: NestPoint[]
  /** Bounding box combining sampled points and curve bounds. */
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
  /** Shoelace signed area of `points` (CCW positive in Y-up coordinates). */
  signedArea: number
  /** Optional source layer. */
  layer?: string
  /** Optional provenance metadata. */
  source?: { kind: 'dxf' | 'svg'; entityType?: string; index?: number; blockName?: string }
}

/** Outer loop plus its direct holes. */
export interface ContourGroup {
  outer: ContourLoop
  holes: ContourLoop[]
  depth?: number
}

/** Non-fatal diagnostic emitted while extracting contours. */
export interface ContourWarning {
  code: string
  message: string
  source?: ContourLoop['source']
}

/** Options accepted by {@link chainCurvesToLoops} / {@link makeContourLoop}. */
export interface ChainOptions {
  /** Endpoint matching tolerance (default 1e-6). */
  tolerance?: number
  /** Samples per curve for nesting points (default depends on curve kind). */
  samplesPerCurve?: number
  /** Maximum number of chains to process (safety bound). */
  maxChains?: number
}

/** Result of {@link chainCurvesToLoops}. */
export interface ChainResult {
  loops: ContourLoop[]
  openChains: Curve2dObj[][]
  warnings: ContourWarning[]
}

/** 2D point tuple ordering used internally. */
type Pt2 = [number, number]

/** Default endpoint tolerance. */
export const DEFAULT_CONTOUR_TOLERANCE = 1e-6

/**
 * Evaluate the start point of a curve in its native domain.
 * @param c - curve to inspect.
 * @returns the start point `[x, y]`.
 */
export function curveStart(c: Curve2dObj): Pt2 {
  return evaluateCurve2d(c, curveBounds(c).first)
}

/**
 * Evaluate the end point of a curve in its native domain.
 * @param c - curve to inspect.
 * @returns the end point `[x, y]`.
 */
export function curveEnd(c: Curve2dObj): Pt2 {
  return evaluateCurve2d(c, curveBounds(c).last)
}

/**
 * Reverse the traversal direction of a curve while preserving its exact geometry.
 * @param c - curve to reverse.
 * @returns a curve whose start equals the original end and vice versa.
 */
export function reverseCurve2d(c: Curve2dObj): Curve2dObj {
  switch (c.kind2d) {
    case 'line': {
      const b = curveBounds(c)
      const [x1, y1] = evaluateCurve2d(c, b.first)
      const [x2, y2] = evaluateCurve2d(c, b.last)
      return makeLine2d(x2, y2, x1, y1)
    }
    case 'bezier':
      return { ...c, poles: [...c.poles].reverse() }
    case 'bspline': {
      const knots = c.knots
      const first = knots[0]!
      const last = knots[knots.length - 1]!
      const total = first + last
      const revKnots = [...knots].reverse().map((k) => total - k)
      const revMult = [...c.multiplicities].reverse()
      const revPoles = [...c.poles].reverse()
      const revWeights = c.weights ? [...c.weights].reverse() : undefined
      const out: BSpline2d = {
        kind2d: 'bspline',
        poles: revPoles,
        knots: revKnots,
        multiplicities: revMult,
        degree: c.degree,
        isPeriodic: c.isPeriodic,
        ...(revWeights ? { weights: revWeights } : {}),
      }
      return out
    }
    case 'trimmed':
      return {
        kind2d: 'trimmed',
        basis: reverseCurve2d(c.basis),
        tStart: -c.tEnd,
        tEnd: -c.tStart,
      }
    case 'circle':
    case 'ellipse':
    case 'hyperbola':
    case 'parabola':
      return { ...c, sense: !c.sense }
  }
}

function defaultSamples(c: Curve2dObj): number {
  switch (c.kind2d) {
    case 'line':
      return 2
    case 'bezier':
      return 16
    case 'circle':
    case 'ellipse':
    case 'trimmed':
    case 'bspline':
    case 'hyperbola':
    case 'parabola':
      return 32
  }
}

/**
 * Sample one curve into points (including both endpoints).
 * @param c - curve to sample.
 * @param count - total sample count (at least 2 for non-zero length curves).
 * @returns sampled points.
 */
export function sampleCurve2d(c: Curve2dObj, count?: number): Pt2[] {
  const b = curveBounds(c)
  const n = Math.max(2, Math.floor(count ?? defaultSamples(c)))
  const pts: Pt2[] = []
  for (let i = 0; i <= n; i++) {
    const t = b.first + ((b.last - b.first) * i) / n
    pts.push(evaluateCurve2d(c, t))
  }
  return pts
}

function closePt(a: Pt2, b: Pt2, tol: number): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol
}

/**
 * Sample an ordered curve sequence into points (consecutive duplicates at joins removed).
 * @param curves - ordered curve sequence.
 * @param samplesPerCurve - optional samples per curve.
 * @returns sampled points.
 */
export function sampleCurveSequence(curves: Curve2dObj[], samplesPerCurve?: number): Pt2[] {
  const out: Pt2[] = []
  for (const c of curves) {
    const pts = sampleCurve2d(c, samplesPerCurve)
    for (const p of pts) {
      const last = out[out.length - 1]
      if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) <= 1e-12) continue
      out.push(p)
    }
  }
  // Drop final duplicate closing point for shoelace/area; classification accepts either.
  if (out.length > 1) {
    const first = out[0]!
    const last = out[out.length - 1]!
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-12) out.pop()
  }
  return out
}

/**
 * Validate that an ordered curve sequence is closed and build a `ContourLoop`.
 *
 * The sequence must be non-empty, every consecutive curve must meet the next
 * within `tolerance`, and the final curve must return to the first start.
 * @param curves - ordered curve sequence.
 * @param meta - optional layer/provenance metadata.
 * @param opts - tolerance and sampling options.
 * @returns the contour loop, or `null` when the sequence is open or degenerate.
 */
export function makeContourLoop(
  curves: Curve2dObj[],
  meta?: Pick<ContourLoop, 'layer' | 'source'>,
  opts: ChainOptions = {},
): ContourLoop | null {
  if (curves.length === 0) return null
  const tol = opts.tolerance ?? DEFAULT_CONTOUR_TOLERANCE
  for (let i = 0; i < curves.length; i++) {
    const a = curves[i]!
    const b = curves[(i + 1) % curves.length]!
    const endA = curveEnd(a)
    const startB = curveStart(b)
    if (!closePt(endA, startB, tol)) return null
  }
  const sampled = sampleCurveSequence(curves, opts.samplesPerCurve)
  if (sampled.length < 3) return null
  const points: NestPoint[] = sampled.map(([x, y]) => ({ x, y }))
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const p of sampled) {
    if (p[0] < bbox.minX) bbox.minX = p[0]
    if (p[1] < bbox.minY) bbox.minY = p[1]
    if (p[0] > bbox.maxX) bbox.maxX = p[0]
    if (p[1] > bbox.maxY) bbox.maxY = p[1]
  }
  const cb: CurveBBox2d = {
    kind2d_b: true,
    xMin: bbox.minX,
    yMin: bbox.minY,
    xMax: bbox.maxX,
    yMax: bbox.maxY,
  }
  for (const c of curves) addCurveToBBox(cb, c, 1e-9)
  const fullBBox = { minX: cb.xMin, minY: cb.yMin, maxX: cb.xMax, maxY: cb.yMax }
  const signedArea = computeSignedArea(points)
  if (!Number.isFinite(signedArea) || Math.abs(signedArea) < 1e-12) return null
  return {
    curves,
    points,
    bbox: fullBBox,
    signedArea,
    ...(meta?.layer !== undefined ? { layer: meta.layer } : {}),
    ...(meta?.source !== undefined ? { source: meta.source } : {}),
  }
}

function isSelfClosedCurve(c: Curve2dObj, tol: number): boolean {
  if (c.kind2d === 'line') return false
  const s = curveStart(c)
  const e = curveEnd(c)
  return closePt(s, e, tol)
}

/**
 * Chain open curves into closed loops by greedy endpoint matching.
 *
 * Closed curves (full circle/ellipse, closed parametric curves) become loops
 * directly. Open chains whose endpoints coincide within `tolerance` become
 * loops; any residual gap within tolerance is closed with a short line (never a
 * long silent chord). Non-closable chains are returned in `openChains` with a
 * warning.
 * @param curves - input curves in deterministic source order.
 * @param opts - tolerance and sampling options.
 * @returns loops, open chains and warnings.
 */
export function chainCurvesToLoops(curves: Curve2dObj[], opts: ChainOptions = {}): ChainResult {
  const tol = opts.tolerance ?? DEFAULT_CONTOUR_TOLERANCE
  const loops: ContourLoop[] = []
  const openChains: Curve2dObj[][] = []
  const warnings: ContourWarning[] = []
  const maxChains = opts.maxChains ?? Math.max(1, curves.length)
  const remaining: Array<{ curve: Curve2dObj; index: number }> = curves.map((curve, index) => ({ curve, index }))

  // First pull out self-closed curves (full circles/ellipses, closed splines).
  for (let i = remaining.length - 1; i >= 0; i--) {
    const item = remaining[i]!
    if (isSelfClosedCurve(item.curve, tol)) {
      const loop = makeContourLoop([item.curve], undefined, opts)
      if (loop) loops.push(loop)
      else warnings.push({ code: 'CONTOUR_DEGENERATE', message: `degenerate self-closed curve at index ${item.index}` })
      remaining.splice(i, 1)
    }
  }
  // Keep original input order for deterministic chaining.
  remaining.sort((a, b) => a.index - b.index)

  let chainsMade = 0
  while (remaining.length > 0 && chainsMade < maxChains) {
    chainsMade++
    const seed = remaining.shift()!
    const chain: Curve2dObj[] = [seed.curve]
    const chainStart = curveStart(seed.curve)
    let chainEnd = curveEnd(seed.curve)
    let closed = false
    while (remaining.length > 0) {
      if (closePt(chainEnd, chainStart, tol) && chain.length > 1) {
        closed = true
        break
      }
      let found = -1
      let reverse = false
      for (let i = 0; i < remaining.length; i++) {
        const c = remaining[i]!.curve
        if (closePt(curveStart(c), chainEnd, tol)) {
          found = i
          reverse = false
          break
        }
        if (closePt(curveEnd(c), chainEnd, tol)) {
          found = i
          reverse = true
          break
        }
      }
      if (found < 0) break
      const picked = remaining.splice(found, 1)[0]!.curve
      const next = reverse ? reverseCurve2d(picked) : picked
      chain.push(next)
      chainEnd = curveEnd(next)
    }
    if (!closed && chain.length > 1 && closePt(chainEnd, chainStart, tol)) closed = true
    if (closed) {
      if (!closePt(chainEnd, chainStart, 0)) {
        // Residual gap <= tolerance: close with a short explicit segment.
        chain.push(makeLine2d(chainEnd[0], chainEnd[1], chainStart[0], chainStart[1]))
      }
      const loop = makeContourLoop(chain, undefined, opts)
      if (loop) loops.push(loop)
      else warnings.push({ code: 'CONTOUR_DEGENERATE', message: `degenerate closed chain starting at curve ${seed.index}` })
    } else {
      openChains.push(chain)
      warnings.push({
        code: 'CONTOUR_OPEN_CHAIN',
        message: `open chain with ${chain.length} curve(s) starting at curve ${seed.index} was not closed`,
      })
    }
  }
  // Any leftover chains after maxChains are reported as open.
  if (remaining.length > 0) {
    for (const item of remaining) {
      openChains.push([item.curve])
      warnings.push({ code: 'CONTOUR_OPEN_CHAIN', message: `curve ${item.index} left unchained after maxChains` })
    }
  }
  return { loops, openChains, warnings }
}

/**
 * Group closed loops into outer contours + holes using `classifyNested`.
 *
 * Even nesting depths are outer loops; odd depths are attached to their nearest
 * even-depth ancestor (islands inside holes become independent outer groups).
 * Returned objects reference the original `ContourLoop` instances and preserve
 * their input identity (no index mix-up after area sorting).
 * @param loops - closed loops in deterministic source order.
 * @returns nested contour groups.
 */
export function classifyContourLoops(loops: ContourLoop[]): ContourGroup[] {
  if (loops.length === 0) return []
  const nested = classifyNested(
    loops.map((l) => ({ points: l.points, bbox: l.bbox, signedArea: l.signedArea })),
  )
  return nested.map((g) => ({
    outer: loops[g.outerIdx]!,
    holes: g.holes.map((i) => loops[i]!),
  }))
}

/**
 * Convert loops to Blueprints in input order.
 * @param loops - contour loops.
 * @returns one Blueprint per loop.
 */
export function loopsToBlueprints(loops: ContourLoop[]): Blueprint[] {
  return loops.map((l) => new Blueprint(l.curves))
}

/**
 * Normalize meta for a loop (kept as a helper for adapters).
 * @param layer - optional layer name.
 * @param source - optional provenance.
 * @returns metadata object.
 */
export function loopMeta(layer?: string, source?: ContourLoop['source']): Pick<ContourLoop, 'layer' | 'source'> {
  return {
    ...(layer !== undefined ? { layer } : {}),
    ...(source !== undefined ? { source } : {}),
  }
}
