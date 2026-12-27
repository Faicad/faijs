/**
 * Internal helpers for attaching TopoJournal identity to op outputs.
 */
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { Shape } from '../../shape/types'
import type { TopoErrorCode } from '../../topology/naming/types'
import type { Role, TopoJournal, TopoKey, TopoKeyKind } from '../../topology/journal/types'
import { namedRole, normalizeRole, xsectRole, instanceRole, filletRimRole, incidentRole, roleIndexKey } from '../../topology/journal/role'
import { resolveOpOrigin } from '../../topology/journal/origin-context'
import { createBirthJournal, createNoTrackingJournal, listLiveEntries, propagateJournal } from '../../topology/journal/overlay-journal'
import { journalOfShape, setJournalOfShape } from '../../topology/journal/shape-journal'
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
  if (shape) setJournalOfShape(shape, createNoTrackingJournal())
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
 * Builds a deterministic ordinal birth journal for construct ops without
 * kernel-level face history (loft / sweep): every face / edge / vertex gets an
 * `indexed` role keyed by its ordinal in the output solid.
 * @param kernel - BREP kernel used to enumerate sub-shapes.
 * @param solid - output solid handle.
 * @param origin - durable origin for the new roles (undefined → noTracking).
 * @param op - public op name recorded as `lastOp.op`.
 * @returns TopoJournal
 */
export function buildOrdinalBirthJournal(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  origin: string | undefined,
  op: string,
): TopoJournal {
  if (origin === undefined) return createNoTrackingJournal()
  const entriesOf = (kind: TopoKeyKind): Role[] => {
    const shapes = kernel.getSubShapes(solid, kind)
    try {
      return shapes.map((_, i) => normalizeRole({ type: 'indexed', base: `${op}-${kind}`, index: i }, kind))
    } finally {
      for (const h of shapes) { try { kernel.release(h) } catch { /* ignore */ } }
    }
  }
  return createBirthJournal({
    origin,
    faces: entriesOf('face').map((role, ordinal) => ({ role, ordinal })),
    edges: entriesOf('edge').map((role, ordinal) => ({ role, ordinal })),
    vertices: entriesOf('vertex').map((role, ordinal) => ({ role, ordinal })),
    lastOp: { op },
  })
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
export function propagateIdentityJournal(
  kernel: BrepEngineApi,
  input: Shape,
  output: Shape,
  op: string,
): TopoJournal | undefined {
  const source = journalOfShape(input)
  if (source === undefined) return undefined
  const inputSolid = brepOf(input) as BrepHandle | undefined
  const outputSolid = brepOf(output) as BrepHandle | undefined
  if (inputSolid === undefined || outputSolid === undefined) return undefined
  const inSnapshot = subShapeSnapshot(kernel, inputSolid)
  const outSnapshot = subShapeSnapshot(kernel, outputSolid)
  return propagateJournal({
    inputs: [{ journal: source, counts: inSnapshot.counts, hashes: inSnapshot.hashes }],
    output: { counts: outSnapshot.counts, hashes: outSnapshot.hashes },
    identityByOrdinal: true,
    lastOp: { op },
  })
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
  defaultRoles?: boolean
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
  return propagateJournal({
    inputs: inputSpecs,
    output: {
      counts: outSnapshot.counts,
      hashes: outSnapshot.hashes,
      ...(input.generatedRoles ? { generatedRoles: input.generatedRoles } : {}),
      ...(input.defaultRoles !== undefined ? { defaultRoles: input.defaultRoles } : {}),
    },
    ...(input.history ? { history: input.history } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.lastOp !== undefined ? { lastOp: input.lastOp } : {}),
  })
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
      for (const k of adjacent) {
        if (!uniq.some((u) => u.origin === k.origin && u.role === k.role)) uniq.push(k)
      }
      if (uniq.length !== 2) continue
      const [a, b] = uniq as [TopoKey, TopoKey]
      if (a.origin === b.origin) continue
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
      for (let vi = 0; vi < vertexShapes.length; vi++) {
        if (trackedVertices.has(vi)) continue
        const vertex = vertexShapes[vi]!
        const incident: TopoKey[] = []
        for (let ei = 0; ei < edgeShapes.length; ei++) {
          if (!edgeVerts[ei]!.some((v) => kernel.isSame(v, vertex))) continue
          const key = edgeKeyByOrdinal.get(ei)
          if (key !== undefined) incident.push(key)
        }
        if (incident.length < 2) continue
        const role = incidentRole(incident)
        roles.push({ key: { kind: 'vertex', origin: outOrigin, role }, ordinal: vi })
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
 * @param journal - journal value.
 * @param generatedFaceRoles - generatedFaceRoles value.
 * @param outOrigin - outOrigin value.
 * @returns Array<{ key: TopoKey; ordinal: number }>
 */
export function computeFilletRimRoles(
  kernel: BrepEngineApi,
  inputSolid: BrepHandle,
  outputSolid: BrepHandle,
  journal: TopoJournal,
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
      const bucket = boundaryByParent.get(bucketKey) ?? { parent, sides: [] }
      bucket.sides.push({ edgeOrdinal: ei, neighborKey: adjacentNeighbors[0]! })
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
 */
export function attachBooleanJournal(
  kernel: BrepEngineApi,
  inputs: readonly Shape[],
  result: Shape,
  operation: string,
): void {
  const resultSolid = brepOf(result) as BrepHandle | undefined
  if (resultSolid === undefined) return
  const sourceJournals = inputs.map((s) => journalOfShape(s))
  if (sourceJournals.every((j) => j === undefined)) return
  const origin = resolveOpOrigin()
  const provisional = propagateTrackedJournal({
    kernel,
    inputs,
    outputShape: result,
    ...(origin ? { origin } : {}),
    defaultRoles: false,
    lastOp: { op: operation },
  })
  if (!provisional) return
  const xsect = computeBooleanXsectRoles(kernel, resultSolid, provisional, origin)
  const incident = computeBooleanIncidentRoles(kernel, resultSolid, provisional, origin, xsect)
  const generatedRoles = [...xsect, ...incident]
  const finalJournal = generatedRoles.length > 0
    ? propagateTrackedJournal({
        kernel,
        inputs,
        outputShape: result,
        ...(origin ? { origin } : {}),
        generatedRoles,
        defaultRoles: false,
        lastOp: { op: operation },
      })
    : provisional
  if (finalJournal) attachJournal(result, finalJournal)
}

/**
 * Builds the journal for a pattern/copy result: every tracked input sub-shape
 * is reborn as `instance(baseRole, k)` for its replica index (0-based, including 0).
 * @param kernel - kernel value.
 * @param input - input value.
 * @param resultShape - resultShape value.
 * @param replicas - replicas value.
 * @param outOrigin - outOrigin value.
 * @param op - op value.
 * @returns TopoJournal | undefined
 */
export function buildPatternJournal(
  kernel: BrepEngineApi,
  input: Shape,
  resultShape: Shape,
  replicas: readonly { label: string; inverse: (c: { x: number; y: number; z: number }) => { x: number; y: number; z: number } }[],
  outOrigin: string | undefined,
  op: string,
): TopoJournal | undefined {
  if (outOrigin === undefined) return undefined
  const inputJournal = journalOfShape(input)
  if (inputJournal === undefined || inputJournal.noTracking === true) return undefined
  const inputSolid = brepOf(input) as BrepHandle | undefined
  const outSolid = brepOf(resultShape) as BrepHandle | undefined
  if (inputSolid === undefined || outSolid === undefined || replicas.length === 0) return undefined
  const replicaIndices = replicas.map((r) => {
    const matches = [...r.label.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]))
    return matches.length > 0 ? matches : [0]
  })
  const roleByKind = new Map<TopoKeyKind, Map<number, Role>>()
  for (const kind of KINDS) {
    const map = new Map<number, Role>()
    for (const { entity } of listLiveEntries(inputJournal, kind)) {
      for (const ordinal of entity.ordinals) map.set(ordinal, entity.role)
    }
    roleByKind.set(kind, map)
  }
  const faces: Array<{ role: Role; ordinal: number }> = []
  const edges: Array<{ role: Role; ordinal: number }> = []
  const vertices: Array<{ role: Role; ordinal: number }> = []
  const entriesByKind: Record<TopoKeyKind, Array<{ role: Role; ordinal: number }>> = { face: faces, edge: edges, vertex: vertices }
  try {
  for (const kind of KINDS) {
    const inputShapes = kernel.getSubShapes(inputSolid, kind)
    const outShapes = kernel.getSubShapes(outSolid, kind)
    try {
      const centerOf = (h: BrepHandle) => {
        if (kind === 'face') return kernel.surfaceCenterOfMass(h)
        const bb = kernel.getBoundingBox(h)
        return {
          x: (bb.xmin + bb.xmax) / 2,
          y: (bb.ymin + bb.ymax) / 2,
          z: (bb.zmin + bb.zmax) / 2,
        }
      }
      const inCenters = inputShapes.map(centerOf)
      const roleMap = roleByKind.get(kind)!
      for (let oi = 0; oi < outShapes.length; oi++) {
        const c = centerOf(outShapes[oi]!)
        let bestInput = -1
        let bestRep = 0
        let bestDist = Infinity
        for (let ri = 0; ri < replicas.length; ri++) {
          const p = replicas[ri]!.inverse(c)
          for (let ii = 0; ii < inCenters.length; ii++) {
            const ic = inCenters[ii]!
            const d = (p.x - ic.x) ** 2 + (p.y - ic.y) ** 2 + (p.z - ic.z) ** 2
            if (d < bestDist) {
              bestDist = d
              bestInput = ii
              bestRep = ri
            }
          }
        }
        if (bestInput < 0) continue
        const baseRole = roleMap.get(bestInput)
        if (!baseRole) continue
        let role: Role = baseRole
        for (const idx of replicaIndices[bestRep]!) role = instanceRole(role, idx)
        entriesByKind[kind].push({ role, ordinal: oi })
      }
    } finally {
      for (const h of inputShapes) { try { kernel.release(h) } catch { /* ignore */ } }
      for (const h of outShapes) { try { kernel.release(h) } catch { /* ignore */ } }
    }
  }
  } catch {
    // Engines without sub-shape bbox support (e.g. smlib P1) or transient
    // handle errors degrade gracefully: replicate still succeeds, only the
    // journal is omitted.
    return undefined
  }
  if (faces.length === 0 && edges.length === 0 && vertices.length === 0) return undefined
  return createBirthJournal({
    origin: outOrigin,
    faces,
    edges,
    vertices,
    lastOp: { op },
  })
}

export { attachJournal as attachTopoJournal }
export { propagateIdentityJournal as propagateTransformJournal }
export type { BrepHandle }