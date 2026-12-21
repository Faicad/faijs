import type { Shape } from '../shape/types'
import type { BrepHandle, BrepBoundingBox } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { getBrepApi } from '../brep/handle-bridge'
import { loadBrep, solidToShape } from '../brep/brep-ops'
import { fromBrep } from '../shape'
import { faceDetails, edgeDetails } from '../api/measure-query'
import { sections } from '../api/sections/sections'
import { bandProfiles } from '../api/band-profiles/band-profiles'
import { parseStepBuffer, readStepUnits } from '../step/parse-step-text'
import { STEP_LIMITS } from './limits'
import { sha256Hex } from './hash'
import type {
  BBox6,
  StepAnalysisPack,
  StepBandRecord,
  StepCandidateAxis,
  StepEdgeRecord,
  StepFaceRecord,
  StepOverview,
  StepSectionLoop,
  StepSectionRecord,
  StepSolidOverview,
  Vec3,
} from './types'

/** StepToolsError: exported step-tools API. */
export class StepToolsError extends Error {
  /** Error code. */
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'StepToolsError'
    this.code = code
  }
}

/** StepBytesInput: exported step-tools API. */
export interface StepBytesInput {
  bytes: Uint8Array | ArrayBuffer
  filename?: string
  sha256?: string
}

/** StepSession: exported step-tools API. */
export interface StepSession {
  pack: StepAnalysisPack
  kernel: BrepEngineApi
  owner: BrepHandle
  solidHandles: BrepHandle[]
  solidShapes: Shape[]
  dispose: () => void
}

function toBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input)
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function bbToBBox6(bb: BrepBoundingBox): BBox6 {
  return [bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax]
}

function emptyBBox(): BBox6 {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
}

function unionBBox(a: BBox6, b: BBox6): BBox6 {
  return [
    Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]),
    Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5]),
  ]
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6
}

function unitize(v: Vec3): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!Number.isFinite(len) || len <= 1e-12) return null
  return [v[0] / len, v[1] / len, v[2] / len]
}

function canonicalDir(v: Vec3): Vec3 | null {
  const u = unitize(v)
  if (!u) return null
  for (const c of u) {
    if (Math.abs(c) > 1e-6) {
      return c < 0 ? [-u[0], -u[1], -u[2]] : u
    }
  }
  return u
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function dirKey(v: Vec3): string {
  return `${round6(v[0])},${round6(v[1])},${round6(v[2])}`
}

function sourceUnitsOf(model: ReturnType<typeof parseStepBuffer>): string {
  const refs = readStepUnits(model)
  for (const r of refs) {
    const name = r.name.toUpperCase()
    if (name === 'METRE') {
      const p = (r.prefix ?? '').toUpperCase()
      if (p === 'MILLI') return 'mm'
      if (p === 'CENTI') return 'cm'
      if (p === 'DECI') return 'dm'
      if (p === 'MICRO') return 'um'
      if (p === '' || p === 'UNSPECIFIED') return 'm'
      return `m:${p.toLowerCase()}`
    }
    if (name === 'INCH') return 'inch'
    if (name === 'FOOT') return 'foot'
    if (name !== 'RADIAN' && name !== 'DEGREE' && name !== 'STERADIAN') return name.toLowerCase()
  }
  return 'unknown'
}

function faceWorldBBox(kernel: BrepEngineApi, face: BrepHandle, fallback: BBox6): BBox6 {
  try {
    return bbToBBox6(kernel.getBoundingBox(face))
  } catch {
    return [...fallback] as BBox6
  }
}

function edgeWorldBBox(kernel: BrepEngineApi, edge: BrepHandle, p1: Vec3, p2: Vec3): BBox6 {
  try {
    const b = bbToBBox6(kernel.getBoundingBox(edge))
    if (b.every(Number.isFinite)) return b
  } catch {
    /* fall through to endpoint bbox */
  }
  return [
    Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.min(p1[2], p2[2]),
    Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1]), Math.max(p1[2], p2[2]),
  ]
}

function collectFaceEdgeIds(kernel: BrepEngineApi, face: BrepHandle, edgeHandles: BrepHandle[], edgeHash: Map<number, number[]>, upper: number): number[] {
  const out: number[] = []
  let edgesOfFace: BrepHandle[]
  try {
    edgesOfFace = kernel.getSubShapes(face, 'edge')
  } catch {
    return out
  }
  for (const eh of edgesOfFace) {
    let found = -1
    try {
      const h = kernel.hashCode(eh, upper)
      const cands = edgeHash.get(h) ?? []
      for (const idx of cands) {
        if (kernel.isSame(eh, edgeHandles[idx]!)) {
          found = idx
          break
        }
      }
    } catch {
      /* fall through */
    }
    if (found < 0) {
      try {
        for (let i = 0; i < edgeHandles.length; i++) {
          if (kernel.isSame(eh, edgeHandles[i]!)) {
            found = i
            break
          }
        }
      } catch {
        /* ignore */
      }
    }
    if (found >= 0 && !out.includes(found)) out.push(found)
    try { kernel.release(eh) } catch { /* owned/duplicate */ }
  }
  out.sort((a, b) => a - b)
  return out
}

function computeSectionsForShapes(
  shapes: Shape[],
  presets: Array<{ preset: string; point: Vec3; normal: Vec3 }>,
): Record<string, StepSectionRecord> {
  const out: Record<string, StepSectionRecord> = {}
  for (const { preset, point, normal } of presets) {
    const loops: StepSectionLoop[] = []
    let used = false
    for (const shape of shapes) {
      try {
        const set = sections(shape, { plane: { point, normal }, levels: [0], tol: 1e-3 })
        const lvl = set.levels[0]
        if (!lvl) continue
        const plane = set.plane
        for (const ring of lvl.rings) {
          if (loops.length >= STEP_LIMITS.STEP_SECTION_MAX_LOOPS) break
          const pts: Vec3[] = ring.pts.map(([u, v]) => [
            plane.point[0] + plane.u[0] * u + plane.v[0] * v,
            plane.point[1] + plane.u[1] * u + plane.v[1] * v,
            plane.point[2] + plane.u[2] * u + plane.v[2] * v,
          ])
          loops.push({ points: pts, isHole: ring.isHole, area: ring.area })
          used = true
        }
      } catch {
        /* section best-effort for presets */
      }
    }
    if (used || loops.length === 0) {
      out[preset] = { preset, plane: { point, normal }, loops }
    }
  }
  return out
}

function buildCoaxialGroups(faces: StepFaceRecord[], axisMap: Map<string, StepCandidateAxis>): Array<Record<string, unknown>> {
  const groups = new Map<string, { axisId: string; direction: Vec3; locations: Vec3[]; faceIds: number[]; radii: number[] }>()
  for (const f of faces) {
    if (!f.axisId || !f.axis || !f.location) continue
    if (f.surfaceType !== 'cylinder' && f.surfaceType !== 'cone' && f.surfaceType !== 'torus') continue
    const axis = axisMap.get(f.axisId)
    if (!axis) continue
    const loc = f.location
    const ox = loc[0] - (dot(loc, axis.direction)) * axis.direction[0]
    const oy = loc[1] - (dot(loc, axis.direction)) * axis.direction[1]
    const oz = loc[2] - (dot(loc, axis.direction)) * axis.direction[2]
    const key = `${f.axisId}:${round6(ox)},${round6(oy)},${round6(oz)}`
    const g = groups.get(key) ?? { axisId: f.axisId, direction: axis.direction, locations: [], faceIds: [], radii: [] }
    g.faceIds.push(f.id)
    g.radii.push(f.radius ?? 0)
    groups.set(key, g)
  }
  return [...groups.values()]
    .map((g) => ({ ...g, faceIds: [...g.faceIds].sort((a, b) => a - b), radii: [...new Set(g.radii.map(round6))].sort((a, b) => a - b) }))
    .sort((a, b) => a.axisId.localeCompare(b.axisId) || a.faceIds[0]! - b.faceIds[0]!)
}

function buildBandsForSession(
  shapes: Shape[],
  candidateAxes: StepCandidateAxis[],
  solidMetrics: StepSolidOverview[],
): { bands: Record<string, StepBandRecord[]>; bandAxisIds: string[]; warnings: string[] } {
  const bands: Record<string, StepBandRecord[]> = {}
  const bandAxisIds: string[] = []
  const warnings: string[] = []
  for (const axis of candidateAxes) {
    let worldAxis: 'x' | 'y' | 'z' | null = null
    const d = axis.direction
    if (Math.abs(Math.abs(d[0]) - 1) < 1e-6) worldAxis = 'x'
    else if (Math.abs(Math.abs(d[1]) - 1) < 1e-6) worldAxis = 'y'
    else if (Math.abs(Math.abs(d[2]) - 1) < 1e-6) worldAxis = 'z'
    if (!worldAxis) continue
    const list: StepBandRecord[] = []
    for (let si = 0; si < shapes.length; si++) {
      const shape = shapes[si]!
      try {
        const bp = bandProfiles(shape, { axis: worldAxis })
        for (let bi = 0; bi < bp.bands.length; bi++) {
          const [zMin, zMax] = bp.bands[bi]!
          const check = bp.band_checks[bi]
          const islands = bp.islands[String(bi)] ?? []
          const segments: Array<Record<string, unknown>> = []
          for (const island of islands) {
            for (const seg of island.outer) segments.push({ ...seg })
            for (const hole of island.holes) for (const seg of hole) segments.push({ ...seg })
          }
          list.push({
            axis: axis.id,
            zMin,
            zMax,
            constantCrossSection: check?.constantCrossSection === true,
            area: islands.reduce((s, isl) => s + isl.area, 0),
            maxRelAreaDeviation: check?.maxRel ?? 0,
            segments,
          })
        }
      } catch (err) {
        warnings.push(`band_profiles_failed:${axis.id}:solid-${si}:${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (list.length > 0) {
      bands[axis.id] = list
      bandAxisIds.push(axis.id)
    }
  }
  void solidMetrics
  return { bands, bandAxisIds, warnings }
}

/**
 * 导入 STEP 字节并生成完整 StepAnalysisPack，同时保留会话内 shape 句柄供工具查询/验证。
 * @param input parameter.
 * @returns return value (StepSession).
 */
export function createStepSession(input: StepBytesInput): StepSession {
  const bytes = toBytes(input.bytes)
  if (bytes.byteLength > STEP_LIMITS.STEP_MAX_FILE_BYTES) {
    throw new StepToolsError('step_too_large', `STEP file exceeds ${STEP_LIMITS.STEP_MAX_FILE_BYTES} bytes`)
  }
  if (bytes.byteLength === 0) throw new StepToolsError('step_invalid', 'STEP file is empty')

  let model: ReturnType<typeof parseStepBuffer>
  try {
    model = parseStepBuffer(bytes, { maxTextBytes: STEP_LIMITS.STEP_MAX_FILE_BYTES })
  } catch (err) {
    throw new StepToolsError('step_unsupported', `STEP parse failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (model.entities.size > STEP_LIMITS.STEP_MAX_ENTITIES) {
    throw new StepToolsError('step_too_large', `STEP entities exceed ${STEP_LIMITS.STEP_MAX_ENTITIES}`)
  }
  const sourceUnits = sourceUnitsOf(model)
  const sha256 = input.sha256 ?? sha256Hex(bytes)
  const filename = input.filename ?? 'part.step'

  const kernel = getBrepApi()
  const buffer = toArrayBuffer(bytes)
  let loaded: ReturnType<typeof loadBrep>
  try {
    loaded = loadBrep(kernel, buffer, { multiSolid: 'all' })
  } catch (err) {
    throw new StepToolsError('step_invalid', `STEP import failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  const owner = loaded.solid
  let solidHandles: BrepHandle[]
  if (loaded.multiSolidCount !== undefined && loaded.multiSolidCount > 1) {
    try {
      solidHandles = kernel.getSubShapes(owner, 'solid')
    } catch {
      solidHandles = [owner]
    }
  } else {
    solidHandles = [owner]
  }
  if (solidHandles.length === 0) solidHandles = [owner]

  const solidShapes: Shape[] = solidHandles.map((h) => fromBrep(solidToShape(kernel, h), { solid: h }))

  const solidMetrics: StepSolidOverview[] = []
  const faces: StepFaceRecord[] = []
  const edges: StepEdgeRecord[] = []
  const warnings: string[] = []
  let faceOffset = 0
  let edgeOffset = 0
  let totalVolume = 0
  let totalArea = 0
  let totalsBBox = emptyBBox()

  for (let si = 0; si < solidHandles.length; si++) {
    const handle = solidHandles[si]!
    const shape = solidShapes[si]!
    let bbox: BBox6
    try {
      bbox = bbToBBox6(kernel.getBoundingBox(handle))
    } catch {
      bbox = emptyBBox()
    }
    let volume: number
    try { volume = kernel.getVolume(handle) } catch { volume = 0 }
    let com: Vec3 = [0, 0, 0]
    try {
      const c = kernel.getCenterOfMass(handle)
      com = [c.x, c.y, c.z]
    } catch { /* keep zero */ }
    let area: number
    try { area = kernel.getSurfaceArea(handle) } catch { area = 0 }
    let isValid: boolean
    try { isValid = kernel.isValid(handle) } catch { isValid = false }
    let faceCount: number
    let edgeCount: number
    let vertexCount: number
    try { faceCount = kernel.subShapeCount(handle, 'face') } catch { faceCount = 0 }
    try { edgeCount = kernel.subShapeCount(handle, 'edge') } catch { edgeCount = 0 }
    try { vertexCount = kernel.subShapeCount(handle, 'vertex') } catch { vertexCount = 0 }

    if (faceCount > STEP_LIMITS.STEP_MAX_FACES) {
      throw new StepToolsError('step_too_large', `STEP face count exceeds ${STEP_LIMITS.STEP_MAX_FACES}`)
    }

    const faceDetailsList = faceDetails(shape)
    const edgeDetailsList = edgeDetails(shape)
    let faceHandles: BrepHandle[]
    let edgeHandles: BrepHandle[]
    try { faceHandles = kernel.getSubShapes(handle, 'face') } catch { faceHandles = [] }
    try { edgeHandles = kernel.getSubShapes(handle, 'edge') } catch { edgeHandles = [] }
    const hashUpper = Math.max(16, edgeHandles.length * 32)
    const edgeHash = new Map<number, number[]>()
    for (let ei = 0; ei < edgeHandles.length; ei++) {
      try {
        const h = kernel.hashCode(edgeHandles[ei]!, hashUpper)
        const list = edgeHash.get(h) ?? []
        list.push(ei)
        edgeHash.set(h, list)
      } catch {
        /* no hash support: fallback scan */
      }
    }

    const localEdges: StepEdgeRecord[] = []
    for (let ei = 0; ei < edgeDetailsList.length; ei++) {
      const d = edgeDetailsList[ei]!
      const eh = edgeHandles[ei]
      let length: number
      try { length = eh !== undefined ? kernel.curveLength(eh) : 0 } catch { length = 0 }
      const p1: Vec3 = [d.p1[0], d.p1[1], d.p1[2]]
      const p2: Vec3 = [d.p2[0], d.p2[1], d.p2[2]]
      const ebb = eh !== undefined ? edgeWorldBBox(kernel, eh, p1, p2) : [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.min(p1[2], p2[2]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1]), Math.max(p1[2], p2[2])] as BBox6
      const rec: StepEdgeRecord = {
        id: edgeOffset + ei,
        solid: si,
        localIndex: ei,
        curveKind: d.curveKind,
        length,
        p1,
        p2,
        bbox: ebb,
        faceIds: [],
        ...(d.curve ? { curve: { ...d.curve, a: d.a, b: d.b } } : { curve: { a: d.a, b: d.b } }),
      }
      localEdges.push(rec)
    }

    const localFaces: StepFaceRecord[] = []
    for (let fi = 0; fi < faceDetailsList.length; fi++) {
      const d = faceDetailsList[fi]!
      const fh = faceHandles[fi]
      const edgeIdsLocal = fh !== undefined ? collectFaceEdgeIds(kernel, fh, edgeHandles, edgeHash, hashUpper) : []
      const rec: StepFaceRecord = {
        id: faceOffset + fi,
        solid: si,
        localIndex: fi,
        surfaceType: d.surfaceType,
        area: d.area,
        bbox: fh !== undefined ? faceWorldBBox(kernel, fh, bbox) : [...bbox] as BBox6,
        edgeIds: edgeIdsLocal.map((i) => edgeOffset + i),
        ...(d.normal ? { normal: [d.normal[0], d.normal[1], d.normal[2]] as Vec3 } : {}),
        ...(d.axis ? { axis: [d.axis[0], d.axis[1], d.axis[2]] as Vec3 } : {}),
        ...(d.location ? { location: [d.location[0], d.location[1], d.location[2]] as Vec3 } : {}),
        ...(d.radius !== undefined ? { radius: d.radius } : {}),
        ...(d.params ? { params: d.params as unknown as Record<string, unknown> } : {}),
      }
      localFaces.push(rec)
      for (const eLocal of edgeIdsLocal) {
        const er = localEdges[eLocal]
        if (er && !er.faceIds.includes(rec.id)) er.faceIds.push(rec.id)
      }
    }
    for (const f of localFaces) faces.push(f)
    for (const e of localEdges) edges.push(e)

    solidMetrics.push({
      index: si,
      bbox,
      volume,
      area,
      com,
      isValid,
      faceCount,
      edgeCount,
      vertexCount,
      faceIdRange: [faceOffset, faceOffset + localFaces.length],
      edgeIdRange: [edgeOffset, edgeOffset + localEdges.length],
    })
    faceOffset += localFaces.length
    edgeOffset += localEdges.length
    totalVolume += volume
    totalArea += area
    totalsBBox = unionBBox(totalsBBox, bbox)

    try { for (const fh of faceHandles) kernel.release(fh) } catch { /* best-effort */ }
    try { for (const eh of edgeHandles) kernel.release(eh) } catch { /* best-effort */ }
  }

  // Candidate axes: aggregate axis/normal votes from all solids.
  type Vote = { dir: Vec3; origin: Vec3; weight: number; source: string }
  const votes: Vote[] = []
  for (const f of faces) {
    const surface = f.surfaceType.toLowerCase()
    if ((surface === 'cylinder' || surface === 'cone' || surface === 'torus' || surface === 'sphere') && f.axis) {
      const dir = canonicalDir(f.axis)
      if (dir) {
        const solidCom = solidMetrics[f.solid]?.com ?? [0, 0, 0]
        votes.push({ dir, origin: f.location ?? solidCom, weight: 2, source: `${surface}_axis_vote` })
      }
    } else if (surface === 'plane' && f.normal) {
      const dir = canonicalDir(f.normal)
      if (dir) {
        const solidCom = solidMetrics[f.solid]?.com ?? [0, 0, 0]
        votes.push({ dir, origin: solidCom, weight: 1, source: 'plane_normal_vote' })
      }
    }
  }
  type Cluster = { dir: Vec3; originSum: Vec3; weightSum: number; primarySource: string }
  const clusters: Cluster[] = []
  for (const v of votes) {
    const hit = clusters.find((c) => dot(c.dir, v.dir) > 0.9999)
    if (hit) {
      hit.weightSum += v.weight
      hit.originSum = [
        hit.originSum[0] + v.origin[0] * v.weight,
        hit.originSum[1] + v.origin[1] * v.weight,
        hit.originSum[2] + v.origin[2] * v.weight,
      ]
    } else {
      clusters.push({
        dir: v.dir,
        originSum: [v.origin[0] * v.weight, v.origin[1] * v.weight, v.origin[2] * v.weight],
        weightSum: v.weight,
        primarySource: v.source,
      })
    }
  }
  const totalVoteWeight = clusters.reduce((s, c) => s + c.weightSum, 0) || 1
  clusters.sort((a, b) => b.weightSum - a.weightSum || dirKey(a.dir).localeCompare(dirKey(b.dir)))
  const candidateAxes: StepCandidateAxis[] = clusters.slice(0, 6).map((c, i) => ({
    id: `axis-${i}`,
    origin: [c.originSum[0] / c.weightSum, c.originSum[1] / c.weightSum, c.originSum[2] / c.weightSum],
    direction: c.dir,
    score: c.weightSum / totalVoteWeight,
    source: c.primarySource,
  }))
  const axisById = new Map(candidateAxes.map((a) => [a.id, a]))
  for (const f of faces) {
    const probe = f.surfaceType.toLowerCase() === 'plane' ? f.normal : f.axis
    if (!probe) {
      f.axisId = null
      continue
    }
    const match = candidateAxes.find((a) => Math.abs(dot(unitize(probe) ?? [0, 0, 0], a.direction)) > 0.9999)
    f.axisId = match ? match.id : null
  }

  const faceTypeAccum = new Map<string, { count: number; area: number }>()
  for (const f of faces) {
    const key = f.surfaceType.toUpperCase()
    const acc = faceTypeAccum.get(key) ?? { count: 0, area: 0 }
    acc.count += 1
    acc.area += f.area
    faceTypeAccum.set(key, acc)
  }
  const faceTypes = [...faceTypeAccum.entries()]
    .map(([type, v]) => ({ type, count: v.count, area: v.area }))
    .sort((a, b) => b.area - a.area || a.type.localeCompare(b.type))

  const planeNormalKeys = new Map<string, Vec3>()
  const cylinderAxisKeys = new Map<string, Vec3>()
  const radiiSet = new Set<number>()
  const coneAnglesSet = new Set<number>()
  for (const f of faces) {
    const surface = f.surfaceType.toLowerCase()
    if (surface === 'plane' && f.normal) {
      const d = canonicalDir(f.normal)
      if (d) planeNormalKeys.set(dirKey(d), d)
    }
    if ((surface === 'cylinder' || surface === 'cone') && f.axis) {
      const d = canonicalDir(f.axis)
      if (d) cylinderAxisKeys.set(dirKey(d), d)
    }
    if (f.radius !== undefined && surface === 'cylinder') radiiSet.add(round6(f.radius))
    const semi = (f.params as { semiAngle?: number } | undefined)?.semiAngle
    if (surface === 'cone' && typeof semi === 'number' && Number.isFinite(semi)) {
      coneAnglesSet.add(round6((semi * 180) / Math.PI))
    }
  }
  const planeNormals = [...planeNormalKeys.values()].sort((a, b) => dirKey(a).localeCompare(dirKey(b)))
  const cylinderAxes = [...cylinderAxisKeys.values()].sort((a, b) => dirKey(a).localeCompare(dirKey(b)))
  const radii = [...radiiSet].sort((a, b) => a - b)
  const coneHalfAnglesDeg = [...coneAnglesSet].sort((a, b) => a - b)

  const { bands, bandAxisIds, warnings: bandWarnings } = buildBandsForSession(solidShapes, candidateAxes, solidMetrics)
  warnings.push(...bandWarnings)

  const mid: Vec3 = [
    (totalsBBox[0] + totalsBBox[3]) / 2,
    (totalsBBox[1] + totalsBBox[4]) / 2,
    (totalsBBox[2] + totalsBBox[5]) / 2,
  ]
  const sectionPresetSpecs: Array<{ preset: string; point: Vec3; normal: Vec3 }> = [
    { preset: 'xy-mid', point: [mid[0], mid[1], mid[2]], normal: [0, 0, 1] },
    { preset: 'yz-mid', point: [mid[0], mid[1], mid[2]], normal: [1, 0, 0] },
    { preset: 'zx-mid', point: [mid[0], mid[1], mid[2]], normal: [0, 1, 0] },
  ]
  for (const a of candidateAxes) {
    const c = solidMetrics[0]?.com ?? mid
    sectionPresetSpecs.push({ preset: `axial-${a.id}`, point: [...c] as Vec3, normal: a.direction })
  }
  const sectionRecords = computeSectionsForShapes(solidShapes, sectionPresetSpecs)
  const sectionPresets = Object.keys(sectionRecords)

  const coaxial = buildCoaxialGroups(faces, axisById)

  const overview: StepOverview = {
    schemaVersion: 'step-overview@1',
    units: 'mm',
    source: {
      filename,
      bytes: bytes.byteLength,
      sha256,
      sourceUnits,
      solidCount: solidMetrics.length,
    },
    solids: solidMetrics,
    totals: { bbox: totalsBBox, volume: totalVolume, area: totalArea },
    faceTypes,
    vocabulary: { planeNormals, cylinderAxes, radii, coneHalfAnglesDeg },
    candidateAxes,
    capabilities: {
      bandAxes: bandAxisIds,
      sectionPresets,
      groups: ['patterns', 'surface_groups'],
      views: ['front', 'top', 'right', 'iso'],
    },
    warnings,
  }

  const pack: StepAnalysisPack = {
    schemaVersion: 'step-pack@1',
    overview,
    faces,
    edges,
    sections: sectionRecords,
    bands,
    patterns: [],
    surfaceGroups: { coaxial, parallelPairs: [], mirror: [] },
    warnings,
  }

  let disposed = false
  return {
    pack,
    kernel,
    owner,
    solidHandles,
    solidShapes,
    dispose: () => {
      if (disposed) return
      disposed = true
      try { kernel.release(owner) } catch { /* ignore */ }
    },
  }
}

/**
 * 一次性 ingest：返回可 JSON 序列化的 StepAnalysisPack（不暴露内核句柄）。
 * @param input parameter.
 * @returns return value (StepAnalysisPack).
 */
export function buildStepAnalysisPack(input: StepBytesInput): StepAnalysisPack {
  const session = createStepSession(input)
  session.dispose()
  return session.pack
}