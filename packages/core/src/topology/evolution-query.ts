/**
 * evolution-query — public shape-evolution snapshot (cad.evolution / cad.history).
 *
 * The snapshot is captured when an op finishes. It prefers a structured
 * `EvolutionSource` (hash-keyed face map + edge/cap data) attached by the op,
 * falls back to the legacy ordinal `slot.faceEvolution` (`Map<inOrd, outOrd[]>`,
 * explicitly converted to hashes), and otherwise degrades to role-only coverage.
 * Only JSON-safe TopoRefs are emitted — never session-local kernel hashes.
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { FaceTopoRef, FaceHint, RoleTable } from './naming/types'
import { hashesOf } from './naming/types'
import type { StmtId } from '../identity'
import { asStmtId } from '../identity'
import { brepOf, inputRoleTable, getSlot } from '../shape'
import { journalOfShape } from './journal/shape-journal'
import { getBrepApi } from '../brep/handle-bridge'
import type {
  CapsEvolution,
  EdgeSubShapeEvolution,
  EvolutionRef,
  EvolutionRecord,
  EvolutionSource,
  HashEvolution,
  ShapeEvolution,
  SpineGeneratedFaces,
  SubShapeEvolutionItem,
  SubShapeKind,
  SubShapeSource,
  SubShapeTarget,
} from './evolution-types'

export type {
  CapsEvolution,
  EdgeSubShapeEvolution,
  EvolutionRef,
  EvolutionRecord,
  EvolutionSource,
  HashEvolution,
  ShapeEvolution,
  SpineGeneratedFaces,
  SubShapeEvolutionItem,
  SubShapeKind,
  SubShapeSource,
  SubShapeTarget,
}

const HASH_BOUND = 2147483647

function minimalHint(): FaceHint {
  return { kind: 'face' }
}

function emptyEvolution(op: string | null): ShapeEvolution {
  return {
    op,
    coverage: 'none',
    records: [],
    unattributed: [],
    generated: [],
    modified: [],
    deleted: [],
    unchanged: [],
  }
}

interface FaceIndex {
  byHash: Map<number, FaceTopoRef>
  hashes: number[]
  refs: FaceTopoRef[]
}

function faceIndex(kernel: BrepEngineApi, shape: Shape, fallbackOrigin: StmtId): FaceIndex {
  const byHash = new Map<number, FaceTopoRef>()
  const hashes: number[] = []
  const refs: FaceTopoRef[] = []
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) return { byHash, hashes, refs }
  try {
    const hs = Array.from(kernel.subShapeHashes(handle, 'face', HASH_BOUND))
    for (let i = 0; i < hs.length; i++) {
      const h = hs[i]!
      hashes.push(h)
      let ref: FaceTopoRef | undefined
      const table = inputRoleTable(shape) as RoleTable | undefined
      if (table) {
        outer: for (const [origin, roles] of table) {
          for (const [role, value] of roles) {
            if (hashesOf(value).includes(h)) {
              ref = { kind: 'face', origin, role, hint: minimalHint() }
              break outer
            }
          }
        }
      }
      if (ref === undefined) {
        ref = { kind: 'face', origin: fallbackOrigin, role: `face:${i}`, hint: minimalHint() }
      }
      byHash.set(h, ref)
      refs.push(ref)
    }
  } catch {
    // engine cannot enumerate hashes: empty index → coverage degrades
  }
  return { byHash, hashes, refs }
}

interface InputFaceInfo {
  inputIndex: number
  inputOrdinal: number
  hash: number
  ref: FaceTopoRef
}

/**
 * Convert the legacy ordinal face evolution (`inOrd → outOrd[]`, based on the
 * first input shape) to a hash-keyed evolution using explicit 0-based ordinals.
 */
function legacyOrdinalToHashEvolution(
  kernel: BrepEngineApi,
  firstInput: Shape | undefined,
  outIndex: FaceIndex,
  faceEvolution: Map<number, number[]>,
): HashEvolution {
  const modified = new Map<number, number[]>()
  const deleted = new Set<number>()
  const firstHandle = firstInput ? (brepOf(firstInput) as BrepHandle | undefined) : undefined
  let inHashes: number[] = []
  if (firstHandle !== undefined) {
    try {
      inHashes = Array.from(kernel.subShapeHashes(firstHandle, 'face', HASH_BOUND))
    } catch {
      inHashes = []
    }
  }
  const outHashes = outIndex.hashes
  const outSet = new Set(outHashes)
  for (const [inOrdinal, outOrdinals] of faceEvolution) {
    const inHash = inHashes[inOrdinal]
    if (inHash === undefined) continue
    const outs: number[] = []
    for (const outOrdinal of outOrdinals) {
      const h = outHashes[outOrdinal]
      if (h !== undefined) outs.push(h)
    }
    modified.set(inHash, outs)
  }
  for (const h of inHashes) {
    if (!outSet.has(h) && !modified.has(h)) deleted.add(h)
  }
  return { modified, deleted }
}

function withGroups(
  op: string | null,
  coverage: ShapeEvolution['coverage'],
  records: EvolutionRecord[],
  unattributed: FaceTopoRef[],
  edges?: EdgeSubShapeEvolution,
  caps?: CapsEvolution,
  spineFaces?: SpineGeneratedFaces[],
): ShapeEvolution {
  return {
    op,
    coverage,
    records,
    unattributed,
    generated: records.filter((r) => r.relation === 'generated'),
    modified: records.filter((r) => r.relation === 'modified'),
    deleted: records.filter((r) => r.relation === 'deleted'),
    unchanged: records.filter((r) => r.relation === 'unchanged'),
    ...(edges !== undefined ? { edges } : {}),
    ...(caps !== undefined ? { caps } : {}),
    ...(spineFaces !== undefined ? { spineFaces } : {}),
  }
}

function hasAnyEdgeItems(edges: EdgeSubShapeEvolution): boolean {
  return (
    edges.generated.length > 0 ||
    edges.modified.length > 0 ||
    edges.deleted.length > 0 ||
    edges.unchanged.length > 0
  )
}

function hasEvolutionSource(source: EvolutionSource | undefined): boolean {
  if (!source) return false
  if (source.hash !== undefined) return true
  if (source.caps !== undefined && (source.caps.first.length > 0 || source.caps.last.length > 0)) return true
  if (source.edges !== undefined) return hasAnyEdgeItems(source.edges)
  if (source.spineFaces !== undefined && source.spineFaces.length > 0) return true
  return false
}

function normalizeCaps(caps: CapsEvolution | undefined): CapsEvolution | undefined {
  if (!caps) return undefined
  return caps.first.length > 0 || caps.last.length > 0 ? caps : undefined
}

function normalizeEdges(edges: EdgeSubShapeEvolution | undefined): EdgeSubShapeEvolution | undefined {
  if (!edges || !hasAnyEdgeItems(edges)) return undefined
  return edges
}

/** Fill face-target refs/hashes/positions from the result face index. */
function enrichEdgeTargets(
  items: SubShapeEvolutionItem[],
  outIndex: FaceIndex | undefined,
): SubShapeEvolutionItem[] {
  if (!outIndex) return items
  return items.map((item) => ({
    ...item,
    targets: item.targets.map((target) => {
      if (target.kind !== 'face') return target
      const hash =
        target.hash ?? (target.outputOrdinal >= 0 ? outIndex.hashes[target.outputOrdinal] : undefined)
      if (hash === undefined) return target
      const ref = outIndex.byHash.get(hash) ?? target.ref
      const pos = outIndex.hashes.indexOf(hash)
      return {
        ...target,
        hash,
        outputOrdinal: pos >= 0 ? pos : target.outputOrdinal,
        ...(ref ? { ref } : {}),
      }
    }),
  }))
}

function enrichEdges(
  edges: EdgeSubShapeEvolution | undefined,
  outIndex: FaceIndex | undefined,
): EdgeSubShapeEvolution | undefined {
  if (!edges) return undefined
  return {
    generated: enrichEdgeTargets(edges.generated, outIndex),
    modified: enrichEdgeTargets(edges.modified, outIndex),
    deleted: enrichEdgeTargets(edges.deleted, outIndex),
    unchanged: enrichEdgeTargets(edges.unchanged, outIndex),
  }
}

/**
 * Build a public ShapeEvolution snapshot after an op produced `out`.
 *
 * @param op - op name (e.g. 'subtract').
 * @param inputs - input shapes consumed by the op (top-level geometry args).
 * @param out - produced shape whose slot may carry evolution data.
 * @param faceEvolution - legacy ordinal map (`inOrd → outOrd[]`, first input basis).
 * @param source - structured evolution source (hash-keyed face map, edges, caps).
 * @returns JSON-safe evolution snapshot.
 */
export function buildEvolutionSnapshot(
  op: string | null,
  inputs: Shape[],
  out: Shape | undefined,
  faceEvolution?: Map<number, number[]>,
  source?: EvolutionSource,
): ShapeEvolution {
  if (!out) return emptyEvolution(op)
  const roleTable = inputRoleTable(out) as RoleTable | undefined
  const hasLegacy = faceEvolution !== undefined && faceEvolution.size > 0
  const hasSource = hasEvolutionSource(source)
  const roleOnlyEligible = roleTable !== undefined && (inputs.length > 0 || hasSource)
  if (!hasLegacy && !hasSource && !roleOnlyEligible) return emptyEvolution(op)

  let kernel: BrepEngineApi
  try { kernel = getBrepApi() } catch { return emptyEvolution(op) }

  const rawEdges = normalizeEdges(source?.edges)
  const caps = normalizeCaps(source?.caps)
  const spineFaces = source?.spineFaces && source.spineFaces.length > 0 ? source.spineFaces : undefined
  let outIndexCache: FaceIndex | undefined
  const getOutIndex = (): FaceIndex => {
    if (!outIndexCache) outIndexCache = faceIndex(kernel, out, asStmtId('output'))
    return outIndexCache
  }

  // Role-only coverage: output faces with a role-table name (no parent hashes).
  if (!hasLegacy && source?.hash === undefined) {
    const records: EvolutionRecord[] = []
    if (roleOnlyEligible && roleTable) {
      const seen = new Set<string>()
      for (const [origin, roles] of roleTable) {
        for (const role of roles.keys()) {
          const key = `${String(origin)}\u0000${role}`
          if (seen.has(key)) continue
          seen.add(key)
          const toRef: FaceTopoRef = { kind: 'face', origin, role, hint: minimalHint() }
          records.push({ relation: 'unchanged', from: [], to: [toRef], fromRole: role })
        }
      }
    }
    const outIndex = rawEdges ? getOutIndex() : undefined
    const enrichedEdges = enrichEdges(rawEdges, outIndex)
    return withGroups(op, records.length > 0 ? 'roles' : 'none', records, [], enrichedEdges, caps, spineFaces)
  }

  const outIndex = getOutIndex()
  const outHashes = outIndex.hashes
  const outSet = new Set(outHashes)

  const inputByHash = new Map<number, InputFaceInfo>()
  const inputFaces: InputFaceInfo[] = []
  inputs.forEach((shape, inputIndex) => {
    const idx = faceIndex(kernel, shape, asStmtId(`input:${inputIndex}`))
    for (let ordinal = 0; ordinal < idx.hashes.length; ordinal++) {
      const hash = idx.hashes[ordinal]!
      const ref = idx.byHash.get(hash) ?? {
        kind: 'face' as const,
        origin: asStmtId(`input:${inputIndex}`),
        role: `face:${ordinal}`,
        hint: minimalHint(),
      }
      const info: InputFaceInfo = { inputIndex, inputOrdinal: ordinal, hash, ref }
      inputFaces.push(info)
      if (!inputByHash.has(hash)) inputByHash.set(hash, info)
    }
  })
  const inputHashSet = new Set(inputByHash.keys())

  const hashEvo: HashEvolution =
    source?.hash ??
    legacyOrdinalToHashEvolution(kernel, inputs[0], outIndex, faceEvolution!)

  const outRefByHash = (hash: number): FaceTopoRef | undefined => outIndex.byHash.get(hash)
  const records: EvolutionRecord[] = []
  const modifiedOutputHashes = new Set<number>()

  for (const [inHash, outHashList] of hashEvo.modified) {
    for (const h of outHashList) modifiedOutputHashes.add(h)
    const toRefs: FaceTopoRef[] = []
    for (const h of outHashList) {
      if (!outSet.has(h)) continue
      const ref = outRefByHash(h)
      if (ref) toRefs.push(ref)
    }
    if (toRefs.length === 0) continue
    const info = inputByHash.get(inHash)
    records.push({
      relation: 'modified',
      from: info ? [info.ref] : [],
      to: toRefs,
      ...(info ? { inputIndex: info.inputIndex, inputOrdinal: info.inputOrdinal } : {}),
    })
  }

  // Unchanged: input face hash survives verbatim in the result and is not a
  // key in the modified map.
  for (const info of inputFaces) {
    if (hashEvo.modified.has(info.hash)) continue
    if (!outSet.has(info.hash)) continue
    const toRef = outRefByHash(info.hash)
    if (!toRef) continue
    records.push({
      relation: 'unchanged',
      from: [info.ref],
      to: [toRef],
      inputIndex: info.inputIndex,
      inputOrdinal: info.inputOrdinal,
    })
  }

  // Deleted: explicit deleted input hashes resolved back to their input face.
  for (const h of hashEvo.deleted) {
    const info = inputByHash.get(h)
    if (!info) continue
    records.push({
      relation: 'deleted',
      from: [info.ref],
      to: [],
      inputIndex: info.inputIndex,
      inputOrdinal: info.inputOrdinal,
    })
  }

  // Generated: result faces that are neither modified outputs nor surviving
  // input faces. The native `evo.generated` bucket is NOT used here (its hashes
  // are intermediate shapes with zero survivors in the result).
  for (const h of outHashes) {
    if (modifiedOutputHashes.has(h) || inputHashSet.has(h)) continue
    const ref = outRefByHash(h)
    if (ref) records.push({ relation: 'generated', from: [], to: [ref] })
  }

  const unattributed = records
    .filter((r) => r.relation === 'generated' && r.from.length === 0)
    .flatMap((r) => r.to)
  return withGroups(op, 'exact', records, unattributed, enrichEdges(rawEdges, outIndex), caps, spineFaces)
}

/** Query accepted by {@link evolutionImages}. */
export interface EvolutionImagesQuery {
  /** Input shape index (defaults to 0). */
  inputIndex?: number
  /** Sub-shape kind to query. */
  kind: 'face' | 'edge'
  /** 0-based ordinals of the queried input sub-shapes of that kind. */
  ordinals: readonly number[]
}

/**
 * Images of input faces/edges in the result: modified successors plus verbatim
 * unchanged survivors. Generated side shapes and deleted inputs are excluded.
 *
 * @param snapshot - shape evolution snapshot.
 * @param query - input index, sub-shape kind, and 0-based ordinals.
 * @returns FaceTopoRefs for face queries, SubShapeTargets for edge queries.
 */
export function evolutionImages(
  snapshot: ShapeEvolution,
  query: EvolutionImagesQuery,
): FaceTopoRef[] | SubShapeTarget[] {
  const inputIndex = query.inputIndex ?? 0
  const wanted = new Set(query.ordinals)
  if (query.kind === 'face') {
    const out: FaceTopoRef[] = []
    const seen = new Set<string>()
    for (const record of snapshot.records) {
      if (record.relation !== 'modified' && record.relation !== 'unchanged') continue
      if (record.inputIndex !== inputIndex || record.inputOrdinal === undefined) continue
      if (!wanted.has(record.inputOrdinal)) continue
      for (const ref of record.to) {
        if (ref.kind !== 'face') continue
        const key = `${String(ref.origin)}\u0000${ref.role}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push(ref)
      }
    }
    return out
  }
  const out: SubShapeTarget[] = []
  const seen = new Set<string>()
  const groups = snapshot.edges
    ? [snapshot.edges.modified, snapshot.edges.unchanged]
    : []
  for (const group of groups) {
    for (const item of group) {
      if (item.input.inputIndex !== inputIndex || item.input.kind !== 'edge') continue
      if (!wanted.has(item.input.inputOrdinal)) continue
      for (const target of item.targets) {
        const key = `${target.kind}:${target.outputOrdinal}:${target.hash ?? ''}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push(target)
      }
    }
  }
  return out
}

/**
 * Public `cad.evolution(shape)` implementation.
 *
 * The root journal's `lastOp` is the single source of truth: a snapshot is
 * returned only when the shape's own journal layer carries a `lastOp` that
 * matches the captured snapshot's op. An empty root `lastOp` (an op that writes
 * no `lastOp`, an untracked shape, or a `noTracking` journal) never falls back
 * to an older captured snapshot.
 *
 * @param shape - a BREP shape produced in the current execution.
 * @returns evolution snapshot (pure JSON-safe data).
 */
export function evolutionOf(shape: Shape): ShapeEvolution {
  if (shape === null || typeof shape !== 'object') return emptyEvolution(null)
  const journal = journalOfShape(shape)
  const lastOp = journal !== undefined && journal.noTracking !== true ? journal.lastOp : undefined
  if (lastOp === undefined) return emptyEvolution(null)
  const slot = getSlot(shape as object) as { evolution?: ShapeEvolution } | undefined
  const snapshot = slot?.evolution
  if (snapshot === undefined || snapshot.op !== lastOp.op) return emptyEvolution(lastOp.op)
  return snapshot
}