/**
 * brep/projection/types — kernel-neutral 2D view-projection curve model.
 *
 * A 2D view projection keeps the kernel's native curve types: OCCT HLR returns
 * exact 2D curves (line / circle / ellipse / Bezier / BSpline) and SMLib HCR
 * returns exact 3D curves trimmed in model orientation that are projected onto
 * the view plane in the smlib-wasm facade. Only the final SVG export step may
 * approximate curves that SVG cannot represent (rational or high-degree
 * splines, hyperbola, parabola, offset), see `./svg`.
 *
 * Coordinates: view-plane coordinates (u, v) in mm, where u = xAxis (screen
 * right) and v = normalize(direction × xAxis) (screen up); angles are radians
 * counter-clockwise; parameters stay in the curve's own natural parameter
 * range [first, last].
 */

/** Visibility class of a projected curve. */
export type Visibility = 'visible' | 'hidden'

/**
 * Edge category of a projected curve. Only OCCT HLR can report it (the six
 * HLRBRep_HLRToShape groups); SMLib HCR only knows visible / hidden.
 */
export type CurveCategory = 'sharp' | 'smooth' | 'outline'

/** Kind of a projected 2D curve. */
export type ProjectedCurveKind =
  | 'line'
  | 'circle'
  | 'ellipse'
  | 'bezier'
  | 'bspline'
  | 'hyperbola'
  | 'parabola'
  | 'offset'

/** Shared fields of every projected curve. */
export interface ProjectedCurve2DBase {
  readonly visibility: Visibility
  /** OCCT only; absent on SMLib output. */
  readonly category?: CurveCategory
}

/** 2D line segment. */
export interface ProjectedLine2D extends ProjectedCurve2DBase {
  readonly kind: 'line'
  readonly start: readonly [number, number]
  readonly end: readonly [number, number]
}

/**
 * 2D circular arc (counter-clockwise, `startAngle < endAngle`).
 * `P(t) = center + radius * (cos t, sin t)`. A full circle has
 * `endAngle - startAngle === 2π`.
 */
export interface ProjectedCircle2D extends ProjectedCurve2DBase {
  readonly kind: 'circle'
  readonly center: readonly [number, number]
  readonly radius: number
  readonly startAngle: number
  readonly endAngle: number
}

/**
 * 2D ellipse arc (counter-clockwise):
 * `P(t) = center + majorRadius*cos(t)*eMaj + minorRadius*sin(t)*eMin`,
 * `eMaj = (cos majorAxisAngle, sin majorAxisAngle)`, `eMin = rot90ccw(eMaj)`.
 */
export interface ProjectedEllipse2D extends ProjectedCurve2DBase {
  readonly kind: 'ellipse'
  readonly center: readonly [number, number]
  readonly majorRadius: number
  readonly minorRadius: number
  readonly majorAxisAngle: number
  readonly startParam: number
  readonly endParam: number
}

/** 2D polynomial or rational Bezier curve; domain is [first, last]. */
export interface ProjectedBezier2D extends ProjectedCurve2DBase {
  readonly kind: 'bezier'
  readonly degree: number
  readonly poles: readonly (readonly [number, number])[]
  readonly weights?: readonly number[]
  readonly first: number
  readonly last: number
}

/** 2D NURBS curve (`knots` distinct, `multiplicities` parallel). */
export interface ProjectedBSpline2D extends ProjectedCurve2DBase {
  readonly kind: 'bspline'
  readonly degree: number
  readonly rational: boolean
  readonly periodic: boolean
  readonly knots: readonly number[]
  readonly multiplicities: readonly number[]
  readonly poles: readonly (readonly [number, number])[]
  readonly weights?: readonly number[]
  readonly first: number
  readonly last: number
}

/**
 * 2D hyperbola branch arc:
 * `P(t) = center + a*cosh(t)*eMaj + b*sinh(t)*eMin` (same frame as ellipse).
 */
export interface ProjectedHyperbola2D extends ProjectedCurve2DBase {
  readonly kind: 'hyperbola'
  readonly center: readonly [number, number]
  readonly axisAngle: number
  readonly a: number
  readonly b: number
  readonly startParam: number
  readonly endParam: number
}

/**
 * 2D parabola arc:
 * `P(t) = vertex + (t^2 / (2p)) * eAxis + t * ePerp` with `eAxis` at
 * `axisAngle` and `ePerp = rot90ccw(eAxis)`; `p = 2 * focal`.
 */
export interface ProjectedParabola2D extends ProjectedCurve2DBase {
  readonly kind: 'parabola'
  readonly vertex: readonly [number, number]
  readonly axisAngle: number
  readonly focal: number
  readonly startParam: number
  readonly endParam: number
}

/** 2D offset of an analytic base curve (SMLib SmOffsetCurve family). */
export interface ProjectedOffset2D extends ProjectedCurve2DBase {
  readonly kind: 'offset'
  readonly base: ProjectedLine2D | ProjectedCircle2D | ProjectedEllipse2D
  readonly distance: number
  readonly first: number
  readonly last: number
}

/** Any projected 2D curve. */
export type ProjectedCurve2D =
  | ProjectedLine2D
  | ProjectedCircle2D
  | ProjectedEllipse2D
  | ProjectedBezier2D
  | ProjectedBSpline2D
  | ProjectedHyperbola2D
  | ProjectedParabola2D
  | ProjectedOffset2D

/** Camera frame of a projection (`direction` points toward the viewer). */
export interface ProjectionFrame {
  readonly origin: readonly [number, number, number]
  readonly direction: readonly [number, number, number]
  readonly xAxis: readonly [number, number, number]
}

/** A full 2D view projection: typed curves + exact bounding box. */
export interface ProjectedViewCurves {
  readonly frame: ProjectionFrame
  /** `[minU, minV, maxU, maxV]`, or null when there are no curves. */
  readonly bbox: readonly [number, number, number, number] | null
  readonly curves: readonly ProjectedCurve2D[]
}
