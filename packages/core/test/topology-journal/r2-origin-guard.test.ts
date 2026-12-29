/**
 * Runtime origin guard: derivation check and same-name non-derived rebind rejection.
 */
import { describe, expect, it } from 'vitest'
import {
  pushRootBindingSite,
  popRootBindingSite,
  pushRootOriginBindings,
  popRootOriginBindings,
  resetRootOriginBindings,
  commitOpExportBinding,
} from '../../src/topology/journal/origin-context'
import { createBirthJournal, propagateJournal, createNoTrackingJournal, inheritJournalAncestry, listLiveEntries } from '../../src/topology/journal/overlay-journal'
import { isDerivedJournal, assertSameNameRebindIsDerived } from '../../src/topology/journal/origin-guard'
import { journalOfShape, setJournalOfShape, setUntrackedJournal } from '../../src/topology/journal/shape-journal'
import { shapeByExportName, shapeVariableNameOf, clearShapeExportNames } from '../../src/topology/journal/origin'
import { namedRole } from '../../src/topology/journal/role'
import { solid } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { fakeOriginShape } from './_support/shape-origin'

function codeOf(fn: () => unknown): string | undefined {
  try { fn(); return undefined } catch (e) {
    if (e && typeof e === 'object' && 'code' in e) return String((e as { code: unknown }).code)
    throw e
  }
}

describe('birth journal Shape identity', () => {
  it('births at distinct AST binding sites produce distinct Shape-keyed journals without claims', () => {
    resetRootOriginBindings()
    const face = [{ role: namedRole('top'), ordinal: 0 }]
    try {
      pushRootBindingSite({ scriptSourceId: 'src:main', bindingSiteId: 'site:fnA' })
      const firstShape = fakeOriginShape('top')
      const first = createBirthJournal({ origin: firstShape, faces: face, opKind: 'box' })
      popRootBindingSite()

      pushRootBindingSite({ scriptSourceId: 'src:main', bindingSiteId: 'site:fnB' })
      const secondShape = fakeOriginShape('top')
      const second = createBirthJournal({ origin: secondShape, faces: face, opKind: 'box' })
      popRootBindingSite()

      expect(first.noTracking).toBeUndefined()
      expect(second.noTracking).toBeUndefined()
      expect([...first.faceDeltas.keys()]).toEqual([firstShape])
      expect([...second.faceDeltas.keys()]).toEqual([secondShape])
    } finally {
      resetRootOriginBindings()
    }
  })
})

describe('origin-guard derivation', () => {
  it('recognises derived journals and rejects unrelated same-name rebinding', () => {
    const a = fakeOriginShape('top')
    const aJournal = createBirthJournal({ origin: a, faces: [{ role: namedRole('top'), ordinal: 0 }], opKind: 'box' })
    const derived = propagateJournal({
      inputs: [aJournal],
      output: { counts: { face: 1 }, hashes: { face: [42] } },
      identityByOrdinal: true,
      hashMatching: false,
      opKind: 'translate',
    })
    const unrelatedShape = fakeOriginShape('top')
    const unrelated = createBirthJournal({ origin: unrelatedShape, faces: [{ role: namedRole('top'), ordinal: 0 }], opKind: 'box' })
    expect(isDerivedJournal(aJournal, derived)).toBe(true)
    expect(isDerivedJournal(aJournal, unrelated)).toBe(false)
    expect(codeOf(() => assertSameNameRebindIsDerived('a', aJournal, derived))).toBeUndefined()
    expect(codeOf(() => assertSameNameRebindIsDerived('a', aJournal, unrelated))).toBe('E_TOPO_ORIGIN_REBIND')
    expect(codeOf(() => assertSameNameRebindIsDerived('a', aJournal, undefined))).toBe('E_TOPO_ORIGIN_REBIND')
    expect(codeOf(() => assertSameNameRebindIsDerived('a', aJournal, createNoTrackingJournal()))).toBe('E_TOPO_ORIGIN_REBIND')
    expect(codeOf(() => assertSameNameRebindIsDerived('a', createNoTrackingJournal(), derived))).toBe('E_TOPO_ORIGIN_REBIND')
  })
})

function emptySolid(): Shape {
  return solid({ positions: new Float32Array(), indices: new Uint32Array() } as unknown as Shape)
}

describe('commitOpExportBinding atomicity and re-anchor', () => {
  it('keeps the old export name when the new journal is unrelated / noTracking / untracked', () => {
    clearShapeExportNames()
    resetRootOriginBindings()
    const prev = fakeOriginShape('top', 'guard_keep')
    const unrelated = fakeOriginShape('top')
    pushRootOriginBindings('guard_keep')
    try {
      expect(codeOf(() => commitOpExportBinding(unrelated))).toBe('E_TOPO_ORIGIN_REBIND')
      expect(shapeVariableNameOf(prev)).toBe('guard_keep')
      expect(shapeByExportName('guard_keep')).toBe(prev)
      expect(shapeVariableNameOf(unrelated)).toBeUndefined()

      const noTracking = emptySolid()
      setJournalOfShape(noTracking, createNoTrackingJournal())
      expect(codeOf(() => commitOpExportBinding(noTracking))).toBe('E_TOPO_ORIGIN_REBIND')
      expect(shapeVariableNameOf(prev)).toBe('guard_keep')

      const untracked = emptySolid()
      setUntrackedJournal(untracked)
      expect(codeOf(() => commitOpExportBinding(untracked))).toBe('E_TOPO_ORIGIN_REBIND')
      expect(shapeVariableNameOf(prev)).toBe('guard_keep')
      expect(shapeByExportName('guard_keep')).toBe(prev)
    } finally {
      popRootOriginBindings()
    }
  })

  it('rejects overwriting an untracked previous binding', () => {
    clearShapeExportNames()
    resetRootOriginBindings()
    const prev = fakeOriginShape('top', 'guard_prev_nt')
    setUntrackedJournal(prev)
    const next = fakeOriginShape('top')
    pushRootOriginBindings('guard_prev_nt')
    try {
      expect(codeOf(() => commitOpExportBinding(next))).toBe('E_TOPO_ORIGIN_REBIND')
    } finally {
      popRootOriginBindings()
    }
    expect(shapeVariableNameOf(prev)).toBe('guard_prev_nt')
    expect(shapeVariableNameOf(next)).toBeUndefined()
  })

  it('re-anchors a derived journal and moves the export name to the new Shape', () => {
    clearShapeExportNames()
    resetRootOriginBindings()
    const prev = fakeOriginShape('top', 'guard_move')
    const prevJournal = journalOfShape(prev)!
    const next = emptySolid()
    const derived = propagateJournal({
      inputs: [prevJournal],
      output: { counts: { face: 1 }, hashes: { face: [7] } },
      identityByOrdinal: true,
      hashMatching: false,
      origin: next,
    })
    setJournalOfShape(next, derived)
    pushRootOriginBindings('guard_move')
    try {
      commitOpExportBinding(next)
    } finally {
      popRootOriginBindings()
    }
    expect(shapeVariableNameOf(prev)).toBeUndefined()
    expect(shapeVariableNameOf(next)).toBe('guard_move')
    expect(shapeByExportName('guard_move')).toBe(next)
    const journal = journalOfShape(next)!
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const entry of listLiveEntries(journal, kind)) expect(entry.origin).toBe(next)
    }
  })
})

describe('noTracking lineage same-name rebinding', () => {
  it('allows derived noTracking chains but still rejects unrelated and tracked-to-untracked rebinds', () => {
    const prev = createNoTrackingJournal()
    const derived = propagateJournal({
      inputs: [prev],
      output: { counts: { face: 1 }, hashes: { face: [42] } },
      identityByOrdinal: true,
      hashMatching: false,
      opKind: 'rotate',
    })
    expect(derived.noTracking).toBe(true)
    expect(isDerivedJournal(prev, derived)).toBe(true)
    expect(codeOf(() => assertSameNameRebindIsDerived('a', prev, derived))).toBeUndefined()

    const inherited = createNoTrackingJournal()
    inheritJournalAncestry(inherited, [prev])
    expect(isDerivedJournal(prev, inherited)).toBe(true)
    expect(codeOf(() => assertSameNameRebindIsDerived('a', prev, inherited))).toBeUndefined()

    const unrelated = createNoTrackingJournal()
    expect(isDerivedJournal(prev, unrelated)).toBe(false)
    expect(codeOf(() => assertSameNameRebindIsDerived('a', prev, unrelated))).toBe('E_TOPO_ORIGIN_REBIND')

    const tracked = createBirthJournal({
      origin: fakeOriginShape('top'),
      faces: [{ role: namedRole('top'), ordinal: 0 }],
      opKind: 'box',
    })
    expect(codeOf(() => assertSameNameRebindIsDerived('a', tracked, createNoTrackingJournal()))).toBe('E_TOPO_ORIGIN_REBIND')
    const trackedDerivedNoTracking = createNoTrackingJournal()
    inheritJournalAncestry(trackedDerivedNoTracking, [tracked])
    expect(codeOf(() => assertSameNameRebindIsDerived('a', tracked, trackedDerivedNoTracking))).toBeUndefined()
  })

  it('moves the export name atomically along a derived noTracking chain', () => {
    clearShapeExportNames()
    resetRootOriginBindings()
    const prev = emptySolid()
    setUntrackedJournal(prev)
    const next = emptySolid()
    setJournalOfShape(next, propagateJournal({
      inputs: [journalOfShape(prev)!],
      output: { counts: { face: 1 }, hashes: { face: [9] } },
      identityByOrdinal: true,
      hashMatching: false,
      opKind: 'translate',
      origin: next,
    }))
    pushRootOriginBindings('guard_nt_chain')
    try {
      commitOpExportBinding(next)
    } finally {
      popRootOriginBindings()
    }
    expect(shapeVariableNameOf(prev)).toBeUndefined()
    expect(shapeVariableNameOf(next)).toBe('guard_nt_chain')
    expect(shapeByExportName('guard_nt_chain')).toBe(next)
  })
})
