/**
 * STEP text world-coordinate transform (`analyze_geom.mjs --world` port).
 *
 * Pure P-layer code: reads `ITEM_DEFINED_TRANSFORMATION` placements from
 * `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` relationships, associates each
 * `MANIFOLD_SOLID_BREP` with its `ADVANCED_FACE` ids, and moves the per-face
 * geometry report from local coordinates into world coordinates.
 *
 * The transform matrix is `M_to * inverse(M_from)` where each `M` comes from an
 * `AXIS2_PLACEMENT_3D` (columns = x/y/z axes, translation = origin). Points get
 * translation; directions (`axis` / `direction` / `u` / `v`) only rotate.
 *
 * This mirrors the standalone `faijs-step/scripts/analyze_geom.mjs --world`
 * algorithm; faijs now owns it so tests are self-contained without library
 * STEP fixtures.
 */

import { stepModelOf, stepNumbersOf, stepRefsOf } from './step-geom'
import type { StepGeometryInput, StepVec3 } from './step-geom'
import type { StepEntity, StepValue } from './p21-parser'
import type { StepTextModel } from './parse-step-text'
import type { StepGeomReport } from './analyze-geometry'

/** 4x4 row-major affine matrix. */
export type StepWorldMatrix = number[][]

const IDENTITY: StepWorldMatrix = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
]

const POINT_KEYS = new Set(['origin', 'center', 'p1', 'p2', 'point'])
const DIRECTION_KEYS = new Set(['axis', 'direction', 'u', 'v'])

function refsOfEntity(entity: StepEntity | undefined): number[] {
  if (!entity) return []
  return stepRefsOf({ kind: 'list', items: entity.params })
}

function refsOfValue(items: StepValue[]): number[] {
  return stepRefsOf({ kind: 'list', items })
}

function numbersOfEntity(entity: StepEntity | undefined): number[] {
  if (!entity) return []
  return stepNumbersOf({ kind: 'list', items: entity.params })
}

function vec3OfEntity(entity: StepEntity | undefined): StepVec3 | null {
  const nums = numbersOfEntity(entity)
  return nums.length >= 3 ? [nums[0]!, nums[1]!, nums[2]!] : null
}

function norm3(v: readonly number[]): [number, number, number] {
  const n = Math.hypot(v[0]!, v[1]!, v[2]!)
  if (!Number.isFinite(n) || n === 0) return [0, 0, 1]
  return [v[0]! / n, v[1]! / n, v[2]! / n]
}

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ]
}

function matmul4(a: StepWorldMatrix, b: StepWorldMatrix): StepWorldMatrix {
  return Array.from({ length: 4 }, (_, i) => Array.from({ length: 4 }, (_, j) => {
    let sum = 0
    for (let k = 0; k < 4; k++) sum += a[i]![k]! * b[k]![j]!
    return sum
  }))
}

function invRigid(m: StepWorldMatrix): StepWorldMatrix {
  const r = m.slice(0, 3).map((row) => row.slice(0, 3))
  const t = m.slice(0, 3).map((row) => row[3]!)
  const rt = r.map((_, i) => r.map((row) => row[i]!))
  const nt = rt.map((row) => -(row[0]! * t[0]! + row[1]! * t[1]! + row[2]! * t[2]!))
  return [
    [rt[0]![0]!, rt[0]![1]!, rt[0]![2]!, nt[0]!],
    [rt[1]![0]!, rt[1]![1]!, rt[1]![2]!, nt[1]!],
    [rt[2]![0]!, rt[2]![1]!, rt[2]![2]!, nt[2]!],
    [0, 0, 0, 1],
  ]
}

function applyPoint(m: StepWorldMatrix, p: readonly number[]): [number, number, number] {
  return [
    m[0]![0]! * p[0]! + m[0]![1]! * p[1]! + m[0]![2]! * p[2]! + m[0]![3]!,
    m[1]![0]! * p[0]! + m[1]![1]! * p[1]! + m[1]![2]! * p[2]! + m[1]![3]!,
    m[2]![0]! * p[0]! + m[2]![1]! * p[1]! + m[2]![2]! * p[2]! + m[2]![3]!,
  ]
}

function applyDir(m: StepWorldMatrix, d: readonly number[]): [number, number, number] {
  return [
    m[0]![0]! * d[0]! + m[0]![1]! * d[1]! + m[0]![2]! * d[2]!,
    m[1]![0]! * d[0]! + m[1]![1]! * d[1]! + m[1]![2]! * d[2]!,
    m[2]![0]! * d[0]! + m[2]![1]! * d[1]! + m[2]![2]! * d[2]!,
  ]
}

function matPlacement(model: StepTextModel, placementId: number | undefined): StepWorldMatrix {
  const entity = placementId === undefined ? undefined : model.entities.get(placementId)
  const refs = refsOfEntity(entity)
  const origin = vec3OfEntity(model.entities.get(refs[0]!)) ?? [0, 0, 0]
  const axis = vec3OfEntity(model.entities.get(refs[1]!)) ?? [0, 0, 1]
  const refDir = vec3OfEntity(model.entities.get(refs[2]!)) ?? [1, 0, 0]
  const z = norm3(axis)
  const x = norm3(refDir)
  const y = norm3(cross3(z, x))
  return [
    [x[0], y[0], z[0], origin[0]!],
    [x[1], y[1], z[1], origin[1]!],
    [x[2], y[2], z[2], origin[2]!],
    [0, 0, 0, 1],
  ]
}

/** Per-solid world transforms and face→solid ownership resolved from a STEP model. */
export interface StepWorldTransformSet {
  solidTransforms: Map<number, StepWorldMatrix>
  faceSolid: Map<number, number>
}

function relationshipOf(rel: StepEntity): { rr: number[]; itd: number | undefined } {
  let rr: number[] = []
  let itd: number | undefined
  if (rel.type === 'COMPLEX') {
    for (const param of rel.params) {
      if (param.kind !== 'typed') continue
      if (param.name === 'REPRESENTATION_RELATIONSHIP') {
        rr = refsOfValue(param.items)
      } else if (param.name === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION') {
        const refs = refsOfValue(param.items)
        if (refs.length > 0) itd = refs[0]
      }
    }
  } else {
    rr = refsOfEntity(rel)
  }
  return { rr, itd }
}

/**
 * Resolve `MANIFOLD_SOLID_BREP` → world transform and `ADVANCED_FACE` → solid
 * from `ITEM_DEFINED_TRANSFORMATION` placements.
 * @param input - STEP text, bytes, or parsed model.
 * @returns solid transforms (identity when no placement applies) and face ownership.
 */
export function computeStepWorldTransforms(input: StepGeometryInput): StepWorldTransformSet {
  const model = stepModelOf(input)
  const solidFaces = new Map<number, number[]>()
  const solidTransforms = new Map<number, StepWorldMatrix>()

  for (const entity of model.entities.values()) {
    if (entity.type !== 'MANIFOLD_SOLID_BREP') continue
    const shellId = refsOfEntity(entity)[0]
    const shell = shellId === undefined ? undefined : model.entities.get(shellId)
    const faceIds = refsOfEntity(shell).filter((ref) => model.entities.get(ref)?.type === 'ADVANCED_FACE')
    solidFaces.set(entity.id, faceIds)
    solidTransforms.set(entity.id, IDENTITY)
  }

  const brepOf = new Map<number, number>()
  for (const entity of model.entities.values()) {
    if (entity.type !== 'ADVANCED_BREP_SHAPE_REPRESENTATION') continue
    for (const ref of refsOfEntity(entity)) {
      if (model.entities.get(ref)?.type === 'MANIFOLD_SOLID_BREP') brepOf.set(entity.id, ref)
    }
  }

  for (const entity of model.entities.values()) {
    if (entity.type !== 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') continue
    const relId = refsOfEntity(entity)[0]
    const rel = relId === undefined ? undefined : model.entities.get(relId)
    if (!rel) continue
    const { rr, itd } = relationshipOf(rel)
    let brepId: number | undefined
    for (const ref of rr) {
      const solidId = brepOf.get(ref)
      if (solidId !== undefined) brepId = solidId
    }
    if (brepId === undefined || itd === undefined) continue
    const itdEntity = model.entities.get(itd)
    if (itdEntity?.type !== 'ITEM_DEFINED_TRANSFORMATION') continue
    const refs = refsOfEntity(itdEntity)
    const fromId = refs[0]
    const toId = refs[1]
    const from = matPlacement(model, fromId)
    const to = matPlacement(model, toId)
    solidTransforms.set(brepId, matmul4(to, invRigid(from)))
  }

  const faceSolid = new Map<number, number>()
  for (const [solidId, faceIds] of solidFaces) {
    for (const faceId of faceIds) faceSolid.set(faceId, solidId)
  }
  return { solidTransforms, faceSolid }
}

function transformObject(value: unknown, matrix: StepWorldMatrix, seen: Set<object>): void {
  if (!value || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)

  if (Array.isArray(value)) {
    if (value.length === 3 && value.every((x) => typeof x === 'number')) {
      const world = applyPoint(matrix, value)
      value[0] = world[0]
      value[1] = world[1]
      value[2] = world[2]
      return
    }
    for (const item of value) transformObject(item, matrix, seen)
    return
  }

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (!child || typeof child !== 'object') continue
    if (Array.isArray(child) && child.length === 3 && child.every((x) => typeof x === 'number')) {
      if (POINT_KEYS.has(key)) {
        if (seen.has(child)) continue
        const world = applyPoint(matrix, child)
        child[0] = world[0]
        child[1] = world[1]
        child[2] = world[2]
        seen.add(child)
        continue
      }
      if (DIRECTION_KEYS.has(key)) {
        if (seen.has(child)) continue
        const world = applyDir(matrix, child)
        child[0] = world[0]
        child[1] = world[1]
        child[2] = world[2]
        seen.add(child)
        continue
      }
    }
    transformObject(child, matrix, seen)
  }
}

/**
 * Mutate a face geometry report in place from local STEP coordinates into world
 * coordinates (same behavior as `analyze_geom.mjs --world`). Only `faces` are
 * transformed; top-level `cylinders` / `circles` / `bbox` keep their local view.
 * @param input - STEP text, bytes, or parsed model (must correspond to the report).
 * @param report - report produced by `analyzeStepGeometry` on the same input.
 * @returns the same report instance after transformation.
 */
export function applyStepWorldTransforms(input: StepGeometryInput, report: StepGeomReport): StepGeomReport {
  const { solidTransforms, faceSolid } = computeStepWorldTransforms(input)
  const seen = new Set<object>()
  for (const face of report.faces) {
    const solidId = faceSolid.get(face.id)
    const matrix = solidId === undefined ? undefined : solidTransforms.get(solidId)
    if (!matrix) continue
    transformObject(face, matrix, seen)
  }
  return report
}