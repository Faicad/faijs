/**
 * Pure 2D SVG → 2D curves / contours.
 *
 * Kernel-free split of `brep/svg/svg-to-solid.ts`: parses SVG path `d` strings
 * (including basic shapes already expanded by `extractSvgPaths`) into exact 2D
 * curves in Y-up coordinates, applies `<g transform>` as a pure 2D affine
 * transform (non-uniform scale re-parameterises circles/arcs as ellipses, never
 * as circles), and groups nested loops via `classificationContourLoops`.
 *
 * @module
 */
import {
  extractGroupTransform,
  extractSvgPaths,
  tokenizeSvgPath,
  type SvgTransform,
} from './svg-syntax'
import {
  makeArc2dThreePoints,
  makeBezier2d,
  makeBSpline2d,
  makeEllipse2d,
  makeLine2d,
  trimCurve,
  type Curve2dObj,
} from './curve2d'
import {
  classifyContourLoops,
  curveEnd,
  curveStart,
  makeContourLoop,
  sampleCurve2d,
  type ContourGroup,
  type ContourLoop,
  type ContourWarning,
} from './contours'

/** One parsed SVG subpath: ordered 2D curves in Y-up coordinates. */
export interface SvgCurveSubpath {
  curves: Curve2dObj[]
  closed: boolean
}

/** Pure 2D affine matrix `[a, b, c, d, e, f]`: `x' = a x + c y + e`, `y' = b x + d y + f`. */
export type Affine2dMatrix = [number, number, number, number, number, number]

/** Result of {@link extractSvgContours}. */
export interface SvgContourResult {
  loops: ContourLoop[]
  groups: ContourGroup[]
  openChains: Curve2dObj[][]
  warnings: ContourWarning[]
}

function applyMatrix(m: Affine2dMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function transformPoint(m: Affine2dMatrix, p: readonly [number, number]): [number, number] {
  return applyMatrix(m, p[0], p[1])
}

/** Flip SVG Y-down to core Y-up. */
function flipY(x: number, y: number): [number, number] {
  return [x, -y]
}

/**
 * Convert an SVG transform `[a, b, c, d, e, f]` from SVG Y-down space to Y-up
 * curve space.
 *
 * @param gt SVG transform matrix in Y-down coordinates
 * @returns equivalent affine matrix in Y-up curve coordinates
 */
export function svgTransformToCurveAffine(gt: SvgTransform): Affine2dMatrix {
  return [gt[0], -gt[1], -gt[2], gt[3], gt[4], -gt[5]]
}

function quadToCubic(
  p0: [number, number],
  cp: [number, number],
  p2: [number, number],
): [[number, number], [number, number]] {
  return [
    [(2 * cp[0] + p0[0]) / 3, (2 * cp[1] + p0[1]) / 3],
    [(2 * cp[0] + p2[0]) / 3, (2 * cp[1] + p2[1]) / 3],
  ]
}

function arcMidPoint(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  rx: number,
  ry: number,
  largeArc: boolean,
  sweepFlag: boolean,
): [number, number] {
  const r = Math.max(rx, ry)
  const dx = toX - fromX
  const dy = toY - fromY
  const dist = Math.sqrt(dx * dx + dy * dy)
  const halfChord = dist / 2
  const sagitta = halfChord < r ? r - Math.sqrt(r * r - halfChord * halfChord) : r
  // In SVG (Y-down) coordinates, sweepFlag=true is a clockwise arc; with the
  // left normal chosen above (`(-dy, dx)`), sweep=true small arc must bend
  // toward -normal. Verified against SVG spec arc flags and old SVG fixtures.
  const sign = largeArc === sweepFlag ? 1 : -1
  const nx = -dy / dist
  const ny = dx / dist
  const midX = (fromX + toX) / 2 + sign * sagitta * nx
  const midY = (fromY + toY) / 2 + sign * sagitta * ny
  return flipY(midX, midY)
}

interface PathCursor {
  cx: number
  cy: number
  sx: number
  sy: number
  prevControlX: number
  prevControlY: number
  lastCmd: string
}

/**
 * Parse an SVG path `d` into exact 2D curve subpaths (Y-up).
 *
 * Follows the existing BREP SVG semantics: arcs are converted through the
 * sagitta midpoint into three-point circle arcs; quadratic curves become cubic
 * Béziers; `Z` closes the current subpath with a line when needed.
 * @param pathD - SVG path data.
 * @returns parsed subpaths (curves may be open or closed).
 */
export function parseSvgPathToCurves(pathD: string): SvgCurveSubpath[] {
  const tokens = tokenizeSvgPath(pathD)
  const subpaths: SvgCurveSubpath[] = []
  const cursor: PathCursor = {
    cx: 0, cy: 0, sx: 0, sy: 0, prevControlX: 0, prevControlY: 0, lastCmd: '',
  }
  let currentCurves: Curve2dObj[] = []
  let lastPt: [number, number] | null = null
  let subpathStart: [number, number] | null = null

  function flush(closed: boolean): void {
    if (currentCurves.length === 0) return
    if (closed && subpathStart && lastPt) {
      const gap = Math.hypot(subpathStart[0] - lastPt[0], subpathStart[1] - lastPt[1])
      if (gap > 1e-9) {
        currentCurves.push(makeLine2d(lastPt[0], lastPt[1], subpathStart[0], subpathStart[1]))
      }
    }
    subpaths.push({ curves: currentCurves, closed })
    currentCurves = []
  }

  for (const { command, args } of tokens) {
    const isRelative = command === command.toLowerCase()
    const cmd = command.toUpperCase()
    const base = (): [number, number] => (isRelative ? [cursor.cx, cursor.cy] : [0, 0])
    switch (cmd) {
      case 'M': {
        if (currentCurves.length > 0) flush(false)
        let i = 0
        while (i + 1 < args.length) {
          const [bx, by] = base()
          const x = bx + (args[i] ?? 0)
          const y = by + (args[i + 1] ?? 0)
          if (i === 0) {
            cursor.sx = x
            cursor.sy = y
            lastPt = flipY(x, y)
            subpathStart = lastPt
          } else {
            const curr = flipY(x, y)
            if (lastPt && (Math.abs(curr[0] - lastPt[0]) > 1e-9 || Math.abs(curr[1] - lastPt[1]) > 1e-9)) {
              currentCurves.push(makeLine2d(lastPt[0], lastPt[1], curr[0], curr[1]))
            }
            lastPt = curr
          }
          cursor.cx = x
          cursor.cy = y
          i += 2
        }
        break
      }
      case 'L': {
        let i = 0
        while (i + 1 < args.length) {
          const [bx, by] = base()
          const x = bx + (args[i] ?? 0)
          const y = by + (args[i + 1] ?? 0)
          const curr = flipY(x, y)
          if (lastPt && (Math.abs(curr[0] - lastPt[0]) > 1e-9 || Math.abs(curr[1] - lastPt[1]) > 1e-9)) {
            currentCurves.push(makeLine2d(lastPt[0], lastPt[1], curr[0], curr[1]))
          }
          lastPt = curr
          cursor.cx = x
          cursor.cy = y
          i += 2
        }
        break
      }
      case 'H': {
        for (const arg of args) {
          const x = isRelative ? cursor.cx + arg : arg
          const curr = flipY(x, cursor.cy)
          if (lastPt && (Math.abs(curr[0] - lastPt[0]) > 1e-9 || Math.abs(curr[1] - lastPt[1]) > 1e-9)) {
            currentCurves.push(makeLine2d(lastPt[0], lastPt[1], curr[0], curr[1]))
          }
          lastPt = curr
          cursor.cx = x
        }
        break
      }
      case 'V': {
        for (const arg of args) {
          const y = isRelative ? cursor.cy + arg : arg
          const curr = flipY(cursor.cx, y)
          if (lastPt && (Math.abs(curr[0] - lastPt[0]) > 1e-9 || Math.abs(curr[1] - lastPt[1]) > 1e-9)) {
            currentCurves.push(makeLine2d(lastPt[0], lastPt[1], curr[0], curr[1]))
          }
          lastPt = curr
          cursor.cy = y
        }
        break
      }
      case 'C': {
        let i = 0
        while (i + 5 < args.length) {
          const [bx, by] = base()
          const c1x = bx + (args[i] ?? 0)
          const c1y = by + (args[i + 1] ?? 0)
          const c2x = bx + (args[i + 2] ?? 0)
          const c2y = by + (args[i + 3] ?? 0)
          const ex = bx + (args[i + 4] ?? 0)
          const ey = by + (args[i + 5] ?? 0)
          const cp1 = flipY(c1x, c1y)
          const cp2 = flipY(c2x, c2y)
          const endPt = flipY(ex, ey)
          if (lastPt) {
            currentCurves.push(makeBezier2d([lastPt, cp1, cp2, endPt]))
          }
          cursor.prevControlX = c2x
          cursor.prevControlY = c2y
          lastPt = endPt
          cursor.cx = ex
          cursor.cy = ey
          i += 6
        }
        break
      }
      case 'S': {
        let i = 0
        while (i + 3 < args.length) {
          const prev = cursor.lastCmd
          const cp1x = prev === 'C' || prev === 'S' ? 2 * cursor.cx - cursor.prevControlX : cursor.cx
          const cp1y = prev === 'C' || prev === 'S' ? 2 * cursor.cy - cursor.prevControlY : cursor.cy
          const [bx, by] = base()
          const c2x = bx + (args[i] ?? 0)
          const c2y = by + (args[i + 1] ?? 0)
          const ex = bx + (args[i + 2] ?? 0)
          const ey = by + (args[i + 3] ?? 0)
          const cp2 = flipY(c2x, c2y)
          const endPt = flipY(ex, ey)
          if (lastPt) {
            const cp1 = flipY(cp1x, cp1y)
            currentCurves.push(makeBezier2d([lastPt, cp1, cp2, endPt]))
          }
          cursor.prevControlX = c2x
          cursor.prevControlY = c2y
          lastPt = endPt
          cursor.cx = ex
          cursor.cy = ey
          cursor.lastCmd = 'S'
          i += 4
        }
        break
      }
      case 'Q': {
        let i = 0
        while (i + 3 < args.length) {
          const [bx, by] = base()
          const cp = flipY(bx + (args[i] ?? 0), by + (args[i + 1] ?? 0))
          const endPt = flipY(bx + (args[i + 2] ?? 0), by + (args[i + 3] ?? 0))
          if (lastPt) {
            const [c1, c2] = quadToCubic(lastPt, cp, endPt)
            currentCurves.push(makeBezier2d([lastPt, c1, c2, endPt]))
          }
          cursor.prevControlX = bx + (args[i] ?? 0)
          cursor.prevControlY = by + (args[i + 1] ?? 0)
          lastPt = endPt
          cursor.cx = bx + (args[i + 2] ?? 0)
          cursor.cy = by + (args[i + 3] ?? 0)
          i += 4
        }
        break
      }
      case 'T': {
        let i = 0
        while (i + 1 < args.length) {
          const prev = cursor.lastCmd
          const cpx = prev === 'Q' || prev === 'T' ? 2 * cursor.cx - cursor.prevControlX : cursor.cx
          const cpy = prev === 'Q' || prev === 'T' ? 2 * cursor.cy - cursor.prevControlY : cursor.cy
          const [bx, by] = base()
          const endPt = flipY(bx + (args[i] ?? 0), by + (args[i + 1] ?? 0))
          if (lastPt) {
            const cp = flipY(cpx, cpy)
            const [c1, c2] = quadToCubic(lastPt, cp, endPt)
            currentCurves.push(makeBezier2d([lastPt, c1, c2, endPt]))
          }
          cursor.prevControlX = cpx
          cursor.prevControlY = cpy
          lastPt = endPt
          cursor.cx = bx + (args[i] ?? 0)
          cursor.cy = by + (args[i + 1] ?? 0)
          cursor.lastCmd = 'T'
          i += 2
        }
        break
      }
      case 'A': {
        let i = 0
        while (i + 6 < args.length) {
          const rx = Math.abs(args[i] ?? 0)
          const ry = Math.abs(args[i + 1] ?? 0)
          const largeArc = (args[i + 3] ?? 0) !== 0
          const sweepFlag = (args[i + 4] ?? 0) !== 0
          const [bx, by] = base()
          const x = bx + (args[i + 5] ?? 0)
          const y = by + (args[i + 6] ?? 0)
          if (rx === 0 || ry === 0) {
            const curr = flipY(x, y)
            if (lastPt) currentCurves.push(makeLine2d(lastPt[0], lastPt[1], curr[0], curr[1]))
            lastPt = curr
          } else {
            const dx = x - cursor.cx
            const dy = y - cursor.cy
            const dist = Math.sqrt(dx * dx + dy * dy)
            if (dist < 1e-10) {
              const r = Math.max(rx, ry)
              const sweep = sweepFlag ? 1 : -1
              const mid1 = flipY(cursor.cx - sweep * r, cursor.cy + sweep * r)
              const opposite = flipY(cursor.cx, cursor.cy + 2 * sweep * r)
              const mid2 = flipY(cursor.cx + sweep * r, cursor.cy + sweep * r)
              if (lastPt) {
                currentCurves.push(makeArc2dThreePoints(lastPt[0], lastPt[1], mid1[0], mid1[1], opposite[0], opposite[1]))
                currentCurves.push(makeArc2dThreePoints(opposite[0], opposite[1], mid2[0], mid2[1], lastPt[0], lastPt[1]))
              }
            } else {
              const mid = arcMidPoint(cursor.cx, cursor.cy, x, y, rx, ry, largeArc, sweepFlag)
              const endPt = flipY(x, y)
              if (lastPt) {
                currentCurves.push(makeArc2dThreePoints(lastPt[0], lastPt[1], mid[0], mid[1], endPt[0], endPt[1]))
              }
              lastPt = endPt
            }
          }
          cursor.cx = x
          cursor.cy = y
          i += 7
        }
        break
      }
      case 'Z': {
        flush(true)
        lastPt = subpathStart
        cursor.cx = cursor.sx
        cursor.cy = cursor.sy
        break
      }
    }
    if (cmd !== 'S' && cmd !== 'T') cursor.lastCmd = cmd
  }
  if (currentCurves.length > 0) flush(false)
  return subpaths
}

function affineConicCurve(
  m: Affine2dMatrix,
  center: [number, number],
  me00: number,
  me01: number,
  me10: number,
  me11: number,
  theta0: number,
  theta1: number,
  full: boolean,
): Curve2dObj | null {
  const a = m[0], b = m[1], c = m[2], d = m[3]
  const l00 = a * me00 + c * me10
  const l01 = a * me01 + c * me11
  const l10 = b * me00 + d * me10
  const l11 = b * me01 + d * me11
  const m00 = l00 * l00 + l01 * l01
  const m01 = l00 * l10 + l01 * l11
  const m11 = l10 * l10 + l11 * l11
  const trace = m00 + m11
  const disc = Math.sqrt(Math.max(0, (m00 - m11) * (m00 - m11) + 4 * m01 * m01))
  const lam1 = (trace + disc) / 2
  const lam2 = (trace - disc) / 2
  const s1 = Math.sqrt(Math.max(lam1, 0))
  const s2 = Math.sqrt(Math.max(lam2, 0))
  if (!(s1 > 1e-12) || !(s2 > 1e-12)) return null
  const theta = 0.5 * Math.atan2(2 * m01, m00 - m11)
  const ct = Math.cos(theta)
  const st = Math.sin(theta)
  const cx = m[0] * center[0] + m[2] * center[1] + m[4]
  const cy = m[1] * center[0] + m[3] * center[1] + m[5]
  const det = l00 * l11 - l01 * l10
  const dir = det >= 0 ? 1 : -1

  const tauAt = (thetaParam: number): number => {
    const c0 = Math.cos(thetaParam)
    const s0 = Math.sin(thetaParam)
    const wx = l00 * c0 + l01 * s0
    const wy = l10 * c0 + l11 * s0
    const u = ct * wx + st * wy
    const v = -st * wx + ct * wy
    return Math.atan2(v / s2, u / s1)
  }

  const sweepTheta = theta1 - theta0
  const sweepTau = dir * sweepTheta
  if (full || Math.abs(sweepTau) >= Math.PI * 2 - 1e-9) {
    const sense = sweepTau >= 0
    return makeEllipse2d(cx, cy, s1, s2, ct, st, sense)
  }
  const tau0 = tauAt(theta0)
  if (sweepTau > 0) {
    const base = makeEllipse2d(cx, cy, s1, s2, ct, st, true)
    return trimCurve(base, tau0, tau0 + sweepTau)
  }
  const base = makeEllipse2d(cx, cy, s1, s2, ct, st, false)
  return trimCurve(base, -tau0, -(tau0 + sweepTau))
}

/**
 * Apply a 2D affine matrix to a single curve.
 *
 * Lines/Beziers/B-splines transform their control data exactly. Circles, arcs,
 * ellipses and elliptic arcs are re-parameterised as exact ellipses (non-uniform
 * scale can never remain a circle). Degenerate/unhandled curve kinds fall back
 * to a sampled polyline of transformed points.
 * @param c - curve to transform.
 * @param m - affine matrix `[a,b,c,d,e,f]` in curve coordinate space.
 * @returns transformed curve(s).
 */
export function applyAffineToCurve(c: Curve2dObj, m: Affine2dMatrix): Curve2dObj[] {
  switch (c.kind2d) {
    case 'line': {
      const s = transformPoint(m, curveStart(c))
      const e = transformPoint(m, curveEnd(c))
      if (Math.hypot(e[0] - s[0], e[1] - s[1]) <= 1e-12) return []
      return [makeLine2d(s[0], s[1], e[0], e[1])]
    }
    case 'bezier': {
      const poles = c.poles.map((p) => transformPoint(m, p))
      return [makeBezier2d(poles)]
    }
    case 'bspline': {
      const poles = c.poles.map((p) => transformPoint(m, p))
      return [makeBSpline2d(poles, c.knots, c.multiplicities, c.degree, c.isPeriodic, c.weights ? [...c.weights] : undefined)]
    }
    case 'circle': {
      const r = c.radius
      const out = affineConicCurve(
        m,
        [c.cx, c.cy],
        r, 0, 0, r,
        0, c.sense ? Math.PI * 2 : -Math.PI * 2,
        true,
      )
      return out ? [out] : []
    }
    case 'ellipse': {
      const cos = Math.cos(c.xDirAngle)
      const sin = Math.sin(c.xDirAngle)
      const a = c.majorRadius
      const bb = c.minorRadius
      const out = affineConicCurve(
        m,
        [c.cx, c.cy],
        a * cos, -bb * sin,
        a * sin, bb * cos,
        0, c.sense ? Math.PI * 2 : -Math.PI * 2,
        true,
      )
      return out ? [out] : []
    }
    case 'trimmed': {
      const base = c.basis
      if (base.kind2d === 'circle') {
        const t0 = base.sense ? c.tStart : -c.tStart
        const t1 = base.sense ? c.tEnd : -c.tEnd
        const r = base.radius
        const out = affineConicCurve(m, [base.cx, base.cy], r, 0, 0, r, t0, t1, false)
        return out ? [out] : []
      }
      if (base.kind2d === 'ellipse') {
        const cos = Math.cos(base.xDirAngle)
        const sin = Math.sin(base.xDirAngle)
        const a = base.majorRadius
        const bb = base.minorRadius
        const t0 = base.sense ? c.tStart : -c.tStart
        const t1 = base.sense ? c.tEnd : -c.tEnd
        const out = affineConicCurve(
          m,
          [base.cx, base.cy],
          a * cos, -bb * sin,
          a * sin, bb * cos,
          t0, t1, false,
        )
        return out ? [out] : []
      }
      if (base.kind2d === 'bezier' || base.kind2d === 'bspline') {
        const transformed = applyAffineToCurve(base, m)
        if (transformed.length === 1) return [trimCurve(transformed[0]!, c.tStart, c.tEnd)]
      }
      return affineSampleFallback(c, m)
    }
    case 'hyperbola':
    case 'parabola':
      return affineSampleFallback(c, m)
  }
}

function affineSampleFallback(c: Curve2dObj, m: Affine2dMatrix): Curve2dObj[] {
  const pts = sampleCurve2dLocal(c)
  const out: Curve2dObj[] = []
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const pa = transformPoint(m, a)
    const pb = transformPoint(m, b)
    if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) <= 1e-12) continue
    out.push(makeLine2d(pa[0], pa[1], pb[0], pb[1]))
  }
  return out
}

function sampleCurve2dLocal(c: Curve2dObj): [number, number][] {
  return sampleCurve2d(c, 32)
}

/**
 * Apply a 2D affine matrix to every curve in a sequence.
 * @param curves - input curves.
 * @param m - affine matrix `[a,b,c,d,e,f]`.
 * @returns transformed curves.
 */
export function applyAffineToCurves(curves: Curve2dObj[], m: Affine2dMatrix): Curve2dObj[] {
  return curves.flatMap((c) => applyAffineToCurve(c, m))
}

/**
 * Parse an SVG string into closed 2D contour loops and nested groups.
 *
 * All supported shapes are extracted by `extractSvgPaths`, parsed into exact
 * curves, transformed by the first `<g transform="matrix(...)">` when present,
 * and grouped with `classifyContourLoops`.
 * @param svgText - raw SVG markup.
 * @param opts - optional chaining options.
 * @returns loops, groups, open chains and warnings.
 */
export function extractSvgContours(
  svgText: string,
  opts: { tolerance?: number; samplesPerCurve?: number } = {},
): SvgContourResult {
  const pathDs = extractSvgPaths(svgText)
  const groupTransform = extractGroupTransform(svgText)
  const affine = groupTransform ? svgTransformToCurveAffine(groupTransform) : null
  const loops: ContourLoop[] = []
  const openChains: Curve2dObj[][] = []
  const warnings: ContourWarning[] = []
  let index = 0
  for (const d of pathDs) {
    const subpaths = parseSvgPathToCurves(d)
    for (const sp of subpaths) {
      index++
      let curves = sp.curves
      if (affine) curves = applyAffineToCurves(curves, affine)
      const loop = makeContourLoop(curves, { source: { kind: 'svg', index } }, opts)
      if (loop) loops.push(loop)
      else {
        const closedByEnds = curves.length > 0 &&
          Math.hypot(
            curveStart(curves[0]!)[0] - curveEnd(curves[curves.length - 1]!)[0],
            curveStart(curves[0]!)[1] - curveEnd(curves[curves.length - 1]!)[1],
          ) <= (opts.tolerance ?? 1e-6)
        if (sp.closed || closedByEnds) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: `SVG subpath ${index} degenerate or zero area`, source: { kind: 'svg', index } })
        } else {
          openChains.push(curves)
          warnings.push({ code: 'CONTOUR_OPEN_CHAIN', message: `SVG subpath ${index} is open`, source: { kind: 'svg', index } })
        }
      }
    }
  }
  const groups = classifyContourLoops(loops)
  return { loops, groups, openChains, warnings }
}
