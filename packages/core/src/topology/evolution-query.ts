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
import { getBrepApi } from '../brep/handle-bridge'
import type {
  CapsEvolution,
  EdgeSubShapeEvolution,
  EvolutionRef,
  EvolutionRecord,
  EvolutionSource,
  HashEvolution,
  ShapeEvolution,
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
  }
}

function hasEvolutionSource(source: EvolutionSource | undefined): boolean {
  if (!source) return false
  if (source.hash !== undefined) return true
  if (source.caps !== undefined) return true
  if (source.edges !== undefined) {
    const e = source.edges
    return (
      e.generated.length > 0 ||
      e.modified.length > 0 ||
      e.deleted.length > 0 ||
      e.unchanged.length > 0
    )
  }
  return false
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
  const roleOnlyEligible = inputs.length > 0 && roleTable !== undefined
  if (!hasLegacy && !hasSource && !roleOnlyEligible) return emptyEvolution(op)

  let kernel: BrepEngineApi
  try { kernel = getBrepApi() } catch { return emptyEvolution(op) }

  const edges = source?.edges
  const caps = source?.caps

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
    return withGroups(op, records.length > 0 ? 'roles' : 'none', records, [], edges, caps)
  }

  const outFallback = asStmtId('output')
  const outIndex = faceIndex(kernel, out, outFallback)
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
  return withGroups(op, 'exact', records, unattributed, edges, caps)
}

/**
 * Public `cad.evolution(shape)` implementation.
 * @param shape - a BREP shape produced in the current execution.
 * @returns evolution snapshot (pure JSON-safe data).
 */
export function evolutionOf(shape: Shape): ShapeEvolution {
  if (shape === null || typeof shape !== 'object') return emptyEvolution(null)
  const slot = getSlot(shape as object) as { evolution?: ShapeEvolution } | undefined
  return slot?.evolution ?? emptyEvolution(null)
}