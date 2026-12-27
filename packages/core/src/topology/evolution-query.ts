/**
 * evolution-query — public shape-evolution snapshot (cad.evolution / cad.history).
 *
 * R4.4: snapshots carry runtime TopoKey objects (structured Role, never hints or
 * face lists). Sub-shapes without a persistent key are expressed with standalone
 * 0-based `inputOrdinals` / `outputOrdinals` fields. `evolutionOf(shape)` reads
 * only the shape's own journal `lastOp.snapshot` — never `slot.evolution`.
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { TopoKey } from './journal/types'
import { topoKeyIndexKey } from './journal/role'
import { journalOfShape } from './journal/shape-journal'
import { topoKeyForOrdinal } from './journal/naming-events'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf } from '../shape'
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
type FaceTopoRef = TopoKey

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
  hashes: number[]
}

function faceIndex(kernel: BrepEngineApi, shape: Shape): FaceIndex {
  const hashes: number[] = []
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) return { hashes }
  try {
    const hs = Array.from(kernel.subShapeHashes(handle, 'face', HASH_BOUND))
    for (let i = 0; i < hs.length; i++) hashes.push(hs[i]!)
  } catch {
    // engine cannot enumerate hashes: empty index → coverage degrades
  }
  return { hashes }
}

interface InputFaceInfo {
  inputIndex: number
  inputOrdinal: number
  hash: number
  ref?: FaceTopoRef
}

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
  unattributed: TopoKey[],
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

function enrichEdgeTargets(
  items: SubShapeEvolutionItem[],
  outHashes: readonly number[] | undefined,
  outJournal: ReturnType<typeof journalOfShape>,
): SubShapeEvolutionItem[] {
  if (!outHashes) return items
  return items.map((item) => ({
    ...item,
    targets: item.targets.map((target) => {
      if (target.kind !== 'face') return target
      const hash = target.hash ?? (target.outputOrdinal >= 0 ? outHashes[target.outputOrdinal] : undefined)
      if (hash === undefined) return target
      const pos = outHashes.indexOf(hash)
      const key = topoKeyForOrdinal(outJournal, 'face', pos >= 0 ? pos : target.outputOrdinal)
      return {
        ...target,
        hash,
        outputOrdinal: pos >= 0 ? pos : target.outputOrdinal,
        ...(key ? { ref: key } : {}),
      }
    }),
  }))
}

function enrichEdges(
  edges: EdgeSubShapeEvolution | undefined,
  outHashes: readonly number[] | undefined,
  outJournal: ReturnType<typeof journalOfShape>,
): EdgeSubShapeEvolution | undefined {
  if (!edges) return undefined
  return {
    generated: enrichEdgeTargets(edges.generated, outHashes, outJournal),
    modified: enrichEdgeTargets(edges.modified, outHashes, outJournal),
    deleted: enrichEdgeTargets(edges.deleted, outHashes, outJournal),
    unchanged: enrichEdgeTargets(edges.unchanged, outHashes, outJournal),
  }
}

/**
 * Build a public ShapeEvolution snapshot after an op produced `out`.
 * References are runtime TopoKeys from the output/input journals; when a
 * sub-shape has no persistent key the ordinal fields remain the only source.
 *
 * @param op - op name (e.g. 'subtract').
 * @param inputs - input shapes consumed by the op (top-level geometry args).
 * @param out - produced shape whose journal may carry evolution data.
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
  const outJournal = journalOfShape(out as object)
  const hasLegacy = faceEvolution !== undefined && faceEvolution.size > 0
  const hasSource = hasEvolutionSource(source)
  if (!hasLegacy && !hasSource) return emptyEvolution(op)

  let kernel: BrepEngineApi
  try { kernel = getBrepApi() } catch { return emptyEvolution(op) }

  const rawEdges = normalizeEdges(source?.edges)
  const caps = normalizeCaps(source?.caps)
  const spineFaces = source?.spineFaces && source.spineFaces.length > 0 ? source.spineFaces : undefined
  const outIndex = faceIndex(kernel, out)
  const outHashes = outIndex.hashes
  const outSet = new Set(outHashes)

  const inputByHash = new Map<number, InputFaceInfo>()
  const inputFaces: InputFaceInfo[] = []
  inputs.forEach((shape, inputIndex) => {
    const idx = faceIndex(kernel, shape)
    const journal = journalOfShape(shape as object)
    for (let ordinal = 0; ordinal < idx.hashes.length; ordinal++) {
      const hash = idx.hashes[ordinal]!
      const key = topoKeyForOrdinal(journal, 'face', ordinal) ?? undefined
      const info: InputFaceInfo = { inputIndex, inputOrdinal: ordinal, hash, ...(key ? { ref: key } : {}) }
      inputFaces.push(info)
      if (!inputByHash.has(hash)) inputByHash.set(hash, info)
    }
  })
  const inputHashSet = new Set(inputByHash.keys())

  const hashEvo: HashEvolution =
    source?.hash ?? legacyOrdinalToHashEvolution(kernel, inputs[0], outIndex, faceEvolution!)

  const outKeyByOrdinal = (ordinal: number): TopoKey | undefined =>
    topoKeyForOrdinal(outJournal, 'face', ordinal) ?? undefined
  const records: EvolutionRecord[] = []
  const modifiedOutputHashes = new Set<number>()

  for (const [inHash, outHashList] of hashEvo.modified) {
    for (const h of outHashList) modifiedOutputHashes.add(h)
    const toRefs: TopoKey[] = []
    const outputOrdinals: number[] = []
    for (const h of outHashList) {
      if (!outSet.has(h)) continue
      const pos = outHashes.indexOf(h)
      if (pos < 0) continue
      outputOrdinals.push(pos)
      const key = outKeyByOrdinal(pos)
      if (key) toRefs.push(key)
    }
    if (outputOrdinals.length === 0) continue
    const info = inputByHash.get(inHash)
    records.push({
      relation: 'modified',
      from: info?.ref ? [info.ref] : [],
      to: toRefs,
      ...(info ? { inputIndex: info.inputIndex, inputOrdinal: info.inputOrdinal, inputOrdinals: [info.inputOrdinal] } : {}),
      outputOrdinals,
    })
  }

  for (const info of inputFaces) {
    if (hashEvo.modified.has(info.hash)) continue
    if (!outSet.has(info.hash)) continue
    const pos = outHashes.indexOf(info.hash)
    if (pos < 0) continue
    const key = outKeyByOrdinal(pos)
    records.push({
      relation: 'unchanged',
      from: info.ref ? [info.ref] : [],
      to: key ? [key] : [],
      inputIndex: info.inputIndex,
      inputOrdinal: info.inputOrdinal,
      inputOrdinals: [info.inputOrdinal],
      outputOrdinals: [pos],
    })
  }

  for (const h of hashEvo.deleted) {
    const info = inputByHash.get(h)
    if (!info) continue
    records.push({
      relation: 'deleted',
      from: info.ref ? [info.ref] : [],
      to: [],
      inputIndex: info.inputIndex,
      inputOrdinal: info.inputOrdinal,
      inputOrdinals: [info.inputOrdinal],
    })
  }

  for (let ordinal = 0; ordinal < outHashes.length; ordinal++) {
    const h = outHashes[ordinal]!
    if (modifiedOutputHashes.has(h) || inputHashSet.has(h)) continue
    const key = outKeyByOrdinal(ordinal)
    records.push({
      relation: 'generated',
      from: [],
      to: key ? [key] : [],
      outputOrdinals: [ordinal],
    })
  }

  const unattributed = records
    .filter((r) => r.relation === 'generated' && r.from.length === 0)
    .flatMap((r) => r.to)
  return withGroups(op, 'exact', records, unattributed, enrichEdges(rawEdges, outHashes, outJournal), caps, spineFaces)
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
        const key = topoKeyIndexKey(ref)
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
  if (journal === undefined || journal.noTracking === true) return emptyEvolution(null)
  const lastOp = journal.lastOp
  if (lastOp === undefined) return emptyEvolution(null)
  if (lastOp.snapshot !== undefined) return lastOp.snapshot
  return emptyEvolution(lastOp.op)
}
