/**
 * evolution-query — public shape-evolution snapshot (cad.evolution / cad.history).
 *
 * R4.4: snapshots carry runtime TopoKey objects (structured Role, never hints or
 * face lists). Sub-shapes without a persistent key are expressed with standalone
 * 0-based `inputOrdinals` / `outputOrdinals` fields. `evolutionOf(shape)` reads
 * only the shape's own journal `lastOp.snapshot`.
 *
 * R5: the snapshot is derived from TopoJournal identity layers only (never from
 * legacy slot `faceEvolution` / `evolutionSource` carriers).
 */

import type { Shape } from '../shape/types'
import type { TopoKey } from './journal/types'
import { topoKeyIndexKey } from './journal/role'
import { journalOfShape } from './journal/shape-journal'
import { listLiveEntries } from './journal/overlay-journal'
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

function sameHashes(a?: readonly number[], b?: readonly number[]): boolean | undefined {
  if (a === undefined || b === undefined) return undefined
  if (a.length !== b.length) return false
  if (a.length === 0) return true
  const setB = new Set(b)
  for (const h of a) if (!setB.has(h)) return false
  return true
}

/**
 * Build a public ShapeEvolution snapshot after an op produced `out`.
 *
 * Records are derived from the input and output journals: input live face
 * entries are matched to output entries by their (origin, role) TopoKey. An
 * input face whose key survives is `unchanged` when its hashes are equal and
 * `modified` otherwise; a missing key is `deleted`; output entries whose key
 * is absent from every input journal are `generated`.
 *
 * @param op - op name (e.g. 'subtract').
 * @param inputs - input shapes consumed by the op (top-level geometry args).
 * @param out - produced shape whose journal carries the output identity layer.
 * @returns JSON-safe evolution snapshot.
 */
export function buildEvolutionSnapshot(
  op: string | null,
  inputs: Shape[],
  out: Shape | undefined,
): ShapeEvolution {
  if (!out || inputs.length === 0) return emptyEvolution(op)
  const outJournal = journalOfShape(out as object)
  if (outJournal === undefined || outJournal.noTracking === true) return emptyEvolution(op)

  const outLive = listLiveEntries(outJournal, 'face')
  const outByKey = new Map<string, (typeof outLive)[number]['entity']>()
  for (const { origin, entity } of outLive) {
    outByKey.set(topoKeyIndexKey({ kind: 'face', origin, role: entity.role }), entity)
  }

  interface InFace {
    inputIndex: number
    inputOrdinal: number
    ref: TopoKey
    key: string
    hashes?: readonly number[]
  }
  const inFaces: InFace[] = []
  inputs.forEach((shape, inputIndex) => {
    const j = journalOfShape(shape as object)
    if (j === undefined || j.noTracking === true) return
    for (const { origin, entity } of listLiveEntries(j, 'face')) {
      const ordinal = entity.ordinals[0]
      if (ordinal === undefined) continue
      const ref: TopoKey = { kind: 'face', origin, role: entity.role }
      inFaces.push({
        inputIndex,
        inputOrdinal: ordinal,
        ref,
        key: topoKeyIndexKey(ref),
        ...(entity.hashes !== undefined ? { hashes: entity.hashes } : {}),
      })
    }
  })
  const inKeySet = new Set(inFaces.map((f) => f.key))

  const records: EvolutionRecord[] = []
  for (const info of inFaces) {
    const outEntity = outByKey.get(info.key)
    if (outEntity === undefined) {
      records.push({
        relation: 'deleted',
        from: [info.ref],
        to: [],
        inputIndex: info.inputIndex,
        inputOrdinal: info.inputOrdinal,
        inputOrdinals: [info.inputOrdinal],
      })
      continue
    }
    const outputOrdinals = [...outEntity.ordinals]
    if (outputOrdinals.length === 0) continue
    const unchanged = sameHashes(info.hashes, outEntity.hashes) !== false
    records.push({
      relation: unchanged ? 'unchanged' : 'modified',
      from: [info.ref],
      to: [info.ref],
      inputIndex: info.inputIndex,
      inputOrdinal: info.inputOrdinal,
      inputOrdinals: [info.inputOrdinal],
      outputOrdinals,
    })
  }

  for (const { origin, entity } of outLive) {
    const key = topoKeyIndexKey({ kind: 'face', origin, role: entity.role })
    if (inKeySet.has(key)) continue
    const ref: TopoKey = { kind: 'face', origin, role: entity.role }
    for (const ordinal of entity.ordinals) {
      records.push({
        relation: 'generated',
        from: [],
        to: [ref],
        outputOrdinals: [ordinal],
      })
    }
  }

  const unattributed = records
    .filter((r) => r.relation === 'generated' && r.from.length === 0)
    .flatMap((r) => r.to)

  // Edge evolution derived from journal edge identity layers (R5).
  const outEdges = listLiveEntries(outJournal, 'edge')
  const outEdgeByKey = new Map<string, (typeof outEdges)[number]>()
  for (const entry of outEdges) {
    outEdgeByKey.set(topoKeyIndexKey({ kind: 'edge', origin: entry.origin, role: entry.entity.role }), entry)
  }
  const edgeModified: SubShapeEvolutionItem[] = []
  const edgeDeleted: SubShapeEvolutionItem[] = []
  const edgeUnchanged: SubShapeEvolutionItem[] = []
  const inputEdgeKeys = new Set<string>()
  const edgeTargets = (entry: (typeof outEdges)[number]): SubShapeTarget[] =>
    entry.entity.ordinals.map((ordinal) => ({
      kind: 'edge' as const,
      outputOrdinal: ordinal,
      ...(entry.entity.hashes?.[entry.entity.ordinals.indexOf(ordinal)] !== undefined
        ? { hash: entry.entity.hashes[entry.entity.ordinals.indexOf(ordinal)]! }
        : {}),
    }))
  inputs.forEach((shape, inputIndex) => {
    const j = journalOfShape(shape as object)
    if (j === undefined || j.noTracking === true) return
    for (const { origin, entity } of listLiveEntries(j, 'edge')) {
      const key = topoKeyIndexKey({ kind: 'edge', origin, role: entity.role })
      inputEdgeKeys.add(key)
      for (const inputOrdinal of entity.ordinals) {
        const outEntry = outEdgeByKey.get(key)
        if (outEntry === undefined) {
          edgeDeleted.push({
            input: { inputIndex, kind: 'edge', inputOrdinal },
            relation: 'deleted',
            targets: [],
          })
        } else {
          const unchanged = sameHashes(entity.hashes, outEntry.entity.hashes) !== false
          const item: SubShapeEvolutionItem = {
            input: { inputIndex, kind: 'edge', inputOrdinal },
            relation: unchanged ? 'unchanged' : 'modified',
            targets: edgeTargets(outEntry),
          }
          if (unchanged) edgeUnchanged.push(item)
          else edgeModified.push(item)
        }
      }
    }
  })
  const edgeGenerated: SubShapeEvolutionItem[] = []
  for (const entry of outEdges) {
    const key = topoKeyIndexKey({ kind: 'edge', origin: entry.origin, role: entry.entity.role })
    if (inputEdgeKeys.has(key)) continue
    edgeGenerated.push({
      input: { inputIndex: 0, kind: 'edge', inputOrdinal: 0 },
      relation: 'generated',
      targets: edgeTargets(entry),
    })
  }
  const edges: EdgeSubShapeEvolution | undefined =
    edgeModified.length + edgeDeleted.length + edgeUnchanged.length + edgeGenerated.length > 0
      ? { generated: edgeGenerated, modified: edgeModified, deleted: edgeDeleted, unchanged: edgeUnchanged }
      : undefined
  return withGroups(op, 'exact', records, unattributed, edges)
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