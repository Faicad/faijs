/**
 * 2D section STEP parsing: `GEOMETRIC_CURVE_SET` / `TRIMMED_CURVE` curves.
 *
 * TypeScript port of `stepgeom.py`'s `extract_trimmed_curves` (pure text, no kernel).
 * Faijs 2D section exports write line/circle geometry as `TRIMMED_CURVE` inside a
 * `GEOMETRIC_CURVE_SET`; only LINE and CIRCLE bases are supported — any other basis
 * is skipped with an `unsupported-basis:<TYPE>` warning (never silently kept).
 *
 * Coordinates are local = world + `origin`.
 */

import type { StepEntity, StepValue } from './p21-parser'
import {
  buildStepGeomIndex,
  stepBasisInPlane,
  stepModelOf,
  stepNumbersOf,
  stepRefsOf,
} from './step-geom'
import type { StepGeometryInput, StepGeomIndex, StepVec3 } from './step-geom'

/** A trimmed line segment. */
export interface TrimmedCurveLine {
  kind: 'line'
  start: StepVec3
  end: StepVec3
}

/** A trimmed circular arc (angles in degrees, `startAngle` -> `endAngle` in `ccw` sense). */
export interface TrimmedCurveArc {
  kind: 'arc'
  center: StepVec3
  normal: StepVec3
  radius: number
  start: StepVec3
  end: StepVec3
  startAngle: number
  endAngle: number
  /** Radian equivalents alongside the degree output fields. */
  startAngleRad: number
  endAngleRad: number
  ccw: boolean
}

/** One parsed 2D curve. */
export type TrimmedCurveEntry = TrimmedCurveLine | TrimmedCurveArc

/** Result of `extractStepTrimmedCurves`. */
export interface TrimmedCurvesResult {
  curves: TrimmedCurveEntry[]
  warnings: string[]
}

function addVec(a: StepVec3, b: StepVec3): StepVec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function normVec(v: StepVec3): StepVec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / len, v[1] / len, v[2] / len]
}

function dotVec(a: StepVec3, b: StepVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** First typed value named `PARAMETER_VALUE` inside a value tree. */
function findParameterValue(value: StepValue | undefined): number | undefined {
  if (!value) return undefined
  if (value.kind === 'typed' && value.name === 'PARAMETER_VALUE') {
    const nums = stepNumbersOf({ kind: 'list', items: value.items })
    return nums[0]
  }
  if (value.kind === 'list' || value.kind === 'typed') {
    for (const item of value.items) {
      const found = findParameterValue(item)
      if (found !== undefined) return found
    }
  }
  return undefined
}

type TrimValue = { kind: 'point'; value: StepVec3 } | { kind: 'param'; value: number }

/**
 * Resolve a TRIMMED_CURVE trim argument (`_trim_value`): a referenced point wins,
 * then a referenced/inline `PARAMETER_VALUE`, then a single bare number.
 */
function resolveTrimValue(
  trim: StepValue | undefined,
  index: StepGeomIndex,
  origin: StepVec3,
): TrimValue | null {
  if (!trim) return null
  for (const rid of stepRefsOf(trim)) {
    const point = index.points.get(rid)
    if (point) return { kind: 'point', value: addVec(point, origin) }
    const entity = index.model.entities.get(rid)
    if (entity?.type === 'PARAMETER_VALUE') {
      const nums = stepNumbersOf({ kind: 'list', items: entity.params })
      if (nums.length > 0) return { kind: 'param', value: nums[0]! }
    }
  }
  const inline = findParameterValue(trim)
  if (inline !== undefined) return { kind: 'param', value: inline }
  const bare = stepNumbersOf(trim)
  if (bare.length === 1) return { kind: 'param', value: bare[0]! }
  return null
}

/** `_line_dir` over a LINE's direction ref: returns (direction, magnitude). */
function lineDirection(index: StepGeomIndex, directionRef: number | undefined): { dir: StepVec3; mag: number } {
  if (directionRef === undefined) return { dir: [1, 0, 0], mag: 1 }
  const entity = index.model.entities.get(directionRef)
  if (entity?.type === 'VECTOR') {
    const vector = index.vectors.get(directionRef)
    const dir = vector?.directionRef === undefined ? undefined : index.dirs.get(vector.directionRef)
    return { dir: dir ?? [1, 0, 0], mag: vector?.magnitude ?? 1 }
  }
  const dir = index.dirs.get(directionRef)
  return { dir: dir ?? [1, 0, 0], mag: 1 }
}

interface CircleBasis {
  center: StepVec3 | null
  normal: StepVec3
  u: StepVec3
  v: StepVec3
  radius: number
}

/** `_circle_basis`: CIRCLE(name, placement, radius) -> center / frame / radius. */
function circleBasisOf(index: StepGeomIndex, entity: StepEntity): CircleBasis | null {
  const refs = stepRefsOf({ kind: 'list', items: entity.params.slice(1) })
  let center = refs[0] === undefined ? undefined : index.points.get(refs[0])
  const placementId = refs[refs.length - 1]
  let axis: StepVec3 = [0, 0, 1]
  let refDir: StepVec3 | undefined
  const placement = placementId === undefined ? undefined : index.placements.get(placementId)
  if (placement) {
    if (!center && placement.originRef !== undefined) center = index.points.get(placement.originRef)
    if (placement.axisRef !== undefined) {
      const dir = index.dirs.get(placement.axisRef)
      if (dir) axis = dir
    }
    if (placement.refDirectionRef !== undefined) refDir = index.dirs.get(placement.refDirectionRef)
  }
  const numbers = stepNumbersOf({ kind: 'list', items: entity.params })
  if (numbers.length === 0) return null
  const radius = numbers[numbers.length - 1]!
  const basis = stepBasisInPlane(axis, refDir)
  return { center: center ?? null, normal: basis.n, u: basis.u, v: basis.v, radius }
}

function angleDeg(p: StepVec3, center: StepVec3, u: StepVec3, v: StepVec3): number {
  const d: StepVec3 = [p[0] - center[0], p[1] - center[1], p[2] - center[2]]
  const rad = Math.atan2(dotVec(d, v), dotVec(d, u))
  return rad * (180 / Math.PI)
}

function curveFromTrimmed(
  index: StepGeomIndex,
  curveId: number,
  origin: StepVec3,
  warnings: string[],
): TrimmedCurveEntry | null {
  const entity = index.model.entities.get(curveId)
  const type = entity?.type ?? '?'
  if (entity && type === 'LINE') {
    const refs = stepRefsOf({ kind: 'list', items: entity.params.slice(1) })
    const point = refs[0] === undefined ? undefined : index.points.get(refs[0])
    const base = point ? addVec(point, origin) : ([0, 0, 0] as StepVec3)
    const { dir, mag } = lineDirection(index, refs[1])
    const unit = normVec(dir)
    const end: StepVec3 = [base[0] + unit[0] * mag, base[1] + unit[1] * mag, base[2] + unit[2] * mag]
    return { kind: 'line', start: base, end }
  }
  if (entity && type === 'CIRCLE') {
    const basis = circleBasisOf(index, entity)
    if (!basis || !basis.center) {
      warnings.push('missing-circle-center')
      return null
    }
    const c = addVec(basis.center, origin)
    const p: StepVec3 = [
      c[0] + basis.radius * basis.u[0],
      c[1] + basis.radius * basis.u[1],
      c[2] + basis.radius * basis.u[2],
    ]
    return {
      kind: 'arc',
      center: c,
      normal: basis.normal,
      radius: basis.radius,
      start: p,
      end: p,
      startAngle: 0,
      endAngle: 360,
      startAngleRad: 0,
      endAngleRad: Math.PI * 2,
      ccw: true,
    }
  }
  warnings.push(`unsupported-basis:${type}`)
  return null
}

function curveFromTrimmedCurve(
  index: StepGeomIndex,
  curveId: number,
  origin: StepVec3,
  warnings: string[],
): TrimmedCurveEntry | null {
  const entity = index.model.entities.get(curveId)
  if (!entity || entity.type !== 'TRIMMED_CURVE') {
    return curveFromTrimmed(index, curveId, origin, warnings)
  }
  const basisRef = entity.params[1]
  const basisId =
    basisRef?.kind === 'ref'
      ? basisRef.id
      : basisRef === undefined
        ? undefined
        : (stepRefsOf(basisRef)[0] ?? undefined)
  if (basisId === undefined) {
    warnings.push('trimmed-missing-basis')
    return null
  }
  const basis = index.model.entities.get(basisId)
  const trimArgs = entity.params.slice(2).filter((p) => p.kind === 'list')
  if (trimArgs.length < 2) {
    warnings.push('trimmed-missing-trims')
    return null
  }
  const v1 = resolveTrimValue(trimArgs[0], index, origin)
  const v2 = resolveTrimValue(trimArgs[1], index, origin)
  if (!v1 || !v2) {
    warnings.push('trimmed-unresolved-trim')
    return null
  }
  const senseParam = entity.params[4]
  const sameSense = !(senseParam?.kind === 'enum' && senseParam.value === 'F')
  const basisType = basis?.type ?? '?'
  if (basis && basisType === 'LINE') {
    const refs = stepRefsOf({ kind: 'list', items: basis.params.slice(1) })
    const point = refs[0] === undefined ? undefined : index.points.get(refs[0])
    const base = point ? addVec(point, origin) : ([0, 0, 0] as StepVec3)
    const { dir, mag } = lineDirection(index, refs[1])
    const unit = normVec(dir)
    const linePoint = (value: TrimValue): StepVec3 => {
      if (value.kind === 'point') return value.value
      return [
        base[0] + unit[0] * value.value * mag,
        base[1] + unit[1] * value.value * mag,
        base[2] + unit[2] * value.value * mag,
      ]
    }
    return { kind: 'line', start: linePoint(v1), end: linePoint(v2) }
  }
  if (basis && basisType === 'CIRCLE') {
    const frame = circleBasisOf(index, basis)
    if (!frame || !frame.center) {
      warnings.push('missing-circle-center')
      return null
    }
    const c = addVec(frame.center, origin)
    const circlePoint = (value: TrimValue): StepVec3 => {
      if (value.kind === 'point') return value.value
      const a = value.value
      const ca = Math.cos(a) * frame.radius
      const sa = Math.sin(a) * frame.radius
      return [
        c[0] + ca * frame.u[0] + sa * frame.v[0],
        c[1] + ca * frame.u[1] + sa * frame.v[1],
        c[2] + ca * frame.u[2] + sa * frame.v[2],
      ]
    }
    const p1 = circlePoint(v1)
    const p2 = circlePoint(v2)
    return {
      kind: 'arc',
      center: c,
      normal: frame.normal,
      radius: frame.radius,
      start: p1,
      end: p2,
      startAngle: angleDeg(p1, c, frame.u, frame.v),
      endAngle: angleDeg(p2, c, frame.u, frame.v),
      startAngleRad: angleDeg(p1, c, frame.u, frame.v) * (Math.PI / 180),
      endAngleRad: angleDeg(p2, c, frame.u, frame.v) * (Math.PI / 180),
      ccw: sameSense,
    }
  }
  warnings.push(`unsupported-basis:${basisType}`)
  return null
}

/**
 * Extract the 2D curves inside `GEOMETRIC_CURVE_SET` / `GEOMETRIC_SET` containers.
 *
 * @param input - STEP text, bytes or a parsed model.
 * @param opts.origin - Local origin offset `local = world + origin` (default `[0, 0, 0]`).
 * @returns Curves in container visit order plus warning strings.
 */
export function extractStepTrimmedCurves(
  input: StepGeometryInput,
  opts: { origin?: StepVec3 } = {},
): TrimmedCurvesResult {
  const model = stepModelOf(input)
  const index = buildStepGeomIndex(model)
  const origin = opts.origin ?? [0, 0, 0]
  const warnings: string[] = []
  const curves: TrimmedCurveEntry[] = []

  const roots: number[] = []
  let hasEdgeCurve = false
  for (const entity of model.entities.values()) {
    if (entity.type === 'GEOMETRIC_CURVE_SET' || entity.type === 'GEOMETRIC_SET') roots.push(entity.id)
    if (entity.type === 'EDGE_CURVE') hasEdgeCurve = true
  }
  if (roots.length === 0) {
    if (!hasEdgeCurve) warnings.push('no-geometric-curve-set')
    return { curves, warnings }
  }

  const seen = new Set<number>()
  const containersVisited = new Set<number>()
  const visitContainer = (containerId: number): void => {
    if (containersVisited.has(containerId)) return
    containersVisited.add(containerId)
    const entity = model.entities.get(containerId)
    if (!entity) return
    for (const refId of stepRefsOf({ kind: 'list', items: entity.params })) {
      if (seen.has(refId)) continue
      seen.add(refId)
      const target = model.entities.get(refId)
      if (!target) continue
      if (target.type === 'GEOMETRIC_SET' || target.type === 'GEOMETRIC_CURVE_SET') {
        visitContainer(refId)
      } else if (target.type === 'TRIMMED_CURVE') {
        const curve = curveFromTrimmedCurve(index, refId, origin, warnings)
        if (curve) curves.push(curve)
      } else if (target.type === 'LINE' || target.type === 'CIRCLE') {
        const curve = curveFromTrimmed(index, refId, origin, warnings)
        if (curve) curves.push(curve)
      }
    }
  }
  for (const rootId of roots) visitContainer(rootId)
  return { curves, warnings }
}