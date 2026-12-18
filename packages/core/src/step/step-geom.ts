/**
 * B-Rep geometry queries over a parsed STEP text model (P layer: pure text, no kernel).
 *
 * TypeScript port of the faijs-step `stepgeom.py` query layer: the parsed entity
 * soup is indexed into points / directions / placements / curves / edges / loops /
 * faces / surfaces, then queried for face planes, cap faces (prismatic end caps),
 * cylinder radius vocabulary and the geometry summary.
 *
 * Conventions mirrored from the Python tools so oracle fixtures compare directly:
 * - local coordinates = world + `origin` (default `[0, 0, 0]`);
 * - cap / plane normals are normalized, face orientation (`.T.` / `.F.`) flips them;
 * - circles are discretized with `samples` segments per full turn (default 128).
 *
 * All returned objects are plain JSON-serializable data (no `Map`, no TypedArray)
 * so callers can post them across workers or feed AI tools directly.
 */

import type { StepEntity, StepValue } from './p21-parser'
import { parseStepBuffer, parseStepText, readStepUnits } from './parse-step-text'
import type { StepTextModel, StepUnitRef } from './parse-step-text'

/** 3D vector / point as a plain tuple. */
export type StepVec3 = [number, number, number]

/** 2D point in the section plane. */
export type StepVec2 = [number, number]

/** Input accepted by every P-layer geometry entry point. */
export type StepGeometryInput = string | ArrayBuffer | Uint8Array | StepTextModel

/** Principal axis accepted by cap / cylinder queries. */
export type StepAxis = 'x' | 'y' | 'z'

/** Main-axis index and the two in-section components (same table as `stepgeom.AXES`). */
export const STEP_AXES: Record<StepAxis, { ai: number; iu: number; iv: number }> = {
  x: { ai: 0, iu: 1, iv: 2 },
  y: { ai: 1, iu: 0, iv: 2 },
  z: { ai: 2, iu: 0, iv: 1 },
}

/** `AXIS2_PLACEMENT_3D` raw reference ids. */
export interface StepAxisPlacementRefs {
  originRef?: number
  axisRef?: number
  refDirectionRef?: number
}

/** Resolved curve for an edge: LINE is kept analytic, everything else stays `other`. */
export type StepGeomCurveEntry =
  | { kind: 'line'; entityType: 'LINE'; pointRef?: number; directionRef?: number }
  | { kind: 'circle'; entityType: 'CIRCLE'; placementRef?: number; radius?: number }
  | { kind: 'other'; entityType: string; pointRefs: number[] }

/** Surface entity with its analytic parameters (kind names match the STEP types). */
export interface StepGeomSurfaceEntry {
  id: number
  /** STEP entity type, e.g. `PLANE`, `CYLINDRICAL_SURFACE`. */
  entityType: string
  kind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'other'
  placementRef?: number
  radius?: number
  semiAngle?: number
  majorRadius?: number
  minorRadius?: number
}

/** Raw face record (bounds in file order, `.T.`/`.F.` orientation flag). */
export interface StepGeomFaceEntry {
  id: number
  surfaceRef?: number
  boundRefs: number[]
  orientation: boolean
}

/** Indexed view over a parsed STEP model used by the geometry queries. */
export interface StepGeomIndex {
  model: StepTextModel
  points: ReadonlyMap<number, StepVec3>
  /** Vertex ids and raw 3D point ids -> `CARTESIAN_POINT` id. */
  vertexPoint: ReadonlyMap<number, number>
  dirs: ReadonlyMap<number, StepVec3>
  placements: ReadonlyMap<number, StepAxisPlacementRefs>
  vectors: ReadonlyMap<number, { directionRef?: number; magnitude: number }>
  /** Keyed by both bare curve ids (`LINE`/`CIRCLE`) and `SURFACE_CURVE`/`SEAM_CURVE` wrappers. */
  curves: ReadonlyMap<number, StepGeomCurveEntry>
  edges: ReadonlyMap<number, { v1?: number; v2?: number; curveRef?: number }>
  orientedEdges: ReadonlyMap<number, { edgeRef?: number; orientation: boolean }>
  loops: ReadonlyMap<number, number[]>
  bounds: ReadonlyMap<number, { loopRef?: number; kind: 'outer' | 'inner' }>
  surfaces: ReadonlyMap<number, StepGeomSurfaceEntry>
  faces: readonly StepGeomFaceEntry[]
}

/** Result of `stepFacePlane` (local frame; normal is NOT flipped by face orientation). */
export interface StepFacePlane {
  origin: StepVec3
  normal: StepVec3
  u: StepVec3
  v: StepVec3
}

/** Analytic surface summary, field names matching `analyze_geom.py`'s `surface_info`. */
export interface StepSurfaceReport {
  /** STEP entity type (`PLANE`, `CYLINDRICAL_SURFACE`, ..., or `?` when unresolved). */
  type: string
  surface?: number
  origin?: StepVec3 | null
  axis?: StepVec3 | null
  radius?: number
  major_radius?: number
  minor_radius?: number
  semi_angle?: number
}

/** One prismatic cap face (planar face whose effective normal is along the main axis). */
export interface StepCapFace {
  faceId: number
  /** Main-axis coordinate of the cap plane (local coords). */
  level: number
  /** +1: outward normal along +axis; -1: outward normal along -axis. */
  sign: 1 | -1
  /** Outer loop as a 2D polyline (plane components `iu`, `iv` of local coords). */
  outer: StepVec2[]
  holes: StepVec2[][]
}

/** Summary statistics for a STEP text (the `stepgeom.py summary` data). */
export interface StepGeomSummary {
  entities: number
  points: number
  edges: number
  loops: number
  faces: number
  solids: number
  units: StepUnitRef[]
  /** Bounds of explicit 3D `CARTESIAN_POINT`s only — arc extremes are not included. */
  bboxTextPoints?: { x: [number, number]; y: [number, number]; z: [number, number] }
  bboxNote: string
  faceTypes: Record<string, number>
  planeNormals: Array<{ normal: StepVec3; count: number }>
  cylinderRadii: Array<{ radius: number; count: number }>
  cylinderAxes: Array<{ axis: number[]; count: number }>
  warnings: string[]
}

const BBOX_NOTE =
  'approximate: only CARTESIAN_POINT vertices, arc extremes not included; use kernel bbox for exact bounds'

const SURFACE_KINDS: Record<string, StepGeomSurfaceEntry['kind']> = {
  PLANE: 'plane',
  CYLINDRICAL_SURFACE: 'cylinder',
  CONICAL_SURFACE: 'cone',
  SPHERICAL_SURFACE: 'sphere',
  TOROIDAL_SURFACE: 'torus',
  B_SPLINE_SURFACE_WITH_KNOTS: 'other',
}

/**
 * All `ref` ids inside a value, depth-first, source order.
 * @param value - Parsed p21 value tree (may be undefined).
 * @returns Referenced entity ids in source order.
 */
export function stepRefsOf(value: StepValue | undefined): number[] {
  const out: number[] = []
  if (!value) return out
  const walk = (v: StepValue): void => {
    if (v.kind === 'ref') out.push(v.id)
    else if (v.kind === 'list' || v.kind === 'typed') v.items.forEach(walk)
  }
  walk(value)
  return out
}

/**
 * Numbers from a value tree (refs ignored), source order.
 * @param value - Parsed p21 value tree (may be undefined).
 * @returns Numeric literals in source order.
 */
export function stepNumbersOf(value: StepValue | undefined): number[] {
  const out: number[] = []
  if (!value) return out
  const walk = (v: StepValue): void => {
    if (v.kind === 'number') out.push(v.value)
    else if (v.kind === 'list' || v.kind === 'typed') v.items.forEach(walk)
  }
  walk(value)
  return out
}

function firstRefOf(value: StepValue | undefined): number | undefined {
  if (!value) return undefined
  if (value.kind === 'ref') return value.id
  if (value.kind === 'list' || value.kind === 'typed') {
    for (const item of value.items) {
      const found = firstRefOf(item)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function lastRefOf(value: StepValue | undefined): number | undefined {
  if (!value) return undefined
  if (value.kind === 'ref') return value.id
  if (value.kind === 'list' || value.kind === 'typed') {
    for (let i = value.items.length - 1; i >= 0; i--) {
      const found = lastRefOf(value.items[i])
      if (found !== undefined) return found
    }
  }
  return undefined
}

function numberAt(entity: StepEntity | undefined, index: number): number | undefined {
  if (!entity) return undefined
  const p = entity.params[index]
  return p?.kind === 'number' ? p.value : undefined
}

function vectorFromList(value: StepValue | undefined): StepVec3 | undefined {
  if (!value || value.kind !== 'list') return undefined
  const nums = value.items.map((v) => (v.kind === 'number' ? v.value : Number.NaN))
  if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) return undefined
  return [nums[0]!, nums[1]!, nums[2]!]
}

function enumAt(entity: StepEntity | undefined, index: number): string | undefined {
  const p = entity?.params[index]
  return p?.kind === 'enum' ? p.value : undefined
}

function orientationOf(entity: StepEntity | undefined, index: number, fallback = true): boolean {
  const value = enumAt(entity, index)
  if (value === 'T') return true
  if (value === 'F') return false
  return fallback
}

/**
 * Accept text, bytes or an already parsed model.
 * @param input - STEP text, UTF-8 bytes or parsed model.
 * @returns Parsed STEP model.
 */
export function stepModelOf(input: StepGeometryInput): StepTextModel {
  if (typeof input === 'string') {
    return parseStepText(input)
  }
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    return parseStepBuffer(input)
  }
  if (typeof input === 'object' && input !== null && 'entities' in input && 'byType' in input) {
    return input as StepTextModel
  }
  throw new TypeError('expected STEP text, bytes or a parsed StepTextModel')
}

/**
 * Build the query index over a parsed STEP model.
 * @param model - Parsed STEP model.
 * @returns Indexed geometry tables used by the query helpers.
 */
export function buildStepGeomIndex(model: StepTextModel): StepGeomIndex {
  const points = new Map<number, StepVec3>()
  const vertexPoint = new Map<number, number>()
  const dirs = new Map<number, StepVec3>()
  const placements = new Map<number, StepAxisPlacementRefs>()
  const vectors = new Map<number, { directionRef?: number; magnitude: number }>()
  const curves = new Map<number, StepGeomCurveEntry>()
  const edges = new Map<number, { v1?: number; v2?: number; curveRef?: number }>()
  const orientedEdges = new Map<number, { edgeRef?: number; orientation: boolean }>()
  const loops = new Map<number, number[]>()
  const bounds = new Map<number, { loopRef?: number; kind: 'outer' | 'inner' }>()
  const surfaces = new Map<number, StepGeomSurfaceEntry>()
  const faces: StepGeomFaceEntry[] = []
  const wrappers: Array<{ id: number; innerRef?: number }> = []
  const vertexEntities: Array<{ id: number; pointRef?: number }> = []

  // Pass 1: points / directions / frames / curves / topology entities.
  for (const entity of model.entities.values()) {
    switch (entity.type) {
      case 'CARTESIAN_POINT': {
        const point = vectorFromList(entity.params[1])
        if (point) {
          points.set(entity.id, point)
          vertexPoint.set(entity.id, entity.id)
        }
        break
      }
      case 'VERTEX_POINT': {
        vertexEntities.push({ id: entity.id, pointRef: firstRefOf(entity.params[1]) })
        break
      }
      case 'DIRECTION': {
        const dir = vectorFromList(entity.params[1])
        if (dir) dirs.set(entity.id, dir)
        break
      }
      case 'AXIS2_PLACEMENT_3D': {
        // AXIS2_PLACEMENT_3D(name, location, axis?, ref_direction?): separate params, not a list
        const refs = stepRefsOf({ kind: 'list', items: entity.params.slice(1) })
        placements.set(entity.id, {
          ...(refs[0] === undefined ? {} : { originRef: refs[0] }),
          ...(refs[1] === undefined ? {} : { axisRef: refs[1] }),
          ...(refs[2] === undefined ? {} : { refDirectionRef: refs[2] }),
        })
        break
      }
      case 'VECTOR': {
        const directionRef = firstRefOf(entity.params[1])
        const magnitude = numberAt(entity, 2)
        vectors.set(entity.id, {
          ...(directionRef === undefined ? {} : { directionRef }),
          magnitude: magnitude ?? 1,
        })
        break
      }
      case 'LINE': {
        const pointRef = firstRefOf(entity.params[1])
        const directionRef = firstRefOf(entity.params[2])
        curves.set(entity.id, {
          kind: 'line',
          entityType: 'LINE',
          ...(pointRef === undefined ? {} : { pointRef }),
          ...(directionRef === undefined ? {} : { directionRef }),
        })
        break
      }
      case 'CIRCLE': {
        const placementRef = firstRefOf(entity.params[1])
        const radius = numberAt(entity, 2)
        curves.set(entity.id, {
          kind: 'circle',
          entityType: 'CIRCLE',
          ...(placementRef === undefined ? {} : { placementRef }),
          ...(radius === undefined ? {} : { radius }),
        })
        break
      }
      case 'SURFACE_CURVE':
      case 'SEAM_CURVE': {
        wrappers.push({ id: entity.id, innerRef: firstRefOf(entity.params[1]) })
        break
      }
      case 'EDGE_CURVE': {
        const refs = stepRefsOf({ kind: 'list', items: entity.params.slice(1) })
        edges.set(entity.id, {
          ...(refs[0] === undefined ? {} : { v1: refs[0] }),
          ...(refs[1] === undefined ? {} : { v2: refs[1] }),
          ...(refs[2] === undefined ? {} : { curveRef: refs[2] }),
        })
        break
      }
      case 'ORIENTED_EDGE': {
        const refs = stepRefsOf({ kind: 'list', items: entity.params.slice(1) })
        let orientation = true
        for (const p of entity.params.slice(1)) {
          if (p.kind === 'enum' && (p.value === 'T' || p.value === 'F')) orientation = p.value === 'T'
        }
        orientedEdges.set(entity.id, {
          ...(refs[0] === undefined ? {} : { edgeRef: refs[0] }),
          orientation,
        })
        break
      }
      case 'EDGE_LOOP': {
        loops.set(entity.id, stepRefsOf(entity.params[1]))
        break
      }
      case 'FACE_OUTER_BOUND':
      case 'FACE_BOUND': {
        const loopRef = firstRefOf(entity.params[1])
        bounds.set(entity.id, {
          ...(loopRef === undefined ? {} : { loopRef }),
          kind: entity.type === 'FACE_OUTER_BOUND' ? 'outer' : 'inner',
        })
        break
      }
      case 'PLANE': {
        const placementRef = lastRefOf(entity.params[1] ?? entity.params[0])
        surfaces.set(entity.id, {
          id: entity.id,
          entityType: 'PLANE',
          kind: 'plane',
          ...(placementRef === undefined ? {} : { placementRef }),
        })
        break
      }
      case 'CYLINDRICAL_SURFACE': {
        const placementRef = firstRefOf(entity.params[1])
        const radius = numberAt(entity, 2)
        surfaces.set(entity.id, {
          id: entity.id,
          entityType: 'CYLINDRICAL_SURFACE',
          kind: 'cylinder',
          ...(placementRef === undefined ? {} : { placementRef }),
          ...(radius === undefined ? {} : { radius }),
        })
        break
      }
      case 'CONICAL_SURFACE': {
        const placementRef = firstRefOf(entity.params[1])
        const radius = numberAt(entity, 2)
        const semiAngle = numberAt(entity, 3)
        surfaces.set(entity.id, {
          id: entity.id,
          entityType: 'CONICAL_SURFACE',
          kind: 'cone',
          ...(placementRef === undefined ? {} : { placementRef }),
          ...(radius === undefined ? {} : { radius }),
          ...(semiAngle === undefined ? {} : { semiAngle }),
        })
        break
      }
      case 'SPHERICAL_SURFACE': {
        const placementRef = firstRefOf(entity.params[1])
        const radius = numberAt(entity, 2)
        surfaces.set(entity.id, {
          id: entity.id,
          entityType: 'SPHERICAL_SURFACE',
          kind: 'sphere',
          ...(placementRef === undefined ? {} : { placementRef }),
          ...(radius === undefined ? {} : { radius }),
        })
        break
      }
      case 'TOROIDAL_SURFACE': {
        const placementRef = firstRefOf(entity.params[1])
        const majorRadius = numberAt(entity, 2)
        const minorRadius = numberAt(entity, 3)
        surfaces.set(entity.id, {
          id: entity.id,
          entityType: 'TOROIDAL_SURFACE',
          kind: 'torus',
          ...(placementRef === undefined ? {} : { placementRef }),
          ...(majorRadius === undefined ? {} : { majorRadius }),
          ...(minorRadius === undefined ? {} : { minorRadius }),
        })
        break
      }
      default: {
        const kind = SURFACE_KINDS[entity.type]
        if (kind) {
          surfaces.set(entity.id, { id: entity.id, entityType: entity.type, kind })
        }
        break
      }
    }
  }

  // Pass 2: SURFACE_CURVE / SEAM_CURVE wrappers alias their bare 3D curve.
  for (const wrapper of wrappers) {
    if (wrapper.innerRef === undefined) continue
    const inner = curves.get(wrapper.innerRef)
    if (inner) curves.set(wrapper.id, inner)
  }

  // VERTEX_POINTs resolve after all points are known (vertices may precede points).
  for (const vertex of vertexEntities) {
    if (vertex.pointRef !== undefined && points.has(vertex.pointRef)) {
      vertexPoint.set(vertex.id, vertex.pointRef)
    }
  }

  // Pass 3: faces (only bounds present in the bound table are kept, like Python).
  for (const entity of model.entities.values()) {
    if (entity.type !== 'ADVANCED_FACE') continue
    const surfaceRef = firstRefOf(entity.params[2])
    const boundRefs: number[] = []
    const boundList = entity.params[1]
    if (boundList?.kind === 'list') {
      for (const item of boundList.items) {
        if (item.kind === 'ref' && bounds.has(item.id)) boundRefs.push(item.id)
      }
    }
    faces.push({
      id: entity.id,
      ...(surfaceRef === undefined ? {} : { surfaceRef }),
      boundRefs,
      orientation: orientationOf(entity, 3, true),
    })
  }

  return {
    model,
    points,
    vertexPoint,
    dirs,
    placements,
    vectors,
    curves,
    edges,
    orientedEdges,
    loops,
    bounds,
    surfaces,
    faces,
  }
}

function normalize3(v: StepVec3): StepVec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / len, v[1] / len, v[2] / len]
}

function cross3(a: StepVec3, b: StepVec3): StepVec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot3(a: StepVec3, b: StepVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function add3(a: StepVec3, b: StepVec3): StepVec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

/**
 * In-plane orthonormal basis `(n, u, v)` with `v = n x u`.
 *
 * `ref` (the placement's ref-direction) is projected into the plane; when absent
 * the steepest-axis fallback is used (identical to `StepModel._basis_in_plane`).
 * @param normal - Plane normal (not required to be unit length).
 * @param ref - Optional placement ref-direction.
 * @returns Normalized normal and in-plane axes.
 */
export function stepBasisInPlane(normal: StepVec3, ref?: StepVec3): { n: StepVec3; u: StepVec3; v: StepVec3 } {
  const n = normalize3(normal)
  const base: StepVec3 = ref ?? (Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])
  const d = dot3(base, n)
  const u = normalize3([base[0] - n[0] * d, base[1] - n[1] * d, base[2] - n[2] * d])
  return { n, u, v: cross3(n, u) }
}

function placementBasis(
  index: StepGeomIndex,
  placementRef: number | undefined,
): { origin: StepVec3; normal: StepVec3; u: StepVec3; v: StepVec3 } | undefined {
  const placement = placementRef === undefined ? undefined : index.placements.get(placementRef)
  if (!placement) return undefined
  const origin = (placement.originRef === undefined ? undefined : index.points.get(placement.originRef)) ?? [0, 0, 0]
  const axis = (placement.axisRef === undefined ? undefined : index.dirs.get(placement.axisRef)) ?? [0, 0, 1]
  const refDir = placement.refDirectionRef === undefined ? undefined : index.dirs.get(placement.refDirectionRef)
  const basis = stepBasisInPlane(axis, refDir)
  return { origin: [origin[0], origin[1], origin[2]], normal: basis.n, u: basis.u, v: basis.v }
}

/**
 * Local frame of a planar surface (`stepgeom.StepModel.face_plane`).
 *
 * The normal is the surface's own direction, NOT flipped by the face orientation.
 * @param index - Geometry index.
 * @param surfaceRef - Surface entity id referenced by the face.
 * @param origin - Local origin offset `local = world + origin`.
 * @returns Plane frame, or `undefined` when the surface is not a PLANE / has no placement.
 */
export function stepFacePlane(
  index: StepGeomIndex,
  surfaceRef: number | undefined,
  origin: StepVec3 = [0, 0, 0],
): StepFacePlane | undefined {
  if (surfaceRef === undefined) return undefined
  const surface = index.surfaces.get(surfaceRef)
  if (!surface || surface.kind !== 'plane') return undefined
  const frame = placementBasis(index, surface.placementRef)
  if (!frame) return undefined
  return { origin: add3(frame.origin, origin), normal: frame.normal, u: frame.u, v: frame.v }
}

/**
 * `ADVANCED_FACE` orientation flag (true = `.T.`).
 * @param index - Geometry index.
 * @param faceId - Face entity id.
 * @returns True for `.T.`, false for `.F.`.
 */
export function stepFaceSign(index: StepGeomIndex, faceId: number): boolean {
  const entity = index.model.entities.get(faceId)
  if (entity?.type === 'ADVANCED_FACE') return orientationOf(entity, 3, true)
  return index.faces.find((f) => f.id === faceId)?.orientation ?? true
}

/**
 * Analytic surface summary (`analyze_geom.surface_info`).
 *
 * Unlike the Python reference, a CONICAL_SURFACE reports BOTH `radius` and
 * `semi_angle` (the Python helper stored the radius under `semi_angle`).
 * @param index - Geometry index.
 * @param surfaceRef - Surface entity id.
 * @param origin - Local origin offset `local = world + origin`.
 * @returns Surface type and analytic parameters (`type: '?'` when unresolved).
 */
export function stepSurfaceInfo(
  index: StepGeomIndex,
  surfaceRef: number | undefined,
  origin: StepVec3 = [0, 0, 0],
): StepSurfaceReport {
  if (surfaceRef === undefined) return { type: '?' }
  const surface = index.surfaces.get(surfaceRef)
  if (!surface) return { type: '?' }
  const frame = placementBasis(index, surface.placementRef)
  const placement = surface.placementRef === undefined ? undefined : index.placements.get(surface.placementRef)
  const axis = placement?.axisRef === undefined ? undefined : index.dirs.get(placement.axisRef)
  const base: StepSurfaceReport = {
    type: surface.entityType,
    surface: surface.id,
    origin: frame ? add3(frame.origin, origin) : null,
    axis: axis ? [axis[0], axis[1], axis[2]] : null,
  }
  switch (surface.kind) {
    case 'cylinder':
      if (surface.radius !== undefined) base.radius = surface.radius
      break
    case 'torus':
      if (surface.majorRadius !== undefined) base.major_radius = surface.majorRadius
      if (surface.minorRadius !== undefined) base.minor_radius = surface.minorRadius
      break
    case 'cone':
      if (surface.radius !== undefined) base.radius = surface.radius
      if (surface.semiAngle !== undefined) base.semi_angle = surface.semiAngle
      break
    case 'sphere':
      if (surface.radius !== undefined) base.radius = surface.radius
      break
    default:
      break
  }
  return base
}

function circleFrame(
  index: StepGeomIndex,
  curve: Extract<StepGeomCurveEntry, { kind: 'circle' }>,
  origin: StepVec3,
): { center: StepVec3 | null; normal: StepVec3; u: StepVec3; v: StepVec3; radius: number } {
  const placement = curve.placementRef === undefined ? undefined : index.placements.get(curve.placementRef)
  const centerWorld = placement?.originRef === undefined ? undefined : index.points.get(placement.originRef)
  const center = centerWorld ? add3(centerWorld, origin) : null
  const axis = (placement?.axisRef === undefined ? undefined : index.dirs.get(placement.axisRef)) ?? [0, 0, 1]
  const refDir = placement?.refDirectionRef === undefined ? undefined : index.dirs.get(placement.refDirectionRef)
  const basis = stepBasisInPlane(axis, refDir)
  return { center, normal: basis.n, u: basis.u, v: basis.v, radius: curve.radius ?? 0 }
}

/**
 * Polyline of one `EDGE_CURVE` in local coordinates (`StepModel.edge_poly`).
 *
 * Straight/non-circle edges give 2 points; circles are discretized over the
 * swept angle (`samples` segments per full turn, default 128).
 * @param index - Geometry index.
 * @param edgeId - `EDGE_CURVE` entity id.
 * @param opts - Discretization samples per full turn and local origin.
 * @returns Polyline points in local coordinates.
 */
export function stepEdgePoly(
  index: StepGeomIndex,
  edgeId: number,
  opts: { samples?: number; origin?: StepVec3 } = {},
): StepVec3[] {
  const origin = opts.origin ?? [0, 0, 0]
  const samples = opts.samples ?? 128
  const edge = index.edges.get(edgeId)
  if (!edge) return []
  const pointOf = (vertexId: number | undefined): StepVec3 | undefined => {
    if (vertexId === undefined) return undefined
    const pointRef = index.vertexPoint.get(vertexId)
    const point = pointRef === undefined ? undefined : index.points.get(pointRef)
    return point ? add3(point, origin) : undefined
  }
  const p1 = pointOf(edge.v1)
  const p2 = pointOf(edge.v2)
  const curve = edge.curveRef === undefined ? undefined : index.curves.get(edge.curveRef)
  if (!curve || curve.kind !== 'circle' || !p1 || !p2) {
    return p1 && p2 ? [p1, p2] : p1 ? [p1] : []
  }
  const frame = circleFrame(index, curve, origin)
  if (!frame.center) return [p1, p2]
  const c = frame.center
  const angleOf = (p: StepVec3): number => {
    const d: StepVec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
    return Math.atan2(dot3(d, frame.v), dot3(d, frame.u))
  }
  const a1 = angleOf(p1)
  const a2 = angleOf(p2)
  const fullTurn = 2 * Math.PI
  const sweep = edge.v1 === edge.v2 ? fullTurn : ((a2 - a1) % fullTurn + fullTurn) % fullTurn
  const count = Math.max(8, Math.trunc((Math.abs(sweep) / fullTurn) * samples))
  const out: StepVec3[] = []
  for (let i = 0; i <= count; i++) {
    const a = a1 + (sweep * i) / count
    const ca = Math.cos(a) * frame.radius
    const sa = Math.sin(a) * frame.radius
    out.push([
      c[0] + ca * frame.u[0] + sa * frame.v[0],
      c[1] + ca * frame.u[1] + sa * frame.v[1],
      c[2] + ca * frame.u[2] + sa * frame.v[2],
    ])
  }
  return out
}

/**
 * Chained closed polyline of one `EDGE_LOOP` (`StepModel.chain_loop`).
 *
 * Edges are aligned end-to-start via vertex ids, reversed as needed, and the
 * duplicated joint points are dropped (the loop is closed but not repeated).
 * @param index - Geometry index.
 * @param loopId - `EDGE_LOOP` entity id.
 * @param opts - Discretization samples per full turn and local origin.
 * @returns Polyline points in local coordinates (closing point repeated once).
 */
export function stepChainLoop(
  index: StepGeomIndex,
  loopId: number,
  opts: { samples?: number; origin?: StepVec3 } = {},
): StepVec3[] {
  const orientedRefs = index.loops.get(loopId) ?? []
  type Item = { edgeId: number; v1PointId?: number; start?: number; end?: number }
  const items: Item[] = []
  for (const oeId of orientedRefs) {
    const oe = index.orientedEdges.get(oeId)
    const edgeId = oe?.edgeRef
    if (edgeId === undefined) continue
    const edge = index.edges.get(edgeId)
    if (!edge) continue
    const pv1 = edge.v1 === undefined ? undefined : index.vertexPoint.get(edge.v1)
    const pv2 = edge.v2 === undefined ? undefined : index.vertexPoint.get(edge.v2)
    if (pv1 === undefined || pv2 === undefined) continue
    const same = oe?.orientation ?? true
    items.push({ edgeId, v1PointId: pv1, start: same ? pv1 : pv2, end: same ? pv2 : pv1 })
  }
  if (items.length === 0) return []
  const used = items.map(() => false)
  const chain: Item[] = [items[0]!]
  used[0] = true
  const swap = (item: Item): void => {
    const s = item.start
    item.start = item.end
    item.end = s
  }
  for (;;) {
    const cur = chain[chain.length - 1]!.end
    let extended = false
    for (let k = 0; k < items.length; k++) {
      if (used[k]) continue
      const it = items[k]!
      if (it.start === cur) {
        chain.push(it)
        used[k] = true
        extended = true
        break
      }
      if (it.end === cur) {
        swap(it)
        chain.push(it)
        used[k] = true
        extended = true
        break
      }
    }
    if (!extended) break
  }
  for (;;) {
    const cur = chain[0]!.start
    let extended = false
    for (let k = 0; k < items.length; k++) {
      if (used[k]) continue
      const it = items[k]!
      if (it.end === cur) {
        chain.unshift(it)
        used[k] = true
        extended = true
        break
      }
      if (it.start === cur) {
        swap(it)
        chain.unshift(it)
        used[k] = true
        extended = true
        break
      }
    }
    if (!extended) break
  }
  const poly: StepVec3[] = []
  for (const item of chain) {
    let points = stepEdgePoly(index, item.edgeId, opts)
    if (item.v1PointId !== item.start) points = [...points].reverse()
    if (poly.length === 0) poly.push(...points)
    else poly.push(...points.slice(1))
  }
  return poly
}

/**
 * Twice-area of a 2D polygon (shoelace); signed.
 * @param points - Closed or open polygon vertices.
 * @returns Signed area (positive for counter-clockwise in the (x, y) frame).
 */
export function stepPolyArea2(points: StepVec2[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!
    const b = points[(i + 1) % points.length]!
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return 0.5 * sum
}

/**
 * Prismatic cap faces: planar faces whose effective (orientation-corrected) normal
 * is along the main axis (`StepModel.cap_faces`).
 * @param index - Geometry index.
 * @param opts - Main axis, local origin and discretization samples.
 * @returns Caps in face order; `level` is the main-axis coordinate in local coords;
 *          `outer` is the largest loop by absolute area, `holes` the rest.
 */
export function stepCapFaces(
  index: StepGeomIndex,
  opts: { axis: StepAxis; origin?: StepVec3; samples?: number },
): StepCapFace[] {
  const { ai, iu, iv } = STEP_AXES[opts.axis]
  const origin = opts.origin ?? [0, 0, 0]
  const caps: StepCapFace[] = []
  for (const face of index.faces) {
    if (face.surfaceRef === undefined) continue
    const surface = index.surfaces.get(face.surfaceRef)
    if (!surface || surface.kind !== 'plane') continue
    const plane = stepFacePlane(index, face.surfaceRef, origin)
    if (!plane) continue
    const eff: StepVec3 = face.orientation
      ? plane.normal
      : [-plane.normal[0], -plane.normal[1], -plane.normal[2]]
    if (Math.abs(eff[ai]) < 0.999999) continue
    const level = plane.origin[ai]
    const sign: 1 | -1 = eff[ai] > 0 ? 1 : -1
    const loops2: Array<{ area: number; points: StepVec2[] }> = []
    for (const boundRef of face.boundRefs) {
      const bound = index.bounds.get(boundRef)
      if (bound?.loopRef === undefined) continue
      const poly3 = stepChainLoop(index, bound.loopRef, { origin, samples: opts.samples })
      const points2: StepVec2[] = poly3.map((p) => [p[iu], p[iv]])
      loops2.push({ area: Math.abs(stepPolyArea2(points2)), points: points2 })
    }
    loops2.sort((a, b) => b.area - a.area)
    if (loops2.length === 0) continue
    caps.push({
      faceId: face.id,
      level,
      sign,
      outer: loops2[0]!.points,
      holes: loops2.slice(1).map((item) => item.points),
    })
  }
  return caps
}

/**
 * Radius vocabulary of cylindrical surfaces whose axis is parallel to the main axis
 * (rounded to 4 decimals, ascending — `StepModel.cylinder_radii`).
 * @param index - Geometry index.
 * @param opts - Main axis and local origin (origin does not affect radii).
 * @returns Distinct radii, ascending.
 */
export function stepCylinderRadii(
  index: StepGeomIndex,
  opts: { axis: StepAxis; origin?: StepVec3 },
): number[] {
  void opts.origin
  const { ai } = STEP_AXES[opts.axis]
  const radii = new Set<number>()
  for (const surface of index.surfaces.values()) {
    if (surface.kind !== 'cylinder' || surface.radius === undefined) continue
    const placement = surface.placementRef === undefined ? undefined : index.placements.get(surface.placementRef)
    const dir = (placement?.axisRef === undefined ? undefined : index.dirs.get(placement.axisRef)) ?? [0, 0, 1]
    if (Math.abs(Math.abs(dir[ai]) - 1) < 1e-6) radii.add(Number(surface.radius.toFixed(4)))
  }
  return [...radii].sort((a, b) => a - b)
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  const rounded = Math.round((value + Math.sign(value) * Number.EPSILON) * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function countKey(values: number[]): string {
  return `(${values.map((v) => v.toFixed(4)).join(', ')})`
}

/**
 * Geometry summary statistics (`stepgeom.py summary`).
 *
 * `planeNormals` / `cylinderRadii` / `cylinderAxes` are count-sorted lists (most
 * common first, file order on ties). `planeNormals` normals and `cylinderAxes`
 * axes are rounded to 4 decimals; `cylinderRadii` to 5 decimals — the grouping
 * precision of the Python oracle.
 * @param input - STEP text, bytes or a parsed model.
 * @returns Counts, approximate bbox, face/cylinder vocabularies and warnings.
 */
export function summarizeStepGeometry(input: StepGeometryInput): StepGeomSummary {
  const model = stepModelOf(input)
  const index = buildStepGeomIndex(model)
  const warnings: string[] = []
  const pointValues = [...index.points.values()]
  let bboxTextPoints: StepGeomSummary['bboxTextPoints']
  if (pointValues.length > 0) {
    const xs = pointValues.map((p) => p[0])
    const ys = pointValues.map((p) => p[1])
    const zs = pointValues.map((p) => p[2])
    bboxTextPoints = {
      x: [Math.min(...xs), Math.max(...xs)],
      y: [Math.min(...ys), Math.max(...ys)],
      z: [Math.min(...zs), Math.max(...zs)],
    }
  } else {
    warnings.push('no-3d-points')
  }

  const faceTypes: Record<string, number> = {}
  const planeNormals = new Map<string, { normal: StepVec3; count: number }>()
  const cylRadii = new Map<number, number>()
  const cylAxes = new Map<string, { axis: number[]; count: number }>()
  for (const face of index.faces) {
    const surface = face.surfaceRef === undefined ? undefined : index.surfaces.get(face.surfaceRef)
    if (!surface) {
      faceTypes['?'] = (faceTypes['?'] ?? 0) + 1
      continue
    }
    const info = stepSurfaceInfo(index, face.surfaceRef)
    const label = surface.kind === 'plane' ? 'PLANE' : surface.kind === 'cylinder' ? 'CYL' : surface.entityType
    faceTypes[label] = (faceTypes[label] ?? 0) + 1
    if (label === 'PLANE') {
      const plane = stepFacePlane(index, face.surfaceRef)
      if (plane) {
        const rounded = plane.normal.map((x) => roundTo(x, 4)) as StepVec3
        const key = countKey(rounded)
        const entry = planeNormals.get(key)
        if (entry) entry.count += 1
        else planeNormals.set(key, { normal: rounded, count: 1 })
      }
    } else if (label === 'CYL') {
      if (info.radius !== undefined) {
        const key = roundTo(info.radius, 5)
        cylRadii.set(key, (cylRadii.get(key) ?? 0) + 1)
      }
      const axis = info.axis === null || info.axis === undefined ? [] : info.axis.map((x) => roundTo(x, 4))
      const axisKey = `(${axis.join(', ')})`
      const entry = cylAxes.get(axisKey)
      if (entry) entry.count += 1
      else cylAxes.set(axisKey, { axis, count: 1 })
    }
  }

  const solids = [...model.entities.values()].filter(
    (e) => e.type === 'MANIFOLD_SOLID_BREP' || e.type === 'BREP_WITH_VOIDS',
  ).length
  // The Python scanner only indexes `#id = TYPE(...)` instances; complex-instance
  // entities `#id = ( A() B() )` are skipped, so mirror that count here.
  let entities = 0
  for (const entity of model.entities.values()) {
    if (entity.type !== 'COMPLEX') entities += 1
  }

  return {
    entities,
    points: index.points.size,
    edges: index.edges.size,
    loops: index.loops.size,
    faces: index.faces.length,
    solids,
    units: readStepUnits(model),
    ...(bboxTextPoints ? { bboxTextPoints } : {}),
    bboxNote: BBOX_NOTE,
    faceTypes,
    planeNormals: [...planeNormals.values()],
    cylinderRadii: [...cylRadii.entries()].map(([radius, count]) => ({ radius, count })),
    cylinderAxes: [...cylAxes.values()],
    warnings,
  }
}