/**
 * subshape-evolution — decode native `*Indexed` sub-shape evolution into
 * hash-keyed face evolution plus edge-level items and sweep caps.
 *
 * Native indexed encoding (occt-wasm EvolutionData):
 * - `modifiedIndexed`: `[input, face, count, kind, position, …]`
 * - `deletedIndexed`: `[input, face]` pairs
 * - `edgeGeneratedIndexed` / `edgeModifiedIndexed`: `[input, edge, count, kind, position, …]`
 * - `edgeDeletedIndexed`: `[input, edge]` pairs
 * - `firstShapeIndexed` / `lastShapeIndexed`: result face positions
 * Kinds are TopAbs_ShapeEnum values; only 4 (face), 6 (edge), 7 (vertex) are kept.
 */

import type { BrepEngineApi } from './engine/primitives'
import type { BrepEvolutionData, BrepHandle } from './engine/types'
import { BREP_HASH_BOUND } from './engine/types'

/** Hash-keyed face evolution: input face hash → output face hashes. */
export interface HashEvolution {
  readonly modified: ReadonlyMap<number, readonly number[]>
  readonly deleted: ReadonlySet<number>
}

/** Sub-shape kind used by indexed evolution targets. */
export type SubShapeKind = 'face' | 'edge' | 'vertex'

/** Result-side sub-shape reference. */
export interface SubShapeTarget {
  kind: SubShapeKind
  outputOrdinal: number
  hash?: number
}

/** Input-side sub-shape reference. */
export interface SubShapeSource {
  inputIndex: number
  kind: 'face' | 'edge'
  inputOrdinal: number
  hash?: number
}

/** One sub-shape evolution item (source → targets). */
export interface SubShapeEvolutionItem {
  input: SubShapeSource
  relation: 'modified' | 'generated' | 'deleted' | 'unchanged'
  targets: SubShapeTarget[]
}

/** Edge-level evolution view consumed by low-level op history. */
export interface EdgeSubShapeEvolution {
  generated: SubShapeEvolutionItem[]
  modified: SubShapeEvolutionItem[]
  deleted: SubShapeEvolutionItem[]
  unchanged: SubShapeEvolutionItem[]
}

/** Sweep start/end cap face ordinals (0-based result face positions). */
export interface CapsEvolution {
  first: number[]
  last: number[]
}

/** Faces swept jointly from a spine edge and a profile edge. */
export interface SpineGeneratedFaces {
  spineEdgePos: number
  profileEdgePos: number
  facePositions: number[]
}

/** Inputs tracked by the operation, in the kernel's input index space. */
export interface TrackedSubShapeInput {
  shape: BrepHandle
  /** 0-based input index as reported in `*Indexed` lists (0=A, 1=B, …). */
  inputIndex: number
}

/** Result of decoding native history into the public evolution data plane. */
export interface DecodedSubShapeEvolution {
  hash: HashEvolution
  edges: EdgeSubShapeEvolution
  caps: CapsEvolution
  spineFaces: SpineGeneratedFaces[]
}

function kindOf(kindNum: number): SubShapeKind | undefined {
  if (kindNum === 4) return 'face'
  if (kindNum === 6) return 'edge'
  if (kindNum === 7) return 'vertex'
  return undefined
}

/** Internal decode failure: corrupt native `*Indexed` data is never silently truncated or skipped. */
export class SubShapeDecodeError extends Error {
  /** Stable code identifying a corrupt or truncated native `*Indexed` payload. */
  readonly code = 'E_TOPO_DECODE_FAILED'
  constructor(message: string) {
    super(message)
    this.name = 'SubShapeDecodeError'
  }
}

/** One decoded target of an indexed entry (kindNum preserved for strict kind filtering). */
export interface IndexedTargetPosition {
  readonly kindNum: number
  readonly kind: SubShapeKind | undefined
  readonly position: number
}

/** Shared strict decode result keyed by `(inputIndex, inOrdinal0)`. */
export interface DecodedIndexedEvolution {
  readonly modified: Map<number, Map<number, readonly IndexedTargetPosition[]>>
  readonly generated: Map<number, Map<number, readonly IndexedTargetPosition[]>>
  readonly deleted: Map<number, Set<number>>
}

/** Spec for the shared indexed decoder (internal to brep / brep/evolution helpers). */
export interface IndexedDecodeSpec {
  /** Keep only targets of this TopAbs kind (4=face, 6=edge, 7=vertex); other kinds are still validated. */
  readonly targetKind?: 4 | 6 | 7
  /** Source kind whose input counts are validated against `limits.inputCounts`. */
  readonly sourceKind: 'face' | 'edge'
}

/** Bounds used to reject out-of-range source ordinals and target positions. */
export interface IndexedDecodeLimits {
  readonly inputCounts: ReadonlyMap<number, number>
  readonly outputCounts: Readonly<Partial<Record<SubShapeKind, number>>>
}

function assertNonNegInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new SubShapeDecodeError(`${label} must be a non-negative integer, got ${value}`)
  }
}

function putDecoded(
  map: Map<number, Map<number, readonly IndexedTargetPosition[]>>,
  input: number,
  ordinal: number,
  targets: readonly IndexedTargetPosition[],
): void {
  let byOrdinal = map.get(input)
  if (!byOrdinal) {
    byOrdinal = new Map()
    map.set(input, byOrdinal)
  }
  const prev = byOrdinal.get(ordinal)
  byOrdinal.set(ordinal, prev ? [...prev, ...targets] : [...targets])
}

/**
 * Shared strict decoder for native `*Indexed` sub-shape evolution.
 *
 * Format: `[input, ordinal, count, (kindNum, position)...] × N` for modified/generated,
 * `[input, ordinal] × M` for deleted. Truncated headers, trailing pairs, out-of-range
 * counts/ordinals/positions and non-integer values throw {@link SubShapeDecodeError}
 * instead of silently slicing or skipping entries.
 *
 * @param lists - the three `*Indexed` arrays for one source kind.
 * @param spec - target-kind filter and source kind.
 * @param limits - authoritative input/output sub-shape counts.
 * @returns strictly decoded `(inputIndex, inOrdinal0)` maps.
 */
export function decodeIndexedLists(
  lists: {
    readonly modifiedIndexed?: readonly number[]
    readonly generatedIndexed?: readonly number[]
    readonly deletedIndexed?: readonly number[]
  },
  spec: IndexedDecodeSpec,
  limits: IndexedDecodeLimits,
): DecodedIndexedEvolution {
  const decodeEntries = (list: readonly number[] | undefined, field: string): Map<number, Map<number, readonly IndexedTargetPosition[]>> => {
    const out = new Map<number, Map<number, readonly IndexedTargetPosition[]>>()
    if (!list || list.length === 0) return out
    let i = 0
    while (i < list.length) {
      if (i + 3 > list.length) {
        throw new SubShapeDecodeError(`${field}: truncated entry header at ${i} (length ${list.length})`)
      }
      const input = list[i]!
      const ordinal = list[i + 1]!
      const count = list[i + 2]!
      assertNonNegInt(input, `${field}[${i}] input`)
      assertNonNegInt(ordinal, `${field}[${i + 1}] ordinal`)
      assertNonNegInt(count, `${field}[${i + 2}] count`)
      const inCount = limits.inputCounts.get(input)
      if (inCount === undefined || ordinal >= inCount) {
        throw new SubShapeDecodeError(`${field}: source (${input}, ${ordinal}) outside tracked input counts`)
      }
      const next = i + 3 + count * 2
      if (next > list.length) {
        throw new SubShapeDecodeError(`${field}: count ${count} exceeds remaining ${list.length - i - 3} slots at ${i}`)
      }
      const targets: IndexedTargetPosition[] = []
      for (let c = 0; c < count; c++) {
        const kindNum = list[i + 3 + c * 2]!
        const position = list[i + 4 + c * 2]!
        assertNonNegInt(kindNum, `${field} target kind`)
        assertNonNegInt(position, `${field} target position`)
        const kind = kindOf(kindNum)
        if (kind !== undefined) {
          const outCount = limits.outputCounts[kind]
          if (outCount !== undefined && position >= outCount) {
            throw new SubShapeDecodeError(`${field}: target ${kind} position ${position} >= output count ${outCount}`)
          }
        }
        if (spec.targetKind === undefined || kindNum === spec.targetKind) {
          targets.push({ kindNum, kind, position })
        }
      }
      putDecoded(out, input, ordinal, targets)
      i = next
    }
    return out
  }
  const decodePairs = (list: readonly number[] | undefined, field: string): Map<number, Set<number>> => {
    const out = new Map<number, Set<number>>()
    if (!list || list.length === 0) return out
    if (list.length % 2 !== 0) {
      throw new SubShapeDecodeError(`${field}: odd length ${list.length} (truncated pair)`)
    }
    for (let i = 0; i < list.length; i += 2) {
      const input = list[i]!
      const ordinal = list[i + 1]!
      assertNonNegInt(input, `${field}[${i}] input`)
      assertNonNegInt(ordinal, `${field}[${i + 1}] ordinal`)
      const inCount = limits.inputCounts.get(input)
      if (inCount === undefined || ordinal >= inCount) {
        throw new SubShapeDecodeError(`${field}: source (${input}, ${ordinal}) outside tracked input counts`)
      }
      let set = out.get(input)
      if (!set) {
        set = new Set()
        out.set(input, set)
      }
      set.add(ordinal)
    }
    return out
  }
  return {
    modified: decodeEntries(lists.modifiedIndexed, 'modifiedIndexed'),
    generated: decodeEntries(lists.generatedIndexed, 'generatedIndexed'),
    deleted: decodePairs(lists.deletedIndexed, 'deletedIndexed'),
  }
}

/**
 * Convenience wrapper over a full {@link BrepEvolutionData} face-level indexed triple.
 * @param evo - native evolution data containing the `*Indexed` arrays.
 * @param spec - source/target ordinal limits for each sub-shape kind.
 * @param limits - native `input` index bounds.
 * @returns strictly decoded modified/generated/deleted indexed entries.
 */
export function decodeIndexedEvolution(
  evo: Pick<BrepEvolutionData, 'modifiedIndexed' | 'generatedIndexed' | 'deletedIndexed'>,
  spec: IndexedDecodeSpec,
  limits: IndexedDecodeLimits,
): DecodedIndexedEvolution {
  return decodeIndexedLists(evo, spec, limits)
}

function decodeRle(list: readonly number[] | undefined): Map<number, number[]> {
  const map = new Map<number, number[]>()
  if (!list || list.length === 0) return map
  let i = 0
  while (i + 1 < list.length) {
    const inHash = list[i]!
    const count = list[i + 1]!
    const start = i + 2
    const end = Math.min(list.length, start + Math.max(0, count))
    const outs = list.slice(start, end)
    const existing = map.get(inHash)
    if (existing) existing.push(...outs)
    else map.set(inHash, [...outs])
    i = end
  }
  return map
}

function appendHash(map: Map<number, number[]>, key: number, values: readonly number[]): void {
  const existing = map.get(key)
  if (!existing) {
    map.set(key, [...values])
    return
  }
  for (const v of values) {
    if (!existing.includes(v)) existing.push(v)
  }
}

/**
 * Decode native evolution data into hash-keyed faces + edge items + caps.
 *
 * @param kernel - BREP engine API used for `subShapeHashes`.
 * @param evo - native evolution data (with optional `*Indexed` fields).
 * @param tracked - input shapes with their kernel input indices.
 * @returns decoded hash evolution, edge evolution, and sweep caps.
 */
export function decodeSubShapeEvolution(
  kernel: BrepEngineApi,
  evo: BrepEvolutionData,
  tracked: readonly TrackedSubShapeInput[],
): DecodedSubShapeEvolution {
  const resultHandle = evo.result

  // Per-input hash tables (0-based ordinal → hash), keyed by kernel inputIndex.
  const inputFaceHashes = new Map<number, number[]>()
  const inputEdgeHashes = new Map<number, number[]>()
  for (const t of tracked) {
    try {
      inputFaceHashes.set(t.inputIndex, kernel.subShapeHashes(t.shape, 'face', BREP_HASH_BOUND))
    } catch {
      inputFaceHashes.set(t.inputIndex, [])
    }
    try {
      inputEdgeHashes.set(t.inputIndex, kernel.subShapeHashes(t.shape, 'edge', BREP_HASH_BOUND))
    } catch {
      inputEdgeHashes.set(t.inputIndex, [])
    }
  }

  let resultFaceHashes: number[] = []
  let resultEdgeHashes: number[] = []
  let resultVertexHashes: number[] = []
  try {
    resultFaceHashes = kernel.subShapeHashes(resultHandle, 'face', BREP_HASH_BOUND)
    resultEdgeHashes = kernel.subShapeHashes(resultHandle, 'edge', BREP_HASH_BOUND)
    resultVertexHashes = kernel.subShapeHashes(resultHandle, 'vertex', BREP_HASH_BOUND)
  } catch {
    // leave empty; decoding degrades gracefully
  }

  const outputCounts: Partial<Record<SubShapeKind, number>> = {
    face: resultFaceHashes.length,
    edge: resultEdgeHashes.length,
    vertex: resultVertexHashes.length,
  }
  const faceLimits: IndexedDecodeLimits = {
    inputCounts: new Map([...inputFaceHashes].map(([idx, hs]) => [idx, hs.length])),
    outputCounts,
  }
  const edgeLimits: IndexedDecodeLimits = {
    inputCounts: new Map([...inputEdgeHashes].map(([idx, hs]) => [idx, hs.length])),
    outputCounts,
  }
  const hasIndexedFace =
    (evo.modifiedIndexed?.length ?? 0) > 0 ||
    (evo.generatedIndexed?.length ?? 0) > 0 ||
    (evo.deletedIndexed?.length ?? 0) > 0
  const hasIndexedEdge =
    (evo.edgeModifiedIndexed?.length ?? 0) > 0 ||
    (evo.edgeGeneratedIndexed?.length ?? 0) > 0 ||
    (evo.edgeDeletedIndexed?.length ?? 0) > 0

  // ── Face-level HashEvolution (shared strict decoder) ──
  const modified = new Map<number, number[]>()
  const deleted = new Set<number>()
  if (hasIndexedFace) {
    const faceDecoded = decodeIndexedEvolution(
      evo, { targetKind: 4, sourceKind: 'face' }, faceLimits,
    )
    for (const [input, byOrdinal] of faceDecoded.modified) {
      for (const [ordinal, targets] of byOrdinal) {
        const inHash = inputFaceHashes.get(input)?.[ordinal]
        if (inHash === undefined) continue
        const outs: number[] = []
        for (const target of targets) {
          const outHash = resultFaceHashes[target.position]
          if (outHash !== undefined) outs.push(outHash)
        }
        appendHash(modified, inHash, outs)
      }
    }
    for (const [input, ordinals] of faceDecoded.deleted) {
      for (const ordinal of ordinals) {
        const inHash = inputFaceHashes.get(input)?.[ordinal]
        if (inHash !== undefined) deleted.add(inHash)
      }
    }
  } else {
    for (const [k, v] of decodeRle(evo.modified)) modified.set(k, v)
    for (const h of evo.deleted ?? []) deleted.add(h)
  }

  const hash: HashEvolution = { modified, deleted }

  // ── Edge-level items (shared strict decoder) ──
  const generated: SubShapeEvolutionItem[] = []
  const edgeModified: SubShapeEvolutionItem[] = []
  const edgeDeleted: SubShapeEvolutionItem[] = []
  const unchanged: SubShapeEvolutionItem[] = []

  const resultByKind = (kind: SubShapeKind): number[] =>
    kind === 'face' ? resultFaceHashes : kind === 'edge' ? resultEdgeHashes : resultVertexHashes

  const buildTargets = (targets: readonly IndexedTargetPosition[]): SubShapeTarget[] => {
    const out: SubShapeTarget[] = []
    for (const target of targets) {
      const kind = target.kind
      if (!kind) continue
      const outHash = resultByKind(kind)[target.position]
      out.push({
        kind,
        outputOrdinal: target.position,
        ...(outHash !== undefined ? { hash: outHash } : {}),
      })
    }
    return out
  }

  const buildSource = (input: number, ordinal: number): SubShapeSource => {
    const edgeHash = inputEdgeHashes.get(input)?.[ordinal]
    return {
      inputIndex: input,
      kind: 'edge',
      inputOrdinal: ordinal,
      ...(edgeHash !== undefined ? { hash: edgeHash } : {}),
    }
  }

  const mentioned = new Set<string>()
  const keyOf = (input: number, ordinal: number): string => `${input}:${ordinal}`

  if (hasIndexedEdge) {
    const edgeDecoded = decodeIndexedLists(
      {
        modifiedIndexed: evo.edgeModifiedIndexed,
        generatedIndexed: evo.edgeGeneratedIndexed,
        deletedIndexed: evo.edgeDeletedIndexed,
      },
      { sourceKind: 'edge' },
      edgeLimits,
    )
    for (const [input, byOrdinal] of edgeDecoded.generated) {
      for (const [ordinal, targets] of byOrdinal) {
        if (inputEdgeHashes.get(input)?.[ordinal] === undefined) continue
        mentioned.add(keyOf(input, ordinal))
        generated.push({ input: buildSource(input, ordinal), relation: 'generated', targets: buildTargets(targets) })
      }
    }
    for (const [input, byOrdinal] of edgeDecoded.modified) {
      for (const [ordinal, targets] of byOrdinal) {
        if (inputEdgeHashes.get(input)?.[ordinal] === undefined) continue
        mentioned.add(keyOf(input, ordinal))
        edgeModified.push({ input: buildSource(input, ordinal), relation: 'modified', targets: buildTargets(targets) })
      }
    }
    for (const [input, ordinals] of edgeDecoded.deleted) {
      for (const ordinal of ordinals) {
        mentioned.add(keyOf(input, ordinal))
        edgeDeleted.push({ input: buildSource(input, ordinal), relation: 'deleted', targets: [] })
      }
    }
  }

  // Unchanged input edges: not mentioned by generated/modified/deleted and
  // whose hash still exists in the result edge hashes.
  const resultEdgeSet = new Set(resultEdgeHashes)
  for (const t of tracked) {
    const edgeHashes = inputEdgeHashes.get(t.inputIndex) ?? []
    for (let ordinal = 0; ordinal < edgeHashes.length; ordinal++) {
      const h = edgeHashes[ordinal]!
      if (mentioned.has(keyOf(t.inputIndex, ordinal))) continue
      if (!resultEdgeSet.has(h)) continue
      const targets: SubShapeTarget[] = []
      for (let pos = 0; pos < resultEdgeHashes.length; pos++) {
        if (resultEdgeHashes[pos] === h) {
          targets.push({ kind: 'edge', outputOrdinal: pos, hash: h })
        }
      }
      if (targets.length === 0) continue
      unchanged.push({
        input: { inputIndex: t.inputIndex, kind: 'edge', inputOrdinal: ordinal, hash: h },
        relation: 'unchanged',
        targets,
      })
    }
  }

  const edges: EdgeSubShapeEvolution = {
    generated,
    modified: edgeModified,
    deleted: edgeDeleted,
    unchanged,
  }

  // ── Sweep caps ──
  let first: number[] = []
  let last: number[] = []
  if (evo.firstShapeIndexed && evo.firstShapeIndexed.length > 0) {
    first = [...evo.firstShapeIndexed]
  } else if (evo.firstShape && evo.firstShape.length > 0) {
    for (const h of evo.firstShape) {
      const pos = resultFaceHashes.indexOf(h)
      if (pos >= 0) first.push(pos)
    }
  }
  if (evo.lastShapeIndexed && evo.lastShapeIndexed.length > 0) {
    last = [...evo.lastShapeIndexed]
  } else if (evo.lastShape && evo.lastShape.length > 0) {
    for (const h of evo.lastShape) {
      const pos = resultFaceHashes.indexOf(h)
      if (pos >= 0) last.push(pos)
    }
  }
  const caps: CapsEvolution = { first, last }

  // ── Spine-generated faces ──
  // Encoding: [spineEdgePos, profileEdgePos, count, facePos, ...].
  const spineFaces: SpineGeneratedFaces[] = []
  const spineIdx = evo.spineGeneratedIndexed ?? []
  let si = 0
  while (si + 3 <= spineIdx.length) {
    const spineEdgePos = spineIdx[si]!
    const profileEdgePos = spineIdx[si + 1]!
    const count = Math.max(0, spineIdx[si + 2]!)
    let sj = si + 3
    const facePositions: number[] = []
    for (let k = 0; k < count && sj < spineIdx.length; k++) {
      facePositions.push(spineIdx[sj]!)
      sj++
    }
    spineFaces.push({ spineEdgePos, profileEdgePos, facePositions })
    si = sj
  }

  return { hash, edges, caps, spineFaces }
}

/**
 * Compose two sequential hash evolutions: e1 (input → mid) followed by
 * e2 (mid → out). `midHashes` is the intermediate result's face hash set and
 * `outHashes` the final result's face hash set.
 *
 * - For each `in → midList` in e1.modified: each `m` either follows e2.modified
 *   (filtered to outHashes), survives as `m` when m ∈ outHashes, or produces no
 *   successor (deleted downstream; the original input then lands in `deleted`).
 * - `deleted` = e1.deleted ∪ original-input hashes deleted by e2.
 *
 * @param e1 - first stage evolution.
 * @param e2 - second stage evolution.
 * @param midHashes - intermediate shape face hashes (between e1 and e2).
 * @param outHashes - final shape face hashes.
 * @returns composed HashEvolution.
 */
export function composeHashEvolution(
  e1: HashEvolution,
  e2: HashEvolution,
  midHashes: readonly number[],
  outHashes: readonly number[],
): HashEvolution {
  const outSet = new Set(outHashes)
  const modified = new Map<number, number[]>()
  const deleted = new Set<number>()

  for (const h of e1.deleted) deleted.add(h)

  for (const [inHash, midList] of e1.modified) {
    const outs: number[] = []
    for (const m of midList) {
      if (e2.modified.has(m)) {
        for (const o of e2.modified.get(m) ?? []) {
          if (outSet.has(o) && !outs.includes(o)) outs.push(o)
        }
      } else if (outSet.has(m) && !outs.includes(m)) {
        outs.push(m)
      }
    }
    if (outs.length > 0) modified.set(inHash, outs)
    else deleted.add(inHash)
  }

  // e2 deletions of original inputs (hashes that entered e1 directly).
  for (const h of e2.deleted) {
    if (e1.modified.has(h) || e1.deleted.has(h)) {
      if (!modified.has(h)) deleted.add(h)
    } else if (midHashes.includes(h)) {
      // A mid hash that did not come from an e1 modified mapping may still be
      // an unchanged original input; it cannot be attributed without e1 keys,
      // so keep only explicit e1 keys/deleted above.
      continue
    }
  }

  return { modified, deleted }
}