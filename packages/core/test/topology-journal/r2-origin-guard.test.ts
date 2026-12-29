/**
 * Runtime origin guard: derivation check and same-name non-derived rebind rejection.
 */
import { describe, expect, it } from 'vitest'
import {
  pushRootBindingSite,
  popRootBindingSite,
  resetRootOriginBindings,
} from '../../src/topology/journal/origin-context'
import { createBirthJournal, propagateJournal } from '../../src/topology/journal/overlay-journal'
import { isDerivedJournal, assertSameNameRebindIsDerived } from '../../src/topology/journal/origin-guard'
import { namedRole } from '../../src/topology/journal/role'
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
  })
})
