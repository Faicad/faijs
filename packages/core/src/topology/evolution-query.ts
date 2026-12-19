/**
 * evolution-query — public shape-evolution snapshot (cad.evolution / cad.history).
 *
 * The snapshot is captured when an op finishes: it reads the kernel's
 * `slot.faceEvolution` (outHash → inHashes[]) for exact history, maps hashes to
 * role-table TopoRefs, and otherwise degrades to role-only coverage. Only JSON-safe
 * TopoRefs are emitted — never session-local kernel hashes.
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { FaceTopoRef, FaceHint, RoleTable, EdgeTopoRef, VertexTopoRef } from './naming/types'
import { hashesOf } from './naming/types'
import type { StmtId } from '../identity'
import { asStmtId } from '../identity'
import { brepOf, inputRoleTable, getSlot } from '../shape'
import { getBrepApi } from '../brep/handle-bridge'

/** TopoRef subset used as evolution endpoint (faces; edges/vertices reserved). */
export type EvolutionRef = FaceTopoRef | EdgeTopoRef | VertexTopoRef

/** One evolution relation record. */
export interface EvolutionRecord {
  relation: 'modified' | 'generated' | 'deleted' | 'unchanged'
  /** Parent side faces (empty for generated without a known parent). */
  from: EvolutionRef[]
  /** Result faces inside this shape (empty for deleted). */
  to: FaceTopoRef[]
  /** Source role name when coverage is role-based (e.g. `wall:3`). */
  fromRole?: string
}

/** Public shape-evolution report returned by `cad.evolution(shape)`. */
export interface ShapeEvolution {
  /** Op name that produced this shape (`subtract` / `fillet` / `extrude` …), or null. */
  op: string | null
  /** Coverage: exact = kernel *WithHistory face map; roles = role table only; none = no record. */
  coverage: 'exact' | 'roles' | 'none'
  records: EvolutionRecord[]
  /** Result faces with no predecessor record. */
  unattributed: FaceTopoRef[]
  /** Derived views grouped by relation (CadQuery History intuition). */
  generated: EvolutionRecord[]
  modified: EvolutionRecord[]
  deleted: EvolutionRecord[]
  unchanged: EvolutionRecord[]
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

interface RefIndex {
  byHash: Map<number, FaceTopoRef>
  hashes: number[]
  refs: FaceTopoRef[]
}

function faceIndex(kernel: BrepEngineApi, shape: Shape, fallbackOrigin: StmtId): RefIndex {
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

/**
 * Build a public ShapeEvolution snapshot after an op produced `out`.
 * @param op - op name (e.g. 'subtract').
 * @param inputs - input shapes consumed by the op.
 * @param out - produced shape whose slot may carry faceEvolution.
 * @param faceEvolution - outHash → parent inHashes[] when the kernel provided history.
 * @returns JSON-safe evolution snapshot.
 */
export function buildEvolutionSnapshot(
  op: string | null,
  inputs: Shape[],
  out: Shape | undefined,
  faceEvolution: Map<number, number[]> | undefined,
): ShapeEvolution {
  if (!out) return emptyEvolution(op)
  let kernel: BrepEngineApi
  try { kernel = getBrepApi() } catch { return emptyEvolution(op) }

  const outFallback = asStmtId('output')
  const outIndex = faceIndex(kernel, out, outFallback)

  if (faceEvolution && faceEvolution.size > 0) {
    const inByHash = new Map<number, FaceTopoRef>()
    const inputOrder: number[] = []
    inputs.forEach((s, i) => {
      const idx = faceIndex(kernel, s, asStmtId(`input:${i}`))
      for (const h of idx.hashes) inputOrder.push(h)
      for (const [h, ref] of idx.byHash) if (!inByHash.has(h)) inByHash.set(h, ref)
    })
    const records: EvolutionRecord[] = []
    const usedParents = new Set<number>()
    const coveredOut = new Set<number>()
    for (const [outHash, parents] of faceEvolution) {
      const toRef = outIndex.byHash.get(outHash)
      if (!toRef) continue
      coveredOut.add(outHash)
      const fromRefs = parents.map((h) => inByHash.get(h)).filter((r): r is FaceTopoRef => r !== undefined)
      for (const h of parents) usedParents.add(h)
      if (parents.length === 0) {
        records.push({ relation: 'generated', from: [], to: [toRef] })
      } else if (parents.length === 1 && parents[0] === outHash) {
        records.push({ relation: 'unchanged', from: fromRefs, to: [toRef] })
      } else {
        records.push({ relation: 'modified', from: fromRefs, to: [toRef] })
      }
    }
    for (const h of outIndex.hashes) {
      if (!coveredOut.has(h)) {
        const ref = outIndex.byHash.get(h)
        if (ref) records.push({ relation: 'generated', from: [], to: [ref] })
      }
    }
    for (const h of inputOrder) {
      if (usedParents.has(h)) continue
      const ref = inByHash.get(h)
      if (ref) records.push({ relation: 'deleted', from: [ref], to: [] })
    }
    const unattributed = records
      .filter((r) => r.relation === 'generated' && r.from.length === 0)
      .flatMap((r) => r.to)
    return withGroups(op, 'exact', records, unattributed)
  }

  // Role-only coverage: output faces with a role-table name (no parent hashes).
  const table = inputRoleTable(out) as RoleTable | undefined
  if (table) {
    const records: EvolutionRecord[] = []
    const seen = new Set<string>()
    for (const [origin, roles] of table) {
      for (const role of roles.keys()) {
        const key = `${String(origin)}\u0000${role}`
        if (seen.has(key)) continue
        seen.add(key)
        const toRef: FaceTopoRef = { kind: 'face', origin, role, hint: minimalHint() }
        records.push({ relation: 'unchanged', from: [], to: [toRef], fromRole: role })
      }
    }
    if (records.length > 0) return withGroups(op, 'roles', records, [])
  }
  return emptyEvolution(op)
}

function withGroups(
  op: string | null,
  coverage: ShapeEvolution['coverage'],
  records: EvolutionRecord[],
  unattributed: FaceTopoRef[],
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
  }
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