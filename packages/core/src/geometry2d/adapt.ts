/**
 * Adaptors from legacy profile-segment shapes to `Curve2dObj` (pure-data).
 *
 * faijs `cad.profile` historically fed its own `ProfileLineSeg`/`ProfileArcSeg`
 * segment model directly into OCCT edge construction. To unify every 2D input on
 * the pure-2D `Geometry2dObj` base (plan F2), this module converts those segment
 * shapes into `Curve2dObj` without importing `api/` (the input types are declared
 * structurally here; `api/profile.ts`'s `ProfileSeg` is structurally compatible).
 *
 * @module
 */
import type { Curve2dObj } from './curve2d'
import { makeLine2d, makeArc2dThreePoints, makeCircle2d, makeBSpline2d, makeBezier2d, trimCurve, makeEllipse2d, makeHyperbola2d, makeParabola2d } from './curve2d'
import { reportRuntimeNotice } from '../runtime-state'

/** Line segment in profile form (2D, z=0). */
export interface ProfileLineSegLike {
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
}

/** 圆心 + 半径 + 起止角 + 旋向的圆弧（角度为弧度，内部归一后形态）。 */
export interface ProfileCenterAngleArcSegLike {
  kind: 'centerAngleArc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  endAngle: number
  ccw: boolean
}

/** 圆心 + 半径 + 起始角 + 有符号扫角的圆弧（角度为弧度）。 */
export interface ProfileCenterSweepArcSegLike {
  kind: 'centerSweepArc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  sweepAngle: number
}

/** 圆心 + 起点 + 终点 + 短/长/逆/顺方向的圆弧。`fit:'endpoints'` 为端点优先拟合。 */
export interface ProfileCenterStartEndArcSegLike {
  kind: 'centerStartEndArc'
  cx: number
  cy: number
  x1: number
  y1: number
  x2: number
  y2: number
  direction: 'short' | 'long' | 'ccw' | 'cw'
  fit?: 'strict' | 'endpoints'
}

/** 起点 + 弧上点 + 终点的圆弧。 */
export interface ProfileThreePointArcSegLike {
  kind: 'threePointArc'
  x1: number
  y1: number
  xm: number
  ym: number
  x2: number
  y2: number
}

/** 起点 + 终点 + 半径 + 圆心侧别 + 短/长弧的圆弧。 */
export interface ProfileRadiusArcSegLike {
  kind: 'radiusArc'
  x1: number
  y1: number
  x2: number
  y2: number
  radius: number
  side: 'left' | 'right'
  span?: 'short' | 'long'
}

/** 起点 + 终点 + 有符号拱高的圆弧。 */
export interface ProfileSagittaArcSegLike {
  kind: 'sagittaArc'
  x1: number
  y1: number
  x2: number
  y2: number
  sagitta: number
}

/** 起点 + 起点切向 + 终点的圆弧。 */
export interface ProfileTangentArcSegLike {
  kind: 'tangentArc'
  x1: number
  y1: number
  tx: number
  ty: number
  x2: number
  y2: number
}

/** 起点 + 起点切向 + 半径 + 有符号扫角的圆弧。 */
export interface ProfileTangentRadiusArcSegLike {
  kind: 'tangentRadiusArc'
  x1: number
  y1: number
  tx: number
  ty: number
  radius: number
  sweepAngle: number
}

/**
 * 旧圆弧段 `kind:'arc'`：`centerAngleArc` 的内部兼容别名。
 * `x1/y1/x2/y2` 仅用于一致性校验，几何端点始终由圆心与角度重算。
 */
export interface ProfileArcSegLike {
  kind: 'arc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  endAngle: number
  ccw: boolean
  x1?: number
  y1?: number
  x2?: number
  y2?: number
}

/** 新式圆弧段（八种构造方式）。 */
export type ProfileNamedArcSegLike =
  | ProfileCenterAngleArcSegLike
  | ProfileCenterSweepArcSegLike
  | ProfileCenterStartEndArcSegLike
  | ProfileThreePointArcSegLike
  | ProfileRadiusArcSegLike
  | ProfileSagittaArcSegLike
  | ProfileTangentArcSegLike
  | ProfileTangentRadiusArcSegLike

/**
 * Spline segment in profile form — the NURBS control data of one curve, as the
 * kernel reports it (`BrepNurbsCurveData`).
 *
 * This is the segment kind that lets a source whose geometry is genuinely a
 * parametric curve (a Bézier text outline, a projected B-spline) stay a curve
 * all the way into the wire instead of being sampled into a polyline. Both a
 * Bézier and a B-spline travel here: a Bézier IS a clamped B-spline, and the
 * kernel builds both from this one record.
 *
 * ⚠️ `first`/`last` are the TRIM of the edge on its basis-curve parameter axis.
 * Omitting them means "the whole curve" — which is only right when the source
 * edge really does span its basis curve (measured: ~20 % of parametric edges do
 * not, so a rebuild without the trim runs past a neighbour's start).
 */
export interface ProfileSplineSegLike {
  kind: 'spline'
  /** Polynomial degree. */
  degree: number
  /** Flat control points `[x, y, x, y, …]`. */
  poles: number[]
  /** Distinct knot values, parallel to `multiplicities`. */
  knots: number[]
  /** Multiplicity of each entry in `knots`. */
  multiplicities: number[]
  /** True for a periodic (wrap-around) curve. */
  periodic?: boolean
  /** Per-pole weights; omit for a non-rational curve. */
  weights?: number[]
  /** Trim start on the basis-curve parameter axis (defaults to the curve start). */
  first?: number
  /** Trim end on the basis-curve parameter axis (defaults to the curve end). */
  last?: number
}

/**
 * Ellipse segment in profile form (2D, z=0).
 *
 * Phase 3 (G1-7): lets a sketch ellipse or arc-of-ellipse travel as a
 * real curve edge instead of a sampled polyline. `startAngle`/`endAngle`
 * are in the ellipse parameter space (major axis = 0); a full ellipse
 * uses `0`/`2π`. `angleXU` is the major-axis rotation in radians.
 */
export interface ProfileEllipseSegLike {
  kind: 'ellipse'
  cx: number
  cy: number
  majorRadius: number
  minorRadius: number
  angleXU: number
  startAngle: number
  endAngle: number
}

/**
 * Hyperbola segment in profile form (2D, z=0). Phase 5 (G1-1).
 *
 * `startParam`/`endParam` are hyperbolic parameters (not angles).
 * `angleXU` is the major-axis rotation in radians.
 */
export interface ProfileHyperbolaSegLike {
  kind: 'hyperbola'
  cx: number
  cy: number
  majorRadius: number
  minorRadius: number
  angleXU: number
  startParam: number
  endParam: number
}

/**
 * Parabola segment in profile form (2D, z=0). Phase 5 (G1-1).
 *
 * `startParam`/`endParam` are parabolic parameters.
 * `angleXU` is the axis direction in radians.
 */
export interface ProfileParabolaSegLike {
  kind: 'parabola'
  vx: number
  vy: number
  angleXU: number
  focal: number
  startParam: number
  endParam: number
}

/** A profile segment: a line, an arc, a parametric spline, an ellipse, a hyperbola, or a parabola. */
export type ProfileSegLike = ProfileLineSegLike | ProfileArcSegLike | ProfileNamedArcSegLike | ProfileSplineSegLike | ProfileEllipseSegLike | ProfileHyperbolaSegLike | ProfileParabolaSegLike

const ARC_EPS = 1e-9

function codedProfileError(code: string, message: string, details?: Record<string, unknown>): Error {
  const err = new Error(`${code}: ${message}`) as Error & { code: string; details?: Record<string, unknown> }
  err.code = code
  if (details !== undefined) err.details = details
  return err
}

function arcDegenerate(message: string, details?: Record<string, unknown>): never {
  throw codedProfileError('E_PROFILE_ARC_DEGENERATE', message, details)
}

function finiteArcNumber(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    arcDegenerate(`${name} must be a finite number`)
  }
  return v
}

function centerArcCurve(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  ccw: boolean,
): Curve2dObj {
  finiteArcNumber(cx, 'cx')
  finiteArcNumber(cy, 'cy')
  finiteArcNumber(radius, 'radius')
  finiteArcNumber(startAngle, 'startAngle')
  finiteArcNumber(endAngle, 'endAngle')
  if (!(radius > 0)) arcDegenerate(`radius must be > 0, got ${radius}`)
  // CW 弧的正向扫角是 startAngle→endAngle 递减；归一化沿用原实现（while 平移，
  // 避免浮点取模把整圆误判成 0）。旧 `arc` 与 `centerAngleArc` 共用这条唯一实现。
  let sweep = ccw ? endAngle - startAngle : startAngle - endAngle
  while (sweep <= 0) sweep += 2 * Math.PI
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI
  if (sweep < ARC_EPS) return makeLine2d(
    cx + radius * Math.cos(startAngle), cy + radius * Math.sin(startAngle),
    cx + radius * Math.cos(endAngle), cy + radius * Math.sin(endAngle),
  )
  if (sweep >= 2 * Math.PI - ARC_EPS) return makeCircle2d(cx, cy, radius, ccw)
  const sx = cx + radius * Math.cos(startAngle)
  const sy = cy + radius * Math.sin(startAngle)
  const ex = cx + radius * Math.cos(endAngle)
  const ey = cy + radius * Math.sin(endAngle)
  const midAngle = ccw ? startAngle + sweep / 2 : startAngle - sweep / 2
  const mx = cx + radius * Math.cos(midAngle)
  const my = cy + radius * Math.sin(midAngle)
  return makeArc2dThreePoints(sx, sy, mx, my, ex, ey)
}

function centerStartEndArcCurve(seg: ProfileCenterStartEndArcSegLike): Curve2dObj {
  finiteArcNumber(seg.cx, 'cx')
  finiteArcNumber(seg.cy, 'cy')
  finiteArcNumber(seg.x1, 'x1')
  finiteArcNumber(seg.y1, 'y1')
  finiteArcNumber(seg.x2, 'x2')
  finiteArcNumber(seg.y2, 'y2')
  const fit = seg.fit ?? 'strict'
  if (fit !== 'strict' && fit !== 'endpoints') {
    throw codedProfileError('E_PROFILE_ARC_INCONSISTENT', `centerStartEndArc fit must be 'strict' or 'endpoints', got ${JSON.stringify(fit)}`)
  }
  const r1 = Math.hypot(seg.x1 - seg.cx, seg.y1 - seg.cy)
  const r2 = Math.hypot(seg.x2 - seg.cx, seg.y2 - seg.cy)
  if (!(r1 > ARC_EPS) || !(r2 > ARC_EPS)) arcDegenerate('start/end point coincides with the center')
  const dx = seg.x2 - seg.x1
  const dy = seg.y2 - seg.y1
  const chord = Math.hypot(dx, dy)
  const tol = 1e-7 * Math.max(1, r1, r2)
  if (chord <= tol) arcDegenerate('start point equals end point')
  let cx = seg.cx
  let cy = seg.cy
  let radius = r1
  if (fit === 'endpoints') {
    // Endpoints are the truth: project the given center onto the perpendicular
    // bisector of p1/p2 so both endpoints lie exactly on one circle.
    const mx = (seg.x1 + seg.x2) / 2
    const my = (seg.y1 + seg.y2) / 2
    const ux = dx / chord
    const uy = dy / chord
    const along = (seg.cx - mx) * ux + (seg.cy - my) * uy
    cx = seg.cx - along * ux
    cy = seg.cy - along * uy
    radius = Math.hypot(seg.x1 - cx, seg.y1 - cy)
    const centerShift = Math.hypot(cx - seg.cx, cy - seg.cy)
    const radiusChange = Math.max(Math.abs(radius - r1), Math.abs(radius - r2))
    if (centerShift > 1e-4 || radiusChange > 1e-4) {
      throw codedProfileError(
        'E_PROFILE_ARC_INCONSISTENT',
        `centerStartEndArc fit:'endpoints' moved center by ${centerShift} and radius by ${radiusChange} mm, beyond 1e-4 mm; use threePointArc instead`,
      )
    }
    reportRuntimeNotice(
      `[faijs] centerStartEndArc fit:'endpoints': center moved ${centerShift.toExponential(3)} mm, radius changed ${radiusChange.toExponential(3)} mm`,
      {
        code: 'I_PROFILE_ARC_ENDPOINT_ADJUSTED',
        severity: 'info',
        details: { centerShift, radiusChange, cx, cy, radius },
      },
    )
  } else if (Math.abs(r1 - r2) > tol) {
    throw codedProfileError(
      'E_PROFILE_ARC_INCONSISTENT',
      `start and end are not equidistant from the center (${r1} vs ${r2}); use fit:'endpoints' or threePointArc`,
    )
  }
  const start = Math.atan2(seg.y1 - cy, seg.x1 - cx)
  const end = Math.atan2(seg.y2 - cy, seg.x2 - cx)
  let ccwDelta = end - start
  while (ccwDelta <= 0) ccwDelta += 2 * Math.PI
  while (ccwDelta > 2 * Math.PI) ccwDelta -= 2 * Math.PI
  const dir = seg.direction
  if (dir === 'short' || dir === 'long') {
    if (Math.abs(ccwDelta - Math.PI) <= 1e-7) {
      // Give a drop-in replacement: threePointArc with the midpoint on the circle.
      // Start/end are diametrically opposite, so the circle center is the chord
      // midpoint and radius = chord / 2. Rotating (p1 - center) by +90° lands on
      // the CCW half; the CW half is the mirror of that point across the chord.
      const chord = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1)
      const mx = (seg.x1 + seg.x2) / 2
      const my = (seg.y1 + seg.y2) / 2
      const xm = mx + (seg.y2 - seg.y1) / 2
      const ym = my - (seg.x2 - seg.x1) / 2
      const repair = { kind: 'threePointArc', x1: seg.x1, y1: seg.y1, xm, ym, x2: seg.x2, y2: seg.y2 }
      const repairCw = { kind: 'threePointArc', x1: seg.x1, y1: seg.y1, xm: 2 * mx - xm, ym: 2 * my - ym, x2: seg.x2, y2: seg.y2 }
      arcDegenerate(
        `start and end are diametrically opposite (chord ${chord}); short/long is ambiguous — use direction ccw or cw, ` +
        `or replace this segment with ${JSON.stringify(repair)}${seg.direction === 'long' ? ` (or ${JSON.stringify(repairCw)})` : ' (mirror xm/ym across the chord for the other half)'}`,
        { repair, repairCw, chord },
      )
    }
  }
  const ccw = dir === 'ccw' || (dir === 'short' ? ccwDelta < Math.PI : dir === 'long' ? ccwDelta > Math.PI : false)
  return centerArcCurve(cx, cy, radius, start, end, ccw)
}

function threePointArcCurve(seg: ProfileThreePointArcSegLike): Curve2dObj {
  finiteArcNumber(seg.x1, 'x1')
  finiteArcNumber(seg.y1, 'y1')
  finiteArcNumber(seg.xm, 'xm')
  finiteArcNumber(seg.ym, 'ym')
  finiteArcNumber(seg.x2, 'x2')
  finiteArcNumber(seg.y2, 'y2')
  const distinct = (ax: number, ay: number, bx: number, by: number): boolean => Math.hypot(ax - bx, ay - by) > 1e-12
  if (!distinct(seg.x1, seg.y1, seg.xm, seg.ym) || !distinct(seg.xm, seg.ym, seg.x2, seg.y2) || !distinct(seg.x1, seg.y1, seg.x2, seg.y2)) {
    arcDegenerate('three-point arc points must be distinct')
  }
  const cross = (seg.xm - seg.x1) * (seg.y2 - seg.y1) - (seg.ym - seg.y1) * (seg.x2 - seg.x1)
  const scale = Math.max(1, Math.abs(seg.x1), Math.abs(seg.y1), Math.abs(seg.xm), Math.abs(seg.ym), Math.abs(seg.x2), Math.abs(seg.y2))
  if (Math.abs(cross) <= 1e-12 * scale * scale) arcDegenerate('three-point arc points are collinear')
  return makeArc2dThreePoints(seg.x1, seg.y1, seg.xm, seg.ym, seg.x2, seg.y2)
}

function radiusArcCurve(seg: ProfileRadiusArcSegLike): Curve2dObj {
  finiteArcNumber(seg.x1, 'x1')
  finiteArcNumber(seg.y1, 'y1')
  finiteArcNumber(seg.x2, 'x2')
  finiteArcNumber(seg.y2, 'y2')
  finiteArcNumber(seg.radius, 'radius')
  if (!(seg.radius > 0)) arcDegenerate(`radius must be > 0, got ${seg.radius}`)
  const dx = seg.x2 - seg.x1
  const dy = seg.y2 - seg.y1
  const chord = Math.hypot(dx, dy)
  if (!(chord > 1e-12)) arcDegenerate('start point equals end point')
  const tol = 1e-9 * Math.max(1, seg.radius, chord)
  if (chord > 2 * seg.radius + tol) arcDegenerate(`chord length ${chord} exceeds diameter ${2 * seg.radius}`)
  const h2 = Math.max(0, seg.radius * seg.radius - (chord * chord) / 4)
  const h = Math.sqrt(h2)
  const nx = -dy / chord
  const ny = dx / chord
  const sign = seg.side === 'left' ? 1 : -1
  const cx = (seg.x1 + seg.x2) / 2 + sign * h * nx
  const cy = (seg.y1 + seg.y2) / 2 + sign * h * ny
  const start = Math.atan2(seg.y1 - cy, seg.x1 - cx)
  const end = Math.atan2(seg.y2 - cy, seg.x2 - cx)
  let delta = end - start
  while (delta <= 0) delta += 2 * Math.PI
  while (delta > 2 * Math.PI) delta -= 2 * Math.PI
  const wantShort = seg.span !== 'long'
  const half = Math.abs(delta - Math.PI) <= 1e-7
  const ccw = half ? true : wantShort ? delta < Math.PI : delta > Math.PI
  return centerArcCurve(cx, cy, seg.radius, start, end, ccw)
}

function sagittaArcCurve(seg: ProfileSagittaArcSegLike): Curve2dObj {
  finiteArcNumber(seg.x1, 'x1')
  finiteArcNumber(seg.y1, 'y1')
  finiteArcNumber(seg.x2, 'x2')
  finiteArcNumber(seg.y2, 'y2')
  finiteArcNumber(seg.sagitta, 'sagitta')
  if (Math.abs(seg.sagitta) <= ARC_EPS) arcDegenerate('sagitta must be non-zero')
  const dx = seg.x2 - seg.x1
  const dy = seg.y2 - seg.y1
  const chord = Math.hypot(dx, dy)
  if (!(chord > 1e-12)) arcDegenerate('start point equals end point')
  const h = Math.abs(seg.sagitta)
  const radius = (chord * chord) / (8 * h) + h / 2
  const nx = -dy / chord
  const ny = dx / chord
  const centerOffset = seg.sagitta - Math.sign(seg.sagitta) * radius
  const cx = (seg.x1 + seg.x2) / 2 + centerOffset * nx
  const cy = (seg.y1 + seg.y2) / 2 + centerOffset * ny
  const start = Math.atan2(seg.y1 - cy, seg.x1 - cx)
  const end = Math.atan2(seg.y2 - cy, seg.x2 - cx)
  return centerArcCurve(cx, cy, radius, start, end, seg.sagitta < 0)
}

function tangentArcCurve(seg: ProfileTangentArcSegLike): Curve2dObj {
  finiteArcNumber(seg.x1, 'x1')
  finiteArcNumber(seg.y1, 'y1')
  finiteArcNumber(seg.tx, 'tx')
  finiteArcNumber(seg.ty, 'ty')
  finiteArcNumber(seg.x2, 'x2')
  finiteArcNumber(seg.y2, 'y2')
  const tlen = Math.hypot(seg.tx, seg.ty)
  if (!(tlen > 1e-12)) arcDegenerate('tangent vector must be non-zero')
  const vx = seg.x2 - seg.x1
  const vy = seg.y2 - seg.y1
  if (!(Math.hypot(vx, vy) > 1e-12)) arcDegenerate('start point equals end point')
  const nx = -seg.ty / tlen
  const ny = seg.tx / tlen
  const denom = vx * nx + vy * ny
  if (Math.abs(denom) <= 1e-12 * Math.max(1, Math.hypot(vx, vy))) {
    arcDegenerate('end point lies on the start tangent line; no unique circle')
  }
  const d = (vx * vx + vy * vy) / (2 * denom)
  if (Math.abs(d) <= 1e-12) arcDegenerate('degenerate tangent arc radius')
  const radius = Math.abs(d)
  const cx = seg.x1 + d * nx
  const cy = seg.y1 + d * ny
  const start = Math.atan2(seg.y1 - cy, seg.x1 - cx)
  const end = Math.atan2(seg.y2 - cy, seg.x2 - cx)
  return centerArcCurve(cx, cy, radius, start, end, d > 0)
}

function tangentRadiusArcCurve(seg: ProfileTangentRadiusArcSegLike): Curve2dObj {
  finiteArcNumber(seg.x1, 'x1')
  finiteArcNumber(seg.y1, 'y1')
  finiteArcNumber(seg.tx, 'tx')
  finiteArcNumber(seg.ty, 'ty')
  finiteArcNumber(seg.radius, 'radius')
  finiteArcNumber(seg.sweepAngle, 'sweepAngle')
  if (!(seg.radius > 0)) arcDegenerate(`radius must be > 0, got ${seg.radius}`)
  if (Math.abs(seg.sweepAngle) <= ARC_EPS || Math.abs(seg.sweepAngle) > 2 * Math.PI + ARC_EPS) {
    arcDegenerate(`sweepAngle must satisfy 0 < |sweepAngle| <= 360 degrees, got ${seg.sweepAngle}`)
  }
  const tlen = Math.hypot(seg.tx, seg.ty)
  if (!(tlen > 1e-12)) arcDegenerate('tangent vector must be non-zero')
  const nx = -seg.ty / tlen
  const ny = seg.tx / tlen
  const side = seg.sweepAngle > 0 ? 1 : -1
  const cx = seg.x1 + side * seg.radius * nx
  const cy = seg.y1 + side * seg.radius * ny
  const start = Math.atan2(seg.y1 - cy, seg.x1 - cx)
  const end = start + seg.sweepAngle
  return centerArcCurve(cx, cy, seg.radius, start, end, seg.sweepAngle > 0)
}

/**
 * Convert a single profile segment to the equivalent 2D curve.
 * @param seg - the profile line, arc, spline, or ellipse segment.
 * @returns the equivalent `Curve2dObj` (line, trimmed arc, full circle,
 *   spline, or ellipse — trimmed when the segment carries a parameter range).
 */
export function profileSegToCurve(seg: ProfileSegLike): Curve2dObj {
  if (seg.kind === 'line') return makeLine2d(seg.x1, seg.y1, seg.x2, seg.y2)
  if (seg.kind === 'centerAngleArc') return centerArcCurve(seg.cx, seg.cy, seg.radius, seg.startAngle, seg.endAngle, seg.ccw)
  if (seg.kind === 'centerSweepArc') {
    finiteArcNumber(seg.cx, 'cx')
    finiteArcNumber(seg.cy, 'cy')
    finiteArcNumber(seg.radius, 'radius')
    finiteArcNumber(seg.startAngle, 'startAngle')
    finiteArcNumber(seg.sweepAngle, 'sweepAngle')
    if (Math.abs(seg.sweepAngle) <= ARC_EPS || Math.abs(seg.sweepAngle) > 2 * Math.PI + ARC_EPS) {
      arcDegenerate(`sweepAngle must satisfy 0 < |sweepAngle| <= 360 degrees, got ${seg.sweepAngle}`)
    }
    const end = seg.startAngle + seg.sweepAngle
    return centerArcCurve(seg.cx, seg.cy, seg.radius, seg.startAngle, end, seg.sweepAngle > 0)
  }
  if (seg.kind === 'centerStartEndArc') return centerStartEndArcCurve(seg)
  if (seg.kind === 'threePointArc') return threePointArcCurve(seg)
  if (seg.kind === 'radiusArc') return radiusArcCurve(seg)
  if (seg.kind === 'sagittaArc') return sagittaArcCurve(seg)
  if (seg.kind === 'tangentArc') return tangentArcCurve(seg)
  if (seg.kind === 'tangentRadiusArc') return tangentRadiusArcCurve(seg)
  if (seg.kind === 'arc') {
    // 旧 arc：内部兼容别名，几何完全等价于 centerAngleArc；可选端点只做一致性校验。
    const curve = centerArcCurve(seg.cx, seg.cy, seg.radius, seg.startAngle, seg.endAngle, seg.ccw)
    const tol = 1e-6 * Math.max(1, seg.radius)
    const sx = seg.cx + seg.radius * Math.cos(seg.startAngle)
    const sy = seg.cy + seg.radius * Math.sin(seg.startAngle)
    const ex = seg.cx + seg.radius * Math.cos(seg.endAngle)
    const ey = seg.cy + seg.radius * Math.sin(seg.endAngle)
    for (const [label, actual, expected] of [
      ['x1', seg.x1, sx], ['y1', seg.y1, sy], ['x2', seg.x2, ex], ['y2', seg.y2, ey],
    ] as const) {
      if (actual !== undefined && Math.abs(actual - expected) > tol) {
        throw codedProfileError(
          'E_PROFILE_ARC_INCONSISTENT',
          `legacy arc ${label}=${actual} does not match the endpoint derived from center/angles (${expected})`,
        )
      }
    }
    return curve
  }
  if (seg.kind === 'ellipse') {
    // Phase 3 (G1-7): build a real ellipse curve. Full ellipse (sweep ≈ 2π)
    // is untrimmed; arc-of-ellipse is trimmed to [startAngle, endAngle].
    const curve = makeEllipse2d(
      seg.cx, seg.cy, seg.majorRadius, seg.minorRadius,
      Math.cos(seg.angleXU), Math.sin(seg.angleXU), true,
    )
    const sweep = seg.endAngle - seg.startAngle
    // Full ellipse: no trim needed.
    if (Math.abs(sweep - 2 * Math.PI) < 1e-9 || Math.abs(sweep + 2 * Math.PI) < 1e-9) return curve
    return trimCurve(curve, seg.startAngle, seg.endAngle)
  }
  if (seg.kind === 'hyperbola') {
    // Phase 5 (G1-1): build a real hyperbola curve, trimmed to [startParam, endParam].
    const curve = makeHyperbola2d(
      seg.cx, seg.cy, seg.majorRadius, seg.minorRadius,
      Math.cos(seg.angleXU), Math.sin(seg.angleXU), true,
    )
    return trimCurve(curve, seg.startParam, seg.endParam)
  }
  if (seg.kind === 'parabola') {
    // Phase 5 (G1-1): build a real parabola curve, trimmed to [startParam, endParam].
    const curve = makeParabola2d(
      seg.vx, seg.vy, seg.focal,
      Math.cos(seg.angleXU), Math.sin(seg.angleXU), true,
    )
    return trimCurve(curve, seg.startParam, seg.endParam)
  }
  if (seg.kind === 'spline') {
    const poles: [number, number][] = []
    for (let i = 0; i + 1 < seg.poles.length; i += 2) poles.push([seg.poles[i]!, seg.poles[i + 1]!])
    // 单段三次钳制样条（4 极点 / degree 3 / knots=[0,1] / mults=[4,4] / 非周期 /
    // 非有理 / 无修剪）**就是**一条三次 Bézier。按 Bézier 发射，让 `blueprintToWire`
    // 走 `makeBezierEdge` 构造**真实曲线边**（而非把整条 B 样条采样成 32 段折线）——
    // 这对「用样条曲线拟合、不要一堆三角形」的建模至关重要：截面成为真曲线，
    // 顶点数 ≈ 段数（而非 32×段数）。多段/高次/有理性样条仍走下面的通用 B 样条路径。
    if (
      seg.degree === 3 &&
      poles.length === 4 &&
      seg.periodic !== true &&
      seg.weights === undefined &&
      seg.knots.length === 2 && seg.knots[0] === 0 && seg.knots[1] === 1 &&
      seg.multiplicities.length === 2 && seg.multiplicities[0] === 4 && seg.multiplicities[1] === 4 &&
      seg.first === undefined && seg.last === undefined
    ) {
      return makeBezier2d(poles)
    }
    const curve = makeBSpline2d(poles, seg.knots, seg.multiplicities, seg.degree, !!seg.periodic, seg.weights)
    // The trim is expressed on the basis curve's own parameter axis, which is
    // exactly `TrimmedCurve2d`'s contract — so it survives to the lift, where
    // the kernel splits the rebuilt edge instead of us re-deriving the poles.
    return seg.first !== undefined && seg.last !== undefined ? trimCurve(curve, seg.first, seg.last) : curve
  }
  return makeLine2d(0, 0, 0, 0)
}