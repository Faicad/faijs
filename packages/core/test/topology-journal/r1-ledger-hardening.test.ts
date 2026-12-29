/**
 * R1.3 ledger hardening: fixed propagation priority, explicit noTracking
 * poisoning, one flat parent for multi-input merge, Shape-keyed ledger integrity,
 * and authoritative-hash-engine gating.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createBirthJournal,
  createNoTrackingJournal,
  journalRemovedKey,
  listLiveEntries,
  lookupJournal,
  propagateJournal,
  resetJournalBirthCounter,
} from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
import type { JournalLookupResult } from '../../src/topology/journal/types'
import { isAuthoritativeHashEngine } from '../../src/brep/engine/native-history'
import { configureBackends, CONTRACT_VERSION, getBackends, type Backends } from '../../src/runtime-state'
import { journalOfShape, setUntrackedJournal } from '../../src/topology/journal/shape-journal'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { fakeOriginShape } from './_support/shape-origin'

function expectTopoError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (err) {
    expect((err as { code?: string }).code).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

function found(res: JournalLookupResult): { ordinals: readonly number[]; state: string } {
  if (!('entity' in res)) throw new Error(`expected found, got ${res.status}`)
  return res.entity
}

let fullBackends: Backends | undefined

function setEngine(engineId: string | null): void {
  let current: Backends | undefined
  try {
    current = getBackends()
  } catch {
    current = undefined
  }
  if (current?.kernel !== undefined) fullBackends = current
  const base = fullBackends ?? ({ contractVersion: CONTRACT_VERSION } as unknown as Backends)
  configureBackends({
    ...base,
    config: { ...base.config, brepEngineId: engineId },
  } as Backends)
}

const TOP = namedRole('top')
const BOTTOM = namedRole('bottom')

describe('R1.3 birth ledger integrity', () => {
  beforeEach(() => {
    resetJournalBirthCounter()
    setEngine('occt')
  })

  it('rejects invalid runtime origins instead of silently creating noTracking', () => {
    expectTopoError(() => createBirthJournal({ origin: 's3' as never, faces: [{ role: TOP, ordinal: 0 }] }), 'E_TOPO_ORIGIN_LEGACY')
    for (const bad of ['stmt:7', 'no-colon', 'var:a', 'fcstd:Pad001', { type: 'variable', name: 'a' }, null]) {
      expectTopoError(() => createBirthJournal({ origin: bad as never, faces: [{ role: TOP, ordinal: 0 }] }), 'E_TOPO_ORIGIN_INVALID')
    }
  })

  it('empty birth entries return explicit noTracking without writing a bucket', () => {
    const shape = fakeOriginShape()
    const failed = createBirthJournal({ origin: shape, faces: [] })
    expect(failed.noTracking).toBe(true)
    expect(failed.faceDeltas.size).toBe(0)
    const ok = createBirthJournal({ origin: shape, faces: [{ role: TOP, ordinal: 0 }] })
    expect(ok.noTracking).toBeUndefined()
    expect(found(lookupJournal(ok, 'face', shape, TOP)).ordinals).toEqual([0])
  })

  it('setUntrackedJournal writes the canonical no-lastOp empty journal', () => {
    const shape = {} as object
    setUntrackedJournal(shape)
    const j = journalOfShape(shape)
    expect(j).toEqual(createNoTrackingJournal())
    expect(j?.noTracking).toBe(true)
    expect(j?.lastOp).toBeUndefined()
  })
})

describe('R1.3 propagateJournal fixed priority and poisoning', () => {
  beforeEach(() => {
    resetJournalBirthCounter()
    setEngine('occt')
  })

  it('applies deleted > modified > unchanged-hash priority per (inputIndex, inOrdinal0)', () => {
    const a = fakeOriginShape('top')
    const birth = createBirthJournal({
      origin: a,
      faces: [{ role: TOP, ordinal: 0 }, { role: BOTTOM, ordinal: 1 }],
    })
    const j = propagateJournal({
      inputs: [{ journal: birth, counts: { face: 2 }, hashes: { face: [101, 102] } }],
      output: { counts: { face: 2 }, hashes: { face: [201, 202] } },
      history: {
        deleted: [{ kind: 'face', inputIndex: 0, inputOrdinal: 0, outputs: [] }],
        modified: [{ kind: 'face', inputIndex: 0, inputOrdinal: 1, outputs: [1] }],
      },
      lastOp: { op: 'subtract' },
    })
    expect(j.noTracking).toBeUndefined()
    expect(lookupJournal(j, 'face', a, TOP).status).toBe('deleted')
    expect(j.removed.get(a)?.has(journalRemovedKey('face', a, TOP))).toBe(true)
    expect(found(lookupJournal(j, 'face', a, BOTTOM)).ordinals).toEqual([1])
  })

  it('does not cross inputIndex buckets for equal ordinals', () => {
    const a = fakeOriginShape('top')
    const b = fakeOriginShape('top')
    const ja = createBirthJournal({ origin: a, faces: [{ role: TOP, ordinal: 0 }] })
    const jb = createBirthJournal({ origin: b, faces: [{ role: TOP, ordinal: 0 }] })
    const j = propagateJournal({
      inputs: [
        { journal: ja, counts: { face: 1 }, hashes: { face: [101] } },
        { journal: jb, counts: { face: 1 }, hashes: { face: [102] } },
      ],
      output: { counts: { face: 2 }, hashes: { face: [101, 202] } },
      history: {
        modified: [{ kind: 'face', inputIndex: 1, inputOrdinal: 0, outputs: [1] }],
      },
      lastOp: { op: 'fuse' },
    })
    expect(j.noTracking).toBeUndefined()
    expect(found(lookupJournal(j, 'face', a, TOP)).ordinals).toEqual([0])
    expect(found(lookupJournal(j, 'face', b, TOP)).ordinals).toEqual([1])
  })

  it('marks 0 hash hits as tombstone and >=2 hits as split (never passthrough)', () => {
    const a = fakeOriginShape('top')
    const birth = createBirthJournal({
      origin: a,
      faces: [{ role: TOP, ordinal: 0 }, { role: BOTTOM, ordinal: 1 }],
    })
    const j = propagateJournal({
      inputs: [{ journal: birth, counts: { face: 2 }, hashes: { face: [101, 102] } }],
      output: { counts: { face: 3 }, hashes: { face: [102, 102, 301] } },
      lastOp: { op: 'imprint' },
    })
    expect(j.noTracking).toBeUndefined()
    expect(lookupJournal(j, 'face', a, TOP).status).toBe('deleted')
    expect(found(lookupJournal(j, 'face', a, BOTTOM)).ordinals).toEqual([0, 1])
    expect(found(lookupJournal(j, 'face', a, BOTTOM)).state).toBe('split')
  })

  it('poisons the entire propagation into explicit noTracking when a kernel kind is unavailable', () => {
    const a = fakeOriginShape('top')
    const birth = createBirthJournal({ origin: a, faces: [{ role: TOP, ordinal: 0 }] })
    const j = propagateJournal({
      inputs: [{ journal: birth, counts: { face: 1 }, hashes: { face: [101] } }],
      output: { counts: { face: 1 }, hashes: { face: [101] } },
      history: { unavailableKinds: ['face'] },
      lastOp: { op: 'fillet' },
    })
    expect(j.noTracking).toBe(true)
    expect(j.lastOp).toBeUndefined()
    expect(j.parent).toBeUndefined()
    expect(j.removed.size).toBe(0)
  })

  it('poisons propagation when hash array length disagrees with explicit counts', () => {
    const a = fakeOriginShape('top')
    const birth = createBirthJournal({ origin: a, faces: [{ role: TOP, ordinal: 0 }] })
    const j = propagateJournal({
      inputs: [{ journal: birth, counts: { face: 1 }, hashes: { face: [101] } }],
      output: { counts: { face: 3 }, hashes: { face: [101] } },
      lastOp: { op: 'cut' },
    })
    expect(j.noTracking).toBe(true)
    expect(j.lastOp).toBeUndefined()
  })

  it('merges same-lineage sibling ordinals into one flat parent', () => {
    const shared = fakeOriginShape('top')
    const root = createBirthJournal({
      origin: shared,
      faces: [{ role: TOP, ordinal: 0 }],
    })
    const rootInput = { journal: root, counts: { face: 1 }, hashes: { face: [101] } }
    const left = propagateJournal({
      inputs: [rootInput],
      output: { counts: { face: 2 }, hashes: { face: [101, 201] } },
      origin: shared,
      history: { modified: [{ kind: 'face', inputIndex: 0, inputOrdinal: 0, outputs: [0] }] },
      lastOp: { op: 'splitLeft' },
    })
    const right = propagateJournal({
      inputs: [rootInput],
      output: { counts: { face: 2 }, hashes: { face: [101, 301] } },
      origin: shared,
      history: { modified: [{ kind: 'face', inputIndex: 0, inputOrdinal: 0, outputs: [1] }] },
      lastOp: { op: 'splitRight' },
    })
    const merged = propagateJournal({
      inputs: [
        { journal: left, counts: { face: 2 }, hashes: { face: [101, 201] } },
        { journal: right, counts: { face: 2 }, hashes: { face: [101, 301] } },
      ],
      output: { counts: { face: 2 }, hashes: { face: [101, 301] } },
      identityByOrdinal: true,
      lastOp: { op: 'fuse' },
    })
    expect(merged.noTracking).toBeUndefined()
    expect(merged.parent?.parent).toBeUndefined()
    expect(found(lookupJournal(merged.parent, 'face', shared, TOP)).ordinals).toEqual([0, 1])
    expect(found(lookupJournal(merged.parent, 'face', shared, TOP)).state).toBe('split')
    expect(found(lookupJournal(merged, 'face', shared, TOP)).ordinals).toEqual([0, 1])
    expect(found(lookupJournal(merged, 'face', shared, TOP)).state).toBe('split')
  })

  it('keeps distinct Shape objects with identical roles isolated in one multi-input op', () => {
    const a = fakeOriginShape('top')
    const b = fakeOriginShape('top')
    const ja = createBirthJournal({ origin: a, faces: [{ role: TOP, ordinal: 0 }] })
    const jb = createBirthJournal({ origin: b, faces: [{ role: TOP, ordinal: 0 }] })
    const j = propagateJournal({
      inputs: [
        { journal: ja, counts: { face: 1 }, hashes: { face: [101] } },
        { journal: jb, counts: { face: 1 }, hashes: { face: [202] } },
      ],
      output: { counts: { face: 2 }, hashes: { face: [101, 202] } },
      lastOp: { op: 'fuse' },
    })
    expect(j.noTracking).toBeUndefined()
    const origins = listLiveEntries(j, 'face').map((e) => e.origin)
    expect(origins).toHaveLength(2)
    expect(origins).toContain(a)
    expect(origins).toContain(b)
  })
})

describe('R1.3 real op outputs attach explicit noTracking', () => {
  it('unify:true carries canonical noTracking and rejects faceRef', async () => {
    const r = await executeScript(`
const a = cad.box(10, 10, 10)
const b = cad.box(10, 10, 10, { pnt: [4, 0, 0] })
const u = cad.union(a, b, { unify: true })
const p = cad.linearPattern(a, [20, 0, 0], 2, 30)
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const u = r.outputs!.get('u') as Shape
    const ju = journalOfShape(u)
    expect(ju?.noTracking).toBe(true)
    expect(ju?.lastOp).toBeUndefined()
    const p = r.outputs!.get('p') as Shape
    const jp = journalOfShape(p)!
    expect(jp.noTracking).toBeUndefined()
    expect(jp.lastOp?.op).toBe('linearPattern')
    expect(listLiveEntries(jp, 'face').length).toBeGreaterThan(0)
    const bad = await executeScript(`
const a = cad.box(10, 10, 10)
const u = cad.union(a, cad.box(10, 10, 10, { pnt: [4, 0, 0] }), { unify: true })
const k = cad.faceRef(u, 1)
`)
    expect(bad.failedAt?.message).toMatch(/no-tracking/)
  }, 120_000)
})

describe('R1.3 authoritative hash engine gate', () => {
  beforeEach(() => {
    resetJournalBirthCounter()
    setEngine('occt')
  })

  it('only trusts content hashes of known authoritative engines', () => {
    setEngine('occt')
    expect(isAuthoritativeHashEngine()).toBe(true)
    setEngine('brepkit')
    expect(isAuthoritativeHashEngine()).toBe(true)
    setEngine('smlib')
    expect(isAuthoritativeHashEngine()).toBe(false)
    setEngine('brep_mock')
    expect(isAuthoritativeHashEngine()).toBe(false)
    setEngine(null)
    expect(isAuthoritativeHashEngine()).toBe(false)
  })

  it('never propagates by hash equality on a non-authoritative engine', () => {
    setEngine('smlib')
    const a = fakeOriginShape('top')
    const birth = createBirthJournal({ origin: a, faces: [{ role: TOP, ordinal: 0 }] })
    const j = propagateJournal({
      inputs: [{ journal: birth, counts: { face: 1 }, hashes: { face: [101] } }],
      output: { counts: { face: 1 }, hashes: { face: [101] } },
      lastOp: { op: 'cut' },
    })
    expect(j.noTracking).toBe(true)
    expect(j.lastOp).toBeUndefined()
  })
})
