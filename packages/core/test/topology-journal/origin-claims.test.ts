import { describe, expect, it } from 'vitest'
import {
  claimOriginKey,
  claimVariableBindingOrigin,
  clearOriginClaims,
} from '../../src/topology/journal/origin'
import { createBirthJournal, propagateJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) return String((err as { code: unknown }).code)
    throw err
  }
}

describe('origin claims (Wave 4)', () => {
  it('first var: binding claim wins at the same binding site; distinct sites do not collide', () => {
    clearOriginClaims()
    const site = { scriptSourceId: 'src:main', bindingSiteId: 'site:1', origin: 'var:box' as const }
    expect(claimVariableBindingOrigin(site)).toBe(true)
    expect(claimVariableBindingOrigin(site)).toBe(false)
    // Different functions' same-named local `b` use distinct bindingSiteIds.
    expect(claimVariableBindingOrigin({ ...site, bindingSiteId: 'site:2' })).toBe(true)
    clearOriginClaims()
    expect(claimVariableBindingOrigin(site)).toBe(true)
  })

  it('claimOriginKey allows same lineage and descendants, rejects unrelated lineage with E_TOPO_ORIGIN_REBIND', () => {
    clearOriginClaims()
    claimOriginKey('ns:origin-claim-a', 'birth-1', new Set(['anc-0']))
    // Same birth id and descendants of the same lineage are allowed.
    expect(codeOf(() => claimOriginKey('ns:origin-claim-a', 'birth-1', new Set()))).toBeUndefined()
    expect(codeOf(() => claimOriginKey('ns:origin-claim-a', 'birth-2', new Set(['birth-1'])))).toBeUndefined()
    // Unrelated lineage is rejected.
    expect(codeOf(() => claimOriginKey('ns:origin-claim-a', 'birth-x', new Set(['other-anc'])))).toBe(
      'E_TOPO_ORIGIN_REBIND',
    )
    clearOriginClaims()
  })

  it('propagateJournal rejects unrelated inputs carrying the same origin with E_TOPO_ORIGIN_REBIND', () => {
    clearOriginClaims()
    const origin = 'ns:origin-rebind-inputs'
    const a = createBirthJournal({ origin, faces: [{ role: namedRole('top'), ordinal: 0 }] })
    // A second, unrelated lineage sharing the same origin: reset the claim
    // registry between births so both journals carry the same origin with
    // different birth ids.
    clearOriginClaims()
    const b = createBirthJournal({ origin, faces: [{ role: namedRole('top'), ordinal: 0 }] })
    expect(a.noTracking).not.toBe(true)
    expect(b.noTracking).not.toBe(true)
    expect(codeOf(() => propagateJournal({
      inputs: [a, b],
      output: { counts: { face: 1, edge: 0, vertex: 0 }, hashes: { face: [1], edge: [], vertex: [] } },
      origin: 'ns:origin-rebind-out',
    }))).toBe('E_TOPO_ORIGIN_REBIND')
    clearOriginClaims()
  })
})