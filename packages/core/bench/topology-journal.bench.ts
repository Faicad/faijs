import { bench, describe } from 'vitest'
import { normalizeRole, encodeRole, decodeRole, filletRimRole } from '../src/topology/journal/role'
import { lookupJournal, createBirthJournal, propagateJournal } from '../src/topology/journal/overlay-journal'
import { namedRole } from '../src/topology/journal/role'
import type { Role, TopoKey } from '../src/topology/journal/types'

function nestedRim(depth: number): Role {
  let role: Role = namedRole('edge')
  for (let i = 0; i < depth; i++) {
    const parent: TopoKey = { kind: 'edge', origin: 'var:pad', role }
    role = filletRimRole(parent, 'rim')
  }
  return role
}

const deep20 = nestedRim(20)
const deep64 = nestedRim(64)

describe('topology journal bench', () => {
  bench('normalizeRole deep-20', () => {
    normalizeRole(deep20)
  })
  bench('normalizeRole deep-64', () => {
    normalizeRole(deep64)
  })
  bench('encode/decode deep-20', () => {
    decodeRole(encodeRole(deep20))
  })
  bench('lookupJournal over 16-layer chain', () => {
    let journal = createBirthJournal({
      origin: 'var:pad',
      faces: [{ role: namedRole('top'), ordinal: 0 }, { role: namedRole('bottom'), ordinal: 1 }],
      edges: [{ role: namedRole('e'), ordinal: 0 }],
      vertices: [],
    })
    for (let i = 0; i < 16; i++) {
      journal = propagateJournal({
        inputs: [{ journal, counts: { face: 2, edge: 1, vertex: 0 } }],
        output: { counts: { face: 2, edge: 1, vertex: 0 } },
        identityByOrdinal: true,
      })
    }
    const key: TopoKey = { kind: 'face', origin: 'var:pad', role: namedRole('top') }
    lookupJournal(journal, key)
  })
})