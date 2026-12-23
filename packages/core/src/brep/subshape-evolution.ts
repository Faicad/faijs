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
import type {
  CapsEvolution,
  EdgeSubShapeEvolution,
  HashEvolution,
  SpineGeneratedFaces,
  SubShapeEvolutionItem,
  SubShapeKind,
  SubShapeSource,
  SubShapeTarget,
} from '../topology/evolution-types'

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

interface IndexedTarget {
  kindNum: number
  position: number
}

interface IndexedEntry {
  input: number
  ordinal: number
  targets: IndexedTarget[]
}

function parseIndexedEntries(list: readonly number[] | undefined): IndexedEntry[] {
  if (!list || list.length === 0) return []
  const entries: IndexedEntry[] = []
  let i = 0
  while (i + 3 <= list.length) {
    const input = list[i]!
    const ordinal = list[i + 1]!
    const count = list[i + 2]!
    let j = i + 3
    const targets: IndexedTarget[] = []
    for (let k = 0; k < count && j + 1 < list.length; k++) {
      targets.push({ kindNum: list[j]!, position: list[j + 1]! })
      j += 2
    }
    entries.push({ input, ordinal, targets })
    i = j
  }
  return entries
}

function parseIndexedPairs(list: readonly number[] | undefined): Array<[number, number]> {
  if (!list || list.length === 0) return []
  const pairs: Array<[number, number]> = []
  for (let i = 0; i + 1 < list.length; i += 2) {
    pairs.push([list[i]!, list[i + 1]!])
  }
  return pairs
}

function kindOf(kindNum: number): SubShapeKind | undefined {
  if (kindNum === 4) return 'face'
  if (kindNum === 6) return 'edge'
  if (kindNum === 7) return 'vertex'
  return undefined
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

  // ── Face-level HashEvolution ──
  const modified = new Map<number, number[]>()
  if (evo.modifiedIndexed && evo.modifiedIndexed.length > 0) {
    for (const entry of parseIndexedEntries(evo.modifiedIndexed)) {
      const inHash = inputFaceHashes.get(entry.input)?.[entry.ordinal]
      if (inHash === undefined) continue
      const outs: number[] = []
      for (const target of entry.targets) {
        if (target.kindNum !== 4) continue
        const outHash = resultFaceHashes[target.position]
        if (outHash !== undefined) outs.push(outHash)
      }
      appendHash(modified, inHash, outs)
    }
  } else {
    for (const [k, v] of decodeRle(evo.modified)) modified.set(k, v)
  }

  const deleted = new Set<number>()
  if (evo.deletedIndexed && evo.deletedIndexed.length > 0) {
    for (const [input, faceOrdinal] of parseIndexedPairs(evo.deletedIndexed)) {
      const inHash = inputFaceHashes.get(input)?.[faceOrdinal]
      if (inHash !== undefined) deleted.add(inHash)
    }
  } else {
    for (const h of evo.deleted ?? []) deleted.add(h)
  }

  const hash: HashEvolution = { modified, deleted }

  // ── Edge-level items ──
  const generated: SubShapeEvolutionItem[] = []
  const edgeModified: SubShapeEvolutionItem[] = []
  const edgeDeleted: SubShapeEvolutionItem[] = []
  const unchanged: SubShapeEvolutionItem[] = []

  const resultByKind = (kind: SubShapeKind): number[] =>
    kind === 'face' ? resultFaceHashes : kind === 'edge' ? resultEdgeHashes : resultVertexHashes

  const buildTargets = (entry: IndexedEntry): SubShapeTarget[] => {
    const targets: SubShapeTarget[] = []
    for (const target of entry.targets) {
      const kind = kindOf(target.kindNum)
      if (!kind) continue
      const outHash = resultByKind(kind)[target.position]
      targets.push({
        kind,
        outputOrdinal: target.position,
        ...(outHash !== undefined ? { hash: outHash } : {}),
      })
    }
    return targets
  }

  const buildSource = (entry: IndexedEntry): SubShapeSource | undefined => {
    const edgeHash = inputEdgeHashes.get(entry.input)?.[entry.ordinal]
    return {
      inputIndex: entry.input,
      kind: 'edge',
      inputOrdinal: entry.ordinal,
      ...(edgeHash !== undefined ? { hash: edgeHash } : {}),
    }
  }

  const mentioned = new Set<string>()
  const keyOf = (input: number, ordinal: number): string => `${input}:${ordinal}`

  for (const entry of parseIndexedEntries(evo.edgeGeneratedIndexed)) {
    const input = buildSource(entry)
    if (!input) continue
    mentioned.add(keyOf(entry.input, entry.ordinal))
    generated.push({ input, relation: 'generated', targets: buildTargets(entry) })
  }

  for (const entry of parseIndexedEntries(evo.edgeModifiedIndexed)) {
    const input = buildSource(entry)
    if (!input) continue
    mentioned.add(keyOf(entry.input, entry.ordinal))
    edgeModified.push({ input, relation: 'modified', targets: buildTargets(entry) })
  }

  for (const [inputIndex, edgeOrdinal] of parseIndexedPairs(evo.edgeDeletedIndexed)) {
    const input: SubShapeSource = {
      inputIndex,
      kind: 'edge',
      inputOrdinal: edgeOrdinal,
      ...(inputEdgeHashes.get(inputIndex)?.[edgeOrdinal] !== undefined
        ? { hash: inputEdgeHashes.get(inputIndex)![edgeOrdinal]! }
        : {}),
    }
    mentioned.add(keyOf(inputIndex, edgeOrdinal))
    edgeDeleted.push({ input, relation: 'deleted', targets: [] })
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