import { bench, describe } from 'vitest'
import {
  normalizeRole,
  encodeRole,
  decodeRole,
  filletRimRole,
  namedRole,
} from '../src/topology/journal/role'
import {
  createBirthJournal,
  lookupJournal,
  propagateJournal,
  compactJournal,
} from '../src/topology/journal/overlay-journal'
import type { Role, TopoJournal, TopoKey } from '../src/topology/journal/types'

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

const COUNTS = { face: 2, edge: 1, vertex: 0 } as const
const TOP_ROLE = namedRole('top')
const TOP_KEY: TopoKey = { kind: 'face', origin: 'var:pad', role: TOP_ROLE }

function identityChain(depth: number): TopoJournal {
  let journal = createBirthJournal({
    origin: 'var:pad',
    faces: [
      { role: TOP_ROLE, ordinal: 0 },
      { role: namedRole('bottom'), ordinal: 1 },
    ],
    edges: [{ role: namedRole('e'), ordinal: 0 }],
  })
  for (let i = 0; i < depth; i++) {
    journal = propagateJournal({
      inputs: [journal],
      output: { counts: COUNTS },
      identityByOrdinal: true,
    })
  }
  return journal
}

const chains = new Map<number, TopoJournal>([
  [1, identityChain(1)],
  [5, identityChain(5)],
  [10, identityChain(10)],
  [20, identityChain(20)],
])
const compacted20 = compactJournal(chains.get(20)!)

function assertLookupConsistent(compacted: TopoJournal): boolean {
  const before = lookupJournal(chains.get(20), 'face', 'var:pad', TOP_ROLE)
  const after = lookupJournal(compacted, 'face', 'var:pad', TOP_ROLE)
  return before.status === after.status && JSON.stringify(before) === JSON.stringify(after)
}

describe('topology journal role encoding', () => {
  bench('normalizeRole deep-20', () => {
    normalizeRole(deep20)
  })
  bench('normalizeRole deep-64', () => {
    normalizeRole(deep64)
  })
  bench('encode/decode deep-20', () => {
    decodeRole(encodeRole(deep20))
  })
})

describe('topology journal overlay chains (propagate + lookup + compact)', () => {
  for (const [depth, journal] of chains) {
    bench(`propagateJournal on ${depth}-layer chain`, () => {
      propagateJournal({
        inputs: [journal],
        output: { counts: COUNTS },
        identityByOrdinal: true,
      })
    })
    bench(`lookupJournal on ${depth}-layer chain`, () => {
      lookupJournal(journal, 'face', 'var:pad', TOP_ROLE)
    })
  }
  bench('compactJournal 20-layer chain then lookup', () => {
    const compacted = compactJournal(chains.get(20)!)
    lookupJournal(compacted, 'face', 'var:pad', TOP_ROLE)
  })
  bench('compactJournal preserves lookup result', () => {
    if (!assertLookupConsistent(compacted20)) throw new Error('compactJournal changed lookup result')
  })
})