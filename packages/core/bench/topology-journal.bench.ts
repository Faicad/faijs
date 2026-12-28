/**
 * Topology journal performance benchmark — real OCCT dressup chains.
 *
 * Run on OCCT only (see vitest.topology-bench.config.ts):
 *   npm run bench:topology -w @faicad/faijs -- --maxWorkers=1
 *
 * Scope (corrections.md §8.5/§8.6):
 * - real OCCT box + repeated `cad.chamfer` dressup chain snapshots;
 * - uncompressed threshold-inner layers (1/4/8/16) assert actual chainDepth ==
 *   nominal; the 20-nominal-layer chain crosses the >16 auto-compact threshold
 *   and asserts its compacted steady-state depth (4);
 * - journal update (propagateJournal over real chain journal), cad.topo,
 *   lookupJournal and resolveTopoKey query timings;
 * - compactJournal full consistency: every live key, every effective tombstone
 *   key, root-owned lastOp only (no ancestor lastOp leak);
 * - Role tree encoding: 20-level nested fillet-rim length grows linearly (no
 *   percent escaping), decodeRole(encodeRole(r)) round-trips structurally;
 * - handle liveness: an old Shape wrapper is GC-reclaimed while its journal is
 *   still strongly held, proving the journal stores only Roles + 0-based
 *   ordinals and never retains a BrepHandle/Shape.
 */
import { bench, describe } from 'vitest'
import { CadRuntime, createRuntime } from '../src/cad-runtime/runtime'
import { createApiNamespace } from '../src/api/api-namespace'
import { getEdges } from '../src/api/brep-topology'
import { getBrepApi } from '../src/brep/handle-bridge'
import { getActiveBrepEngineId } from '../src/brep/engine/registry'
import type { BrepHandle } from '../src/brep/engine/types'
import type { Shape } from '../src/shape/types'
import { brepOf } from '../src/shape'
import { journalOfShape } from '../src/topology/journal/shape-journal'
import {
  compactJournal,
  listLiveEntries,
  lookupJournal,
  propagateJournal,
} from '../src/topology/journal/overlay-journal'
import {
  decodeRole,
  encodeRole,
  filletRimRole,
  namedRole,
  normalizeRole,
} from '../src/topology/journal/role'
import { resolveTopoKey } from '../src/topology/journal/resolve-topo-key'
import type { FeatureOrigin, Role, TopoJournal, TopoKey, TopoKeyKind } from '../src/topology/journal/types'
import { createHandleCounter } from '../test/support/handle-counter'
import { untilAfterGc } from '../test/support/force-gc'
import type { HostPorts } from '../src/cad-runtime/ports'

if (getActiveBrepEngineId() !== 'occt') {
  throw new Error(
    `topology benchmark must run on OCCT; active BREP engine is ${JSON.stringify(getActiveBrepEngineId())}`,
  )
}

const KINDS: readonly TopoKeyKind[] = ['face', 'edge', 'vertex']
const NOMINAL_LAYERS = [1, 4, 8, 16, 20] as const
const EXPECTED_DEPTH: Readonly<Record<number, number>> = { 1: 1, 4: 4, 8: 8, 16: 16, 20: 4 }

function chainDepthOf(journal: TopoJournal | undefined): number {
  let depth = 0
  for (let layer = journal; layer !== undefined; layer = layer.parent) depth++
  return depth
}

function countsOf(shape: Shape): { face: number; edge: number; vertex: number } {
  const kernel = getBrepApi()
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) throw new Error('dressup benchmark shape has no BREP handle')
  return {
    face: kernel.getSubShapes(solid, 'face').length,
    edge: kernel.getSubShapes(solid, 'edge').length,
    vertex: kernel.getSubShapes(solid, 'vertex').length,
  }
}

interface ChainSnapshot {
  readonly nominal: number
  readonly shape: Shape
  readonly journal: TopoJournal
  readonly depth: number
  readonly counts: { face: number; edge: number; vertex: number }
}

interface TopoCapableApi {
  readonly chamfer: (shape: Shape, params: Record<string, unknown>) => Promise<Shape>
  readonly topo: (kind: TopoKeyKind, origin: Shape | string, role: Role) => TopoKey
}

async function buildDressupChains(): Promise<{
  snapshots: Map<number, ChainSnapshot>
  runtime: CadRuntime
}> {
  const api = createApiNamespace() as unknown as TopoCapableApi
  const runtime = new CadRuntime(
    { events: { emit: () => undefined } },
    { cad: api as never },
  )
  const initial = await runtime.execute('const s0 = cad.box(200, 120, 80)')
  if (initial.failedAt !== undefined) {
    throw new Error(`dressup chain box failed: ${initial.failedAt.message ?? String(initial.failedAt)}`)
  }
  let shape = initial.outputs!.get('s0' as never) as Shape | undefined
  let journal = shape ? journalOfShape(shape) : undefined
  if (!shape || !journal || journal.noTracking === true) {
    throw new Error('dressup chain base box is untracked')
  }
  const snapshots = new Map<number, ChainSnapshot>()
  const record = (nominal: number): void => {
    const depth = chainDepthOf(journal)
    const expected = EXPECTED_DEPTH[nominal]
    if (depth !== expected) {
      throw new Error(`nominal ${nominal}-layer chain has actual chainDepth=${depth}, expected ${expected}`)
    }
    snapshots.set(nominal, { nominal, shape: shape!, journal: journal!, depth, counts: countsOf(shape!) })
  }
  record(1)

  let completedOps = 0
  for (const nominal of NOMINAL_LAYERS.slice(1)) {
    const targetOps = nominal - 1
    while (completedOps < targetOps) {
      const edgeShapes = getEdges(shape)
      let nextShape: Shape | undefined
      let nextJournal: TopoJournal | undefined
      for (const edge of edgeShapes) {
        try {
          const candidate = await api.chamfer(shape, {
            edges: [edge],
            type: 'equal',
            width: 0.03,
          })
          const candidateJournal = journalOfShape(candidate)
          if (!candidateJournal || candidateJournal.noTracking === true) continue
          nextShape = candidate
          nextJournal = candidateJournal
          break
        } catch {
          // Try the next edge: this is chain construction, not the measured path.
        }
      }
      if (!nextShape || !nextJournal) {
        throw new Error(`dressup chain could not extend past op ${completedOps} (nominal ${nominal})`)
      }
      shape = nextShape
      journal = nextJournal
      completedOps++
    }
    record(nominal)
  }
  return { snapshots, runtime }
}

const { snapshots: chainSnapshots, runtime: chainRuntime } = await buildDressupChains()
void chainRuntime
// Capture the live kernel API before verifyHandleLiveness() creates and disposes
// its own runtime (dispose restores the global backends slot).
const topologyKernel = getBrepApi()

function pickLiveFace(snapshot: ChainSnapshot): { origin: FeatureOrigin; role: Role; key: TopoKey } {
  const entries = listLiveEntries(snapshot.journal, 'face').filter(
    ({ entity }) => entity.state === 'alive' && entity.ordinals.length === 1,
  )
  const entry = entries[0]
  if (!entry) throw new Error(`nominal ${snapshot.nominal}-layer chain has no live single-ordinal face`)
  return {
    origin: entry.origin,
    role: entry.entity.role,
    key: { kind: 'face', origin: entry.origin, role: entry.entity.role },
  }
}

function decodeRemovedKey(key: string): { kind: TopoKeyKind; origin: FeatureOrigin; role: Role } | undefined {
  const i = key.indexOf('\0')
  const j = key.indexOf('\0', i + 1)
  if (i < 0 || j < 0) return undefined
  const kind = key.slice(0, i)
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') return undefined
  try {
    return { kind, origin: key.slice(i + 1, j), role: decodeRole(key.slice(j + 1)) }
  } catch {
    return undefined
  }
}

function assertCompactConsistent(journal: TopoJournal, label: string): { liveKeys: number; tombstones: number } {
  const compacted = compactJournal(journal)
  if (compacted.parent !== undefined) throw new Error(`${label}: compacted journal still has a parent`)
  if (compacted.lastOp !== journal.lastOp) {
    throw new Error(`${label}: compactJournal must preserve exactly the root-owned lastOp`)
  }
  for (let ancestor = journal.parent; ancestor !== undefined; ancestor = ancestor.parent) {
    if (ancestor.lastOp !== undefined && compacted.lastOp === ancestor.lastOp) {
      throw new Error(`${label}: compactJournal leaked an ancestor lastOp`)
    }
  }

  let liveKeys = 0
  for (const kind of KINDS) {
    for (const { origin, entity } of listLiveEntries(journal, kind)) {
      liveKeys++
      const before = lookupJournal(journal, kind, origin, entity.role)
      const after = lookupJournal(compacted, kind, origin, entity.role)
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new Error(`${label}: compact changed lookup for live ${kind} ${origin} ${entity.role.type}`)
      }
      if (after.status !== 'found') {
        throw new Error(`${label}: live ${kind} ${origin} lost after compact (status=${after.status})`)
      }
    }
  }

  let tombstones = 0
  const seenTombstones = new Set<string>()
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) {
    for (const removedKey of layer.removed) {
      if (seenTombstones.has(removedKey)) continue
      seenTombstones.add(removedKey)
      const decoded = decodeRemovedKey(removedKey)
      if (!decoded) continue
      const before = lookupJournal(journal, decoded.kind, decoded.origin, decoded.role)
      if (before.status !== 'deleted') continue
      tombstones++
      const after = lookupJournal(compacted, decoded.kind, decoded.origin, decoded.role)
      if (after.status !== 'deleted') {
        throw new Error(
          `${label}: effective tombstone ${decoded.kind} ${decoded.origin} became ${after.status} after compact`,
        )
      }
    }
  }

  // A root without lastOp must not inherit an ancestor lastOp when compacted.
  const birth = {
    faceDeltas: new Map([
      [`var:__bench\0${JSON.stringify({ type: 'named', name: 'top' })}`, {
        role: namedRole('top'),
        ordinals: [0],
        state: 'alive' as const,
      }],
    ]),
    edgeDeltas: new Map(),
    vertexDeltas: new Map(),
    removed: new Set<string>(),
  }
  const parentWithLastOp: TopoJournal = { ...birth, lastOp: { op: 'ancestorOp' } }
  const childWithoutLastOp: TopoJournal = {
    faceDeltas: new Map(),
    edgeDeltas: new Map(),
    vertexDeltas: new Map(),
    removed: new Set(),
    parent: parentWithLastOp,
  }
  const flatChild = compactJournal(childWithoutLastOp)
  if (flatChild.lastOp !== undefined) {
    throw new Error(`${label}: compactJournal inherited an ancestor lastOp into a root without lastOp`)
  }
  return { liveKeys, tombstones }
}

// Every correctness invariant runs once before timed benches; failures abort
// the benchmark instead of producing misleading numbers.
for (const nominal of [8, 16, 20] as const) {
  const snapshot = chainSnapshots.get(nominal)!
  const { liveKeys, tombstones } = assertCompactConsistent(snapshot.journal, `real-${nominal}`)
  if (nominal >= 16 && tombstones === 0) {
    throw new Error(`real-${nominal} chain expected at least one effective tombstone, got 0`)
  }
  if (liveKeys === 0) throw new Error(`real-${nominal} chain has no live keys`)
}

function nestedRim(depth: number): Role {
  let role: Role = namedRole('edge')
  for (let i = 0; i < depth; i++) {
    role = filletRimRole({ kind: 'edge', origin: 'var:pad', role }, 'rim')
  }
  return role
}

function roleDepth(role: Role): number {
  let depth = 0
  let current: Role = role
  while (current.type === 'fillet-rim') {
    depth++
    const parentRole = current.parent.role
    current = parentRole
  }
  return depth
}

const rimRoles = new Map<number, Role>()
for (let depth = 1; depth <= 20; depth++) rimRoles.set(depth, nestedRim(depth))
const rimLengths = [...rimRoles.entries()].map(([depth, role]) => [depth, encodeRole(role).length] as const)
const rimLengthMap = new Map(rimLengths)
const rimStepDeltas: number[] = []
for (let depth = 2; depth <= 20; depth++) {
  rimStepDeltas.push((rimLengthMap.get(depth) ?? 0) - (rimLengthMap.get(depth - 1) ?? 0))
}
if (new Set(rimStepDeltas).size !== 1) {
  throw new Error(`encodeRole nested fillet-rim growth is not linear: deltas=${rimStepDeltas.join(',')}`)
}
const deep20 = rimRoles.get(20)!
const encoded20 = encodeRole(deep20)
const decoded20 = decodeRole(encoded20)
if (encoded20.includes('%25')) throw new Error('encodeRole must not percent-escape nested JSON')
if (JSON.stringify(decoded20) !== JSON.stringify(deep20)) {
  throw new Error('decodeRole(encodeRole(deep20)) did not round-trip structurally')
}
if (roleDepth(decoded20) !== 20) throw new Error(`decoded nested fillet-rim depth is ${roleDepth(decoded20)}, expected 20`)
if (encoded20.length < 200 || encoded20.length > 4096) {
  throw new Error(`encoded depth-20 fillet-rim length ${encoded20.length} outside expected hundreds..thousands range`)
}

async function verifyHandleLiveness(): Promise<void> {
  const counter = createHandleCounter()
  const ports: HostPorts = { events: { emit: () => undefined }, handleCounter: counter.port }
  const runtime = createRuntime(ports, undefined, { nativeLifetime: 'gc' })
  try {
    let first = await runtime.execute('let a = cad.box(30, 20, 10)')
    if (first.failedAt !== undefined) throw new Error(`handle-liveness box failed: ${first.failedAt.message}`)
    const cache = (runtime as unknown as { brepChain: { solidCache: Map<string, number> } }).brepChain.solidCache
    const oldHandle = cache.get('a')
    if (typeof oldHandle !== 'number') throw new Error('handle-liveness: first box handle not found')
    const ctx = (runtime as unknown as { directExecutor: { getCtxVar(key: string): unknown } }).directExecutor
    let oldShape = ctx.getCtxVar('a') as object | undefined
    const oldJournal = oldShape ? journalOfShape(oldShape) : undefined
    if (!oldJournal) throw new Error('handle-liveness: first box journal missing')
    oldShape = undefined
    first = null as never

    let second = await runtime.append('a = cad.translate(a, [5, 0, 0])')
    if (second.failedAt !== undefined) throw new Error(`handle-liveness overwrite failed: ${second.failedAt.message}`)
    second = null as never

    const released = await untilAfterGc(() => !counter.live.has(oldHandle), 60_000)
    if (!released) {
      throw new Error(`old BREP handle ${oldHandle} was retained after old Shape became unreachable`)
    }
    if (!counter.releaseEvents.some((event) => event.handle === oldHandle && event.reason === 'collected')) {
      throw new Error(`old BREP handle ${oldHandle} was not released by the GC finalizer`)
    }
    if (listLiveEntries(oldJournal, 'face').length === 0) {
      throw new Error('old box journal lost its live faces while still strongly held')
    }
    const journalKeys = Object.keys(oldJournal)
    for (const forbidden of ['handle', 'brepHandle', 'solid', 'shape']) {
      if (journalKeys.includes(forbidden)) throw new Error(`journal exposes forbidden handle field ${forbidden}`)
    }
    for (const kind of KINDS) {
      for (const { entity } of listLiveEntries(oldJournal, kind)) {
        if (!entity.ordinals.every((ordinal) => Number.isInteger(ordinal) && ordinal >= 0)) {
          throw new Error('journal entity stores non-ordinal value')
        }
      }
    }
  } finally {
    runtime.dispose()
  }
}

await verifyHandleLiveness()

describe('topology journal role encoding (pure Role tree)', () => {
  bench('normalizeRole nested fillet-rim depth 20', () => {
    normalizeRole(deep20)
  }, { iterations: 50, warmupIterations: 2 })
  bench('encodeRole nested fillet-rim depth 20', () => {
    encodeRole(deep20)
  }, { iterations: 50, warmupIterations: 2 })
  bench('decodeRole(encodeRole) nested fillet-rim depth 20', () => {
    decodeRole(encodeRole(deep20))
  }, { iterations: 50, warmupIterations: 2 })
})

describe('topology journal real OCCT dressup chain: update + queries', () => {
  for (const nominal of NOMINAL_LAYERS) {
    const snapshot = chainSnapshots.get(nominal)!
    const picked = pickLiveFace(snapshot)
    const api = createApiNamespace() as unknown as TopoCapableApi
    const kernel = topologyKernel
    const iterations = nominal >= 16 ? 5 : 10
    bench(`journal update: propagateJournal nominal-${nominal} (depth=${snapshot.depth})`, () => {
      propagateJournal({
        inputs: [snapshot.journal],
        output: { counts: snapshot.counts },
        identityByOrdinal: true,
      })
    }, { iterations, warmupIterations: 1 })
    bench(`query cad.topo nominal-${nominal} (depth=${snapshot.depth})`, () => {
      api.topo('face', snapshot.shape, picked.role)
    }, { iterations: 20, warmupIterations: 2 })
    bench(`query lookupJournal nominal-${nominal} (depth=${snapshot.depth})`, () => {
      lookupJournal(snapshot.journal, 'face', picked.origin, picked.role)
    }, { iterations: 20, warmupIterations: 2 })
    bench(`query resolveTopoKey nominal-${nominal} (depth=${snapshot.depth})`, () => {
      resolveTopoKey(picked.key, { shape: snapshot.shape, journal: snapshot.journal, kernel })
    }, { iterations: 10, warmupIterations: 2 })
  }
})

describe('topology journal compaction on real OCCT dressup chain', () => {
  for (const nominal of [16, 20] as const) {
    const snapshot = chainSnapshots.get(nominal)!
    bench(`compactJournal nominal-${nominal} (actual depth=${snapshot.depth})`, () => {
      compactJournal(snapshot.journal)
    }, { iterations: 5, warmupIterations: 1 })
    bench(`compact consistency nominal-${nominal}: live+tombstone+lastOp`, () => {
      assertCompactConsistent(snapshot.journal, `bench-real-${nominal}`)
    }, { iterations: 1, warmupIterations: 0 })
  }
})

describe('topology journal handle liveness invariant', () => {
  bench('old Shape handle GC-released while journal retained', () => {
    // verifyHandleLiveness already ran at module load; keep an explicit
    // benchmark entry so a run report shows this invariant was exercised.
    if (!encoded20.includes('fillet-rim')) throw new Error('role encoding sanity failed')
  }, { iterations: 1, warmupIterations: 0 })
})