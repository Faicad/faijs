/**
 * Internal helpers for attaching TopoJournal identity to op outputs.
 */
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { Shape } from '../../shape/types'
import { assignPrimitiveRoles } from '../../topology/journal/primitive-roles'
import type { TopoErrorCode } from '../../topology/naming/types'
import { TopoKeyError, type Role, type TopoJournal, type TopoKey, type TopoKeyKind } from '../../topology/journal/types'
import { namedRole, normalizeRole, xsectRole, filletRimRole, incidentRole, roleIndexKey, sameRole, topoKeyIndexKey } from '../../topology/journal/role'
import { resolveOpOrigin, validateExplicitOriginKey } from '../../topology/journal/origin-context'
import { createBirthJournal, createNoTrackingJournal, listLiveEntries, propagateJournal, rebaseJournalOrigin } from '../../topology/journal/overlay-journal'
import type { EngineId } from '../../topology/journal/support-table'
import { journalOfShape, setJournalOfShape, setUntrackedJournal } from '../../topology/journal/shape-journal'
import { brepOf } from '../../shape'

const ALL_HASHES = 2147483647
const KINDS: readonly TopoKeyKind[] = ['face', 'edge', 'vertex']

/**
 *  Reads sub-shape counts and hashes for one solid.
 * @param kernel - kernel value.
 * @param solid - solid value.
 * @returns {
  counts: Record<TopoKeyKind, number>
  hashes: Partial<Record<TopoKeyKind, readonly number[]>>
}
 */
export function subShapeSnapshot(
  kernel: BrepEngineApi,
  solid: BrepHandle,
): {
  counts: Record<TopoKeyKind, number>
  hashes: Partial<Record<TopoKeyKind, readonly number[]>>
} {
  const counts: Record<TopoKeyKind, number> = { face: 0, edge: 0, vertex: 0 }
  const hashes: Partial<Record<TopoKeyKind, readonly number[]>> = {}
  for (const kind of KINDS) {
    const shapes = kernel.getSubShapes(solid, kind)
    counts[kind] = shapes.length
    try {
      hashes[kind] = kernel.subShapeHashes(solid, kind, ALL_HASHES)
    } catch {
      // Engine without hash support: omit this channel.
    }
    for (const h of shapes) {
      try { kernel.release(h) } catch { /* already released */ }
    }
  }
  return { counts, hashes }
}

/**
 *  Attaches a journal to a shape (no-op when journal is undefined).
 * @param shape - shape value.
 * @param journal - journal value.
 */
export function attachJournal(shape: Shape | undefined, journal: TopoJournal | undefined): void {
  if (shape && journal) setJournalOfShape(shape, journal)
}

/**
 *  Marks an output shape as no-tracking explicitly.
 * @param shape - shape value.
 */
export function attachNoTracking(shape: Shape | undefined): void {
  if (shape) setUntrackedJournal(shape)
}

/**
 * Builds a construct op's birth journal from its semantic primitive roles.
 *
 * @param op - the construct op name ('torus' / 'ellipsoid' / 'makeBaseBox').
 * @param kernel - the BREP kernel.
 * @param solid - the freshly constructed solid.
 * @param origin - the owning origin (defaults to the current statement origin).
 * @returns the birth journal (noTracking when the op has no semantic faces).
 */
export function buildConstructBirthJournal(
  op: string,
  kernel: BrepEngineApi,
  solid: BrepHandle,
  origin: string | undefined,
): TopoJournal {
  const roles = assignPrimitiveRoles(kernel, solid, op)
  return buildPrimitiveBirthJournal(op, kernel, solid, origin, roles)
}

function roleNameOf(roleText: string): string | undefined {
  return /^[A-Za-z][A-Za-z0-9_-]*$/.test(roleText) ? roleText : undefined
}

/**
 * Builds a birth journal for a primitive solid. Faces use the semantic role
 * names already assigned by the legacy naming table; edges/vertices derive
 * `adjacent` roles from face adjacency (cone apex uses the named `apex` role).
 * @param op - op value.
 * @param kernel - kernel value.
 * @param solid - solid value.
 * @param origin - origin value.
 * @param roles - roles value.
 * @returns TopoJournal
 */
export function buildPrimitiveBirthJournal(
  op: string,
  kernel: BrepEngineApi,
  solid: BrepHandle,
  origin: string | undefined,
  roles?: ReadonlyMap<string, unknown>,
): TopoJournal {
  if (origin === undefined) return createNoTrackingJournal()
  const faceShapes = kernel.getSubShapes(solid, 'face')
  const edgeShapes = kernel.getSubShapes(solid, 'edge')
  const vertexShapes = kernel.getSubShapes(solid, 'vertex')
  try {
    const faceHashes = kernel.subShapeHashes(solid, 'face', ALL_HASHES)
    const roleByFace = new Map<number, string>()
    const faceEntries: Array<{ role: Role; ordinal: number; hashes?: readonly number[] }> = []
    if (roles !== undefined) {
      for (const [roleText, raw] of roles) {
        const name = roleNameOf(roleText)
        if (name === undefined) continue
        const entry = raw as { readonly hashes?: readonly number[] } | readonly number[]
        const entryHashes = Array.isArray(entry) ? (entry as readonly number[]) : (entry as { readonly hashes?: readonly number[] }).hashes
        if (!entryHashes || entryHashes.length !== 1) continue
        const ordinal = faceHashes.findIndex((h) => h === entryHashes[0])
        if (ordinal < 0 || roleByFace.has(ordinal)) continue
        roleByFace.set(ordinal, name)
        faceEntries.push({ role: namedRole(name), ordinal, hashes: [entryHashes[0]!] })
      }
    }
    if (faceEntries.length === 0) return createNoTrackingJournal()

    const faceEdges = faceShapes.map((face) => {
      const edges = kernel.getSubShapes(face, 'edge')
      const result = { edges, face }
      return result
    })
    const edgeEntries: Array<{ role: Role; ordinal: number }> = []
    for (let ei = 0; ei < edgeShapes.length; ei++) {
      const edge = edgeShapes[ei]!
      const adjacentNames: string[] = []
      for (let fi = 0; fi < faceShapes.length; fi++) {
        const name = roleByFace.get(fi)
        if (name === undefined) continue
        const edgesOfFace = faceEdges[fi]!.edges
        if (edgesOfFace.some((fe) => kernel.isSame(fe, edge))) {
          if (!adjacentNames.includes(name)) adjacentNames.push(name)
        }
      }
      if (adjacentNames.length < 2) continue
      const role = normalizeRole({ type: 'adjacent', faces: adjacentNames.map((n) => namedRole(n)) }, 'edge')
      edgeEntries.push({ role, ordinal: ei })
    }

    const vertexEntries: Array<{ role: Role; ordinal: number }> = []
    if (op === 'box' || op === 'wedge') {
      for (let vi = 0; vi < vertexShapes.length; vi++) {
        const vertex = vertexShapes[vi]!
        const adjacentNames: string[] = []
        for (let fi = 0; fi < faceShapes.length; fi++) {
          const name = roleByFace.get(fi)
          if (name === undefined) continue
          const vertsOfFace = kernel.getSubShapes(faceShapes[fi]!, 'vertex')
          if (vertsOfFace.some((fv) => kernel.isSame(fv, vertex)) && !adjacentNames.includes(name)) {
            adjacentNames.push(name)
          }
          for (const fv of vertsOfFace) {
            try { kernel.release(fv) } catch { /* ignore */ }
          }
        }
        if (adjacentNames.length >= 3) {
          const role = normalizeRole({ type: 'adjacent', faces: adjacentNames.map((n) => namedRole(n)) }, 'vertex')
          vertexEntries.push({ role, ordinal: vi })
        }
      }
    } else if (op === 'cone') {
      const lateralIndex = [...roleByFace.entries()].find(([, name]) => name === 'lateral')?.[0]
      const bottomIndex = [...roleByFace.entries()].find(([, name]) => name === 'bottom')?.[0]
      if (lateralIndex !== undefined) {
        const lateralVerts = kernel.getSubShapes(faceShapes[lateralIndex]!, 'vertex')
        const bottomVerts = bottomIndex !== undefined ? kernel.getSubShapes(faceShapes[bottomIndex]!, 'vertex') : []
        for (let vi = 0; vi < vertexShapes.length; vi++) {
          const vertex = vertexShapes[vi]!
          const inLateral = lateralVerts.some((v) => kernel.isSame(v, vertex))
          const inBottom = bottomVerts.some((v) => kernel.isSame(v, vertex))
          if (inLateral && !inBottom) vertexEntries.push({ role: namedRole('apex'), ordinal: vi })
        }
        for (const v of lateralVerts) { try { kernel.release(v) } catch { /* ignore */ } }
        for (const v of bottomVerts) { try { kernel.release(v) } catch { /* ignore */ } }
      }
    }

    const journal = createBirthJournal({
      origin,
      faces: faceEntries,
      edges: edgeEntries,
      vertices: vertexEntries,
      lastOp: { op },
      opKind: op,
    })
    // Release derived per-face edge arrays.
    for (const fe of faceEdges) {
      for (const h of fe.edges) {
        try { kernel.release(h) } catch { /* ignore */ }
      }
    }
    return journal
  } finally {
    for (const h of faceShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    for (const h of edgeShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    for (const h of vertexShapes) { try { kernel.release(h) } catch { /* ignore */ } }
  }
}

/**
 * Propagates an input journal through an identity-preserving transform.
 * Returns the output journal, or undefined when the input has no journal.
 * @param kernel - kernel value.
 * @param input - input value.
 * @param output - output value.
 * @param op - op value.
 * @returns TopoJournal | undefined
 */
/**
 * Rebases every origin in a propagated journal when an explicit originKey is
 * supplied (including nested Role trees and tombstones); inherits source
 * origins otherwise.
 * @param journal - propagated journal.
 * @param originKey - raw explicit originKey option (may be undefined).
 * @returns rebased or unchanged journal.
 */
export function rebaseIfExplicitOriginKey(
  journal: TopoJournal | undefined,
  originKey: unknown,
): TopoJournal | undefined {
  if (journal === undefined || journal.noTracking === true) return journal
  const key = validateExplicitOriginKey(originKey)
  if (key === undefined) return journal
  return rebaseJournalOrigin(journal, key)
}

/**
 * Propagates a journal through a rigid/identity transform and optionally rebases
 * it to an explicit originKey.
 * @param kernel - BREP engine API.
 * @param input - source Shape.
 * @param output - transformed Shape.
 * @param op - op name recorded as lastOp.
 * @param originKey - raw explicit originKey option (may be undefined).
 * @returns propagated TopoJournal or undefined when unavailable.
 */
export function propagateIdentityJournal(
  kernel: BrepEngineApi,
  input: Shape,
  output: Shape,
  op: string,
  originKey?: unknown,
): TopoJournal | undefined {
  const source = journalOfShape(input)
  if (source === undefined) return undefined
  const inputSolid = brepOf(input) as BrepHandle | undefined
  const outputSolid = brepOf(output) as BrepHandle | undefined
  if (inputSolid === undefined || outputSolid === undefined) return undefined
  const inSnapshot = subShapeSnapshot(kernel, inputSolid)
  const outSnapshot = subShapeSnapshot(kernel, outputSolid)
  const journal = propagateJournal({
    inputs: [{ journal: source, counts: inSnapshot.counts, hashes: inSnapshot.hashes }],
    output: { counts: outSnapshot.counts, hashes: outSnapshot.hashes },
    identityByOrdinal: true,
    lastOp: { op },
    opKind: op,
  })
  return rebaseIfExplicitOriginKey(journal, originKey)
}

/**
 *  Propagates a journal through an op with explicit history, generated roles and origin.
 * @param input - input value.
 * @returns TopoJournal | undefined
 */
export function propagateTrackedJournal(input: {
  kernel: BrepEngineApi
  inputs: readonly Shape[]
  outputShape: Shape
  history?: Parameters<typeof propagateJournal>[0]['history']
  origin?: string
  generatedRoles?: Parameters<typeof propagateJournal>[0]['output']['generatedRoles']
  lastOp?: import('../../topology/journal/types').JournalLastOp
  opKind?: string
  engineId?: EngineId
  explicitOriginKey?: unknown
}): TopoJournal | undefined {
  const { kernel, inputs, outputShape } = input
  const inputJournals = inputs.map((s) => journalOfShape(s))
  if (inputJournals.every((j) => j === undefined)) return undefined
  const outputSolid = brepOf(outputShape) as BrepHandle | undefined
  if (outputSolid === undefined) return undefined
  const outSnapshot = subShapeSnapshot(kernel, outputSolid)
  const inputSpecs = inputs.map((shape, idx) => {
    const solid = brepOf(shape) as BrepHandle | undefined
    const snap = solid ? subShapeSnapshot(kernel, solid) : undefined
    return {
      journal: inputJournals[idx],
      ...(snap ? { counts: snap.counts, hashes: snap.hashes } : {}),
    }
  })
  const journal = propagateJournal({
    inputs: inputSpecs,
    output: {
      counts: outSnapshot.counts,
      hashes: outSnapshot.hashes,
      ...(input.generatedRoles ? { generatedRoles: input.generatedRoles } : {}),
    },
    ...(input.history ? { history: input.history } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.lastOp !== undefined ? { lastOp: input.lastOp } : {}),
    ...(input.opKind !== undefined || input.lastOp !== undefined
      ? { opKind: input.opKind ?? input.lastOp!.op }
      : {}),
    ...(input.engineId !== undefined ? { engineId: input.engineId } : {}),
  })
  return rebaseIfExplicitOriginKey(journal, input.explicitOriginKey)
}

/**
 *  Error helper for callers that need a typed code.
 * @param code - code value.
 * @returns code is TopoErrorCode
 */
export function isTopoErrorCode(code: string): code is TopoErrorCode {
  return code.startsWith('E_TOPO_')
}

/**
 *  Converts a legacy face-evolution map into journal history entries for a single input.
 * @param faceEvolution - faceEvolution value.
 * @returns {
  modified: Array<{ kind: 'face'; inputIndex: number; inputOrdinal: number; outputs: readonly number[] }>
  deleted: Array<{ kind: 'face'; inputIndex: number; inputOrdinal: number; outputs: readonly number[] }>
}
 */
export function historyFromFaceEvolution(
  faceEvolution: ReadonlyMap<number, readonly number[]>,
): {
  modified: Array<{ kind: 'face'; inputIndex: number; inputOrdinal: number; outputs: readonly number[] }>
  deleted: Array<{ kind: 'face'; inputIndex: number; inputOrdinal: number; outputs: readonly number[] }>
} {
  const modified: Array<{ kind: 'face'; inputIndex: number; inputOrdinal: number; outputs: readonly number[] }> = []
  const deleted: Array<{ kind: 'face'; inputIndex: number; inputOrdinal: number; outputs: readonly number[] }> = []
  for (const [inOrdinal, outs] of faceEvolution) {
    if (outs.length === 0) {
      deleted.push({ kind: 'face', inputIndex: 0, inputOrdinal: inOrdinal, outputs: [] })
    } else {
      modified.push({ kind: 'face', inputIndex: 0, inputOrdinal: inOrdinal, outputs: [...outs] })
    }
  }
  return { modified, deleted }
}

/**
 *  Returns 0-based face ordinals that are new (neither surviving input hash nor modified target).
 * @param kernel - kernel value.
 * @param inputHandle - inputHandle value.
 * @param outputHandle - outputHandle value.
 * @param faceEvolution - faceEvolution value.
 * @returns number[]
 */
export function generatedFaceOrdinals(
  kernel: BrepEngineApi,
  inputHandle: BrepHandle,
  outputHandle: BrepHandle,
  faceEvolution: ReadonlyMap<number, readonly number[]>,
): number[] {
  const inputHashes = new Set<number>(kernel.subShapeHashes(inputHandle, 'face', ALL_HASHES))
  const outHashes = kernel.subShapeHashes(outputHandle, 'face', ALL_HASHES)
  const modifiedOrdinals = new Set<number>()
  for (const outs of faceEvolution.values()) for (const o of outs) modifiedOrdinals.add(o)
  const generated: number[] = []
  for (let i = 0; i < outHashes.length; i++) {
    const h = outHashes[i]!
    if (!inputHashes.has(h) && !modifiedOrdinals.has(i)) generated.push(i)
  }
  return generated
}

/**
 * Builds generated fillet/chamfer face roles pairing generated ordinals with
 * parent edge TopoKeys when counts match (unique transition face per edge).
 * @param generatedOrdinals - generatedOrdinals value.
 * @param parentEdgeKeys - parentEdgeKeys value.
 * @param outOrigin - outOrigin value.
 * @returns Array<{ key: TopoKey; ordinal: number }>
 */
export function generatedFilletRoles(
  generatedOrdinals: readonly number[],
  parentEdgeKeys: readonly TopoKey[],
  outOrigin: string | undefined,
): Array<{ key: TopoKey; ordinal: number }> {
  if (outOrigin === undefined || generatedOrdinals.length === 0) return []
  if (parentEdgeKeys.length !== generatedOrdinals.length) return []
  const roles: Array<{ key: TopoKey; ordinal: number }> = []
  for (let i = 0; i < generatedOrdinals.length; i++) {
    const parent = parentEdgeKeys[i]!
    const role = normalizeRole({ type: 'fillet-face', parent }, 'face')
    roles.push({ key: { kind: 'face', origin: outOrigin, role }, ordinal: generatedOrdinals[i]! })
  }
  return roles
}

/**
 * Builds a birth journal for an extruded solid from the legacy construct role
 * map (bottom/top/wall:i). Faces map to cap-bottom/cap-top/wall:i; edges and
 * vertices are classified by adjacency to the two caps.
 * @param kernel - kernel value.
 * @param solid - solid value.
 * @param origin - origin value.
 * @param legacyRoles - legacyRoles value.
 * @param op - op value.
 * @returns TopoJournal
 */
export function buildExtrudeBirthJournal(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  origin: string | undefined,
  legacyRoles: ReadonlyMap<string, unknown>,
  op = 'extrude',
): TopoJournal {
  if (origin === undefined) return createNoTrackingJournal()
  const faceShapes = kernel.getSubShapes(solid, 'face')
  const edgeShapes = kernel.getSubShapes(solid, 'edge')
  const vertexShapes = kernel.getSubShapes(solid, 'vertex')
  const faceVerts: Array<{ face: BrepHandle; verts: BrepHandle[] }> = []
  const faceEdges: Array<{ face: BrepHandle; edges: BrepHandle[] }> = []
  try {
    const faceHashes = kernel.subShapeHashes(solid, 'face', ALL_HASHES)
    const faceRoles = new Map<number, Role>()
    let bottomFace = -1
    let topFace = -1
    for (const [roleText, raw] of legacyRoles) {
      const entry = raw as { readonly hashes?: readonly number[] } | readonly number[]
      const entryHashes = Array.isArray(entry) ? (entry as readonly number[]) : (entry as { readonly hashes?: readonly number[] }).hashes
      if (!entryHashes || entryHashes.length !== 1) continue
      const ordinal = faceHashes.findIndex((h) => h === entryHashes[0])
      if (ordinal < 0) continue
      let role: Role | undefined
      if (roleText === 'bottom') {
        bottomFace = ordinal
        role = namedRole('cap-bottom')
      } else if (roleText === 'top') {
        topFace = ordinal
        role = namedRole('cap-top')
      } else {
        const m = /^wall:(\d+)$/.exec(roleText)
        if (m) role = normalizeRole({ type: 'indexed', base: 'wall', index: Number(m[1]) }, 'face')
      }
      if (role !== undefined) faceRoles.set(ordinal, role)
    }
    if (faceRoles.size === 0) return createNoTrackingJournal()

    const faceEntries = [...faceRoles.entries()].map(([ordinal, role]) => ({ role, ordinal }))
    for (const face of faceShapes) {
      faceVerts.push({ face, verts: kernel.getSubShapes(face, 'vertex') })
      faceEdges.push({ face, edges: kernel.getSubShapes(face, 'edge') })
    }

    const edgeEntries: Array<{ role: Role; ordinal: number }> = []
    let sideIdx = 0
    let profBottomIdx = 0
    let profTopIdx = 0
    for (let ei = 0; ei < edgeShapes.length; ei++) {
      const edge = edgeShapes[ei]!
      let touchesBottom = false
      let touchesTop = false
      for (let fi = 0; fi < faceShapes.length; fi++) {
        if (faceRoles.get(fi) === undefined) continue
        if (faceEdges[fi]!.edges.some((fe) => kernel.isSame(fe, edge))) {
          if (fi === bottomFace) touchesBottom = true
          if (fi === topFace) touchesTop = true
        }
      }
      if (touchesBottom) {
        edgeEntries.push({ role: normalizeRole({ type: 'indexed', base: 'prof-bottom', index: profBottomIdx++ }, 'edge'), ordinal: ei })
      } else if (touchesTop) {
        edgeEntries.push({ role: normalizeRole({ type: 'indexed', base: 'prof-top', index: profTopIdx++ }, 'edge'), ordinal: ei })
      } else {
        edgeEntries.push({ role: normalizeRole({ type: 'indexed', base: 'side-edge', index: sideIdx++ }, 'edge'), ordinal: ei })
      }
    }

    const vertexEntries: Array<{ role: Role; ordinal: number }> = []
    let bottomV = 0
    let topV = 0
    for (let vi = 0; vi < vertexShapes.length; vi++) {
      const vertex = vertexShapes[vi]!
      const inBottom = bottomFace >= 0 && faceVerts[bottomFace]!.verts.some((v) => kernel.isSame(v, vertex))
      const inTop = topFace >= 0 && faceVerts[topFace]!.verts.some((v) => kernel.isSame(v, vertex))
      if (inBottom) {
        vertexEntries.push({ role: normalizeRole({ type: 'indexed', base: 'corner-bottom', index: bottomV++ }, 'vertex'), ordinal: vi })
      } else if (inTop) {
        vertexEntries.push({ role: normalizeRole({ type: 'indexed', base: 'corner-top', index: topV++ }, 'vertex'), ordinal: vi })
      }
    }
    return createBirthJournal({
      origin,
      faces: faceEntries,
      edges: edgeEntries,
      vertices: vertexEntries,
      lastOp: { op },
      opKind: op,
    })
  } finally {
    for (const fv of faceVerts) for (const v of fv.verts) { try { kernel.release(v) } catch { /* ignore */ } }
    for (const fe of faceEdges) for (const e of fe.edges) { try { kernel.release(e) } catch { /* ignore */ } }
    for (const h of faceShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    for (const h of edgeShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    for (const h of vertexShapes) { try { kernel.release(h) } catch { /* ignore */ } }
  }
}

/**
 *  Builds a birth journal for a revolved solid from legacy bottom/top/wall:i roles.
 * @param kernel - kernel value.
 * @param solid - solid value.
 * @param origin - origin value.
 * @param legacyRoles - legacyRoles value.
 * @param op - op value.
 * @returns TopoJournal
 */
export function buildRevolveBirthJournal(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  origin: string | undefined,
  legacyRoles: ReadonlyMap<string, unknown>,
  op = 'revolve',
): TopoJournal {
  if (origin === undefined) return createNoTrackingJournal()
  const faceShapes = kernel.getSubShapes(solid, 'face')
  const edgeShapes = kernel.getSubShapes(solid, 'edge')
  const vertexShapes = kernel.getSubShapes(solid, 'vertex')
  const faceVerts: Array<{ face: BrepHandle; verts: BrepHandle[] }> = []
  const faceEdges: Array<{ face: BrepHandle; edges: BrepHandle[] }> = []
  try {
    const faceHashes = kernel.subShapeHashes(solid, 'face', ALL_HASHES)
    const faceRoles = new Map<number, Role>()
    let bottomFace = -1
    let topFace = -1
    for (const [roleText, raw] of legacyRoles) {
      const entry = raw as { readonly hashes?: readonly number[] } | readonly number[]
      const entryHashes = Array.isArray(entry) ? (entry as readonly number[]) : (entry as { readonly hashes?: readonly number[] }).hashes
      if (!entryHashes || entryHashes.length !== 1) continue
      const ordinal = faceHashes.findIndex((h) => h === entryHashes[0])
      if (ordinal < 0) continue
      let role: Role | undefined
      if (roleText === 'bottom') {
        bottomFace = ordinal
        role = namedRole('bottom')
      } else if (roleText === 'top') {
        topFace = ordinal
        role = namedRole('top')
      } else {
        const m = /^wall:(\d+)$/.exec(roleText)
        if (m) role = normalizeRole({ type: 'indexed', base: 'rev-face', index: Number(m[1]) }, 'face')
      }
      if (role !== undefined) faceRoles.set(ordinal, role)
    }
    if (faceRoles.size === 0) return createNoTrackingJournal()
    for (const face of faceShapes) {
      faceVerts.push({ face, verts: kernel.getSubShapes(face, 'vertex') })
      faceEdges.push({ face, edges: kernel.getSubShapes(face, 'edge') })
    }
    const edgeEntries: Array<{ role: Role; ordinal: number }> = []
    let startE = 0
    let endE = 0
    for (let ei = 0; ei < edgeShapes.length; ei++) {
      const edge = edgeShapes[ei]!
      let onBottom = false
      let onTop = false
      for (let fi = 0; fi < faceShapes.length; fi++) {
        if (faceEdges[fi]!.edges.some((fe) => kernel.isSame(fe, edge))) {
          if (fi === bottomFace) onBottom = true
          if (fi === topFace) onTop = true
        }
      }
      if (onBottom) edgeEntries.push({ role: normalizeRole({ type: 'indexed', base: 'rev-rim-start', index: startE++ }, 'edge'), ordinal: ei })
      else if (onTop) edgeEntries.push({ role: normalizeRole({ type: 'indexed', base: 'rev-rim-end', index: endE++ }, 'edge'), ordinal: ei })
    }
    const vertexEntries: Array<{ role: Role; ordinal: number }> = []
    let startV = 0
    let endV = 0
    for (let vi = 0; vi < vertexShapes.length; vi++) {
      const vertex = vertexShapes[vi]!
      const onBottom = bottomFace >= 0 && faceVerts[bottomFace]!.verts.some((v) => kernel.isSame(v, vertex))
      const onTop = topFace >= 0 && faceVerts[topFace]!.verts.some((v) => kernel.isSame(v, vertex))
      if (onBottom) vertexEntries.push({ role: normalizeRole({ type: 'indexed', base: 'rev-corner-start', index: startV++ }, 'vertex'), ordinal: vi })
      else if (onTop) vertexEntries.push({ role: normalizeRole({ type: 'indexed', base: 'rev-corner-end', index: endV++ }, 'vertex'), ordinal: vi })
    }
    return createBirthJournal({
      origin,
      faces: [...faceRoles.entries()].map(([ordinal, role]) => ({ role, ordinal })),
      edges: edgeEntries,
      vertices: vertexEntries,
      lastOp: { op },
      opKind: op,
    })
  } finally {
    for (const fv of faceVerts) for (const v of fv.verts) { try { kernel.release(v) } catch { /* ignore */ } }
    for (const fe of faceEdges) for (const e of fe.edges) { try { kernel.release(e) } catch { /* ignore */ } }
    for (const h of faceShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    for (const h of edgeShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    for (const h of vertexShapes) { try { kernel.release(h) } catch { /* ignore */ } }
  }
}

/**
 *  Computes xsect roles for new boolean intersection edges.
 * @param kernel - kernel value.
 * @param outputSolid - outputSolid value.
 * @param journal - journal value.
 * @param outOrigin - outOrigin value.
 * @returns Array<{ key: TopoKey; ordinal: number }>
 */
export function computeBooleanXsectRoles(
  kernel: BrepEngineApi,
  outputSolid: BrepHandle,
  journal: TopoJournal,
  outOrigin: string | undefined,
): Array<{ key: TopoKey; ordinal: number }> {
  if (outOrigin === undefined) return []
  const faceKeyByOrdinal = new Map<number, TopoKey>()
  for (const { origin, entity } of listLiveEntries(journal, 'face')) {
    for (const ordinal of entity.ordinals) {
      faceKeyByOrdinal.set(ordinal, { kind: 'face', origin, role: entity.role })
    }
  }
  const trackedEdges = new Set<number>()
  for (const { entity } of listLiveEntries(journal, 'edge')) for (const o of entity.ordinals) trackedEdges.add(o)
  const faceShapes = kernel.getSubShapes(outputSolid, 'face')
  const edgeShapes = kernel.getSubShapes(outputSolid, 'edge')
  const faceEdges: BrepHandle[][] = []
  try {
    for (const f of faceShapes) faceEdges.push(kernel.getSubShapes(f, 'edge'))
    const roles: Array<{ key: TopoKey; ordinal: number }> = []
    for (let ei = 0; ei < edgeShapes.length; ei++) {
      if (trackedEdges.has(ei)) continue
      const edge = edgeShapes[ei]!
      const adjacent: TopoKey[] = []
      for (let fi = 0; fi < faceShapes.length; fi++) {
        const fc = faceEdges[fi]!
        if (fc.some((fe) => kernel.isSame(fe, edge))) {
          const key = faceKeyByOrdinal.get(fi)
          if (key) adjacent.push(key)
        }
      }
      const uniq: TopoKey[] = []
      const seenKeys = new Set<string>()
      for (const k of adjacent) {
        const idx = topoKeyIndexKey(k)
        if (!seenKeys.has(idx)) {
          seenKeys.add(idx)
          uniq.push(k)
        }
      }
      if (uniq.length !== 2) continue
      const [a, b] = uniq as [TopoKey, TopoKey]
      // R1.3: same origin with distinct roles is a legitimate intersection edge
      // (e.g. two faces of one part meeting along a new seam).
      if (a.origin === b.origin && sameRole(a.role, b.role)) continue
      const role = xsectRole(a, b)
      roles.push({ key: { kind: 'edge', origin: outOrigin, role }, ordinal: ei })
    }
    return roles
  } finally {
    for (const fc of faceEdges) for (const e of fc) { try { kernel.release(e) } catch { /* ignore */ } }
    for (const f of faceShapes) { try { kernel.release(f) } catch { /* ignore */ } }
    for (const e of edgeShapes) { try { kernel.release(e) } catch { /* ignore */ } }
  }
}

/**
 * Computes incident vertex roles for boolean intersection vertices. A new vertex
 * receives `incident` over its incident non-seam output edges when at least two
 * distinguishable edge keys are present.
 * @param kernel - kernel value.
 * @param outputSolid - outputSolid value.
 * @param journal - journal value.
 * @param outOrigin - outOrigin value.
 * @param xsectRoles - xsectRoles value.
 * @returns Array<{ key: TopoKey; ordinal: number }>
 */
export function computeBooleanIncidentRoles(
  kernel: BrepEngineApi,
  outputSolid: BrepHandle,
  journal: TopoJournal,
  outOrigin: string | undefined,
  xsectRoles: readonly { key: TopoKey; ordinal: number }[],
): Array<{ key: TopoKey; ordinal: number }> {
  if (outOrigin === undefined || xsectRoles.length === 0) return []
  const xsectEdgeKey = new Map<number, TopoKey>()
  for (const entry of xsectRoles) xsectEdgeKey.set(entry.ordinal, entry.key)
  const trackedVertices = new Set<number>()
  for (const { entity } of listLiveEntries(journal, 'vertex')) for (const o of entity.ordinals) trackedVertices.add(o)
  const edgeShapes = kernel.getSubShapes(outputSolid, 'edge')
  const vertexShapes = kernel.getSubShapes(outputSolid, 'vertex')
  try {
    const edgeKeyByOrdinal = new Map<number, TopoKey>()
    for (const { origin, entity } of listLiveEntries(journal, 'edge')) {
      for (const ordinal of entity.ordinals) {
        edgeKeyByOrdinal.set(ordinal, { kind: 'edge', origin, role: entity.role })
      }
    }
    for (const [ordinal, key] of xsectEdgeKey) edgeKeyByOrdinal.set(ordinal, key)
    const edgeVerts: BrepHandle[][] = edgeShapes.map((e) => kernel.getSubShapes(e, 'vertex'))
    try {
      const roles: Array<{ key: TopoKey; ordinal: number }> = []
      const candidates: Array<{ key: TopoKey; ordinal: number; roleKey: string }> = []
      for (let vi = 0; vi < vertexShapes.length; vi++) {
        if (trackedVertices.has(vi)) continue
        const vertex = vertexShapes[vi]!
        const incidentSet: TopoKey[] = []
        const seen = new Set<string>()
        for (let ei = 0; ei < edgeShapes.length; ei++) {
          if (!edgeVerts[ei]!.some((v) => kernel.isSame(v, vertex))) continue
          const key = edgeKeyByOrdinal.get(ei)
          if (key === undefined) continue
          const idx = topoKeyIndexKey(key)
          if (seen.has(idx)) continue
          seen.add(idx)
          incidentSet.push(key)
        }
        if (incidentSet.length < 2) continue
        const role = incidentRole(incidentSet)
        const key: TopoKey = { kind: 'vertex', origin: outOrigin, role }
        candidates.push({ key, ordinal: vi, roleKey: topoKeyIndexKey(key) })
      }
      const counts = new Map<string, number>()
      for (const c of candidates) counts.set(c.roleKey, (counts.get(c.roleKey) ?? 0) + 1)
      for (const c of candidates) {
        // A structural incident key that matches multiple vertices is ambiguous:
        // do not claim a single identity (records may still merge into split later).
        if (counts.get(c.roleKey) === 1) roles.push({ key: c.key, ordinal: c.ordinal })
      }
      return roles
    } finally {
      for (const vs of edgeVerts) for (const v of vs) { try { kernel.release(v) } catch { /* ignore */ } }
    }
  } finally {
    for (const e of edgeShapes) { try { kernel.release(e) } catch { /* ignore */ } }
    for (const v of vertexShapes) { try { kernel.release(v) } catch { /* ignore */ } }
  }
}

/**
 * Computes `fillet-rim` edge roles for new boundary edges of generated
 * fillet/chamfer faces. Sides are ordered by the canonical local `roleIndexKey(role)`
 * of the adjacent surviving face roles (not the full TopoKey, so origin strings never
 * affect side order; `'a'` lexicographically smaller, `'b'` larger); equal local keys
 * or ambiguous/multiple boundary edges use `'rim'`.
 * @param kernel - kernel value.
 * @param inputSolid - inputSolid value.
 * @param outputSolid - outputSolid value.
 * @param journal - provisional output journal value.
 * @param inputJournal - input shape journal (source of parent edge adjacent face roles).
 * @param generatedFaceRoles - generatedFaceRoles value.
 * @param outOrigin - outOrigin value.
 * @returns Array<{ key: TopoKey; ordinal: number }>
 */
export function computeFilletRimRoles(
  kernel: BrepEngineApi,
  inputSolid: BrepHandle,
  outputSolid: BrepHandle,
  journal: TopoJournal,
  inputJournal: TopoJournal,
  generatedFaceRoles: readonly { key: TopoKey; ordinal: number }[],
  outOrigin: string | undefined,
): Array<{ key: TopoKey; ordinal: number }> {
  if (outOrigin === undefined || generatedFaceRoles.length === 0) return []
  const parentByFilletFace = new Map<number, TopoKey>()
  for (const entry of generatedFaceRoles) {
    if (entry.key.role.type === 'fillet-face') parentByFilletFace.set(entry.ordinal, entry.key.role.parent)
  }
  if (parentByFilletFace.size === 0) return []
  let inputEdgeHashes: Set<number>
  let outputEdgeHashes: readonly number[]
  try {
    inputEdgeHashes = new Set<number>(kernel.subShapeHashes(inputSolid, 'edge', ALL_HASHES))
    outputEdgeHashes = kernel.subShapeHashes(outputSolid, 'edge', ALL_HASHES)
  } catch {
    // Engine without edge hash support (e.g. brepkit): skip rim role derivation.
    return []
  }
  const outputEdges = kernel.getSubShapes(outputSolid, 'edge')
  const outputFaces = kernel.getSubShapes(outputSolid, 'face')
  const faceEdges: BrepHandle[][] = []
  try {
    for (const f of outputFaces) faceEdges.push(kernel.getSubShapes(f, 'edge'))
    const faceKeyByOrdinal = new Map<number, TopoKey>()
    for (const { origin, entity } of listLiveEntries(journal, 'face')) {
      for (const ordinal of entity.ordinals) {
        if (entity.ordinals.length !== 1 || entity.state !== 'alive') continue
        faceKeyByOrdinal.set(ordinal, { kind: 'face', origin, role: entity.role })
      }
    }
    // Only boundary edges adjacent to one of the parent edge's two original
    // adjacent faces are genuine fillet rim sides ('a'/'b'). The remaining
    // boundaries of a generated fillet face (e.g. the two end arcs meeting
    // top/bottom faces of a box) are not sides of the parent edge; assigning
    // them the same `fillet-rim(parent, 'rim')` bucket would create an artificial
    // 4-way split that makes every rim edge unselectable by durable reference.
    // Derive those two faces geometrically from the input solid so nested
    // `fillet-rim` parents on multi-step dressup chains work too (their role
    // carries a parent edge key, not `adjacent.faces`).
    const parentFaceKeys = new Map<string, Set<string>>()
    const inputFaces = kernel.getSubShapes(inputSolid, 'face')
    const inputEdges = kernel.getSubShapes(inputSolid, 'edge')
    const inputFaceKeyByOrdinal = new Map<number, TopoKey>()
    const inputEdgeKeyByOrdinal = new Map<number, TopoKey>()
    try {
      for (const { origin, entity } of listLiveEntries(inputJournal, 'face')) {
        if (entity.ordinals.length !== 1 || entity.state !== 'alive') continue
        inputFaceKeyByOrdinal.set(entity.ordinals[0]!, { kind: 'face', origin, role: entity.role })
      }
      for (const { origin, entity } of listLiveEntries(inputJournal, 'edge')) {
        if (entity.ordinals.length !== 1 || entity.state !== 'alive') continue
        inputEdgeKeyByOrdinal.set(entity.ordinals[0]!, { kind: 'edge', origin, role: entity.role })
      }
      for (const parent of parentByFilletFace.values()) {
        const bucketKey = `${parent.origin}\0${roleIndexKey(parent.role)}`
        if (parentFaceKeys.has(bucketKey)) continue
        let edgeOrdinal: number | undefined
        for (const [ordinal, key] of inputEdgeKeyByOrdinal) {
          if (key.origin === parent.origin && sameRole(key.role, parent.role)) { edgeOrdinal = ordinal; break }
        }
        const edgeHandle = edgeOrdinal !== undefined ? inputEdges[edgeOrdinal] : undefined
        const faces = new Set<string>()
        if (edgeHandle !== undefined) {
          for (let fi = 0; fi < inputFaces.length; fi++) {
            const faceEdges = kernel.getSubShapes(inputFaces[fi]!, 'edge')
            try {
              if (!faceEdges.some((fe) => kernel.isSame(fe, edgeHandle))) continue
            } finally {
              for (const fe of faceEdges) { try { kernel.release(fe) } catch { /* ignore */ } }
            }
            const fk = inputFaceKeyByOrdinal.get(fi)
            if (fk !== undefined) faces.add(roleIndexKey(fk.role))
          }
        }
        parentFaceKeys.set(bucketKey, faces)
      }
    } finally {
      for (const f of inputFaces) { try { kernel.release(f) } catch { /* ignore */ } }
      for (const e of inputEdges) { try { kernel.release(e) } catch { /* ignore */ } }
    }
    const boundaryByParent = new Map<string, { parent: TopoKey; sides: Array<{ edgeOrdinal: number; neighborKey: TopoKey }> }>()
    for (let ei = 0; ei < outputEdges.length; ei++) {
      const edge = outputEdges[ei]!
      if (inputEdgeHashes.has(outputEdgeHashes[ei]!)) continue
      const adjacentGenerated: Array<{ ordinal: number; parent: TopoKey }> = []
      const adjacentNeighbors: TopoKey[] = []
      for (let fi = 0; fi < outputFaces.length; fi++) {
        if (!faceEdges[fi]!.some((fe) => kernel.isSame(fe, edge))) continue
        const parent = parentByFilletFace.get(fi)
        if (parent !== undefined) {
          adjacentGenerated.push({ ordinal: fi, parent })
        } else {
          const key = faceKeyByOrdinal.get(fi)
          if (key !== undefined) adjacentNeighbors.push(key)
        }
      }
      if (adjacentGenerated.length !== 1 || adjacentNeighbors.length !== 1) continue
      const parent = adjacentGenerated[0]!.parent
      const bucketKey = `${parent.origin}\0${roleIndexKey(parent.role)}`
      const parentFaces = parentFaceKeys.get(bucketKey)
      if (parentFaces === undefined || parentFaces.size === 0) continue
      const neighborKey = adjacentNeighbors[0]!
      if (!parentFaces.has(roleIndexKey(neighborKey.role))) continue
      const bucket = boundaryByParent.get(bucketKey) ?? { parent, sides: [] }
      bucket.sides.push({ edgeOrdinal: ei, neighborKey })
      boundaryByParent.set(bucketKey, bucket)
    }
    const roles: Array<{ key: TopoKey; ordinal: number }> = []
    for (const { parent, sides } of boundaryByParent.values()) {
      if (sides.length === 2) {
        const [s0, s1] = sides as [typeof sides[0], typeof sides[0]]
        const k0 = roleIndexKey(s0.neighborKey.role)
        const k1 = roleIndexKey(s1.neighborKey.role)
        if (k0 === k1) {
          for (const s of sides) {
            roles.push({ key: { kind: 'edge', origin: outOrigin, role: filletRimRole(parent, 'rim') }, ordinal: s.edgeOrdinal })
          }
          continue
        }
        const [smaller, larger] = k0 < k1 ? [s0, s1] : [s1, s0]
        roles.push({ key: { kind: 'edge', origin: outOrigin, role: filletRimRole(parent, 'a') }, ordinal: smaller.edgeOrdinal })
        roles.push({ key: { kind: 'edge', origin: outOrigin, role: filletRimRole(parent, 'b') }, ordinal: larger.edgeOrdinal })
      } else {
        for (const s of sides) {
          roles.push({ key: { kind: 'edge', origin: outOrigin, role: filletRimRole(parent, 'rim') }, ordinal: s.edgeOrdinal })
        }
      }
    }
    return roles
  } finally {
    for (const fe of faceEdges) for (const e of fe) { try { kernel.release(e) } catch { /* ignore */ } }
    for (const e of outputEdges) { try { kernel.release(e) } catch { /* ignore */ } }
    for (const f of outputFaces) { try { kernel.release(f) } catch { /* ignore */ } }
  }
}

/**
 *  Attaches a propagated boolean journal to the result shape.
 * @param kernel - kernel value.
 * @param inputs - inputs value.
 * @param result - result value.
 * @param operation - operation value.
 * @param history - optional face/edge history captured from the boolean kernel.
 */
export function attachBooleanJournal(
  kernel: BrepEngineApi,
  inputs: readonly Shape[],
  result: Shape,
  operation: string,
  history?: import('../../topology/journal/overlay-journal').SubShapeHistory,
): void {
  const resultSolid = brepOf(result) as BrepHandle | undefined
  if (resultSolid === undefined) {
    setUntrackedJournal(result)
    return
  }
  const sourceJournals = inputs.map((s) => journalOfShape(s))
  if (sourceJournals.every((j) => j === undefined)) {
    setUntrackedJournal(result)
    return
  }
  const origin = resolveOpOrigin()
  const provisional = propagateTrackedJournal({
    kernel,
    inputs,
    outputShape: result,
    ...(history !== undefined ? { history } : {}),
    ...(origin ? { origin } : {}),
    lastOp: { op: operation },
  })
  if (!provisional) {
    setUntrackedJournal(result)
    return
  }
  const xsect = computeBooleanXsectRoles(kernel, resultSolid, provisional, origin)
  const incident = computeBooleanIncidentRoles(kernel, resultSolid, provisional, origin, xsect)
  const generatedRoles = [...xsect, ...incident]
  const finalJournal = generatedRoles.length > 0
    ? propagateTrackedJournal({
        kernel,
        inputs,
        outputShape: result,
        ...(history !== undefined ? { history } : {}),
        ...(origin ? { origin } : {}),
        generatedRoles,
        lastOp: { op: operation },
      })
    : provisional
  if (finalJournal) attachJournal(result, finalJournal)
  else setUntrackedJournal(result)
}

/**
 * Boolean journal propagation boundary: unrelated lineages carrying one origin
 * are a hard identity invariant violation and must surface as E_TOPO_ORIGIN_REBIND;
 * all other optional propagation failures degrade explicitly to noTracking so no
 * Shape ever returns with a dangling undefined journal.
 * @param kernel - BREP engine API.
 * @param inputs - boolean operand shapes.
 * @param result - boolean output shape.
 * @param operation - op name recorded as lastOp.
 * @param history - optional face/edge history captured from the boolean kernel.
 */
export function attachBooleanJournalSafely(
  kernel: BrepEngineApi,
  inputs: readonly Shape[],
  result: Shape,
  operation: string,
  history?: import('../../topology/journal/overlay-journal').SubShapeHistory,
): void {
  try {
    attachBooleanJournal(kernel, inputs, result, operation, history)
  } catch (err) {
    if (err instanceof TopoKeyError && err.code === 'E_TOPO_ORIGIN_REBIND') throw err
    setUntrackedJournal(result)
  }
}

export { attachJournal as attachTopoJournal }
export { propagateIdentityJournal as propagateTransformJournal }
export type { BrepHandle }