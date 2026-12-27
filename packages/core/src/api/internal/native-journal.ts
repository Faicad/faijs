/**
 * R3 native-history driven journal builders.
 *
 * Every role emitted here comes from an authoritative construction mapping or
 * from decoded OCCT `*Indexed` history; anything that cannot be proven exactly
 * returns an explicit `noTracking` journal instead of guessing ordinals.
 */
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepEvolutionData, BrepHandle } from '../../brep/engine/types'
import {
  decodeIndexedLists,
  SubShapeDecodeError,
  type IndexedDecodeLimits,
  type IndexedTargetPosition,
} from '../../brep/subshape-evolution'
import type { Role, TopoJournal, TopoKey, TopoKeyKind } from '../../topology/journal/types'
import type { Shape } from '../../shape/types'
import { journalOfShape } from '../../topology/journal/shape-journal'
import { createBirthJournal, createNoTrackingJournal, listLiveEntries } from '../../topology/journal/overlay-journal'
import {
  filletFaceRole,
  indexedRole,
  instanceRole,
  namedRole,
  normalizeRole,
  roleIndexKey,
} from '../../topology/journal/role'
import type { HistoryMapping, SubShapeHistory } from '../../topology/journal/overlay-journal'

/** The three topology sub-shape kinds tracked by the journal (face / edge / vertex). */
const KINDS: readonly TopoKeyKind[] = ['face', 'edge', 'vertex']

function countsOf(kernel: BrepEngineApi, solid: BrepHandle): Record<TopoKeyKind, number> {
  return {
    face: kernel.getSubShapes(solid, 'face').length,
    edge: kernel.getSubShapes(solid, 'edge').length,
    vertex: kernel.getSubShapes(solid, 'vertex').length,
  }
}

function releaseAll(kernel: BrepEngineApi, handles: readonly BrepHandle[]): void {
  for (const h of handles) {
    try { kernel.release(h) } catch { /* already released */ }
  }
}

function singleTargetFace(
  targets: readonly IndexedTargetPosition[] | undefined,
): number | undefined {
  if (!targets) return undefined
  const faces = targets.filter((t) => t.kindNum === 4)
  if (faces.length !== 1) return undefined
  return faces[0]!.position
}

/**
 * Builds an extrude birth journal from OCCT `extrudeWithHistory`.
 *
 * 0-based profile edge ordinal = contour segment index (outer loop first, then
 * inner loops in array order; each loop in wire traversal order):
 * - segment i generates wall face `indexed('wall', i)`;
 * - `firstShapeIndexed` / `lastShapeIndexed` give the two caps (`cap-bottom`
 *   lower along the extrusion normal, `cap-top` higher);
 * - output edges lying on cap-bottom + wall i get `prof-bottom:i`, cap-top +
 *   wall i get `prof-top:i`, two adjacent walls k-1 / k get `side-edge:k`;
 * - vertices shared by prof-bottom edges k-1 / k get `corner-bottom:k`, same
 *   for `corner-top:k`.
 *
 * Any missing/ambiguous mapping yields explicit `noTracking` (never guesses).
 * @param opts - kernel, output solid, profile face, native evolution, origin, normal.
 * @returns TopoJournal.
 */
export function buildExtrudeJournalFromHistory(opts: {
  readonly kernel: BrepEngineApi
  readonly solid: BrepHandle
  readonly profile: BrepHandle
  readonly evo: BrepEvolutionData
  readonly origin: string
  readonly normal: readonly [number, number, number]
  readonly op?: string
}): TopoJournal {
  const { kernel, solid, profile, evo, origin, normal } = opts
  const op = opts.op ?? 'extrude'
  const profileEdges = kernel.getSubShapes(profile, 'edge')
  const outCounts = countsOf(kernel, solid)
  const inputCounts = new Map<number, number>([[0, profileEdges.length]])
  releaseAll(kernel, profileEdges)
  const limits: IndexedDecodeLimits = {
    inputCounts,
    outputCounts: { face: outCounts.face, edge: outCounts.edge, vertex: outCounts.vertex },
  }

  let wallBySegment: number[]
  try {
    const decoded = decodeIndexedLists(
      {
        modifiedIndexed: evo.edgeModifiedIndexed,
        generatedIndexed: evo.edgeGeneratedIndexed,
        deletedIndexed: evo.edgeDeletedIndexed,
      },
      { targetKind: 4, sourceKind: 'edge' },
      limits,
    )
    const gen = decoded.generated.get(0)
    if (!gen || gen.size !== profileEdges.length) return createNoTrackingJournal()
    wallBySegment = new Array<number>(profileEdges.length)
    for (let i = 0; i < profileEdges.length; i++) {
      const faceOrdinal = singleTargetFace(gen.get(i))
      if (faceOrdinal === undefined) return createNoTrackingJournal()
      wallBySegment[i] = faceOrdinal
    }
  } catch (err) {
    if (err instanceof SubShapeDecodeError) return createNoTrackingJournal()
    throw err
  }
  const segCount = wallBySegment.length
  if (segCount === 0) return createNoTrackingJournal()
  if (new Set(wallBySegment).size !== segCount) return createNoTrackingJournal()

  const firstCaps = (evo.firstShapeIndexed ?? []).filter((p) => p < outCounts.face)
  const lastCaps = (evo.lastShapeIndexed ?? []).filter((p) => p < outCounts.face)
  if (firstCaps.length !== 1 || lastCaps.length !== 1) return createNoTrackingJournal()
  const capA = firstCaps[0]!
  const capB = lastCaps[0]!
  if (capA === capB) return createNoTrackingJournal()

  const outputFaces = kernel.getSubShapes(solid, 'face')
  const outputEdges = kernel.getSubShapes(solid, 'edge')
  const outputVerts = kernel.getSubShapes(solid, 'vertex')
  const faceEdges: BrepHandle[][] = []
  try {
    const capACom = kernel.surfaceCenterOfMass(outputFaces[capA]!)
    const capBCom = kernel.surfaceCenterOfMass(outputFaces[capB]!)
    const tA = capACom.x * normal[0] + capACom.y * normal[1] + capACom.z * normal[2]
    const tB = capBCom.x * normal[0] + capBCom.y * normal[1] + capBCom.z * normal[2]
    const bottomFace = tA <= tB ? capA : capB
    const topFace = bottomFace === capA ? capB : capA

    for (const f of outputFaces) faceEdges.push(kernel.getSubShapes(f, 'edge'))

    const wallOrdinalToSegment = new Map<number, number>()
    for (let i = 0; i < segCount; i++) wallOrdinalToSegment.set(wallBySegment[i]!, i)

    const faceEntries: Array<{ role: ReturnType<typeof indexedRole>; ordinal: number }> = [
      { role: namedRole('cap-bottom'), ordinal: bottomFace },
      { role: namedRole('cap-top'), ordinal: topFace },
    ]
    for (let i = 0; i < segCount; i++) {
      faceEntries.push({ role: indexedRole('wall', i), ordinal: wallBySegment[i]! })
    }

    type EdgeRoleCandidate = { role: ReturnType<typeof indexedRole>; ordinal: number }
    const edgeCandidates: EdgeRoleCandidate[] = []
    for (let ei = 0; ei < outputEdges.length; ei++) {
      const edge = outputEdges[ei]!
      const adjFaces: number[] = []
      for (let fi = 0; fi < outputFaces.length; fi++) {
        if (faceEdges[fi]!.some((fe) => kernel.isSame(fe, edge))) adjFaces.push(fi)
      }
      if (adjFaces.length !== 2) continue
      const hasBottom = adjFaces.includes(bottomFace)
      const hasTop = adjFaces.includes(topFace)
      const wallSegs = adjFaces.length === 2
        ? adjFaces.map((f) => wallOrdinalToSegment.get(f)).filter((s): s is number => s !== undefined)
        : []
      if (hasBottom && !hasTop && wallSegs.length === 1) {
        edgeCandidates.push({ role: indexedRole('prof-bottom', wallSegs[0]!), ordinal: ei })
      } else if (hasTop && !hasBottom && wallSegs.length === 1) {
        edgeCandidates.push({ role: indexedRole('prof-top', wallSegs[0]!), ordinal: ei })
      } else if (!hasBottom && !hasTop && wallSegs.length === 2) {
        const [a, b] = wallSegs as [number, number]
        let k: number | undefined
        if (segCount > 2 && (a + 1) % segCount === b) k = b
        else if (segCount > 2 && (b + 1) % segCount === a) k = a
        if (k !== undefined) edgeCandidates.push({ role: indexedRole('side-edge', k), ordinal: ei })
      }
    }
    const edgeEntries = uniqueByRole(edgeCandidates)

    // Vertex roles derived from prof-bottom / prof-top edge identifiers.
    const edgeRolesByOrdinal = new Map<number, { base: string; index: number }>()
    for (const e of edgeEntries) {
      if (e.role.type === 'indexed' && (e.role.base === 'prof-bottom' || e.role.base === 'prof-top')) {
        edgeRolesByOrdinal.set(e.ordinal, { base: e.role.base, index: e.role.index })
      }
    }
    const edgeVerts: BrepHandle[][] = outputEdges.map((e) => kernel.getSubShapes(e, 'vertex'))
    type VertexCandidate = { role: ReturnType<typeof indexedRole>; ordinal: number }
    const vertexCandidates: VertexCandidate[] = []
    try {
      for (let vi = 0; vi < outputVerts.length; vi++) {
        const vertex = outputVerts[vi]!
        const bottomIdx: number[] = []
        const topIdx: number[] = []
        for (let ei = 0; ei < outputEdges.length; ei++) {
          if (!edgeVerts[ei]!.some((v) => kernel.isSame(v, vertex))) continue
          const r = edgeRolesByOrdinal.get(ei)
          if (!r) continue
          if (r.base === 'prof-bottom') bottomIdx.push(r.index)
          else if (r.base === 'prof-top') topIdx.push(r.index)
        }
        const fromPair = (idx: number[]): number | undefined => {
          if (idx.length !== 2) return undefined
          const [a, b] = idx as [number, number]
          if (segCount > 1 && (a + 1) % segCount === b) return b
          if (segCount > 1 && (b + 1) % segCount === a) return a
          return undefined
        }
        const bv = fromPair(bottomIdx)
        const tv = fromPair(topIdx)
        if (bv !== undefined) vertexCandidates.push({ role: indexedRole('corner-bottom', bv), ordinal: vi })
        else if (tv !== undefined) vertexCandidates.push({ role: indexedRole('corner-top', tv), ordinal: vi })
      }
    } finally {
      for (const vs of edgeVerts) releaseAll(kernel, vs)
    }
    const vertexEntries = uniqueByRole(vertexCandidates)

    const journal = createBirthJournal({
      origin,
      faces: faceEntries,
      edges: edgeEntries,
      vertices: vertexEntries,
      lastOp: { op },
      opKind: op,
    })
    return journal
  } finally {
    for (const es of faceEdges) releaseAll(kernel, es)
    releaseAll(kernel, outputFaces)
    releaseAll(kernel, outputEdges)
    releaseAll(kernel, outputVerts)
  }
}

function uniqueByRole<T extends { role: ReturnType<typeof indexedRole>; ordinal: number }>(list: readonly T[]): T[] {
  const counts = new Map<string, number>()
  for (const item of list) {
    const k = roleIndexKey(item.role)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return list.filter((item) => counts.get(roleIndexKey(item.role)) === 1)
}

/**
 * Decodes OCCT face + edge `*Indexed` history into `SubShapeHistory` mappings
 * for `propagateJournal`. Returns `undefined` on corrupt history.
 * @param opts - kernel, input/output solids, native evolution.
 * @returns SubShapeHistory or undefined.
 */
export function decodeDirectEditHistory(opts: {
  readonly kernel: BrepEngineApi
  readonly inputSolids: readonly BrepHandle[]
  readonly outputSolid: BrepHandle
  readonly evo: BrepEvolutionData
  /** Kernel input index whose evolution feeds journal input index 0 (default 0). */
  readonly journalInputIndex?: number
  /** Precomputed per-input counts when input handles are no longer alive. */
  readonly inputCountOverrides?: readonly { readonly face: number; readonly edge: number }[]
}): SubShapeHistory | undefined {
  const { kernel, inputSolids, outputSolid, evo } = opts
  const journalInputIndex = opts.journalInputIndex ?? 0
  const inCounts = opts.inputCountOverrides !== undefined
    ? opts.inputCountOverrides.map((c) => ({ face: c.face, edge: c.edge, vertex: 0 }))
    : inputSolids.map((s) => countsOf(kernel, s))
  const outCounts = countsOf(kernel, outputSolid)
  const outputCounts = { face: outCounts.face, edge: outCounts.edge, vertex: outCounts.vertex }
  const faceLimits: IndexedDecodeLimits = {
    inputCounts: new Map(inCounts.map((c, i) => [i, c.face])),
    outputCounts,
  }
  const edgeLimits: IndexedDecodeLimits = {
    inputCounts: new Map(inCounts.map((c, i) => [i, c.edge])),
    outputCounts,
  }
  const modified: HistoryMapping[] = []
  const deleted: HistoryMapping[] = []
  try {
    const faceDecoded = decodeIndexedLists(
      {
        modifiedIndexed: evo.modifiedIndexed,
        generatedIndexed: evo.generatedIndexed,
        deletedIndexed: evo.deletedIndexed,
      },
      { targetKind: 4, sourceKind: 'face' },
      faceLimits,
    )
    for (const [input, byOrdinal] of faceDecoded.modified) {
      if (input !== journalInputIndex) continue
      for (const [ordinal, targets] of byOrdinal) {
        const outs = targets.filter((t) => t.kindNum === 4).map((t) => t.position)
        modified.push({ kind: 'face', inputIndex: 0, inputOrdinal: ordinal, outputs: outs })
      }
    }
    for (const [input, ordinals] of faceDecoded.deleted) {
      if (input !== journalInputIndex) continue
      for (const ordinal of ordinals) {
        deleted.push({ kind: 'face', inputIndex: 0, inputOrdinal: ordinal, outputs: [] })
      }
    }
    const edgeDecoded = decodeIndexedLists(
      {
        modifiedIndexed: [...(evo.edgeModifiedIndexed ?? []), ...(evo.edgeGeneratedIndexed ?? [])],
        deletedIndexed: evo.edgeDeletedIndexed,
      },
      { targetKind: 6, sourceKind: 'edge' },
      edgeLimits,
    )
    for (const [input, byOrdinal] of edgeDecoded.modified) {
      if (input !== journalInputIndex) continue
      for (const [ordinal, targets] of byOrdinal) {
        const outs = targets.filter((t) => t.kindNum === 6).map((t) => t.position)
        if (outs.length > 0) modified.push({ kind: 'edge', inputIndex: 0, inputOrdinal: ordinal, outputs: outs })
      }
    }
    for (const [input, ordinals] of edgeDecoded.deleted) {
      if (input !== journalInputIndex) continue
      for (const ordinal of ordinals) {
        deleted.push({ kind: 'edge', inputIndex: 0, inputOrdinal: ordinal, outputs: [] })
      }
    }
  } catch (err) {
    if (err instanceof SubShapeDecodeError) return undefined
    throw err
  }
  return { modified, deleted }
}

/**
 * Builds exact `fillet-face` roles from OCCT `edgeGeneratedIndexed` / face
 * generated targets: only a generated face with exactly one causal parent input
 * edge (which itself has a unique alive input journal key) receives a role.
 * @param opts - kernel, input solid, input journal, native evolution, output origin, generated face ordinals.
 * @returns generated role specs (empty when origin is undefined or no causal match).
 */
export function filletFaceRolesFromHistory(opts: {
  readonly kernel: BrepEngineApi
  readonly inputSolid: BrepHandle
  readonly inputJournal: TopoJournal
  readonly evo: BrepEvolutionData
  readonly outOrigin: string | undefined
  readonly generatedFaceOrdinals: ReadonlySet<number>
}): Array<{ key: TopoKey; ordinal: number }> {
  const { kernel, inputSolid, inputJournal, evo, outOrigin, generatedFaceOrdinals } = opts
  if (outOrigin === undefined || generatedFaceOrdinals.size === 0) return []
  const inEdgeCount = kernel.getSubShapes(inputSolid, 'edge').length
  const outputSolid = evo.result
  const outCounts = countsOf(kernel, outputSolid)
  const limits: IndexedDecodeLimits = {
    inputCounts: new Map([[0, inEdgeCount]]),
    outputCounts: { face: outCounts.face, edge: outCounts.edge, vertex: outCounts.vertex },
  }
  let faceToParentEdges: Map<number, Set<number>>
  try {
    const decoded = decodeIndexedLists(
      { generatedIndexed: evo.edgeGeneratedIndexed, modifiedIndexed: evo.edgeModifiedIndexed },
      { targetKind: 4, sourceKind: 'edge' },
      limits,
    )
    faceToParentEdges = new Map()
    for (const [input, byOrdinal] of decoded.generated) {
      if (input !== 0) continue
      for (const [ordinal, targets] of byOrdinal) {
        for (const t of targets) {
          if (t.kindNum !== 4) continue
          let set = faceToParentEdges.get(t.position)
          if (!set) { set = new Set(); faceToParentEdges.set(t.position, set) }
          set.add(ordinal)
        }
      }
    }
  } catch (err) {
    if (err instanceof SubShapeDecodeError) return []
    throw err
  }
  const keyByEdgeOrdinal = new Map<number, TopoKey>()
  for (const { origin, entity } of listLiveEntries(inputJournal, 'edge')) {
    if (entity.ordinals.length !== 1 || entity.state !== 'alive') continue
    keyByEdgeOrdinal.set(entity.ordinals[0]!, { kind: 'edge', origin, role: entity.role })
  }
  const roles: Array<{ key: TopoKey; ordinal: number }> = []
  for (const faceOrdinal of generatedFaceOrdinals) {
    const parents = faceToParentEdges.get(faceOrdinal)
    if (!parents || parents.size !== 1) continue
    const parentOrdinal = [...parents][0]!
    const parent = keyByEdgeOrdinal.get(parentOrdinal)
    if (parent === undefined) continue
    const role = normalizeRole(filletFaceRole(parent), 'face')
    if (role.type !== 'fillet-face') continue
    roles.push({ key: { kind: 'face', origin: outOrigin, role }, ordinal: faceOrdinal })
  }
  return roles
}

/**
 * Builds a birth journal for a primitive-like op from explicit face/edge/vertex
 * role entries gated by `hasRoleSupport`.
 * @param input - birth parameters.
 * @returns TopoJournal.
 */
export function birthJournalFromExact(input: {
  readonly origin: string | undefined
  readonly opKind: string
  readonly lastOp: string
  readonly faces?: readonly { role: ReturnType<typeof namedRole>; ordinal: number }[]
  readonly edges?: readonly { role: ReturnType<typeof indexedRole>; ordinal: number }[]
  readonly vertices?: readonly { role: ReturnType<typeof indexedRole>; ordinal: number }[]
}): TopoJournal {
  if (input.origin === undefined) return createNoTrackingJournal()
  return createBirthJournal({
    origin: input.origin,
    faces: input.faces,
    edges: input.edges,
    vertices: input.vertices,
    lastOp: { op: input.lastOp },
    opKind: input.opKind,
  })
}

/**
 * Builds an exact pattern journal from the kernel's per-slot handles (the
 * definition slots returned by linearPattern / circularPattern / gridPattern /
 * rectangularPattern / mirrorJoin before fusing).
 *
 * For each slot k and input sub-shape ordinal i with a unique alive input key,
 * the slot sub-shape hash must resolve to exactly one output ordinal; otherwise
 * the mapping is ambiguous and returns explicit noTracking. Emits
 * `instance(baseRole, k)` on the output origin.
 * @param opts - kernel, input shape journal, slot handles, output solid, origin, op name.
 * @returns TopoJournal.
 */
export function buildPatternJournalFromSlots(opts: {
  readonly kernel: BrepEngineApi
  readonly input: Shape
  readonly inputSolid: BrepHandle
  readonly slots: readonly BrepHandle[]
  readonly outputSolid: BrepHandle
  readonly origin: string | undefined
  readonly opKind: string
}): TopoJournal {
  const { kernel, inputSolid, slots, outputSolid, origin, opKind } = opts
  if (origin === undefined || slots.length === 0) return createNoTrackingJournal()
  const inputJournal = journalOfShape(opts.input)
  if (inputJournal === undefined || inputJournal.noTracking === true) return createNoTrackingJournal()
  const HASH_BOUND = 2147483647
  const entriesByKind: Record<TopoKeyKind, Array<{ role: Role; ordinal: number }>> = {
    face: [],
    edge: [],
    vertex: [],
  }
  for (const kind of KINDS) {
    const byOrdinal = new Map<number, Role>()
    for (const { entity } of listLiveEntries(inputJournal, kind)) {
      if (entity.state !== 'alive' || entity.ordinals.length !== 1) continue
      byOrdinal.set(entity.ordinals[0]!, entity.role)
    }
    for (const [ordinal, role] of byOrdinal) entriesByKind[kind].push({ role, ordinal })
  }

  const faces: Array<{ role: Role; ordinal: number }> = []
  const edges: Array<{ role: Role; ordinal: number }> = []
  const vertices: Array<{ role: Role; ordinal: number }> = []
  const targetByKind: Record<TopoKeyKind, Array<{ role: Role; ordinal: number }>> = {
    face: faces,
    edge: edges,
    vertex: vertices,
  }
  for (const kind of KINDS) {
    const inputShapes = kernel.getSubShapes(inputSolid, kind).length
    if (inputShapes === 0) continue
    const outHashes = Array.from(kernel.subShapeHashes(outputSolid, kind, HASH_BOUND))
    const outOrdinalsByHash = new Map<number, number[]>()
    for (let oi = 0; oi < outHashes.length; oi++) {
      const h = outHashes[oi]!
      const list = outOrdinalsByHash.get(h)
      if (list) list.push(oi)
      else outOrdinalsByHash.set(h, [oi])
    }
    for (let k = 0; k < slots.length; k++) {
      const slot = slots[k]!
      const slotShapeCount = kernel.getSubShapes(slot, kind).length
      if (slotShapeCount !== inputShapes) return createNoTrackingJournal()
      const slotHashes = Array.from(kernel.subShapeHashes(slot, kind, HASH_BOUND))
      if (slotHashes.length !== inputShapes) return createNoTrackingJournal()
      for (const entry of entriesByKind[kind]) {
        const h = slotHashes[entry.ordinal]
        if (h === undefined) return createNoTrackingJournal()
        const matches = outOrdinalsByHash.get(h)
        if (!matches || matches.length !== 1) return createNoTrackingJournal()
        targetByKind[kind].push({ role: instanceRole(entry.role, k), ordinal: matches[0]! })
      }
    }
  }
  if (faces.length === 0 && edges.length === 0 && vertices.length === 0) return createNoTrackingJournal()
  return createBirthJournal({
    origin,
    faces,
    edges,
    vertices,
    lastOp: { op: opKind },
    opKind,
  })
}

export { KINDS }