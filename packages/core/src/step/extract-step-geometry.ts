/**
 * Geometry extraction over a parsed STEP text model.
 *
 * Turns the entity soup into the pieces a chat model can reason about: 3D points,
 * parametric (2D) points, curves with their `SURFACE_CURVE`/`SEAM_CURVE` provenance,
 * faces with their bound edge loops, solids, units and the radius vocabulary.
 *
 * No kernel, no platform imports. Reference walking is cycle-safe: a reference is
 * treated as a cycle only when it repeats on the CURRENT path, so diamond
 * references (one point used by many edges) stay legal.
 */

import type { StepValue } from './p21-parser'
import type { StepDiagnostic, StepEntity } from './p21-parser'
import { readStepUnits } from './parse-step-text'
import type { StepTextModel, StepUnitRef } from './parse-step-text'

/** Declared unit, e.g. `{ name: 'METRE', prefix: 'MILLI' }`; declared in `parse-step-text`. */
export type { StepUnitRef }

/** A resolved curve; `surfaceCurveRef` records the wrapper it came through. */
export interface StepCurveInfo {
  id: number
  kind: 'line' | 'circle' | 'ellipse' | 'b-spline' | 'other'
  /** Referenced entity ids (points / placements) in source order. */
  pointRefs: number[]
  /** Wrapper (`SURFACE_CURVE` / `SEAM_CURVE`) id, when the curve was wrapped. */
  surfaceCurveRef?: number
  radius?: number
}

/** A face with its analytic surface kind and bound edge ids. */
export interface StepFaceInfo {
  id: number
  kind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'other'
  surfaceRef?: number
  edgeRefs: number[]
}

/** Structured geometry view of a STEP text. */
export interface StepGeometryIndex {
  units: StepUnitRef[]
  /** 3D `CARTESIAN_POINT` coordinates. */
  points3D: ReadonlyMap<number, readonly [number, number, number]>
  /** `PCURVE` id -> the 2D points reachable from it (parametric space). */
  parametricPoints: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>
  curves: ReadonlyMap<number, StepCurveInfo>
  faces: ReadonlyMap<number, StepFaceInfo>
  solids: readonly number[]
  /** Circle / cylinder / cone / sphere / torus radii, ascending and deduped. */
  radii: readonly number[]
  diagnostics: StepDiagnostic[]
}

const SURFACE_KIND: Record<string, StepFaceInfo['kind']> = {
  PLANE: 'plane',
  CYLINDRICAL_SURFACE: 'cylinder',
  CONICAL_SURFACE: 'cone',
  SPHERICAL_SURFACE: 'sphere',
  TOROIDAL_SURFACE: 'torus',
}

const CURVE_KIND: Record<string, StepCurveInfo['kind']> = {
  LINE: 'line',
  CIRCLE: 'circle',
  ELLIPSE: 'ellipse',
  B_SPLINE_CURVE_WITH_KNOTS: 'b-spline',
}

/** Collect direct `ref` values of a parameter list (one level). */
function refsOf(params: StepValue[]): number[] {
  const out: number[] = []
  const walk = (value: StepValue): void => {
    if (value.kind === 'ref') out.push(value.id)
    else if (value.kind === 'list') value.items.forEach(walk)
    else if (value.kind === 'typed') value.items.forEach(walk)
  }
  params.forEach(walk)
  return out
}

/** First `ref` value found, or undefined. */
function firstRef(params: StepValue[]): number | undefined {
  for (const value of params) {
    if (value.kind === 'ref') return value.id
    if (value.kind === 'list' || value.kind === 'typed') {
      const nested = firstRef(value.items)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Extract the geometry index from a parsed model.
 *
 * @param model - Result of `parseStepText` / `parseStepBuffer`.
 * @returns Points, curves, faces, solids, units, radii and diagnostics.
 */
export function extractStepGeometry(model: StepTextModel): StepGeometryIndex {
  const diagnostics: StepDiagnostic[] = []
  const seenDiagnostics = new Set<string>()
  const report = (diag: StepDiagnostic): void => {
    const key = `${diag.code}|${diag.message}|${diag.entityId ?? ''}`
    if (seenDiagnostics.has(key) || diagnostics.length >= 200) return
    seenDiagnostics.add(key)
    diagnostics.push(diag)
  }

  const get = (id: number): StepEntity | undefined => model.entities.get(id)
  const missing = (from: number, ref: number): void => {
    report({ code: 'E_STEP_MISSING_REF', message: `entity #${from} references missing #${ref}`, entityId: from })
  }

  const points3D = new Map<number, readonly [number, number, number]>()
  const points2D = new Map<number, readonly [number, number]>()
  for (const entity of model.entities.values()) {
    if (entity.type !== 'CARTESIAN_POINT') continue
    const coords = entity.params[1]
    if (coords?.kind !== 'list') continue
    const nums = coords.items.map((v) => (v.kind === 'number' ? v.value : Number.NaN))
    if (nums.some((n) => !Number.isFinite(n))) continue
    if (nums.length === 3) points3D.set(entity.id, [nums[0], nums[1], nums[2]])
    else if (nums.length === 2) points2D.set(entity.id, [nums[0], nums[1]])
  }

  const curves = new Map<number, StepCurveInfo>()
  const addCurve = (id: number, wrapper?: number, path: Set<number> = new Set()): StepCurveInfo | undefined => {
    const existing = curves.get(id)
    if (existing) {
      if (wrapper !== undefined && existing.surfaceCurveRef === undefined) existing.surfaceCurveRef = wrapper
      return existing
    }
    if (path.has(id)) {
      report({ code: 'E_STEP_SYNTAX', message: `cyclic curve reference at #${id}`, entityId: id })
      return undefined
    }
    const entity = get(id)
    if (!entity) {
      missing(wrapper ?? id, id)
      return undefined
    }
    if (entity.type === 'SURFACE_CURVE' || entity.type === 'SEAM_CURVE') {
      // SURFACE_CURVE(name, curve_3d, associated_geometry, master_representation):
      // the 3D curve is the second parameter; 2D pcurves stay associated only.
      const inner = entity.params[1]
      const innerId = inner?.kind === 'ref' ? inner.id : undefined
      if (innerId === undefined) {
        report({ code: 'E_STEP_UNSUPPORTED_ENTITY', message: `${entity.type} #${id} has no 3D curve reference`, entityId: id })
        return undefined
      }
      const nextPath = new Set(path)
      nextPath.add(id)
      const info = addCurve(innerId, id, nextPath)
      if (info) curves.set(id, { ...info, id, surfaceCurveRef: id })
      return info
    }
    const kind = CURVE_KIND[entity.type]
    if (!kind) {
      report({ code: 'E_STEP_UNSUPPORTED_ENTITY', message: `unsupported curve type ${entity.type} at #${id}`, entityId: id })
      curves.set(id, { id, kind: 'other', pointRefs: refsOf(entity.params), ...(wrapper === undefined ? {} : { surfaceCurveRef: wrapper }) })
      return curves.get(id)
    }
    const radiusParam = kind === 'circle' ? entity.params[2] : undefined
    const info: StepCurveInfo = {
      id,
      kind,
      pointRefs: refsOf(entity.params),
      ...(radiusParam?.kind === 'number' ? { radius: radiusParam.value } : {}),
      ...(wrapper === undefined ? {} : { surfaceCurveRef: wrapper }),
    }
    curves.set(id, info)
    return info
  }
  for (const entity of model.entities.values()) {
    if (CURVE_KIND[entity.type] || entity.type === 'SURFACE_CURVE' || entity.type === 'SEAM_CURVE') addCurve(entity.id)
  }

  /** Edges under one `FACE_BOUND` (`FACE_OUTER_BOUND` is the same shape). */
  const edgesOfBound = (boundId: number, owner: number): number[] => {
    const bound = get(boundId)
    if (!bound) {
      missing(owner, boundId)
      return []
    }
    const loopId = bound.params[1]
    const loop = loopId?.kind === 'ref' ? get(loopId.id) : undefined
    if (!loop) {
      if (loopId?.kind === 'ref') missing(boundId, loopId.id)
      return []
    }
    const edgeIds = refsOf(loop.params)
    const out: number[] = []
    for (const edgeId of edgeIds) {
      const edge = get(edgeId)
      if (!edge) {
        missing(loop.id, edgeId)
        continue
      }
      if (edge.type === 'ORIENTED_EDGE') {
        const target = firstRef(edge.params)
        if (target === undefined) continue
        if (!get(target)) missing(edge.id, target)
        out.push(target)
      } else if (edge.type === 'EDGE_CURVE') {
        out.push(edge.id)
      }
    }
    return out
  }

  const faces = new Map<number, StepFaceInfo>()
  for (const entity of model.entities.values()) {
    if (entity.type !== 'ADVANCED_FACE') continue
    const bounds = entity.params[1]
    const surfaceId = entity.params[2]
    const surfaceRef = surfaceId?.kind === 'ref' ? surfaceId.id : undefined
    const surface = surfaceRef === undefined ? undefined : get(surfaceRef)
    let kind: StepFaceInfo['kind'] = 'other'
    if (surface) {
      const mapped = SURFACE_KIND[surface.type]
      if (mapped) kind = mapped
      else {
        report({ code: 'E_STEP_UNSUPPORTED_ENTITY', message: `unsupported surface type ${surface.type} at #${surface.id}`, entityId: surface.id })
      }
    } else if (surfaceRef !== undefined) {
      missing(entity.id, surfaceRef)
    }
    const edgeRefs: number[] = []
    if (bounds?.kind === 'list') {
      for (const boundRef of bounds.items) {
        if (boundRef.kind !== 'ref') continue
        edgeRefs.push(...edgesOfBound(boundRef.id, entity.id))
      }
    }
    faces.set(entity.id, { id: entity.id, kind, ...(surfaceRef === undefined ? {} : { surfaceRef }), edgeRefs })
  }

  const solids: number[] = []
  for (const entity of model.entities.values()) {
    if (entity.type === 'MANIFOLD_SOLID_BREP') solids.push(entity.id)
  }

  const units: StepUnitRef[] = readStepUnits(model)

  const radii = new Set<number>()
  const pushRadius = (value: StepValue | undefined): void => {
    if (value?.kind === 'number' && Number.isFinite(value.value) && value.value > 0) radii.add(Number(value.value.toFixed(6)))
  }
  for (const entity of model.entities.values()) {
    switch (entity.type) {
      // TYPE(name, position, radius): radius is the THIRD parameter.
      case 'CIRCLE':
      case 'CYLINDRICAL_SURFACE':
      case 'CONICAL_SURFACE':
      case 'SPHERICAL_SURFACE':
        pushRadius(entity.params[2])
        break
      case 'TOROIDAL_SURFACE':
        pushRadius(entity.params[2])
        pushRadius(entity.params[3])
        break
      default:
        break
    }
  }

  const parametricPoints = new Map<number, Array<readonly [number, number]>>()
  for (const entity of model.entities.values()) {
    if (entity.type !== 'PCURVE') continue
    const collected: Array<readonly [number, number]> = []
    const path = new Set<number>([entity.id])
    const walk = (value: StepValue, depth: number): void => {
      if (depth > 8) return
      if (value.kind === 'ref') {
        if (path.has(value.id)) return
        const target = get(value.id)
        if (!target) {
          missing(entity.id, value.id)
          return
        }
        const point = points2D.get(value.id)
        if (point) {
          collected.push(point)
          return
        }
        path.add(value.id)
        target.params.forEach((p: StepValue) => walk(p, depth + 1))
        path.delete(value.id)
        return
      }
      if (value.kind === 'list' || value.kind === 'typed') value.items.forEach((item) => walk(item, depth + 1))
    }
    entity.params.forEach((p) => walk(p, 0))
    if (collected.length > 0) parametricPoints.set(entity.id, collected)
  }

  return {
    units,
    points3D,
    parametricPoints,
    curves,
    faces,
    solids,
    radii: [...radii].sort((a, b) => a - b),
    diagnostics,
  }
}
