/**
 * fillet unit tests — parameter validation (assertFilletParams)
 *
 * Tests the parameter validation layer in isolation (no OCCT kernel needed).
 * Error code coverage: E_SELECTION_EMPTY, E_SELECTOR_BAD_INPUT, E_SELECTION_BAD_INPUT,
 * E_ENTITY_KIND_MISMATCH, E_FILLET_BAD_RADIUS.
 */
import { describe, it, expect } from 'vitest'
import { solid } from '../../src/shape'
import { assertFilletParams } from '../../src/api/fillet'
import { Selection } from '../../src/api/selection'
import type { EntityRef } from '../../src/topology/entity/types'

const baseShape = solid({ positions: new Float32Array([0,0,0,1,0,0,0,1,0]), indices: new Uint32Array([0,1,2]) })
const edgeEntityRef: EntityRef = { shape: baseShape, kind: 'edge', ordinal: 0 }
const legacyTopoKey = {
  kind: 'edge' as const,
  origin: baseShape,
  role: { type: 'named', name: 'rim' },
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (e) {
    return (e as { code?: string }).code
  }
}

describe('assertFilletParams (EntityInput slot gate)', () => {
  it('accepts EntityRef, edge Selection, selector strings, "all" and arrays; rejects legacy TopoKey', () => {
    expect(() => assertFilletParams({ edges: edgeEntityRef, radius: 2 })).not.toThrow()
    expect(() => assertFilletParams({ edges: [edgeEntityRef, '|Z'], radius: 2 })).not.toThrow()
    expect(() => assertFilletParams({ edges: 'all', radius: 2 })).not.toThrow()
    expect(() => assertFilletParams({ edges: '>Z and |X', radius: 2 })).not.toThrow()
    expect(() => assertFilletParams({ edges: new Selection(baseShape, 'edge', [0, 2], []), radius: 2 })).not.toThrow()
    expect(codeOf(() => assertFilletParams({ edges: [legacyTopoKey], radius: 2 }))).toBe('E_SELECTION_BAD_INPUT')
  })

  it('missing / empty edges → E_SELECTION_EMPTY', () => {
    expect(codeOf(() => assertFilletParams({ edges: [], radius: 2 }))).toBe('E_SELECTION_EMPTY')
    expect(codeOf(() => assertFilletParams({ radius: 2 }))).toBe('E_SELECTION_EMPTY')
  })

  it('blank selector → E_SELECTOR_BAD_INPUT; number / standalone Shape / plain object → E_SELECTION_BAD_INPUT', () => {
    expect(codeOf(() => assertFilletParams({ edges: '   ', radius: 2 }))).toBe('E_SELECTOR_BAD_INPUT')
    expect(codeOf(() => assertFilletParams({ edges: [1], radius: 2 }))).toBe('E_SELECTION_BAD_INPUT')
    expect(codeOf(() => assertFilletParams({ edges: [baseShape], radius: 2 }))).toBe('E_SELECTION_BAD_INPUT')
    expect(codeOf(() => assertFilletParams({ edges: [{ kind: 'edge' }], radius: 2 }))).toBe('E_SELECTION_BAD_INPUT')
  })

  it('wrong-kind EntityRef or Selection → E_ENTITY_KIND_MISMATCH', () => {
    expect(codeOf(() => assertFilletParams({ edges: [{ ...edgeEntityRef, kind: 'face' }], radius: 2 }))).toBe('E_ENTITY_KIND_MISMATCH')
    expect(codeOf(() => assertFilletParams({ edges: new Selection(baseShape, 'face', [0], []), radius: 2 }))).toBe('E_ENTITY_KIND_MISMATCH')
  })

  it('radius <= 0 / NaN / Infinity / missing → E_FILLET_BAD_RADIUS', () => {
    for (const radius of [0, -1, NaN, Infinity]) {
      expect(codeOf(() => assertFilletParams({ edges: [edgeEntityRef], radius }))).toBe('E_FILLET_BAD_RADIUS')
    }
    expect(codeOf(() => assertFilletParams({ edges: [edgeEntityRef] }))).toBe('E_FILLET_BAD_RADIUS')
  })
})
