/**
 * R2.2 — binding-site origin claims and runtime derivation guard.
 */
import { describe, expect, it } from 'vitest'
import { clearOriginClaims } from '../../src/topology/journal/origin'
import {
  pushRootBindingSite,
  popRootBindingSite,
  resetRootOriginBindings,
} from '../../src/topology/journal/origin-context'
import { createBirthJournal, propagateJournal } from '../../src/topology/journal/overlay-journal'
import { isDerivedJournal, assertSameNameRebindIsDerived } from '../../src/topology/journal/origin-guard'
import { namedRole } from '../../src/topology/journal/role'

function codeOf(fn: () => unknown): string | undefined {
  try { fn(); return undefined } catch (e) {
    if (e && typeof e === 'object' && 'code' in e) return String((e as { code: unknown }).code)
    throw e
  }
}

describe('R2.2 origin binding-site claims', () => {
  it('same var: origin at different AST binding sites is issued twice; repeat at one site is noTracking', () => {
    clearOriginClaims()
    resetRootOriginBindings()
    const face = [{ role: namedRole('top'), ordinal: 0 }]
    try {
      pushRootBindingSite({ scriptSourceId: 'src:main', bindingSiteId: 'site:fnA' })
      const first = createBirthJournal({ origin: 'var:b', faces: face, opKind: 'box' })
      const firstRepeat = createBirthJournal({ origin: 'var:b', faces: face, opKind: 'box' })
      popRootBindingSite()

      pushRootBindingSite({ scriptSourceId: 'src:main', bindingSiteId: 'site:fnB' })
      const second = createBirthJournal({ origin: 'var:b', faces: face, opKind: 'box' })
      popRootBindingSite()

      expect(first.noTracking).toBeUndefined()
      expect(firstRepeat.noTracking).toBe(true)
      expect(second.noTracking).toBeUndefined()
    } finally {
      resetRootOriginBindings()
      clearOriginClaims()
    }
  })
})

describe('R2.2 origin-guard derivation', () => {
  it('recognises derived journals and rejects unrelated same-name rebinding', () => {
    clearOriginClaims()
    const a = createBirthJournal({ origin: 'var:a', faces: [{ role: namedRole('top'), ordinal: 0 }], opKind: 'box' })
    const derived = propagateJournal({
      inputs: [a],
      output: { counts: { face: 1 }, hashes: { face: [42] } },
      identityByOrdinal: true,
      hashMatching: false,
      opKind: 'translate',
    })
    // Independent birth with the same origin (different lineage) requires a
    // fresh claim table, as happens across independently claimed namespaces.
    clearOriginClaims()
    const unrelated = createBirthJournal({ origin: 'var:a', faces: [{ role: namedRole('top'), ordinal: 0 }], opKind: 'box' })
    expect(isDerivedJournal(a, derived)).toBe(true)
    expect(isDerivedJournal(a, unrelated)).toBe(false)
    expect(codeOf(() => assertSameNameRebindIsDerived('a', a, derived))).toBeUndefined()
    expect(codeOf(() => assertSameNameRebindIsDerived('a', a, unrelated))).toBe('E_TOPO_ORIGIN_REBIND')
    clearOriginClaims()
  })
})
